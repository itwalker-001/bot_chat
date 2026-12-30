import { execFile } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  encodeOfficialModelId,
  encodeRelayModelId,
  OFFICIAL_PROFILE_ID,
  resolveEffectiveModelRoute,
} from '../../shared/cli-relay'
import { buildQuotaBucketsSegments, parseAgyUsageJson, type EngineQuotaSnapshot } from '../../shared/composer-status'
import type { AdapterCapabilities, AdapterHealth, ModelOption } from '../../shared/events'
import type { EngineId, HostConfig, ThinkingLevel } from '../../shared/types'
import { expandTilde, resolveExecutable, resolveLoginShellPath, unwrapWindowsCmdShim } from '../runtime/path-resolver'
import type { SshPool } from '../runtime/ssh-pool'
import type { CliRelayStore, ResolvedCliRelayProfile } from '../storage/cli-relay-store'
import {
  cancelPendingAcpInteractions,
  describeAbnormalAcpStopReason,
  handleAcpIncomingRequest,
  handleAcpSessionUpdateNotification,
  parseAcpElicitationForm,
  replyToAcpInteraction,
  type PendingAcpInteraction,
} from './acp-helpers'
import { getAdapterClientVersion, resolveSessionCwd } from './adapter-utils'
import {
  BaseAgentAdapter,
  SessionNotReadyError,
  shellQuote,
  type AdapterCompactInput,
  type AdapterCompactResult,
  type AdapterSendInput,
  type InteractionReply,
  type ManagedSession,
} from './base-adapter'
import type { SpawnSpec } from './transport'

export { parseAcpElicitationForm }

const EFFORT_ORDER: ThinkingLevel[] = ['low', 'medium', 'high', 'xhigh']
const EFFORT_ID_RE = /^(.+)-(low|medium|high|xhigh)$/
const EFFORT_LABEL_RE = /\s*\((Low|Medium|High|XHigh)\)\s*$/i
const OFFICIAL_AGY_SETTINGS_JSON = JSON.stringify({ modelProvider: '' })
const OFFICIAL_AGY_ENV: Record<string, string> = {
  GOOGLE_GEMINI_BASE_URL: '',
  GEMINI_API_KEY: '',
}
const BUILTIN_AGY_GEMINI_MODEL_RE = /^gemini-(4-(neon|hydrogen|carbon|argon)|3\.(8|7|6)-flash|3\.1-pro)(-(low|medium|high|xhigh))?$/i

function defaultEffortsForAgyBase(baseId: string): ThinkingLevel[] {
  if (/^gemini-4-(neon|hydrogen)$/i.test(baseId)) {
    return ['low', 'medium', 'high', 'xhigh']
  }
  if (/^gemini-(4-(carbon|argon)|3\.(8|7|6)-flash)$/i.test(baseId)) {
    return ['low', 'medium', 'high']
  }
  if (/^gemini-3\.1-pro$/i.test(baseId)) {
    return ['low', 'high']
  }
  return []
}

