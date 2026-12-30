import { execFile } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { promisify } from 'util'
import type { EngineQuotaSnapshot } from '../../shared/composer-status'
import { estimateTextTokens } from '../../shared/context-usage'
import type { AdapterCapabilities, AdapterHealth, ModelOption } from '../../shared/events'
import type { EngineId, HostConfig, InteractionOption } from '../../shared/types'
import { expandTilde, resolveExecutable, resolveLoginShellPath, unwrapWindowsCmdShim } from '../runtime/path-resolver'
import { wrapPromptForPlanMode } from './adapter-utils'
import {
  BaseAgentAdapter,
  shellQuote,
  type AdapterCompactInput,
  type AdapterCompactResult,
  type AdapterSendInput,
  type InteractionReply,
  type ManagedSession,
} from './base-adapter'
import type { SpawnSpec } from './transport'

const execFileAsync = promisify(execFile)

interface PiModelsJson {
  providers?: Record<
    string,
    {
      name?: string
      baseUrl?: string
      apiKey?: string
      models?: Array<{
        id?: string
        name?: string
        reasoning?: boolean
      }>
    }
  >
}

const OFFICIAL_PI_API_HOSTS = new Set([
  'api.openai.com',
  'api.anthropic.com',
  'generativelanguage.googleapis.com',
])

function parseProviderModel(modelSpec: string): { provider?: string; modelId: string } {
  const trimmed = modelSpec.trim()
  const idx = trimmed.indexOf(':')
  if (idx > 0) {
    return {
      provider: trimmed.slice(0, idx),
      modelId: trimmed.slice(idx + 1),
    }
  }
  return { modelId: trimmed }
}

function summarizeToolTarget(args: unknown): string {
  if (!args || typeof args !== 'object') return ''
  const record = args as Record<string, unknown>
  for (const key of ['command', 'path', 'file_path', 'filePath', 'pattern', 'query', 'url']) {
    if (typeof record[key] === 'string' && record[key]) {
      return String(record[key]).slice(0, 120)
    }
  }
  try {
    return JSON.stringify(record).slice(0, 100)
  } catch {
    return ''
  }
}

function extractTextResult(result: unknown): string {
  if (typeof result === 'string') return result
  if (!result || typeof result !== 'object') return ''
  const rec = result as Record<string, unknown>
  if (Array.isArray(rec.content)) {
    return rec.content
      .map((part) => (part && typeof part === 'object' && typeof (part as Record<string, unknown>).text === 'string' ? String((part as Record<string, unknown>).text) : ''))
      .filter(Boolean)
      .join('\n')
  }
  if (typeof rec.text === 'string') return rec.text
  if (typeof rec.output === 'string') return rec.output
  try {
    return JSON.stringify(result).slice(0, 400)
  } catch {
    return ''
  }
}

function parseModelsJsonText(raw: string): ModelOption[] {
  const parsed = JSON.parse(raw) as PiModelsJson
  const options: ModelOption[] = []
  const providers = parsed.providers ?? {}
  for (const [providerKey, providerCfg] of Object.entries(providers)) {
    const providerName = providerCfg.name || providerKey
    for (const m of providerCfg.models ?? []) {
      if (!m.id) continue
      options.push({
        id: `${providerKey}:${m.id}`,
        provider: providerName,
        modelId: m.id,
        label: m.name || m.id,
        reasoning: Boolean(m.reasoning),
      })
    }
  }
  return options
}

const PI_NON_BLOCKING_UI_METHODS = new Set([
  'notify',
  'setStatus',
  'setWidget',
  'setTitle',
  'setEditorText',
  'set_editor_text',
])

const BOT_CHAT_APPROVAL_PREFIX = '[BOT_CHAT_APPROVAL]'
const RPIV_MULTI_SELECT_PLACEHOLDER = '1,3; custom answer'
const RPIV_OPTION_LINE_RE = /^(\d+)\.\s+(.+?)\s+—\s+(.+)$/
const RPIV_SENTINEL_LINE_RE = /^(\d+)\.\s+(.+)$/

export const DEFAULT_PI_PACKAGES = [
  'npm:pi-markdown-preview',
  'npm:pi-web-access',
  'npm:@juicesharp/rpiv-ask-user-question',
] as const

function normalizePiPackageIdentity(raw: string): string {
  let s = raw.trim()
  if (s.startsWith('npm:')) s = s.slice(4).trim()
  if (!s) return ''
  // Strip optional @version while preserving scoped package prefix (@scope/name)
  const slashIdx = s.startsWith('@') ? s.indexOf('/') : -1
  const versionAt = s.indexOf('@', slashIdx >= 0 ? slashIdx + 1 : 0)
  if (versionAt > 0) s = s.slice(0, versionAt)
  return s.toLowerCase()
}

export function findMissingDefaultPiPackages(settingsRaw: string): string[] {
  const installed = new Set<string>()
  if (settingsRaw.trim()) {
    try {
      const parsed = JSON.parse(settingsRaw) as { packages?: unknown }
      if (Array.isArray(parsed?.packages)) {
        for (const entry of parsed.packages) {
          const source =
            typeof entry === 'string'
              ? entry
              : entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).source === 'string'
                ? String((entry as Record<string, unknown>).source)
                : ''
          const id = normalizePiPackageIdentity(source)
          if (id) installed.add(id)
        }
      }
    } catch {
      // Malformed settings.json: fall through and let pi install reconcile
    }
  }
  return DEFAULT_PI_PACKAGES.filter((pkg) => !installed.has(normalizePiPackageIdentity(pkg)))
}

