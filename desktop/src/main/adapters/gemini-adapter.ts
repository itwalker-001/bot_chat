import { execFile } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { promisify } from 'util'
import {
  encodeOfficialModelId,
  encodeRelayModelId,
  OFFICIAL_PROFILE_ID,
  resolveEffectiveModelRoute,
} from '../../shared/cli-relay'
import type { EngineQuotaSnapshot } from '../../shared/composer-status'
import type { AdapterCapabilities, AdapterHealth, ModelOption } from '../../shared/events'
import type { EngineId, HostConfig } from '../../shared/types'
import { expandTilde, resolveExecutable, resolveLoginShellPath, unwrapWindowsCmdShim } from '../runtime/path-resolver'
import type { SshPool } from '../runtime/ssh-pool'
import type { CliRelayStore } from '../storage/cli-relay-store'
import {
  cancelPendingAcpInteractions,
  describeAbnormalAcpStopReason,
  handleAcpIncomingRequest,
  handleAcpSessionUpdateNotification,
  replyToAcpInteraction,
  type PendingAcpInteraction,
} from './acp-helpers'
import { getAdapterClientVersion, resolveSessionCwd } from './adapter-utils'
import {
  BaseAgentAdapter,
  SessionNotReadyError,
  shellQuote,
  type AdapterSendInput,
  type InteractionReply,
  type ManagedSession,
} from './base-adapter'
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

const OFFICIAL_GEMINI_ENV: Record<string, string> = {
  GEMINI_CLI_AUTH_OVERRIDE: 'oauth-personal',
  GOOGLE_GEMINI_BASE_URL: '',
  GEMINI_API_KEY: '',
  GEMINI_MODEL: '',
}

interface GeminiSessionConfig {
  externalSessionId?: string
  permissionMode: 'allow-all' | 'allow-read-ask-write' | 'ask'
  model?: string
}

interface GeminiAcpState {
  sessionId: string
  permissionMode: 'allow-all' | 'allow-read-ask-write' | 'ask'
  systemInjected: boolean
  nextRpcId: number
  pendingClientRpc: Map<
    string,
    {
      resolve: (result: unknown) => void
      reject: (err: Error) => void
      timer?: NodeJS.Timeout
    }
  >
}

/**
 * Gemini CLI adapter using native Agent Client Protocol (`gemini --acp`)
 * for persistent multi-turn sessions, streaming, tool approvals (`session/request_permission`),
 * and interactive form prompts (`elicitation/create`).
 */
export class GeminiAdapter extends BaseAgentAdapter {
  readonly id: EngineId = 'gemini'
  private readonly pendingConfigs = new Map<string, GeminiSessionConfig>()
  private readonly acpStates = new WeakMap<ManagedSession, GeminiAcpState>()
  private readonly startedTools = new Map<string, Set<string>>()
  private readonly pendingInteractions = new Map<string, Map<string, PendingAcpInteraction>>()
  private readonly cliRelayStore?: CliRelayStore

  constructor(sshPool?: SshPool, cliRelayStore?: CliRelayStore) {
    super(sshPool)
    this.cliRelayStore = cliRelayStore
  }

  override getSessionRouteKey(hostId: string, model?: string): string {
    if (!this.cliRelayStore) return ''
    const cfg = this.cliRelayStore.getResolvedConfig(hostId, 'gemini')
    const enabledRelayIds = cfg.relays.filter((r) => r.enabled).map((r) => r.id)
    const disabledRelayIds = cfg.relays.filter((r) => !r.enabled).map((r) => r.id)
    try {
      return resolveEffectiveModelRoute(
        model,
        cfg.activeProfileId,
        enabledRelayIds,
        cfg.officialEnabled,
        disabledRelayIds,
      ).routeKey
    } catch {
      return 'invalid'
    }
  }

  override async getQuotaUsage(host: HostConfig, model?: string, force = false): Promise<EngineQuotaSnapshot> {
    return this.queryCliRelayBalance(this.cliRelayStore, 'gemini', host, model, force)
  }

  getCapabilities(): AdapterCapabilities {
    return {
      streaming: true,
      sessionResume: true,
      terminalAttach: true,
      customModelId: true,
      toolApproval: true,
      hotModelSwitch: false,
    }
  }

