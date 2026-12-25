import type {
  AdapterDiagnosticsSnapshot,
  AdapterSessionDiagnosticSummary,
  AdapterSessionLogsResult,
  DiagnosticLogEntry,
  HostPoolStatus,
} from '../../shared/adapter-diagnostics'

export const DEFAULT_LOCAL_POOL_LIMIT = 8
export const DEFAULT_REMOTE_POOL_LIMIT = 6
export const DEFAULT_MAX_LOG_ENTRIES = 120
export const DEFAULT_MAX_RECENT_CLOSED = 12

const SECRET_KEY_PATTERN =
  /("(?:api[_-]?key|secret|password|passphrase|token|access[_-]?token|refresh[_-]?token|authorization|x-api-key)"\s*:\s*")([^"]*)(")/gi
const ENV_SECRET_PATTERN =
  /\b([A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD|PASSPHRASE)[A-Z0-9_]*)=([^\s'"]+)/g
const BEARER_PATTERN = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi
const KEY_PREFIX_PATTERN = /\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{16,})\b/g
const BASE64_DATA_PATTERN = /("(?:data|base64)"\s*:\s*")([A-Za-z0-9+/=]{160,})(")/g

export function sanitizeDiagnosticText(raw: string, maxLen = 600): string {
  if (!raw) return ''
  let text = raw
    .replace(BASE64_DATA_PATTERN, (_m, p1: string, body: string, p3: string) => `${p1}[base64 redacted, ${body.length} chars]${p3}`)
    .replace(SECRET_KEY_PATTERN, '$1[REDACTED]$3')
    .replace(ENV_SECRET_PATTERN, '$1=[REDACTED]')
    .replace(BEARER_PATTERN, '$1[REDACTED]')
    .replace(KEY_PREFIX_PATTERN, '[REDACTED_KEY]')
    .replace(/\r/g, '')
  if (text.length > maxLen) {
    text = `${text.slice(0, maxLen)}… (${raw.length} chars)`
  }
  return text
}

const NOISY_ACP_UPDATES = new Set(['agent_message_chunk', 'agent_thought_chunk'])
const NOISY_CODEX_METHODS = new Set([
  'item/agentMessage/delta',
  'item/reasoning/summaryTextDelta',
  'item/reasoning/textDelta',
  'item/commandExecution/outputDelta',
  'item/fileChange/outputDelta',
  'codex/event/agent_message_delta',
  'codex/event/agent_reasoning_delta',
  'codex/event/exec_command_output_delta',
])

export function summarizeProtocolLine(
  line: string,
  direction: 'in' | 'out',
): { level: 'info' | 'warn' | 'error'; summary: string; detail?: string } | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  const arrow = direction === 'out' ? '→' : '←'

  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    return {
      level: 'info',
      summary: `${arrow} raw: ${sanitizeDiagnosticText(trimmed, 180)}`,
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return {
      level: 'info',
      summary: `${arrow} text: ${sanitizeDiagnosticText(trimmed, 180)}`,
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      level: 'info',
      summary: `${arrow} json: ${sanitizeDiagnosticText(trimmed, 180)}`,
    }
  }

  const obj = parsed as Record<string, unknown>
  const method = typeof obj.method === 'string' ? obj.method : ''
  const type = typeof obj.type === 'string' ? obj.type : ''
  const subtype = typeof obj.subtype === 'string' ? obj.subtype : ''
  const id = obj.id !== undefined && obj.id !== null ? String(obj.id) : ''

  // Filter ultra-high-frequency token delta chunks so ring buffer keeps real protocol transitions.
  if (method && NOISY_CODEX_METHODS.has(method)) return null
  if (method === 'session/update') {
    const params = obj.params && typeof obj.params === 'object' ? (obj.params as Record<string, unknown>) : undefined
    const update = params?.update && typeof params.update === 'object' ? (params.update as Record<string, unknown>) : undefined
    const updateType = typeof update?.sessionUpdate === 'string' ? update.sessionUpdate : ''
    if (NOISY_ACP_UPDATES.has(updateType)) return null
    const extra = updateType ? ` (${updateType})` : ''
    return {
      level: 'info',
      summary: `${arrow} session/update${extra}`,
      detail: sanitizeDiagnosticText(trimmed, 420),
    }
  }
  if (type === 'stream_event') {
    const ev = obj.event && typeof obj.event === 'object' ? (obj.event as Record<string, unknown>) : undefined
    const evType = typeof ev?.type === 'string' ? ev.type : ''
    if (evType === 'content_block_delta' || evType === 'ping') return null
    return {
      level: 'info',
      summary: `${arrow} stream_event${evType ? ` (${evType})` : ''}`,
    }
  }
  if (type === 'message_update') {
    const ev =
      obj.assistantMessageEvent && typeof obj.assistantMessageEvent === 'object'
        ? (obj.assistantMessageEvent as Record<string, unknown>)
        : undefined
    const evType = typeof ev?.type === 'string' ? ev.type : ''
    if (evType === 'text_delta' || evType === 'thinking_delta') return null
  }

  const hasError = Boolean(obj.error) || obj.success === false || obj.is_error === true || type === 'error'
  const parts: string[] = [arrow]
  if (method) {
    parts.push(method)
  } else if (type) {
    parts.push(subtype ? `${type}:${subtype}` : type)
  } else if ('result' in obj) {
    parts.push('rpc_result')
  } else if ('error' in obj) {
    parts.push('rpc_error')
  } else {
    parts.push('frame')
  }

  if (id) parts.push(`#${id}`)
  if (typeof obj.command === 'string') parts.push(`cmd=${obj.command}`)
  if (typeof obj.success === 'boolean') parts.push(obj.success ? 'ok' : 'fail')

  const result = obj.result && typeof obj.result === 'object' ? (obj.result as Record<string, unknown>) : undefined
  if (typeof result?.stopReason === 'string') parts.push(`stop=${result.stopReason}`)
  if (typeof result?.sessionId === 'string') parts.push(`sid=${result.sessionId.slice(0, 12)}`)
  if (typeof obj.session_id === 'string') parts.push(`sid=${obj.session_id.slice(0, 12)}`)

  const errObj = obj.error && typeof obj.error === 'object' ? (obj.error as Record<string, unknown>) : undefined
  const errMsg =
    typeof obj.error === 'string'
      ? obj.error
      : typeof errObj?.message === 'string'
        ? errObj.message
        : ''
  if (errMsg) {
    parts.push(`err=${sanitizeDiagnosticText(errMsg, 120)}`)
  }

  const includeDetail =
    hasError ||
    direction === 'out' ||
    Boolean(method) ||
    type === 'result' ||
    type === 'system' ||
    type === 'control_request' ||
    type === 'control_response' ||
    type === 'response'

  return {
    level: hasError ? 'error' : 'info',
    summary: parts.join(' '),
    ...(includeDetail ? { detail: sanitizeDiagnosticText(trimmed, 460) } : {}),
  }
}

export class SessionDiagnosticBuffer {
  private readonly maxEntries: number
  private readonly entries: DiagnosticLogEntry[] = []

  constructor(maxEntries = DEFAULT_MAX_LOG_ENTRIES) {
    this.maxEntries = maxEntries
  }

  push(entry: Omit<DiagnosticLogEntry, 'ts'> & { ts?: number }): void {
    this.entries.push({
      ts: entry.ts ?? Date.now(),
      level: entry.level,
      kind: entry.kind,
      summary: sanitizeDiagnosticText(entry.summary, 260),
      ...(entry.detail ? { detail: sanitizeDiagnosticText(entry.detail, 500) } : {}),
    })
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries)
    }
  }

  getEntries(): DiagnosticLogEntry[] {
    return this.entries.slice()
  }

  get size(): number {
    return this.entries.length
  }
}

