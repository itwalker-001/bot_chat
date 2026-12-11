import { useEffect, useMemo, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Check, FolderOpen, FolderPlus, HardDrive, Library, RefreshCw, Search, Trash2, Upload, X } from 'lucide-react'
import type { BotSkillInfo, GlobalSkillsResult } from '../../shared/ipc'
import type { HostConfig, ProxyConfig } from '../../shared/types'
import { normalizeProxyUrl } from '../../shared/network-proxy'
import { Avatar, AvatarChoices } from './Avatars'
import type { ConfirmDialogState } from './BotSkillsDialog'
import { Tooltip } from './Tooltip'

export interface AppSettingsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  appVersion: string
  activeHost: HostConfig
  dataDir: string
  defaultDataDir: string
  proxy: ProxyConfig
  logoError: string
  onReadLogo: (file: File | undefined, onRead: (value: string) => void) => void
  onUpdateActiveHostProfile: (patch: {
    profileName?: string
    profileInitials?: string
    profileLogo?: string
    profileAvatarSeed?: string
  }) => Promise<void>
  onSaveProxy: (next: ProxyConfig) => Promise<unknown>
  onPickDataDir: () => Promise<string | null>
  onChangeDataDir: (nextDir: string, mode: 'move' | 'switch') => Promise<{ ok: boolean; dataDir: string; error?: string }>
  onRequestConfirm?: (dialog: ConfirmDialogState) => void
}

