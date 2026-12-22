import { execFile } from 'child_process'
import crypto from 'crypto'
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

export interface ManagedSession {
  sessionKey: string
  hostId: string
  botId: string
  cwd: string
  model?: string
  routeKey?: string
  thinkingLevel?: ThinkingLevel
  policySignature: string
  agentProxyUrl?: string
  remoteNoProxy?: string
  transport: ProcessTransport
  activeRunId: string | null
  busy: boolean
  turnEnded?: Promise<void>
  lastUsedAt: number
  emit: (event: AgentEvent) => void
  pendingRequests: Map<string, PendingRpcRequest>
  stderrTail: string[]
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
export abstract class BaseAgentAdapter {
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
  private readonly sweepTimer: NodeJS.Timeout

  constructor(sshPool?: SshPool, relayBalanceClient: RelayBalanceClient = sharedRelayBalanceClient) {
    this.sshPool = sshPool
    this.relayBalanceClient = relayBalanceClient
    this.sweepTimer = setInterval(() => this.sweepIdleSessions(), 60_000)
    this.sweepTimer.unref()
  }

  setRelayBalanceClient(client: RelayBalanceClient): void {
    this.relayBalanceClient = client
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
      num(raw.contextWindow) ?? this.resolveModelContextWindow(session.hostId, session.model)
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

  private async ensureSession(input: AdapterSendInput, emit: (event: AgentEvent) => void): Promise<ManagedSession> {
    const existing = this.sessions.get(input.sessionKey)
    const policySignature = JSON.stringify(input.toolPolicy ?? null)
    const agentProxyUrl = input.host.kind === 'remote' ? input.host.agentProxyUrl : undefined
    const remoteNoProxy = input.host.kind === 'remote' ? input.host.remoteNoProxy : undefined
    const routeKey = this.getSessionRouteKey(input.host.id, input.model)
    const modelMatches =
      this.getCapabilities().hotModelSwitch ||
      input.model === undefined ||
      input.model === existing?.model
    if (
      existing &&
      existing.transport.isAlive() &&
      existing.cwd === input.cwd &&
      existing.policySignature === policySignature &&
      existing.agentProxyUrl === agentProxyUrl &&
      existing.remoteNoProxy === remoteNoProxy &&
      existing.routeKey === routeKey &&
      existing.thinkingLevel === (input.thinkingLevel ?? '') &&
      modelMatches
    ) {
      existing.emit = emit
      existing.lastUsedAt = Date.now()
      if (input.model !== undefined && input.model !== existing.model) {
        try {
          await this.dispatchSetModel(existing, input.model)
          existing.model = input.model
        } catch (err) {
          await this.disposeSession(input.sessionKey)
          throw err
        }
      }
      return existing
    }

    if (existing) {
      await this.disposeSession(input.sessionKey)
    }

    input.signal?.throwIfAborted()
    const spec = await this.buildSpawnSpec(input)
    input.signal?.throwIfAborted()
    const transport = await this.createTransport(spec, input.host)
    if (input.signal?.aborted) {
      transport.kill('SIGKILL')
      input.signal.throwIfAborted()
    }
    const session: ManagedSession = {
      sessionKey: input.sessionKey,
      hostId: input.host.id,
      botId: input.botId,
      cwd: input.cwd,
      model: input.model,
      routeKey,
      thinkingLevel: input.thinkingLevel ?? '',
      policySignature,
      agentProxyUrl,
      remoteNoProxy,
      transport,
      activeRunId: null,
      busy: false,
      lastUsedAt: Date.now(),
      emit,
      pendingRequests: new Map(),
      stderrTail: [],
      externalSessionId: input.externalSessionId,
    }

    transport.onLine((line) => {
      session.lastUsedAt = Date.now()
      this.handleProtocolLine(session, line)
    })

    transport.onStderr((chunk) => {
      session.stderrTail.push(chunk)
      if (session.stderrTail.length > 30) session.stderrTail.shift()
    })

    transport.onExit((code) => {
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
          message: tail ? `进程异常退出 (code=${code}): ${tail.slice(-240)}` : `进程意外退出 (code=${code})`,
        })
        session.emit({ type: 'turn_end', runId, aborted: true })
      }
      if (this.sessions.get(input.sessionKey) === session) {
        this.sessions.delete(input.sessionKey)
      }
    })

    this.sessions.set(input.sessionKey, session)
    try {
      await this.onSessionStarted(session, input)
    } catch (err) {
      // Never reuse a session whose initialization/model selection was not confirmed.
      if (this.sessions.get(input.sessionKey) === session) {
        this.sessions.delete(input.sessionKey)
      }
      session.transport.kill('SIGTERM')
      throw err
    }
    return session
  }

  async sendMessage(input: AdapterSendInput, emit: (event: AgentEvent) => void): Promise<string> {
    input.signal?.throwIfAborted()
    const existing = this.sessions.get(input.sessionKey)
    if (existing && existing.transport.isAlive() && existing.busy) {
      throw new Error('当前会话仍在处理上一轮任务，请等待完成后再发送或先停止当前任务')
    }
    const session = await this.ensureSession(input, emit)
    input.signal?.throwIfAborted()
    const runId = crypto.randomUUID()
    let finishTurn!: () => void
    session.turnEnded = new Promise<void>((resolve) => { finishTurn = resolve })
    const estimatedPromptTokens = estimateTextTokens(input.promptText)
    let turnOutputText = ''
    session.emit = (event) => {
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
    }
    session.activeRunId = runId
    session.busy = true
    session.lastUsedAt = Date.now()
    try {
      if (session.agentProxyUrl) {
        emit({ type: 'remote_agent_proxy_applied', runId, url: session.agentProxyUrl })
      }
      await this.dispatchPrompt(session, input, runId)
      return runId
    } catch (err) {
      if (session.activeRunId === runId && !input.signal?.aborted) {
        session.busy = false
        session.activeRunId = null
        finishTurn()
      }
      throw err
    }
  }

  canCompact(): boolean {
    return this.supportsManualCompact()
  }

  hasAliveSession(sessionKey: string): boolean {
    const existing = this.sessions.get(sessionKey)
    return Boolean(existing && existing.transport.isAlive())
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
    input.signal?.throwIfAborted()
    const existing = this.sessions.get(input.sessionKey)
    if (existing && existing.transport.isAlive() && existing.busy) {
      return {
        ok: false,
        message: '当前会话仍在处理任务，请等待完成后再压缩上下文',
      }
    }
    if ((!existing || !existing.transport.isAlive()) && !input.externalSessionId) {
      return {
        ok: false,
        message: '当前尚未建立底层会话，暂无可压缩的上下文',
      }
    }

    const session = await this.ensureSession({ ...input, promptText: '' }, emit)
    input.signal?.throwIfAborted()
    const runId = `compact-${crypto.randomUUID()}`
    const prevContextTokens = session.lastContextTokens
    session.emit = emit
    session.activeRunId = runId
    session.busy = true
    session.lastUsedAt = Date.now()
    try {
      const result = await this.dispatchCompact(session, input, runId)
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
    } finally {
      if (session.activeRunId === runId) {
        session.busy = false
        session.activeRunId = null
      }
    }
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
    this.sessions.delete(sessionKey)
    try {
      if (session.transport.isAlive()) {
        await this.dispatchAbort(session)
      }
    } catch {
      // ignore abort error during teardown
    }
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
