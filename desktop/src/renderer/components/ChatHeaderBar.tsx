import type { Dispatch, RefObject, SetStateAction } from 'react'
import { createPortal } from 'react-dom'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import {
  ChevronDown,
  ChevronsLeft,
  ChevronsRight,
  Columns2,
  FileDiff,
  FolderOpen,
  GitGraph,
  Globe,
  History,
  Laptop,
  Layers,
  MessageCircle,
  Pencil,
  Plug,
  Plus,
  Server,
  Settings2,
  TerminalSquare,
  Users,
  X,
} from 'lucide-react'
import type {
  Conversation,
  DirectTab,
  DirectTabKind,
  GroupDraft,
  HostConfig,
  Person,
  ProxyConfig,
} from '@shared/types'
import type { ModelOption } from '@shared/events'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import { displayModel } from './ModelFields'
import { Avatar, GroupAvatar } from './Avatars'
import { Button } from '../ui'
import { DirectTabList } from './DirectTabList'
import { Tooltip } from './Tooltip'

export interface ChatHeaderBarProps {
  conversation: Conversation
  directBotId: string
  effectiveProjectId: string
  people: Record<string, Person>
  activeHost: HostConfig
  projectExecHost: HostConfig
  proxy: ProxyConfig
  modelsByEngine: Record<string, ModelOption[]>
  activeStreams: Record<string, { messageId: string; conversationId: string; tabId?: string; botId: string }>
  remoteProxyBySession: Record<string, { url: string; tabId: string }>
  currentBotTabs: DirectTab[]
  primaryTab: DirectTab | undefined
  secondaryTab: DirectTab | undefined
  focusedTab: DirectTab | undefined
  isSplit: boolean
  focusedPane: 'primary' | 'secondary'
  streamingTabIds: Set<string>
  activeGitCwd: string
  defaultDirectoryCwd: string
  gitChangeCount: number
  showGitChanges: boolean
  gitDiffOpen: boolean
  gitGraphOpen: boolean
  browserOpen: boolean
  artifactsOpen?: boolean
  activeWebShareCount?: number
  showMembers: boolean
  sessionHistoryOpen: boolean
  editingTabId: string | null
  editingTabTitle: string
  tabMenu: { botId: string; tabId: string; x: number; y: number } | null
  tabMenuRef: RefObject<HTMLDivElement | null>
  groupLogoInputRef: RefObject<HTMLInputElement | null>
  onToggleGitChanges: () => void
  onToggleGitGraph: () => void
  onToggleBrowser: () => void
  onToggleArtifacts?: () => void
  onToggleMembers: () => void
  onUploadGroupLogo: (file: File | undefined) => void
  onSelectTab: (botId: string, tabId: string) => Promise<void>
  onSetSessionHistoryOpen: Dispatch<SetStateAction<boolean>>
  onSetEditingTabId: (id: string | null) => void
  onSetEditingTabTitle: (title: string) => void
  onCommitRenameTab: () => Promise<void>
  onSetTabMenu: (menu: { botId: string; tabId: string; x: number; y: number } | null) => void
  onCloseTab: (botId: string, tabId: string) => Promise<void>
  onCloseTabBatch: (botId: string, tabId: string, mode: 'left' | 'right' | 'others') => Promise<void>
  onToggleSplit: (botId: string) => Promise<void>
  onOpenNewTab: (
    botId: string,
    kind: DirectTabKind,
    targetPane?: 'primary' | 'secondary',
    overrides?: { title?: string; cwd?: string; branch?: string },
  ) => Promise<string>
}

