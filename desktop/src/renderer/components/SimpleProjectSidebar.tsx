import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import {
  FileText,
  FolderOpen,
  History,
  Layers,
  MessageCircle,
  Pencil,
  Plus,
  Search,
  Settings2,
  TerminalSquare,
  X,
} from 'lucide-react'
import type { DirectTab, DirectTabKind, HostConfig, Project } from '@shared/types'
import { ActivityWave } from './Avatars'
import { Tooltip } from './Tooltip'

export interface SimpleProjectSidebarProps {
  activeProject: Project | undefined
  hosts: HostConfig[]
  tabs: DirectTab[]
  activeTabId: string | undefined
  focusedTab: DirectTab | undefined
  activeGitCwd: string
  defaultDirectoryCwd: string
  streamingTabIds: Set<string>
  query: string
  sessionHistoryOpen: boolean
  editingTabId: string | null
  editingTabTitle: string
  onQueryChange: (value: string) => void
  onOpenProjectSettings: () => void
  onOpenProjectMemory: () => void
  onOpenProjectArtifacts: () => void
  artifactsCount?: number
  onToggleSessionHistory: () => void
  onSelectTab: (tabId: string) => void
  onOpenNewTab: (kind: DirectTabKind, opts?: { cwd?: string; branch?: string }) => void
  onStartRenameTab: (tab: DirectTab) => void
  onChangeEditingTitle: (title: string) => void
  onCommitRenameTab: () => void
  onCancelRenameTab: () => void
  onCloseTab: (tabId: string) => void
}

