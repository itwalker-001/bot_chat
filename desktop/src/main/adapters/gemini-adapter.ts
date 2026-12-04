import { execFile } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { promisify } from 'util'
import type { AdapterCapabilities, AdapterHealth, ModelOption } from '../../shared/events'
import type { EngineId, HostConfig } from '../../shared/types'
import { expandTilde, resolveExecutable, resolveLoginShellPath, unwrapWindowsCmdShim } from '../runtime/path-resolver'
import { BaseAgentAdapter, shellQuote, type AdapterSendInput, type InteractionReply, type ManagedSession } from './base-adapter'
import type { SpawnSpec } from './transport'

const execFileAsync = promisify(execFile)

function modelOption(id: string, label = id): ModelOption {
  // Thinking is managed by Gemini CLI itself; there is no headless effort flag.
  return { id, provider: 'gemini', modelId: id, label, supportedEfforts: [] }
}

const FALLBACK_MODELS = [
  modelOption('auto', 'Auto'),
  modelOption('gemini-2.5-pro', 'Gemini 2.5 Pro'),
  modelOption('gemini-2.5-flash', 'Gemini 2.5 Flash'),
]

function parseDotEnv(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    let val = trimmed.slice(eq + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    if (key) out[key] = val
  }
  return out
}

function parseConfiguredGeminiModel(settingsRaw: string): string {
  try {
    const parsed = JSON.parse(settingsRaw) as { model?: { name?: string } | string }
    if (typeof parsed.model === 'string') return parsed.model.trim()
    if (parsed.model && typeof parsed.model.name === 'string') return parsed.model.name.trim()
  } catch {
    // ignore malformed settings.json
  }
  return ''
}

function parseGeminiRestModels(raw: string): ModelOption[] {
  try {
    const parsed = JSON.parse(raw) as {
      models?: Array<{
        name?: string
        displayName?: string
        supportedGenerationMethods?: string[]
      }>
    }
    const list = parsed.models ?? []
    const out: ModelOption[] = []
    const seen = new Set<string>()
    for (const item of list) {
      const methods = item.supportedGenerationMethods
      if (Array.isArray(methods) && methods.length > 0 && !methods.includes('generateContent')) {
        continue
      }
      const rawName = (item.name ?? '').trim()
      if (!rawName) continue
      const id = rawName.replace(/^models\//, '')
      if (!id || seen.has(id)) continue
      seen.add(id)
      out.push(modelOption(id, item.displayName?.trim() || id))
    }
    return out
  } catch {
    return []
  }
}

function pinConfiguredModel(models: ModelOption[], configuredModel: string): ModelOption[] {
  const id = configuredModel.trim()
  if (!id) return models
  const idx = models.findIndex((m) => m.id === id)
  if (idx > 0) {
    return [models[idx], ...models.slice(0, idx), ...models.slice(idx + 1)]
  }
  if (idx === 0) return models
  return [modelOption(id, id), ...models]
}

/** `gemini --list-models` prints unindented `id (label)` headings. */
export function parseGeminiModels(raw: string): ModelOption[] {
  const models: ModelOption[] = []
  const seen = new Set<string>()
  for (const line of raw.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/)) {
    const match = line.match(/^([a-zA-Z0-9][\w./:-]*)\s+\(([^\r\n]+)\)\s*$/)
    if (!match || seen.has(match[1])) continue
    seen.add(match[1])
    models.push(modelOption(match[1], match[2]))
  }
  return models
}

function summarizeParameters(parameters: unknown): string {
  if (!parameters || typeof parameters !== 'object') return ''
  const rec = parameters as Record<string, unknown>
  for (const key of ['command', 'file_path', 'path', 'dir_path', 'pattern', 'query', 'url', 'description']) {
    if (typeof rec[key] === 'string') return rec[key].slice(0, 140)
  }
  return JSON.stringify(parameters).slice(0, 140)
}

function errorMessage(value: unknown): string {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object' && typeof (value as Record<string, unknown>).message === 'string') {
    return (value as { message: string }).message
  }
  return ''
}