function splitBracketHeader(text: string): { header?: string; body: string } {
  const match = text.match(/^\[([^\]]{1,40})\]\s+([\s\S]+)$/)
  if (match) {
    return { header: match[1].trim(), body: match[2].trim() }
  }
  return { body: text.trim() }
}

/**
 * Detect `@juicesharp/rpiv-ask-user-question` RPC single-select (`askSingleSelect`):
 * numbered `1. Label — Description` lines followed by a final sentinel `N. Type something.` / `N. 输入内容`.
 */
export function parseRpivSingleSelect(
  rawTitle: string,
  rawOptions: string[],
): { header?: string; question: string; options: InteractionOption[] } | null {
  if (rawOptions.length < 2) return null
  const parsed: InteractionOption[] = []
  for (let i = 0; i < rawOptions.length - 1; i += 1) {
    const m = rawOptions[i].match(RPIV_OPTION_LINE_RE)
    if (!m || Number(m[1]) !== i + 1) return null
    parsed.push({
      id: `option-${i}`,
      label: m[2].trim(),
      description: m[3].trim(),
    })
  }
  const last = rawOptions[rawOptions.length - 1]
  if (RPIV_OPTION_LINE_RE.test(last)) return null
  const sentinelMatch = last.match(RPIV_SENTINEL_LINE_RE)
  if (!sentinelMatch || Number(sentinelMatch[1]) !== rawOptions.length) return null

  const { header, body } = splitBracketHeader(rawTitle)
  return { header, question: body || '请选择一项', options: parsed }
}

/**
 * Detect `@juicesharp/rpiv-ask-user-question` RPC multi-select (`askMultiSelect`):
 * `ui.input(title, "1,3; custom answer")` with embedded `1. Label — Description` list.
 */
export function parseRpivMultiSelectInput(
  rawTitle: string,
  placeholder?: string,
): { header?: string; question: string; options: InteractionOption[] } | null {
  if (placeholder !== RPIV_MULTI_SELECT_PLACEHOLDER) return null
  const blocks = rawTitle.split(/\n\n+/)
  if (blocks.length < 2) return null

  let listIdx = -1
  let parsedOptions: InteractionOption[] = []
  for (let bi = 1; bi < blocks.length; bi += 1) {
    const lines = blocks[bi].split('\n').map((l) => l.trim()).filter(Boolean)
    if (lines.length === 0) continue
    const candidates: InteractionOption[] = []
    let allMatch = true
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i].match(RPIV_OPTION_LINE_RE)
      if (!m || Number(m[1]) !== i + 1) {
        allMatch = false
        break
      }
      candidates.push({
        id: `option-${i}`,
        label: m[2].trim(),
        description: m[3].trim(),
      })
    }
    if (allMatch && candidates.length > 0) {
      listIdx = bi
      parsedOptions = candidates
      break
    }
  }
  if (listIdx === -1) return null

  const questionBlock = blocks.slice(0, listIdx).join('\n\n')
  const { header, body } = splitBracketHeader(questionBlock)
  return { header, question: body || '请选择适用项', options: parsedOptions }
}

interface PendingPiDialog {
  id: string
  method: 'confirm' | 'select' | 'input' | 'editor'
  rawOptions?: string[]
  isGuardApproval?: boolean
  isRpivSingleSelect?: boolean
  isRpivMultiSelect?: boolean
}

export class PiAdapter extends BaseAgentAdapter {
  readonly id: EngineId = 'pi'
  private pendingDialogs = new Map<string, Map<string, PendingPiDialog>>()
  private emittedTurnError = new Map<string, string>()
  private ensuredPackagesByHost = new Map<string, Promise<void>>()

  private emitTurnErrorOnce(session: ManagedSession, runId: string, message: string): void {
    const normalized = message.trim() || '模型调用失败'
    if (this.emittedTurnError.get(session.sessionKey) === normalized) return
    this.emittedTurnError.set(session.sessionKey, normalized)
    session.emit({ type: 'error', runId, message: normalized })
  }

  override async disposeSession(sessionKey: string): Promise<void> {
    this.pendingDialogs.delete(sessionKey)
    this.emittedTurnError.delete(sessionKey)
    await super.disposeSession(sessionKey)
  }

  getCapabilities(): AdapterCapabilities {
    return {
      streaming: true,
      sessionResume: true,
      terminalAttach: true,
      customModelId: true,
      toolApproval: true,
      hotModelSwitch: true,
    }
  }