function buildRelayAgyModels(relay: ResolvedCliRelayProfile): ModelOption[] {
  const rawList = relay.models.length > 0 ? relay.models : ['gemini-4-neon']
  const grouped = new Map<string, ModelOption>()
  const order: string[] = []

  for (const rawEntry of rawList) {
    const rawId = rawEntry.trim()
    if (!rawId) continue
    const match = rawId.match(EFFORT_ID_RE)
    if (match) {
      const baseId = match[1]
      const effort = match[2] as ThinkingLevel
      const fullId = encodeRelayModelId(relay.id, baseId)
      const baseMeta = relay.modelMeta?.[baseId]
      const rawMeta = relay.modelMeta?.[rawId]
      const labelCandidate = baseMeta?.name || rawMeta?.name
      const cwCandidate = baseMeta?.contextWindow || rawMeta?.contextWindow
      let existing = grouped.get(baseId)
      if (!existing) {
        existing = {
          id: fullId,
          modelId: baseId,
          label: labelCandidate || baseId,
          provider: relay.name,
          reasoning: true,
          supportedEfforts: [],
          effortModelMap: {},
          ...(cwCandidate ? { contextWindow: cwCandidate } : {}),
        }
        grouped.set(baseId, existing)
        order.push(baseId)
      } else {
        if (existing.label === baseId && labelCandidate) {
          existing.label = labelCandidate
        }
        if (!existing.contextWindow && cwCandidate) {
          existing.contextWindow = cwCandidate
        }
      }
      if (!existing.supportedEfforts!.includes(effort)) {
        existing.supportedEfforts!.push(effort)
        existing.supportedEfforts!.sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b))
      }
      existing.effortModelMap![effort] = rawId
      continue
    }

    const existing = grouped.get(rawId)
    if (!existing) {
      const defaults = defaultEffortsForAgyBase(rawId)
      const effortModelMap: Partial<Record<ThinkingLevel, string>> = {}
      for (const eff of defaults) {
        effortModelMap[eff] = `${rawId}-${eff}`
      }
      const meta = relay.modelMeta?.[rawId]
      grouped.set(rawId, {
        id: encodeRelayModelId(relay.id, rawId),
        modelId: rawId,
        label: meta?.name || rawId,
        provider: relay.name,
        reasoning: defaults.length > 0,
        ...(defaults.length > 0 ? { supportedEfforts: defaults, effortModelMap } : {}),
        ...(meta?.contextWindow ? { contextWindow: meta.contextWindow } : {}),
      })
      order.push(rawId)
    }
  }

  return order.map((k) => grouped.get(k)!).filter(Boolean)
}

interface AgyProfile {
  settingsPath?: string
  env: Record<string, string>
}

interface AgySessionConfig {
  concreteModel?: string
  effort?: ThinkingLevel
  permissionMode: 'allow-all' | 'allow-read-ask-write' | 'ask'
  systemPrompt?: string
  externalSessionId?: string
  useGeminiApiKeyAuth?: boolean
}

interface AcpSessionState {
  sessionId: string
  permissionMode: 'allow-all' | 'allow-read-ask-write' | 'ask'
  supportsSystemPromptAppend: boolean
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

/**
 * Antigravity (`agy`) CLI adapter using Agent Client Protocol (`agy acp`),
 * aligned with Orca's ACP architecture for streaming, tool calls,
 * interactive approvals (`session/request_permission`), and form questions (`elicitation/create`).
 */
export class AgyAdapter extends BaseAgentAdapter {
  readonly id: EngineId = 'agy'
  private cachedModels = new Map<string, { at: number; models: ModelOption[] }>()
  private cachedQuota = new Map<string, EngineQuotaSnapshot>()
  private inFlightQuota = new Map<string, Promise<EngineQuotaSnapshot>>()
  private pendingSessionConfigs = new Map<string, AgySessionConfig>()
  private acpStates = new WeakMap<ManagedSession, AcpSessionState>()
  private startedTools = new Map<string, Set<string>>()
  private pendingInteractions = new Map<string, Map<string, PendingAcpInteraction>>()
  private compactingSessions = new Set<string>()
  private readonly cliRelayStore?: CliRelayStore

  constructor(sshPool?: SshPool, cliRelayStore?: CliRelayStore) {
    super(sshPool)
    this.cliRelayStore = cliRelayStore
  }