/** One headless process per turn; subsequent turns use the exact init.session_id. */
export class GeminiAdapter extends BaseAgentAdapter {
  readonly id: EngineId = 'gemini'
  private readonly reportedErrors = new WeakSet<ManagedSession>()

  getCapabilities(): AdapterCapabilities {
    return {
      streaming: true,
      sessionResume: true,
      terminalAttach: true,
      customModelId: true,
      toolApproval: false,
      hotModelSwitch: false,
    }
  }

  async checkHealth(host: HostConfig): Promise<AdapterHealth> {
    if (host.kind === 'remote') {
      if (!this.sshPool?.isConnected(host.id)) {
        return { available: false, reason: '远程 SSH 主机未连接' }
      }
      try {
        const prefix = await this.buildRemotePathPrefix(host.id)
        const result = await this.sshPool.execCommand(host.id, `bash -lc ${shellQuote(`${prefix}command -v gemini`)}`, 8000)
        const binaryPath = result.stdout.trim().split('\n').pop()?.trim()
        return result.code === 0 && binaryPath
          ? { available: true, binaryPath, version: 'Gemini CLI (remote)' }
          : { available: false, reason: result.stderr.trim() || '远端主机未安装 Gemini CLI' }
      } catch (err) {
        return { available: false, reason: err instanceof Error ? err.message : String(err) }
      }
    }
    const bin = resolveExecutable('gemini')
    if (!bin) return { available: false, reason: '未在 PATH 中找到 gemini 可执行文件' }
    try {
      const cmd = unwrapWindowsCmdShim(bin, ['--version'])
      const { stdout } = await execFileAsync(cmd.command, cmd.args, {
        timeout: 8000,
        shell: cmd.shell,
        windowsHide: true,
        env: { ...process.env, PATH: resolveLoginShellPath() },
      })
      return { available: true, binaryPath: bin, version: stdout.trim() }
    } catch {
      return { available: true, binaryPath: bin, version: 'Gemini CLI' }
    }
  }

  private async fetchGatewayModels(host: HostConfig): Promise<ModelOption[]> {
    try {
      if (host.kind === 'remote') {
        if (!this.sshPool?.isConnected(host.id)) return []
        const script = [
          'set -a',
          '[ -f ~/.gemini/.env ] && . ~/.gemini/.env 2>/dev/null || true',
          'set +a',
          '[ -n "$GOOGLE_GEMINI_BASE_URL" ] || exit 0',
          'BASE="${GOOGLE_GEMINI_BASE_URL%/}"',
          'if [ -n "$GEMINI_API_KEY" ]; then',
          '  curl -fsS --max-time 5 -H "x-goog-api-key: $GEMINI_API_KEY" "$BASE/v1beta/models" 2>/dev/null',
          'else',
          '  curl -fsS --max-time 5 "$BASE/v1beta/models" 2>/dev/null',
          'fi',
        ].join('\n')
        const res = await this.sshPool.execCommand(host.id, `bash -lc ${shellQuote(script)}`, 8000)
        if (res.code === 0 && res.stdout.trim()) {
          return parseGeminiRestModels(res.stdout)
        }
        return []
      }

      const envPath = path.join(os.homedir(), '.gemini', '.env')
      const dotEnv = fs.existsSync(envPath) ? parseDotEnv(fs.readFileSync(envPath, 'utf-8')) : {}
      const baseUrl = (dotEnv.GOOGLE_GEMINI_BASE_URL || process.env.GOOGLE_GEMINI_BASE_URL || '').trim().replace(/\/+$/, '')
      if (!baseUrl) return []
      const apiKey = (dotEnv.GEMINI_API_KEY || process.env.GEMINI_API_KEY || '').trim()
      const res = await fetch(`${baseUrl}/v1beta/models`, {
        headers: apiKey ? { 'x-goog-api-key': apiKey } : undefined,
        signal: AbortSignal.timeout(5000),
      })
      if (!res.ok) return []
      return parseGeminiRestModels(await res.text())
    } catch {
      return []
    }
  }