export function ChatHeaderBar({
  conversation,
  directBotId,
  effectiveProjectId,
  people,
  activeHost,
  projectExecHost,
  proxy,
  modelsByEngine,
  activeStreams,
  remoteProxyBySession,
  currentBotTabs,
  primaryTab,
  secondaryTab,
  focusedTab,
  isSplit,
  focusedPane,
  streamingTabIds,
  activeGitCwd,
  defaultDirectoryCwd,
  gitChangeCount,
  showGitChanges,
  gitDiffOpen,
  gitGraphOpen,
  browserOpen,
  artifactsOpen,
  activeWebShareCount = 0,
  showMembers,
  sessionHistoryOpen,
  editingTabId,
  editingTabTitle,
  tabMenu,
  tabMenuRef,
  groupLogoInputRef,
  onToggleGitChanges,
  onToggleGitGraph,
  onToggleBrowser,
  onToggleArtifacts,
  onToggleMembers,
  onUploadGroupLogo,
  onSelectTab,
  onSetSessionHistoryOpen,
  onSetEditingTabId,
  onSetEditingTabTitle,
  onCommitRenameTab,
  onSetTabMenu,
  onCloseTab,
  onCloseTabBatch,
  onToggleSplit,
  onOpenNewTab,
}: ChatHeaderBarProps) {
  const renderDirectHeaderMeta = () => {
    const headerTab = isSplit && focusedPane === 'secondary' ? secondaryTab : primaryTab
    const headerBot = people[conversation.members[1]]
    const headerEngine = headerTab?.engine ?? headerBot?.engine ?? 'pi'
    const headerModel = headerTab?.model !== undefined ? headerTab.model : headerBot?.model
    const isAiChat = headerTab?.kind === 'chat'
    const isRemote = projectExecHost.kind === 'remote'
    const localProxyConfigured = !isRemote && proxy.enabled && Boolean(proxy.url.trim())
    const remoteProxyUrl = isRemote ? projectExecHost.agentProxyUrl : undefined
    const proxySessionKey = headerTab ? `${projectExecHost.id}:${effectiveProjectId}:${headerTab.id}` : ''
    const appliedProxyUrl = isRemote ? remoteProxyBySession[proxySessionKey]?.url : undefined
    let proxyStatus = '未启用'
    let proxyDescription = '本机代理设置未启用。'
    if (appliedProxyUrl && (activeStreams[proxySessionKey] || appliedProxyUrl === remoteProxyUrl)) {
      const turn = activeStreams[proxySessionKey] ? '本轮' : '上轮'
      proxyStatus = '已传入'
      proxyDescription = `${turn}使用的 Agent 已收到代理配置 ${appliedProxyUrl}。${appliedProxyUrl !== remoteProxyUrl ? '最新配置将在下次发送时使用。' : ''}`
    } else if (remoteProxyUrl) {
      proxyStatus = '已配置'
      proxyDescription = `下次发送时将向远程 Agent 传入 ${remoteProxyUrl}。`
    } else if (isRemote) {
      proxyStatus = projectExecHost.remoteNoProxy ? '仅配置绕过列表' : '远程未配置'
      proxyDescription = projectExecHost.remoteNoProxy
        ? '代理地址沿用远端环境；下次发送时将使用此主机配置的 NO_PROXY。'
        : 'Bot Chat 未为此主机指定代理，Agent 沿用远端环境。可在「远程主机 → 编辑 → 远程代理」中配置。'
    } else if (localProxyConfigured) {
      proxyStatus = '已配置'
      proxyDescription = '本机代理设置已启用。已运行的 Agent 需重启才能读取新配置。'
    }
    const hasProxy = localProxyConfigured || Boolean(remoteProxyUrl || appliedProxyUrl)
    return (
      <>
        <span className="chat-header-summary">
          {displayModel(headerEngine, headerModel, modelsByEngine[headerEngine])} · {currentBotTabs.length} 个聊天
          {!isAiChat && activeHost.status !== 'connected' ? ' · 主机未连接' : ''}
        </span>
        {isAiChat && (
          <>
            <span className="chat-header-host" title={`执行主机：${projectExecHost.name}`}>
              {isRemote ? <Server size={12} aria-hidden="true" /> : <Laptop size={12} aria-hidden="true" />}
              <span>
                {projectExecHost.name}
                {isRemote && projectExecHost.status !== 'connected' ? ' · 未连接' : ''}
              </span>
            </span>
            <Tooltip content={`代理：${proxyStatus}`} description={proxyDescription} side="bottom">
              <span className={`chat-header-proxy${hasProxy ? ' is-configured' : ''}`} tabIndex={0}>
                <Plug size={11} aria-hidden="true" />
                <span>代理：{proxyStatus}</span>
              </span>
            </Tooltip>
          </>
        )}
      </>
    )
  }

  return (
    <>
      <header className="chat-header">
        <div className="header-avatar">
          {conversation.kind === 'group' ? (
            <GroupAvatar group={conversation} />
          ) : (
            <Avatar id={conversation.members[1]} />
          )}
        </div>
        <div className="header-details">
          <h1>{conversation.name}</h1>
          <span>{conversation.kind === 'group' ? conversation.subtitle : renderDirectHeaderMeta()}</span>
        </div>
        <div className="header-actions">
          {conversation.kind !== 'group' && (
            <>
              <Tooltip content={gitChangeCount > 0 ? `变更与文件 (${gitChangeCount})` : '变更与文件'}>
                <button
                  type="button"
                  className={`icon-btn git-header-btn ${(showGitChanges || gitDiffOpen) && !gitGraphOpen ? 'selected-tool' : ''}`}
                  aria-label={gitChangeCount > 0 ? `变更与文件 (${gitChangeCount})` : '变更与文件'}
                  aria-pressed={showGitChanges && !gitGraphOpen}
                  onClick={onToggleGitChanges}
                >
                  <FileDiff size={17} />
                  {gitChangeCount > 0 && (
                    <span className="git-header-badge">{gitChangeCount > 99 ? '99+' : gitChangeCount}</span>
                  )}
                </button>
              </Tooltip>
              {activeGitCwd && (
                <Tooltip content={gitGraphOpen ? '收起 Git 提交图' : '打开 Git 提交图'}>
                  <button
                    type="button"
                    className={gitGraphOpen ? 'icon-btn selected-tool' : 'icon-btn'}
                    aria-label={gitGraphOpen ? '收起 Git 提交图' : '打开 Git 提交图'}
                    aria-pressed={gitGraphOpen}
                    onClick={onToggleGitGraph}
                  >
                    <GitGraph size={17} />
                  </button>
                </Tooltip>
              )}
            </>
          )}
          {onToggleArtifacts && (
            <Tooltip
              content={
                activeWebShareCount > 0
                  ? `${artifactsOpen ? '收起产物面板' : '打开产物面板'}（当前有 ${activeWebShareCount} 个外链运行中）`
                  : artifactsOpen
                    ? '收起产物面板'
                    : '打开产物面板'
              }
            >
              <button
                type="button"
                className={`${artifactsOpen ? 'icon-btn selected-tool' : 'icon-btn'} has-status-dot`}
                aria-label={
                  activeWebShareCount > 0
                    ? `产物工作区，当前有 ${activeWebShareCount} 个外链运行中`
                    : artifactsOpen
                      ? '收起产物工作区'
                      : '打开产物工作区'
                }
                aria-pressed={Boolean(artifactsOpen)}
                onClick={onToggleArtifacts}
              >
                <Layers size={18} />
                {activeWebShareCount > 0 && <span className="web-share-header-dot" aria-hidden="true" />}
              </button>
            </Tooltip>
          )}
          <Tooltip content={browserOpen ? '收起内置浏览器预览' : '打开内置浏览器预览'}>
            <button
              type="button"
              className={browserOpen ? 'icon-btn selected-tool' : 'icon-btn'}
              aria-label={browserOpen ? '收起内置浏览器预览' : '打开内置浏览器预览'}
              aria-pressed={browserOpen}
              onClick={onToggleBrowser}
            >
              <Globe size={18} />
            </button>
          </Tooltip>
          {conversation.kind === 'direct' && directBotId ? (
            <Tooltip content="Bot 详情">
              <button
                className={showMembers ? 'icon-btn selected-tool' : 'icon-btn'}
                aria-label="Bot 详情"
                onClick={onToggleMembers}
              >
                <Settings2 size={19} />
              </button>
            </Tooltip>
          ) : (
            <Tooltip content="群详情与设置">
              <button
                className={showMembers ? 'icon-btn selected-tool' : 'icon-btn'}
                aria-label="群详情与设置"
                onClick={onToggleMembers}
              >
                <Users size={19} />
              </button>
            </Tooltip>
          )}
          <input
            ref={groupLogoInputRef}
            className="visually-hidden"
            aria-label="上传群 Logo"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => {
              onUploadGroupLogo(e.target.files?.[0])
              e.target.value = ''
            }}
          />
        </div>
      </header>

      {conversation.kind === 'direct' && directBotId && (
        <div className="direct-tabbar" role="tablist" aria-label="Bot 聊天标签页">
          <DirectTabList
            tabs={currentBotTabs}
            primaryTabId={primaryTab?.id}
            secondaryTabId={secondaryTab?.id}
            isSplit={isSplit}
            focusedPane={focusedPane}
            streamingTabIds={streamingTabIds}
            editingTabId={editingTabId}
            editingTabTitle={editingTabTitle}
            onSelectTab={(tabId) => {
              onSetSessionHistoryOpen(false)
              void onSelectTab(directBotId, tabId)
            }}
            onStartRename={(tab) => {
              onSetEditingTabId(tab.id)
              onSetEditingTabTitle(tab.title)
            }}
            onChangeEditingTitle={onSetEditingTabTitle}
            onCommitRename={() => void onCommitRenameTab()}
            onCancelRename={() => onSetEditingTabId(null)}
            onContextMenu={(tabId, x, y) => {
              onSetTabMenu({ botId: directBotId, tabId, x, y })
            }}
            onCloseTab={(tabId) => void onCloseTab(directBotId, tabId)}
            onReorderTabs={(tabIds) => {
              void useWorkspaceStore
                .getState()
                .reorderTabs(effectiveProjectId, directBotId, tabIds)
                .catch((err) => {
                  console.warn('reorderTabs failed', err)
                })
            }}
          />
          <div className="direct-tab-actions">
            <Tooltip content="查看与搜索历史聊天">
              <Button
                variant="secondary"
                size="md"
                className={`tab-history-btn ${sessionHistoryOpen ? 'active' : ''}`}
                aria-label="历史聊天"
                aria-pressed={sessionHistoryOpen}
                leadingIcon={<History size={14} />}
                onClick={() => onSetSessionHistoryOpen((v) => !v)}
              >
                <span>历史</span>
              </Button>
            </Tooltip>
            {currentBotTabs.length > 1 && (
              <Tooltip content={isSplit ? '关闭分屏' : '分屏并排查看'}>
                <button
                  type="button"
                  className={isSplit ? 'icon-btn selected-tool' : 'icon-btn'}
                  aria-label={isSplit ? '关闭分屏' : '分屏并排查看'}
                  aria-pressed={isSplit}
                  onClick={() => void onToggleSplit(directBotId)}
                >
                  <Columns2 size={15} />
                </button>
              </Tooltip>
            )}
            <DropdownMenu.Root>
              <Tooltip content="新建 AI 聊天或 CLI 终端">
                <DropdownMenu.Trigger asChild>
                  <Button
                    variant="secondary"
                    size="md"
                    className="tab-add-btn"
                    aria-label="新建聊天"
                    leadingIcon={<Plus size={14} />}
                    trailingIcon={<ChevronDown size={12} />}
                  >
                    <span>新聊天</span>
                  </Button>
                </DropdownMenu.Trigger>
              </Tooltip>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="popup tab-add-popup" sideOffset={6} align="end">
                  <DropdownMenu.Item
                    className="popup-item popup-item-stack"
                    onSelect={() => void onOpenNewTab(directBotId, 'chat')}
                  >
                    <MessageCircle size={15} />
                    <span>
                      <strong>AI 聊天</strong>
                      <small>独立上下文 · 跟随 Bot 目录</small>
                    </span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    className="popup-item popup-item-stack"
                    onSelect={() => void onOpenNewTab(directBotId, 'terminal')}
                  >
                    <TerminalSquare size={15} />
                    <span>
                      <strong>CLI</strong>
                      <small>交互式终端 · 跟随 Bot 目录</small>
                    </span>
                  </DropdownMenu.Item>
                  {focusedTab?.cwd && activeGitCwd !== defaultDirectoryCwd && (
                    <>
                      <DropdownMenu.Separator className="popup-separator" />
                      {(['chat', 'terminal'] as const).map((kind) => (
                        <DropdownMenu.Item
                          key={kind}
                          className="popup-item"
                          title={activeGitCwd}
                          onSelect={() =>
                            void onOpenNewTab(directBotId, kind, undefined, {
                              cwd: activeGitCwd,
                              branch: focusedTab.branch,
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
      )}

      {tabMenu &&
        (() => {
          const menuIndex = currentBotTabs.findIndex((t) => t.id === tabMenu.tabId)
          if (menuIndex < 0) return null
          const menuTab = currentBotTabs[menuIndex]
          const leftCount = menuIndex
          const rightCount = currentBotTabs.length - menuIndex - 1
          const otherCount = currentBotTabs.length - 1
          const run = (mode: 'left' | 'right' | 'others') => {
            const target = tabMenu
            onSetTabMenu(null)
            void onCloseTabBatch(target.botId, target.tabId, mode)
          }
          return createPortal(
            <div
              ref={tabMenuRef}
              className="popup tab-context-menu"
              role="menu"
              aria-label="标签页操作"
              style={{
                left: Math.min(tabMenu.x + 2, Math.max(8, window.innerWidth - 196)),
                top: Math.min(tabMenu.y + 4, Math.max(8, window.innerHeight - 164)),
              }}
              onContextMenu={(e) => e.preventDefault()}
            >
              <button
                type="button"
                role="menuitem"
                className="popup-item tab-context-item"
                onClick={() => {
                  onSetTabMenu(null)
                  onSetEditingTabId(menuTab.id)
                  onSetEditingTabTitle(menuTab.title)
                }}
              >
                <Pencil size={14} />
                <span className="tab-context-label">重命名标签页</span>
              </button>
              <div className="popup-separator" />
              <button
                type="button"
                role="menuitem"
                className="popup-item tab-context-item"
                disabled={leftCount === 0}
                onClick={() => run('left')}
              >
                <ChevronsLeft size={14} />
                <span className="tab-context-label">关闭左侧标签页</span>
                <span className={`tab-context-count ${leftCount === 0 ? 'is-zero' : ''}`}>{leftCount}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="popup-item tab-context-item"
                disabled={rightCount === 0}
                onClick={() => run('right')}
              >
                <ChevronsRight size={14} />
                <span className="tab-context-label">关闭右侧标签页</span>
                <span className={`tab-context-count ${rightCount === 0 ? 'is-zero' : ''}`}>{rightCount}</span>
              </button>
              <div className="popup-separator" />
              <button
                type="button"
                role="menuitem"
                className={`popup-item tab-context-item ${otherCount > 0 ? 'is-danger' : ''}`}
                disabled={otherCount === 0}
                onClick={() => run('others')}
              >
                <X size={14} />
                <span className="tab-context-label">关闭其他标签页</span>
                <span className={`tab-context-count ${otherCount === 0 ? 'is-zero' : ''}`}>{otherCount}</span>
              </button>
            </div>,
            document.body,
          )
        })()}
    </>
  )
}
