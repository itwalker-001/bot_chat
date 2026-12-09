import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Check, FolderOpen, HardDrive, Upload, X } from 'lucide-react'
import type { HostConfig, ProxyConfig } from '../../shared/types'
import { Avatar, AvatarChoices } from './Avatars'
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
}: AppSettingsDialogProps) {
  const [profileTab, setProfileTab] = useState<'identity' | 'storage' | 'proxy'>('identity')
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
                管理个人资料、本地数据存储与网络代理。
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
          ) : profileTab === 'proxy' ? (
            <div className="proxy-panel">
              <p className="host-panel-desc">
                启用后自动向本机 Electron 会话、<code>pi</code> / <code>agy</code> CLI 与本地终端注入代理环境变量。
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
                    try {
                      await onSaveProxy({
                        enabled: proxyEnabled,
                        url: proxyUrlDraft.trim(),
                        noProxy: proxyNoProxyDraft.trim() || 'localhost,127.0.0.1,::1',
                      })
                      setProxyNotice(proxyEnabled ? '已应用代理配置' : '已关闭并恢复系统环境')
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
