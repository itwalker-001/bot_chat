import {
  ChevronRight,
  Code2,
  FileText,
  GitCommitHorizontal,
  Paperclip,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import type {
  ArtifactRef,
  Conversation,
  DirectTab,
  GroupDraft,
  HostConfig,
  Message,
  Person,
  Project,
} from '../../shared/types'
import { ActivityWave, Avatar, AvatarChoices, GroupAvatar, accessories } from './Avatars'
import { BotProfileTextField } from './BotProfileTextField'
import type { ConfirmDialogState } from './BotSkillsDialog'
import { BotWorkingDirField } from './BotWorkingDirField'
import { BotDirectoryStatus } from './BotDirectoryStatus'
import { formatToolPolicySummary } from './ToolPolicyDialog'
import { Tooltip } from './Tooltip'

export interface DetailsSidebarProps {
  botTabs: DirectTab[]
  focusedTab?: DirectTab
  onFollowBot: (tab: DirectTab) => Promise<void>
  conversation: Conversation | undefined
  showMembers: boolean
  onClose: () => void
  visibleMessages: Message[]
  people: Record<string, Person>
  activeHost: HostConfig
  activeProject: Project | undefined
  projectExecHost: HostConfig | undefined
  activeBotId: string
  activeStreams: Record<string, { conversationId: string; botId: string }>
  pinnedArtifacts: Record<string, ArtifactRef[]>
  soul: Record<string, string>
  memory: Record<string, string>
  botSkillsCount: number
  botDetailTab: 'info' | 'appearance'
  onBotDetailTabChange: (tab: 'info' | 'appearance') => void
  logoError: string
  onReadLogo: (file: File | undefined, onRead: (value: string) => void) => void
  onPickLocalDir: () => Promise<string | null>
  onOpenGroupSettings: (draft: GroupDraft) => void
  onStartDirect: (botId: string) => Promise<void>
  onPinArtifact: (conversationId: string, artifact: ArtifactRef) => void
  onUnpinArtifact: (conversationId: string, artifactId: string) => void
  onDeleteArtifact: (artifactId: string) => Promise<void>
  onUpdateBot: (botId: string, patch: Partial<Person>) => Promise<void>
  onDeleteBot: () => void
  onOpenDocModal: (kind: 'soul' | 'memory') => void
  onOpenSkillsModal: (botId: string) => void
  onOpenToolPolicyModal: () => void
  onRequestConfirm: (dialog: ConfirmDialogState) => void
}

export function DetailsSidebar({
  botTabs,
  focusedTab,
  onFollowBot,
  conversation,
  showMembers,
  onClose,
  visibleMessages,
  people,
  activeHost,
  activeProject,
  projectExecHost,
  activeBotId,
  activeStreams,
  pinnedArtifacts,
  soul,
  memory,
  botSkillsCount,
  botDetailTab,
  onBotDetailTabChange,
  logoError,
  onReadLogo,
  onPickLocalDir,
  onOpenGroupSettings,
  onStartDirect,
  onPinArtifact,
  onUnpinArtifact,
  onDeleteArtifact,
  onUpdateBot,
  onDeleteBot,
  onOpenDocModal,
  onOpenSkillsModal,
  onOpenToolPolicyModal,
  onRequestConfirm,
}: DetailsSidebarProps) {
  if (!showMembers || !conversation) return null

  if (conversation.kind === 'group') {
    const groupArtifacts = visibleMessages.flatMap((m) => m.artifacts ?? [])
    return (
      <aside className="details group-details">
        <div className="details-header">
          <span>群详情</span>
          <Tooltip content="关闭详情"><button className="icon-btn"  onClick={onClose}>
            <X size={17} />
          </button></Tooltip>
        </div>
        <div className="details-scroll">
          <div className="group-identity">
            <GroupAvatar group={conversation} />
            <div className="group-identity-meta">
              <strong>{conversation.name}</strong>
              <span>{conversation.subtitle}</span>
            </div>
            <button
              type="button"
              className="group-edit-pill"
              onClick={() =>
                onOpenGroupSettings({
                  name: conversation.name,
                  logo: conversation.logo ?? '',
                  members: [...conversation.members],
                })
              }
            >
              管理
            </button>
          </div>
          <div className="detail-group">
            <div className="detail-label">
              <span>协作成员 · {conversation.members.length}</span>
            </div>
            <div className="group-member-feed">
              {conversation.members.map((id) => {
                const p = people[id]
                const isMe = id === 'me'
                const isStreaming =
                  !isMe &&
                  Object.values(activeStreams).some(
                    (s) => s.conversationId === conversation.id && s.botId === id,
                  )
                const content = (
                  <>
                    <Avatar id={id} size="small" />
                    <div className="group-member-info">
                      <span className="group-member-name-row">
                        <strong>{p?.name ?? (isMe ? '我' : '已移除')}</strong>
                      </span>
                      <small>
                        {isMe
                          ? activeHost.kind === 'remote'
                            ? activeHost.address
                            : '本地主机'
                          : (p?.role ?? '')}
                      </small>
                    </div>
                    {isStreaming && <ActivityWave size={11} className="member-stream-wave" />}
                    {isMe && <span className="member-tag-host">主机</span>}
                  </>
                )
                return isMe ? (
                  <div className="group-member-card is-self" key={id}>
                    {content}
                  </div>
                ) : (
                  <Tooltip key={id} content={`进入 ${p?.name ?? 'Bot'} 私聊`}><button
                    type="button"
                    className={`group-member-card ${isStreaming ? 'is-streaming' : ''}`}
                    onClick={() => void onStartDirect(id)}
                  >
                    {content}
                  </button></Tooltip>
                )
              })}
            </div>
          </div>
          <div className="detail-group">
            <div className="detail-label">
              <span>群产物 · {groupArtifacts.length}</span>
            </div>
            {groupArtifacts.length > 0 ? (
              <div className="group-artifact-feed">
                {groupArtifacts.map((art) => {
                  const isPinned = (pinnedArtifacts[conversation.id] ?? []).some((a) => a.id === art.id)
                  return (
                    <div className={`group-artifact-row ${isPinned ? 'pinned' : ''}`} key={art.id}>
                      <Tooltip content={isPinned ? '点击取消引用' : '点击附加到输入框以引用交接'}><button
                        type="button"
                        className="group-artifact-select"
                        onClick={() =>
                          isPinned
                            ? onUnpinArtifact(conversation.id, art.id)
                            : onPinArtifact(conversation.id, art)
                        }
                      >
                        <span className={`artifact-icon kind-${art.kind}`}>
                          {art.kind === 'commit' || art.kind === 'worktree' ? (
                            <GitCommitHorizontal size={13} />
                          ) : (
                            <FileText size={13} />
                          )}
                        </span>
                        <span className="group-artifact-meta">
                          <strong>{art.title}</strong>
                          <small>{art.ref}</small>
                        </span>
                        {isPinned && <span className="group-artifact-pinned-tag">已引用</span>}
                      </button></Tooltip>
                      <div className="group-artifact-actions">
                        <Tooltip content={isPinned ? '取消引用' : '引用到输入框'}><button
                          type="button"
                          className={`group-artifact-action-btn ${isPinned ? 'is-active' : ''}`}
                          aria-label={isPinned ? '取消引用' : '引用到输入框'}
                          onClick={() =>
                            isPinned
                              ? onUnpinArtifact(conversation.id, art.id)
                              : onPinArtifact(conversation.id, art)
                          }
                        >
                          <Paperclip size={12} />
                        </button></Tooltip>
                        <Tooltip content={`移除群产物「${art.title}」`}><button
                          type="button"
                          className="group-artifact-action-btn is-danger"
                          aria-label={`移除群产物 ${art.title}`}
                          onClick={() => {
                            onRequestConfirm({
                              title: `移除群产物「${art.title}」？`,
                              description: '移除后该产物将从当前群产物列表中清除，不影响底层代码或文件。',
                              confirmLabel: '确认移除',
                              onConfirm: async () => {
                                onUnpinArtifact(conversation.id, art.id)
                                await onDeleteArtifact(art.id)
                              },
                            })
                          }}
                        >
                          <Trash2 size={12} />
                        </button></Tooltip>
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <p className="detail-empty-hint">Bot 产出的文档或 Git commit 将汇总于此，便于一键引用交接。</p>
            )}
          </div>
        </div>
      </aside>
    )
  }

  const activeBot = people[activeBotId]
  if (!activeBot) return null

  return (
    <aside className="details bot-details">
      <div className="details-header">
        <span>Bot 详情</span>
        <Tooltip content="关闭详情"><button className="icon-btn"  onClick={onClose}>
          <X size={17} />
        </button></Tooltip>
      </div>
      <div className="bot-identity">
        <Avatar id={activeBotId} />
        <div>
          <strong>{activeBot.name}</strong>
          <span>{activeBot.role}</span>
        </div>
        <Tooltip content="删除 Bot"><button
          type="button"
          className="icon-btn bot-delete-btn"
          aria-label="删除 Bot"
          onClick={onDeleteBot}
        >
          <Trash2 size={16} />
        </button></Tooltip>
      </div>
      <div className="bot-detail-tabs" role="tablist" aria-label="Bot 详情视图">
        <button
          role="tab"
          aria-selected={botDetailTab === 'info'}
          className={botDetailTab === 'info' ? 'tab-active' : ''}
          onClick={() => onBotDetailTabChange('info')}
        >
          资料
        </button>
        <button
          role="tab"
          aria-selected={botDetailTab === 'appearance'}
          className={botDetailTab === 'appearance' ? 'tab-active' : ''}
          onClick={() => onBotDetailTabChange('appearance')}
        >
          外观
        </button>
      </div>
      <div className="settings-content">
        {botDetailTab === 'appearance' && (
          <section className="settings-appearance">
            <div className="field-label">头像</div>
            <div className="logo-picker">
              <Avatar id={activeBotId} />
              <label className="button-secondary upload-button">
                <Upload size={15} /> 上传图片
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => {
                    onReadLogo(e.target.files?.[0], (logo) => void onUpdateBot(activeBotId, { logo }))
                    e.target.value = ''
                  }}
                />
              </label>
              {activeBot.logo && (
                <button
                  className="text-button"
                  onClick={() =>
                    void onUpdateBot(activeBotId, {
                      logo: '',
                      avatarSeed: activeBot.avatarSeed ?? activeBotId,
                    })
                  }
                >
                  移除图片
                </button>
              )}
            </div>
            <AvatarChoices
              selected={activeBot.logo ? undefined : activeBot.avatarSeed ?? activeBotId}
              onSelect={(seed) => void onUpdateBot(activeBotId, { avatarSeed: seed, logo: '' })}
            />
            {logoError && <p className="logo-error">{logoError}</p>}
            <div className="field-label">配饰</div>
            <div className="accessory-list">
              {accessories.map((item) => (
                <Tooltip key={item.id} content={item.label}><button
                  type="button"
                  aria-label={item.label}
                  aria-pressed={(activeBot.accessory ?? 'none') === item.id}
                  className={
                    'accessory-option ' +
                    (item.id === (activeBot.accessory ?? 'none') ? 'chosen-accessory' : '')
                  }
                  onClick={() => void onUpdateBot(activeBotId, { accessory: item.id })}
                >
                  {item.icon ? <item.icon size={19} strokeWidth={2.2} /> : <X size={16} />}
                </button></Tooltip>
              ))}
            </div>
          </section>
        )}
        {botDetailTab === 'info' && (
          <section className="settings-info">
            <div className="bot-fields">
              <BotProfileTextField
                key={`${activeBotId}-name`}
                id="bot-edit-name"
                label="名称"
                value={activeBot.name}
                onCommit={(name) => onUpdateBot(activeBotId, { name })}
              />
              <BotProfileTextField
                key={`${activeBotId}-role`}
                id="bot-edit-role"
                label="职责"
                value={activeBot.role}
                onCommit={(role) => onUpdateBot(activeBotId, { role })}
              />
            </div>
            <BotWorkingDirField
              key={`${activeBotId}-cwd`}
              id="bot-edit-cwd"
              value={activeBot.cwd ?? ''}
              projectRootPath={activeProject?.rootPath}
              host={projectExecHost}
              onPickLocalDir={onPickLocalDir}
              onCommit={(cwd) => onUpdateBot(activeBotId, { cwd })}
            />
            <BotDirectoryStatus
              key={activeBotId}
              host={projectExecHost}
              cwd={activeBot.cwd?.trim() || activeProject?.rootPath?.trim() || '~'}
              tabs={botTabs}
              focusedTab={focusedTab}
              onFollowBot={onFollowBot}
            />
            <div className="feature-field-title">
              <span>角色与记忆</span>
            </div>
            <div className="runtime-list bot-doc-list">
              <button
                type="button"
                className="runtime-row"
                onClick={() => onOpenDocModal('soul')}
              >
                <span className="runtime-mark">
                  <FileText size={16} />
                </span>
                <span className="runtime-row-text">
                  <strong>SOUL.md</strong>
                  <small>
                    {(soul[activeBotId] ?? '').trim().split('\n')[0]?.replace(/^#+\s*/, '') || '角色设定 · 暂无内容'}
                  </small>
                </span>
                <ChevronRight size={16} />
              </button>
              <button
                type="button"
                className="runtime-row"
                onClick={() => onOpenDocModal('memory')}
              >
                <span className="runtime-mark model-mark">
                  <Sparkles size={16} />
                </span>
                <span className="runtime-row-text">
                  <strong>MEMORY.md</strong>
                  <small>
                    {(memory[activeBotId] ?? '').trim()
                      ? `已记录 ${(memory[activeBotId] ?? '').trim().split('\n').filter((l) => l.trim()).length} 条 · ${(memory[activeBotId] ?? '').trim().split('\n')[0]?.replace(/^[-*#]+\s*/, '')}`
                      : '长期记忆 · 暂无内容'}
                  </small>
                </span>
                <ChevronRight size={16} />
              </button>
            </div>
            <div className="feature-field-title">
              <span>能力与权限</span>
            </div>
            <div className="runtime-list bot-doc-list">
              <button
                type="button"
                className="runtime-row"
                onClick={() => onOpenSkillsModal(activeBotId)}
              >
                <span className="runtime-mark skills-mark">
                  <Code2 size={16} />
                </span>
                <span className="runtime-row-text">
                  <strong>Skills</strong>
                  <small>
                    {botSkillsCount > 0 ? `已安装 ${botSkillsCount} 个专属技能` : '未安装 · 点击管理 Bot 专属技能'}
                  </small>
                </span>
                <ChevronRight size={16} />
              </button>
              <button
                type="button"
                className="runtime-row"
                onClick={onOpenToolPolicyModal}
              >
                <span className="runtime-mark tools-mark">
                  <ShieldCheck size={16} />
                </span>
                <span className="runtime-row-text">
                  <strong>Tools 权限</strong>
                  <small>{formatToolPolicySummary(activeBot.toolPolicy)}</small>
                </span>
                <ChevronRight size={16} />
              </button>
            </div>
          </section>
        )}
      </div>
    </aside>
  )
}
