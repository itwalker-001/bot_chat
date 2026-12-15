import { useEffect, useRef, useState } from 'react'
import { GitBranch, MessageSquare, Plus, Search, TerminalSquare, Trash2, X } from 'lucide-react'
import type { SessionHistoryItem } from '@shared/ipc'
import { Tooltip } from './Tooltip'

interface SessionHistoryViewProps {
  projectId: string
  botId: string
  botName: string
  projectName?: string
  activeTabId?: string
  splitTabId?: string | null
  activeStreamTabIds: Set<string>
  onLoadHistory: (projectId: string, botId: string, query?: string) => Promise<SessionHistoryItem[]>
  onSelectSession: (tabId: string) => Promise<void>
  onNewChat: () => void
  onDeleteSession: (tabId: string) => Promise<void>
}

function isGenericTabTitle(title: string): boolean {
  const t = title.trim()
  return !t || t === 'AI 对话' || t === 'AI 聊天' || t === '新对话' || t === '新聊天' || t === '主会话' || t === '主聊天' || /^(?:对话|聊天)\s*\d+$/.test(t)
}

function formatRelativeTime(iso: string, fallbackTime?: string): string {
  if (!iso) return fallbackTime ?? ''
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return fallbackTime ?? ''
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h`
  const diffDay = Math.floor(diffHr / 24)
  if (diffDay < 30) return `${diffDay}d`
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()}`
}

export function SessionHistoryView({
  projectId,
  botId,
  botName,
  projectName,
  activeTabId,
  splitTabId,
  activeStreamTabIds,
  onLoadHistory,
  onSelectSession,
  onNewChat,
  onDeleteSession,
}: SessionHistoryViewProps) {
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<SessionHistoryItem[]>([])
  const [loading, setLoading] = useState(true)
  const [openingId, setOpeningId] = useState<string | null>(null)
  const loadRef = useRef(onLoadHistory)
  loadRef.current = onLoadHistory

  useEffect(() => {
    let cancelled = false
    const timer = setTimeout(() => {
      setLoading(true)
      void loadRef
        .current(projectId, botId, query.trim() || undefined)
        .then((rows) => {
          if (!cancelled) setItems(rows)
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }, query ? 150 : 0)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [projectId, botId, query])

  const handleOpen = async (tabId: string) => {
    setOpeningId(tabId)
    try {
      await onSelectSession(tabId)
    } finally {
      setOpeningId(null)
    }
  }

  const handleDelete = async (tabId: string) => {
    await onDeleteSession(tabId)
    setItems((prev) => prev.filter((it) => it.id !== tabId))
  }

  return (
    <div className="session-history-view">
      <div className="session-history-inner">
        <div className="session-history-toolbar">
          <div className="session-history-search">
            <Search size={14} className="session-history-search-icon" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`搜索「${botName}」的历史聊天…`}
              aria-label="搜索历史聊天"
              autoFocus
            />
            {query && (
              <button
                type="button"
                className="session-history-search-clear"
                aria-label="清空搜索"
                onClick={() => setQuery('')}
              >
                <X size={13} />
              </button>
            )}
          </div>
          <button type="button" className="session-history-new-btn" onClick={onNewChat}>
            <Plus size={14} />
            <span>新建聊天</span>
          </button>
        </div>

        <div className="session-history-list" role="list" aria-label="聊天历史列表">
          {loading && items.length === 0 ? (
            <div className="session-history-empty">正在读取聊天历史…</div>
          ) : items.length > 0 ? (
            items.map((it) => {
              const isCurrent = !it.archived && (it.id === activeTabId || it.id === splitTabId)
              const isStreaming = activeStreamTabIds.has(it.id)
              const displayTitle =
                isGenericTabTitle(it.title) && it.firstUserPreview ? it.firstUserPreview : it.title
              const preview =
                it.lastMessagePreview ||
                (it.kind === 'terminal' ? `CLI 终端 · ${it.cwd || '跟随 Bot 目录'}` : '暂无消息，点击进入聊天')
              const timeLabel = formatRelativeTime(it.lastActiveAt, it.lastMessageTime)
              return (
                <div
                  key={it.id}
                  role="listitem"
                  className={`session-history-row ${isCurrent ? 'is-current' : ''} ${openingId === it.id ? 'is-opening' : ''}`}
                  onClick={() => void handleOpen(it.id)}
                >
                  <div className="session-history-row-icon">
                    {isStreaming ? (
                      <Tooltip content="生成中"><span className="session-history-live-dot"  /></Tooltip>
                    ) : it.kind === 'terminal' ? (
                      <TerminalSquare size={15} />
                    ) : (
                      <MessageSquare size={15} />
                    )}
                  </div>
                  <div className="session-history-row-body">
                    <div className="session-history-row-head">
                      <span className="session-history-row-title">{displayTitle}</span>
                      <div className="session-history-row-badges">
                        {isCurrent && <span className="session-history-badge is-active">当前</span>}
                        {it.archived && <span className="session-history-badge">已归档</span>}
                        {it.cwd && <span className="session-history-badge" title={it.cwd}>独立目录</span>}
                        {it.branch && (
                          <span className="session-history-badge">
                            <GitBranch size={10} />
                            {it.branch}
                          </span>
                        )}
                        {it.messageCount > 0 && (
                          <span className="session-history-count">{it.messageCount} 条</span>
                        )}
                      </div>
                      <span className="session-history-row-time">{timeLabel}</span>
                      {!isCurrent && (
                        <Tooltip content="永久删除该聊天"><button
                          type="button"
                          className="session-history-delete-btn"
                          aria-label={`永久删除聊天 ${displayTitle}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            void handleDelete(it.id)
                          }}
                        >
                          <Trash2 size={13} />
                        </button></Tooltip>
                      )}
                    </div>
                    <p className="session-history-row-preview">{preview}</p>
                  </div>
                </div>
              )
            })
          ) : (
            <div className="session-history-empty">
              {query ? `未找到包含「${query}」的聊天，试试其他关键词或新建聊天。` : '暂无历史聊天，点击右上角新建聊天。'}
            </div>
          )}
        </div>

        <p className="session-history-footnote">
          {projectName ? `「${projectName}」下 ` : ''}
          {botName} 的所有历史聊天记录均保存在本地 SQLite 中；关闭标签页后自动归档，点击任意聊天时再按需加载上下文。
        </p>
      </div>
    </div>
  )
}
