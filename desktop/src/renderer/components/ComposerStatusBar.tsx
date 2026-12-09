import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import {
  Check,
  ChevronDown,
  GitBranch,
  GitFork,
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
import type { GitRepoInfo } from '@shared/ipc'
import type { EngineId } from '@shared/types'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import { Tooltip } from './Tooltip'

interface ComposerStatusBarProps {
  execHostId: string
  hostReady: boolean
  cwd: string
  engine?: EngineId
  model?: string
  compact?: boolean
  onBranchChanged?: (branch: string) => void | Promise<void>
  onSelectWorktree?: (worktreePath: string, branch: string) => void | Promise<void>
  onOpenWorktreeInNewTab?: (worktreePath: string, branch: string) => void | Promise<void>
}

function StatusSegmentView({
  segment,
  compact,
  nowMs,
}: {
  segment: StatuslineSegment
  compact: boolean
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

  return (
    <Tooltip content={tooltip}><span className="composer-quota-seg" >
      <span className="composer-quota-label">{segment.label}</span>
      {pct !== null ? (
        <>
          <span className="composer-quota-bar" aria-hidden="true">
            <span
              className={`composer-quota-fill tone-${tone}`}
              style={{ width: `${Math.max(0, Math.min(100, pct))}%` }}
            />
          </span>
          <span className={`composer-quota-pct tone-${tone}`}>{formatQuotaPct(pct)}</span>
        </>
      ) : segment.remainingAmount !== undefined ? (
        <span className="composer-quota-pct">{segment.remainingAmount}</span>
      ) : (
        <span className="composer-quota-muted">N/A</span>
      )}
      {!compact && resetText && <span className="composer-quota-reset">{resetText}</span>}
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
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')

  const loadBranches = useCallback(async () => {
    if (!cwd || !hostReady) return
    setLoading(true)
    setError('')
    try {
      const res = await window.desktopApi.git.listBranches(cwd, execHostId)
      if (res.ok) {
        setBranches(res.branches)
      } else {
        setBranches([])
        setError(res.error ?? '读取分支列表失败')
      }
    } catch (err) {
      setBranches([])
      setError(err instanceof Error ? err.message : '读取分支列表失败')
    } finally {
      setLoading(false)
    }
  }, [cwd, execHostId, hostReady])

  useEffect(() => {
    if (open) {
      setQuery('')
      setError('')
      void loadBranches()
    }
  }, [open, loadBranches])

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
    const exactLocalExists = locals.some((b) => b.name === trimmedQuery)
    const validNewName = Boolean(trimmedQuery) && !trimmedQuery.startsWith('-') && !/\s/.test(trimmedQuery) && !exactLocalExists
    return {
      localBranches: filteredLocals,
      remoteBranches: filteredRemotes,
      canCreateNew: validNewName,
    }
  }, [branches, lowerQuery, trimmedQuery])

  async function handleSelect(entry: { branch: string; isRemote?: boolean; create?: boolean }) {
    if (switchingBranch) return
    if (!entry.create && !entry.isRemote && entry.branch === branchName) {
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
      setError(err instanceof Error ? err.message : '切换分支失败')
    } finally {
      setSwitchingBranch(null)
    }
  }

  return (
    <Popover.Root open={open} onOpenChange={(next) => { if (!switchingBranch) setOpen(next) }}>
      <Tooltip content={`Git 分支：${branchName}`} description="点击切换">
        <Popover.Trigger asChild>
          <button
            type="button"
            className={`composer-status-branch is-clickable ${open ? 'is-open' : ''}`}
            disabled={!hostReady}
          >
            <GitBranch size={11} />
            <span>{branchName}</span>
            <ChevronDown size={10} className="branch-chevron" />
          </button>
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content
          className="git-branch-popover"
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
              value={query}
              autoFocus
              disabled={Boolean(switchingBranch)}
              onChange={(e) => {
                setQuery(e.target.value)
                setError('')
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !switchingBranch) {
                  e.preventDefault()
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

          {error && <div className="git-branch-error">{error}</div>}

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
                      return (
                        <button
                          key={`local:${b.name}`}
                          type="button"
                          className={`git-branch-item ${b.current ? 'is-current' : ''}`}
                          disabled={Boolean(switchingBranch)}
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
                      )
                    })}
                  </>
                )}

                {remoteBranches.length > 0 && (
                  <>
                    <div className="git-branch-group-label">远程分支</div>
                    {remoteBranches.map((b) => {
                      const isBusy = switchingBranch === b.name
                      return (
                        <button
                          key={`remote:${b.name}`}
                          type="button"
                          className="git-branch-item is-remote"
                          disabled={Boolean(switchingBranch)}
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
                      )
                    })}
                  </>
                )}

                {localBranches.length === 0 && remoteBranches.length === 0 && !canCreateNew && !error && (
                  <div className="git-branch-empty">未找到匹配的分支</div>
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
  )
}

