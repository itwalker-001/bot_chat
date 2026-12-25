import { useCallback, useEffect, useMemo, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  Activity,
  AlertCircle,
  Check,
  Copy,
  RefreshCw,
  Server,
  Trash2,
  X,
} from 'lucide-react'
import type {
  AdapterDiagnosticsSnapshot,
  AdapterSessionDiagnosticSummary,
  DiagnosticLogEntry,
} from '@shared/adapter-diagnostics'
import { engineNames, type HostConfig, type Person } from '@shared/types'
import { toast } from '../ui'

type LogFilter = 'all' | 'error' | 'lifecycle' | 'rpc' | 'stderr'

function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000))
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min}m ${sec % 60}s`
  const hr = Math.floor(min / 60)
  return `${hr}h ${min % 60}m`
}

function formatTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number, len = 2) => String(n).padStart(len, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
}

function sessionItemId(s: AdapterSessionDiagnosticSummary): string {
  return s.closedAt ? `${s.sessionKey}::${s.closedAt}` : s.sessionKey
}

export function AdapterDiagnosticsDialog({
  open,
  onOpenChange,
  hosts,
  people,
  preferredSessionKey,
  isMac,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  hosts: HostConfig[]
  people: Record<string, Person>
  preferredSessionKey?: string
  isMac: boolean
}) {
  const [snapshot, setSnapshot] = useState<AdapterDiagnosticsSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [logs, setLogs] = useState<DiagnosticLogEntry[]>([])
  const [logsLoading, setLogsLoading] = useState(false)
  const [logFilter, setLogFilter] = useState<LogFilter>('all')
  const [copied, setCopied] = useState(false)
  const [busyAction, setBusyAction] = useState(false)

  const hostNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const h of hosts) {
      map.set(h.id, h.kind === 'local' ? '本机' : h.name || h.host || h.id)
    }
    return map
  }, [hosts])

  const allSessions = useMemo(() => {
    if (!snapshot) return []
    return [...snapshot.activeSessions, ...snapshot.recentClosedSessions]
  }, [snapshot])

  const selectedSession = useMemo(() => {
    if (!selectedId) return null
    return allSessions.find((s) => sessionItemId(s) === selectedId) ?? null
  }, [allSessions, selectedId])

  const loadSnapshot = useCallback(async (pickPreferred = false) => {
    setLoading(true)
    try {
      const next = await window.desktopApi.diagnostics.getSnapshot()
      setSnapshot(next)
      const combined = [...next.activeSessions, ...next.recentClosedSessions]
      setSelectedId((prev) => {
        if (!pickPreferred && prev && combined.some((s) => sessionItemId(s) === prev)) {
          return prev
        }
        if (preferredSessionKey) {
          const exact = combined.find((s) => s.sessionKey === preferredSessionKey)
          if (exact) return sessionItemId(exact)
          const prefix = combined.find((s) => s.sessionKey.startsWith(preferredSessionKey))
          if (prefix) return sessionItemId(prefix)
        }
        const errored = combined.find((s) => s.lastErrorCode)
        if (errored) return sessionItemId(errored)
        return combined[0] ? sessionItemId(combined[0]) : null
      })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载诊断数据失败')
    } finally {
      setLoading(false)
    }
  }, [preferredSessionKey])

  useEffect(() => {
    if (!open) return
    void loadSnapshot(true)
  }, [open, loadSnapshot])

  useEffect(() => {
    if (!open || !selectedSession) {
      setLogs([])
      return
    }
    let cancelled = false
    setLogsLoading(true)
    void window.desktopApi.diagnostics
      .getSessionLogs({
        sessionKey: selectedSession.sessionKey,
        closedAt: selectedSession.closedAt,
      })
      .then((res) => {
        if (!cancelled) setLogs(res.logs)
      })
      .catch(() => {
        if (!cancelled) setLogs([])
      })
      .finally(() => {
        if (!cancelled) setLogsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, selectedSession?.sessionKey, selectedSession?.closedAt, snapshot?.generatedAt])

  const filteredLogs = useMemo(() => {
    if (logFilter === 'all') return logs
    if (logFilter === 'error') return logs.filter((l) => l.level === 'error' || l.level === 'warn' || l.kind === 'error')
    if (logFilter === 'lifecycle') return logs.filter((l) => l.kind === 'lifecycle')
    if (logFilter === 'rpc') return logs.filter((l) => l.kind === 'rpc_in' || l.kind === 'rpc_out')
    return logs.filter((l) => l.kind === 'stderr')
  }, [logs, logFilter])

  const handleDisposeIdle = async (hostId?: string) => {
    setBusyAction(true)
    try {
      const { disposedCount } = await window.desktopApi.diagnostics.disposeIdle(hostId)
      if (disposedCount > 0) toast.success(`已释放 ${disposedCount} 个空闲会话进程`)
      else toast.info('当前没有可释放的空闲会话')
      await loadSnapshot(false)
    } finally {
      setBusyAction(false)
    }
  }

  const handleDisposeSession = async (sessionKey: string) => {
    setBusyAction(true)
    try {
      const { disposed } = await window.desktopApi.diagnostics.disposeSession(sessionKey)
      if (disposed) toast.success('已释放该会话进程')
      await loadSnapshot(false)
    } finally {
      setBusyAction(false)
    }
  }

  const handleCopyReport = async () => {
    if (!snapshot) return
    const lines: string[] = [
      `# BotChat Adapter Diagnostics (${new Date(snapshot.generatedAt).toISOString()})`,
      '',
      '## Host Process Pools (LRU)',
      ...(snapshot.hosts.length
        ? snapshot.hosts.map(
            (h) =>
              `- ${hostNameById.get(h.hostId) ?? h.hostId} (${h.hostKind}): ${h.activeCount}/${h.limit} (busy=${h.busyCount}, idle=${h.idleCount})`,
          )
        : ['- (no active adapter processes)']),
      '',
    ]
    if (selectedSession) {
      lines.push(
        '## Selected Session',
        `- sessionKey: ${selectedSession.sessionKey}`,
        `- engine: ${selectedSession.engine}`,
        `- host: ${hostNameById.get(selectedSession.hostId) ?? selectedSession.hostId} (${selectedSession.hostKind})`,
        `- bot: ${people[selectedSession.botId]?.name ?? selectedSession.botId}`,
        `- model: ${selectedSession.model || '(default)'}`,
        `- cwd: ${selectedSession.cwd}`,
        `- phase: ${selectedSession.phase} (alive=${selectedSession.alive}, busy=${selectedSession.busy})`,
        ...(selectedSession.externalSessionId ? [`- externalSessionId: ${selectedSession.externalSessionId}`] : []),
        ...(selectedSession.closeReason ? [`- closeReason: ${selectedSession.closeReason}`] : []),
        ...(selectedSession.lastErrorCode
          ? [`- lastError: [${selectedSession.lastErrorCode}] ${selectedSession.lastErrorMessage ?? ''}`]
          : []),
        '',
        `## Ring Buffer Logs (${filteredLogs.length}/${logs.length})`,
        ...filteredLogs.map(
          (entry) =>
            `[${formatTime(entry.ts)}] [${entry.level.toUpperCase()}] [${entry.kind}] ${entry.summary}${
              entry.detail ? `\n    ${entry.detail}` : ''
            }`,
        ),
      )
    }
    try {
      await navigator.clipboard.writeText(lines.join('\n'))
      setCopied(true)
      toast.success('已复制诊断报告到剪贴板')
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      toast.error('复制失败')
    }
  }

  const now = snapshot?.generatedAt ?? Date.now()
  const shortcutLabel = isMac ? 'Cmd+Shift+L' : 'Ctrl+Shift+L'

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog diag-dialog" aria-describedby={undefined}>
          <div className="dialog-head diag-head">
            <div className="diag-head-title">
              <Activity size={16} />
              <Dialog.Title>适配器诊断与进程池</Dialog.Title>
              <span className="diag-shortcut-chip">{shortcutLabel}</span>
            </div>
            <div className="diag-head-actions">
              <button
                type="button"
                className="button-secondary diag-action-btn"
                disabled={loading || busyAction}
                onClick={() => void loadSnapshot(false)}
                title="刷新快照"
              >
                <RefreshCw size={13} className={loading ? 'spin-icon' : ''} />
                <span>刷新</span>
              </button>
              <button
                type="button"
                className="button-secondary diag-action-btn"
                disabled={!snapshot || busyAction}
                onClick={() => void handleDisposeIdle()}
                title="释放所有空闲会话进程（不影响正在运行中的对话）"
              >
                <Trash2 size={13} />
                <span>清理空闲</span>
              </button>
              <button
                type="button"
                className="button-primary diag-action-btn"
                disabled={!snapshot}
                onClick={() => void handleCopyReport()}
                title="复制当前脱敏诊断报告"
              >
                {copied ? <Check size={13} /> : <Copy size={13} />}
                <span>{copied ? '已复制' : '复制报告'}</span>
              </button>
              <Dialog.Close className="icon-btn" aria-label="关闭">
                <X size={18} />
              </Dialog.Close>
            </div>
          </div>

          <div className="diag-pool-strip">
            {snapshot?.hosts.length ? (
              snapshot.hosts.map((h) => {
                const ratio = h.activeCount / Math.max(1, h.limit)
                const tone = ratio >= 1 ? 'is-full' : ratio >= 0.75 ? 'is-warn' : ''
                return (
                  <div className={`diag-host-pill ${tone}`} key={h.hostId}>
                    <Server size={12} />
                    <strong>{hostNameById.get(h.hostId) ?? h.hostId}</strong>
                    <span className="diag-host-count">
                      {h.activeCount} / {h.limit}
                    </span>
                    <small>
                      运行 {h.busyCount} · 空闲 {h.idleCount}
                    </small>
                  </div>
                )
              })
            ) : (
              <span className="diag-pool-empty">当前无常驻适配器进程（空闲进程超过 15 分钟或触达主机 LRU 上限时自动回收）</span>
            )}
          </div>

          <div className="diag-body">
            <aside className="diag-session-list">
              <div className="diag-section-title">
                活跃进程 ({snapshot?.activeSessions.length ?? 0})
              </div>
              {snapshot?.activeSessions.length ? (
                snapshot.activeSessions.map((s) => {
                  const id = sessionItemId(s)
                  const active = id === selectedId
                  return (
                    <div
                      key={id}
                      className={`diag-session-item ${active ? 'is-selected' : ''}`}
                      onClick={() => setSelectedId(id)}
                    >
                      <div className="diag-session-row1">
                        <span className={`diag-dot ${s.busy ? 'is-busy' : 'is-idle'}`} />
                        <strong>{people[s.botId]?.name ?? s.botId}</strong>
                        <span className="diag-engine-tag">{engineNames[s.engine] ?? s.engine}</span>
                        {!s.busy && (
                          <button
                            type="button"
                            className="icon-btn-xs is-danger"
                            disabled={busyAction}
                            title="释放该空闲进程"
                            aria-label="释放该空闲进程"
                            onClick={(e) => {
                              e.stopPropagation()
                              void handleDisposeSession(s.sessionKey)
                            }}
                          >
                            <X size={12} />
                          </button>
                        )}
                      </div>
                      <div className="diag-session-row2">
                        <span>{hostNameById.get(s.hostId) ?? s.hostId}</span>
                        <span>·</span>
                        <span>{s.busy ? '运行中' : `空闲 ${formatDuration(now - s.lastUsedAt)}`}</span>
                        <span>·</span>
                        <span>{s.logCount} 条</span>
                      </div>
                      {s.lastErrorLabel && (
                        <div className="diag-session-err">
                          <AlertCircle size={11} />
                          <span>{s.lastErrorLabel}</span>
                        </div>
                      )}
                    </div>
                  )
                })
              ) : (
                <div className="diag-empty-hint">暂无活跃会话进程</div>
              )}

              <div className="diag-section-title" style={{ marginTop: 10 }}>
                最近已退出 / 淘汰 ({snapshot?.recentClosedSessions.length ?? 0})
              </div>
              {snapshot?.recentClosedSessions.length ? (
                snapshot.recentClosedSessions.map((s) => {
                  const id = sessionItemId(s)
                  const active = id === selectedId
                  return (
                    <div
                      key={id}
                      className={`diag-session-item is-closed ${active ? 'is-selected' : ''}`}
                      onClick={() => setSelectedId(id)}
                    >
                      <div className="diag-session-row1">
                        <span className={`diag-dot ${s.lastErrorCode ? 'is-error' : 'is-closed'}`} />
                        <strong>{people[s.botId]?.name ?? s.botId}</strong>
                        <span className="diag-engine-tag">{engineNames[s.engine] ?? s.engine}</span>
                      </div>
                      <div className="diag-session-row2">
                        <span>{s.closeReason || '已关闭'}</span>
                        <span>·</span>
                        <span>{s.logCount} 条</span>
                      </div>
                      {s.lastErrorLabel && (
                        <div className="diag-session-err">
                          <AlertCircle size={11} />
                          <span>{s.lastErrorLabel}</span>
                        </div>
                      )}
                    </div>
                  )
                })
              ) : (
                <div className="diag-empty-hint">暂无近期退出记录</div>
              )}
            </aside>

            <section className="diag-log-pane">
              {selectedSession ? (
                <>
                  <div className="diag-session-meta">
                    <div>
                      <code>{selectedSession.model || '(default model)'}</code>
                      <span className="diag-meta-sep">·</span>
                      <span title={selectedSession.cwd}>{selectedSession.cwd}</span>
                    </div>
                    <div className="diag-filter-bar" role="tablist" aria-label="日志类型筛选">
                      {(
                        [
                          ['all', '全部'],
                          ['error', '错误/告警'],
                          ['lifecycle', '生命周期'],
                          ['rpc', '协议帧'],
                          ['stderr', 'stderr'],
                        ] as Array<[LogFilter, string]>
                      ).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          role="tab"
                          aria-selected={logFilter === key}
                          className={`diag-filter-chip ${logFilter === key ? 'is-active' : ''}`}
                          onClick={() => setLogFilter(key)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {selectedSession.lastErrorMessage && (
                    <div className="diag-error-banner">
                      <AlertCircle size={13} />
                      <div>
                        <strong>
                          [{selectedSession.lastErrorCode ?? 'unknown'}] {selectedSession.lastErrorLabel ?? '异常'}
                        </strong>
                        <p>{selectedSession.lastErrorMessage}</p>
                      </div>
                    </div>
                  )}

                  <div className="diag-log-scroll">
                    {logsLoading ? (
                      <div className="diag-empty-hint">正在读取日志…</div>
                    ) : filteredLogs.length ? (
                      filteredLogs.map((entry, idx) => (
                        <div key={`${entry.ts}-${idx}`} className={`diag-log-line is-${entry.level}`}>
                          <span className="diag-log-ts">{formatTime(entry.ts)}</span>
                          <span className={`diag-log-kind kind-${entry.kind}`}>{entry.kind}</span>
                          <div className="diag-log-content">
                            <div className="diag-log-summary">{entry.summary}</div>
                            {entry.detail && <pre className="diag-log-detail">{entry.detail}</pre>}
                          </div>
                        </div>
                      ))
                    ) : (
                      <div className="diag-empty-hint">当前筛选条件下暂无日志记录</div>
                    )}
                  </div>
                </>
              ) : (
                <div className="diag-empty-center">
                  <Activity size={20} />
                  <span>选择一个会话查看脱敏协议与生命周期日志</span>
                </div>
              )}
            </section>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
