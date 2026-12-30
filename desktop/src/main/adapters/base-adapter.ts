import { execFile } from 'child_process'
import crypto from 'crypto'
import {
  classifyAdapterError,
  type AdapterErrorCode,
  type AdapterSessionDiagnosticSummary,
  type AdapterSessionLogsResult,
  type ClassifiedAdapterError,
  type DiagnosticLogEntry,
} from '../../shared/adapter-diagnostics'
import type { EngineQuotaSnapshot } from '../../shared/composer-status'
import { resolveEffectiveModelRoute, type CliRelayEngine } from '../../shared/cli-relay'
import {
  buildContextSessionScope,
  estimateTextTokens,
  inferModelContextWindow,
} from '../../shared/context-usage'
import type { AdapterCapabilities, AdapterHealth, AgentEvent, ModelOption } from '../../shared/events'
import type {
  EngineId,
  HostConfig,
  InteractionQuestionAnswer,
  MessageAttachment,
  SessionContextUsage,
  ThinkingLevel,
  ToolPermissionPolicy,
} from '../../shared/types'
import { resolveExecutable, resolveLoginShellPath, unwrapWindowsCmdShim } from '../runtime/path-resolver'
import {
  createRemoteSshRelayFetch,
  sharedRelayBalanceClient,
  type RelayBalanceClient,
  type RelayFetchLike,
} from '../runtime/relay-balance'
import { buildRemoteEnvPrefix, buildRemoteProxyEnvPrefix } from '../runtime/remote-env'
import { remoteCd, requireLocalDirectory, requireRemoteDirectory } from '../runtime/working-directory'
import type { SshPool } from '../runtime/ssh-pool'
import type { CliRelayStore, ResolvedCliRelayProfile } from '../storage/cli-relay-store'
import {
  AdapterSessionPoolCoordinator,
  SessionDiagnosticBuffer,
  sanitizeDiagnosticText,
  summarizeProtocolLine,
  type PoolManagedAdapter,
} from './session-diagnostics'
import { SshProcessTransport } from './ssh-transport'
import { LocalProcessTransport, type ProcessTransport, type SpawnSpec } from './transport'