  async checkHealth(host: HostConfig): Promise<AdapterHealth> {
    if (host.kind === 'remote') {
      if (!this.sshPool || !this.sshPool.isConnected(host.id)) {
        return { available: false, reason: '远程 SSH 主机未连接' }
      }
      try {
        const pathPrefix = await this.buildRemotePathPrefix(host.id)
        const res = await this.sshPool.execCommand(host.id, `bash -lc ${shellQuote(`${pathPrefix}command -v pi`)}`, 8000)
        const binPath = res.stdout.trim().split('\n').pop()?.trim() || ''
        if (res.code !== 0 || !binPath) {
          return { available: false, reason: res.stderr.trim() || '远端主机未安装 pi' }
        }
        return { available: true, binaryPath: binPath, version: 'pi (remote)' }
      } catch (err) {
        return { available: false, reason: err instanceof Error ? err.message : String(err) }
      }
    }
    const bin = resolveExecutable('pi')
    if (!bin) {
      return { available: false, reason: '未检测到 pi 可执行文件，请确认已安装并加入 PATH' }
    }
    try {
      const cmd = unwrapWindowsCmdShim(bin, ['--version'])
      const { stdout } = await execFileAsync(cmd.command, cmd.args, {
        timeout: 5000,
        shell: cmd.shell,
        windowsHide: true,
        env: { ...process.env, PATH: resolveLoginShellPath() },
      })
      return { available: true, version: stdout.trim() || 'Pi CLI', binaryPath: bin }
    } catch {
      return { available: true, version: 'Pi CLI', binaryPath: bin }
    }
  }

  private async readModelsJsonRaw(host: HostConfig): Promise<string | null> {
    if (host.kind === 'remote') {
      if (!this.sshPool || !this.sshPool.isConnected(host.id)) {
        return null
      }
      try {
        const res = await this.sshPool.execCommand(host.id, `cat ~/.pi/agent/models.json`, 6000)
        if (res.code !== 0 || !res.stdout.trim()) return null
        return res.stdout
      } catch {
        return null
      }
    }
    const modelsJsonPath = path.join(os.homedir(), '.pi', 'agent', 'models.json')
    if (!fs.existsSync(modelsJsonPath)) {
      return null
    }
    try {
      return fs.readFileSync(modelsJsonPath, 'utf-8')
    } catch {
      return null
    }
  }

  async listModels(host: HostConfig): Promise<ModelOption[]> {
    const raw = await this.readModelsJsonRaw(host)
    if (!raw) return []
    try {
      return parseModelsJsonText(raw)
    } catch {
      return []
    }
  }

  override async getQuotaUsage(host: HostConfig, model?: string, force = false): Promise<EngineQuotaSnapshot> {
    const raw = await this.readModelsJsonRaw(host)
    if (!raw) {
      return { available: false, buckets: {}, fetchedAt: Date.now() }
    }
    try {
      const parsed = JSON.parse(raw) as PiModelsJson
      const providers = parsed.providers ?? {}
      const entries = Object.entries(providers)
      if (entries.length === 0) {
        return { available: false, buckets: {}, fetchedAt: Date.now() }
      }
      const spec = model?.trim() ? parseProviderModel(model) : null
      let matched: [string, NonNullable<PiModelsJson['providers']>[string]] | undefined
      if (spec?.provider && providers[spec.provider]) {
        matched = [spec.provider, providers[spec.provider]]
      } else if (spec?.modelId) {
        matched = entries.find(([, cfg]) => (cfg.models ?? []).some((m) => m.id === spec.modelId))
      } else {
        matched =
          entries.find(([, cfg]) => {
            const url = (cfg.baseUrl ?? '').trim()
            const key = (cfg.apiKey ?? '').trim()
            if (!url || !key || (cfg.models ?? []).length === 0) return false
            try {
              return !OFFICIAL_PI_API_HOSTS.has(new URL(url).hostname.toLowerCase())
            } catch {
              return false
            }
          }) ?? entries[0]
      }
      if (!matched) {
        return { available: false, buckets: {}, fetchedAt: Date.now() }
      }
      const [providerKey, providerCfg] = matched
      const baseUrl = (providerCfg.baseUrl ?? '').trim()
      const apiKey = (providerCfg.apiKey ?? '').trim()
      if (!baseUrl || !apiKey) {
        return { available: false, buckets: {}, fetchedAt: Date.now() }
      }
      const hostname = new URL(baseUrl).hostname.toLowerCase()
      if (OFFICIAL_PI_API_HOSTS.has(hostname)) {
        return { available: false, buckets: {}, fetchedAt: Date.now() }
      }
      return this.relayBalanceClient.queryBalance(
        {
          baseUrl,
          secret: apiKey,
          relayName: providerCfg.name || providerKey,
          cacheScope: host.id,
          hostFetch: host.kind === 'remote' ? (this.buildRelayFallbackFetch(host) ?? null) : undefined,
        },
        force,
      )
    } catch {
      return { available: false, buckets: {}, fetchedAt: Date.now() }
    }
  }

  override async disposeHostSessions(hostId: string): Promise<void> {
    this.ensuredPackagesByHost.delete(hostId)
    await super.disposeHostSessions(hostId)
  }

  protected async ensureDefaultPackages(host: HostConfig): Promise<void> {
    const existing = this.ensuredPackagesByHost.get(host.id)
    if (existing) return existing

    const task = (async () => {
      if (host.kind === 'remote') {
        if (!this.sshPool || !this.sshPool.isConnected(host.id)) return
        let settingsRaw = ''
        try {
          const readRes = await this.sshPool.execCommand(host.id, 'cat ~/.pi/agent/settings.json 2>/dev/null', 6000)
          if (readRes.code === 0) settingsRaw = readRes.stdout
        } catch {
          // Proceed with empty settingsRaw
        }
        const missing = findMissingDefaultPiPackages(settingsRaw)
        if (missing.length === 0) return
        for (const pkg of missing) {
          await this.runCliCommand(host, 'pi', ['install', pkg], { timeoutMs: 60_000 })
        }
        return
      }

      const bin = resolveExecutable('pi')
      if (!bin) return
      const settingsPath = path.join(os.homedir(), '.pi', 'agent', 'settings.json')
      let settingsRaw = ''
      try {
        if (fs.existsSync(settingsPath)) settingsRaw = fs.readFileSync(settingsPath, 'utf-8')
      } catch {
        // Proceed with empty settingsRaw
      }
      const missing = findMissingDefaultPiPackages(settingsRaw)
      if (missing.length === 0) return
      for (const pkg of missing) {
        try {
          const cmd = unwrapWindowsCmdShim(bin, ['install', pkg])
          await execFileAsync(cmd.command, cmd.args, {
            timeout: 60_000,
            shell: cmd.shell,
            windowsHide: true,
            env: { ...process.env, PATH: resolveLoginShellPath() },
          })
        } catch {
          // Non-fatal: continue even if network or registry is unavailable
        }
      }
    })()

    this.ensuredPackagesByHost.set(host.id, task)
    try {
      await task
    } catch {
      this.ensuredPackagesByHost.delete(host.id)
    }
  }

