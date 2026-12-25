import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { WorkerPoolContextProvider } from '@pierre/diffs/react'
import DiffWorker from '@pierre/diffs/worker/worker.js?worker'
import {
  FileDiff,
  FolderCode,
  GitGraph,
  X,
} from 'lucide-react'
import type { GitChangeEntry, GitDiscardItem, GitStatusSummary } from '@shared/git-changes'
import { CodeFileViewer, type CodeFileCache } from './CodeFileViewer'
import { GitChangesSidebar } from './GitChangesSidebar'
import { GitDiffPane, type GitDiffCache, type GitDiffPaneState } from './GitDiffPane'
import { GitGraphPane } from './GitGraphPane'
import { Tooltip } from './Tooltip'
import { ProjectFileTree } from './ProjectFileTree'

// One worker pool for the whole pane (diff + full-file views share it); it is
// terminated when the pane unmounts.
const WORKSPACE_WORKER_POOL_OPTIONS = {
  workerFactory: () => new DiffWorker(),
  poolSize: 2,
  totalASTLRUCacheSize: 20,
}

const WORKSPACE_HIGHLIGHTER_OPTIONS = {
  theme: {
    dark: 'github-dark-default' as const,
    light: 'github-light-default' as const,
  },
}

export type CodeWorkspaceTab = 'files' | 'changes' | 'graph'

export interface CodeWorkspacePaneProps {
  activeTab: CodeWorkspaceTab
  onTabChange: (tab: CodeWorkspaceTab) => void
  cwd: string
  hostId?: string
  themeMode: 'light' | 'dark'
  width: number
  isResizing: boolean
  onStartResize: (e: ReactMouseEvent<HTMLDivElement>) => void
  onClose: () => void
  // Git changes & diff props
  gitScopeKey: string
  gitSummary: GitStatusSummary | null
  gitLoading: boolean
  gitBusy: boolean
  gitDiffState: GitDiffPaneState
  gitDiffRefreshTick: number
  onRefreshGit: () => void
  onOpenFileDiff: (entry: GitChangeEntry, opts?: { keepTab?: boolean }) => void
  onOpenAllDiffs: (entries: GitChangeEntry[], title: string) => void
  onCloseGitDiff: () => void
  onStagePaths: (paths: string[]) => Promise<void>
  onUnstagePaths: (paths: string[]) => Promise<void>
  onDiscardItems: (items: GitDiscardItem[]) => Promise<void>
}

