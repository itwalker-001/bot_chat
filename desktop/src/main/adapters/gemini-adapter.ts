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

  async listModels(host: HostConfig): Promise<ModelOption[]> {
    // Query Gemini's own catalog, never another adapter's model list.
    try {
      let raw: string
      if (host.kind === 'remote') {
        if (!this.sshPool?.isConnected(host.id)) return FALLBACK_MODELS
        const prefix = await this.buildRemotePathPrefix(host.id)
        const result = await this.sshPool.execCommand(host.id, `bash -lc ${shellQuote(`${prefix}gemini --list-models`)}`, 15000)
        if (result.code !== 0) return FALLBACK_MODELS
        raw = result.stdout
      } else {
        const bin = resolveExecutable('gemini')
        if (!bin) return FALLBACK_MODELS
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
      return models.length ? models : FALLBACK_MODELS
    } catch {
      // Older CLIs do not expose --list-models; custom model IDs remain available.
      return FALLBACK_MODELS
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