  private async readConfiguredModel(host: HostConfig): Promise<string> {
    try {
      if (host.kind === 'remote') {
        if (!this.sshPool?.isConnected(host.id)) return ''
        const res = await this.sshPool.execCommand(host.id, 'cat ~/.gemini/settings.json 2>/dev/null', 5000)
        return res.code === 0 && res.stdout.trim() ? parseConfiguredGeminiModel(res.stdout) : ''
      }
      const settingsPath = path.join(os.homedir(), '.gemini', 'settings.json')
      if (!fs.existsSync(settingsPath)) return ''
      return parseConfiguredGeminiModel(fs.readFileSync(settingsPath, 'utf-8'))
    } catch {
      return ''
    }
  }

  async listModels(host: HostConfig): Promise<ModelOption[]> {
    // 1. If a custom Gemini gateway (GOOGLE_GEMINI_BASE_URL) is configured in ~/.gemini/.env,
    //    query its live /v1beta/models endpoint first because `gemini --list-models` only prints hardcoded Google defaults.
    const [configuredModel, gatewayModels] = await Promise.all([
      this.readConfiguredModel(host),
      this.fetchGatewayModels(host),
    ])
    if (gatewayModels.length > 0) {
      return pinConfiguredModel(gatewayModels, configuredModel)
    }

    // 2. Otherwise query Gemini CLI's own catalog.
    try {
      let raw: string
      if (host.kind === 'remote') {
        if (!this.sshPool?.isConnected(host.id)) return pinConfiguredModel(FALLBACK_MODELS, configuredModel)
        const prefix = await this.buildRemotePathPrefix(host.id)
        const result = await this.sshPool.execCommand(host.id, `bash -lc ${shellQuote(`${prefix}gemini --list-models`)}`, 15000)
        if (result.code !== 0) return pinConfiguredModel(FALLBACK_MODELS, configuredModel)
        raw = result.stdout
      } else {
        const bin = resolveExecutable('gemini')
        if (!bin) return pinConfiguredModel(FALLBACK_MODELS, configuredModel)
        const cmd = unwrapWindowsCmdShim(bin, ['--list-models'])
        const result = await execFileAsync(cmd.command, cmd.args, {
          timeout: 15000,
          shell: cmd.shell,
          windowsHide: true,
          env: { ...process.env, PATH: resolveLoginShellPath() },
        })
        raw = result.stdout
      }
      const models = parseGeminiModels(raw)
      return pinConfiguredModel(models.length ? models : FALLBACK_MODELS, configuredModel)
    } catch {
      // Older CLIs do not expose --list-models; custom model IDs remain available.
      return pinConfiguredModel(FALLBACK_MODELS, configuredModel)
    }
  }

