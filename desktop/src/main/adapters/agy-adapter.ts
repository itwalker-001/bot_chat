import { execFile } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { AdapterCapabilities, AdapterHealth, ModelOption } from '../../shared/events'
import type { EngineId, HostConfig, ThinkingLevel } from '../../shared/types'
import { expandTilde, resolveExecutable, resolveLoginShellPath, unwrapWindowsCmdShim } from '../runtime/path-resolver'
import { BaseAgentAdapter, shellQuote, type AdapterSendInput, type InteractionReply, type ManagedSession } from './base-adapter'
import type { SpawnSpec } from './transport'

const EFFORT_ORDER: ThinkingLevel[] = ['low', 'medium', 'high', 'xhigh']
const EFFORT_ID_RE = /^(.+)-(low|medium|high|xhigh)$/
const EFFORT_LABEL_RE = /\s*\((Low|Medium|High|XHigh)\)\s*$/i

interface AgyProfile {
  settingsPath?: string
  env: Record<string, string>
}

// Read gateway credentials as data, never source ~/.gemini/.env in a shell.
function parseAgyGatewayEnv(raw: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const line of raw.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?(GOOGLE_GEMINI_BASE_URL|GEMINI_API_KEY)\s*=\s*(.*?)\s*$/)
    if (!match) continue
    let value = match[2]
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    } else {
      value = value.replace(/\s+#.*$/, '')
    }
    env[match[1]] = value
  }
  return env
}

function parseAgyModelsOutput(stdout: string): ModelOption[] {
  const grouped = new Map<string, ModelOption>()
  const order: string[] = []

  const addRaw = (rawId: string, rawLabel: string): void => {
    const match = rawId.match(EFFORT_ID_RE)
    if (match) {
      const baseId = match[1]
      const effort = match[2] as ThinkingLevel
      const baseLabel = rawLabel.replace(EFFORT_LABEL_RE, '').trim() || baseId
      let existing = grouped.get(baseId)
      if (!existing) {
        existing = {
          id: baseId,
          modelId: baseId,
          label: baseLabel,
          provider: 'agy',
          reasoning: true,
          supportedEfforts: [],
          effortModelMap: {},
        }
        grouped.set(baseId, existing)
        order.push(baseId)
      }
      if (!existing.supportedEfforts!.includes(effort)) {
        existing.supportedEfforts!.push(effort)
        existing.supportedEfforts!.sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b))
      }
      existing.effortModelMap![effort] = rawId
      return
    }

    if (!grouped.has(rawId)) {
      grouped.set(rawId, {
        id: rawId,
        modelId: rawId,
        label: rawLabel || rawId,
        provider: 'agy',
        reasoning: false,
      })
      order.push(rawId)
    }
  }

  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('Fetching ') || line.startsWith('Available ')) continue
    const tabIdx = line.indexOf('\t')
    if (tabIdx > 0) {
      const id = line.slice(0, tabIdx).trim()
      const label = line.slice(tabIdx + 1).trim() || id
      if (id) addRaw(id, label)
    } else {
      const parts = line.split(/\s{2,}/)
      const id = parts[0]?.trim()
      const label = parts[1]?.trim() || id
      if (id && !id.includes(' ')) addRaw(id, label)
    }
  }

  return order.map((id) => grouped.get(id)!).filter(Boolean)
}

const TARGET_PARAM_KEYS = [
  'CommandLine',
  'command',
  'cmd',
  'AbsolutePath',
  'TargetFile',
  'file_path',
  'path',
  'DirectoryPath',
  'SearchDirectory',
  'SearchPath',
  'Query',
  'query',
  'Pattern',
  'pattern',
  'Url',
  'url',
  'File',
  'file',
  'Title',
  'title',
  'Description',
  'description',
]