function normalizeComparablePath(p: string): string {
  return p.replace(/[\\/]+$/, '').replace(/^~/, '')
}

function GitWorktreePopover({
  cwd,
  execHostId,
  hostReady,
  compact,
  onSelectWorktree,
  onOpenWorktreeInNewTab,
}: {
  cwd: string
  execHostId: string
  hostReady: boolean
  compact: boolean
  onSelectWorktree: (worktreePath: string, branch: string) => void | Promise<void>
  onOpenWorktreeInNewTab?: (worktreePath: string, branch: string) => void | Promise<void>
}) {
  const refreshGitBranch = useWorkspaceStore((s) => s.refreshGitBranch)
  const bumpStatusRefresh = useWorkspaceStore((s) => s.bumpStatusRefresh)

  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [repoInfo, setRepoInfo] = useState<GitRepoInfo | null>(null)
  const [newBranch, setNewBranch] = useState('')
  const [creating, setCreating] = useState(false)
  const [removingPath, setRemovingPath] = useState<string | null>(null)
  const [error, setError] = useState('')

  const isInManagedWorktree = cwd.includes('.bot-chat-worktrees')
  const busy = creating || Boolean(removingPath)

  const loadRepo = useCallback(async (targetCwd: string) => {
    if (!targetCwd || !hostReady) return
    setLoading(true)
    setError('')
    try {
      const info = await window.desktopApi.git.inspect(targetCwd, execHostId)
      setRepoInfo(info)
      if (!info.isGitRepo) {
        setError(info.error ?? '当前目录不是有效的 Git 仓库')
      }
    } catch (err) {
      setRepoInfo(null)
      setError(err instanceof Error ? err.message : '读取 Worktree 信息失败')
    } finally {
      setLoading(false)
    }
  }, [execHostId, hostReady])

  useEffect(() => {
    if (open) {
      setError('')
      void loadRepo(cwd)
    }
  }, [open, cwd, loadRepo])

  const isEntryActive = (entryPath: string): boolean => {
    const normEntry = normalizeComparablePath(entryPath)
    const normCwd = normalizeComparablePath(cwd)
    if (!normEntry || !normCwd) return false
    return normEntry === normCwd || normEntry.endsWith(normCwd) || normCwd.endsWith(normEntry)
  }

  async function handleSelectEntry(worktreePath: string, branch: string) {
    if (busy) return
    await onSelectWorktree(worktreePath, branch)
    await refreshGitBranch(worktreePath, execHostId)
    bumpStatusRefresh()
    setOpen(false)
  }

  async function handleCreate(openInNewTab: boolean) {
    const branch = newBranch.trim()
    if (!branch || busy) return
    if (branch.startsWith('-') || /\s/.test(branch)) {
      setError('无效的分支名称')
      return
    }
    setCreating(true)
    setError('')
    try {
      const res = await window.desktopApi.git.createWorktree({
        repoCwd: repoInfo?.repoRoot || cwd,
        branchName: branch,
        hostId: execHostId,
      })
      if (!res.ok || !res.worktreePath || !res.branch) {
        setError(res.error ?? '创建 Worktree 失败')
        return
      }
      setNewBranch('')
      if (openInNewTab && onOpenWorktreeInNewTab) {
        await onOpenWorktreeInNewTab(res.worktreePath, res.branch)
      } else {
        await onSelectWorktree(res.worktreePath, res.branch)
      }
      await refreshGitBranch(res.worktreePath, execHostId)
      bumpStatusRefresh()
      setOpen(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建 Worktree 失败')
    } finally {
      setCreating(false)
    }
  }

  async function handleRemove(worktreePath: string) {
    const repoRoot = repoInfo?.repoRoot
    if (!repoRoot || busy) return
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
        await onSelectWorktree(fallbackCwd, fallbackBranch)
        await refreshGitBranch(fallbackCwd, execHostId)
      }
      bumpStatusRefresh()
      await loadRepo(mainEntry?.path || repoRoot)
    } catch (err) {
      setError(err instanceof Error ? err.message : '移除 Worktree 失败')
    } finally {
      setRemovingPath(null)
    }
  }

  const worktrees = repoInfo?.worktrees ?? []
  const managedCount = worktrees.filter((w) => w.isManaged).length

  return (
    <Popover.Root open={open} onOpenChange={(next) => { if (!busy) setOpen(next) }}>
      <Tooltip
        content={isInManagedWorktree ? 'Git Worktree 隔离目录' : 'Git Worktree 隔离'}
        description={
          isInManagedWorktree
            ? '点击管理或切回主仓库'
            : '按需为当前标签页启用独立目录'
        }
      >
        <Popover.Trigger asChild>
          <button
            type="button"
            className={`composer-status-worktree ${isInManagedWorktree ? 'is-isolated' : ''} ${open ? 'is-open' : ''}`}
            disabled={!hostReady}
          >
            <GitFork size={11} />
            <span>{isInManagedWorktree ? (compact ? 'WT' : 'Worktree · 隔离') : (compact ? 'WT' : 'Worktree')}</span>
            <ChevronDown size={10} className="branch-chevron" />
          </button>
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content
          className="git-branch-popover git-wt-popover"
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={12}
        >
          <div className="git-wt-head">
            <div className="git-wt-head-title">
              <strong>Git Worktree</strong>
              <span className={`git-wt-pill ${isInManagedWorktree ? 'is-isolated' : ''}`}>
                {isInManagedWorktree ? '隔离中' : '按需启用'}
              </span>
            </div>
            <Tooltip content="刷新 Worktree 列表"><button
              type="button"
              className="git-branch-refresh-btn"
              disabled={loading || busy}
              onClick={() => void loadRepo(cwd)}
            >
              <RefreshCw size={12} className={loading ? 'spin' : ''} />
            </button></Tooltip>
          </div>

          {managedCount === 0 && !loading && (
            <div className="git-wt-hint">
              Worktree 非必选；仅需多标签页并行不同分支互不干扰时按需创建。
            </div>
          )}

          {error && <div className="git-branch-error">{error}</div>}

          <div className="git-branch-list">
            {loading && worktrees.length === 0 ? (
              <div className="git-branch-empty">
                <Loader2 size={12} className="spin" /> 读取工作树中…
              </div>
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
                      onClick={() => void handleSelectEntry(wt.path, wt.branch)}
                    >
                      <GitBranch size={12} className="git-branch-item-icon" />
                      <span className="git-branch-item-name">{wt.branch}</span>
                      <span className="git-branch-remote-tag">
                        {wt.isMain ? '主仓库' : wt.isManaged ? 'WT' : '外部'}
                      </span>
                      {active && <Check size={12} className="git-branch-item-check" />}
                    </button></Tooltip>
                    {wt.isManaged && (
                      <Tooltip content="移除此 Worktree"><button
                        type="button"
                        className="git-wt-remove-btn"
                        disabled={busy}
                        onClick={() => void handleRemove(wt.path)}
                      >
                        {isRemoving ? <Loader2 size={11} className="spin" /> : <Trash2 size={11} />}
                      </button></Tooltip>
                    )}
                  </div>
                )
              })
            )}
          </div>

          <div className="git-wt-create-box">
            <input
              type="text"
              className="git-wt-create-input"
              placeholder="输入新分支或已有分支名创建 Worktree…"
              value={newBranch}
              disabled={busy}
              onChange={(e) => {
                setNewBranch(e.target.value)
                setError('')
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newBranch.trim() && !busy) {
                  e.preventDefault()
                  void handleCreate(false)
                }
              }}
            />
            <div className="git-wt-create-actions">
              <button
                type="button"
                className="git-wt-btn-primary"
                disabled={!newBranch.trim() || busy}
                onClick={() => void handleCreate(false)}
              >
                {creating ? <Loader2 size={11} className="spin" /> : <Plus size={11} />}
                当前页启用
              </button>
              {onOpenWorktreeInNewTab && (
                <button
                  type="button"
                  className="git-wt-btn-secondary"
                  disabled={!newBranch.trim() || busy}
                  onClick={() => void handleCreate(true)}
                >
                  新标签页启用
                </button>
              )}
            </div>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