export interface PoolManagedAdapter {
  listActiveSessionDiagnostics(): AdapterSessionDiagnosticSummary[]
  getActiveSessionLogs(sessionKey: string): AdapterSessionLogsResult | null
  recordLifecycleLog(sessionKey: string, summary: string, level?: 'info' | 'warn' | 'error'): void
  disposeSession(sessionKey: string): Promise<void>
}

interface ClosedSessionRecord {
  summary: AdapterSessionDiagnosticSummary
  logs: DiagnosticLogEntry[]
}

export interface SessionPoolLimits {
  localMaxSessions?: number
  remoteMaxSessions?: number
  maxRecentClosed?: number
}

/**
 * Coordinates cross-adapter per-host LRU process limits and retains post-mortem
 * diagnostic ring buffers for recently exited/evicted sessions.
 */
export class AdapterSessionPoolCoordinator {
  private readonly adapters = new Set<PoolManagedAdapter>()
  private readonly recentClosed: ClosedSessionRecord[] = []
  private readonly localMaxSessions: number
  private readonly remoteMaxSessions: number
  private readonly maxRecentClosed: number

  constructor(limits: SessionPoolLimits = {}) {
    this.localMaxSessions = Math.max(1, limits.localMaxSessions ?? DEFAULT_LOCAL_POOL_LIMIT)
    this.remoteMaxSessions = Math.max(1, limits.remoteMaxSessions ?? DEFAULT_REMOTE_POOL_LIMIT)
    this.maxRecentClosed = Math.max(1, limits.maxRecentClosed ?? DEFAULT_MAX_RECENT_CLOSED)
  }

  registerAdapter(adapter: PoolManagedAdapter): void {
    this.adapters.add(adapter)
  }

  getHostLimit(hostKind: 'local' | 'remote'): number {
    return hostKind === 'remote' ? this.remoteMaxSessions : this.localMaxSessions
  }

