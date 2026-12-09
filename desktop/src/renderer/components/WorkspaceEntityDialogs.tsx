import type { Dispatch, RefObject, SetStateAction } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowRight, Check, Plus, Upload, X } from 'lucide-react'
import type { ModelOption } from '../../shared/events'
import type {
  Accessory,
  Conversation,
  EngineId,
  GroupDraft,
  HostConfig,
  Person,
  Project,
} from '../../shared/types'
import { Avatar, AvatarChoices, GeneratedAvatar, GroupAvatar, accessories } from './Avatars'
import { BotWorkingDirField } from './BotWorkingDirField'
import { ModelFields } from './ModelFields'
import { Tooltip } from './Tooltip'

export interface WorkspaceEntityDialogsProps {
  people: Record<string, Person>
  activeHost: HostConfig
  activeProject: Project | undefined
  effectiveProjectId: string
  projectExecHost: HostConfig | undefined
  projectBotIds: string[]
  projectBotIdSet: Set<string>
  conversation: Conversation | undefined
  availableEngines: EngineId[]
  modelsByEngine: Partial<Record<EngineId, ModelOption[]>>
  logoError: string
  onReadLogo: (file: File | undefined, onRead: (value: string) => void) => void
  onPickLocalDir: () => Promise<string | null>

  // Create Group
  createOpen: boolean
  onCreateOpenChange: (open: boolean) => void
  newName: string
  onNewNameChange: (value: string) => void
  newGroupLogo: string
  onNewGroupLogoChange: (value: string) => void
  newMembers: string[]
  setNewMembers: Dispatch<SetStateAction<string[]>>
  onCreateGroup: () => Promise<void>

  // Manage Group
  groupSettingsOpen: boolean
  onGroupSettingsOpenChange: (open: boolean) => void
  groupDraft: GroupDraft | null
  setGroupDraft: Dispatch<SetStateAction<GroupDraft | null>>
  groupLogoInputRef: RefObject<HTMLInputElement | null>
  onDeleteGroup: () => void
  onSaveGroupSettings: () => Promise<void>

  // Create Bot
  botOpen: boolean
  onBotOpenChange: (open: boolean) => void
  newBotName: string
  onNewBotNameChange: (value: string) => void
  newBotNameError: string
  newBotRole: string
  onNewBotRoleChange: (value: string) => void
  newBotCwd: string
  onNewBotCwdChange: (value: string) => void
  newBotEngine: EngineId
  onNewBotEngineChange: (engine: EngineId) => void
  newBotModel: string
  onNewBotModelChange: (model: string) => void
  newBotLogo: string
  onNewBotLogoChange: (value: string) => void
  newBotSeed: string
  onNewBotSeedChange: (value: string) => void
  newBotAccessory: Accessory
  onNewBotAccessoryChange: (value: Accessory) => void
  onCreateBot: () => Promise<void>

  // Direct Chat Picker
  directOpen: boolean
  onDirectOpenChange: (open: boolean) => void
  onStartDirect: (botId: string) => Promise<void>
}

