import type { Dispatch, SetStateAction } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Check, ExternalLink, X } from 'lucide-react'
import type { BotSkillInfo, SkillMetaPatch } from '../../shared/ipc'
import {
  SKILL_COLOR_OPTIONS,
  SKILL_ICON_OPTIONS,
  SkillBadgeIcon,
} from './SkillBadgeIcon'
import { Tooltip } from './Tooltip'

export interface SkillMetaDialogProps {
  editingSkill: BotSkillInfo | null
  editDraft: SkillMetaPatch
  setEditDraft: Dispatch<SetStateAction<SkillMetaPatch>>
  savingMeta: boolean
  categorySuggestions: string[]
  onClose: () => void
  onSave: () => void
  onOpenUrl: (url: string, opts?: { external?: boolean }) => void
}

export function SkillMetaDialog({
  editingSkill,
  editDraft,
  setEditDraft,
  savingMeta,
  categorySuggestions,
  onClose,
  onSave,
  onOpenUrl,
}: SkillMetaDialogProps) {
  return (
    <Dialog.Root
      open={Boolean(editingSkill)}
      onOpenChange={(open) => {
        if (!open && !savingMeta) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog skill-meta-dialog">
          <div className="dialog-head">
            <div>
              <Dialog.Title>编辑技能展示信息</Dialog.Title>
              <Dialog.Description>
                自定义卡片的显示名、Logo 图标、配色、分类与简介（写入 SKILL.md frontmatter）。
              </Dialog.Description>
            </div>
            <Dialog.Close className="icon-btn" aria-label="关闭" disabled={savingMeta}>
              <X size={18} />
            </Dialog.Close>
          </div>

          {editingSkill && (
            <div className="skill-meta-form">
              <div className="skill-meta-preview">
                <SkillBadgeIcon
                  skill={{
                    ...editingSkill,
                    icon: editDraft.icon,
                    color: editDraft.color,
                    category: editDraft.category,
                  }}
                  size={20}
                />
                <div>
                  <strong>{editDraft.displayName || editingSkill.name}</strong>
                  <small>{editDraft.author ? `by ${editDraft.author}` : editingSkill.name}</small>
                </div>
              </div>

              <div className="skill-meta-row-2">
                <div>
                  <label className="field-label" htmlFor="skill-display-name">显示名</label>
                  <input
                    id="skill-display-name"
                    className="field-input"
                    value={editDraft.displayName ?? ''}
                    placeholder={editingSkill.name}
                    onChange={(e) => setEditDraft((d) => ({ ...d, displayName: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="field-label" htmlFor="skill-author">作者 / 来源</label>
                  <input
                    id="skill-author"
                    className="field-input"
                    value={editDraft.author ?? ''}
                    placeholder="例如：z.ai"
                    onChange={(e) => setEditDraft((d) => ({ ...d, author: e.target.value }))}
                  />
                </div>
              </div>

              <div>
                <label className="field-label" htmlFor="skill-category">分类（决定技能库动态 Tab）</label>
                <input
                  id="skill-category"
                  className="field-input"
                  list="skill-category-suggestions"
                  value={editDraft.category ?? ''}
                  placeholder="输入自定义分类，例如：研发、文档办公、设计…"
                  onChange={(e) => setEditDraft((d) => ({ ...d, category: e.target.value }))}
                />
                <datalist id="skill-category-suggestions">
                  {categorySuggestions.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </div>

              <div>
                <label className="field-label" htmlFor="skill-source-url">原始 Git 仓库地址</label>
                <div className="skill-source-input-row">
                  <input
                    id="skill-source-url"
                    className="field-input mono-input"
                    value={editDraft.sourceUrl ?? ''}
                    placeholder="例如：https://github.com/owner/repo"
                    onChange={(e) => setEditDraft((d) => ({ ...d, sourceUrl: e.target.value }))}
                  />
                  {editDraft.sourceUrl?.trim() && (
                    <Tooltip content="在浏览器打开原始仓库">
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => onOpenUrl(editDraft.sourceUrl!.trim(), { external: true })}
                      >
                        <ExternalLink size={14} />
                      </button>
                    </Tooltip>
                  )}
                </div>
              </div>

              <div>
                <label className="field-label" htmlFor="skill-desc">简介</label>
                <textarea
                  id="skill-desc"
                  className="field-input"
                  rows={3}
                  value={editDraft.description ?? ''}
                  placeholder="简明描述这个技能的用途…"
                  onChange={(e) => setEditDraft((d) => ({ ...d, description: e.target.value }))}
                />
              </div>

              <div>
                <span className="field-label">Logo 图标</span>
                <div className="skill-icon-picker">
                  {SKILL_ICON_OPTIONS.map(({ id, label, Icon }) => (
                    <Tooltip key={id} content={label}>
                      <button
                        type="button"
                        className={`skill-icon-choice ${editDraft.icon === id ? 'is-selected' : ''}`}
                        onClick={() => setEditDraft((d) => ({ ...d, icon: id }))}
                      >
                        <Icon size={15} />
                      </button>
                    </Tooltip>
                  ))}
                </div>
              </div>

              <div>
                <span className="field-label">Logo 配色</span>
                <div className="skill-color-picker">
                  {SKILL_COLOR_OPTIONS.map(({ id, label }) => (
                    <Tooltip key={id} content={label}>
                      <button
                        type="button"
                        className={`skill-color-choice skill-logo-${id} ${editDraft.color === id ? 'is-selected' : ''}`}
                        onClick={() => setEditDraft((d) => ({ ...d, color: id }))}
                      >
                        {editDraft.color === id && <Check size={12} />}
                      </button>
                    </Tooltip>
                  ))}
                </div>
              </div>
            </div>
          )}

          <div className="dialog-actions">
            <Dialog.Close asChild>
              <button type="button" className="button-secondary" disabled={savingMeta}>
                取消
              </button>
            </Dialog.Close>
            <button
              type="button"
              className="button-primary"
              disabled={savingMeta}
              onClick={onSave}
            >
              {savingMeta ? '保存中…' : '保存'}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