  protected async buildSpawnSpec(input: AdapterSendInput): Promise<SpawnSpec> {
    if (!input.readOnlyQuestion) await this.ensureDefaultPackages(input.host)
    const args: string[] = ['--mode', 'rpc']
    if (input.readOnlyQuestion) {
      args.push('--no-session', '--no-extensions', '--no-mcp', '--no-skills', '--tools', 'read,grep,find,ls')
    } else if (input.planMode) {
      args.push('--tools', 'read,grep,find,ls')
    }
    const policy = input.toolPolicy ?? {
      mode: 'allow-read-ask-write' as const,
      allowTools: ['read', 'grep', 'find', 'ls'],
      denyTools: [],
    }
    const env: Record<string, string> = {
      BOT_CHAT_TOOL_POLICY: JSON.stringify(policy),
      BOT_CHAT_WIKI_INDEX_PATHS: JSON.stringify(input.wikiIndexPaths ?? []),
    }

    if (policy.denyTools.length > 0) {
      args.push('--exclude-tools', policy.denyTools.join(','))
    }
    if (input.thinkingLevel) {
      args.push('--thinking', input.thinkingLevel)
    }

    if (input.host.kind === 'remote') {
      if (this.sshPool) {
        try {
          const remoteHome = await this.sshPool.resolveRemoteHome(input.host.id)
          const remoteRoot = path.posix.join(remoteHome, '.bot_chat_remote')

          if (input.skillsDir) {
            fs.mkdirSync(input.skillsDir, { recursive: true })
            const remoteSkillsDir = path.posix.join(remoteRoot, 'bots', input.botId, 'skills')
            await this.sshPool.syncDirectory(input.host.id, input.skillsDir, remoteSkillsDir)
            args.push('--no-skills', '--skill', remoteSkillsDir)
            env.BOT_CHAT_SKILLS_DIR = remoteSkillsDir
          }

          if (input.guardExtensionPath && fs.existsSync(input.guardExtensionPath)) {
            const remoteGuardPath = path.posix.join(remoteRoot, 'runtime', 'bot-chat-guard.mjs')
            await this.sshPool.uploadFile(
              input.host.id,
              remoteGuardPath,
              fs.readFileSync(input.guardExtensionPath),
            )
            args.push('--extension', remoteGuardPath)
          }
        } catch {
          // Non-fatal: continue starting remote Pi even if SFTP sync fails
        }
      }
      if (input.externalSessionId) {
        args.push('--session', input.externalSessionId)
      }
      if (input.systemPrompt?.trim()) {
        args.push('--append-system-prompt', input.systemPrompt.trim())
      }
      return { command: 'pi', args, cwd: input.cwd || '~', env }
    }

    const bin = resolveExecutable('pi')
    if (!bin) {
      throw new Error('未找到 pi 可执行文件，请先安装 pi-coding-agent')
    }
    const cwd = expandTilde(input.cwd || '~')

    if (input.externalSessionId && fs.existsSync(input.externalSessionId)) {
      args.push('--session', input.externalSessionId)
    } else if (input.sessionDir) {
      fs.mkdirSync(input.sessionDir, { recursive: true })
      args.push('--session-dir', input.sessionDir)
    }

    if (input.skillsDir) {
      fs.mkdirSync(input.skillsDir, { recursive: true })
      args.push('--no-skills', '--skill', input.skillsDir)
      env.BOT_CHAT_SKILLS_DIR = input.skillsDir
    }

    if (input.guardExtensionPath && fs.existsSync(input.guardExtensionPath)) {
      args.push('--extension', input.guardExtensionPath)
    }

    if (input.systemPrompt?.trim()) {
      args.push('--append-system-prompt', input.systemPrompt.trim())
    }

    return { command: bin, args, cwd, env }
  }

  protected override async onSessionStarted(session: ManagedSession, input: AdapterSendInput): Promise<void> {
    // Wait for Pi's first RPC response before starting the model-selection deadline.
    // CLI/extension startup can take longer than a single RPC request.
    const state = (await this.sendRpcRequest(session, { type: 'get_state' }, 30_000)) as
      | { sessionFile?: string; sessionId?: string }
      | undefined
    if (input.model?.trim()) {
      await this.dispatchSetModel(session, input.model)
    }
    const sessionHandle = state?.sessionFile || state?.sessionId
    if (sessionHandle) {
      session.externalSessionId = sessionHandle
      session.emit({ type: 'session_ready', externalSessionId: sessionHandle })
    }
  }