  async evictIdleIfNeeded(
    hostId: string,
    hostKind: 'local' | 'remote',
    excludeSessionKey?: string,
  ): Promise<string[]> {
    const limit = this.getHostLimit(hostKind)
    const evicted: string[] = []

    for (;;) {
      const hostSessions: Array<{ adapter: PoolManagedAdapter; summary: AdapterSessionDiagnosticSummary }> = []
      for (const adapter of this.adapters) {
        for (const summary of adapter.listActiveSessionDiagnostics()) {
          if (summary.hostId === hostId && summary.alive) {
            hostSessions.push({ adapter, summary })
          }
        }
      }

      if (hostSessions.length < limit) break

      const idleCandidates = hostSessions
        .filter(
          ({ summary }) =>
            !summary.busy &&
            summary.phase !== 'initializing' &&
            summary.phase !== 'disposing' &&
            summary.sessionKey !== excludeSessionKey,
        )
        .sort((a, b) => a.summary.lastUsedAt - b.summary.lastUsedAt)

      const victim = idleCandidates[0]
      if (!victim) {
        // Never kill an active busy/initializing turn; allow temporary burst above limit.
        break
      }

      victim.adapter.recordLifecycleLog(
        victim.summary.sessionKey,
        `主机进程池达到上限 (${hostSessions.length}/${limit})，按 LRU 淘汰最久未用空闲会话`,
        'warn',
      )
      await victim.adapter.disposeSession(victim.summary.sessionKey)
      evicted.push(victim.summary.sessionKey)
    }

    return evicted
  }

  recordClosedSession(summary: AdapterSessionDiagnosticSummary, logs: DiagnosticLogEntry[]): void {
    this.recentClosed.unshift({
      summary: { ...summary, alive: false, busy: false, phase: 'closed', closedAt: summary.closedAt ?? Date.now() },
      logs: logs.slice(),
    })
    if (this.recentClosed.length > this.maxRecentClosed) {
      this.recentClosed.length = this.maxRecentClosed
    }
  }

  getSnapshot(): AdapterDiagnosticsSnapshot {
    const activeSessions: AdapterSessionDiagnosticSummary[] = []
    const hostMap = new Map<string, HostPoolStatus>()

    for (const adapter of this.adapters) {
      for (const summary of adapter.listActiveSessionDiagnostics()) {
        activeSessions.push(summary)
        let hostStatus = hostMap.get(summary.hostId)
        if (!hostStatus) {
          hostStatus = {
            hostId: summary.hostId,
            hostKind: summary.hostKind,
            activeCount: 0,
            busyCount: 0,
            idleCount: 0,
            limit: this.getHostLimit(summary.hostKind),
          }
          hostMap.set(summary.hostId, hostStatus)
        }
        if (summary.alive) {
          hostStatus.activeCount += 1
          if (summary.busy) hostStatus.busyCount += 1
          else hostStatus.idleCount += 1
        }
      }
    }

    activeSessions.sort((a, b) => b.lastUsedAt - a.lastUsedAt)
    const hosts = Array.from(hostMap.values()).sort((a, b) => {
      if (a.hostKind !== b.hostKind) return a.hostKind === 'local' ? -1 : 1
      return b.activeCount - a.activeCount
    })

    return {
      generatedAt: Date.now(),
      hosts,
      activeSessions,
      recentClosedSessions: this.recentClosed.map((item) => item.summary),
    }
  }

  getSessionLogs(sessionKey: string, closedAt?: number): AdapterSessionLogsResult {
    if (closedAt === undefined) {
      for (const adapter of this.adapters) {
        const found = adapter.getActiveSessionLogs(sessionKey)
        if (found) return found
      }
    }
    const closed = this.recentClosed.find(
      (item) =>
        item.summary.sessionKey === sessionKey &&
        (closedAt === undefined || item.summary.closedAt === closedAt),
    )
    if (closed) {
      return { session: closed.summary, logs: closed.logs.slice() }
    }
    return { session: null, logs: [] }
  }

  async disposeSession(sessionKey: string): Promise<boolean> {
    for (const adapter of this.adapters) {
      const active = adapter.listActiveSessionDiagnostics().find((s) => s.sessionKey === sessionKey)
      if (active) {
        await adapter.disposeSession(sessionKey)
        return true
      }
    }
    return false
  }

  async disposeIdleSessions(hostId?: string): Promise<number> {
    const targets: Array<{ adapter: PoolManagedAdapter; sessionKey: string }> = []
    for (const adapter of this.adapters) {
      for (const summary of adapter.listActiveSessionDiagnostics()) {
        if (hostId && summary.hostId !== hostId) continue
        if (!summary.busy && summary.phase !== 'initializing') {
          targets.push({ adapter, sessionKey: summary.sessionKey })
        }
      }
    }
    await Promise.all(targets.map((t) => t.adapter.disposeSession(t.sessionKey)))
    return targets.length
  }
}
