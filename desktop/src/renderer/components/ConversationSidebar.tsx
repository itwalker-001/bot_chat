import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Bot, Copy, FileText, Layers, Plus, Search, Settings2, Users, X } from 'lucide-react'
import { isProjectAssistantId, type Conversation, type HostConfig, type Message, type Project } from '../../shared/types'
import type { ConvMessageSummary } from '../store/message-buckets'
import { ActivityWave, Avatar, GroupAvatar } from './Avatars'
import { Tooltip } from './Tooltip'

function ConversationItem({
  c,
  active,
  streaming,
  last,
  lastTime,
  onClick,
}: {
  c: Conversation
  active: boolean
  streaming?: boolean
  last?: Message
  lastTime?: string
  onClick: () => void
}) {
  return (
    <button className={`conversation-item ${active ? 'selected' : ''} ${streaming ? 'is-streaming' : ''}`} onClick={onClick}>
      <span className="item-avatar">
        {c.kind === 'group' ? <GroupAvatar group={c} /> : <Avatar id={c.members[1]} />}
      </span>
      <span className="item-content">
        <span className="item-top">
          <strong className="item-name-row">
            <span className="item-name-text">{c.name}</span>
            {c.kind === 'direct' && c.members[1] && isProjectAssistantId(c.members[1]) && (
              <span className="scope-pill is-global">默认</span>
            )}
          </strong>
          <small>{lastTime ?? last?.time ?? ''}</small>
        </span>
        <span className="item-bottom">
          <span>{last ? (last.sender === 'me' ? '我: ' : '') + last.text : c.subtitle}</span>
          {streaming ? <ActivityWave size={12} className="item-stream-wave" /> : Boolean(c.unread) && <b>{c.unread}</b>}
        </span>
      </span>
    </button>
  )
}

export interface ConversationSidebarProps {
  activeProject: Project | undefined
  hosts: HostConfig[]
  query: string
  onQueryChange: (value: string) => void
  filteredConversations: Conversation[]
  activeConversationId: string | undefined
  streamingConvIds: Set<string>
  lastMessageSummaryByConv: Record<string, ConvMessageSummary>
  onSelectConversation: (id: string) => void
  onOpenProjectSettings: () => void
  onOpenProjectMemory: () => void
  onOpenProjectArtifacts: () => void
  artifactsCount?: number
  onOpenCreateGroup: () => void
  onOpenCreateBot: () => void
}

export function ConversationSidebar({
  activeProject,
  hosts,
  query,
  onQueryChange,
  filteredConversations,
  activeConversationId,
  streamingConvIds,
  lastMessageSummaryByConv,
  onSelectConversation,
  onOpenProjectSettings,
  onOpenProjectMemory,
  onOpenProjectArtifacts,
  artifactsCount = 0,
  onOpenCreateGroup,
  onOpenCreateBot,
}: ConversationSidebarProps) {
  const groupConvs = filteredConversations.filter((c) => c.kind === 'group')
  const directConvs = filteredConversations.filter((c) => c.kind === 'direct')
  const pHost = hosts.find((h) => h.id === (activeProject?.hostId ?? 'local'))

  const pathTitle =
    activeProject?.kind === 'general'
      ? 'Bot 库'
      : pHost?.kind === 'remote'
        ? `${pHost.name} (${pHost.address}) · ${activeProject?.rootPath || '~'}`
        : activeProject?.rootPath || '未绑定项目目录'

  return (
    <aside className="sidebar">
      <div className="sidebar-top">
        <div className="section-title">
          <div className="project-header-meta">
            <Tooltip content={activeProject?.name ?? 'Bot Chat'}>
              <span className="app-name">{activeProject?.name ?? 'Bot Chat'}</span>
            </Tooltip>
            <Tooltip content={pathTitle}><span className="app-caption project-path-caption" >
              {activeProject?.kind === 'general' ? (
                'Bot 库'
              ) : pHost?.kind === 'remote' ? (
                <span className="project-remote-caption">
                  <span className={`host-live-dot ${pHost.status}`} />
                  {pHost.name}:{activeProject?.rootPath || '~'}
                </span>
              ) : (
                activeProject?.rootPath || '未绑定项目目录'
              )}
            </span></Tooltip>
          </div>
          <div className="sidebar-top-actions">
            {activeProject?.kind === 'project' && (
              <Tooltip content="项目设置、从模板复制 Bot 与项目共享记忆"><button
                type="button"
                className="icon-btn"
                aria-label="项目设置"
                onClick={onOpenProjectSettings}
              >
                <Settings2 size={17} />
              </button></Tooltip>
            )}
            <DropdownMenu.Root>
              <Tooltip content="新建聊天或 Bot">
                <DropdownMenu.Trigger asChild>
                  <button className="icon-btn" aria-label="新建聊天">
                    <Plus size={19} />
                  </button>
                </DropdownMenu.Trigger>
              </Tooltip>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="popup" sideOffset={6} align="end">
                  <DropdownMenu.Item className="popup-item" onSelect={onOpenCreateGroup}>
                    <Users size={16} /> 新建群聊
                  </DropdownMenu.Item>
                  {activeProject?.kind === 'project' && (
                    <DropdownMenu.Item className="popup-item" onSelect={onOpenProjectSettings}>
                      <Copy size={16} /> 从模板复制 Bot
                    </DropdownMenu.Item>
                  )}
                  <DropdownMenu.Separator className="popup-separator" />
                  <DropdownMenu.Item className="popup-item" onSelect={onOpenCreateBot}>
                    <Bot size={16} /> 创建 Bot
                  </DropdownMenu.Item>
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
            aria-label="搜索聊天"
            placeholder={`在「${activeProject?.name ?? '项目'}」内搜索`}
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
          />
          {query && (
            <Tooltip content="清除搜索"><button  onClick={() => onQueryChange('')}>
              <X size={14} />
            </button></Tooltip>
          )}
        </div>
      </div>

      <div className="conversation-list">
        {groupConvs.length > 0 && (
          <>
            <div className="list-heading">
              项目群聊 <span>{groupConvs.length}</span>
            </div>
            {groupConvs.map((c) => {
              const summary = lastMessageSummaryByConv[c.id]
              return (
                <ConversationItem
                  key={c.id}
                  c={c}
                  active={activeConversationId === c.id}
                  streaming={streamingConvIds.has(c.id)}
                  onClick={() => onSelectConversation(c.id)}
                  last={summary?.preview}
                  lastTime={summary?.time}
                />
              )
            })}
          </>
        )}
        <div className={`list-heading ${groupConvs.length > 0 ? 'space-top' : ''}`}>
          {activeProject?.kind === 'general' ? 'Bot 库' : '项目 Bot 团队'} <span>{directConvs.length}</span>
        </div>
        {directConvs.map((c) => {
          const summary = lastMessageSummaryByConv[c.id]
          return (
            <ConversationItem
              key={c.id}
              c={c}
              active={activeConversationId === c.id}
              streaming={streamingConvIds.has(c.id)}
              onClick={() => onSelectConversation(c.id)}
              last={summary?.preview}
              lastTime={summary?.time}
            />
          )
        })}
        {!filteredConversations.length && <p className="empty-search">当前空间没有匹配的聊天</p>}
      </div>
    </aside>
  )
}