function pickParamTarget(obj: unknown): string {
  if (!obj || typeof obj !== 'object') return ''
  const rec = obj as Record<string, unknown>
  for (const key of TARGET_PARAM_KEYS) {
    if (typeof rec[key] === 'string' && (rec[key] as string).trim()) {
      return (rec[key] as string).trim().slice(0, 140)
    }
  }
  const compact = Object.entries(rec)
    .filter(([, v]) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
    .slice(0, 3)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(' ')
  return compact ? compact.slice(0, 140) : ''
}

function summarizeStepTarget(step: Record<string, unknown>): string {
  const toolInfo = step.tool_info && typeof step.tool_info === 'object' ? (step.tool_info as Record<string, unknown>) : undefined
  const fromParams = pickParamTarget(toolInfo?.parameters)
  if (fromParams) return fromParams
  const fromArgs = pickParamTarget(step.args)
  if (fromArgs) return fromArgs
  for (const key of TARGET_PARAM_KEYS) {
    if (typeof step[key] === 'string' && (step[key] as string).trim()) {
      return (step[key] as string).trim().slice(0, 140)
    }
  }
  return ''
}

function extractStepOutput(step: Record<string, unknown>): string {
  const toolInfo = step.tool_info && typeof step.tool_info === 'object' ? (step.tool_info as Record<string, unknown>) : undefined
  const raw = toolInfo?.output ?? toolInfo?.error ?? step.output ?? step.error ?? step.text_delta
  if (typeof raw === 'string') return raw
  if (raw != null) {
    try {
      return JSON.stringify(raw, null, 2)
    } catch {
      return String(raw)
    }
  }
  return ''
}

export class AgyAdapter extends BaseAgentAdapter {
  readonly id: EngineId = 'agy'
  private cachedModels = new Map<string, { at: number; models: ModelOption[] }>()
  private injectedSystemSessions = new Set<string>()
  private startedSteps = new Map<string, Set<number>>()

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

  private async loadProfile(host: HostConfig): Promise<AgyProfile> {
    if (host.kind === 'remote') {
      if (!this.sshPool?.isConnected(host.id)) return { env: {} }
      try {
        const result = await this.sshPool.execCommand(
          host.id,
          'bash -lc ' + shellQuote('if [ -f "$HOME/.gemini/antigravity-cli/magpie-settings.json" ]; then printf "BOT_CHAT_AGY_PROFILE:%s\\n" "$HOME/.gemini/antigravity-cli/magpie-settings.json"; fi; if [ -f "$HOME/.gemini/.env" ]; then cat "$HOME/.gemini/.env"; fi'),
          5000,
        )
        if (result.code !== 0) return { env: {} }
        const [firstLine, ...rest] = result.stdout.split('\n')
        if (!firstLine.startsWith('BOT_CHAT_AGY_PROFILE:')) return { env: {} }
        const settingsPath = firstLine.slice('BOT_CHAT_AGY_PROFILE:'.length)
        const env = parseAgyGatewayEnv(rest.join('\n'))
        return settingsPath && env.GOOGLE_GEMINI_BASE_URL && env.GEMINI_API_KEY
          ? { settingsPath, env }
          : { env: {} }
      } catch {
        return { env: {} }
      }
    }

    const settingsPath = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'magpie-settings.json')
    const envPath = path.join(os.homedir(), '.gemini', '.env')
    if (!fs.existsSync(settingsPath)) return { env: {} }
    let env: Record<string, string> = {}
    try {
      if (fs.existsSync(envPath)) env = parseAgyGatewayEnv(fs.readFileSync(envPath, 'utf-8'))
    } catch {
      return { env: {} }
    }
    const baseUrl = env.GOOGLE_GEMINI_BASE_URL || process.env.GOOGLE_GEMINI_BASE_URL
    const apiKey = env.GEMINI_API_KEY || process.env.GEMINI_API_KEY
    return baseUrl && apiKey
      ? { settingsPath, env: { GOOGLE_GEMINI_BASE_URL: baseUrl, GEMINI_API_KEY: apiKey } }
      : { env: {} }
  }

  async checkHealth(host: HostConfig): Promise<AdapterHealth> {
    if (host.kind === 'remote') {
      if (!this.sshPool || !this.sshPool.isConnected(host.id)) {
        return { available: false, reason: '远程主机未连接' }
      }
      try {
        const pathPrefix = await this.buildRemotePathPrefix(host.id)
        const res = await this.sshPool.execCommand(host.id, `bash -lc ${shellQuote(`${pathPrefix}command -v agy`)}`, 8000)
        const binPath = res.stdout.trim().split('\n').pop()?.trim() || ''
        if (res.code !== 0 || !binPath) {
          return { available: false, reason: res.stderr.trim() || '远端未找到 agy CLI' }
        }
        return { available: true, binaryPath: binPath, version: 'agy (remote)' }
      } catch (err) {
        return { available: false, reason: err instanceof Error ? err.message : String(err) }
      }
    }

    const bin = resolveExecutable('agy')
    if (!bin) {
      return { available: false, reason: '未在 PATH 中找到 agy 可执行文件' }
    }
    return { available: true, binaryPath: bin, version: 'agy CLI' }
  }

  async listModels(host: HostConfig): Promise<ModelOption[]> {
    // Always query on refresh: the gateway catalog can change during a running session.
    this.cachedModels.delete(host.id)

    const profile = await this.loadProfile(host)
    const args = [...(profile.settingsPath ? ['--settings', profile.settingsPath] : []), 'models']
    if (host.kind === 'remote') {
      if (!this.sshPool || !this.sshPool.isConnected(host.id)) return []
      try {
        const pathPrefix = await this.buildRemotePathPrefix(host.id)
        const envPrefix = Object.entries(profile.env)
          .map(([key, value]) => `export ${key}=${shellQuote(value)}; `).join('')
        const cmdLine = ['agy', ...args].map(shellQuote).join(' ')
        const res = await this.sshPool.execCommand(host.id, `bash -lc ${shellQuote(`${pathPrefix}${envPrefix}${cmdLine}`)}`, 12_000)
        if (res.code !== 0) return []
        const models = parseAgyModelsOutput(res.stdout)
        if (models.length) this.cachedModels.set(host.id, { at: Date.now(), models })
        return models
      } catch {
        return []
      }
    }

    const bin = resolveExecutable('agy')
    if (!bin) return []

    return new Promise((resolve) => {
      const cmd = unwrapWindowsCmdShim(bin, args)
      execFile(
        cmd.command,
        cmd.args,
        {
          timeout: 25_000,
          shell: cmd.shell,
          windowsHide: true,
          env: { ...process.env, PATH: resolveLoginShellPath(), ...profile.env },
        },
        (err, stdout) => {
          if (err) {
            resolve([])
            return
          }
          const models = parseAgyModelsOutput(String(stdout ?? ''))
          if (models.length) this.cachedModels.set(host.id, { at: Date.now(), models })
          resolve(models)
        },
      )
    })
  }

  private resolveModelAndEffort(
    hostId: string,
    rawModel?: string,
    thinkingLevel?: ThinkingLevel,
  ): { concreteModel?: string; effort?: ThinkingLevel } {
    const trimmed = rawModel?.trim()
    if (!trimmed) {
      return { effort: thinkingLevel || undefined }
    }

    const legacyMatch = trimmed.match(EFFORT_ID_RE)
    const baseId = legacyMatch ? legacyMatch[1] : trimmed
    const embeddedEffort = legacyMatch ? (legacyMatch[2] as ThinkingLevel) : undefined
    const requestedEffort = thinkingLevel || embeddedEffort

    const cached = this.cachedModels.get(hostId)?.models ?? []
    const option = cached.find((m) => m.id === baseId || m.modelId === baseId)

    if (option?.effortModelMap && Object.keys(option.effortModelMap).length > 0) {
      const map = option.effortModelMap
      if (requestedEffort && map[requestedEffort]) {
        return { concreteModel: map[requestedEffort], effort: requestedEffort }
      }
      // Default to medium -> high -> first available variant
      const fallbackEffort: ThinkingLevel = map.medium
        ? 'medium'
        : map.high
          ? 'high'
          : (option.supportedEfforts?.[0] ?? 'medium')
      return {
        concreteModel: map[fallbackEffort] ?? Object.values(map)[0] ?? trimmed,
        effort: requestedEffort || undefined,
      }
    }

    // If cache is cold and user selected a known base model without suffix, map to concrete agy ID
    if (!legacyMatch && /^(gemini-4-|claude-)/.test(trimmed)) {
      const eff: ThinkingLevel = requestedEffort || 'medium'
      return { concreteModel: `${trimmed}-${eff}`, effort: requestedEffort || undefined }
    }

    return {
      concreteModel: trimmed,
      effort: requestedEffort || undefined,
    }
  }

  protected async buildSpawnSpec(input: AdapterSendInput): Promise<SpawnSpec> {
    const args: string[] = ['--input-format', 'stream-json', '--output-format', 'stream-json']
    const profile = await this.loadProfile(input.host)
    if (profile.settingsPath) args.push('--settings', profile.settingsPath)

    const { concreteModel, effort } = this.resolveModelAndEffort(input.host.id, input.model, input.thinkingLevel)
    if (concreteModel) {
      args.push('--model', concreteModel)
    }
    if (effort) {
      args.push('--effort', effort)
    }
    const safeSessionId = input.externalSessionId?.trim()
    if (safeSessionId && !/[\\/]/.test(safeSessionId) && !safeSessionId.endsWith('.jsonl')) {
      args.push('--conversation', safeSessionId)
    }

    const mode = input.toolPolicy?.mode ?? 'allow-read-ask-write'
    if (mode === 'allow-all') {
      args.push('--dangerously-skip-permissions')
    } else if (mode === 'allow-read-ask-write') {
      args.push('--mode', 'auto')
    }

    if (input.host.kind === 'remote') {
      return { command: 'agy', args, cwd: input.cwd || '~', env: profile.env }
    }

    const bin = resolveExecutable('agy')
    if (!bin) {
      throw new Error('未找到 agy 可执行文件，请先安装 Antigravity CLI')
    }
    const resolvedCwd = expandTilde(input.cwd || '~')
    const cwd = fs.existsSync(resolvedCwd) ? resolvedCwd : os.homedir()
    return { command: bin, args, cwd, env: profile.env }
  }

  protected override async dispatchSetModel(session: ManagedSession, _model: string): Promise<void> {
    // agy CLI selects model via --model flag at spawn time; dispose so next turn respawns with --conversation
    await this.disposeSession(session.sessionKey)
  }

  protected async dispatchPrompt(session: ManagedSession, input: AdapterSendInput, runId: string): Promise<void> {
    const shouldInjectSystem =
      Boolean(input.systemPrompt?.trim()) && !this.injectedSystemSessions.has(session.sessionKey)
    const content = shouldInjectSystem
      ? `<system_context>\n${input.systemPrompt!.trim()}\n</system_context>\n\n${input.promptText}`
      : input.promptText

    if (shouldInjectSystem) {
      this.injectedSystemSessions.add(session.sessionKey)
    }

    this.startedSteps.set(session.sessionKey, new Set())
    session.emit({ type: 'turn_start', runId })
    session.transport.writeLine(
      JSON.stringify({
        event: 'user',
        message: { content },
      }),
    )
  }

  protected async dispatchAbort(session: ManagedSession): Promise<void> {
    session.transport.kill('SIGINT')
    this.injectedSystemSessions.delete(session.sessionKey)
    this.startedSteps.delete(session.sessionKey)
  }

  protected async dispatchInteractionReply(_session: ManagedSession, _reply: InteractionReply): Promise<void> {
    // agy stream-json currently handles permissions via --mode / --dangerously-skip-permissions
  }

  protected handleProtocolLine(session: ManagedSession, line: string): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line) as Record<string, unknown>
    } catch {
      return
    }

    const eventType = String(msg.event ?? '')
    const runId = session.activeRunId ?? 'unknown'

    if (eventType === 'init') {
      const convId = typeof msg.conversation_id === 'string' ? msg.conversation_id : ''
      if (convId) {
        session.externalSessionId = convId
        session.emit({ type: 'session_ready', externalSessionId: convId })
      }
      return
    }

    if (eventType === 'step_update' && msg.step_update && typeof msg.step_update === 'object') {
      const step = msg.step_update as Record<string, unknown>
      const stepType = String(step.step_type ?? '')
      const state = String(step.state ?? '')
      const stepIdx = typeof step.step_index === 'number' ? step.step_index : -1

      if (stepType === 'user_input') return

      if (stepType === 'agent_response') {
        if (typeof step.text_delta === 'string' && step.text_delta.length > 0) {
          session.emit({ type: 'text_delta', runId, delta: step.text_delta })
        }
        return
      }

      if (stepType === 'thinking') {
        if (typeof step.thinking_delta === 'string' && step.thinking_delta.length > 0) {
          session.emit({ type: 'thinking_delta', runId, delta: step.thinking_delta })
        }
        return
      }

      // Tool execution steps
      if (stepIdx >= 0) {
        const toolInfo =
          step.tool_info && typeof step.tool_info === 'object' ? (step.tool_info as Record<string, unknown>) : undefined
        const toolName =
          (typeof step.tool_name === 'string' && step.tool_name.trim()) ||
          (typeof toolInfo?.name === 'string' && toolInfo.name.trim()) ||
          stepType ||
          'tool'
        const isTerminal = state === 'DONE' || state === 'ERROR' || state === 'CANCELLED'
        const toolId = `agy-step-${runId}-${stepIdx}`
        let seen = this.startedSteps.get(session.sessionKey)
        if (!seen) {
          seen = new Set()
          this.startedSteps.set(session.sessionKey, seen)
        }
        if (!seen.has(stepIdx) && (toolName !== 'tool' || Boolean(toolInfo) || isTerminal)) {
          seen.add(stepIdx)
          session.emit({
            type: 'tool_start',
            runId,
            toolId,
            name: toolName,
            target: summarizeStepTarget(step),
          })
        }
        if (isTerminal) {
          const output = extractStepOutput(step)
          session.emit({
            type: 'tool_end',
            runId,
            toolId,
            output: output.slice(0, 1200),
            ok: state === 'DONE',
          })
        }
      }
      return
    }

    if (eventType === 'result' && msg.result && typeof msg.result === 'object') {
      const result = msg.result as Record<string, unknown>
      const convId = typeof result.conversation_id === 'string' ? result.conversation_id : ''
      if (convId && !session.externalSessionId) {
        session.externalSessionId = convId
        session.emit({ type: 'session_ready', externalSessionId: convId })
      }
      if (result.status && result.status !== 'SUCCESS' && result.status !== 'COMPLETED') {
        const errMsg =
          (typeof result.error === 'string' && result.error.trim()) ||
          session.stderrTail.join('').trim().slice(-300) ||
          `Antigravity 执行失败 (${String(result.status)})`
        session.emit({ type: 'error', runId, message: errMsg })
      }
      session.busy = false
      session.activeRunId = null
      session.emit({ type: 'turn_end', runId })
    }
  }
}