  override getSessionRouteKey(hostId: string, model?: string): string {
    if (!this.cliRelayStore) return ''
    const cfg = this.cliRelayStore.getResolvedConfig(hostId, 'agy')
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

  private async loadProfile(host: HostConfig): Promise<AgyProfile> {
    if (host.kind === 'remote') {
      if (!this.sshPool?.isConnected(host.id)) return { env: {} }
      try {
        const result = await this.sshPool.execCommand(
          host.id,
          'bash -lc ' +
            shellQuote(
              'if [ -f "$HOME/.gemini/antigravity-cli/magpie-settings.json" ]; then printf "BOT_CHAT_AGY_PROFILE:%s\\n" "$HOME/.gemini/antigravity-cli/magpie-settings.json"; fi; if [ -f "$HOME/.gemini/.env" ]; then cat "$HOME/.gemini/.env"; fi',
            ),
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

  private async runAgyModelsCommand(
    host: HostConfig,
    args: string[],
    env: Record<string, string>,
  ): Promise<ModelOption[]> {
    const res = await this.runCliCommand(host, 'agy', args, {
      env: { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
      timeoutMs: host.kind === 'remote' ? 12_000 : 25_000,
    })
    return res.ok ? parseAgyModelsOutput(res.stdout) : []
  }

  private async runAgyUsageCommand(
    host: HostConfig,
    args: string[],
    env: Record<string, string>,
  ): Promise<EngineQuotaSnapshot> {
    const res = await this.runCliCommand(host, 'agy', args, {
      env: { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
      timeoutMs: 15_000,
    })
    if (!res.ok) {
      return { available: false, buckets: {}, fetchedAt: Date.now(), error: res.error }
    }
    return parseAgyUsageJson(res.stdout)
  }

  override async getQuotaUsage(host: HostConfig, model?: string, force = false): Promise<EngineQuotaSnapshot> {
    if (this.cliRelayStore) {
      const cfg = this.cliRelayStore.getResolvedConfig(host.id, 'agy')
      const enabledRelayIds = cfg.relays.filter((r) => r.enabled).map((r) => r.id)
      const disabledRelayIds = cfg.relays.filter((r) => !r.enabled).map((r) => r.id)
      try {
        const route = resolveEffectiveModelRoute(
          model,
          cfg.activeProfileId,
          enabledRelayIds,
          cfg.officialEnabled,
          disabledRelayIds,
        )
        if (route.mode === 'relay') {
          return this.queryCliRelayBalance(this.cliRelayStore, 'agy', host, model, force)
        }
        if (route.mode !== 'official') {
          return { available: false, buckets: {}, fetchedAt: Date.now() }
        }
      } catch {
        return { available: false, buckets: {}, fetchedAt: Date.now() }
      }
    }

    const withSegments = (snap: EngineQuotaSnapshot): EngineQuotaSnapshot =>
      snap.available
        ? { ...snap, segments: buildQuotaBucketsSegments(snap.buckets, model) }
        : snap

    const QUOTA_CACHE_TTL_MS = 60_000
    const cached = this.cachedQuota.get(host.id)
    if (!force && cached && Date.now() - cached.fetchedAt < QUOTA_CACHE_TTL_MS) {
      return withSegments(cached)
    }

    const existingFlight = this.inFlightQuota.get(host.id)
    if (existingFlight) {
      return existingFlight.then(withSegments)
    }

    const task = this.runAgyUsageCommand(
      host,
      ['--settings', OFFICIAL_AGY_SETTINGS_JSON, 'usage', '--json'],
      OFFICIAL_AGY_ENV,
    )
      .then((snapshot) => {
        if (snapshot.available) {
          this.cachedQuota.set(host.id, snapshot)
        } else if (cached && Date.now() - cached.fetchedAt < 5 * 60_000) {
          return cached
        }
        return snapshot
      })
      .finally(() => {
        this.inFlightQuota.delete(host.id)
      })

    this.inFlightQuota.set(host.id, task)
    return task.then(withSegments)
  }

  async listModels(host: HostConfig): Promise<ModelOption[]> {
    // Always query on refresh: the gateway catalog can change during a running session.
    this.cachedModels.delete(host.id)

    if (!this.cliRelayStore) {
      const profile = await this.loadProfile(host)
      const args = [...(profile.settingsPath ? ['--settings', profile.settingsPath] : []), 'models']
      const models = await this.runAgyModelsCommand(host, args, profile.env)
      if (models.length) this.cachedModels.set(host.id, { at: Date.now(), models })
      return models
    }

    const cfg = this.cliRelayStore.getResolvedConfig(host.id, 'agy')
    const enabledRelays = cfg.relays.filter((r) => r.enabled)
    const includeOfficial =
      cfg.officialEnabled && (cfg.coexistInModelPicker || cfg.activeProfileId === OFFICIAL_PROFILE_ID)
    const officialRaw = includeOfficial
      ? await this.runAgyModelsCommand(host, ['--settings', OFFICIAL_AGY_SETTINGS_JSON, 'models'], OFFICIAL_AGY_ENV)
      : []
    const officialModels: ModelOption[] = officialRaw.map((m) => ({
      ...m,
      id: encodeOfficialModelId(m.modelId),
      provider: '官方',
    }))

    let merged: ModelOption[] = []
    if (!cfg.coexistInModelPicker) {
      if (cfg.activeProfileId === OFFICIAL_PROFILE_ID) {
        merged = officialModels
      } else {
        const activeRelay = enabledRelays.find((r) => r.id === cfg.activeProfileId)
        merged = activeRelay ? buildRelayAgyModels(activeRelay) : officialModels
      }
    } else if (cfg.activeProfileId === OFFICIAL_PROFILE_ID) {
      merged = [...officialModels]
      for (const relay of enabledRelays) {
        merged.push(...buildRelayAgyModels(relay))
      }
    } else {
      const activeRelay = enabledRelays.find((r) => r.id === cfg.activeProfileId)
      if (activeRelay) merged.push(...buildRelayAgyModels(activeRelay))
      merged.push(...officialModels)
      for (const relay of enabledRelays) {
        if (relay.id !== cfg.activeProfileId) {
          merged.push(...buildRelayAgyModels(relay))
        }
      }
    }

    if (merged.length) this.cachedModels.set(host.id, { at: Date.now(), models: merged })
    return merged
  }

  protected override resolveConfiguredModelContextWindow(hostId: string, model?: string): number | undefined {
    return this.cliRelayStore?.resolveConfiguredContextWindow(hostId, 'agy', model)
  }

  private resolveModelAndEffort(
    hostId: string,
    rawModel?: string,
    thinkingLevel?: ThinkingLevel,
    fullOptionId?: string,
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
    const option =
      (fullOptionId ? cached.find((m) => m.id === fullOptionId) : undefined) ??
      cached.find((m) => m.id === baseId || m.modelId === baseId)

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
    if (!legacyMatch && /^(gemini-4-|gemini-3\.(8|7|6)-flash|claude-)/.test(trimmed)) {
      const eff: ThinkingLevel = requestedEffort || 'medium'
      return { concreteModel: `${trimmed}-${eff}`, effort: requestedEffort || undefined }
    }

    return {
      concreteModel: trimmed,
      effort: requestedEffort || undefined,
    }
  }

  protected async buildSpawnSpec(input: AdapterSendInput): Promise<SpawnSpec> {
    if (input.toolPolicy?.denyTools?.length) {
      throw new Error('Antigravity ACP 适配器暂不支持逐工具禁用规则（denyTools），请调整工具策略后重试。')
    }
    const globalArgs: string[] = []
    let env: Record<string, string> = {}
    let concreteModel: string | undefined
    let effort: ThinkingLevel | undefined

    if (this.cliRelayStore) {
      const cfg = this.cliRelayStore.getResolvedConfig(input.host.id, 'agy')
      const enabledRelayIds = cfg.relays.filter((r) => r.enabled).map((r) => r.id)
      const disabledRelayIds = cfg.relays.filter((r) => !r.enabled).map((r) => r.id)
      const route = resolveEffectiveModelRoute(
        input.model,
        cfg.activeProfileId,
        enabledRelayIds,
        cfg.officialEnabled,
        disabledRelayIds,
      )

      const resolved = this.resolveModelAndEffort(
        input.host.id,
        route.rawModelId,
        input.thinkingLevel,
        input.model?.trim(),
      )
      concreteModel = resolved.concreteModel
      effort = resolved.effort

      if (route.mode === 'relay') {
        const relay = cfg.relays.find((r) => r.id === route.relayId)
        if (!relay) {
          throw new Error('所选 Antigravity 中转站配置不存在，请在适配器设置中检查。')
        }
        if (!relay.secret) {
          throw new Error(`Antigravity 中转站「${relay.name}」未配置 API Key。`)
        }
        const settingsPayload: Record<string, unknown> = {
          modelProvider: 'gemini',
        }
        if (concreteModel && !BUILTIN_AGY_GEMINI_MODEL_RE.test(concreteModel)) {
          settingsPayload.customModelsConfig = {
            customModels: {
              [concreteModel]: {
                modelName: `gemini-api://${relay.baseUrl}/models/${concreteModel}`,
                label: concreteModel,
              },
            },
          }
        }
        globalArgs.push('--settings', JSON.stringify(settingsPayload))
        env = {
          GOOGLE_GEMINI_BASE_URL: relay.baseUrl,
          GEMINI_API_KEY: relay.secret,
        }
      } else {
        globalArgs.push('--settings', OFFICIAL_AGY_SETTINGS_JSON)
        env = { ...OFFICIAL_AGY_ENV }
      }
    } else {
      const profile = await this.loadProfile(input.host)
      if (profile.settingsPath) globalArgs.push('--settings', profile.settingsPath)
      env = profile.env

      const resolved = this.resolveModelAndEffort(input.host.id, input.model, input.thinkingLevel)
      concreteModel = resolved.concreteModel
      effort = resolved.effort
    }

    const permissionMode = input.toolPolicy?.mode ?? 'allow-read-ask-write'
    const args: string[] = [...globalArgs, 'acp']
    if (input.historyPath) args.push('--add-dir', path.dirname(input.historyPath))
    if (input.readOnlyQuestion) {
      args.push('--sandbox')
    } else if (!input.planMode && permissionMode === 'allow-all') {
      args.push('--dangerously-skip-permissions')
    }

    const safeSessionId = input.externalSessionId?.trim()
    input.signal?.throwIfAborted()
    this.pendingSessionConfigs.set(input.sessionKey, {
      concreteModel,
      effort,
      permissionMode,
      systemPrompt: input.systemPrompt?.trim() || undefined,
      externalSessionId:
        safeSessionId && !/[\\/]/.test(safeSessionId) && !safeSessionId.endsWith('.jsonl')
          ? safeSessionId
          : undefined,
      useGeminiApiKeyAuth: Boolean(env.GEMINI_API_KEY?.trim()),
    })

    if (input.host.kind === 'remote') {
      return {
        command: 'agy',
        args,
        cwd: input.cwd || '~',
        env: { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
      }
    }

    const bin = resolveExecutable('agy')
    if (!bin) {
      throw new Error('未找到 agy 可执行文件，请先安装 Antigravity CLI')
    }
    const cwd = expandTilde(input.cwd || '~')
    return {
      command: bin,
      args,
      cwd,
      env: { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
    }
  }

  private createAcpState(session: ManagedSession): AcpSessionState {
    const state: AcpSessionState = {
      sessionId: '',
      permissionMode: 'allow-read-ask-write',
      supportsSystemPromptAppend: false,
      systemInjected: false,
      nextRpcId: 1,
      pendingClientRpc: new Map(),
    }
    this.acpStates.set(session, state)
    return state
  }

  private getOrCreateAcpState(session: ManagedSession): AcpSessionState {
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
              reject(new Error(`Antigravity ACP 请求超时 (${method})`))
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

  private sendAcpNotification(session: ManagedSession, method: string, params: Record<string, unknown>): void {
    session.transport?.writeLine(
      JSON.stringify({
        jsonrpc: '2.0',
        method,
        params,
      }),
    )
  }

  private cleanupAcpState(session: ManagedSession, reason = 'Antigravity 会话已关闭'): void {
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
      this.cancelPendingInteractions(session)
      this.pendingSessionConfigs.delete(session.sessionKey)
      this.startedTools.delete(session.sessionKey)
      this.pendingInteractions.delete(session.sessionKey)
      this.compactingSessions.delete(session.sessionKey)
    }
  }

  private cancelPendingInteractions(session: ManagedSession): void {
    cancelPendingAcpInteractions(session, this.pendingInteractions)
  }

  protected override isSessionReady(session: ManagedSession): boolean {
    return Boolean(this.acpStates.get(session)?.sessionId)
  }

  protected override onSessionDisposed(session: ManagedSession, reason: string): void {
    this.cleanupAcpState(session, reason || 'Antigravity ACP 进程已退出')
  }

  protected override async onSessionStarted(session: ManagedSession, input: AdapterSendInput): Promise<void> {
    const config = this.pendingSessionConfigs.get(session.sessionKey)
    const state = this.createAcpState(session)
    session.transport.onExit(() => this.cleanupAcpState(session, 'Antigravity ACP 进程已退出'))

    const initRes = (await this.sendAcpRequest(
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
    )) as Record<string, unknown> | undefined

    const agentCaps =
      initRes?.agentCapabilities && typeof initRes.agentCapabilities === 'object'
        ? (initRes.agentCapabilities as Record<string, unknown>)
        : undefined
    const agyMeta =
      agentCaps?._meta && typeof agentCaps._meta === 'object'
        ? ((agentCaps._meta as Record<string, unknown>).antigravity as Record<string, unknown> | undefined)
        : undefined
    const sysPromptCap =
      agyMeta?.systemPrompt && typeof agyMeta.systemPrompt === 'object'
        ? (agyMeta.systemPrompt as Record<string, unknown>)
        : undefined
    state.supportsSystemPromptAppend = sysPromptCap?.append === true

    if (config?.useGeminiApiKeyAuth) {
      const authMethods = Array.isArray(initRes?.authMethods)
        ? (initRes.authMethods as Array<{ id?: unknown }>)
        : undefined
      const supportsGeminiApiKey =
        !authMethods || authMethods.some((m) => typeof m?.id === 'string' && m.id === 'gemini-api-key')
      if (supportsGeminiApiKey) {
        await this.sendAcpRequest(session, 'authenticate', { methodId: 'gemini-api-key' }, 15_000)
      }
    }

    const sessionCwd = await resolveSessionCwd(input.host, session.cwd, this.sshPool)

    const sessionMeta =
      state.supportsSystemPromptAppend && config?.systemPrompt
        ? { _meta: { antigravity: { systemPrompt: { append: config.systemPrompt } } } }
        : {}

    let acpSessionId = ''
    if (config?.externalSessionId) {
      try {
        const resumeRes = (await this.sendAcpRequest(
          session,
          'session/resume',
          {
            sessionId: config.externalSessionId,
            cwd: sessionCwd,
            mcpServers: [],
            ...sessionMeta,
          },
          20_000,
        )) as Record<string, unknown> | undefined
        acpSessionId =
          typeof resumeRes?.sessionId === 'string' && resumeRes.sessionId
            ? resumeRes.sessionId
            : config.externalSessionId
      } catch {
        try {
          const loadRes = (await this.sendAcpRequest(
            session,
            'session/load',
            {
              sessionId: config.externalSessionId,
              cwd: sessionCwd,
              mcpServers: [],
              ...sessionMeta,
            },
            20_000,
          )) as Record<string, unknown> | undefined
          acpSessionId =
            typeof loadRes?.sessionId === 'string' && loadRes.sessionId
              ? loadRes.sessionId
              : config.externalSessionId
        } catch {
          // Session not found or expired: start a fresh session
        }
      }
    }

    if (!acpSessionId) {
      const newRes = (await this.sendAcpRequest(
        session,
        'session/new',
        {
          cwd: sessionCwd,
          mcpServers: [],
          ...sessionMeta,
        },
        20_000,
      )) as Record<string, unknown> | undefined
      acpSessionId = typeof newRes?.sessionId === 'string' ? newRes.sessionId : ''
    }

    if (!acpSessionId) {
      throw new Error('Antigravity ACP 未返回有效的 sessionId')
    }

    state.sessionId = acpSessionId
    state.permissionMode = config?.permissionMode ?? 'allow-read-ask-write'
    if (state.supportsSystemPromptAppend && config?.systemPrompt) {
      state.systemInjected = true
    }
    session.externalSessionId = acpSessionId
    session.emit({ type: 'session_ready', externalSessionId: acpSessionId })

    // Configure permission mode on ACP session.
    // Note: `accept-edits` auto-approves file edits, so both interactive modes must use `default`.
    if (input.readOnlyQuestion || input.planMode) {
      // Never silently fall back to the project's default permissions.
      await this.sendAcpRequest(session, 'session/set_mode', { sessionId: acpSessionId, modeId: 'plan' }, 10_000)
    } else if (config?.permissionMode === 'allow-read-ask-write' || config?.permissionMode === 'ask') {
      await this.sendAcpRequest(
        session,
        'session/set_mode',
        { sessionId: acpSessionId, modeId: 'default' },
        10_000,
      ).catch(() => {})
    }

    // Configure model & thinking effort
    if (config?.concreteModel) {
      await this.sendAcpRequest(
        session,
        'session/set_model',
        { sessionId: acpSessionId, modelId: config.concreteModel },
        10_000,
      ).catch(() => {})
    }
    if (config?.effort) {
      await this.sendAcpRequest(
        session,
        'session/set_config_option',
        { sessionId: acpSessionId, configId: 'thought_level', value: config.effort },
        10_000,
      ).catch(() => {})
    }
  }

  override async disposeSession(sessionKey: string): Promise<void> {
    this.pendingSessionConfigs.delete(sessionKey)
    await super.disposeSession(sessionKey)
  }

  protected override supportsDynamicPlanMode(): boolean {
    return true
  }

  protected override async dispatchSetPlanMode(session: ManagedSession, planMode: boolean): Promise<void> {
    const state = this.acpStates.get(session)
    if (!state?.sessionId) {
      throw new SessionNotReadyError('Antigravity ACP 会话尚未就绪')
    }
    const modeId = planMode ? 'plan' : state.permissionMode === 'allow-all' ? 'bypass' : 'default'
    await this.sendAcpRequest(session, 'session/set_mode', { sessionId: state.sessionId, modeId }, 10_000)
  }

  protected override async dispatchSetModel(session: ManagedSession, _model: string): Promise<void> {
    await this.disposeSession(session.sessionKey)
  }

  protected async dispatchPrompt(session: ManagedSession, input: AdapterSendInput, runId: string): Promise<void> {
    const state = this.acpStates.get(session)
    if (!state?.sessionId) {
      throw new SessionNotReadyError('Antigravity ACP 会话尚未就绪')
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

    // ACP `session/prompt` resolves when the full turn completes; keep dispatchPrompt non-blocking.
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
        this.cancelPendingInteractions(session)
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
        this.cancelPendingInteractions(session)
        this.startedTools.delete(session.sessionKey)
        session.busy = false
        session.activeRunId = null
        session.emit({ type: 'error', runId, message: msg })
        session.emit({ type: 'turn_end', runId, aborted: true })
      })
  }

  protected override supportsManualCompact(): boolean {
    return true
  }

  protected override async dispatchCompact(
    session: ManagedSession,
    input: AdapterCompactInput,
  ): Promise<AdapterCompactResult> {
    const state = this.acpStates.get(session)
    if (!state?.sessionId) {
      throw new SessionNotReadyError('Antigravity 会话尚未就绪，无法压缩上下文')
    }
    const cmdText = input.customInstructions?.trim()
      ? `/compact ${input.customInstructions.trim()}`
      : '/compact'
    this.compactingSessions.add(session.sessionKey)
    try {
      const res = await this.sendAcpRequest(
        session,
        'session/prompt',
        {
          sessionId: state.sessionId,
          prompt: [{ type: 'text', text: cmdText }],
        },
        120_000,
      )
      const rec = res && typeof res === 'object' ? (res as Record<string, unknown>) : undefined
      const usage = rec?.usage && typeof rec.usage === 'object' ? (rec.usage as Record<string, unknown>) : undefined
      const pickNum = (obj: Record<string, unknown> | undefined, ...keys: string[]): number | undefined => {
        if (!obj) return undefined
        for (const k of keys) {
          const v = obj[k]
          if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.round(v)
        }
        return undefined
      }
      const inTok = pickNum(usage, 'inputTokens', 'input_tokens') ?? 0
      const cacheTok = pickNum(usage, 'cachedReadTokens', 'cacheReadTokens', 'cache_read_input_tokens') ?? 0
      const outTok = pickNum(usage, 'outputTokens', 'output_tokens')
      const tokensBefore = session.lastContextTokens ?? (inTok + cacheTok > 0 ? inTok + cacheTok : undefined)
      const estimatedAfter =
        outTok !== undefined
          ? Math.max(2_000, outTok + 2_000)
          : tokensBefore
            ? Math.max(2_000, Math.round(tokensBefore * 0.2))
            : undefined
      const tokensAfter =
        estimatedAfter !== undefined && tokensBefore !== undefined && estimatedAfter >= tokensBefore
          ? Math.max(1_000, Math.round(tokensBefore * 0.25))
          : estimatedAfter
      return {
        ok: true,
        message: '上下文压缩完成（将在下一轮对话后校准精确占用）',
        tokensBefore,
        tokensAfter,
        tokensAfterSource: 'estimated',
      }
    } finally {
      this.compactingSessions.delete(session.sessionKey)
    }
  }

  protected async dispatchAbort(session: ManagedSession): Promise<void> {
    this.cancelPendingInteractions(session)
    const state = this.acpStates.get(session)
    if (state?.sessionId && session.transport?.isAlive()) {
      try {
        this.sendAcpNotification(session, 'session/cancel', { sessionId: state.sessionId })
      } catch {
        // Ignore write error
      }
    }
    this.startedTools.delete(session.sessionKey)
  }

  protected async dispatchInteractionReply(session: ManagedSession, reply: InteractionReply): Promise<void> {
    replyToAcpInteraction(session, this.pendingInteractions, reply)
  }

  private handleAcpServerRequest(
    session: ManagedSession,
    rpcId: string | number,
    method: string,
    params: Record<string, unknown>,
  ): void {
    handleAcpIncomingRequest(session, this.pendingInteractions, rpcId, method, params)
  }

  private handleAcpSessionUpdate(session: ManagedSession, params: Record<string, unknown>): void {
    const update = params.update && typeof params.update === 'object' ? (params.update as Record<string, unknown>) : null
    if (this.compactingSessions.has(session.sessionKey)) {
      // During `/compact`, ACP's usage_update reflects the pre-compaction prompt fed to the summarizer;
      // suppress stream chunks and let dispatchCompact emit the post-compaction estimate.
      return
    }
    if (update?.sessionUpdate === 'usage_update') {
      const used = typeof update.used === 'number' && Number.isFinite(update.used) ? Math.round(update.used) : undefined
      const size = typeof update.size === 'number' && Number.isFinite(update.size) && update.size > 0 ? Math.round(update.size) : undefined
      if (used !== undefined && used > 0) {
        this.reportContextUsage(session, {
          contextTokens: used,
          contextWindow: size,
          source: 'exact',
        })
      }
      return
    }
    handleAcpSessionUpdateNotification(session, this.startedTools, params)
  }

  protected handleProtocolLine(session: ManagedSession, line: string): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line) as Record<string, unknown>
    } catch {
      return
    }

    // 1. JSON-RPC response to our outgoing ACP request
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

    // 2. JSON-RPC server-to-client request (permission / elicitation)
    if (msg.id !== undefined && typeof msg.method === 'string') {
      const params =
        msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params)
          ? (msg.params as Record<string, unknown>)
          : {}
      this.handleAcpServerRequest(session, msg.id as string | number, msg.method, params)
      return
    }

    // 3. JSON-RPC notification from server (`session/update`)
    if (msg.method === 'session/update' && msg.params && typeof msg.params === 'object') {
      this.handleAcpSessionUpdate(session, msg.params as Record<string, unknown>)
    }
  }
}
