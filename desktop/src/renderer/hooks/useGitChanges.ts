import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import type { GitChangeEntry, GitDiscardItem, GitStatusSummary } from '@shared/git-changes'
import type { HostConfig } from '@shared/types'
import type { CodeWorkspaceTab } from '../components/CodeWorkspacePane'
import { getGitEntryKey } from '../components/GitChangesSidebar'
import type { GitDiffPaneState } from '../components/GitDiffPane'

export interface UseGitChangesOptions {
  activeGitCwd: string
  gitHostId: string | undefined
  projectExecHost: HostConfig | undefined
  gitScopeKey: string
  activeStreamCount: number
  onCloseBrowserPane: () => void
}

export function useGitChanges({
  activeGitCwd,
  gitHostId,
  projectExecHost,
  gitScopeKey,
  activeStreamCount,
  onCloseBrowserPane,
}: UseGitChangesOptions) {
  const [showCodeWorkspace, setShowCodeWorkspace] = useState(false)
  const [codeWorkspaceTab, setCodeWorkspaceTab] = useState<CodeWorkspaceTab>('changes')
  const [gitStatusSummary, setGitStatusSummary] = useState<GitStatusSummary | null>(null)
  const [gitStatusLoading, setGitStatusLoading] = useState(false)
  const [gitActionBusy, setGitActionBusy] = useState(false)
  const [gitDiffRefreshTick, setGitDiffRefreshTick] = useState(0)
  const [gitDiffPane, setGitDiffPane] = useState<GitDiffPaneState>({
    open: false,
    scopeKey: '',
    mode: 'single',
    title: '',
    entries: [],
    activeKey: null,
  })
  const [gitDiffWidth, setGitDiffWidth] = useState(760)
  const [isResizingGitDiff, setIsResizingGitDiff] = useState(false)

  const gitScopeRef = useRef(gitScopeKey)
  gitScopeRef.current = gitScopeKey
  // When the workspace opened on "files" only because git status was unknown/empty,
  // switch to "changes" once the first status result reports pending changes.
  const autoTabPendingRef = useRef(false)
  const [gitStatusScope, setGitStatusScope] = useState('')
  const visibleGitStatus = gitStatusScope === gitScopeKey ? gitStatusSummary : null
  const visibleGitDiffPane =
    gitDiffPane.scopeKey === gitScopeKey ? gitDiffPane : { ...gitDiffPane, open: false }
  const gitHostReady = Boolean(
    projectExecHost && (projectExecHost.kind === 'local' || projectExecHost.status === 'connected'),
  )

  const refreshGitChanges = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!activeGitCwd || !projectExecHost) {
        autoTabPendingRef.current = false
        setGitStatusSummary(null)
        setGitStatusScope(gitScopeKey)
        return
      }
      if (!gitHostReady) {
        autoTabPendingRef.current = false
        setGitStatusSummary({ isGitRepo: false, entries: [], error: '远程主机未连接' })
        setGitStatusScope(gitScopeKey)
        return
      }
      if (!opts?.silent) setGitStatusLoading(true)
      try {
        const res = await window.desktopApi.git.statusSummary(activeGitCwd, gitHostId)
        if (gitScopeRef.current !== gitScopeKey) return
        setGitStatusScope(gitScopeKey)
        setGitStatusSummary(res)
        if (autoTabPendingRef.current) {
          autoTabPendingRef.current = false
          if (res.isGitRepo && res.entries.length > 0) setCodeWorkspaceTab('changes')
        }
        setGitDiffPane((prev) => {
          if (!prev.open || prev.scopeKey !== gitScopeKey) return prev
          if (prev.mode === 'single' && prev.activeKey) {
            const matched = res.entries.find((e) => getGitEntryKey(e) === prev.activeKey)
            return matched ? { ...prev, entries: [matched] } : { ...prev, entries: [] }
          }
          if (prev.mode === 'all') {
            const prevPaths = new Set(prev.entries.map((e) => getGitEntryKey(e)))
            const nextEntries = res.entries.filter((e) => prevPaths.has(getGitEntryKey(e)))
            return { ...prev, entries: nextEntries }
          }
          return prev
        })
        setGitDiffRefreshTick((n) => n + 1)
      } catch (err) {
        if (gitScopeRef.current !== gitScopeKey) return
        autoTabPendingRef.current = false
        setGitStatusScope(gitScopeKey)
        setGitStatusSummary({
          isGitRepo: false,
          entries: [],
          error: err instanceof Error ? err.message : '读取 Git 状态失败',
        })
      } finally {
        if (!opts?.silent && gitScopeRef.current === gitScopeKey) setGitStatusLoading(false)
      }
    },
    [activeGitCwd, gitHostReady, gitHostId, projectExecHost, gitScopeKey],
  )

  useEffect(() => {
    setGitStatusLoading(false)
    setGitDiffPane((prev) => (prev.open && prev.scopeKey !== gitScopeKey ? { ...prev, open: false } : prev))
    void refreshGitChanges({ silent: true })
  }, [gitScopeKey, refreshGitChanges])

  // Auto-refresh git status when any streaming turn completes
  const prevStreamCountRef = useRef(0)
  useEffect(() => {
    if (prevStreamCountRef.current > activeStreamCount) {
      void refreshGitChanges({ silent: true })
    }
    prevStreamCountRef.current = activeStreamCount
  }, [activeStreamCount, refreshGitChanges])

  const handleOpenFileDiff = useCallback(
    (entry: GitChangeEntry, opts?: { keepTab?: boolean }) => {
      onCloseBrowserPane()
      setShowCodeWorkspace(true)
      autoTabPendingRef.current = false
      if (!opts?.keepTab) {
        setCodeWorkspaceTab('changes')
      }
      setGitDiffPane({
        open: true,
        scopeKey: gitScopeKey,
        mode: 'single',
        title: entry.path,
        entries: [entry],
        activeKey: getGitEntryKey(entry),
      })
    },
    [gitScopeKey, onCloseBrowserPane],
  )

  const handleOpenAllDiffs = useCallback(
    (entries: GitChangeEntry[], title: string) => {
      onCloseBrowserPane()
      setShowCodeWorkspace(true)
      autoTabPendingRef.current = false
      setCodeWorkspaceTab('changes')
      setGitDiffPane({
        open: true,
        scopeKey: gitScopeKey,
        mode: 'all',
        title,
        entries,
        activeKey: null,
      })
    },
    [gitScopeKey, onCloseBrowserPane],
  )

  const handleStageGitPaths = useCallback(
    async (paths: string[]) => {
      if (!activeGitCwd || paths.length === 0) return
      setGitActionBusy(true)
      try {
        await window.desktopApi.git.stageFiles({ cwd: activeGitCwd, paths, hostId: gitHostId })
        await refreshGitChanges({ silent: true })
      } finally {
        setGitActionBusy(false)
      }
    },
    [activeGitCwd, gitHostId, refreshGitChanges],
  )

  const handleUnstageGitPaths = useCallback(
    async (paths: string[]) => {
      if (!activeGitCwd || paths.length === 0) return
      setGitActionBusy(true)
      try {
        await window.desktopApi.git.unstageFiles({ cwd: activeGitCwd, paths, hostId: gitHostId })
        await refreshGitChanges({ silent: true })
      } finally {
        setGitActionBusy(false)
      }
    },
    [activeGitCwd, gitHostId, refreshGitChanges],
  )

  const handleDiscardGitItems = useCallback(
    async (items: GitDiscardItem[]) => {
      if (!activeGitCwd || items.length === 0) return
      setGitActionBusy(true)
      try {
        await window.desktopApi.git.discardFiles({ cwd: activeGitCwd, items, hostId: gitHostId })
        await refreshGitChanges({ silent: true })
      } finally {
        setGitActionBusy(false)
      }
    },
    [activeGitCwd, gitHostId, refreshGitChanges],
  )

  const startResizeGitDiff = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      e.preventDefault()
      const startX = e.clientX
      const startWidth = gitDiffWidth
      setIsResizingGitDiff(true)

      const onMove = (ev: MouseEvent) => {
        const maxWidth = Math.max(520, window.innerWidth - 360)
        const nextWidth = Math.min(maxWidth, Math.max(460, startWidth + (startX - ev.clientX)))
        setGitDiffWidth(nextWidth)
      }
      const onUp = () => {
        setIsResizingGitDiff(false)
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
      }
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    },
    [gitDiffWidth],
  )

  const closeGitDiffPane = useCallback(() => {
    setGitDiffPane((prev) => ({ ...prev, open: false }))
  }, [])

  const gitChangeCount = visibleGitStatus?.entries.length ?? 0

  const closeCodeWorkspace = useCallback(() => {
    autoTabPendingRef.current = false
    setShowCodeWorkspace(false)
    setGitDiffPane((prev) => ({ ...prev, open: false }))
  }, [])

  // User-driven tab switch: cancels any pending automatic tab correction.
  const selectCodeWorkspaceTab = useCallback((tab: CodeWorkspaceTab) => {
    autoTabPendingRef.current = false
    setCodeWorkspaceTab(tab)
  }, [])

  const toggleCodeWorkspace = useCallback(
    (tab?: CodeWorkspaceTab) => {
      if (showCodeWorkspace) {
        if (tab !== undefined && codeWorkspaceTab !== tab) {
          autoTabPendingRef.current = false
          setCodeWorkspaceTab(tab)
          if (tab === 'changes') {
            void refreshGitChanges()
          } else {
            void refreshGitChanges({ silent: true })
          }
          return
        }
        if (tab === undefined && codeWorkspaceTab === 'graph') {
          const resolvedTab: CodeWorkspaceTab = gitChangeCount > 0 ? 'changes' : 'files'
          autoTabPendingRef.current = resolvedTab === 'files'
          setCodeWorkspaceTab(resolvedTab)
          if (resolvedTab === 'changes') {
            void refreshGitChanges()
          } else {
            void refreshGitChanges({ silent: true })
          }
          return
        }
        closeCodeWorkspace()
        return
      }
      onCloseBrowserPane()
      const resolvedTab: CodeWorkspaceTab = tab ?? (gitChangeCount > 0 ? 'changes' : 'files')
      setShowCodeWorkspace(true)
      setCodeWorkspaceTab(resolvedTab)
      // Status may be stale or not loaded yet; let the fresh result correct the tab.
      autoTabPendingRef.current = tab === undefined && resolvedTab === 'files'
      if (resolvedTab === 'changes') {
        void refreshGitChanges()
      } else {
        void refreshGitChanges({ silent: true })
      }
    },
    [showCodeWorkspace, codeWorkspaceTab, gitChangeCount, closeCodeWorkspace, onCloseBrowserPane, refreshGitChanges],
  )

  const gitGraphOpen = showCodeWorkspace && codeWorkspaceTab === 'graph'

  const toggleGitGraph = useCallback(() => {
    toggleCodeWorkspace('graph')
  }, [toggleCodeWorkspace])

  return {
    showCodeWorkspace,
    codeWorkspaceTab,
    setCodeWorkspaceTab: selectCodeWorkspaceTab,
    toggleCodeWorkspace,
    closeCodeWorkspace,
    gitGraphOpen,
    toggleGitGraph,
    showGitChanges: showCodeWorkspace,
    setShowGitChanges: setShowCodeWorkspace,
    gitStatusLoading: gitStatusLoading && gitStatusScope === gitScopeKey,
    gitActionBusy,
    gitDiffRefreshTick,
    visibleGitStatus,
    visibleGitDiffPane,
    gitDiffWidth,
    isResizingGitDiff,
    gitChangeCount,
    refreshGitChanges,
    handleOpenFileDiff,
    handleOpenAllDiffs,
    handleStageGitPaths,
    handleUnstageGitPaths,
    handleDiscardGitItems,
    startResizeGitDiff,
    closeGitDiffPane,
  }
}