export function SimpleProjectSidebar({
  activeProject,
  hosts,
  tabs,
  activeTabId,
  focusedTab,
  activeGitCwd,
  defaultDirectoryCwd,
  streamingTabIds,
  query,
  sessionHistoryOpen,
  editingTabId,
  editingTabTitle,
  onQueryChange,
  onOpenProjectSettings,
  onOpenProjectMemory,
  onOpenProjectArtifacts,
  artifactsCount = 0,
  onToggleSessionHistory,
  onSelectTab,
  onOpenNewTab,
  onStartRenameTab,
  onChangeEditingTitle,
  onCommitRenameTab,
  onCancelRenameTab,
  onCloseTab,
}: SimpleProjectSidebarProps) {
  const pHost = hosts.find((h) => h.id === (activeProject?.hostId ?? 'local'))
  const isGeneral = activeProject?.kind === 'general'
  const projectLabel = isGeneral ? '通用对话' : activeProject?.name ?? 'Bot Chat'

  const pathTitle = isGeneral
    ? '不绑定项目目录的通用对话'
    : pHost?.kind === 'remote'
      ? `${pHost.name} (${pHost.address}) · ${activeProject?.rootPath || '~'}`
      : activeProject?.rootPath || '未绑定项目目录'

  const showCurrentDirActions = Boolean(focusedTab?.cwd && activeGitCwd && activeGitCwd !== defaultDirectoryCwd)

  return (
    <aside className="sidebar simple-project-sidebar" aria-label="项目会话列表">
      <div className="sidebar-top">
        <div className="section-title">
          <div className="project-header-meta">
            <span className="app-name">{projectLabel}</span>
            <Tooltip content={pathTitle}>
              <span className="app-caption project-path-caption">
                {isGeneral ? (
                  '不绑定项目目录'
                ) : pHost?.kind === 'remote' ? (
                  <span className="project-remote-caption">
                    <span className={`host-live-dot ${pHost.status}`} />
                    {pHost.name}:{activeProject?.rootPath || '~'}
                  </span>
                ) : (
                  activeProject?.rootPath || '未绑定项目目录'
                )}
              </span>
            </Tooltip>
          </div>
          <div className="sidebar-top-actions">
            {activeProject?.kind === 'project' && (
              <Tooltip content="项目设置">
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="项目设置"
                  onClick={onOpenProjectSettings}
                >
                  <Settings2 size={17} />
                </button>
              </Tooltip>
            )}
            <DropdownMenu.Root>
              <Tooltip content="新建 AI 聊天或 CLI 终端">
                <DropdownMenu.Trigger asChild>
                  <button type="button" className="icon-btn" aria-label="新建会话">
                    <Plus size={19} />
                  </button>
                </DropdownMenu.Trigger>
              </Tooltip>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="popup tab-add-popup" sideOffset={6} align="end">
                  <DropdownMenu.Item
                    className="popup-item popup-item-stack"
                    onSelect={() => onOpenNewTab('chat')}
                  >
                    <MessageCircle size={15} />
                    <span>
                      <strong>AI 聊天</strong>
                      <small>独立上下文 · 跟随项目目录</small>
                    </span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    className="popup-item popup-item-stack"
                    onSelect={() => onOpenNewTab('terminal')}
                  >
                    <TerminalSquare size={15} />
                    <span>
                      <strong>CLI</strong>
                      <small>交互式终端 · 跟随项目目录</small>
                    </span>
                  </DropdownMenu.Item>
                  {showCurrentDirActions && (
                    <>
                      <DropdownMenu.Separator className="popup-separator" />
                      {(['chat', 'terminal'] as const).map((kind) => (
                        <DropdownMenu.Item
                          key={kind}
                          className="popup-item"
                          title={activeGitCwd}
                          onSelect={() =>
                            onOpenNewTab(kind, {
                              cwd: activeGitCwd,
                              branch: focusedTab?.branch,
                            })
                          }
                        >
                          <FolderOpen size={15} />
                          {kind === 'chat' ? '在当前目录新建聊天' : '在当前目录打开 CLI'}
                        </DropdownMenu.Item>
                      ))}
                    </>
                  )}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        </div>

        {activeProject?.kind === 'project' && (
          <div className="project-quick-pills">
            <Tooltip content="查看项目共享记忆 (MEMORY.md)">
              <button type="button" className="project-memory-pill" onClick={onOpenProjectMemory}>
                <FileText size={13} />
                <span>项目记忆</span>
                <small>Wiki</small>
              </button>
            </Tooltip>
            <Tooltip content="管理与预览项目产物（文档、原型与外部资料源）">
              <button type="button" className="project-memory-pill" onClick={onOpenProjectArtifacts}>
                <Layers size={13} />
                <span>产物</span>
                <small>{artifactsCount}</small>
              </button>
            </Tooltip>
          </div>
        )}

        <div className="search">
          <Search size={17} />
          <input
            aria-label="搜索会话"
            placeholder={`在「${projectLabel}」内搜索会话`}
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
          />
          {query && (
            <Tooltip content="清除搜索">
              <button type="button" aria-label="清除搜索" onClick={() => onQueryChange('')}>
                <X size={14} />
              </button>
            </Tooltip>
          )}
        </div>
      </div>

      <div className="conversation-list">
        <div className="list-heading">
          会话 <span>{tabs.length}</span>
        </div>

        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId
          const isStreaming = streamingTabIds.has(tab.id)
          const isEditing = editingTabId === tab.id
          const isTerminal = tab.kind === 'terminal'

          return (
            <div
              key={tab.id}
              className={`simple-session-row ${isActive ? 'active' : ''} ${isStreaming ? 'is-streaming' : ''}`}
            >
              {isEditing ? (
                <input
                  type="text"
                  className="simple-session-rename-input"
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
                <>
                  <button
                    type="button"
                    className="simple-session-trigger"
                    onClick={() => onSelectTab(tab.id)}
                    onDoubleClick={() => onStartRenameTab(tab)}
                  >
                    <span className={`simple-session-kind-icon ${isTerminal ? 'is-terminal' : ''}`}>
                      {isTerminal ? <TerminalSquare size={15} /> : <MessageCircle size={15} />}
                    </span>
                    <span className="simple-session-text">
                      <span className="simple-session-title">{tab.title || (isTerminal ? '终端' : '新对话')}</span>
                      {tab.branch && <span className="simple-session-sub">{tab.branch}</span>}
                    </span>
                    {isStreaming && <ActivityWave size={12} className="item-stream-wave" />}
                  </button>

                  <div className="simple-session-actions">
                    <Tooltip content="重命名" side="top">
                      <button
                        type="button"
                        className="simple-session-action-btn"
                        aria-label="重命名会话"
                        onClick={(e) => {
                          e.stopPropagation()
                          onStartRenameTab(tab)
                        }}
                      >
                        <Pencil size={12} />
                      </button>
                    </Tooltip>
                    {tabs.length > 1 && (
                      <Tooltip content="关闭并归档" side="top">
                        <button
                          type="button"
                          className="simple-session-action-btn"
                          aria-label="关闭并归档会话"
                          onClick={(e) => {
                            e.stopPropagation()
                            onCloseTab(tab.id)
                          }}
                        >
                          <X size={13} />
                        </button>
                      </Tooltip>
                    )}
                  </div>
                </>
              )}
            </div>
          )
        })}

        {tabs.length === 0 && (
          <p className="empty-search">
            {query.trim() ? '当前项目没有匹配的会话' : '点击右上角 + 新建 AI 聊天或 CLI 终端'}
          </p>
        )}
      </div>

      <div className="simple-sidebar-footer">
        <button
          type="button"
          className={`simple-sidebar-history-btn ${sessionHistoryOpen ? 'active' : ''}`}
          aria-pressed={sessionHistoryOpen}
          onClick={onToggleSessionHistory}
        >
          <History size={14} />
          <span>历史归档</span>
        </button>
      </div>
    </aside>
  )
}