export const CodeWorkspacePane = memo(function CodeWorkspacePane({
  activeTab,
  onTabChange,
  cwd,
  hostId,
  themeMode,
  width,
  isResizing,
  onStartResize,
  onClose,
  gitScopeKey,
  gitSummary,
  gitLoading,
  gitBusy,
  gitDiffState,
  gitDiffRefreshTick,
  onRefreshGit,
  onOpenFileDiff,
  onOpenAllDiffs,
  onCloseGitDiff,
  onStagePaths,
  onUnstagePaths,
  onDiscardItems,
}: CodeWorkspacePaneProps) {
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(() =>
    gitDiffState.open && gitDiffState.mode === 'single' && gitDiffState.entries[0]
      ? gitDiffState.entries[0].path
      : null,
  )
  const [contentMode, setContentMode] = useState<'file' | 'diff'>(() =>
    gitDiffState.open ? 'diff' : 'file',
  )

  // Sync when an external diff target is opened (e.g. from chat bubble or sidebar click)
  const diffSig = gitDiffState.open
    ? `${gitDiffState.mode}:${gitDiffState.activeKey ?? ''}:${gitDiffState.title}:${gitDiffState.entries.length}`
    : ''
  const prevDiffSigRef = useRef(diffSig)
  useEffect(() => {
    if (diffSig && diffSig !== prevDiffSigRef.current) {
      setContentMode('diff')
      if (gitDiffState.mode === 'single' && gitDiffState.entries[0]) {
        setSelectedFilePath(gitDiffState.entries[0].path)
      }
    }
    prevDiffSigRef.current = diffSig
  }, [diffSig, gitDiffState.mode, gitDiffState.entries])

  const effectiveContentMode: 'file' | 'diff' =
    contentMode === 'diff' && gitDiffState.open ? 'diff' : 'file'

  const gitChangeCount = gitSummary?.entries?.length ?? 0

  // Caches live as long as the pane is mounted (pane is keyed by scope and unmounted on close).
  const diffCacheRef = useRef<GitDiffCache | null>(null)
  const [fileCache] = useState<CodeFileCache>(() => new Map())

  // Mount the file tree lazily on first visit, then keep it mounted (hidden) to preserve expansion.
  const [filesTreeMounted, setFilesTreeMounted] = useState(activeTab === 'files')
  if (activeTab === 'files' && !filesTreeMounted) setFilesTreeMounted(true)

  const noChangesReason: 'clean' | 'not-git' | null =
    !gitSummary || gitSummary.error
      ? null
      : !gitSummary.isGitRepo
        ? 'not-git'
        : gitChangeCount === 0
          ? 'clean'
          : null

  // Option A: hide the empty left sidebar when the changes tab has nothing to list
  // and no file/diff preview is open, avoiding duplicated empty states.
  // Also hide the sidebar when viewing the full-width commit graph tab.
  const hideSidebar =
    activeTab === 'graph' ||
    (activeTab === 'changes' &&
      noChangesReason !== null &&
      effectiveContentMode === 'file' &&
      !selectedFilePath)

  const treeActiveFilePath =
    effectiveContentMode === 'file' || gitDiffState.mode === 'single' ? selectedFilePath : null

  const matchingGitEntry = useMemo(() => {
    if (!selectedFilePath || !gitSummary?.entries) return undefined
    return (
      gitSummary.entries.find((e) => e.path === selectedFilePath && e.area !== 'staged') ??
      gitSummary.entries.find((e) => e.path === selectedFilePath)
    )
  }, [selectedFilePath, gitSummary])

  const handleSelectFile = useCallback((relPath: string) => {
    setSelectedFilePath(relPath)
    setContentMode('file')
  }, [])

  const handleOpenDiffFromSidebar = useCallback(
    (entry: GitChangeEntry) => {
      setSelectedFilePath(entry.path)
      onOpenFileDiff(entry)
      setContentMode('diff')
    },
    [onOpenFileDiff],
  )

  const handleSwitchToFileDiff = useCallback(
    (entry: GitChangeEntry) => {
      setSelectedFilePath(entry.path)
      onOpenFileDiff(entry, { keepTab: true })
      setContentMode('diff')
    },
    [onOpenFileDiff],
  )

  const handleSwitchToFullFile = useCallback((relPath: string) => {
    setSelectedFilePath(relPath)
    setContentMode('file')
  }, [])

  const handleOpenAll = useCallback(
    (entries: GitChangeEntry[], title: string) => {
      onOpenAllDiffs(entries, title)
      onTabChange('changes')
      setContentMode('diff')
    },
    [onOpenAllDiffs, onTabChange],
  )

  const handleBrowseAllFiles = useCallback(() => {
    onTabChange('files')
  }, [onTabChange])

  return (
    <section
      className={`code-workspace-pane ${isResizing ? 'is-resizing' : ''}`}
      style={{ width: `${width}px` }}
      aria-label="项目代码与变更"
    >
      <div
        className="browser-resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="拖动调整代码面板宽度"
        onMouseDown={onStartResize}
      />

      <div className="code-workspace-topbar">
        <div className="code-workspace-topbar-left">
          <div className="code-workspace-tabs" role="tablist" aria-label="代码工作区视图">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'changes'}
              className={`code-workspace-tab ${activeTab === 'changes' ? 'is-active' : ''}`}
              onClick={() => {
                onTabChange('changes')
                onRefreshGit()
              }}
            >
              <FileDiff size={14} />
              <span>变更</span>
              {gitChangeCount > 0 && (
                <span className="code-workspace-tab-badge">
                  {gitChangeCount > 99 ? '99+' : gitChangeCount}
                </span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'files'}
              className={`code-workspace-tab ${activeTab === 'files' ? 'is-active' : ''}`}
              onClick={() => {
                onTabChange('files')
              }}
            >
              <FolderCode size={14} />
              <span>全部文件</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'graph'}
              className={`code-workspace-tab ${activeTab === 'graph' ? 'is-active' : ''}`}
              onClick={() => {
                onTabChange('graph')
              }}
            >
              <GitGraph size={14} />
              <span>提交图</span>
            </button>
          </div>
        </div>

        <div className="code-workspace-topbar-right">
          <Tooltip content="关闭代码面板（卸载释放内存）">
            <button
              type="button"
              className="icon-btn git-tool-btn"
              aria-label="关闭代码面板"
              onClick={onClose}
            >
              <X size={15} />
            </button>
          </Tooltip>
        </div>
      </div>

      <WorkerPoolContextProvider
        poolOptions={WORKSPACE_WORKER_POOL_OPTIONS}
        highlighterOptions={WORKSPACE_HIGHLIGHTER_OPTIONS}
      >
      <div className="code-workspace-body">
        <div className="code-workspace-sidebar" hidden={hideSidebar}>
          {filesTreeMounted && (
            <div className="code-workspace-sidebar-view" hidden={activeTab !== 'files'}>
              <ProjectFileTree
                cwd={cwd}
                hostId={hostId}
                activeFilePath={treeActiveFilePath}
                gitEntries={gitSummary?.entries}
                onSelectFile={handleSelectFile}
                visible={activeTab === 'files'}
                refreshTick={gitDiffRefreshTick}
              />
            </div>
          )}
          {activeTab === 'changes' && (
            <GitChangesSidebar
              open
              embedded
              cwd={cwd}
              summary={gitSummary}
              loading={gitLoading}
              busy={gitBusy}
              activeEntryKey={effectiveContentMode === 'diff' ? gitDiffState.activeKey : null}
              onClose={onClose}
              onRefresh={onRefreshGit}
              onOpenFileDiff={handleOpenDiffFromSidebar}
              onOpenAllDiffs={handleOpenAll}
              onStagePaths={onStagePaths}
              onUnstagePaths={onUnstagePaths}
              onDiscardItems={onDiscardItems}
            />
          )}
        </div>

        <div className="code-workspace-content">
          {activeTab === 'graph' ? (
            <GitGraphPane
              embedded
              cwd={cwd}
              hostId={hostId}
              themeMode={themeMode}
              statusSummary={gitSummary}
              refreshTick={gitDiffRefreshTick}
            />
          ) : effectiveContentMode === 'diff' && gitDiffState.open ? (
            <GitDiffPane
              key={gitScopeKey}
              embedded
              state={gitDiffState}
              cwd={cwd}
              hostId={hostId}
              themeMode={themeMode}
              width={0}
              isResizing={false}
              busy={gitBusy}
              refreshTick={gitDiffRefreshTick}
              onStartResize={() => {}}
              onClose={onCloseGitDiff}
              onRefresh={onRefreshGit}
              onStagePaths={onStagePaths}
              onUnstagePaths={onUnstagePaths}
              onViewFullFile={handleSwitchToFullFile}
              cacheRef={diffCacheRef}
            />
          ) : (
            <CodeFileViewer
              cwd={cwd}
              hostId={hostId}
              relPath={selectedFilePath}
              themeMode={themeMode}
              emptyHintMode={activeTab === 'files' ? 'files' : 'changes'}
              noChangesReason={noChangesReason}
              onBrowseAllFiles={handleBrowseAllFiles}
              onRefreshChanges={onRefreshGit}
              refreshingChanges={gitLoading || gitBusy}
              matchingGitEntry={matchingGitEntry}
              onOpenGitDiff={handleSwitchToFileDiff}
              refreshTick={gitDiffRefreshTick}
              cache={fileCache}
            />
          )}
        </div>
      </div>
      </WorkerPoolContextProvider>
    </section>
  )
})
