import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { GitLog, type Commit, type GitLogEntry } from '@tomplum/react-git-log'
import {
  Check,
  Copy,
  FileCode2,
  GitBranch,
  GitCommitHorizontal,
  GitGraph,
  Loader2,
  RefreshCw,
  Search,
  Tag,
  X,
} from 'lucide-react'
import type {
  GitChangeStatus,
  GitCommitDetailResult,
  GitLogCommitEntry,
  GitStatusSummary,
} from '@shared/git-changes'
import { Tooltip } from './Tooltip'

interface GitGraphMeta {
  fullHash: string
  refs: string[]
}

interface ParsedGitRef {
  raw: string
  label: string
  kind: 'head' | 'tag' | 'branch'
}

export interface GitGraphPaneProps {
  cwd: string
  hostId?: string
  themeMode: 'light' | 'dark'
  embedded?: boolean
  width?: number
  isResizing?: boolean
  statusSummary: GitStatusSummary | null
  refreshTick?: number
  onStartResize?: (e: ReactMouseEvent<HTMLDivElement>) => void
  onClose?: () => void
}

const PAGE_STEP = 150
const MAX_LOG_LIMIT = 1000
const GIT_LOG_CLASSES = {
  containerClass: 'botchat-git-log-container',
  containerStyles: { height: 'auto' as const },
}
// Library base row height is 40px; rowSpacing = -10 yields a crisp 30px row height
// while keeping curve connector height (40 - 10 - 24) / 2 = 3px > 0.
const GRAPH_ROW_SPACING = -10
const GRAPH_HIGHLIGHT_HEIGHT = 26
const MAX_INLINE_REFS = 2

// Note: @tomplum/react-git-log parses colours via rgb() string manipulation
// (shiftAlphaChannel / reduceOpacity), so colours MUST use `rgb(r, g, b)` syntax.
const LIGHT_GRAPH_COLOURS = [
  'rgb(79, 70, 229)',   // #4f46e5 Indigo
  'rgb(13, 148, 136)',  // #0d9488 Teal
  'rgb(217, 119, 6)',   // #d97706 Amber
  'rgb(2, 132, 199)',   // #0284c7 Sky
  'rgb(124, 58, 237)',  // #7c3aed Violet
  'rgb(225, 29, 72)',   // #e11d48 Rose
]
const DARK_GRAPH_COLOURS = [
  'rgb(129, 140, 248)', // #818cf8 Indigo
  'rgb(45, 212, 191)',  // #2dd4bf Teal
  'rgb(251, 191, 36)',  // #fbbf24 Amber
  'rgb(56, 189, 248)',  // #38bdf8 Sky
  'rgb(167, 139, 250)', // #a78bfa Violet
  'rgb(251, 113, 133)', // #fb7185 Rose
]

const STATUS_LETTER: Record<GitChangeStatus, string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  untracked: 'U',
  conflicted: 'C',
}

function parseCommitRefs(refs?: string[]): ParsedGitRef[] {
  if (!refs || refs.length === 0) return []
  const parsed: ParsedGitRef[] = []
  for (const rawItem of refs) {
    const raw = rawItem.trim()
    if (!raw) continue
    // Skip noisy remote symbolic HEAD pointers like "origin/HEAD" or "origin/HEAD -> origin/main"
    if (/^[^/]+\/HEAD(\s*->|$)/.test(raw)) continue
    if (raw.startsWith('HEAD -> ')) {
      parsed.push({ raw, label: raw.slice('HEAD -> '.length).trim(), kind: 'head' })
    } else if (raw === 'HEAD') {
      parsed.push({ raw, label: 'HEAD', kind: 'head' })
    } else if (raw.startsWith('tag: ')) {
      parsed.push({ raw, label: raw.slice('tag: '.length).trim(), kind: 'tag' })
    } else {
      parsed.push({ raw, label: raw, kind: 'branch' })
    }
  }
  const order: Record<ParsedGitRef['kind'], number> = { head: 0, tag: 1, branch: 2 }
  parsed.sort((a, b) => order[a.kind] - order[b.kind])
  return parsed
}