export function ComposerStatusBar({
  execHostId,
  hostReady,
  cwd,
  engine,
  model,
  compact = false,
  onBranchChanged,
  onSelectWorktree,
  onOpenWorktreeInNewTab,
}: ComposerStatusBarProps) {
  const trimmedCwd = cwd.trim()
  const modelKey = model?.trim() ?? ''
  const branchKey = trimmedCwd ? `${execHostId}:${trimmedCwd}` : ''
  const quotaKey = engine ? `${execHostId}:${engine}:${modelKey}` : ''

  const branchInfo = useWorkspaceStore((s) => (branchKey ? s.gitBranchByKey[branchKey] : undefined))
  const quotaSnapshot = useWorkspaceStore((s) => (quotaKey ? s.quotaByKey[quotaKey] : undefined))
  const statusRefreshTick = useWorkspaceStore((s) => s.statusRefreshTick)
  const refreshGitBranch = useWorkspaceStore((s) => s.refreshGitBranch)
  const refreshQuota = useWorkspaceStore((s) => s.refreshQuota)

  const prevTickRef = useRef(statusRefreshTick)
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    const tickChanged = prevTickRef.current !== statusRefreshTick
    prevTickRef.current = statusRefreshTick
    if (!hostReady) return
    if (trimmedCwd) {
      void refreshGitBranch(trimmedCwd, execHostId)
    }
    if (engine) {
      void refreshQuota(engine, modelKey || undefined, tickChanged, execHostId)
    }
  }, [execHostId, hostReady, trimmedCwd, engine, modelKey, statusRefreshTick, refreshGitBranch, refreshQuota])

  const segments = resolveStatuslineSegments(quotaSnapshot, modelKey)
  const hasResetTimer = segments.some((seg) => seg.kind === 'quota' && Boolean(seg.resetTime))

  useEffect(() => {
    if (!hasResetTimer) return
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [hasResetTimer])

  const branchName = branchInfo?.isGitRepo ? branchInfo.branch : undefined
  const hasSegments = segments.length > 0

  if (!branchName && !hasSegments) {
    return null
  }

  return (
    <div className={`composer-status-bar ${compact ? 'is-compact' : ''}`} aria-label="会话状态信息">
      {branchName && (
        <div className="composer-status-left">
          <GitBranchSwitcher
            branchName={branchName}
            cwd={trimmedCwd}
            execHostId={execHostId}
            hostReady={hostReady}
            onBranchChanged={onBranchChanged}
          />
          {onSelectWorktree && (
            <GitWorktreePopover
              cwd={trimmedCwd}
              execHostId={execHostId}
              hostReady={hostReady}
              compact={compact}
              onSelectWorktree={onSelectWorktree}
              onOpenWorktreeInNewTab={onOpenWorktreeInNewTab}
            />
          )}
        </div>
      )}
      {hasSegments && (
        <div className="composer-status-quota">
          {segments.map((seg, idx) => (
            <Fragment key={seg.id}>
              {idx > 0 && <span className="composer-status-sep" aria-hidden="true">|</span>}
              <StatusSegmentView segment={seg} compact={compact} nowMs={nowMs} />
            </Fragment>
          ))}
        </div>
      )}
    </div>
  )
}
