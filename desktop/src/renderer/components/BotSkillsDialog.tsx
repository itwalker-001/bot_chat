import { useEffect, useMemo, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  Check,
  Code2,
  FolderOpen,
  GitBranch,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import type { BotSkillInfo, BotSkillsResult, GlobalSkillsResult } from '../../shared/ipc'
import { SkillBadgeIcon, getSkillCategory } from './SkillBadgeIcon'
import { Tooltip } from './Tooltip'

export interface ConfirmDialogState {
  title: string
  description: string
  confirmLabel?: string
  confirmTone?: 'danger' | 'primary'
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
              className={dialog?.confirmTone === 'primary' ? 'button-primary' : 'button-danger-solid'}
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

function getSkillKey(skill: BotSkillInfo): string {
  const normalized = skill.path.replace(/\\/g, '/')
  const parts = normalized.split('/').filter(Boolean)
  if (parts.length >= 2 && parts[parts.length - 1] === 'SKILL.md') {
    return parts[parts.length - 2].toLowerCase()
  }
  return skill.name.trim().toLowerCase()
}

export interface BotSkillsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  botId: string
  botName: string
  botSkills: BotSkillsResult
  skillsLoading: boolean
  onRefresh: (botId: string) => void | Promise<void>
  onBotSkillsChange: (botId: string, next: BotSkillsResult) => void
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
  onBotSkillsChange,
  onRequestRemoveSkill,
}: BotSkillsDialogProps) {
  const [activeTab, setActiveTab] = useState<'installed' | 'library'>('installed')
  const [globalSkills, setGlobalSkills] = useState<GlobalSkillsResult>({ skillsDir: '', skills: [] })
  const [globalLoading, setGlobalLoading] = useState(false)
  const [libraryQuery, setLibraryQuery] = useState('')
  const [libraryCategory, setLibraryCategory] = useState('全部')
  const [busyPath, setBusyPath] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  async function refreshGlobalSkills() {
    setGlobalLoading(true)
    try {
      const res = await window.desktopApi.workspace.listGlobalSkills()
      setGlobalSkills(res)
    } catch {
      setGlobalSkills({ skillsDir: '', skills: [] })
    } finally {
      setGlobalLoading(false)
    }
  }

  useEffect(() => {
    if (!open) return
    setActiveTab('installed')
    setLibraryQuery('')
    setLibraryCategory('全部')
    setNotice('')
    setError('')
    void refreshGlobalSkills()
  }, [open, botId])

  const installedKeySet = useMemo(() => {
    const keys = new Set<string>()
    for (const s of botSkills.skills) {
      keys.add(getSkillKey(s))
      keys.add(s.name.trim().toLowerCase())
    }
    return keys
  }, [botSkills.skills])

  // Category tabs are built from the skills' own `category` metadata (same rule as the Skill Library page).
  const libraryCategories = useMemo(() => {
    const named = new Set<string>()
    let hasUncategorized = false
    for (const skill of globalSkills.skills) {
      const cat = getSkillCategory(skill)
      if (cat) named.add(cat)
      else hasUncategorized = true
    }
    const sorted = Array.from(named).sort((a, b) => a.localeCompare(b, 'zh-CN'))
    const tabs = ['全部', ...sorted]
    if (hasUncategorized && sorted.length > 0) tabs.push('未分类')
    return tabs
  }, [globalSkills.skills])

  useEffect(() => {
    if (!libraryCategories.includes(libraryCategory)) setLibraryCategory('全部')
  }, [libraryCategories, libraryCategory])

  const filteredGlobalSkills = useMemo(() => {
    const q = libraryQuery.trim().toLowerCase()
    return globalSkills.skills.filter((s) => {
      const cat = getSkillCategory(s)
      if (libraryCategory === '未分类') {
        if (cat) return false
      } else if (libraryCategory !== '全部' && cat !== libraryCategory) {
        return false
      }
      if (!q) return true
      return (
        s.name.toLowerCase().includes(q) ||
        (s.displayName ?? '').toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q)
      )
    })
  }, [globalSkills.skills, libraryQuery, libraryCategory])

  async function handleInstallFromGlobal(skill: BotSkillInfo) {
    setBusyPath(skill.path)
    setError('')
    setNotice('')
    try {
      const next = await window.desktopApi.workspace.installGlobalSkillToBot(botId, skill.path)
      onBotSkillsChange(botId, next)
      setNotice(`已复制「${skill.name}」到 ${botName} 的专属技能目录`)
    } catch (err) {
      setError(err instanceof Error ? err.message : '安装全局技能失败')
    } finally {
      setBusyPath(null)
    }
  }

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
                管理当前 Bot 独立加载的技能，或从全局技能库自选复制副本，互不影响。
              </Dialog.Description>
            </div>
            <Dialog.Close className="icon-btn" aria-label="关闭">
              <X size={18} />
            </Dialog.Close>
          </div>

          <div className="bot-detail-tabs host-tabs" role="tablist" aria-label="Bot Skills">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'installed'}
              className={activeTab === 'installed' ? 'tab-active' : ''}
              onClick={() => {
                setActiveTab('installed')
                setError('')
              }}
            >
              已安装 ({botSkills.skills.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'library'}
              className={activeTab === 'library' ? 'tab-active' : ''}
              onClick={() => {
                setActiveTab('library')
                setError('')
                void refreshGlobalSkills()
              }}
            >
              从全局技能库选择 ({globalSkills.skills.length})
            </button>
          </div>

          {notice && <div className="skills-inline-notice">{notice}</div>}
          {error && <div className="skills-inline-error">{error}</div>}

          {activeTab === 'installed' ? (
            <>
              <div className="skills-path-bar">
                <Tooltip content={botSkills.skillsDir}>
                  <code>{botSkills.skillsDir || '正在读取路径…'}</code>
                </Tooltip>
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
                  <Tooltip content={botSkills.remoteSkillsDir}>
                    <code>远端同步：{botSkills.remoteSkillsDir}</code>
                  </Tooltip>
                </div>
              )}

              <div className="skills-list">
                {botSkills.skills.length > 0 ? (
                  botSkills.skills.map((skill) => (
                    <div key={skill.path} className="skill-item-card">
                      <div className="skill-item-head">
                        <div className="skill-item-title-wrap">
                          <SkillBadgeIcon skill={skill} size={14} />
                          <strong>{skill.displayName || skill.name}</strong>
                        </div>
                        <div className="skill-item-actions">
                          <span className="skill-badge">已挂载</span>
                          {skill.sourceUrl && (
                            <Tooltip content={`原始 Git：${skill.sourceUrl}`}>
                              <button
                                type="button"
                                className="icon-btn"
                                onClick={() => void window.desktopApi.window.openExternal(skill.sourceUrl!)}
                              >
                                <GitBranch size={13} />
                              </button>
                            </Tooltip>
                          )}
                          <Tooltip content={`卸载 ${skill.displayName || skill.name}`}>
                            <button
                              type="button"
                              className="icon-btn skill-delete-btn"
                              onClick={() => onRequestRemoveSkill(skill)}
                            >
                              <Trash2 size={13} />
                            </button>
                          </Tooltip>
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
                      你可以切换到「从全局技能库选择」直接复用已有技能，或在聊天中让 {botName} 安装技能到专属目录。
                    </small>
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="skills-search-bar">
                <Search size={13} />
                <input
                  type="text"
                  placeholder="搜索全局技能名称、显示名或描述…"
                  value={libraryQuery}
                  onChange={(e) => setLibraryQuery(e.target.value)}
                />
              </div>

              {libraryCategories.length > 1 && (
                <div className="skills-category-tabs" role="tablist" aria-label="技能分类">
                  {libraryCategories.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      role="tab"
                      aria-selected={libraryCategory === cat}
                      className={`skill-category-pill ${libraryCategory === cat ? 'is-active' : ''}`}
                      onClick={() => setLibraryCategory(cat)}
                    >
                      {cat}
                    </button>
                  ))}
                </div>
              )}

              <div className="skills-list">
                {filteredGlobalSkills.length > 0 ? (
                  filteredGlobalSkills.map((skill) => {
                    const isInstalled =
                      installedKeySet.has(getSkillKey(skill)) || installedKeySet.has(skill.name.trim().toLowerCase())
                    const isBusy = busyPath === skill.path
                    return (
                      <div key={skill.path} className="skill-item-card">
                        <div className="skill-item-head">
                          <div className="skill-item-title-wrap">
                            <SkillBadgeIcon skill={skill} size={14} />
                            <strong>{skill.displayName || skill.name}</strong>
                          </div>
                          <div className="skill-item-actions">
                            {isInstalled && (
                              <span className="skill-badge">
                                <Check size={11} /> 已安装
                              </span>
                            )}
                            <button
                              type="button"
                              className={isInstalled ? 'button-secondary skill-action-btn' : 'button-primary skill-action-btn'}
                              disabled={isBusy}
                              onClick={() => void handleInstallFromGlobal(skill)}
                            >
                              <Plus size={12} />
                              {isBusy ? '复制中…' : isInstalled ? '覆盖更新' : '添加到此 Bot'}
                            </button>
                          </div>
                        </div>
                        {skill.description && <p>{skill.description}</p>}
                        <code>{skill.path}</code>
                      </div>
                    )
                  })
                ) : globalSkills.skills.length > 0 ? (
                  <div className="skills-empty">
                    <p>未找到匹配的全局 Skill。</p>
                  </div>
                ) : (
                  <div className="skills-empty">
                    <p>全局技能库暂为空。</p>
                    <small>请先在左侧栏的「技能库」中导入或安装技能，再回到这里选择。</small>
                  </div>
                )}
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
