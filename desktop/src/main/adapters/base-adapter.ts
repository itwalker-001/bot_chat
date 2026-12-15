import crypto from 'crypto'
import type { EngineQuotaSnapshot } from '../../shared/composer-status'
import { resolveEffectiveModelRoute, type CliRelayEngine } from '../../shared/cli-relay'
import type { AdapterCapabilities, AdapterHealth, AgentEvent, ModelOption } from '../../shared/events'
import type {
  EngineId,
  HostConfig,
  InteractionQuestionAnswer,
  MessageAttachment,
  ThinkingLevel,
  ToolPermissionPolicy,
} from '../../shared/types'
import {
  createRemoteSshRelayFetch,
  sharedRelayBalanceClient,
  type RelayBalanceClient,
  type RelayFetchLike,
} from '../runtime/relay-balance'
import { buildRemoteProxyEnvPrefix } from '../runtime/remote-env'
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
    session.emit = (event) => {
      if (event.type === 'turn_end' && event.runId === runId) finishTurn()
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
  protected abstract buildSpawnSpec(input: AdapterSendInput): Promise<SpawnSpec>
  protected async onSessionStarted(_session: ManagedSession, _input: AdapterSendInput): Promise<void> {}
  protected async dispatchSetModel(_session: ManagedSession, _model: string): Promise<void> {}
  protected abstract dispatchPrompt(session: ManagedSession, input: AdapterSendInput, runId: string): Promise<void>
  protected abstract dispatchAbort(session: ManagedSession): Promise<void>
  protected abstract dispatchInteractionReply(session: ManagedSession, reply: InteractionReply): Promise<void>
  protected abstract handleProtocolLine(session: ManagedSession, line: string): void
}
