import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import {
  FileDiff,
  FolderCode,
  PanelLeftClose,
  PanelLeftOpen,
  X,
} from 'lucide-react'
import type { GitChangeEntry, GitDiscardItem, GitStatusSummary } from '@shared/git-changes'
import { CodeFileViewer } from './CodeFileViewer'
import { GitChangesSidebar } from './GitChangesSidebar'
import { GitDiffPane, type GitDiffPaneState } from './GitDiffPane'
import { Tooltip } from './Tooltip'
import { ProjectFileTree } from './ProjectFileTree'

export type CodeWorkspaceTab = 'files' | 'changes'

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
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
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
          <Tooltip content={sidebarCollapsed ? '展开侧边导航' : '收起侧边导航'}>
            <button
              type="button"
              className="icon-btn git-tool-btn"
              aria-label={sidebarCollapsed ? '展开侧边导航' : '收起侧边导航'}
              onClick={() => setSidebarCollapsed((v) => !v)}
            >
              {sidebarCollapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
            </button>
          </Tooltip>

          <div className="code-workspace-tabs" role="tablist" aria-label="代码工作区视图">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'changes'}
              className={`code-workspace-tab ${activeTab === 'changes' ? 'is-active' : ''}`}
              onClick={() => {
                onTabChange('changes')
                onRefreshGit()
                if (sidebarCollapsed) setSidebarCollapsed(false)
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
                if (sidebarCollapsed) setSidebarCollapsed(false)
              }}
            >
              <FolderCode size={14} />
              <span>全部文件</span>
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

      <div className="code-workspace-body">
        {!sidebarCollapsed && (
          <div className="code-workspace-sidebar">
            {activeTab === 'files' ? (
              <ProjectFileTree
                cwd={cwd}
                hostId={hostId}
                activeFilePath={effectiveContentMode === 'file' ? selectedFilePath : null}
                gitEntries={gitSummary?.entries}
                onSelectFile={handleSelectFile}
              />
            ) : (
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
        )}

        <div className="code-workspace-content">
          {effectiveContentMode === 'diff' && gitDiffState.open ? (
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
            />
          ) : (
            <CodeFileViewer
              cwd={cwd}
              hostId={hostId}
              relPath={selectedFilePath}
              themeMode={themeMode}
              emptyHintMode={activeTab}
              matchingGitEntry={matchingGitEntry}
              onOpenGitDiff={handleSwitchToFileDiff}
            />
          )}
        </div>
      </div>
    </section>
  )
})
