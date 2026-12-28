import {
  FileDiff,
  GitGraph,
  Globe,
  Layers,
  TerminalSquare,
} from 'lucide-react'
import type { DirectTab } from '@shared/types'
import { Tooltip } from './Tooltip'

export interface SimpleModeHeaderProps {
  activeTab: DirectTab | undefined
  activeGitCwd: string
  gitChangeCount: number
  showGitChanges: boolean
  gitDiffOpen: boolean
  gitGraphOpen: boolean
  browserOpen: boolean
  artifactsOpen?: boolean
  activeWebShareCount?: number
  editingTabId: string | null
  editingTabTitle: string
  onStartRenameTab: (tab: DirectTab) => void
  onChangeEditingTitle: (title: string) => void
  onCommitRenameTab: () => void
  onCancelRenameTab: () => void
  onToggleGitChanges: () => void
  onToggleGitGraph: () => void
  onToggleBrowser: () => void
  onToggleArtifacts?: () => void
}

export function SimpleModeHeader({
  activeTab,
  activeGitCwd,
  gitChangeCount,
  showGitChanges,
  gitDiffOpen,
  gitGraphOpen,
  browserOpen,
  artifactsOpen,
  activeWebShareCount = 0,
  editingTabId,
  editingTabTitle,
  onStartRenameTab,
  onChangeEditingTitle,
  onCommitRenameTab,
  onCancelRenameTab,
  onToggleGitChanges,
  onToggleGitGraph,
  onToggleBrowser,
  onToggleArtifacts,
}: SimpleModeHeaderProps) {
  const isEditing = Boolean(activeTab && editingTabId === activeTab.id)
  const isTerminal = activeTab?.kind === 'terminal'

  return (
    <header className="simple-header">
      <div className="simple-header-left">
        <div className="simple-header-title-group">
          {isEditing ? (
            <input
              type="text"
              className="simple-header-rename-input"
              value={editingTabTitle}
              autoFocus
              onChange={(e) => onChangeEditingTitle(e.target.value)}
              onBlur={onCommitRenameTab}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onCommitRenameTab()
                if (e.key === 'Escape') onCancelRenameTab()
              }}
            />
          ) : (
            <button
              type="button"
              className="simple-header-title"
              title="双击重命名会话"
              onDoubleClick={() => {
                if (activeTab) onStartRenameTab(activeTab)
              }}
            >
              {activeTab?.title || (isTerminal ? '终端' : '新对话')}
            </button>
          )}
          {isTerminal && (
            <span className="simple-header-chip">
              <TerminalSquare size={12} />
              <span>CLI</span>
            </span>
          )}
        </div>
      </div>

      <div className="simple-header-actions">
        {activeGitCwd && (
          <>
            <Tooltip content="变更与文件" side="bottom">
              <button
                type="button"
                className={`simple-header-btn ${gitChangeCount > 0 ? 'has-badge' : 'is-icon-only'} ${(showGitChanges || gitDiffOpen) && !gitGraphOpen ? 'active' : ''}`}
                aria-label="变更与文件"
                onClick={onToggleGitChanges}
              >
                <FileDiff size={16} />
                {gitChangeCount > 0 && <span className="simple-header-badge">{gitChangeCount}</span>}
              </button>
            </Tooltip>
            <Tooltip content={gitGraphOpen ? '收起 Git 提交图' : 'Git 提交图'} side="bottom">
              <button
                type="button"
                className={`simple-header-btn is-icon-only ${gitGraphOpen ? 'active' : ''}`}
                aria-label="Git 提交图"
                onClick={onToggleGitGraph}
              >
                <GitGraph size={16} />
              </button>
            </Tooltip>
          </>
        )}

        {onToggleArtifacts && (
          <Tooltip
            content={
              activeWebShareCount > 0
                ? `产物工作区（当前有 ${activeWebShareCount} 个局域网外链运行中）`
                : '产物工作区'
            }
            side="bottom"
          >
            <button
              type="button"
              className={`simple-header-btn is-icon-only has-status-dot ${artifactsOpen ? 'active' : ''}`}
              aria-label={
                activeWebShareCount > 0
                  ? `产物工作区，当前有 ${activeWebShareCount} 个外链运行中`
                  : '产物工作区'
              }
              onClick={onToggleArtifacts}
            >
              <Layers size={16} />
              {activeWebShareCount > 0 && <span className="web-share-header-dot" aria-hidden="true" />}
            </button>
          </Tooltip>
        )}

        <Tooltip content="内置浏览器预览" side="bottom">
          <button
            type="button"
            className={`simple-header-btn is-icon-only ${browserOpen ? 'active' : ''}`}
            aria-label="内置浏览器预览"
            onClick={onToggleBrowser}
          >
            <Globe size={16} />
          </button>
        </Tooltip>
      </div>
    </header>
  )
}