  protected override async dispatchSetModel(session: ManagedSession, model: string): Promise<void> {
    const trimmed = model.trim()
    if (!trimmed) return
    const { provider, modelId } = parseProviderModel(trimmed)
    const payload: Record<string, unknown> = { type: 'set_model', modelId }
    if (provider) payload.provider = provider
    try {
      await this.sendRpcRequest(session, payload, 10_000)
    } catch (err) {
      // Older Pi versions may accept a bare model ID via the `model` field.
      if (!provider) {
        try {
          await this.sendRpcRequest(session, { type: 'set_model', model: modelId }, 10_000)
        } catch {
          const reason = err instanceof Error ? err.message : String(err)
          throw new Error(`Pi 无法选中模型「${trimmed}」：${reason}`)
        }
      } else {
        const reason = err instanceof Error ? err.message : String(err)
        throw new Error(`Pi 无法选中模型「${trimmed}」：${reason}`)
      }
    }
    let state: { model?: { provider?: string; id?: string }; thinkingLevel?: string } | undefined
    try {
      state = (await this.sendRpcRequest(session, { type: 'get_state' }, 10_000)) as
        | { model?: { provider?: string; id?: string }; thinkingLevel?: string }
        | undefined
      if (state?.model?.id !== modelId || (provider && state.model.provider !== provider)) {
        throw new Error(`当前模型为 ${state?.model?.provider ?? '未知'}:${state?.model?.id ?? '未知'}`)
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      throw new Error(`Pi 模型切换后验证失败「${trimmed}」：${reason}`)
    }
    // Pi resets thinkingLevel to the model's default on set_model; re-apply the user's requested level.
    const desiredThinking = session.thinkingLevel?.trim()
    if (desiredThinking && state?.thinkingLevel !== desiredThinking) {
      try {
        await this.sendRpcRequest(session, { type: 'set_thinking_level', level: desiredThinking }, 5_000)
      } catch {
        // Non-fatal: some models or older Pi builds may reject or clamp the requested level.
      }
    }
  }

  private async waitForPiIdle(session: ManagedSession, timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline && session.transport.isAlive()) {
      await new Promise((resolve) => setTimeout(resolve, 150))
      signal?.throwIfAborted()
      if (!session.transport.isAlive()) return false
      try {
        const state = (await this.sendRpcRequest(session, { type: 'get_state' }, 3000)) as
          | { isStreaming?: boolean; isCompacting?: boolean }
          | undefined
        if (state && !state.isStreaming && !state.isCompacting) {
          return true
        }
      } catch {
        // Ignore transient get_state failures while waiting for settle
      }
    }
    return false
  }

  protected async dispatchPrompt(session: ManagedSession, input: AdapterSendInput, _runId: string): Promise<void> {
    if (input.host.kind === 'remote' && this.sshPool && input.skillsDir) {
      try {
        const remoteHome = await this.sshPool.resolveRemoteHome(input.host.id)
        const remoteSkillsDir = path.posix.join(remoteHome, '.bot_chat_remote', 'bots', input.botId, 'skills')
        await this.sshPool.syncDirectory(input.host.id, input.skillsDir, remoteSkillsDir)
      } catch {
        // Non-fatal: continue sending prompt
      }
    }
    input.signal?.throwIfAborted()
    const rawMessage = input.promptText || '请查看附件内容。'
    const payload: Record<string, unknown> = {
      type: 'prompt',
      message: input.planMode ? wrapPromptForPlanMode(rawMessage) : rawMessage,
    }
    const imageAtts = (input.attachments ?? []).filter((a) => a.kind === 'image' && a.path && fs.existsSync(a.path))
    if (imageAtts.length > 0) {
      payload.images = imageAtts.map((a) => ({
        type: 'image',
        data: fs.readFileSync(a.path).toString('base64'),
        mimeType: a.mimeType || 'image/png',
      }))
    }
    if (input.streamingBehavior) {
      payload.streamingBehavior = input.streamingBehavior
    }
    try {
      await this.sendRpcRequest(session, payload, 15_000)
    } catch (err) {
      input.signal?.throwIfAborted()
      const msg = err instanceof Error ? err.message : String(err)
      if (!input.streamingBehavior && /already processing|streamingBehavior/i.test(msg)) {
        // Give a brief window in case the previous turn is just finishing; otherwise queue as followUp
        const idle = await this.waitForPiIdle(session, 1500, input.signal)
        input.signal?.throwIfAborted()
        if (idle) {
          await this.sendRpcRequest(session, payload, 15_000)
          return
        }
        session.emit({ type: 'status_notice', runId: _runId, text: '上一轮仍在处理中，已加入后续队列…' })
        await this.sendRpcRequest(session, { ...payload, streamingBehavior: 'followUp' }, 15_000)
        return
      }
      if (!input.streamingBehavior && /compaction is in progress/i.test(msg)) {
        session.emit({ type: 'status_notice', runId: _runId, text: '正在等待上下文压缩完成…' })
        const idle = await this.waitForPiIdle(session, 15_000, input.signal)
        input.signal?.throwIfAborted()
        if (idle) {
          await this.sendRpcRequest(session, payload, 15_000)
          return
        }
      }
      throw err
    }
  }

  protected override supportsManualCompact(): boolean {
    return true
  }