  protected async buildSpawnSpec(input: AdapterSendInput): Promise<SpawnSpec> {
    if (input.toolPolicy?.denyTools?.length) {
      throw new Error('Gemini CLI 非交互适配器暂不支持逐工具禁用规则，拒绝启动以避免绕过权限策略。')
    }
    const args = ['--output-format', 'stream-json']
    if (input.model?.trim()) args.push('--model', input.model.trim())
    const sessionId = input.externalSessionId?.trim()
    // Never accept "latest", numeric indexes or a foreign engine's session path.
    if (sessionId) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) {
        throw new Error('无效的 Gemini 会话 ID，请新建会话后重试。')
      }
      args.push('--resume', sessionId)
    }
    // In default headless mode, tools requiring confirmation are denied rather
    // than auto-approved. Do not map ask-write to auto_edit (which permits writes).
    args.push('--approval-mode', input.toolPolicy?.mode === 'allow-all' ? 'yolo' : 'default')
    if (input.host.kind === 'remote') return { command: 'gemini', args, cwd: input.cwd || '~' }
    const bin = resolveExecutable('gemini')
    if (!bin) throw new Error('未找到 gemini 可执行文件，请先安装并登录 Gemini CLI')
    const resolvedCwd = expandTilde(input.cwd || '~')
    return { command: bin, args, cwd: fs.existsSync(resolvedCwd) ? resolvedCwd : os.homedir() }
  }

  protected async dispatchPrompt(session: ManagedSession, input: AdapterSendInput, runId: string): Promise<void> {
    // Piped stdin selects headless mode and avoids command-line length limits.
    // Refresh managed role/memory context on every turn, including resumed ones.
    const payload = input.systemPrompt?.trim()
      ? `<system_context>\n${input.systemPrompt.trim()}\n</system_context>\n\n${input.promptText}`
      : input.promptText
    session.emit({ type: 'turn_start', runId })
    if (input.toolPolicy?.mode !== 'allow-all') {
      session.emit({ type: 'status_notice', runId, text: 'Gemini CLI 非交互模式不支持桌面审批，需要确认的工具操作将被拒绝。' })
    }
    session.transport.writeLine(payload)
    session.transport.endStdin?.()
  }

  protected async dispatchAbort(session: ManagedSession): Promise<void> {
    this.finishTurn(session, true)
    session.transport.kill('SIGINT')
    const timer = setTimeout(() => {
      if (session.transport.isAlive()) session.transport.kill('SIGKILL')
    }, 3000)
    timer.unref()
  }

  protected async dispatchInteractionReply(_session: ManagedSession, _reply: InteractionReply): Promise<void> {
    throw new Error('Gemini CLI 非交互模式不支持桌面审批回复')
  }

  private finishTurn(session: ManagedSession, aborted = false): void {
    const runId = session.activeRunId
    if (!runId) return
    session.busy = false
    session.activeRunId = null
    if (this.sessions.get(session.sessionKey) === session) this.sessions.delete(session.sessionKey)
    session.emit({ type: 'turn_end', runId, ...(aborted ? { aborted: true } : {}) })
  }

  protected handleProtocolLine(session: ManagedSession, line: string): void {
    let msg: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(line)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      msg = parsed as Record<string, unknown>
    } catch {
      return // Ignore CLI diagnostics on stdout, but never expose unparsed content.
    }
    const runId = session.activeRunId
    if (!runId) return
    switch (msg.type) {
      case 'init':
        if (typeof msg.session_id === 'string' && msg.session_id) {
          session.externalSessionId = msg.session_id
          session.emit({ type: 'session_ready', externalSessionId: msg.session_id })
        }
        break
      case 'message':
        if (msg.role === 'assistant' && typeof msg.content === 'string' && msg.content) {
          session.emit({ type: 'text_delta', runId, delta: msg.content })
        }
        break
      case 'tool_use':
        if (typeof msg.tool_id === 'string') {
          session.emit({
            type: 'tool_start', runId, toolId: msg.tool_id,
            name: typeof msg.tool_name === 'string' ? msg.tool_name : 'tool',
            target: summarizeParameters(msg.parameters),
          })
        }
        break
      case 'tool_result':
        if (typeof msg.tool_id === 'string') {
          const output = typeof msg.output === 'string' ? msg.output : ''
          session.emit({
            type: 'tool_end', runId, toolId: msg.tool_id,
            output: (errorMessage(msg.error) || output).slice(0, 800),
            ok: msg.status === 'success' && !msg.error,
          })
        }
        break
      case 'error':
        if (msg.severity === 'warning' || msg.severity === 'info') {
          session.emit({ type: 'status_notice', runId, text: errorMessage(msg.message) || 'Gemini CLI 警告' })
        } else {
          this.reportedErrors.add(session)
          session.emit({ type: 'error', runId, message: errorMessage(msg.message) || errorMessage(msg.error) || 'Gemini CLI 执行失败' })
        }
        break
      case 'result':
        if ((msg.status === 'error' || msg.error) && !this.reportedErrors.has(session)) {
          session.emit({
            type: 'error', runId,
            message: errorMessage(msg.error) || session.stderrTail.join('').trim().slice(-300) || 'Gemini CLI 执行失败',
          })
        }
        this.finishTurn(session)
        break
    }
  }
}