  protected override getUnsupportedCompactMessage(): string {
    return '当前 Gemini CLI（ACP 协议）暂不支持手动压缩上下文'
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

  private async listOfficialModels(host: HostConfig, isolateOfficial: boolean): Promise<ModelOption[]> {
    const configuredModel = isolateOfficial ? '' : await this.readConfiguredModel(host)
    try {
      const result = await this.runCliCommand(host, 'gemini', ['--list-models'], {
        env: isolateOfficial ? OFFICIAL_GEMINI_ENV : undefined,
        timeoutMs: 15_000,
      })
      if (!result.ok) return pinConfiguredModel(FALLBACK_MODELS, configuredModel)
      const raw = result.stdout
      const models = parseGeminiModels(raw)
      return pinConfiguredModel(models.length ? models : FALLBACK_MODELS, configuredModel)
    } catch {
      // Older CLIs do not expose --list-models; custom model IDs remain available.
      return pinConfiguredModel(FALLBACK_MODELS, configuredModel)
    }
  }

  async listModels(host: HostConfig): Promise<ModelOption[]> {
    if (!this.cliRelayStore) {
      const [configuredModel, gatewayModels] = await Promise.all([
        this.readConfiguredModel(host),
        this.fetchGatewayModels(host),
      ])
      if (gatewayModels.length > 0) {
        return pinConfiguredModel(gatewayModels, configuredModel)
      }
      return this.listOfficialModels(host, false)
    }

    const cfg = this.cliRelayStore.getResolvedConfig(host.id, 'gemini')
    const enabledRelays = cfg.relays.filter((r) => r.enabled)
    const includeOfficial =
      cfg.officialEnabled && (cfg.coexistInModelPicker || cfg.activeProfileId === OFFICIAL_PROFILE_ID)
    const officialRaw = includeOfficial ? await this.listOfficialModels(host, true) : []
    const officialModels: ModelOption[] = officialRaw.map((m) => ({
      ...m,
      id: encodeOfficialModelId(m.modelId),
      provider: '官方',
    }))

    const buildRelayOptions = (relay: typeof cfg.relays[number]): ModelOption[] => {
      const ids = relay.models.length > 0 ? relay.models : ['auto']
      return ids.map((mid) => {
        const meta = relay.modelMeta?.[mid]
        return {
          id: encodeRelayModelId(relay.id, mid),
          provider: relay.name,
          modelId: mid,
          label: meta?.name || (mid === 'auto' && relay.models.length === 0 ? '默认模型 (auto)' : mid),
          supportedEfforts: [],
          ...(meta?.contextWindow ? { contextWindow: meta.contextWindow } : {}),
        }
      })
    }

    if (!cfg.coexistInModelPicker) {
      if (cfg.activeProfileId === OFFICIAL_PROFILE_ID) {
        return officialModels
      }
      const activeRelay = enabledRelays.find((r) => r.id === cfg.activeProfileId)
      return activeRelay ? buildRelayOptions(activeRelay) : officialModels
    }

    const out: ModelOption[] = []
    if (cfg.activeProfileId === OFFICIAL_PROFILE_ID) {
      out.push(...officialModels)
      for (const relay of enabledRelays) {
        out.push(...buildRelayOptions(relay))
      }
    } else {
      const activeRelay = enabledRelays.find((r) => r.id === cfg.activeProfileId)
      if (activeRelay) out.push(...buildRelayOptions(activeRelay))
      out.push(...officialModels)
      for (const relay of enabledRelays) {
        if (relay.id !== cfg.activeProfileId) {
          out.push(...buildRelayOptions(relay))
        }
      }
    }
    return out
  }

  protected override resolveConfiguredModelContextWindow(hostId: string, model?: string): number | undefined {
    return this.cliRelayStore?.resolveConfiguredContextWindow(hostId, 'gemini', model)
  }

  protected async buildSpawnSpec(input: AdapterSendInput): Promise<SpawnSpec> {
    if (input.toolPolicy?.denyTools?.length) {
      throw new Error('Gemini CLI 适配器暂不支持逐工具禁用规则，拒绝启动以避免绕过权限策略。')
    }
    const args = ['--acp']
    let env: Record<string, string> | undefined
    let effectiveModel = input.model?.trim() ?? ''

    if (this.cliRelayStore) {
      const cfg = this.cliRelayStore.getResolvedConfig(input.host.id, 'gemini')
      const enabledRelayIds = cfg.relays.filter((r) => r.enabled).map((r) => r.id)
      const disabledRelayIds = cfg.relays.filter((r) => !r.enabled).map((r) => r.id)
      const route = resolveEffectiveModelRoute(
        input.model,
        cfg.activeProfileId,
        enabledRelayIds,
        cfg.officialEnabled,
        disabledRelayIds,
      )
      effectiveModel = route.rawModelId
      if (route.mode === 'relay') {
        const relay = cfg.relays.find((r) => r.id === route.relayId)
        if (!relay) {
          throw new Error('所选 Gemini 中转站配置不存在，请在适配器设置中检查。')
        }
        if (!relay.secret) {
          throw new Error(`Gemini 中转站「${relay.name}」未配置 API Key。`)
        }
        env = {
          GEMINI_CLI_AUTH_OVERRIDE: 'gemini-api-key',
          GOOGLE_GEMINI_BASE_URL: relay.baseUrl,
          GEMINI_API_KEY: relay.secret,
          GEMINI_MODEL: '',
        }
      } else {
        env = { ...OFFICIAL_GEMINI_ENV }
      }
    }

    if (effectiveModel) args.push('--model', effectiveModel)

    const sessionId = input.externalSessionId?.trim()
    // Never accept "latest", numeric indexes or a foreign engine's session path.
    if (sessionId) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) {
        throw new Error('无效的 Gemini 会话 ID，请新建会话后重试。')
      }
    }