export function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`
}

export interface AdapterSendInput {
  sessionKey: string
  host: HostConfig
  botId: string
  cwd: string
  model?: string
  routeKey?: string
  thinkingLevel?: ThinkingLevel
  systemPrompt?: string
  promptText: string
  /** Isolated one-shot question; adapters must enforce read-only execution. */
  readOnlyQuestion?: boolean
  /** Read-only planning mode; adapters must prevent write operations and ask for a plan. */
  planMode?: boolean
  historyPath?: string
  attachments?: MessageAttachment[]
  externalSessionId?: string
  sessionDir?: string
  skillsDir?: string
  wikiIndexPaths?: string[]
  toolPolicy?: ToolPermissionPolicy
  guardExtensionPath?: string
  streamingBehavior?: 'steer' | 'followUp'
  signal?: AbortSignal
}

export interface AdapterCompactInput {
  sessionKey: string
  host: HostConfig
  botId: string
  cwd: string
  model?: string
  routeKey?: string
  thinkingLevel?: ThinkingLevel
  systemPrompt?: string
  externalSessionId?: string
  sessionDir?: string
  skillsDir?: string
  wikiIndexPaths?: string[]
  toolPolicy?: ToolPermissionPolicy
  guardExtensionPath?: string
  customInstructions?: string
  signal?: AbortSignal
}

export interface AdapterCompactResult {
  ok: boolean
  unsupported?: boolean
  message: string
  tokensBefore?: number
  tokensAfter?: number
  tokensAfterSource?: 'exact' | 'estimated'
}

export interface InteractionReply {
  requestId: string
  confirmed?: boolean
  value?: string
  optionId?: string
  answers?: InteractionQuestionAnswer[]
  cancelled?: boolean
}

export interface PendingRpcRequest {
  resolve: (data: unknown) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

export class SessionNotReadyError extends Error {
  constructor(message = '底层会话尚未就绪') {
    super(message)
    this.name = 'SessionNotReadyError'
  }
}

export type ManagedSessionPhase = 'initializing' | 'ready' | 'disposing' | 'closed'

export interface ManagedSession {
  sessionKey: string
  hostId: string
  hostKind?: 'local' | 'remote'
  botId: string
  cwd: string
  model?: string
  routeKey?: string
  thinkingLevel?: ThinkingLevel
  planMode?: boolean
  policySignature: string
  agentProxyUrl?: string
  remoteNoProxy?: string
  transport: ProcessTransport
  phase: ManagedSessionPhase
  readyPromise?: Promise<void>
  disposedNotified?: boolean
  activeRunId: string | null
  busy: boolean
  turnEnded?: Promise<void>
  createdAt?: number
  lastUsedAt: number
  emit: (event: AgentEvent) => void
  pendingRequests: Map<string, PendingRpcRequest>
  stderrTail: string[]
  diagnostics?: SessionDiagnosticBuffer
  lastErrorCode?: AdapterErrorCode
  lastErrorLabel?: string
  lastErrorMessage?: string
  closeReason?: string
  externalSessionId?: string
  lastContextTokens?: number
  lastContextUsage?: SessionContextUsage
  exactContextReportedRunId?: string
}

export interface RunCliCommandOptions {
  env?: Record<string, string>
  timeoutMs?: number
  maxBuffer?: number
  /** Inject the host's configured remote HTTP(S)/NO_PROXY exports (default: true). */
  useRemoteProxy?: boolean
  cwd?: string
}

export interface RunCliCommandResult {
  ok: boolean
  code: number
  stdout: string
  stderr: string
  notFound?: boolean
  notConnected?: boolean
  error?: string
}

export interface RawContextUsageInput {
  contextTokens?: number
  contextWindow?: number
  inputTokens?: number
  cacheReadTokens?: number
  cacheCreationTokens?: number
  outputTokens?: number
  source?: 'exact' | 'estimated'
}

const IDLE_TTL_MS = 15 * 60 * 1000
const RPC_TIMEOUT_MS = 30_000
const ABORT_GRACE_MS = 3000

/**
 * Abstract Template-Method Base Class for all Agent Adapters (Pi, Claude Code, Codex, ...).
 * Centralizes session pooling, JSONL request-response correlation, idle cleanup, and graceful teardown.
 */
export abstract class BaseAgentAdapter implements PoolManagedAdapter {
  abstract readonly id: EngineId
  abstract getCapabilities(): AdapterCapabilities
  abstract checkHealth(host: HostConfig): Promise<AdapterHealth>
  abstract listModels(host: HostConfig): Promise<ModelOption[]>

  getSessionRouteKey(_hostId: string, _model?: string): string {
    return ''
  }

  async getQuotaUsage(_host: HostConfig, _model?: string, _force = false): Promise<EngineQuotaSnapshot> {
    return { available: false, buckets: {}, fetchedAt: Date.now() }
  }

  protected sessions = new Map<string, ManagedSession>()
  protected readonly sshPool?: SshPool
  protected relayBalanceClient: RelayBalanceClient
  protected poolCoordinator?: AdapterSessionPoolCoordinator
  private readonly localRecentClosed: Array<{ summary: AdapterSessionDiagnosticSummary; logs: DiagnosticLogEntry[] }> = []
  private readonly sweepTimer: NodeJS.Timeout

  constructor(sshPool?: SshPool, relayBalanceClient: RelayBalanceClient = sharedRelayBalanceClient) {
    this.sshPool = sshPool
    this.relayBalanceClient = relayBalanceClient
    this.sweepTimer = setInterval(() => this.sweepIdleSessions(), 60_000)
    this.sweepTimer.unref()
  }

  setPoolCoordinator(coordinator: AdapterSessionPoolCoordinator): void {
    this.poolCoordinator = coordinator
  }

  setRelayBalanceClient(client: RelayBalanceClient): void {
    this.relayBalanceClient = client
  }

  protected classifyError(message: string, explicitCode?: AdapterErrorCode): ClassifiedAdapterError {
    return classifyAdapterError(message, explicitCode)
  }

  protected buildSessionDiagnosticSummary(
    session: ManagedSession,
    overrides?: Partial<AdapterSessionDiagnosticSummary>,
  ): AdapterSessionDiagnosticSummary {
    return {
      sessionKey: session.sessionKey,
      engine: this.id,
      hostId: session.hostId,
      hostKind: session.hostKind ?? 'local',
      botId: session.botId,
      cwd: session.cwd,
      model: session.model,
      routeKey: session.routeKey || undefined,
      externalSessionId: session.externalSessionId,
      phase: session.phase,
      busy: session.busy,
      alive: session.transport.isAlive(),
      createdAt: session.createdAt ?? session.lastUsedAt,
      lastUsedAt: session.lastUsedAt,
      closeReason: session.closeReason,
      lastErrorCode: session.lastErrorCode,
      lastErrorLabel: session.lastErrorLabel,
      lastErrorMessage: session.lastErrorMessage,
      logCount: session.diagnostics?.size ?? 0,
      ...overrides,
    }
  }

  listActiveSessionDiagnostics(): AdapterSessionDiagnosticSummary[] {
    return Array.from(this.sessions.values()).map((s) => this.buildSessionDiagnosticSummary(s))
  }

  getActiveSessionLogs(sessionKey: string): AdapterSessionLogsResult | null {
    const session = this.sessions.get(sessionKey)
    if (!session) return null
    return {
      session: this.buildSessionDiagnosticSummary(session),
      logs: session.diagnostics?.getEntries() ?? [],
    }
  }

  getLocalSessionLogs(sessionKey: string): AdapterSessionLogsResult {
    const active = this.getActiveSessionLogs(sessionKey)
    if (active) return active
    const closed = this.localRecentClosed.find((item) => item.summary.sessionKey === sessionKey)
    return closed ? { session: closed.summary, logs: closed.logs.slice() } : { session: null, logs: [] }
  }

  recordLifecycleLog(sessionKey: string, summary: string, level: 'info' | 'warn' | 'error' = 'info'): void {
    const session = this.sessions.get(sessionKey)
    session?.diagnostics?.push({ level, kind: 'lifecycle', summary })
  }

  private wrapSessionEmit(session: ManagedSession, target: (event: AgentEvent) => void): (event: AgentEvent) => void {
    return (event) => {
      if (event.type === 'error') {
        const classified = this.classifyError(event.message, event.code)
        const enriched: AgentEvent = {
          ...event,
          code: classified.code,
          label: event.label ?? classified.label,
          hint: event.hint ?? classified.hint,
          retryable: event.retryable ?? classified.retryable,
          suggestedAction: event.suggestedAction ?? classified.suggestedAction,
        }
        session.lastErrorCode = classified.code
        session.lastErrorLabel = classified.label
        session.lastErrorMessage = sanitizeDiagnosticText(event.message, 320)
        session.diagnostics?.push({
          level: 'error',
          kind: 'error',
          summary: `[${classified.code}] ${classified.label}: ${sanitizeDiagnosticText(event.message, 200)}`,
          detail: event.message.length > 200 ? sanitizeDiagnosticText(event.message, 500) : undefined,
        })
        target(enriched)
        return
      }
      if (event.type === 'status_notice') {
        session.diagnostics?.push({
          level: 'info',
          kind: 'lifecycle',
          summary: `提示: ${event.text}`,
        })
      }
      target(event)
    }
  }

  private instrumentTransport(raw: ProcessTransport, diagnostics: SessionDiagnosticBuffer): ProcessTransport {
    return {
      writeLine(line: string) {
        const parsed = summarizeProtocolLine(line, 'out')
        if (parsed) {
          diagnostics.push({
            level: parsed.level,
            kind: 'rpc_out',
            summary: parsed.summary,
            detail: parsed.detail,
          })
        }
        raw.writeLine(line)
      },
      endStdin: raw.endStdin ? () => raw.endStdin!() : undefined,
      onLine: (handler) => raw.onLine(handler),
      onStderr: (handler) => raw.onStderr(handler),
      onExit: (handler) => raw.onExit(handler),
      kill: (signal) => raw.kill(signal),
      isAlive: () => raw.isAlive(),
    }
  }

  protected resolveCliRelayProfile(
    cliRelayStore: CliRelayStore | undefined,
    engine: CliRelayEngine,
    hostId: string,
    model?: string,
  ): ResolvedCliRelayProfile | null {
    if (!cliRelayStore) return null
    const cfg = cliRelayStore.getResolvedConfig(hostId, engine)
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
      if (route.mode !== 'relay' || !route.relayId) return null
      return cfg.relays.find((r) => r.id === route.relayId && r.enabled) ?? null
    } catch {
      return null
    }
  }

  protected buildRelayFallbackFetch(host: HostConfig): RelayFetchLike | undefined {
    if (host.kind !== 'remote' || !this.sshPool || typeof this.sshPool.execStream !== 'function') {
      return undefined
    }
    if (!this.sshPool.isConnected(host.id)) {
      return undefined
    }
    return createRemoteSshRelayFetch(this.sshPool, host.id)
  }

  protected async queryCliRelayBalance(
    cliRelayStore: CliRelayStore | undefined,
    engine: CliRelayEngine,
    host: HostConfig,
    model?: string,
    force = false,
  ): Promise<EngineQuotaSnapshot> {
    const relay = this.resolveCliRelayProfile(cliRelayStore, engine, host.id, model)
    if (!relay || !relay.baseUrl || !relay.secret) {
      return { available: false, buckets: {}, fetchedAt: Date.now() }
    }
    return this.relayBalanceClient.queryBalance(
      {
        baseUrl: relay.baseUrl,
        secret: relay.secret,
        relayName: relay.name,
        cacheScope: host.id,
        hostFetch: host.kind === 'remote' ? (this.buildRelayFallbackFetch(host) ?? null) : undefined,
      },
      force,
    )
  }

  protected async buildRemotePathPrefix(hostId: string): Promise<string> {
    if (!this.sshPool) return ''
    const remotePath = await this.sshPool.resolveRemotePath(hostId)
    return remotePath ? `export PATH=${shellQuote(remotePath)}; ` : ''
  }

  /**
   * Centralized short-lived CLI runner for health checks, model discovery, quota queries, etc.
   * Automatically handles local executable lookup, Windows `.cmd` shim unwrapping, remote PATH
   * resolution, and remote host proxy injection (`HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY`).
   */
  protected async runCliCommand(
    host: HostConfig,
    bin: string,
    args: string[],
    options: RunCliCommandOptions = {},
  ): Promise<RunCliCommandResult> {
    const timeoutMs = options.timeoutMs ?? 15_000
    const env = options.env
    const useRemoteProxy = options.useRemoteProxy !== false

    if (host.kind === 'remote') {
      if (!this.sshPool || !this.sshPool.isConnected(host.id)) {
        return { ok: false, code: -1, stdout: '', stderr: '', notConnected: true }
      }
      try {
        const pathPrefix = await this.buildRemotePathPrefix(host.id)
        const envPrefix = useRemoteProxy
          ? buildRemoteProxyEnvPrefix(host, env)
          : buildRemoteEnvPrefix(env)
        const cdPrefix = options.cwd ? `${remoteCd(options.cwd)}; ` : ''
        const cmdLine = [bin, ...args].map(shellQuote).join(' ')
        const res = await this.sshPool.execCommand(
          host.id,
          `bash -lc ${shellQuote(`${pathPrefix}${envPrefix}${cdPrefix}${cmdLine}`)}`,
          timeoutMs,
        )
        return {
          ok: res.code === 0,
          code: res.code,
          stdout: res.stdout,
          stderr: res.stderr,
          error: res.code === 0 ? undefined : res.stderr.trim() || `退出码 ${res.code}`,
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return { ok: false, code: -1, stdout: '', stderr: '', error: message }
      }
    }

    const resolvedBin = resolveExecutable(bin)
    if (!resolvedBin) {
      return { ok: false, code: -1, stdout: '', stderr: '', notFound: true, error: `找不到可执行文件：${bin}` }
    }

    return new Promise<RunCliCommandResult>((resolve) => {
      const cmd = unwrapWindowsCmdShim(resolvedBin, args)
      execFile(
        cmd.command,
        cmd.args,
        {
          timeout: timeoutMs,
          maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024,
          shell: cmd.shell,
          windowsHide: true,
          ...(options.cwd ? { cwd: options.cwd } : {}),
          env: { ...process.env, PATH: resolveLoginShellPath(), ...(env ?? {}) },
        },
        (err, stdout, stderr) => {
          const out = String(stdout ?? '')
          const errOut = String(stderr ?? '')
          if (err) {
            const rawCode = (err as NodeJS.ErrnoException & { code?: number | string }).code
            const code = typeof rawCode === 'number' ? rawCode : 1
            resolve({
              ok: false,
              code,
              stdout: out,
              stderr: errOut,
              error: errOut.trim() || err.message,
            })
            return
          }
          resolve({ ok: true, code: 0, stdout: out, stderr: errOut })
        },
      )
    })
  }

  protected resolveConfiguredModelContextWindow(_hostId: string, _model?: string): number | undefined {
    return undefined
  }

  protected resolveModelContextWindow(_hostId: string, model?: string): number | undefined {
    return inferModelContextWindow(this.id, model)
  }

  protected reportContextUsage(session: ManagedSession, raw: RawContextUsageInput): void {
    const num = (v: unknown): number | undefined =>
      typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined

    const inputTokens = num(raw.inputTokens)
    const cacheReadTokens = num(raw.cacheReadTokens)
    const cacheCreationTokens = num(raw.cacheCreationTokens)
    const outputTokens = num(raw.outputTokens)
    const derivedContext =
      (inputTokens ?? 0) + (cacheReadTokens ?? 0) + (cacheCreationTokens ?? 0)
    const contextTokens = num(raw.contextTokens) ?? (derivedContext > 0 ? derivedContext : undefined)
    if (!contextTokens || contextTokens <= 0) return

    const contextWindow =
      this.resolveConfiguredModelContextWindow(session.hostId, session.model) ??
      num(raw.contextWindow) ??
      this.resolveModelContextWindow(session.hostId, session.model)
    const source = raw.source ?? 'exact'
    if (source === 'exact' && session.activeRunId) {
      session.exactContextReportedRunId = session.activeRunId
    }
    session.lastContextTokens = contextTokens

    const usage: SessionContextUsage = {
      sessionScope: buildContextSessionScope({
        engine: this.id,
        routeKey: session.routeKey,
        hostId: session.hostId,
        cwd: session.cwd,
      }),
      contextTokens,
      ...(contextWindow && contextWindow > 0 ? { contextWindow } : {}),
      ...(inputTokens !== undefined ? { inputTokens } : {}),
      ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
      ...(cacheCreationTokens !== undefined ? { cacheCreationTokens } : {}),
      ...(outputTokens !== undefined ? { outputTokens } : {}),
      source,
      updatedAt: Date.now(),
    }
    session.lastContextUsage = usage
    session.emit({ type: 'context_usage', runId: session.activeRunId ?? undefined, usage })
  }

  /**
   * Convenience parser for common CLI usage objects (Anthropic / OpenAI / ACP / Pi).
   */
  protected reportContextUsageFromRecord(
    session: ManagedSession,
    raw: unknown,
    contextWindowOverride?: number,
  ): void {
    if (!raw || typeof raw !== 'object') return
    const r = raw as Record<string, unknown>
    const pick = (...keys: string[]): number | undefined => {
      for (const k of keys) {
        const v = r[k]
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v
      }
      return undefined
    }
    const inputTokens = pick('input_tokens', 'inputTokens', 'prompt_tokens', 'promptTokens', 'input')
    const cacheReadTokens = pick(
      'cache_read_input_tokens',
      'cache_read_tokens',
      'cached_input_tokens',
      'cachedInputTokens',
      'cachedReadTokens',
      'cacheReadTokens',
      'cacheRead',
    )
    const cacheCreationTokens = pick(
      'cache_creation_input_tokens',
      'cache_creation_tokens',
      'cacheCreationTokens',
      'cacheWrite',
    )
    const outputTokens = pick('output_tokens', 'outputTokens', 'completion_tokens', 'completionTokens', 'output')
    const contextWindow = contextWindowOverride ?? pick('contextWindow', 'context_window', 'modelContextWindow')
    const explicitContext = pick('contextTokens', 'context_tokens')
    // When only totalTokens is reported (no input breakdown), fall back to totalTokens.
    const fallbackTotal =
      inputTokens === undefined && cacheReadTokens === undefined && cacheCreationTokens === undefined
        ? pick('total_tokens', 'totalTokens')
        : undefined
    this.reportContextUsage(session, {
      contextTokens: explicitContext ?? fallbackTotal,
      contextWindow,
      inputTokens,
      cacheReadTokens,
      cacheCreationTokens,
      outputTokens,
      source: 'exact',
    })
  }

  protected async createTransport(spec: SpawnSpec, host: HostConfig): Promise<ProcessTransport> {
    if (host.kind === 'remote') {
      if (!this.sshPool) {
        throw new Error('SSH 连接池未初始化')
      }
      const [pathPrefix] = await Promise.all([
        this.buildRemotePathPrefix(host.id),
        requireRemoteDirectory(this.sshPool, host.id, spec.cwd),
      ])
      const envPrefix = buildRemoteProxyEnvPrefix(host, spec.env)
      const cmdLine = [spec.command, ...spec.args].map(shellQuote).join(' ')
      const remoteCmd = `bash -lc ${shellQuote(`${pathPrefix}${envPrefix}${remoteCd(spec.cwd)}; exec ${cmdLine}`)}`
      const stream = await this.sshPool.execStream(host.id, remoteCmd)
      return new SshProcessTransport(stream)
    }
    return new LocalProcessTransport({ ...spec, cwd: requireLocalDirectory(spec.cwd) })
  }

  protected sendRpcRequest(session: ManagedSession, payload: Record<string, unknown>, timeoutMs = RPC_TIMEOUT_MS): Promise<unknown> {
    const id = `rpc-${crypto.randomUUID().slice(0, 8)}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        session.pendingRequests.delete(id)
        reject(new Error(`RPC 请求超时 (${String(payload.type ?? 'unknown')})`))
      }, timeoutMs)
      session.pendingRequests.set(id, { resolve, reject, timer })
      try {
        session.transport.writeLine(JSON.stringify({ id, ...payload }))
      } catch (err) {
        clearTimeout(timer)
        session.pendingRequests.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  protected resolveRpcResponse(session: ManagedSession, id: string, success: boolean, data: unknown, errorMsg?: string): boolean {
    const pending = session.pendingRequests.get(id)
    if (!pending) return false
    clearTimeout(pending.timer)
    session.pendingRequests.delete(id)
    if (success) {
      pending.resolve(data)
    } else {
      pending.reject(new Error(errorMsg || 'RPC request failed'))
    }
    return true
  }

  private notifySessionDisposed(session: ManagedSession, reason: string): void {
    if (session.disposedNotified) return
    session.disposedNotified = true
    session.phase = 'closed'
    session.closeReason = reason
    const isErrorReason = /失败|退出|崩溃|错误|fail|error/i.test(reason)
    session.diagnostics?.push({
      level: isErrorReason ? 'warn' : 'info',
      kind: 'lifecycle',
      summary: `会话已关闭: ${reason}`,
    })
    const closedSummary = this.buildSessionDiagnosticSummary(session, {
      phase: 'closed',
      alive: false,
      busy: false,
      closedAt: Date.now(),
      closeReason: reason,
    })
    const logs = session.diagnostics?.getEntries() ?? []
    if (this.poolCoordinator) {
      this.poolCoordinator.recordClosedSession(closedSummary, logs)
    } else {
      this.localRecentClosed.unshift({ summary: closedSummary, logs })
      if (this.localRecentClosed.length > 10) this.localRecentClosed.length = 10
    }
    try {
      this.onSessionDisposed(session, reason)
    } catch {
      // Never let cleanup hook errors break teardown
    }
  }

  private doesSessionMatchConfig(
    session: ManagedSession,
    input: AdapterSendInput,
    policySignature: string,
    agentProxyUrl: string | undefined,
    remoteNoProxy: string | undefined,
    routeKey: string,
  ): boolean {
    const modelMatches =
      this.getCapabilities().hotModelSwitch ||
      input.model === undefined ||
      input.model === session.model
    const planModeMatches =
      this.supportsDynamicPlanMode() || Boolean(session.planMode) === Boolean(input.planMode)
    return (
      session.cwd === input.cwd &&
      session.policySignature === policySignature &&
      session.agentProxyUrl === agentProxyUrl &&
      session.remoteNoProxy === remoteNoProxy &&
      session.routeKey === routeKey &&
      session.thinkingLevel === (input.thinkingLevel ?? '') &&
      modelMatches &&
      planModeMatches
    )
  }

  private async ensureSession(
    input: AdapterSendInput,
    emit: (event: AgentEvent) => void,
  ): Promise<{ session: ManagedSession; reused: boolean }> {
    const policySignature = JSON.stringify(input.toolPolicy ?? null)
    const agentProxyUrl = input.host.kind === 'remote' ? input.host.agentProxyUrl : undefined
    const remoteNoProxy = input.host.kind === 'remote' ? input.host.remoteNoProxy : undefined
    const routeKey = this.getSessionRouteKey(input.host.id, input.model)

    const existingInit = this.sessions.get(input.sessionKey)
    if (existingInit && existingInit.phase === 'initializing' && existingInit.readyPromise) {
      if (this.doesSessionMatchConfig(existingInit, input, policySignature, agentProxyUrl, remoteNoProxy, routeKey)) {
        await existingInit.readyPromise.catch(() => {})
        input.signal?.throwIfAborted()
      } else {
        await this.disposeSession(input.sessionKey)
      }
    }

    const existing = this.sessions.get(input.sessionKey)
    if (
      existing &&
      existing.phase === 'ready' &&
      existing.transport.isAlive() &&
      this.isSessionReady(existing) &&
      this.doesSessionMatchConfig(existing, input, policySignature, agentProxyUrl, remoteNoProxy, routeKey)
    ) {
      if (existing.busy) {
        return { session: existing, reused: true }
      }
      existing.emit = this.wrapSessionEmit(existing, emit)
      existing.lastUsedAt = Date.now()
      if (input.model !== undefined && input.model !== existing.model) {
        try {
          existing.diagnostics?.push({
            level: 'info',
            kind: 'lifecycle',
            summary: `热切换模型: ${existing.model || '(default)'} -> ${input.model}`,
          })
          await this.dispatchSetModel(existing, input.model)
          existing.model = input.model
        } catch (err) {
          await this.disposeSession(input.sessionKey)
          throw err
        }
      }
      const desiredPlanMode = Boolean(input.planMode)
      if (this.supportsDynamicPlanMode() && Boolean(existing.planMode) !== desiredPlanMode) {
        try {
          existing.diagnostics?.push({
            level: 'info',
            kind: 'lifecycle',
            summary: `热切换模式: ${existing.planMode ? 'plan' : 'normal'} -> ${desiredPlanMode ? 'plan' : 'normal'}`,
          })
          await this.dispatchSetPlanMode(existing, desiredPlanMode)
          existing.planMode = desiredPlanMode
          return { session: existing, reused: true }
        } catch {
          // Fall back to recreating the session with externalSessionId preserved.
          await this.disposeSession(input.sessionKey)
        }
      } else {
        return { session: existing, reused: true }
      }
    }

    if (existing) {
      await this.disposeSession(input.sessionKey)
    }

    input.signal?.throwIfAborted()
    if (this.poolCoordinator) {
      await this.poolCoordinator.evictIdleIfNeeded(input.host.id, input.host.kind, input.sessionKey)
    }
    input.signal?.throwIfAborted()
    const spec = await this.buildSpawnSpec(input)
    input.signal?.throwIfAborted()
    const diagnostics = new SessionDiagnosticBuffer()
    diagnostics.push({
      level: 'info',
      kind: 'lifecycle',
      summary: `启动进程: ${spec.command || this.id} (${input.host.kind === 'remote' ? `remote:${input.host.id}` : 'local'})`,
      detail: sanitizeDiagnosticText(
        `cwd=${spec.cwd || input.cwd} model=${input.model || '(default)'} args=${Array.isArray(spec.args) ? spec.args.join(' ') : ''}`,
        420,
      ),
    })
    const rawTransport = await this.createTransport(spec, input.host)
    const transport = this.instrumentTransport(rawTransport, diagnostics)
    if (input.signal?.aborted) {
      transport.kill('SIGKILL')
      input.signal.throwIfAborted()
    }
    let resolveReady!: () => void
    let rejectReady!: (err: unknown) => void
    const readyPromise = new Promise<void>((resolve, reject) => {
      resolveReady = resolve
      rejectReady = reject
    })
    // Prevent unhandled rejection when no concurrent caller awaits readyPromise.
    readyPromise.catch(() => {})

    const now = Date.now()
    const session: ManagedSession = {
      sessionKey: input.sessionKey,
      hostId: input.host.id,
      hostKind: input.host.kind,
      botId: input.botId,
      cwd: input.cwd,
      model: input.model,
      routeKey,
      thinkingLevel: input.thinkingLevel ?? '',
      planMode: Boolean(input.planMode),
      policySignature,
      agentProxyUrl,
      remoteNoProxy,
      transport,
      phase: 'initializing',
      readyPromise,
      activeRunId: null,
      busy: false,
      createdAt: now,
      lastUsedAt: now,
      emit,
      pendingRequests: new Map(),
      stderrTail: [],
      diagnostics,
      externalSessionId: input.externalSessionId,
    }
    session.emit = this.wrapSessionEmit(session, emit)

    transport.onLine((line) => {
      session.lastUsedAt = Date.now()
      const parsed = summarizeProtocolLine(line, 'in')
      if (parsed) {
        diagnostics.push({
          level: parsed.level,
          kind: 'rpc_in',
          summary: parsed.summary,
          detail: parsed.detail,
        })
      }
      this.handleProtocolLine(session, line)
    })

    transport.onStderr((chunk) => {
      session.stderrTail.push(chunk)
      if (session.stderrTail.length > 30) session.stderrTail.shift()
      const clean = chunk.trim()
      if (clean) {
        diagnostics.push({
          level: /error|fatal|exception|panic|fail/i.test(clean) ? 'error' : 'warn',
          kind: 'stderr',
          summary: `stderr: ${sanitizeDiagnosticText(clean, 220)}`,
          detail: clean.length > 220 ? sanitizeDiagnosticText(clean, 480) : undefined,
        })
      }
    })

    transport.onExit((code) => {
      diagnostics.push({
        level: code && code !== 0 ? 'error' : 'info',
        kind: 'lifecycle',
        summary: `底层进程退出 (code=${code ?? 'null'})`,
      })
      for (const [, pending] of session.pendingRequests) {
        clearTimeout(pending.timer)
        pending.reject(new Error(`Agent 进程已退出 (code=${code})`))
      }
      session.pendingRequests.clear()
      const runId = session.activeRunId
      session.busy = false
      session.activeRunId = null
      if (runId) {
        const tail = session.stderrTail.join('').trim()
        session.emit({
          type: 'error',
          runId,
          code: 'process_crashed',
          message: tail ? `进程异常退出 (code=${code}): ${tail.slice(-240)}` : `进程意外退出 (code=${code})`,
        })
        session.emit({ type: 'turn_end', runId, aborted: true })
      }
      this.notifySessionDisposed(session, `Agent 进程已退出 (code=${code})`)
      if (this.sessions.get(input.sessionKey) === session) {
        this.sessions.delete(input.sessionKey)
      }
    })

    this.sessions.set(input.sessionKey, session)
    try {
      await this.onSessionStarted(session, input)
      if (
        this.sessions.get(input.sessionKey) !== session ||
        session.phase !== 'initializing' ||
        !session.transport.isAlive() ||
        !this.isSessionReady(session)
      ) {
        throw new SessionNotReadyError(`${this.id} 会话初始化后尚未就绪`)
      }
      session.phase = 'ready'
      diagnostics.push({
        level: 'info',
        kind: 'lifecycle',
        summary: `会话已就绪${session.externalSessionId ? ` (sid=${session.externalSessionId.slice(0, 12)})` : ''}`,
      })
      resolveReady()
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      const classified = this.classifyError(errMsg)
      session.lastErrorCode = classified.code
      session.lastErrorLabel = classified.label
      session.lastErrorMessage = sanitizeDiagnosticText(errMsg, 320)
      diagnostics.push({
        level: 'error',
        kind: 'error',
        summary: `会话初始化失败 [${classified.code}]: ${sanitizeDiagnosticText(errMsg, 220)}`,
      })
      // Never reuse a session whose initialization/model selection was not confirmed.
      if (this.sessions.get(input.sessionKey) === session) {
        this.sessions.delete(input.sessionKey)
      }
      this.notifySessionDisposed(session, '会话初始化失败')
      session.transport.kill('SIGTERM')
      rejectReady(err)
      throw err
    }
    return { session, reused: false }
  }

  async sendMessage(input: AdapterSendInput, emit: (event: AgentEvent) => void): Promise<string> {
    let currentInput = input
    for (let attempt = 0; attempt < 2; attempt++) {
      currentInput.signal?.throwIfAborted()
      const existing = this.sessions.get(currentInput.sessionKey)
      if (existing && existing.transport.isAlive() && existing.busy) {
        throw new Error('当前会话仍在处理上一轮任务，请等待完成后再发送或先停止当前任务')
      }
      const { session, reused } = await this.ensureSession(currentInput, emit)
      currentInput.signal?.throwIfAborted()
      if (session.busy) {
        throw new Error('当前会话仍在处理上一轮任务，请等待完成后再发送或先停止当前任务')
      }
      const runId = crypto.randomUUID()
      let finishTurn!: () => void
      session.turnEnded = new Promise<void>((resolve) => { finishTurn = resolve })
      const estimatedPromptTokens = estimateTextTokens(currentInput.promptText)
      let turnOutputText = ''
      let emittedTurnProgress = false
      session.emit = this.wrapSessionEmit(session, (event) => {
        if (
          event.type === 'turn_start' ||
          event.type === 'text_delta' ||
          event.type === 'thinking_delta' ||
          event.type === 'tool_start' ||
          event.type === 'interaction_request'
        ) {
          emittedTurnProgress = true
        }
        if (event.type === 'text_delta' || event.type === 'thinking_delta') {
          turnOutputText += event.delta
        }
        if (event.type === 'turn_end' && event.runId === runId) {
          if (!event.aborted && !event.failed && session.exactContextReportedRunId !== runId) {
            const outTokens = estimateTextTokens(event.finalText || turnOutputText)
            const prev = session.lastContextTokens ?? 0
            const total = prev + estimatedPromptTokens + outTokens
            if (total > 0) {
              this.reportContextUsage(session, {
                contextTokens: total,
                inputTokens: estimatedPromptTokens,
                outputTokens: outTokens,
                source: 'estimated',
              })
            }
          }
          finishTurn()
        }
        emit(event)
      })
      session.activeRunId = runId
      session.busy = true
      session.lastUsedAt = Date.now()
      try {
        if (session.agentProxyUrl) {
          emit({ type: 'remote_agent_proxy_applied', runId, url: session.agentProxyUrl })
        }
        await this.dispatchPrompt(session, currentInput, runId)
        return runId
      } catch (err) {
        if (session.activeRunId === runId && !currentInput.signal?.aborted) {
          session.busy = false
          session.activeRunId = null
          finishTurn()
        }
        const canRetry =
          attempt === 0 &&
          reused &&
          !emittedTurnProgress &&
          !currentInput.signal?.aborted &&
          this.isRetryablePreDispatchError(err, session)
        if (canRetry) {
          const resumeId = session.externalSessionId || currentInput.externalSessionId
          await this.disposeSession(currentInput.sessionKey)
          emit({ type: 'status_notice', runId, text: '底层会话已失效，正在自动重建连接…' })
          if (resumeId && !currentInput.externalSessionId) {
            currentInput = { ...currentInput, externalSessionId: resumeId }
          }
          continue
        }
        throw err
      }
    }
    throw new SessionNotReadyError('底层会话重建失败')
  }

  canCompact(): boolean {
    return this.supportsManualCompact()
  }

  hasAliveSession(sessionKey: string): boolean {
    const existing = this.sessions.get(sessionKey)
    return Boolean(
      existing &&
      existing.phase === 'ready' &&
      existing.transport.isAlive() &&
      this.isSessionReady(existing),
    )
  }

  getSessionContextUsage(sessionKey: string): SessionContextUsage | undefined {
    const existing = this.sessions.get(sessionKey)
    return existing?.lastContextUsage
  }

  async compactSession(input: AdapterCompactInput, emit: (event: AgentEvent) => void): Promise<AdapterCompactResult> {
    if (!this.supportsManualCompact()) {
      return {
        ok: false,
        unsupported: true,
        message: this.getUnsupportedCompactMessage(),
      }
    }
    let currentInput = input
    for (let attempt = 0; attempt < 2; attempt++) {
      currentInput.signal?.throwIfAborted()
      const existing = this.sessions.get(currentInput.sessionKey)
      if (existing && existing.transport.isAlive() && existing.busy) {
        return {
          ok: false,
          message: '当前会话仍在处理任务，请等待完成后再压缩上下文',
        }
      }
      if ((!existing || !existing.transport.isAlive()) && !currentInput.externalSessionId) {
        return {
          ok: false,
          message: '当前尚未建立底层会话，暂无可压缩的上下文',
        }
      }

      const { session, reused } = await this.ensureSession({ ...currentInput, promptText: '' }, emit)
      currentInput.signal?.throwIfAborted()
      if (session.busy) {
        return {
          ok: false,
          message: '当前会话仍在处理任务，请等待完成后再压缩上下文',
        }
      }
      const runId = `compact-${crypto.randomUUID()}`
      const prevContextTokens = session.lastContextTokens
      session.emit = this.wrapSessionEmit(session, emit)
      session.activeRunId = runId
      session.busy = true
      session.lastUsedAt = Date.now()
      try {
        const result = await this.dispatchCompact(session, currentInput, runId)
        if (result.ok) {
          if (typeof result.tokensAfter === 'number' && result.tokensAfter > 0) {
            this.reportContextUsage(session, {
              contextTokens: result.tokensAfter,
              source: result.tokensAfterSource ?? 'exact',
            })
          } else {
            const reducedLive =
              typeof prevContextTokens === 'number' &&
              typeof session.lastContextTokens === 'number' &&
              session.lastContextTokens < prevContextTokens
            if (!reducedLive) {
              const baseline = result.tokensBefore ?? prevContextTokens
              const estimatedAfter = baseline
                ? Math.max(2_000, Math.min(Math.round(baseline * 0.2), Math.max(2_000, baseline - 1)))
                : 2_000
              this.reportContextUsage(session, {
                contextTokens: estimatedAfter,
                source: 'estimated',
              })
            }
          }
        }
        return result
      } catch (err) {
        const canRetry =
          attempt === 0 &&
          reused &&
          !currentInput.signal?.aborted &&
          this.isRetryablePreDispatchError(err, session)
        if (canRetry) {
          const resumeId = session.externalSessionId || currentInput.externalSessionId
          await this.disposeSession(currentInput.sessionKey)
          if (resumeId && !currentInput.externalSessionId) {
            currentInput = { ...currentInput, externalSessionId: resumeId }
          }
          continue
        }
        if (err instanceof SessionNotReadyError) {
          return { ok: false, message: err.message }
        }
        throw err
      } finally {
        if (session.activeRunId === runId) {
          session.busy = false
          session.activeRunId = null
        }
      }
    }
    return { ok: false, message: '底层会话重建失败，无法压缩上下文' }
  }

  async abort(sessionKey: string): Promise<void> {
    const session = this.sessions.get(sessionKey)
    if (!session || !session.transport.isAlive()) return
    const { activeRunId, turnEnded } = session
    if (activeRunId && turnEnded) {
      let timer: NodeJS.Timeout | undefined
      const deadline = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), ABORT_GRACE_MS)
      })
      // Some engines only acknowledge receipt of the abort request.
      const stopped = await Promise.race([
        turnEnded.then(() => true),
        this.dispatchAbort(session).then(() => turnEnded).then(() => true),
        deadline,
      ]).catch(() => false)
      clearTimeout(timer)
      if (stopped) return
    }
    if (this.sessions.get(sessionKey) !== session || session.activeRunId !== activeRunId) return

    const transport = session.transport
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer)
        unsubscribe()
        if (this.sessions.get(sessionKey) === session) this.sessions.delete(sessionKey)
        session.busy = false
        session.activeRunId = null
        this.notifySessionDisposed(session, '会话已中止')
        resolve()
      }
      const unsubscribe = transport.onExit(finish)
      const timer = setTimeout(finish, ABORT_GRACE_MS)
      transport.kill('SIGKILL')
    })
  }

  async replyInteraction(sessionKey: string, reply: InteractionReply): Promise<void> {
    const session = this.sessions.get(sessionKey)
    if (!session || !session.transport.isAlive()) return
    await this.dispatchInteractionReply(session, reply)
  }

  async disposeSession(sessionKey: string): Promise<void> {
    const session = this.sessions.get(sessionKey)
    if (!session) return
    session.phase = 'disposing'
    this.sessions.delete(sessionKey)
    try {
      if (session.transport.isAlive()) {
        await this.dispatchAbort(session)
      }
    } catch {
      // ignore abort error during teardown
    }
    this.notifySessionDisposed(session, '会话已关闭')
    session.transport.kill('SIGTERM')
    const killTimer = setTimeout(() => {
      if (session.transport.isAlive()) {
        session.transport.kill('SIGKILL')
      }
    }, 3000)
    killTimer.unref()
  }

  async disposeHostSessions(hostId: string): Promise<void> {
    const keys = Array.from(this.sessions.entries())
      .filter(([, s]) => s.hostId === hostId)
      .map(([k]) => k)
    await Promise.all(keys.map((k) => this.disposeSession(k)))
  }

  async disposeBotSessions(hostId: string, botId: string): Promise<void> {
    const keys = Array.from(this.sessions.entries())
      .filter(([, s]) => s.hostId === hostId && s.botId === botId)
      .map(([k]) => k)
    await Promise.all(keys.map((k) => this.disposeSession(k)))
  }

  async disposeAll(): Promise<void> {
    clearInterval(this.sweepTimer)
    await Promise.all(Array.from(this.sessions.keys()).map((k) => this.disposeSession(k)))
  }

  private sweepIdleSessions(): void {
    const now = Date.now()
    for (const [key, session] of this.sessions.entries()) {
      if (!session.busy && now - session.lastUsedAt > IDLE_TTL_MS) {
        void this.disposeSession(key)
      }
    }
  }

  // --- Subclass protocol hooks ---
  protected isSessionReady(_session: ManagedSession): boolean {
    return true
  }

  protected onSessionDisposed(_session: ManagedSession, _reason: string): void {}

  protected isRetryablePreDispatchError(err: unknown, _session: ManagedSession): boolean {
    if (err instanceof SessionNotReadyError) return true
    if (!err || typeof err !== 'object') return false
    const name = 'name' in err ? String((err as { name?: unknown }).name ?? '') : ''
    if (name === 'AbortError') return false
    const code = 'code' in err ? String((err as { code?: unknown }).code ?? '') : ''
    if (code === 'EPIPE' || code === 'ERR_STREAM_DESTROYED' || code === 'ERR_STREAM_WRITE_AFTER_END') {
      return true
    }
    const msg = err instanceof Error ? err.message : String(err)
    return /EPIPE|write after end|stream destroyed|进程已退出|会话已关闭|会话尚未就绪|broken pipe/i.test(msg)
  }

  protected supportsDynamicPlanMode(): boolean {
    return false
  }

  protected async dispatchSetPlanMode(_session: ManagedSession, _planMode: boolean): Promise<void> {}

  protected supportsManualCompact(): boolean {
    return false
  }

  protected getUnsupportedCompactMessage(): string {
    return `当前适配器（${this.id}）暂不支持手动压缩上下文`
  }

  protected async dispatchCompact(
    _session: ManagedSession,
    _input: AdapterCompactInput,
    _runId: string,
  ): Promise<AdapterCompactResult> {
    return {
      ok: false,
      unsupported: true,
      message: this.getUnsupportedCompactMessage(),
    }
  }

  protected abstract buildSpawnSpec(input: AdapterSendInput): Promise<SpawnSpec>
  protected async onSessionStarted(_session: ManagedSession, _input: AdapterSendInput): Promise<void> {}
  protected async dispatchSetModel(_session: ManagedSession, _model: string): Promise<void> {}
  protected abstract dispatchPrompt(session: ManagedSession, input: AdapterSendInput, runId: string): Promise<void>
  protected abstract dispatchAbort(session: ManagedSession): Promise<void>
  protected abstract dispatchInteractionReply(session: ManagedSession, reply: InteractionReply): Promise<void>
  protected abstract handleProtocolLine(session: ManagedSession, line: string): void
}