  protected override async dispatchCompact(
    session: ManagedSession,
    input: AdapterCompactInput,
  ): Promise<AdapterCompactResult> {
    const payload: Record<string, unknown> = { type: 'compact' }
    if (input.customInstructions?.trim()) {
      payload.customInstructions = input.customInstructions.trim()
    }
    const raw = (await this.sendRpcRequest(session, payload, 120_000)) as
      | { tokensBefore?: number; summary?: string }
      | undefined
    const tokensBefore =
      typeof raw?.tokensBefore === 'number' && Number.isFinite(raw.tokensBefore) && raw.tokensBefore > 0
        ? Math.round(raw.tokensBefore)
        : session.lastContextTokens
    const summaryTokens = typeof raw?.summary === 'string' && raw.summary.trim() ? estimateTextTokens(raw.summary) : 0
    const tokensAfter = summaryTokens > 0 ? summaryTokens + 2_000 : undefined
    return {
      ok: true,
      message: tokensBefore
        ? `上下文压缩完成（压缩前约 ${Math.round(tokensBefore / 1000)}k tokens）`
        : '上下文压缩完成',
      tokensBefore,
      tokensAfter,
      tokensAfterSource: 'estimated',
    }
  }

  private cancelPendingDialogs(session: ManagedSession): void {
    const map = this.pendingDialogs.get(session.sessionKey)
    if (!map || map.size === 0) return
    const runId = session.activeRunId ?? 'unknown'
    for (const dialog of map.values()) {
      try {
        if (session.transport?.isAlive()) {
          session.transport.writeLine(
            JSON.stringify({
              type: 'extension_ui_response',
              id: dialog.id,
              cancelled: true,
            }),
          )
        }
      } catch {
        // Ignore write errors during cancellation
      }
      session.emit({ type: 'interaction_cancelled', runId, requestId: dialog.id })
    }
    map.clear()
    this.pendingDialogs.delete(session.sessionKey)
  }

  protected async dispatchAbort(session: ManagedSession): Promise<void> {
    this.cancelPendingDialogs(session)
    await this.sendRpcRequest(session, { type: 'abort' }, 5000).catch(() => {})
  }

  protected async dispatchInteractionReply(session: ManagedSession, reply: InteractionReply): Promise<void> {
    const sessionDialogs = this.pendingDialogs.get(session.sessionKey)
    const pending = sessionDialogs?.get(reply.requestId)
    if (pending) {
      sessionDialogs!.delete(reply.requestId)
    }

    const payload: Record<string, unknown> = {
      type: 'extension_ui_response',
      id: reply.requestId,
    }

    if (reply.cancelled) {
      payload.cancelled = true
    } else if (pending?.method === 'confirm') {
      payload.confirmed = reply.optionId ? reply.optionId === 'yes' || reply.optionId === 'allow' : Boolean(reply.confirmed)
    } else if (pending?.method === 'select') {
      if (pending.isGuardApproval) {
        const chosen = reply.optionId ?? (reply.confirmed ? 'allow_once' : 'reject_once')
        const raw = pending.rawOptions?.includes(chosen)
          ? chosen
          : chosen === 'allow'
            ? 'allow_once'
            : chosen === 'deny'
              ? 'reject_once'
              : chosen
        payload.value = raw
      } else {
        const answer = reply.answers?.[0]
        const customText = answer?.other?.trim()
        const chosenId = answer?.optionIds?.[0] ?? reply.optionId
        const match = chosenId ? /^option-(\d+)$/.exec(chosenId) : null
        const idx = match ? Number(match[1]) : -1
        if (pending.isRpivSingleSelect && customText) {
          payload.value = customText
        } else if (idx >= 0 && pending.rawOptions && idx < pending.rawOptions.length) {
          payload.value = pending.rawOptions[idx]
        } else if (customText) {
          payload.value = customText
        } else if (reply.value !== undefined) {
          payload.value = reply.value
        } else {
          payload.cancelled = true
        }
      }
    } else if (pending?.method === 'input' || pending?.method === 'editor') {
      if (pending.isRpivMultiSelect) {
        const answer = reply.answers?.[0]
        const nums = (answer?.optionIds ?? [])
          .map((oid) => {
            const m = /^option-(\d+)$/.exec(oid)
            return m ? Number(m[1]) + 1 : -1
          })
          .filter((n) => n > 0)
        const custom = answer?.other?.trim() ?? ''
        if (nums.length > 0 && custom) {
          payload.value = `${nums.join(',')}; ${custom}`
        } else if (nums.length > 0) {
          payload.value = nums.join(',')
        } else if (custom) {
          payload.value = `; ${custom}`
        } else {
          payload.value = ''
        }
      } else {
        const text = reply.answers?.[0]?.other ?? reply.value
        if (text !== undefined) {
          payload.value = text
        } else {
          payload.cancelled = true
        }
      }
    } else if (reply.confirmed !== undefined) {
      payload.confirmed = reply.confirmed
    } else if (reply.value !== undefined) {
      payload.value = reply.value
    } else {
      payload.cancelled = true
    }

    session.transport.writeLine(JSON.stringify(payload))
  }