export function AppSettingsDialog({
  open,
  onOpenChange,
  appVersion,
  activeHost,
  dataDir,
  defaultDataDir,
  proxy,
  logoError,
  onReadLogo,
  onUpdateActiveHostProfile,
  onSaveProxy,
  onPickDataDir,
  onChangeDataDir,
  onRequestConfirm,
}: AppSettingsDialogProps) {
  const [profileTab, setProfileTab] = useState<'identity' | 'skills' | 'storage' | 'proxy'>('identity')
  const [globalSkills, setGlobalSkills] = useState<GlobalSkillsResult>({ skillsDir: '', skills: [] })
  const [globalSkillsLoading, setGlobalSkillsLoading] = useState(false)
  const [globalSkillQuery, setGlobalSkillQuery] = useState('')
  const [globalSkillNotice, setGlobalSkillNotice] = useState('')
  const [globalSkillError, setGlobalSkillError] = useState('')
  const [proxyEnabled, setProxyEnabled] = useState(false)
  const [proxyUrlDraft, setProxyUrlDraft] = useState('')
  const [proxyNoProxyDraft, setProxyNoProxyDraft] = useState('localhost,127.0.0.1,::1')
  const [proxyNotice, setProxyNotice] = useState('')
  const [proxySaving, setProxySaving] = useState(false)
  const [dataDirDraft, setDataDirDraft] = useState('')
  const [migrateMode, setMigrateMode] = useState<'move' | 'switch'>('move')
  const [storageSaving, setStorageSaving] = useState(false)
  const [storageNotice, setStorageNotice] = useState('')
  const [storageError, setStorageError] = useState('')

  async function refreshGlobalSkills() {
    setGlobalSkillsLoading(true)
    try {
      const res = await window.desktopApi.workspace.listGlobalSkills()
      setGlobalSkills(res)
    } catch {
      setGlobalSkills({ skillsDir: '', skills: [] })
    } finally {
      setGlobalSkillsLoading(false)
    }
  }

  async function handleImportGlobalSkill() {
    setGlobalSkillNotice('')
    setGlobalSkillError('')
    try {
      const res = await window.desktopApi.workspace.importGlobalSkill()
      setGlobalSkills({ skillsDir: res.skillsDir, skills: res.skills })
      if (!res.canceled && res.imported) {
        setGlobalSkillNotice(`已导入「${res.imported.name}」到全局技能库`)
      }
    } catch (err) {
      setGlobalSkillError(err instanceof Error ? err.message : '导入技能失败')
    }
  }

  function handleRequestRemoveGlobalSkill(skill: BotSkillInfo) {
    const doRemove = async () => {
      setGlobalSkillNotice('')
      setGlobalSkillError('')
      try {
        const res = await window.desktopApi.workspace.removeGlobalSkill(skill.path)
        setGlobalSkills(res)
        setGlobalSkillNotice(`已从全局技能库移除「${skill.name}」`)
      } catch (err) {
        setGlobalSkillError(err instanceof Error ? err.message : '移除全局技能失败')
      }
    }
    if (onRequestConfirm) {
      onRequestConfirm({
        title: `删除全局技能「${skill.name}」`,
        description: '将从全局技能库中移除该技能文件，已复制到各 Bot 专属目录的副本不受影响。',
        confirmLabel: '确认删除',
        onConfirm: doRemove,
      })
    } else {
      void doRemove()
    }
  }

  const filteredGlobalSkills = useMemo(() => {
    const q = globalSkillQuery.trim().toLowerCase()
    if (!q) return globalSkills.skills
    return globalSkills.skills.filter(
      (s) => s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q),
    )
  }, [globalSkills.skills, globalSkillQuery])

  useEffect(() => {
    if (!open) return
    setProfileTab('identity')
    setDataDirDraft(dataDir)
    setProxyEnabled(proxy.enabled)
    setProxyUrlDraft(proxy.url)
    setProxyNoProxyDraft(proxy.noProxy || 'localhost,127.0.0.1,::1')
    setProxyNotice('')
    setStorageNotice('')
    setStorageError('')
    setGlobalSkillQuery('')
    setGlobalSkillNotice('')
    setGlobalSkillError('')
    void refreshGlobalSkills()
  }, [open, dataDir, proxy.enabled, proxy.url, proxy.noProxy])

  const hasPendingStorageChange = Boolean(dataDirDraft.trim()) && dataDirDraft.trim() !== dataDir

  async function handlePickDataDir() {
    const picked = await onPickDataDir()
    if (picked) {
      setDataDirDraft(picked)
      setStorageNotice('')
      setStorageError('')
    }
  }

  async function handleApplyDataDir(opts?: { closeOnSuccess?: boolean }): Promise<boolean> {
    const next = dataDirDraft.trim() || defaultDataDir
    if (storageSaving) return false
    setStorageSaving(true)
    setStorageError('')
    setStorageNotice('')
    try {
      const res = await onChangeDataDir(next, migrateMode)
      if (res.ok) {
        setDataDirDraft(res.dataDir)
        setStorageNotice(
          migrateMode === 'move'
            ? `已完成 SQLite WAL 检查点并迁移数据至 ${res.dataDir}`
            : `已切换数据目录至 ${res.dataDir}`,
        )
        if (opts?.closeOnSuccess) {
          onOpenChange(false)
        }
        return true
      } else {
        setStorageError(res.error ?? '切换数据目录失败')
        setProfileTab('storage')
        return false
      }
    } finally {
      setStorageSaving(false)
    }
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && storageSaving) return
        onOpenChange(nextOpen)
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog host-dialog">
          <div className="dialog-head">
            <div>
              <Dialog.Title className="dialog-title-inline">
                应用设置
                {appVersion && <span className="app-version-pill">v{appVersion}</span>}
              </Dialog.Title>
              <Dialog.Description>
                管理个人资料、全局技能库、本地数据存储与网络代理。
              </Dialog.Description>
            </div>
            <Dialog.Close className="icon-btn" aria-label="关闭" disabled={storageSaving}>
              <X size={18} />
            </Dialog.Close>
          </div>
          <div className="bot-detail-tabs host-tabs" role="tablist" aria-label="应用设置">
            <button
              role="tab"
              aria-selected={profileTab === 'identity'}
              className={profileTab === 'identity' ? 'tab-active' : ''}
              onClick={() => setProfileTab('identity')}
            >
              个人资料
            </button>
            <button
              role="tab"
              aria-selected={profileTab === 'skills'}
              className={profileTab === 'skills' ? 'tab-active' : ''}
              onClick={() => {
                setProfileTab('skills')
                setGlobalSkillError('')
                void refreshGlobalSkills()
              }}
            >
              全局技能库 ({globalSkills.skills.length})
            </button>
            <button
              role="tab"
              aria-selected={profileTab === 'storage'}
              className={profileTab === 'storage' ? 'tab-active' : ''}
              onClick={() => setProfileTab('storage')}
            >
              本地存储
              {hasPendingStorageChange && (
                <Tooltip content="目录变更待应用"><span className="tab-dirty-dot"  aria-hidden="true" /></Tooltip>
              )}
            </button>
            <button
              role="tab"
              aria-selected={profileTab === 'proxy'}
              className={profileTab === 'proxy' ? 'tab-active' : ''}
              onClick={() => {
                setProxyEnabled(proxy.enabled)
                setProxyUrlDraft(proxy.url)
                setProxyNoProxyDraft(proxy.noProxy || 'localhost,127.0.0.1,::1')
                setProxyNotice('')
                setProfileTab('proxy')
              }}
            >
              网络代理
            </button>
          </div>
          {profileTab === 'identity' ? (
            <div className="identity-panel">
              <div className="logo-picker">
                <Avatar id="me" />
                <label className="button-secondary upload-button">
                  <Upload size={15} /> 上传头像
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(e) => {
                      onReadLogo(e.target.files?.[0], (logo) => void onUpdateActiveHostProfile({ profileLogo: logo }))
                      e.target.value = ''
                    }}
                  />
                </label>
                {activeHost.profileLogo && (
                  <button
                    className="text-button"
                    onClick={() =>
                      void onUpdateActiveHostProfile({
                        profileLogo: '',
                        profileAvatarSeed: activeHost.profileAvatarSeed ?? '',
                      })
                    }
                  >
                    移除图片
                  </button>
                )}
              </div>
              <AvatarChoices
                selected={activeHost.profileLogo ? undefined : activeHost.profileAvatarSeed}
                onSelect={(seed) =>
                  void onUpdateActiveHostProfile({ profileAvatarSeed: seed, profileLogo: '' })
                }
              />
              {logoError && <p className="logo-error">{logoError}</p>}
              <label className="field-label choose-label" htmlFor="profile-name">
                显示名称
              </label>
              <input
                className="field-input"
                id="profile-name"
                value={activeHost.profileName ?? activeHost.name}
                maxLength={24}
                onChange={(e) =>
                  void onUpdateActiveHostProfile({
                    profileName: e.target.value,
                    profileInitials: Array.from(e.target.value)[0] ?? '主',
                  })
                }
              />
            </div>
          ) : profileTab === 'skills' ? (
            <div className="global-skills-panel">
              <div className="identity-host-banner">
                <Library size={14} />
                <span>
                  全局技能库跨项目与主机复用；各 Bot 可在「专属 Skills」弹窗中自选复制副本，互不影响。
                </span>
              </div>
              <div className="skills-path-bar">
                <Tooltip content={globalSkills.skillsDir}>
                  <code>{globalSkills.skillsDir || '正在读取路径…'}</code>
                </Tooltip>
                <button
                  type="button"
                  className="button-secondary skills-refresh-btn"
                  onClick={() => void handleImportGlobalSkill()}
                >
                  <FolderPlus size={13} />
                  导入 Skill
                </button>
                <button
                  type="button"
                  className="button-secondary skills-refresh-btn"
                  onClick={() => void window.desktopApi.workspace.openGlobalSkillsDir()}
                >
                  <FolderOpen size={13} />
                  打开目录
                </button>
                <button
                  type="button"
                  className="button-secondary skills-refresh-btn"
                  disabled={globalSkillsLoading}
                  onClick={() => void refreshGlobalSkills()}
                >
                  <RefreshCw size={13} className={globalSkillsLoading ? 'spin-icon' : ''} />
                  刷新
                </button>
              </div>
              <div className="skills-search-bar">
                <Search size={13} />
                <input
                  type="text"
                  placeholder="搜索全局技能名称或描述…"
                  value={globalSkillQuery}
                  onChange={(e) => setGlobalSkillQuery(e.target.value)}
                />
              </div>
              {globalSkillNotice && <div className="skills-inline-notice">{globalSkillNotice}</div>}
              {globalSkillError && <div className="skills-inline-error">{globalSkillError}</div>}
              <div className="skills-list global-skills-list">
                {filteredGlobalSkills.length > 0 ? (
                  filteredGlobalSkills.map((skill) => (
                    <div key={skill.path} className="skill-item-card">
                      <div className="skill-item-head">
                        <strong>{skill.name}</strong>
                        <div className="skill-item-actions">
                          <span className="skill-badge">全局可复用</span>
                          <Tooltip content={`从全局技能库删除 ${skill.name}`}>
                            <button
                              type="button"
                              className="icon-btn skill-delete-btn"
                              onClick={() => handleRequestRemoveGlobalSkill(skill)}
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
                ) : globalSkills.skills.length > 0 ? (
                  <div className="skills-empty">
                    <p>未找到匹配的全局 Skill。</p>
                  </div>
                ) : (
                  <div className="skills-empty">
                    <p>全局技能库暂为空。</p>
                    <small>
                      点击「导入 Skill」选择包含 <code>SKILL.md</code> 的技能目录，或点击「打开目录」直接放入技能文件夹。
                    </small>
                  </div>
                )}
              </div>
            </div>
          ) : profileTab === 'proxy' ? (
            <div className="proxy-panel">
              <p className="host-panel-desc">
                启用后自动向本机 Electron 会话、<code>pi</code> / <code>agy</code> CLI 与本地终端注入代理环境变量。仅作用于本机；远程主机不使用该代理，请在远端自己的登录环境（如 <code>~/.profile</code>）中配置。
              </p>
              <button
                type="button"
                role="switch"
                aria-checked={proxyEnabled}
                className={`proxy-switch-card ${proxyEnabled ? 'is-on' : ''}`}
                onClick={() => {
                  setProxyEnabled((v) => !v)
                  setProxyNotice('')
                }}
              >
                <span>
                  <strong>启用网络代理</strong>
                  <small>关闭时自动恢复系统默认网络环境</small>
                </span>
                <span className="switch-track" aria-hidden="true">
                  <span className="switch-thumb" />
                </span>
              </button>
              <div className="proxy-field-group">
                <label className="field-label" htmlFor="proxy-url-input">
                  代理地址（HTTP / HTTPS / SOCKS5）
                </label>
                <input
                  id="proxy-url-input"
                  className="field-input mono-input"
                  placeholder="例如：http://127.0.0.1:7890 或 socks5://127.0.0.1:7891"
                  value={proxyUrlDraft}
                  onChange={(e) => {
                    setProxyUrlDraft(e.target.value)
                    setProxyNotice('')
                  }}
                />
              </div>
              <div className="proxy-field-group">
                <label className="field-label" htmlFor="proxy-noproxy-input">
                  绕过代理（NO_PROXY，逗号分隔）
                </label>
                <input
                  id="proxy-noproxy-input"
                  className="field-input mono-input"
                  placeholder="localhost,127.0.0.1,::1"
                  value={proxyNoProxyDraft}
                  onChange={(e) => {
                    setProxyNoProxyDraft(e.target.value)
                    setProxyNotice('')
                  }}
                />
              </div>
              <div className="proxy-action-row">
                {proxyNotice ? <span className="proxy-inline-notice">{proxyNotice}</span> : <span />}
                <button
                  type="button"
                  className="button-secondary"
                  disabled={proxySaving || (proxyEnabled && !proxyUrlDraft.trim())}
                  onClick={async () => {
                    setProxySaving(true)
                    setProxyNotice('')
                    try {
                      const check = normalizeProxyUrl(proxyUrlDraft)
                      if (!check.ok && proxyEnabled) {
                        setProxyNotice(check.message)
                        return
                      }
                      await onSaveProxy({
                        enabled: proxyEnabled,
                        // A malformed draft must not block turning the proxy off.
                        url: check.ok ? check.value : '',
                        noProxy: proxyNoProxyDraft.trim() || 'localhost,127.0.0.1,::1',
                      })
                      setProxyNotice(
                        proxyEnabled
                          ? '已应用代理配置（已打开的终端需新开后生效）'
                          : '已关闭并恢复系统环境（已打开的终端需新开后生效）',
                      )
                    } catch (err) {
                      setProxyNotice(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err))
                    } finally {
                      setProxySaving(false)
                    }
                  }}
                >
                  {proxySaving ? '应用中…' : '应用代理设置'}
                </button>
              </div>
            </div>
          ) : (
            <div className="storage-panel">
              <div className="identity-host-banner">
                <HardDrive size={14} />
                <span>
                  本地统一存放数据库、聊天记录、项目记忆、Bot 的 <code>SOUL.md</code> / <code>MEMORY.md</code> 与 Skills，可迁移至非系统盘。
                </span>
              </div>
              <label className="field-label" htmlFor="desktop-data-dir">
                本地数据目录
              </label>
              <div className="storage-dir-row">
                <input
                  id="desktop-data-dir"
                  className="field-input mono-input"
                  placeholder={defaultDataDir}
                  value={dataDirDraft}
                  disabled={storageSaving}
                  onChange={(e) => {
                    setDataDirDraft(e.target.value)
                    setStorageNotice('')
                    setStorageError('')
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && hasPendingStorageChange && !storageSaving) {
                      e.preventDefault()
                      void handleApplyDataDir({ closeOnSuccess: true })
                    }
                  }}
                />
                <button
                  type="button"
                  className="button-secondary"
                  disabled={storageSaving}
                  onClick={() => void handlePickDataDir()}
                >
                  <FolderOpen size={14} /> 选择目录
                </button>
              </div>
              <div className="storage-migrate-opts" role="radiogroup" aria-label="目录切换策略">
                <label>
                  <input
                    type="radio"
                    name="migrate-mode"
                    checked={migrateMode === 'move'}
                    disabled={storageSaving}
                    onChange={() => setMigrateMode('move')}
                  />
                  <span>
                    <strong>迁移已有数据并切换</strong>
                    <small>安全关闭 SQLite 后复制现有库与 Markdown 到新目录</small>
                  </span>
                </label>
                <label>
                  <input
                    type="radio"
                    name="migrate-mode"
                    checked={migrateMode === 'switch'}
                    disabled={storageSaving}
                    onChange={() => setMigrateMode('switch')}
                  />
                  <span>
                    <strong>仅切换目录路径</strong>
                    <small>保留旧目录文件，从新目录加载或初始化空库</small>
                  </span>
                </label>
              </div>
              <div className="storage-dir-actions">
                <button
                  type="button"
                  className="text-button"
                  disabled={storageSaving || dataDirDraft.trim() === defaultDataDir}
                  onClick={() => {
                    setDataDirDraft(defaultDataDir)
                    setStorageNotice('')
                    setStorageError('')
                  }}
                >
                  填入默认目录
                </button>
                {hasPendingStorageChange && (
                  <button
                    type="button"
                    className="text-button"
                    disabled={storageSaving}
                    onClick={() => {
                      setDataDirDraft(dataDir)
                      setStorageNotice('')
                      setStorageError('')
                    }}
                  >
                    恢复当前目录
                  </button>
                )}
              </div>
              {hasPendingStorageChange && (
                <div className="storage-pending-notice">
                  目录已修改，点击下方「应用并完成」将
                  {migrateMode === 'move' ? '迁移已有数据并切换' : '切换'}至新目录。
                </div>
              )}
              {storageNotice && <div className="storage-notice">{storageNotice}</div>}
              {storageError && <p className="logo-error">{storageError}</p>}
            </div>
          )}
          <div className="dialog-actions">
            {hasPendingStorageChange ? (
              <>
                <button
                  type="button"
                  className="button-secondary"
                  disabled={storageSaving}
                  onClick={() => onOpenChange(false)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="button-primary"
                  disabled={storageSaving}
                  onClick={() => void handleApplyDataDir({ closeOnSuccess: true })}
                >
                  {storageSaving ? (
                    '应用中…'
                  ) : (
                    <>
                      应用并完成 <Check size={16} />
                    </>
                  )}
                </button>
              </>
            ) : (
              <Dialog.Close asChild>
                <button className="button-primary">
                  完成 <Check size={16} />
                </button>
              </Dialog.Close>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
