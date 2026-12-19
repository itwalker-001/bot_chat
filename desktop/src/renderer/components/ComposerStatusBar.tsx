import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import {
  Check,
  ChevronDown,
  Copy,
  Folder,
  GitBranch,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react'
import {
  formatQuotaPct,
  formatQuotaResetTime,
  resolveStatuslineSegments,
  type GitBranchEntry,
  type StatuslineSegment,
} from '@shared/composer-status'
import {
  buildContextSessionScope,
  estimateTextTokens,
  inferModelContextWindow,
  isSameNormalizedCwd,
  summarizeContextUsage,
} from '@shared/context-usage'
import type { GitRepoInfo } from '@shared/ipc'
import { workingDirLabels, type WorkingDirSource } from '@shared/bot-cwd'
import type { EngineId, Message } from '@shared/types'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import {
  formatRemoteReadError,
  isAbortError,
  isTransientRemoteError,
  retryRemoteRead,
  stripIpcErrorPrefix,
} from '../store/ssh-retry'
import { Tooltip } from './Tooltip'

interface DirectoryActions {
  source: WorkingDirSource
  defaultCwd: string
  onFollow: () => Promise<void>
  onPick: () => Promise<void>
  onOpenCli: () => Promise<string>
}

interface ComposerStatusBarProps {
  tabId?: string
  messages?: Message[]
  directory?: DirectoryActions
  groupDirectoryLabel?: string
  execHostId: string
  hostReady: boolean
  cwd: string
  engine?: EngineId
  model?: string
  compact?: boolean
  compactingContext?: boolean
  onCompactContext?: () => void
  onBranchChanged?: (branch: string) => void | Promise<void>
  onSelectWorktree?: (worktreePath: string, branch: string) => void | Promise<void>
}

function MiniRingPie({
  pct,
  tone,
  minVisiblePct = 0,
}: {
  pct: number
  tone: 'ok' | 'warn' | 'danger'
  minVisiblePct?: number
}) {
  const clamped = Math.max(0, Math.min(100, pct))
  const visualPct = clamped > 0 ? Math.max(minVisiblePct, clamped) : 0
  const radius = 5.2
  const circumference = 2 * Math.PI * radius
  const dashOffset = circumference * (1 - visualPct / 100)
  const palette =
    tone === 'danger'
      ? { stroke: '#dc2626', bg: 'rgba(220, 38, 38, 0.11)' }
      : tone === 'warn'
        ? { stroke: '#d97706', bg: 'rgba(217, 119, 6, 0.11)' }
        : { stroke: '#16a34a', bg: 'rgba(22, 163, 74, 0.09)' }
  return (
    <svg className="composer-ctx-pie" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <circle
        cx="7"
        cy="7"
        r={radius}
        fill={palette.bg}
        stroke="var(--border, #d4d7de)"
        strokeWidth="1.6"
      />
      {visualPct > 0 && (
        <circle
          className={`composer-ctx-pie-fill tone-${tone}`}
          cx="7"
          cy="7"
          r={radius}
          fill="none"
          stroke={palette.stroke}
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          transform="rotate(-90 7 7)"
        />
      )}
    </svg>
  )
}

function StatusSegmentView({
  segment,
  nowMs,
}: {
  segment: StatuslineSegment
  nowMs: number
}) {
  if (segment.kind === 'metric') {
    const tone = segment.tone ?? 'neutral'
    return (
      <Tooltip content={segment.tooltip || `${segment.label} ${segment.value}`}><span className="composer-quota-seg" >
        <span className="composer-quota-label">{segment.label}</span>
        <span className={`composer-quota-pct tone-${tone}`}>{segment.value}</span>
      </span></Tooltip>
    )
  }

  const pct = segment.remainingPct !== undefined ? segment.remainingPct : null
  const tone = segment.tone ?? 'ok'
  const { resetAt, countdown } = formatQuotaResetTime(segment.resetTime, Boolean(segment.includeDate), nowMs)
  const resetText =
    resetAt && countdown
      ? `${resetAt}(${countdown})`
      : resetAt || countdown

  const tooltip = [segment.tooltip, resetText ? `重置 ${resetText}` : ''].filter(Boolean).join(' · ')

  const showQuotaPct = pct !== null && tone !== 'ok'

  return (
    <Tooltip content={tooltip}><span className="composer-quota-seg" >
      <span className="composer-quota-label">{segment.label}</span>
      {pct !== null ? (
        <>
          <MiniRingPie pct={pct} tone={tone} minVisiblePct={pct > 0 ? 4 : 0} />
          {showQuotaPct && (
            <span className={`composer-quota-pct tone-${tone}`}>{formatQuotaPct(pct)}</span>
          )}
        </>
      ) : segment.remainingAmount !== undefined ? (
        <span className="composer-quota-pct">{segment.remainingAmount}</span>
      ) : (
        <span className="composer-quota-muted">N/A</span>
      )}
    </span></Tooltip>
  )
}

function GitBranchSwitcher({
  branchName,
  cwd,
  execHostId,
  hostReady,
  onBranchChanged,
}: {
  branchName: string
  cwd: string
  execHostId: string
  hostReady: boolean
  onBranchChanged?: (branch: string) => void | Promise<void>
}) {
  const refreshGitBranch = useWorkspaceStore((s) => s.refreshGitBranch)
  const bumpStatusRefresh = useWorkspaceStore((s) => s.bumpStatusRefresh)

  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [switchingBranch, setSwitchingBranch] = useState<string | null>(null)
  const [branches, setBranches] = useState<GitBranchEntry[]>([])
  const [occupiedLocalBranches, setOccupiedLocalBranches] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [stale, setStale] = useState(false)
  const hasCachedBranchesRef = useRef(false)
  const loadReqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)

  const loadBranches = useCallback(async () => {
    if (!cwd || !hostReady) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const reqId = ++loadReqRef.current
    setLoading(true)
    setError('')
    try {
      const res = await retryRemoteRead(
        execHostId,
        'git:listBranches',
        () => window.desktopApi.git.listBranches(cwd, execHostId),
        { signal: controller.signal },
      )
      if (reqId !== loadReqRef.current || controller.signal.aborted) return
      if (res.ok) {
        hasCachedBranchesRef.current = true
        setStale(false)
        setBranches(res.branches)
        setOccupiedLocalBranches(res.occupiedLocalBranches ?? [])
      } else {
        const errMsg = res.error ?? '读取分支列表失败'
        if (isTransientRemoteError(execHostId, errMsg) && hasCachedBranchesRef.current) {
          setStale(true)
          setError('暂时无法更新，显示上次结果，请刷新重试')
        } else {
          hasCachedBranchesRef.current = false
          setStale(false)
          setBranches([])
          setOccupiedLocalBranches([])
          setError(errMsg)
        }
      }
    } catch (err) {
      if (isAbortError(err) || reqId !== loadReqRef.current || controller.signal.aborted) return
      const formatted = formatRemoteReadError(execHostId, err, {
        hasCache: hasCachedBranchesRef.current,
        fallbackMessage: '读取分支列表失败',
      })
      if (formatted.transient && hasCachedBranchesRef.current) {
        setStale(true)
      } else {
        hasCachedBranchesRef.current = false
        setStale(false)
        setBranches([])
        setOccupiedLocalBranches([])
      }
      setError(formatted.message)
    } finally {
      if (reqId === loadReqRef.current) setLoading(false)
    }
  }, [cwd, execHostId, hostReady])

  useEffect(() => {
    if (open && hostReady) {
      setQuery('')
      void loadBranches()
    } else {
      abortRef.current?.abort()
      loadReqRef.current += 1
      setLoading(false)
    }
    return () => {
      abortRef.current?.abort()
      loadReqRef.current += 1
    }
  }, [open, hostReady, loadBranches])

  const trimmedQuery = query.trim()
  const lowerQuery = trimmedQuery.toLowerCase()

  const { localBranches, remoteBranches, canCreateNew } = useMemo(() => {
    const locals = branches.filter((b) => !b.isRemote)
    const remotes = branches.filter((b) => b.isRemote)
    const filteredLocals = lowerQuery
      ? locals.filter((b) => b.name.toLowerCase().includes(lowerQuery))
      : locals
    const filteredRemotes = lowerQuery
      ? remotes.filter((b) => b.name.toLowerCase().includes(lowerQuery))
      : remotes
    const exactLocalExists = locals.some((b) => b.name === trimmedQuery) || occupiedLocalBranches.includes(trimmedQuery)
    const validNewName = !loading && !error && !stale && Boolean(trimmedQuery) && !trimmedQuery.startsWith('-') && !/\s/.test(trimmedQuery) && !exactLocalExists
    return {
      localBranches: filteredLocals,
      remoteBranches: filteredRemotes,
      canCreateNew: validNewName,
    }
  }, [branches, occupiedLocalBranches, loading, error, stale, lowerQuery, trimmedQuery])

  async function handleSelect(entry: { branch: string; isRemote?: boolean; create?: boolean }) {
    if (switchingBranch || loading || stale) return
    if (!entry.create && !entry.isRemote && branches.some((branch) => branch.current && branch.name === entry.branch)) {
      setOpen(false)
      return
    }
    setSwitchingBranch(entry.branch)
    setError('')
    try {
      const res = await window.desktopApi.git.checkoutBranch({
        cwd,
        branch: entry.branch,
        hostId: execHostId,
        isRemote: entry.isRemote,
        create: entry.create,
      })
      if (res.ok) {
        const nextBranch = res.branch ?? entry.branch
        await onBranchChanged?.(nextBranch)
        await refreshGitBranch(cwd, execHostId)
        bumpStatusRefresh()
        setOpen(false)
      } else {
        setError(res.error ?? '切换分支失败')
      }
    } catch (err) {
      setError(err instanceof Error ? stripIpcErrorPrefix(err.message) : '切换分支失败')
    } finally {
      setSwitchingBranch(null)
    }
  }

  const [copiedBranchKey, setCopiedBranchKey] = useState<string | null>(null)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  const copyBranchName = useCallback(async (name: string, key: string) => {
    if (!name) return
    try {
      await navigator.clipboard.writeText(name)
      setCopiedBranchKey(key)
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedBranchKey((prev) => (prev === key ? null : prev))
      }, 1500)
    } catch {
      // ignore clipboard errors
    }
  }, [])

  const isDetached = branchName === '(detached)' || branchName.startsWith('HEAD@')
  const branchLabel = isDetached ? '未检出分支' : branchName

  return (
    <span className="composer-branch-group">
    <Popover.Root open={open} onOpenChange={(next) => { if (!switchingBranch) setOpen(next) }}>
      <Tooltip content={`Git 分支：${branchLabel}`} description={`只在当前工作目录切换 · ${cwd}`}>
        <Popover.Trigger asChild>
          <button
            type="button"
            className={`composer-status-branch is-clickable ${open ? 'is-open' : ''}`}
            disabled={!hostReady}
          >
            <GitBranch size={11} aria-hidden="true" />
            <span>分支：{branchLabel}</span>
            <ChevronDown size={10} className="branch-chevron" aria-hidden="true" />
          </button>
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content
          className="git-branch-popover"
          aria-label="切换当前工作目录的分支"
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={12}
        >
          <div className="git-branch-search-row">
            <Search size={12} className="git-branch-search-icon" />
            <input
              type="text"
              className="git-branch-search-input"
              placeholder="搜索或新建分支…"
              aria-label="搜索或新建分支"
              value={query}
              autoFocus
              disabled={Boolean(switchingBranch)}
              onChange={(e) => {
                setQuery(e.target.value)
                if (!stale) setError('')
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !switchingBranch && !stale) {
                  e.preventDefault()
                  if (loading || occupiedLocalBranches.includes(trimmedQuery)) return
                  if (localBranches.length === 1 && !canCreateNew) {
                    void handleSelect({ branch: localBranches[0].name })
                  } else if (localBranches.length === 0 && remoteBranches.length === 1 && !canCreateNew) {
                    void handleSelect({ branch: remoteBranches[0].name, isRemote: true })
                  } else if (canCreateNew && localBranches.length === 0 && remoteBranches.length === 0) {
                    void handleSelect({ branch: trimmedQuery, create: true })
                  }
                }
              }}
            />
            <Tooltip content="刷新分支列表"><button
              type="button"
              className="git-branch-refresh-btn"
              disabled={loading || Boolean(switchingBranch)}
              onClick={() => void loadBranches()}
            >
              <RefreshCw size={12} className={loading ? 'spin' : ''} />
            </button></Tooltip>
          </div>

          {(!hostReady ? '执行主机未连接' : error) && (
            <div className="git-branch-error">{!hostReady ? '执行主机未连接' : error}</div>
          )}

          <div className="git-branch-list">
            {loading && branches.length === 0 ? (
              <div className="git-branch-empty">
                <Loader2 size={12} className="spin" /> 加载分支中…
              </div>
            ) : (
              <>
                {localBranches.length > 0 && (
                  <>
                    <div className="git-branch-group-label">本地分支</div>
                    {localBranches.map((b) => {
                      const isBusy = switchingBranch === b.name
                      const copyKey = `local:${b.name}`
                      const isCopied = copiedBranchKey === copyKey
                      return (
                        <div className={`git-branch-row ${b.current ? 'is-current' : ''}`} key={copyKey}>
                          <button
                            type="button"
                            className={`git-branch-item ${b.current ? 'is-current' : ''}`}
                            disabled={Boolean(switchingBranch) || stale}
                            onClick={() => void handleSelect({ branch: b.name })}
                          >
                            <GitBranch size={12} className="git-branch-item-icon" />
                            <span className="git-branch-item-name">{b.name}</span>
                            {isBusy ? (
                              <Loader2 size={12} className="spin git-branch-item-check" />
                            ) : b.current ? (
                              <Check size={12} className="git-branch-item-check" />
                            ) : null}
                          </button>
                          <Tooltip content={isCopied ? '已复制分支名' : '复制分支名'}>
                            <button
                              type="button"
                              className={`git-branch-copy-btn ${isCopied ? 'is-copied' : ''}`}
                              aria-label={`复制分支名 ${b.name}`}
                              onClick={() => void copyBranchName(b.name, copyKey)}
                            >
                              {isCopied ? <Check size={11} /> : <Copy size={11} />}
                            </button>
                          </Tooltip>
                        </div>
                      )
                    })}
                  </>
                )}

                {remoteBranches.length > 0 && (
                  <>
                    <div className="git-branch-group-label">远程分支</div>
                    {remoteBranches.map((b) => {
                      const isBusy = switchingBranch === b.name
                      const copyKey = `remote:${b.name}`
                      const isCopied = copiedBranchKey === copyKey
                      return (
                        <div className="git-branch-row" key={copyKey}>
                          <button
                            type="button"
                            className="git-branch-item is-remote"
                            disabled={Boolean(switchingBranch) || stale}
                            onClick={() => void handleSelect({ branch: b.name, isRemote: true })}
                          >
                            <GitBranch size={12} className="git-branch-item-icon" />
                            <span className="git-branch-item-name">{b.name}</span>
                            {isBusy ? (
                              <Loader2 size={12} className="spin git-branch-item-check" />
                            ) : (
                              <span className="git-branch-remote-tag">远程</span>
                            )}
                          </button>
                          <Tooltip content={isCopied ? '已复制分支名' : '复制分支名'}>
                            <button
                              type="button"
                              className={`git-branch-copy-btn ${isCopied ? 'is-copied' : ''}`}
                              aria-label={`复制分支名 ${b.name}`}
                              onClick={() => void copyBranchName(b.name, copyKey)}
                            >
                              {isCopied ? <Check size={11} /> : <Copy size={11} />}
                            </button>
                          </Tooltip>
                        </div>
                      )
                    })}
                  </>
                )}

                {localBranches.length === 0 && remoteBranches.length === 0 && !canCreateNew && !error && (
                  <div className="git-branch-empty">未找到可切换的分支</div>
                )}

                {canCreateNew && (
                  <button
                    type="button"
                    className="git-branch-item is-create"
                    disabled={Boolean(switchingBranch)}
                    onClick={() => void handleSelect({ branch: trimmedQuery, create: true })}
                  >
                    {switchingBranch === trimmedQuery ? (
                      <Loader2 size={12} className="spin git-branch-item-icon" />
                    ) : (
                      <Plus size={12} className="git-branch-item-icon" />
                    )}
                    <span className="git-branch-item-name">新建并切换分支「{trimmedQuery}」</span>
                  </button>
                )}
              </>
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
    {!isDetached && (
      <Tooltip content={copiedBranchKey === 'current' ? '已复制分支名' : `复制分支名：${branchName}`}>
        <button
          type="button"
          className={`composer-branch-copy-btn ${copiedBranchKey === 'current' ? 'is-copied' : ''}`}
          aria-label={`复制当前分支名 ${branchName}`}
          onClick={() => void copyBranchName(branchName, 'current')}
        >
          {copiedBranchKey === 'current' ? <Check size={11} /> : <Copy size={11} />}
        </button>
      </Tooltip>
    )}
    </span>
  )
}