function formatCommitTime(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function formatCompactRelativeTime(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  const ts = d.getTime()
  if (Number.isNaN(ts)) return ''
  const diffSec = Math.floor((Date.now() - ts) / 1000)
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m前`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour}h前`
  const diffDay = Math.floor(diffHour / 24)
  if (diffDay < 7) return `${diffDay}天前`
  const nowYear = new Date().getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  if (d.getFullYear() === nowYear) return `${month}-${day}`
  return `${d.getFullYear()}-${month}-${day}`
}

export const GitGraphPane = memo(function GitGraphPane({
  cwd,
  hostId,
  themeMode,
  embedded = false,
  width,
  isResizing = false,
  statusSummary,
  refreshTick = 0,
  onStartResize,
  onClose,
}: GitGraphPaneProps) {
  const [scope, setScope] = useState<'all' | 'current'>('all')
  const [limit, setLimit] = useState(PAGE_STEP)
  const [searchQuery, setSearchQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [currentBranch, setCurrentBranch] = useState('')
  const [rawEntries, setRawEntries] = useState<GitLogCommitEntry[]>([])
  const [hasMore, setHasMore] = useState(false)

  const [selectedCommit, setSelectedCommit] = useState<Commit<GitGraphMeta> | null>(null)
  const [detail, setDetail] = useState<GitCommitDetailResult | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [copiedHash, setCopiedHash] = useState(false)

  const requestSeqRef = useRef(0)
  const detailSeqRef = useRef(0)
  const copyTimerRef = useRef<number | null>(null)
  const lastRefreshTickRef = useRef(refreshTick)
  const prevScopeKeyRef = useRef(`${cwd}\0${hostId ?? ''}\0${scope}`)

  useEffect(() => {
    return () => {
      requestSeqRef.current += 1
      detailSeqRef.current += 1
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
        copyTimerRef.current = null
      }
    }
  }, [])

  const fetchLog = useCallback(
    async (nextLimit: number, nextScope: 'all' | 'current') => {
      if (!cwd) return
      const seq = ++requestSeqRef.current
      setLoading(true)
      setError(null)
      try {
        const res = await window.desktopApi.git.log({
          cwd,
          hostId,
          limit: nextLimit,
          scope: nextScope,
        })
        if (requestSeqRef.current !== seq) return
        if (!res.ok) {
          setError(res.error || '读取 Git 提交历史失败')
          setRawEntries([])
          setHasMore(false)
          setCurrentBranch(res.currentBranch || '')
          return
        }
        setCurrentBranch(res.currentBranch || 'HEAD')
        setRawEntries(res.entries)
        setHasMore(res.hasMore)
      } catch (err) {
        if (requestSeqRef.current !== seq) return
        setError(err instanceof Error ? err.message : '读取 Git 提交历史失败')
        setRawEntries([])
        setHasMore(false)
      } finally {
        if (requestSeqRef.current === seq) setLoading(false)
      }
    },
    [cwd, hostId],
  )

  useEffect(() => {
    if (!cwd) return
    const scopeKey = `${cwd}\0${hostId ?? ''}\0${scope}`
    if (prevScopeKeyRef.current !== scopeKey) {
      prevScopeKeyRef.current = scopeKey
      setSelectedCommit(null)
      setDetail(null)
      if (limit !== PAGE_STEP) {
        setLimit(PAGE_STEP)
        return
      }
    }
    void fetchLog(limit, scope)
  }, [cwd, hostId, scope, limit, fetchLog])

  useEffect(() => {
    if (refreshTick !== lastRefreshTickRef.current) {
      lastRefreshTickRef.current = refreshTick
      if (cwd) {
        void fetchLog(limit, scope)
      }
    }
  }, [refreshTick, cwd, limit, scope, fetchLog])

  const handleSelectCommit = useCallback(
    (commit?: Commit<GitGraphMeta>) => {
      if (!commit || !commit.hash || commit.hash === 'index') {
        setSelectedCommit(null)
        setDetail(null)
        return
      }
      setSelectedCommit(commit)
      const seq = ++detailSeqRef.current
      setDetailLoading(true)
      const targetHash = commit.fullHash || commit.hash
      window.desktopApi.git
        .commitDetail({ cwd, hostId, hash: targetHash })
        .then((res) => {
          if (detailSeqRef.current !== seq) return
          setDetail(res)
        })
        .catch((err) => {
          if (detailSeqRef.current !== seq) return
          setDetail({
            ok: false,
            hash: commit.hash,
            fullHash: targetHash,
            message: commit.message,
            body: '',
            authorName: commit.author?.name ?? '',
            authorEmail: commit.author?.email ?? '',
            date: commit.committerDate,
            parents: commit.parents,
            files: [],
            error: err instanceof Error ? err.message : '加载提交详情失败',
          })
        })
        .finally(() => {
          if (detailSeqRef.current === seq) setDetailLoading(false)
        })
    },
    [cwd, hostId],
  )

  const logEntries = useMemo<GitLogEntry<GitGraphMeta>[]>(
    () =>
      rawEntries.map((entry) => ({
        hash: entry.hash,
        parents: entry.parents,
        branch: entry.branch,
        message: entry.message,
        committerDate: entry.committerDate,
        authorDate: entry.authorDate,
        author: entry.author,
        fullHash: entry.fullHash,
        refs: entry.refs,
      })),
    [rawEntries],
  )

  const normalizedQuery = searchQuery.trim().toLowerCase()
  const matchesQuery = useCallback(
    (c: {
      hash: string
      fullHash?: string
      message: string
      branch: string
      author?: { name?: string; email?: string }
      refs?: string[]
    }) => {
      if (!normalizedQuery) return true
      if (c.hash.toLowerCase().includes(normalizedQuery)) return true
      if (c.fullHash?.toLowerCase().includes(normalizedQuery)) return true
      if (c.message.toLowerCase().includes(normalizedQuery)) return true
      if (c.branch.toLowerCase().includes(normalizedQuery)) return true
      if (c.author?.name?.toLowerCase().includes(normalizedQuery)) return true
      if (c.refs?.some((r) => r.toLowerCase().includes(normalizedQuery))) return true
      return false
    },
    [normalizedQuery],
  )

  const commitFilter = useMemo(() => {
    if (!normalizedQuery) return undefined
    return (commits: Commit<GitGraphMeta>[]) => commits.filter((c) => matchesQuery(c))
  }, [normalizedQuery, matchesQuery])

  const filteredMatchCount = useMemo(() => {
    if (!normalizedQuery) return rawEntries.length
    let count = 0
    for (const entry of rawEntries) {
      if (matchesQuery(entry)) count += 1
    }
    return count
  }, [rawEntries, normalizedQuery, matchesQuery])

  const graphColours = themeMode === 'dark' ? DARK_GRAPH_COLOURS : LIGHT_GRAPH_COLOURS

  const renderGraphNode = useCallback(
    ({
      commit,
      colour,
    }: {
      commit: Commit<GitGraphMeta>
      colour: string
      nodeSize: number
      rowIndex: number
      columnIndex: number
      isIndexPseudoNode: boolean
    }) => {
      const isMerge = commit.parents.length > 1
      const hasHeadRef = commit.refs?.some((r) => r === 'HEAD' || r.startsWith('HEAD -> ')) ?? false
      return (
        <span
          className={`git-graph-node ${isMerge ? 'is-merge' : ''} ${hasHeadRef ? 'is-head' : ''}`}
          style={
            isMerge
              ? { borderColor: colour }
              : { backgroundColor: colour }
          }
        />
      )
    },
    [],
  )

  const renderCommitRow = useCallback(
    ({
      commit,
      selected,
      previewed,
      backgroundColour,
    }: {
      commit: Commit
      selected: boolean
      previewed: boolean
      backgroundColour: string
    }) => {
      const meta = commit as Commit<GitGraphMeta>
      const parsedRefs = parseCommitRefs(meta.refs)
      const visibleRefs = parsedRefs.slice(0, MAX_INLINE_REFS)
      const overflowRefs = parsedRefs.slice(MAX_INLINE_REFS)
      const isMerge = commit.parents.length > 1
      const authorName = commit.author?.name || ''
      const relativeTime = formatCompactRelativeTime(commit.committerDate)
      const fullTime = formatCommitTime(commit.committerDate)
      const shortHash = commit.hash.slice(0, 7)

      return (
        <div className={`git-graph-row ${selected ? 'is-selected' : ''} ${previewed ? 'is-previewed' : ''}`}>
          <div
            className="git-graph-row-inner"
            style={{
              background: selected || previewed ? backgroundColour : 'transparent',
            }}
          >
            <div className="git-graph-row-main">
              {visibleRefs.length > 0 && (
                <span className="git-graph-inline-refs">
                  {visibleRefs.map((ref) => (
                    <Tooltip key={ref.raw} content={ref.raw}>
                      <span className={`git-graph-ref-badge is-${ref.kind}`}>
                        {ref.kind === 'head' && <GitBranch size={10} />}
                        {ref.kind === 'tag' && <Tag size={10} />}
                        <span className="git-graph-ref-badge-text">{ref.label}</span>
                      </span>
                    </Tooltip>
                  ))}
                  {overflowRefs.length > 0 && (
                    <Tooltip content={parsedRefs.map((r) => r.raw).join('\n')}>
                      <span className="git-graph-ref-badge is-more">+{overflowRefs.length}</span>
                    </Tooltip>
                  )}
                </span>
              )}
              <span
                className={`git-graph-row-msg ${isMerge ? 'is-merge' : ''}`}
                title={commit.message}
              >
                {commit.message}
              </span>
            </div>

            <div className="git-graph-row-meta">
              <span className="git-graph-row-hash" title={meta.fullHash || commit.hash}>
                {shortHash}
              </span>
              {authorName && (
                <span className="git-graph-row-author" title={authorName}>
                  {authorName}
                </span>
              )}
              {relativeTime && (
                <span className="git-graph-row-time" title={fullTime}>
                  {relativeTime}
                </span>
              )}
            </div>
          </div>
        </div>
      )
    },
    [],
  )

  const handleCopyHash = useCallback((hash: string) => {
    void navigator.clipboard.writeText(hash).then(() => {
      setCopiedHash(true)
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null
        setCopiedHash(false)
      }, 1500)
    })
  }, [])

  const selectedRefs = useMemo(
    () => parseCommitRefs(selectedCommit?.refs),
    [selectedCommit?.refs],
  )

  return (
    <section
      className={
        embedded
          ? 'git-graph-pane is-embedded'
          : `git-diff-pane git-graph-pane ${isResizing ? 'is-resizing' : ''}`
      }
      style={!embedded && width ? { width } : undefined}
      aria-label="Git 提交图"
    >
      {!embedded && onStartResize && (
        <div
          className="browser-resize-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整提交图宽度"
          onMouseDown={onStartResize}
        />
      )}

      <div className={embedded ? 'git-graph-embedded-bar' : 'git-diff-toolbar git-graph-toolbar'}>
        <div className="git-graph-toolbar-left">
          {!embedded && (
            <div className="git-graph-standalone-title">
              <GitGraph size={14} className="git-diff-toolbar-icon" />
              <span className="git-diff-toolbar-title">提交图</span>
            </div>
          )}
          <div className="git-graph-inline-search">
            <Search size={12} className="git-filter-icon" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索提交、Hash、作者、分支..."
            />
            {searchQuery && (
              <button
                type="button"
                className="git-filter-clear"
                aria-label="清除搜索"
                onClick={() => setSearchQuery('')}
              >
                <X size={11} />
              </button>
            )}
          </div>
        </div>

        <div className="git-diff-toolbar-actions">
          <div className="git-diff-segmented" role="group" aria-label="分支范围">
            <button
              type="button"
              className={scope === 'all' ? 'is-active' : ''}
              onClick={() => setScope('all')}
            >
              全部分支
            </button>
            <button
              type="button"
              className={scope === 'current' ? 'is-active' : ''}
              onClick={() => setScope('current')}
            >
              当前分支
            </button>
          </div>

          <Tooltip content="刷新提交历史">
            <button
              type="button"
              className="icon-btn git-tool-btn"
              aria-label="刷新提交历史"
              disabled={loading}
              onClick={() => void fetchLog(limit, scope)}
            >
              <RefreshCw size={13} className={loading ? 'spin-icon' : ''} />
            </button>
          </Tooltip>

          {!embedded && onClose && (
            <Tooltip content="关闭提交图">
              <button
                type="button"
                className="icon-btn git-tool-btn"
                aria-label="关闭提交图"
                onClick={onClose}
              >
                <X size={15} />
              </button>
            </Tooltip>
          )}
        </div>
      </div>

      <div className="git-graph-body">
        {loading && logEntries.length === 0 ? (
          <div className="git-diff-loading">
            <Loader2 size={15} className="spin-icon" />
            <span>正在加载 Git 提交历史…</span>
          </div>
        ) : error ? (
          <div className="git-diff-empty">
            <strong>无法加载提交图</strong>
            <span>{error}</span>
          </div>
        ) : logEntries.length === 0 ? (
          <div className="git-diff-empty">
            <strong>暂无提交记录</strong>
            <span>当前仓库还没有可展示的提交历史。</span>
          </div>
        ) : normalizedQuery && filteredMatchCount === 0 ? (
          <div className="git-diff-empty">
            <strong>没有匹配的提交</strong>
            <span>未找到包含“{searchQuery}”的提交记录。</span>
            <button
              type="button"
              className="git-empty-action"
              onClick={() => setSearchQuery('')}
            >
              清除搜索
            </button>
          </div>
        ) : (
          <div className="git-graph-canvas-scroll">
            <GitLog<GitGraphMeta>
              entries={logEntries}
              currentBranch={currentBranch || statusSummary?.branch || 'main'}
              theme={themeMode}
              colours={graphColours}
              showHeaders={false}
              showGitIndex={false}
              rowSpacing={GRAPH_ROW_SPACING}
              defaultGraphWidth={76}
              onSelectCommit={handleSelectCommit}
              enableSelectedCommitStyling
              enablePreviewedCommitStyling
              filter={commitFilter}
              classes={GIT_LOG_CLASSES}
            >
              <GitLog.GraphHTMLGrid
                enableResize
                showCommitNodeTooltips={false}
                nodeSize={9}
                highlightedBackgroundHeight={GRAPH_HIGHLIGHT_HEIGHT}
                node={renderGraphNode}
              />
              <GitLog.Table row={renderCommitRow} />
            </GitLog>

            {hasMore && (
              <div className="git-graph-load-more">
                {limit < MAX_LOG_LIMIT ? (
                  <button
                    type="button"
                    className="git-empty-action"
                    disabled={loading}
                    onClick={() => setLimit((prev) => Math.min(prev + PAGE_STEP, MAX_LOG_LIMIT))}
                  >
                    {loading ? '加载中…' : `加载更多提交（当前 ${logEntries.length} 条）`}
                  </button>
                ) : (
                  <span className="git-graph-limit-hint">
                    已展示最近 {logEntries.length} 条提交（达单次展示上限）
                  </span>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {selectedCommit && (
        <div className="git-graph-detail">
          <div className="git-graph-detail-head">
            <div className="git-graph-detail-title">
              <GitCommitHorizontal size={14} />
              <span className="git-graph-detail-hash">{selectedCommit.hash}</span>
              <Tooltip content={copiedHash ? '已复制完整 Hash' : '复制完整 Hash'}>
                <button
                  type="button"
                  className="icon-btn git-tool-btn"
                  aria-label="复制完整 Hash"
                  onClick={() => handleCopyHash(detail?.fullHash || selectedCommit.fullHash || selectedCommit.hash)}
                >
                  {copiedHash ? <Check size={12} /> : <Copy size={12} />}
                </button>
              </Tooltip>
              {selectedRefs.map((ref) => (
                <Tooltip key={ref.raw} content={ref.raw}>
                  <span className={`git-graph-ref-badge is-${ref.kind}`}>
                    {ref.kind === 'head' && <GitBranch size={10} />}
                    {ref.kind === 'tag' && <Tag size={10} />}
                    <span className="git-graph-ref-badge-text">{ref.label}</span>
                  </span>
                </Tooltip>
              ))}
            </div>
            <button
              type="button"
              className="icon-btn git-tool-btn"
              aria-label="收起提交详情"
              onClick={() => {
                setSelectedCommit(null)
                setDetail(null)
              }}
            >
              <X size={13} />
            </button>
          </div>

          <div className="git-graph-detail-meta">
            <div className="git-graph-detail-subject">{detail?.message || selectedCommit.message}</div>
            {detail?.body && <pre className="git-graph-detail-body">{detail.body}</pre>}
            <div className="git-graph-detail-sub">
              <span>{detail?.authorName || selectedCommit.author?.name || 'Unknown'}</span>
              <span>·</span>
              <span>{formatCommitTime(detail?.date || selectedCommit.committerDate)}</span>
              {detail?.parents && detail.parents.length > 0 && (
                <>
                  <span>·</span>
                  <span>
                    父提交: {detail.parents.map((p) => p.slice(0, 7)).join(', ')}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="git-graph-detail-files">
            {detailLoading ? (
              <div className="git-graph-detail-loading">
                <Loader2 size={13} className="spin-icon" />
                <span>正在加载改动文件…</span>
              </div>
            ) : detail && !detail.ok ? (
              <div className="git-graph-detail-error">{detail.error || '加载失败'}</div>
            ) : detail && detail.files.length > 0 ? (
              <>
                <div className="git-graph-detail-files-head">改动文件 ({detail.files.length})</div>
                <div className="git-graph-detail-file-list">
                  {detail.files.map((file) => (
                    <div key={`${file.status}:${file.path}`} className="git-graph-detail-file-row">
                      <span className={`git-status-badge status-${file.status}`}>
                        {STATUS_LETTER[file.status]}
                      </span>
                      <FileCode2 size={12} className="git-graph-file-icon" />
                      <span className="git-graph-file-path" title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}>
                        {file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
                      </span>
                      {(file.added !== undefined || file.removed !== undefined) && (
                        <span className="git-graph-file-stats">
                          {file.added !== undefined && <span className="stat-add">+{file.added}</span>}
                          {file.removed !== undefined && <span className="stat-del">-{file.removed}</span>}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <div className="git-graph-detail-empty">该提交无文件改动</div>
            )}
          </div>
        </div>
      )}
    </section>
  )
})