export function WorkspaceEntityDialogs({
  people,
  activeHost,
  activeProject,
  effectiveProjectId,
  projectExecHost,
  projectBotIds,
  projectBotIdSet,
  conversation,
  availableEngines,
  modelsByEngine,
  logoError,
  onReadLogo,
  onPickLocalDir,
  createOpen,
  onCreateOpenChange,
  newName,
  onNewNameChange,
  newGroupLogo,
  onNewGroupLogoChange,
  newMembers,
  setNewMembers,
  onCreateGroup,
  groupSettingsOpen,
  onGroupSettingsOpenChange,
  groupDraft,
  setGroupDraft,
  groupLogoInputRef,
  onDeleteGroup,
  onSaveGroupSettings,
  botOpen,
  onBotOpenChange,
  newBotName,
  onNewBotNameChange,
  newBotNameError,
  newBotRole,
  onNewBotRoleChange,
  newBotCwd,
  onNewBotCwdChange,
  newBotEngine,
  onNewBotEngineChange,
  newBotModel,
  onNewBotModelChange,
  newBotLogo,
  onNewBotLogoChange,
  newBotSeed,
  onNewBotSeedChange,
  newBotAccessory,
  onNewBotAccessoryChange,
  onCreateBot,
  directOpen,
  onDirectOpenChange,
  onStartDirect,
}: WorkspaceEntityDialogsProps) {
  return (
    <>
      {/* Create Group Dialog */}
      <Dialog.Root open={createOpen} onOpenChange={onCreateOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog">
            <div className="dialog-head">
              <div>
                <Dialog.Title>新建群聊</Dialog.Title>
                <Dialog.Description>选择参与协作的 Bot 成员。</Dialog.Description>
              </div>
              <Dialog.Close className="icon-btn">
                <X size={18} />
              </Dialog.Close>
            </div>
            <label className="field-label" htmlFor="group-name">
              群名称
            </label>
            <input
              id="group-name"
              className="field-input"
              value={newName}
              placeholder="例如：新产品项目群"
              onChange={(e) => onNewNameChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void onCreateGroup()
              }}
            />
            <div className="field-label choose-label">群 Logo</div>
            <div className="logo-picker">
              <GroupAvatar group={{ id: '', name: newName, kind: 'group', subtitle: '', members: [], logo: newGroupLogo }} />
              <label className="button-secondary upload-button">
                <Upload size={15} /> 上传图片
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => {
                    onReadLogo(e.target.files?.[0], onNewGroupLogoChange)
                    e.target.value = ''
                  }}
                />
              </label>
              {newGroupLogo && (
                <button className="text-button" onClick={() => onNewGroupLogoChange('')}>
                  移除
                </button>
              )}
            </div>
            {logoError && <p className="logo-error">{logoError}</p>}
            <div className="field-label choose-label">
              选择 Bot <span>{newMembers.length} 已选择</span>
            </div>
            <div className="choose-members">
              {Object.values(people)
                .filter((p) => p.id !== 'me' && !p.id.startsWith('ga-') && projectBotIdSet.has(p.id))
                .map((p) => (
                  <button
                    key={p.id}
                    className={`choose-member ${newMembers.includes(p.id) ? 'chosen' : ''}`}
                    onClick={() =>
                      setNewMembers((ms) => (ms.includes(p.id) ? ms.filter((id) => id !== p.id) : [...ms, p.id]))
                    }
                  >
                    <Avatar id={p.id} />
                    <span>
                      <strong>{p.name}</strong>
                      <small>{p.role}</small>
                    </span>
                    <span className="check-square">{newMembers.includes(p.id) && <Check size={14} />}</span>
                  </button>
                ))}
            </div>
            <div className="dialog-actions">
              <Dialog.Close asChild>
                <button className="button-secondary">取消</button>
              </Dialog.Close>
              <button
                className="button-primary"
                disabled={!newName.trim() || !newMembers.length}
                onClick={() => void onCreateGroup()}
              >
                创建群聊 <ArrowRight size={16} />
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Manage Group Dialog */}
      <Dialog.Root open={groupSettingsOpen} onOpenChange={onGroupSettingsOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog group-settings-dialog">
            <div className="dialog-head group-settings-head">
              <div>
                <Dialog.Title>管理群聊</Dialog.Title>
                <Dialog.Description>编辑群信息与参与协作的 Bot 成员</Dialog.Description>
              </div>
              <Dialog.Close className="icon-btn" aria-label="关闭">
                <X size={18} />
              </Dialog.Close>
            </div>
            {groupDraft && conversation && (
              <>
                <div className="group-settings-identity">
                  <Tooltip content="更换群 Logo"><button
                    className="group-logo-edit"
                    type="button"
                    aria-label="更换群 Logo"
                    onClick={() => groupLogoInputRef.current?.click()}
                  >
                    <GroupAvatar group={{ ...conversation, logo: groupDraft.logo }} />
                    <span className="group-logo-edit-icon">
                      <Upload size={12} />
                    </span>
                  </button></Tooltip>
                  <div className="group-settings-name-col">
                    <label className="field-label" htmlFor="group-edit-name">
                      群名称
                    </label>
                    <input
                      id="group-edit-name"
                      className="field-input"
                      aria-label="群名称"
                      value={groupDraft.name}
                      maxLength={40}
                      onChange={(e) => setGroupDraft((d) => (d ? { ...d, name: e.target.value } : d))}
                    />
                    <div className="group-logo-options">
                      <button type="button" className="text-button" onClick={() => groupLogoInputRef.current?.click()}>
                        更换 Logo
                      </button>
                      {groupDraft.logo && (
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => setGroupDraft((d) => (d ? { ...d, logo: '' } : d))}
                        >
                          移除
                        </button>
                      )}
                    </div>
                  </div>
                </div>
                {logoError && <p className="logo-error group-settings-err">{logoError}</p>}
                <div className="group-settings-main">
                  <div className="group-settings-label">
                    <strong>协作成员</strong>
                    <span>已加入 {groupDraft.members.length - 1} 个 Bot</span>
                  </div>
                  <div className="group-member-list">
                    <div className="group-member-row is-host">
                      <Avatar id="me" size="small" />
                      <span>
                        <strong>{people.me?.name}</strong>
                        <small>当前主机 · {activeHost.name}</small>
                      </span>
                      <span className="member-tag-host">主机</span>
                    </div>
                    {Object.values(people)
                      .filter((p) => {
                        if (p.id === 'me') return false
                        if (p.id.startsWith('ga-')) return p.id === `ga-${conversation.id}`
                        return projectBotIdSet.has(p.id) || groupDraft.members.includes(p.id)
                      })
                      .map((p) => {
                        const inGroup = groupDraft.members.includes(p.id)
                        return (
                          <div
                            className={'group-member-row ' + (inGroup ? 'member-selected' : 'member-unselected')}
                            key={p.id}
                          >
                            <Avatar id={p.id} size="small" />
                            <span>
                              <strong>{p.name}</strong>
                              <small>{p.role}</small>
                            </span>
                            <button
                              type="button"
                              className={`member-action-btn ${inGroup ? 'is-remove' : 'is-add'}`}
                              onClick={() =>
                                setGroupDraft((d) =>
                                  d
                                    ? {
                                        ...d,
                                        members: d.members.includes(p.id)
                                          ? d.members.filter((m) => m !== p.id)
                                          : [...d.members, p.id],
                                      }
                                    : d,
                                )
                              }
                            >
                              {inGroup ? (
                                '移除'
                              ) : (
                                <>
                                  <Plus size={12} />
                                  加入
                                </>
                              )}
                            </button>
                          </div>
                        )
                      })}
                  </div>
                </div>
                <div className="group-settings-footer group-settings-footer-between">
                  <button type="button" className="button-danger" onClick={onDeleteGroup}>
                    解散群聊
                  </button>
                  {(() => {
                    const prevMembers = [...conversation.members].sort().join(',')
                    const nextMembers = [...groupDraft.members].sort().join(',')
                    const hasChanges =
                      groupDraft.name.trim() !== conversation.name ||
                      (groupDraft.logo || '') !== (conversation.logo || '') ||
                      prevMembers !== nextMembers
                    return (
                      <div className="group-settings-footer-actions">
                        <Dialog.Close asChild>
                          <button className="button-secondary">{hasChanges ? '取消' : '关闭'}</button>
                        </Dialog.Close>
                        {hasChanges && (
                          <button
                            className="button-primary"
                            disabled={!groupDraft.name.trim() || groupDraft.members.length < 2}
                            onClick={() => void onSaveGroupSettings()}
                          >
                            保存
                          </button>
                        )}
                      </div>
                    )
                  })()}
                </div>
              </>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Create Bot Dialog */}
      <Dialog.Root open={botOpen} onOpenChange={onBotOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog">
            <div className="dialog-head">
              <div>
                <Dialog.Title>{activeProject?.kind === 'general' ? '创建 Bot' : '创建 Bot'}</Dialog.Title>
                <Dialog.Description>
                  {activeProject?.kind === 'general'
                    ? '创建 Bot 到 Bot 库；新建项目时可复制一份到项目中独立使用。'
                    : '在当前项目中创建新的协作 Bot，创建后会自动初始化 SOUL.md 与 MEMORY.md。'}
                </Dialog.Description>
              </div>
              <Dialog.Close className="icon-btn">
                <X size={18} />
              </Dialog.Close>
            </div>
            <label className="field-label" htmlFor="new-bot-name">
              名称
            </label>
            <input
              className={`field-input ${newBotNameError ? 'is-invalid' : ''}`}
              id="new-bot-name"
              placeholder="例如：文档助手"
              value={newBotName}
              onChange={(e) => onNewBotNameChange(e.target.value)}
            />
            {newBotNameError && <p className="field-error">{newBotNameError}</p>}
            <label className="field-label choose-label" htmlFor="new-bot-role">
              职责
            </label>
            <input
              className="field-input"
              id="new-bot-role"
              placeholder="例如：维护项目文档"
              value={newBotRole}
              onChange={(e) => onNewBotRoleChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void onCreateBot()
              }}
            />
            <BotWorkingDirField
              id="new-bot-cwd"
              className="choose-label"
              value={newBotCwd}
              projectRootPath={activeProject?.rootPath}
              host={projectExecHost}
              onPickLocalDir={onPickLocalDir}
              onChange={onNewBotCwdChange}
              onSubmitEnter={() => void onCreateBot()}
            />
            <div className="feature-field-title choose-label">
              <span>运行配置</span>
            </div>
            <ModelFields
              key={`${effectiveProjectId}:${activeProject?.hostId ?? 'local'}`}
              prefix="new-bot"
              engine={newBotEngine}
              model={newBotModel}
              availableEngines={availableEngines}
              dynamicModels={modelsByEngine[newBotEngine]}
              onEngine={(engine) => {
                onNewBotEngineChange(engine)
                onNewBotModelChange('')
              }}
              onModel={onNewBotModelChange}
            />
            <div className="field-label choose-label">基础头像与配件</div>
            <div className="logo-picker">
              <span className="avatar-shell">
                {newBotLogo ? (
                  <img className="avatar-image" src={newBotLogo} alt="" />
                ) : (
                  <GeneratedAvatar preset={newBotSeed} />
                )}
                {(() => {
                  const Badge = accessories.find((a) => a.id === newBotAccessory)?.icon
                  return Badge ? (
                    <span className={`avatar-badge accessory-badge accessory-${newBotAccessory}`}>
                      <Badge size={13} strokeWidth={2.4} />
                    </span>
                  ) : null
                })()}
              </span>
              <label className="button-secondary upload-button">
                <Upload size={15} /> 上传图片
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => {
                    onReadLogo(e.target.files?.[0], onNewBotLogoChange)
                    e.target.value = ''
                  }}
                />
              </label>
              {newBotLogo && (
                <button className="text-button" onClick={() => onNewBotLogoChange('')}>
                  使用生成头像
                </button>
              )}
            </div>
            <AvatarChoices
              selected={newBotLogo ? undefined : newBotSeed}
              onSelect={(seed) => {
                onNewBotSeedChange(seed)
                onNewBotLogoChange('')
              }}
            />
            {logoError && <p className="logo-error">{logoError}</p>}
            <div className="accessory-list">
              {accessories.map((a) => (
                <Tooltip content={a.label}><button
                  key={a.id}
                  aria-label={a.label}
                  aria-pressed={newBotAccessory === a.id}
                  className={`accessory-option accessory-${a.id} ${newBotAccessory === a.id ? 'chosen-accessory' : ''}`}
                  onClick={() => onNewBotAccessoryChange(a.id)}
                >
                  {a.icon ? <a.icon size={19} strokeWidth={2.2} /> : <X size={16} />}
                </button></Tooltip>
              ))}
            </div>
            <div className="dialog-actions">
              <Dialog.Close asChild>
                <button className="button-secondary">取消</button>
              </Dialog.Close>
              <button
                className="button-primary"
                disabled={!newBotName.trim() || Boolean(newBotNameError)}
                onClick={() => void onCreateBot()}
              >
                创建并私聊 <ArrowRight size={16} />
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Direct Chat Picker Dialog */}
      <Dialog.Root open={directOpen} onOpenChange={onDirectOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog">
            <div className="dialog-head">
              <div>
                <Dialog.Title>发起私聊</Dialog.Title>
                <Dialog.Description>选择一个 Bot 开始聊天。</Dialog.Description>
              </div>
              <Dialog.Close className="icon-btn">
                <X size={18} />
              </Dialog.Close>
            </div>
            <div className="direct-list">
              {Object.values(people)
                .filter((p) => p.id !== 'me' && projectBotIdSet.has(p.id))
                .map((p) => (
                  <button key={p.id} onClick={() => void onStartDirect(p.id)}>
                    <Avatar id={p.id} />
                    <span>
                      <strong>{p.name}</strong>
                      <small>{p.role}</small>
                    </span>
                    <ArrowRight size={16} />
                  </button>
                ))}
              {projectBotIds.length === 0 && <p>还没有 Bot，先创建一个吧。</p>}
            </div>
            <div className="dialog-actions">
              <button
                className="button-secondary"
                onClick={() => {
                  onDirectOpenChange(false)
                  onBotOpenChange(true)
                }}
              >
                <Plus size={16} /> {activeProject?.kind === 'general' ? '创建 Bot' : '创建 Bot'}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  )
}