    const permissionMode = input.toolPolicy?.mode ?? 'allow-read-ask-write'
    args.push(
      '--approval-mode',
      input.readOnlyQuestion || input.planMode ? 'plan' : permissionMode === 'allow-all' ? 'yolo' : 'default',
    )
    if (input.historyPath) args.push('--include-directories', path.dirname(input.historyPath))

    this.pendingConfigs.set(input.sessionKey, {
      externalSessionId: sessionId || undefined,
      permissionMode,
      model: effectiveModel || undefined,
    })

    if (input.host.kind === 'remote') {
      return { command: 'gemini', args, cwd: input.cwd || '~', ...(env ? { env } : {}) }
    }
    const bin = resolveExecutable('gemini')
    if (!bin) throw new Error('未找到 gemini 可执行文件，请先安装并登录 Gemini CLI')
    const cwd = expandTilde(input.cwd || '~')
    return { command: bin, args, cwd, ...(env ? { env } : {}) }
  }

  private createAcpState(session: ManagedSession): GeminiAcpState {
    const state: GeminiAcpState = {
      sessionId: '',
      permissionMode: 'allow-read-ask-write',
      systemInjected: false,
      nextRpcId: 1,
      pendingClientRpc: new Map(),
    }
    this.acpStates.set(session, state)
    return state
  }

  private getOrCreateAcpState(session: ManagedSession): GeminiAcpState {
    let state = this.acpStates.get(session)
    if (!state) {
      state = this.createAcpState(session)
    }
    return state
  }

  private sendAcpRequest(
    session: ManagedSession,
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number | null = 30_000,
  ): Promise<unknown> {
    const state = this.getOrCreateAcpState(session)
    const id = state.nextRpcId++
    const key = String(id)
    return new Promise((resolve, reject) => {
      const timer =
        timeoutMs !== null
          ? setTimeout(() => {
              state.pendingClientRpc.delete(key)
              reject(new Error(`Gemini ACP 请求超时 (${method})`))
            }, timeoutMs)
          : undefined
      state.pendingClientRpc.set(key, { resolve, reject, timer })
      try {
        session.transport.writeLine(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            method,
            params,
          }),
        )
      } catch (err) {
        if (timer) clearTimeout(timer)
        state.pendingClientRpc.delete(key)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  private cleanupAcpState(session: ManagedSession, reason = 'Gemini ACP 会话已关闭'): void {
    const state = this.acpStates.get(session)
    if (state) {
      for (const pending of state.pendingClientRpc.values()) {
        if (pending.timer) clearTimeout(pending.timer)
        pending.reject(new Error(reason))
      }
      state.pendingClientRpc.clear()
      this.acpStates.delete(session)
    }
    const active = this.sessions.get(session.sessionKey)
    if (!active || active === session) {
      cancelPendingAcpInteractions(session, this.pendingInteractions)
      this.pendingConfigs.delete(session.sessionKey)
      this.startedTools.delete(session.sessionKey)
      this.pendingInteractions.delete(session.sessionKey)
    }
  }

  protected override isSessionReady(session: ManagedSession): boolean {
    return Boolean(this.acpStates.get(session)?.sessionId)
  }

  protected override onSessionDisposed(session: ManagedSession, reason: string): void {
    this.cleanupAcpState(session, reason || 'Gemini ACP 进程已退出')
  }

  protected override async onSessionStarted(session: ManagedSession, input: AdapterSendInput): Promise<void> {
    const config = this.pendingConfigs.get(session.sessionKey)
    const state = this.createAcpState(session)
    session.transport.onExit(() => this.cleanupAcpState(session, 'Gemini ACP 进程已退出'))

    await this.sendAcpRequest(
      session,
      'initialize',
      {
        protocolVersion: 1,
        clientCapabilities: {
          elicitation: { form: {} },
        },
        clientInfo: {
          name: 'bot-chat',
          version: getAdapterClientVersion(),
        },
      },
      15_000,
    )

    const sessionCwd = await resolveSessionCwd(input.host, session.cwd, this.sshPool)

    let acpSessionId = ''
    if (config?.externalSessionId) {
      try {
        const loadRes = (await this.sendAcpRequest(
          session,
          'session/load',
          {
            sessionId: config.externalSessionId,
            cwd: sessionCwd,
            mcpServers: [],
          },
          20_000,
        )) as Record<string, unknown> | undefined
        acpSessionId =
          typeof loadRes?.sessionId === 'string' && loadRes.sessionId
            ? loadRes.sessionId
            : config.externalSessionId
      } catch {
        // Session not found or expired: fall back to a fresh session
      }
    }

    if (!acpSessionId) {
      const newRes = (await this.sendAcpRequest(
        session,
        'session/new',
        {
          cwd: sessionCwd,
          mcpServers: [],
        },
        20_000,
      )) as Record<string, unknown> | undefined
      acpSessionId = typeof newRes?.sessionId === 'string' ? newRes.sessionId : ''
    }

    if (!acpSessionId) {
      throw new Error('Gemini ACP 未返回有效的 sessionId')
    }

    state.sessionId = acpSessionId
    state.permissionMode = config?.permissionMode ?? 'allow-read-ask-write'
    session.externalSessionId = acpSessionId
    session.emit({ type: 'session_ready', externalSessionId: acpSessionId })

    if (input.readOnlyQuestion || input.planMode) {
      await this.sendAcpRequest(session, 'session/set_mode', { sessionId: acpSessionId, modeId: 'plan' }, 10_000)
    } else if (config?.permissionMode === 'allow-all') {
      await this.sendAcpRequest(
        session,
        'session/set_mode',
        { sessionId: acpSessionId, modeId: 'yolo' },
        10_000,
      ).catch(() => {})
    }
    if (config?.model) {
      await this.sendAcpRequest(
        session,
        'session/set_model',
        { sessionId: acpSessionId, modelId: config.model },
        10_000,
      ).catch(() => {})
    }
  }

  override async disposeSession(sessionKey: string): Promise<void> {
    this.pendingConfigs.delete(sessionKey)
    await super.disposeSession(sessionKey)
  }

  protected override supportsDynamicPlanMode(): boolean {
    return true
  }

  protected override async dispatchSetPlanMode(session: ManagedSession, planMode: boolean): Promise<void> {
    const state = this.acpStates.get(session)
    if (!state?.sessionId) {
      throw new SessionNotReadyError('Gemini ACP 会话尚未就绪')
    }
    const modeId = planMode ? 'plan' : state.permissionMode === 'allow-all' ? 'yolo' : 'default'
    await this.sendAcpRequest(session, 'session/set_mode', { sessionId: state.sessionId, modeId }, 10_000)
  }

  protected override async dispatchSetModel(session: ManagedSession, _model: string): Promise<void> {
    await this.disposeSession(session.sessionKey)
  }

  protected async dispatchPrompt(session: ManagedSession, input: AdapterSendInput, runId: string): Promise<void> {
    const state = this.acpStates.get(session)
    if (!state?.sessionId) {
      throw new SessionNotReadyError('Gemini ACP 会话尚未就绪')
    }

    const shouldInjectSystem = Boolean(input.systemPrompt?.trim()) && !state.systemInjected
    const textContent = shouldInjectSystem
      ? `<system_context>\n${input.systemPrompt!.trim()}\n</system_context>\n\n${input.promptText}`
      : input.promptText
    if (shouldInjectSystem) {
      state.systemInjected = true
    }

    const promptBlocks: Array<Record<string, unknown>> = []
    const imageAtts = (input.attachments ?? []).filter((a) => a.kind === 'image' && a.path && fs.existsSync(a.path))
    for (const att of imageAtts) {
      promptBlocks.push({
        type: 'image',
        data: fs.readFileSync(att.path).toString('base64'),
        mimeType: att.mimeType || 'image/png',
      })
    }
    promptBlocks.push({
      type: 'text',
      text: textContent || '请查看附件内容。',
    })

    this.startedTools.set(session.sessionKey, new Set())
    session.emit({ type: 'turn_start', runId })

    void this.sendAcpRequest(
      session,
      'session/prompt',
      {
        sessionId: state.sessionId,
        prompt: promptBlocks,
      },
      null,
    )
      .then((res) => {
        if (session.activeRunId !== runId) return
        const rec = res && typeof res === 'object' ? (res as Record<string, unknown>) : undefined
        if (rec?.usage) this.reportContextUsageFromRecord(session, rec.usage)
        const stopReason = typeof rec?.stopReason === 'string' ? rec.stopReason : ''
        const stopNotice = describeAbnormalAcpStopReason(stopReason)
        cancelPendingAcpInteractions(session, this.pendingInteractions)
        this.startedTools.delete(session.sessionKey)
        session.busy = false
        session.activeRunId = null
        if (stopNotice) session.emit({ type: 'status_notice', runId, text: stopNotice })
        session.emit({
          type: 'turn_end',
          runId,
          aborted: stopReason === 'cancelled',
        })
      })
      .catch((err) => {
        if (session.activeRunId !== runId) return
        const msg = err instanceof Error ? err.message : String(err)
        cancelPendingAcpInteractions(session, this.pendingInteractions)
        this.startedTools.delete(session.sessionKey)
        session.busy = false
        session.activeRunId = null
        session.emit({ type: 'error', runId, message: msg })
        session.emit({ type: 'turn_end', runId, aborted: true })
      })
  }

  protected async dispatchAbort(session: ManagedSession): Promise<void> {
    cancelPendingAcpInteractions(session, this.pendingInteractions)
    const state = this.acpStates.get(session)
    if (state?.sessionId && session.transport?.isAlive()) {
      try {
        session.transport.writeLine(
          JSON.stringify({
            jsonrpc: '2.0',
            method: 'session/cancel',
            params: { sessionId: state.sessionId },
          }),
        )
      } catch {
        // Ignore write error
      }
    }
    this.startedTools.delete(session.sessionKey)
  }

  protected async dispatchInteractionReply(session: ManagedSession, reply: InteractionReply): Promise<void> {
    replyToAcpInteraction(session, this.pendingInteractions, reply)
  }

  protected handleProtocolLine(session: ManagedSession, line: string): void {
    let msg: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(line)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      msg = parsed as Record<string, unknown>
    } catch {
      return
    }

    if (msg.id !== undefined && msg.method === undefined) {
      const state = this.acpStates.get(session)
      const pending = state?.pendingClientRpc.get(String(msg.id))
      if (!pending) return
      state!.pendingClientRpc.delete(String(msg.id))
      if (pending.timer) clearTimeout(pending.timer)
      if (msg.error && typeof msg.error === 'object') {
        const errObj = msg.error as Record<string, unknown>
        const errMsg =
          (typeof errObj.message === 'string' && errObj.message) ||
          JSON.stringify(errObj)
        pending.reject(new Error(errMsg))
      } else {
        pending.resolve(msg.result)
      }
      return
    }

    if (msg.id !== undefined && typeof msg.method === 'string') {
      const params =
        msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params)
          ? (msg.params as Record<string, unknown>)
          : {}
      handleAcpIncomingRequest(
        session,
        this.pendingInteractions,
        msg.id as string | number,
        msg.method,
        params,
      )
      return
    }

    if (msg.method === 'session/update' && msg.params && typeof msg.params === 'object') {
      handleAcpSessionUpdateNotification(session, this.startedTools, msg.params as Record<string, unknown>)
    }
  }
}