function directoryName(directory: string): string {
  return directory.split(/[\\/]/).filter(Boolean).at(-1) || directory
}

function GitWorkspacePopover({
  directory,
  directoryError,
  refreshError,
  cwd,
  execHostId,
  hostReady,
  onSelectWorktree,
}: {
  directory: DirectoryActions
  directoryError?: string
  refreshError?: string
  cwd: string
  execHostId: string
  hostReady: boolean
  onSelectWorktree: (worktreePath: string, branch: string) => void | Promise<void>
}) {
  const refreshGitBranch = useWorkspaceStore((s) => s.refreshGitBranch)
  const bumpStatusRefresh = useWorkspaceStore((s) => s.bumpStatusRefresh)

  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [repoInfo, setRepoInfo] = useState<GitRepoInfo | null>(null)
  const [stale, setStale] = useState(false)
  const [newDirectory, setNewDirectory] = useState('')
  const [creating, setCreating] = useState(false)
  const [removingPath, setRemovingPath] = useState<string | null>(null)
  const [error, setError] = useState('')
  const repoInfoRef = useRef<GitRepoInfo | null>(null)
  const loadReqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)

  const [selecting, setSelecting] = useState(false)
  const busy = creating || selecting || Boolean(removingPath)

  const loadRepo = useCallback(async (targetCwd: string) => {
    if (!targetCwd || !hostReady) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const reqId = ++loadReqRef.current
    setLoading(true)
    setError('')
    try {
      const info = await retryRemoteRead(
        execHostId,
        'git:inspect',
        () => window.desktopApi.git.inspect(targetCwd, execHostId),
        { signal: controller.signal },
      )
      if (reqId !== loadReqRef.current || controller.signal.aborted) return
      repoInfoRef.current = info
      setRepoInfo(info)
      setStale(false)
      if (info.error) setError(info.error)
    } catch (err) {
      if (isAbortError(err) || reqId !== loadReqRef.current || controller.signal.aborted) return
      const hasCache = Boolean(repoInfoRef.current)
      const formatted = formatRemoteReadError(execHostId, err, {
        hasCache,
        fallbackMessage: '读取 Worktree 信息失败',
      })
      if (formatted.transient && hasCache) {
        setStale(true)
      } else {
        repoInfoRef.current = null
        setRepoInfo(null)
        setStale(false)
      }
      setError(formatted.message)
    } finally {
      if (reqId === loadReqRef.current) setLoading(false)
    }
  }, [execHostId, hostReady])

  useEffect(() => {
    if (open && hostReady) {
      void loadRepo(cwd)
    } else {
      abortRef.current?.abort()
      loadReqRef.current += 1
      setLoading(false)
    }
    return () => {
      abortRef.current?.abort()
      loadReqRef.current += 1
    }
  }, [open, cwd, hostReady, loadRepo])

  async function runDirectoryAction(action: () => unknown) {
    setSelecting(true)
    setError('')
    try {
      await action()
      setOpen(false)
    } catch (err) {
      setError(err instanceof Error ? stripIpcErrorPrefix(err.message) : String(err))
    } finally {
      setSelecting(false)
    }
  }

  const isEntryActive = (entryPath: string): boolean => entryPath === repoInfo?.repoRoot

  async function handleSelectEntry(worktreePath: string, branch: string) {
    if (busy) return
    if (worktreePath === cwd) {
      setOpen(false)
      return
    }
    setSelecting(true)
    setError('')
    try {
      await onSelectWorktree(worktreePath, branch === '(detached)' ? '' : branch)
      await refreshGitBranch(worktreePath, execHostId)
      bumpStatusRefresh()
      setOpen(false)
    } catch (err) {
      setError(err instanceof Error ? stripIpcErrorPrefix(err.message) : '切换工作目录失败')
    } finally {
      setSelecting(false)
    }
  }

  async function handleCreate() {
    const name = newDirectory.trim()
    if (!name || busy || stale) return
    setCreating(true)
    setError('')
    try {
      const res = await window.desktopApi.git.createWorktree({
        repoCwd: repoInfo?.repoRoot || cwd,
        directoryName: name,
        hostId: execHostId,
      })
      if (!res.ok || !res.worktreePath) {
        setError(res.error ?? '创建 Worktree 失败')
        return
      }
      setNewDirectory('')
      await onSelectWorktree(res.worktreePath, '')
      await refreshGitBranch(res.worktreePath, execHostId)
      bumpStatusRefresh()
      setOpen(false)
    } catch (err) {
      setError(err instanceof Error ? stripIpcErrorPrefix(err.message) : '创建 Worktree 失败')
    } finally {
      setCreating(false)
    }
  }

  async function handleRemove(worktreePath: string) {
    const repoRoot = repoInfo?.repoRoot
    if (!repoRoot || busy || stale) return
    setRemovingPath(worktreePath)
    setError('')
    try {
      const removingCurrent = isEntryActive(worktreePath)
      const mainEntry = repoInfo.worktrees.find((w) => w.isMain)
      const res = await window.desktopApi.git.removeWorktree({
        repoCwd: repoRoot,
        worktreePath,
        force: true,
        hostId: execHostId,
      })
      if (!res.ok) {
        setError(res.error ?? '移除 Worktree 失败')
        return
      }
      if (removingCurrent) {
        const fallbackCwd = mainEntry?.path || repoRoot
        const fallbackBranch = mainEntry?.branch || repoInfo.currentBranch || ''
        if (fallbackCwd === directory.defaultCwd) await directory.onFollow()
        else await onSelectWorktree(fallbackCwd, fallbackBranch)
        await refreshGitBranch(fallbackCwd, execHostId)
      }
      bumpStatusRefresh()
      await loadRepo(removingCurrent ? mainEntry?.path || repoRoot : cwd)
    } catch (err) {
      setError(err instanceof Error ? stripIpcErrorPrefix(err.message) : '移除 Worktree 失败')
    } finally {
      setRemovingPath(null)
    }
  }

  const worktrees = repoInfo?.worktrees ?? []
  const sourceLabel = workingDirLabels[directory.source]
  const statusError = directoryError || refreshError

  return (
    <Popover.Root open={open} onOpenChange={(next) => {
      if (busy) return
      setOpen(next)
    }}>
      <Tooltip
        content={statusError || `${sourceLabel}：${cwd}`}
        description={directory.source === 'tab' ? `Bot 默认目录：${directory.defaultCwd}` : '随 Bot 配置更新'}
      >
        <Popover.Trigger asChild>
          <button
            type="button"
            className={`composer-status-branch composer-status-workspace is-clickable ${open ? 'is-open' : ''}`}
            aria-label={`工作目录：${cwd}（${sourceLabel}）`}
          >
            <Folder size={11} aria-hidden="true" />
            <span className={directoryError ? 'field-error' : ''}>{directoryError ? '⚠ 目录不可用' : directoryName(cwd)}</span>
            <small className="cwd-source">{sourceLabel}</small>
            <ChevronDown size={10} className="branch-chevron" aria-hidden="true" />
          </button>
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content
          className="git-branch-popover git-wt-popover git-workspace-popover"
          aria-label="工作目录"
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={12}
        >
          <div className="git-wt-head">
            <div className="git-wt-head-title">
              <strong>切换工作目录</strong>
              <span className="git-workspace-explanation">{sourceLabel}</span>
            </div>
            <Tooltip content="刷新工作目录列表"><button
              type="button"
              className="git-branch-refresh-btn"
              disabled={loading || busy || !hostReady}
              onClick={() => { void loadRepo(cwd); void refreshGitBranch(cwd, execHostId) }}
            >
              <RefreshCw size={12} className={loading ? 'spin' : ''} />
            </button></Tooltip>
          </div>

          {!repoInfo?.isGitRepo && <code className="cwd-full-path">{cwd}</code>}
          {statusError && <div className="git-branch-error">{statusError}</div>}
          <div className="cwd-actions">
            {directory.source === 'tab' && (
              <button type="button" disabled={busy} title={`Bot 默认目录：${directory.defaultCwd}`}
                onClick={() => void runDirectoryAction(directory.onFollow)}>恢复跟随 Bot</button>
            )}
            <button type="button" disabled={busy || !hostReady} onClick={() => void runDirectoryAction(directory.onPick)}>选择独立目录…</button>
            <button type="button" disabled={busy || !hostReady || Boolean(directoryError)} onClick={() => void runDirectoryAction(directory.onOpenCli)}>在此打开 CLI</button>
          </div>
          {(!hostReady ? '执行主机未连接' : error) && (
            <div className="git-branch-error">{!hostReady ? '执行主机未连接' : error}</div>
          )}
          {!hostReady ? <div className="git-branch-empty">执行主机未连接</div> :
            !loading && !repoInfo?.isGitRepo && !error && !statusError && <div className="git-branch-empty">当前目录不是 Git 仓库</div>}
          {hostReady && repoInfo?.isGitRepo && <strong className="git-workspace-explanation">Git Worktree</strong>}
          {hostReady && ((loading && !repoInfo) || repoInfo?.isGitRepo) && <div className="git-branch-list">
            {loading && !repoInfo ? (
              <div className="git-branch-empty">
                <Loader2 size={12} className="spin" /> 读取工作树中…
              </div>
            ) : worktrees.length === 0 && !error ? (
              <div className="git-branch-empty">未找到工作目录</div>
            ) : (
              worktrees.map((wt) => {
                const active = isEntryActive(wt.path)
                const isRemoving = removingPath === wt.path
                return (
                  <div key={wt.path} className={`git-wt-row ${active ? 'is-current' : ''}`}>
                    <Tooltip content={wt.path}><button
                      type="button"
                      className="git-wt-row-main"
                      disabled={busy}
                      aria-current={active ? 'true' : undefined}
                      onClick={() => void handleSelectEntry(wt.path, wt.branch)}
                    >
                      <Folder size={12} className="git-branch-item-icon" aria-hidden="true" />
                      <span className="git-workspace-directory">
                        <strong>{wt.isMain ? '主目录' : directoryName(wt.path)}</strong>
                        <small>{wt.path}</small>
                      </span>
                      {active && <Check size={12} className="git-branch-item-check" />}
                    </button></Tooltip>
                    {!wt.isMain && wt.isManaged && (
                      <Tooltip content="移除此 Worktree"><button
                        type="button"
                        className="git-wt-remove-btn"
                        disabled={busy || stale}
                        onClick={() => void handleRemove(wt.path)}
                      >
                        {isRemoving ? <Loader2 size={11} className="spin" /> : <Trash2 size={11} />}
                      </button></Tooltip>
                    )}
                  </div>
                )
              })
            )}
          </div>}

          {hostReady && repoInfo?.isGitRepo && <div className="git-wt-create-box">
            <input
              type="text"
              className="git-wt-create-input"
              placeholder="新建 Worktree：输入后缀，回车创建"
              title="从当前提交创建，目录名为「主目录-当前分支名-后缀」"
              aria-label="工作目录后缀"
              value={newDirectory}
              disabled={busy || stale}
              onChange={(e) => {
                setNewDirectory(e.target.value)
                if (!stale) setError('')
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newDirectory.trim() && !busy && !stale) {
                  e.preventDefault()
                  void handleCreate()
                }
              }}
            />
            <div className="git-wt-create-actions">
              <button
                type="button"
                className="git-wt-btn-primary"
                disabled={!newDirectory.trim() || busy || stale}
                onClick={() => void handleCreate()}
              >
                {creating ? <Loader2 size={11} className="spin" /> : <Plus size={11} />}
                创建并切换
              </button>
            </div>
          </div>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

export const ComposerStatusBar = memo(function ComposerStatusBar({
  tabId,
  messages,
  directory,
  groupDirectoryLabel,
  execHostId,
  hostReady,
  cwd,
  engine,
  model,
  compact = false,
  compactingContext = false,
  onCompactContext,
  onBranchChanged,
  onSelectWorktree,
}: ComposerStatusBarProps) {
  const trimmedCwd = cwd.trim()
  const modelKey = model?.trim() ?? ''
  const branchKey = trimmedCwd ? `${execHostId}:${trimmedCwd}` : ''
  const quotaKey = engine ? `${execHostId}:${engine}:${modelKey}` : ''

  const branchInfo = useWorkspaceStore((s) => (branchKey ? s.gitBranchByKey[branchKey] : undefined))
  const quotaSnapshot = useWorkspaceStore((s) => (quotaKey ? s.quotaByKey[quotaKey] : undefined))
  const rawContextUsage = useWorkspaceStore((s) => (tabId ? s.contextUsageByTab[tabId] : undefined))
  const statusRefreshTick = useWorkspaceStore((s) => s.statusRefreshTick)
  const refreshGitBranch = useWorkspaceStore((s) => s.refreshGitBranch)
  const refreshQuota = useWorkspaceStore((s) => s.refreshQuota)

  const prevTickRef = useRef(statusRefreshTick)
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    if (hostReady && trimmedCwd) void refreshGitBranch(trimmedCwd, execHostId)
  }, [execHostId, hostReady, trimmedCwd, statusRefreshTick, refreshGitBranch])

  useEffect(() => {
    const tickChanged = prevTickRef.current !== statusRefreshTick
    prevTickRef.current = statusRefreshTick
    if (hostReady && engine) void refreshQuota(engine, modelKey || undefined, tickChanged, execHostId)
  }, [execHostId, hostReady, engine, modelKey, statusRefreshTick, refreshQuota])

  const segments = resolveStatuslineSegments(quotaSnapshot, modelKey)
  const hasResetTimer = segments.some((seg) => seg.kind === 'quota' && Boolean(seg.resetTime))

  useEffect(() => {
    if (!hasResetTimer) return
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [hasResetTimer])

  const contextSummary = useMemo(() => {
    if (rawContextUsage && engine) {
      try {
        const [uEngine, _uRoute, uHostId, uCwd] = JSON.parse(rawContextUsage.sessionScope) as [string, string, string, string]
        if (uEngine === engine && uHostId === execHostId && isSameNormalizedCwd(uCwd, trimmedCwd)) {
          const live = summarizeContextUsage(rawContextUsage)
          if (live) return live
        }
      } catch {
        // fall through to history estimate
      }
    }
    if (!engine || !messages?.length) return null
    let totalTokens = 0
    for (const m of messages) {
      if (m.text) totalTokens += estimateTextTokens(m.text)
      if (m.tools?.length) {
        for (const t of m.tools) {
          if (t.target) totalTokens += estimateTextTokens(t.target)
          if (t.output) totalTokens += estimateTextTokens(t.output)
        }
      }
    }
    if (totalTokens <= 0) return null
    return summarizeContextUsage({
      sessionScope: buildContextSessionScope({ engine, hostId: execHostId, cwd: trimmedCwd }),
      contextTokens: totalTokens,
      contextWindow: inferModelContextWindow(engine, modelKey || undefined),
      source: 'estimated',
      updatedAt: 0,
    })
  }, [rawContextUsage, engine, execHostId, trimmedCwd, messages, modelKey])

  const branchName = hostReady && branchInfo?.isGitRepo ? branchInfo.branch : undefined
  const hasSegments = segments.length > 0 || Boolean(contextSummary)

  const showGroupDirectory = Boolean(groupDirectoryLabel && trimmedCwd)
  if (!directory && !showGroupDirectory && !branchName && !hasSegments) {
    return null
  }

  return (
    <div className={`composer-status-bar ${compact ? 'is-compact' : ''}`} aria-label="会话状态信息">
      {(directory || showGroupDirectory || branchName) && (
        <div className="composer-status-left">
          {showGroupDirectory && (
            <Tooltip content={branchInfo?.directoryError || branchInfo?.refreshError || `${groupDirectoryLabel}：${trimmedCwd}`}>
              <span className="composer-status-branch composer-status-workspace">
                <Folder size={11} /> <span>{branchInfo?.directoryError ? '⚠ 目录不可用' : directoryName(trimmedCwd)}</span>
              </span>
            </Tooltip>
          )}
          {/* Both menus reset on directory changes, but their sibling keys must stay distinct. */}
          {directory && onSelectWorktree && (
            <GitWorkspacePopover
              key={`worktree:${branchKey}`}
              directory={directory}
              directoryError={branchInfo?.directoryError}
              refreshError={branchInfo?.refreshError}
              cwd={trimmedCwd}
              execHostId={execHostId}
              hostReady={hostReady}
              onSelectWorktree={onSelectWorktree}
            />
          )}
          {branchName && <GitBranchSwitcher
            key={`branch:${branchKey}`}
            branchName={branchName}
            cwd={trimmedCwd}
            execHostId={execHostId}
            hostReady={hostReady}
            onBranchChanged={onBranchChanged}
          />}
        </div>
      )}
      {hasSegments && (
        <div className="composer-status-quota">
          {contextSummary && (
            <Tooltip
              content={
                onCompactContext
                  ? `${contextSummary.tooltip}\n\n${compactingContext ? '正在压缩上下文…' : '点击可手动压缩上下文'}`
                  : contextSummary.tooltip
              }
            >
              {onCompactContext ? (
                <button
                  type="button"
                  className={`composer-quota-seg composer-ctx-seg is-clickable ${compactingContext ? 'is-compacting' : ''}`}
                  aria-label={`上下文占用 ${contextSummary.label}，点击手动压缩上下文`}
                  disabled={compactingContext}
                  onClick={onCompactContext}
                >
                  <span className="composer-quota-label">{compactingContext ? '压缩中…' : 'Ctx'}</span>
                  <MiniRingPie
                    pct={contextSummary.pct !== null ? contextSummary.pct : 18}
                    tone={contextSummary.tone}
                    minVisiblePct={8}
                  />
                  {!compactingContext && contextSummary.tone !== 'ok' && (
                    <span className={`composer-quota-pct tone-${contextSummary.tone}`}>{contextSummary.shortLabel}</span>
                  )}
                </button>
              ) : (
                <span className="composer-quota-seg composer-ctx-seg" aria-label={`上下文占用 ${contextSummary.label}`}>
                  <span className="composer-quota-label">Ctx</span>
                  <MiniRingPie
                    pct={contextSummary.pct !== null ? contextSummary.pct : 18}
                    tone={contextSummary.tone}
                    minVisiblePct={8}
                  />
                  {contextSummary.tone !== 'ok' && (
                    <span className={`composer-quota-pct tone-${contextSummary.tone}`}>{contextSummary.shortLabel}</span>
                  )}
                </span>
              )}
            </Tooltip>
          )}
          {contextSummary && segments.length > 0 && (
            <span className="composer-status-sep" aria-hidden="true" />
          )}
          {segments.map((seg, idx) => (
            <Fragment key={seg.id}>
              {idx > 0 && <span className="composer-status-sep" aria-hidden="true" />}
              <StatusSegmentView segment={seg} nowMs={nowMs} />
            </Fragment>
          ))}
        </div>
      )}
    </div>
  )
})