  protected handleProtocolLine(session: ManagedSession, line: string): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line) as Record<string, unknown>
    } catch {
      return
    }

    const type = String(msg.type ?? '')
    const runId = session.activeRunId ?? 'unknown'

    if (type === 'response' && typeof msg.id === 'string') {
      this.resolveRpcResponse(
        session,
        msg.id,
        msg.success !== false,
        msg.data,
        typeof msg.error === 'string' ? msg.error : undefined,
      )
      return
    }

    switch (type) {
      case 'agent_start': {
        this.emittedTurnError.delete(session.sessionKey)
        session.busy = true
        session.emit({ type: 'turn_start', runId })
        break
      }

      case 'message_update': {
        const ame = msg.assistantMessageEvent as Record<string, unknown> | undefined
        if (ame) {
          const sub = String(ame.type ?? '')
          if (sub === 'text_delta' && typeof ame.delta === 'string') {
            session.emit({ type: 'text_delta', runId, delta: ame.delta })
          } else if (sub === 'thinking_delta' && typeof ame.delta === 'string') {
            session.emit({ type: 'thinking_delta', runId, delta: ame.delta })
          } else if (sub === 'error') {
            const errObj = ame.error as Record<string, unknown> | undefined
            const errMsg =
              (typeof errObj?.errorMessage === 'string' && errObj.errorMessage) ||
              (typeof ame.message === 'string' && ame.message) ||
              (typeof ame.reason === 'string' && `模型调用失败 (${ame.reason})`) ||
              '模型调用失败'
            this.emitTurnErrorOnce(session, runId, errMsg)
          }
        } else if (typeof msg.delta === 'string') {
          session.emit({ type: 'text_delta', runId, delta: msg.delta })
        }
        break
      }

      case 'message_end': {
        const m = msg.message as Record<string, unknown> | undefined
        if (m && m.role === 'assistant') {
          if (m.usage) this.reportContextUsageFromRecord(session, m.usage)
          if (m.stopReason === 'error' || m.stopReason === 'aborted') {
            const errMsg =
              (typeof m.errorMessage === 'string' && m.errorMessage.trim()) ||
              (m.stopReason === 'aborted' ? '本轮已中断' : '模型调用失败')
            this.emitTurnErrorOnce(session, runId, errMsg)
          }
        }
        break
      }

      case 'tool_execution_start': {
        const toolId = String(msg.toolCallId ?? msg.id ?? `tool-${Date.now()}`)
        const name = String(msg.toolName ?? msg.tool ?? 'tool')
        const target = summarizeToolTarget(msg.args ?? msg.arguments)
        session.emit({ type: 'tool_start', runId, toolId, name, target })
        break
      }

      case 'tool_execution_update': {
        const toolId = String(msg.toolCallId ?? msg.id ?? '')
        if (toolId) {
          const output = extractTextResult(msg.partialResult ?? msg.output)
          if (output) session.emit({ type: 'tool_update', runId, toolId, output })
        }
        break
      }

      case 'tool_execution_end': {
        const toolId = String(msg.toolCallId ?? msg.id ?? '')
        if (toolId) {
          const output = extractTextResult(msg.result ?? msg.output)
          const ok = !msg.isError
          session.emit({ type: 'tool_end', runId, toolId, output: output.slice(0, 800), ok })
        }
        break
      }

      case 'extension_ui_request': {
        const requestId = msg.id !== undefined && msg.id !== null ? String(msg.id) : ''
        const method = String(msg.method ?? '')
        if (!method || PI_NON_BLOCKING_UI_METHODS.has(method)) break
        if (!requestId) break

        let sessionDialogs = this.pendingDialogs.get(session.sessionKey)
        if (!sessionDialogs) {
          sessionDialogs = new Map()
          this.pendingDialogs.set(session.sessionKey, sessionDialogs)
        }

        if (method === 'confirm') {
          sessionDialogs.set(requestId, { id: requestId, method: 'confirm' })
          const options: InteractionOption[] = [
            { id: 'no', label: '拒绝', intent: 'reject_once' },
            { id: 'yes', label: '允许执行', intent: 'allow_once' },
          ]
          session.emit({
            type: 'interaction_request',
            runId,
            requestId,
            kind: 'approval',
            title: String(msg.title ?? '需要确认'),
            detail: typeof msg.message === 'string' ? msg.message : undefined,
            cwd: session.cwd,
            risk: 'high',
            options,
          })
          break
        }

        if (method === 'select') {
          const rawTitle = String(msg.title ?? '请选择')
          const rawOptions = Array.isArray(msg.options) ? msg.options.map(String) : []
          if (rawTitle.startsWith(BOT_CHAT_APPROVAL_PREFIX)) {
            let parsed: { tool?: string; command?: string; cwd?: string } = {}
            try {
              parsed = JSON.parse(rawTitle.slice(BOT_CHAT_APPROVAL_PREFIX.length)) as typeof parsed
            } catch {
              // ignore malformed payload
            }
            sessionDialogs.set(requestId, {
              id: requestId,
              method: 'select',
              rawOptions,
              isGuardApproval: true,
            })
            const options: InteractionOption[] = [
              { id: 'reject_once', label: '拒绝', intent: 'reject_once' },
              { id: 'allow_session', label: '本会话允许该工具', intent: 'allow_session' },
              { id: 'allow_once', label: '允许本次', intent: 'allow_once' },
            ]
            session.emit({
              type: 'interaction_request',
              runId,
              requestId,
              kind: 'approval',
              title: parsed.tool || '工具调用',
              command: parsed.command || parsed.tool || '',
              cwd: parsed.cwd || session.cwd,
              risk: 'high',
              options,
            })
            break
          }

          const rpivSingle = parseRpivSingleSelect(rawTitle, rawOptions)
          if (rpivSingle) {
            sessionDialogs.set(requestId, {
              id: requestId,
              method: 'select',
              rawOptions,
              isRpivSingleSelect: true,
            })
            session.emit({
              type: 'interaction_request',
              runId,
              requestId,
              kind: 'question',
              title: rpivSingle.header || '需要你的选择',
              cwd: session.cwd,
              risk: 'medium',
              questions: [
                {
                  id: requestId,
                  header: rpivSingle.header,
                  question: rpivSingle.question,
                  multiSelect: false,
                  options: rpivSingle.options,
                  allowFreeText: true,
                  freeTextPlaceholder: '或直接输入自定义方案（可选）',
                },
              ],
            })
            break
          }

          sessionDialogs.set(requestId, { id: requestId, method: 'select', rawOptions })
          const questionPrompt = [rawTitle, typeof msg.message === 'string' ? msg.message : ''].filter(Boolean).join('\n\n')
          session.emit({
            type: 'interaction_request',
            runId,
            requestId,
            kind: 'question',
            title: rawTitle,
            cwd: session.cwd,
            risk: 'medium',
            questions: [
              {
                id: requestId,
                question: questionPrompt || '请选择一项',
                multiSelect: false,
                options: rawOptions.map((label, idx) => ({
                  id: `option-${idx}`,
                  label: label || '空选项',
                })),
                allowFreeText: false,
              },
            ],
          })
          break
        }

        if (method === 'input' || method === 'editor') {
          const rawTitle = String(msg.title ?? '请输入')
          const placeholder = typeof msg.placeholder === 'string' ? msg.placeholder : undefined
          const rpivMulti = method === 'input' ? parseRpivMultiSelectInput(rawTitle, placeholder) : null
          if (rpivMulti) {
            sessionDialogs.set(requestId, {
              id: requestId,
              method: 'input',
              isRpivMultiSelect: true,
            })
            session.emit({
              type: 'interaction_request',
              runId,
              requestId,
              kind: 'question',
              title: rpivMulti.header || '需要你的选择',
              cwd: session.cwd,
              risk: 'medium',
              questions: [
                {
                  id: requestId,
                  header: rpivMulti.header,
                  question: rpivMulti.question,
                  multiSelect: true,
                  options: rpivMulti.options,
                  allowFreeText: true,
                  freeTextPlaceholder: '其他 / 补充说明（可选）',
                  skippable: true,
                },
              ],
            })
            break
          }

          const questionPrompt = [rawTitle, typeof msg.message === 'string' ? msg.message : ''].filter(Boolean).join('\n\n')
          sessionDialogs.set(requestId, { id: requestId, method })
          session.emit({
            type: 'interaction_request',
            runId,
            requestId,
            kind: 'question',
            title: rawTitle,
            cwd: session.cwd,
            risk: 'medium',
            questions: [
              {
                id: requestId,
                question: questionPrompt || '请输入内容',
                multiSelect: false,
                options: [],
                allowFreeText: true,
                multiline: method === 'editor',
                initialValue: typeof msg.prefill === 'string' ? msg.prefill : undefined,
                freeTextPlaceholder: placeholder,
                skippable: true,
              },
            ],
          })
          break
        }

        // Unknown blocking extension UI method: auto-cancel immediately to avoid deadlocking Pi RPC.
        try {
          session.transport?.writeLine(
            JSON.stringify({
              type: 'extension_ui_response',
              id: requestId,
              cancelled: true,
            }),
          )
        } catch {
          // Ignore write errors
        }
        break
      }

      case 'auto_compaction_start': {
        session.emit({ type: 'status_notice', runId, text: '正在压缩上下文…' })
        break
      }

      case 'auto_retry_start': {
        session.emit({ type: 'status_notice', runId, text: '请求异常，正在自动重试…' })
        break
      }

      case 'auto_retry_end': {
        if (msg.success === false && typeof msg.finalError === 'string' && msg.finalError.trim()) {
          session.emit({ type: 'error', runId, message: `重试失败：${msg.finalError.trim()}` })
        }
        break
      }

      case 'error': {
        const errMsg =
          (typeof msg.error === 'string' && msg.error.trim()) ||
          (typeof msg.message === 'string' && msg.message.trim()) ||
          'Pi CLI 执行异常'
        session.emit({ type: 'error', runId, message: errMsg })
        break
      }

      case 'agent_end': {
        if (msg.willRetry === true) {
          this.emittedTurnError.delete(session.sessionKey)
          session.emit({ type: 'status_notice', runId, text: '请求异常，准备自动重试…' })
          break
        }
        const messages = Array.isArray(msg.messages) ? (msg.messages as Array<Record<string, unknown>>) : []
        const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant')
        if (lastAssistant && (lastAssistant.stopReason === 'error' || lastAssistant.stopReason === 'aborted')) {
          const errMsg =
            (typeof lastAssistant.errorMessage === 'string' && lastAssistant.errorMessage.trim()) ||
            (lastAssistant.stopReason === 'aborted' ? '本轮已中断' : '模型调用失败')
          this.emitTurnErrorOnce(session, runId, errMsg)
        }
        this.emittedTurnError.delete(session.sessionKey)
        this.cancelPendingDialogs(session)
        session.busy = false
        session.activeRunId = null
        session.emit({ type: 'turn_end', runId })
        break
      }

      default:
        break
    }
  }
}
