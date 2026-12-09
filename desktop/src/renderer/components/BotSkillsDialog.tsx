import * as Dialog from '@radix-ui/react-dialog'
import { Code2, FolderOpen, RefreshCw, Trash2, X } from 'lucide-react'
import type { BotSkillInfo } from '../../shared/ipc'
import { Tooltip } from './Tooltip'

export interface ConfirmDialogState {
  title: string
  description: string
  confirmLabel?: string
  onConfirm: () => void | Promise<void>
}

export function ConfirmDialog({
  dialog,
  onClose,
}: {
  dialog: ConfirmDialogState | null
  onClose: () => void
}) {
  return (
    <Dialog.Root open={Boolean(dialog)} onOpenChange={(open) => { if (!open) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay confirm-overlay" />
        <Dialog.Content className="dialog confirm-dialog">
          <div className="dialog-head">
            <div>
              <Dialog.Title>{dialog?.title}</Dialog.Title>
              <Dialog.Description>{dialog?.description}</Dialog.Description>
            </div>
            <Dialog.Close className="icon-btn" aria-label="关闭">
              <X size={18} />
            </Dialog.Close>
          </div>
          <div className="dialog-actions">
            <Dialog.Close asChild>
              <button type="button" className="button-secondary">
                取消
              </button>
            </Dialog.Close>
            <button
              type="button"
              className="button-danger-solid"
              onClick={async () => {
                const action = dialog?.onConfirm
                onClose()
                if (action) await action()
              }}
            >
              {dialog?.confirmLabel ?? '确认'}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export interface BotSkillsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  botId: string
  botName: string
  botSkills: { skillsDir: string; remoteSkillsDir?: string; skills: BotSkillInfo[] }
  skillsLoading: boolean
  onRefresh: (botId: string) => void | Promise<void>
  onRequestRemoveSkill: (skill: BotSkillInfo) => void
}

export function BotSkillsDialog({
  open,
  onOpenChange,
  botId,
  botName,
  botSkills,
  skillsLoading,
  onRefresh,
  onRequestRemoveSkill,
}: BotSkillsDialogProps) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog skills-dialog">
          <div className="dialog-head">
            <div>
              <Dialog.Title className="dialog-title-inline">
                <Code2 size={16} />
                {botName} · 专属 Skills
              </Dialog.Title>
              <Dialog.Description>
                该 Bot 独立加载的技能目录，安装或卸载技能时仅对当前 Bot 生效。
              </Dialog.Description>
            </div>
            <Dialog.Close className="icon-btn" aria-label="关闭">
              <X size={18} />
            </Dialog.Close>
          </div>

          <div className="skills-path-bar">
            <Tooltip content={botSkills.skillsDir}><code >{botSkills.skillsDir || '正在读取路径…'}</code></Tooltip>
            <button
              type="button"
              className="button-secondary skills-refresh-btn"
              onClick={() => void window.desktopApi.workspace.openBotSkillsDir(botId)}
            >
              <FolderOpen size={13} />
              打开目录
            </button>
            <button
              type="button"
              className="button-secondary skills-refresh-btn"
              disabled={skillsLoading}
              onClick={() => void onRefresh(botId)}
            >
              <RefreshCw size={13} className={skillsLoading ? 'spin-icon' : ''} />
              刷新
            </button>
          </div>
          {botSkills.remoteSkillsDir && (
            <div className="skills-path-bar">
              <Tooltip content={botSkills.remoteSkillsDir}><code >远端同步：{botSkills.remoteSkillsDir}</code></Tooltip>
            </div>
          )}

          <div className="skills-list">
            {botSkills.skills.length > 0 ? (
              botSkills.skills.map((skill) => (
                <div key={skill.path} className="skill-item-card">
                  <div className="skill-item-head">
                    <strong>{skill.name}</strong>
                    <div className="skill-item-actions">
                      <span className="skill-badge">已挂载</span>
                      <Tooltip content={`卸载 ${skill.name}`}><button
                        type="button"
                        className="icon-btn skill-delete-btn"
                        onClick={() => onRequestRemoveSkill(skill)}
                      >
                        <Trash2 size={13} />
                      </button></Tooltip>
                    </div>
                  </div>
                  {skill.description && <p>{skill.description}</p>}
                  <code>{skill.path}</code>
                </div>
              ))
            ) : (
              <div className="skills-empty">
                <p>暂未安装专属 Skill。</p>
                <small>
                  你可以直接在聊天中让 {botName} 安装技能（例如：“帮我安装 UI 审核和原型制作相关 skill”），它会自动安装到上述专属目录。
                </small>
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
