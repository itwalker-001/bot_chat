import { useEffect, useMemo, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FolderArchive,
  Globe,
  KeyRound,
  Link2,
  Loader2,
  Lock,
  RefreshCw,
  StopCircle,
  Trash2,
  Wifi,
  X,
} from 'lucide-react'
import type { ArtifactWebShareInfo, CreateArtifactWebShareInput } from '@shared/project-artifacts'
import type { ArtifactRef } from '@shared/types'
import { Tooltip } from './Tooltip'
import { toast } from '../ui'

export interface WebShareDialogTarget {
  projectId: string
  artifactId?: string
  sourceId?: string
  relPath?: string
  title: string
  subtitle?: string
  artifact?: ArtifactRef
}

export interface ArtifactWebShareDialogProps {
  open: boolean
  target: WebShareDialogTarget | null
  activeShares: ArtifactWebShareInfo[]
  onClose: () => void
  onRefreshShares: () => Promise<void>
  onCreateOrUpdate: (input: CreateArtifactWebShareInput) => Promise<ArtifactWebShareInfo | null>
  onRevoke: (token: string) => Promise<void>
  onStopAll: () => Promise<void>
}

const EXPIRY_OPTIONS: Array<{ label: string; minutes: number | null }> = [
  { label: '1 小时', minutes: 60 },
  { label: '24 小时', minutes: 24 * 60 },
  { label: '7 天', minutes: 7 * 24 * 60 },
  { label: '应用运行期间有效', minutes: null },
]

function generateAccessCode(): string {
  const chars = '23456789abcdefghjkmnpqrstuvwxyz'
  let out = ''
  for (let i = 0; i < 4; i += 1) {
    out += chars[Math.floor(Math.random() * chars.length)]
  }
  return out
}

function formatExpiryLabel(iso?: string): string {
  if (!iso) return '应用运行期间有效'
  try {
    const ms = new Date(iso).getTime() - Date.now()
    if (ms <= 0) return '即将过期'
    const mins = Math.ceil(ms / 60_000)
    if (mins < 60) return `剩余约 ${mins} 分钟`
    const hrs = Math.round(mins / 60)
    if (hrs < 48) return `剩余约 ${hrs} 小时`
    const days = Math.round(hrs / 24)
    return `剩余约 ${days} 天`
  } catch {
    return ''
  }
}

export function ArtifactWebShareDialog({
  open,
  target,
  activeShares,
  onClose,
  onRefreshShares,
  onCreateOrUpdate,
  onRevoke,
  onStopAll,
}: ArtifactWebShareDialogProps) {
  const [tab, setTab] = useState<'current' | 'all'>(target ? 'current' : 'all')
  const [lanAccessible, setLanAccessible] = useState(true)
  const [allowDownload, setAllowDownload] = useState(true)
  const [expiryChoice, setExpiryChoice] = useState<string>(String(24 * 60))
  const [accessCode, setAccessCode] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  const currentShare = useMemo(() => {
    if (!target) return null
    return (
      activeShares.find((s) => {
        if (target.artifactId && s.artifactId === target.artifactId) return true
        if (target.sourceId && target.relPath && s.sourceId === target.sourceId && s.relPath === target.relPath) {
          return true
        }
        return false
      }) ?? null
    )
  }, [activeShares, target])

  useEffect(() => {
    if (!open) return
    setTab(target ? 'current' : 'all')
    void onRefreshShares()
  }, [open, target, onRefreshShares])

  useEffect(() => {
    if (!open) return
    if (currentShare) {
      setLanAccessible(currentShare.lanAccessible)
      setAllowDownload(currentShare.allowDownload)
      setAccessCode(currentShare.accessCode ?? '')
      setExpiryChoice(currentShare.expiresAt ? 'keep' : 'forever')
    } else {
      setLanAccessible(true)
      setAllowDownload(true)
      setExpiryChoice(String(24 * 60))
      setAccessCode('')
    }
  }, [open, currentShare?.token, currentShare?.expiresAt, target?.artifactId, target?.sourceId, target?.relPath])

  async function copyText(key: string, text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      toast.success(`已复制${label}`)
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev))
      }, 1600)
    } catch {
      toast.error('复制失败，请手动复制')
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!target || submitting) return
    setSubmitting(true)
    const preserveExpiry = Boolean(currentShare?.expiresAt && expiryChoice === 'keep')
    const expiresInMinutes =
      expiryChoice === 'forever' || expiryChoice === 'keep' ? null : Number(expiryChoice)
    try {
      const share = await onCreateOrUpdate({
        projectId: target.projectId,
        artifactId: target.artifactId,
        sourceId: target.sourceId,
        relPath: target.relPath,
        allowDownload,
        accessCode: accessCode.trim() || undefined,
        expiresInMinutes,
        preserveExpiry,
        lanAccessible,
      })
      if (share) {
        if (share.hasAccessCode && share.accessCode) {
          await copyText(
            'primary',
            `产物「${share.title}」\n链接：${share.primaryUrl}\n提取码：${share.accessCode}`,
            '分享链接与提取码',
          )
        } else {
          await copyText('primary', share.primaryUrl, '分享链接')
        }
      }
    } finally {
      setSubmitting(false)
    }
  }

  async function handleManualRefresh() {
    setRefreshing(true)
    try {
      await onRefreshShares()
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog web-share-dialog" aria-describedby={undefined}>
          <div className="dialog-head">
            <div className="web-share-dialog-title">
              <Link2 size={16} />
              <Dialog.Title>网页外链分享</Dialog.Title>
            </div>
            <div className="web-share-dialog-head-actions">
              <Tooltip content="刷新访问统计">
                <button
                  type="button"
                  className="icon-btn"
                  disabled={refreshing}
                  aria-label="刷新访问统计"
                  onClick={() => void handleManualRefresh()}
                >
                  <RefreshCw size={14} className={refreshing ? 'spin-icon' : ''} />
                </button>
              </Tooltip>
              <Dialog.Close asChild>
                <button type="button" className="icon-btn" aria-label="关闭">
                  <X size={16} />
                </button>
              </Dialog.Close>
            </div>
          </div>

          {target && (
            <div className="web-share-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'current'}
                className={tab === 'current' ? 'is-active' : ''}
                onClick={() => setTab('current')}
              >
                <Link2 size={13} />
                <span>当前产物</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'all'}
                className={tab === 'all' ? 'is-active' : ''}
                onClick={() => setTab('all')}
              >
                <Globe size={13} />
                <span>全部活跃外链</span>
                <em>{activeShares.length}</em>
              </button>
            </div>
          )}

          <div className="web-share-body">
            {tab === 'current' && target ? (
              <>
                <div className="web-share-target-card">
                  <div className="web-share-target-info">
                    <strong title={target.title}>{target.title}</strong>
                    {target.subtitle && <small title={target.subtitle}>{target.subtitle}</small>}
                  </div>
                  {currentShare ? (
                    <span className="web-share-status-pill is-live">
                      <span className="web-share-live-dot" />
                      外链中
                    </span>
                  ) : (
                    <span className="web-share-status-pill">未开启</span>
                  )}
                </div>

                {currentShare && (
                  <div className="web-share-active-box">
                    <div className="web-share-stats-row">
                      <span>浏览 {currentShare.views} 次</span>
                      <span>·</span>
                      <span>下载 {currentShare.downloads} 次</span>
                      <span>·</span>
                      <span>{formatExpiryLabel(currentShare.expiresAt)}</span>
                    </div>

                    <div className="web-share-url-list">
                      {currentShare.lanUrls.map((url, idx) => (
                        <div className="web-share-url-row" key={url}>
                          <div className="web-share-url-meta">
                            <span className="web-share-url-tag is-lan">
                              <Wifi size={11} />
                              {idx === 0 ? '局域网链接' : `局域网 #${idx + 1}`}
                            </span>
                            <code title={url}>{url}</code>
                          </div>
                          <div className="web-share-url-actions">
                            <button
                              type="button"
                              className="button-secondary web-share-mini-btn"
                              onClick={() => void copyText(`lan-${idx}`, url, '局域网分享链接')}
                            >
                              {copiedKey === `lan-${idx}` ? <Check size={12} /> : <Copy size={12} />}
                              <span>复制</span>
                            </button>
                            <Tooltip content="在系统浏览器打开">
                              <button
                                type="button"
                                className="icon-btn"
                                aria-label="在系统浏览器打开"
                                onClick={() => void window.desktopApi.window.openExternal(url)}
                              >
                                <ExternalLink size={13} />
                              </button>
                            </Tooltip>
                          </div>
                        </div>
                      ))}

                      <div className="web-share-url-row">
                        <div className="web-share-url-meta">
                          <span className="web-share-url-tag">
                            <Lock size={11} />
                            本机链接
                          </span>
                          <code title={currentShare.localUrl}>{currentShare.localUrl}</code>
                        </div>
                        <div className="web-share-url-actions">
                          <button
                            type="button"
                            className="button-secondary web-share-mini-btn"
                            onClick={() => void copyText('local', currentShare.localUrl, '本机分享链接')}
                          >
                            {copiedKey === 'local' ? <Check size={12} /> : <Copy size={12} />}
                            <span>复制</span>
                          </button>
                          <Tooltip content="在系统浏览器打开">
                            <button
                              type="button"
                              className="icon-btn"
                              aria-label="在系统浏览器打开"
                              onClick={() => void window.desktopApi.window.openExternal(currentShare.localUrl)}
                            >
                              <ExternalLink size={13} />
                            </button>
                          </Tooltip>
                        </div>
                      </div>
                    </div>

                    <div className="web-share-quick-bar">
                      {currentShare.hasAccessCode && currentShare.accessCode && (
                        <button
                          type="button"
                          className="button-secondary web-share-mini-btn"
                          onClick={() =>
                            void copyText(
                              'with-code',
                              `产物「${currentShare.title}」\n链接：${currentShare.primaryUrl}\n提取码：${currentShare.accessCode}`,
                              '链接与提取码',
                            )
                          }
                        >
                          {copiedKey === 'with-code' ? <Check size={12} /> : <KeyRound size={12} />}
                          <span>复制链接 + 提取码 ({currentShare.accessCode})</span>
                        </button>
                      )}
                      {currentShare.downloadUrl && (
                        <button
                          type="button"
                          className="button-secondary web-share-mini-btn"
                          onClick={() => void copyText('dl', currentShare.downloadUrl!, '直链下载地址')}
                        >
                          {copiedKey === 'dl' ? <Check size={12} /> : <Download size={12} />}
                          <span>复制下载直链</span>
                        </button>
                      )}
                      {currentShare.zipDownloadUrl && (
                        <button
                          type="button"
                          className="button-secondary web-share-mini-btn"
                          onClick={() => void copyText('zip', currentShare.zipDownloadUrl!, 'ZIP 打包下载地址')}
                        >
                          {copiedKey === 'zip' ? <Check size={12} /> : <FolderArchive size={12} />}
                          <span>复制 ZIP 打包链接</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}

                <form className="web-share-form" onSubmit={(e) => void handleSubmit(e)}>
                  <div className="web-share-option-row">
                    <label className="web-share-checkbox">
                      <input
                        type="checkbox"
                        checked={lanAccessible}
                        onChange={(e) => setLanAccessible(e.target.checked)}
                      />
                      <span>
                        <strong>允许局域网设备访问</strong>
                        <small>同 Wi-Fi / 办公内网同事可直接在浏览器查看或下载</small>
                      </span>
                    </label>
                  </div>

                  <div className="web-share-option-row">
                    <label className="web-share-checkbox">
                      <input
                        type="checkbox"
                        checked={allowDownload}
                        onChange={(e) => setAllowDownload(e.target.checked)}
                      />
                      <span>
                        <strong>允许访客下载产物</strong>
                        <small>支持原始文件下载；HTML 原型套件同时支持 .zip 打包下载</small>
                      </span>
                    </label>
                  </div>

                  <div className="web-share-form-grid">
                    <div className="web-share-field">
                      <label htmlFor="web-share-expiry">链接有效期</label>
                      <select
                        id="web-share-expiry"
                        className="field-input"
                        value={expiryChoice}
                        onChange={(e) => setExpiryChoice(e.target.value)}
                      >
                        {currentShare?.expiresAt && (
                          <option value="keep">
                            保持当前有效期（{formatExpiryLabel(currentShare.expiresAt)}）
                          </option>
                        )}
                        {EXPIRY_OPTIONS.map((opt) => (
                          <option key={opt.label} value={opt.minutes === null ? 'forever' : String(opt.minutes)}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="web-share-field">
                      <label htmlFor="web-share-code">访问提取码（可选）</label>
                      <div className="input-with-btn">
                        <input
                          id="web-share-code"
                          className="field-input"
                          type="text"
                          maxLength={20}
                          value={accessCode}
                          placeholder="留空免密访问"
                          onChange={(e) => setAccessCode(e.target.value)}
                        />
                        <button
                          type="button"
                          className="button-secondary"
                          onClick={() => setAccessCode(generateAccessCode())}
                        >
                          随机
                        </button>
                      </div>
                    </div>
                  </div>

                  <p className="web-share-note">
                    提示：网页外链由本机 BotChat 内置轻量 HTTP 服务提供，在 BotChat 运行期间可访问；重启应用后会自动恢复未过期的外链（原端口未被占用时链接不变），手动停止或到期后失效。
                  </p>

                  <div className="web-share-footer">
                    {currentShare && (
                      <button
                        type="button"
                        className="button-secondary web-share-danger-btn"
                        disabled={submitting}
                        onClick={() => void onRevoke(currentShare.token)}
                      >
                        <StopCircle size={13} />
                        <span>停止分享</span>
                      </button>
                    )}
                    <div className="web-share-footer-right">
                      <button type="button" className="button-secondary" onClick={onClose}>
                        关闭
                      </button>
                      <button type="submit" className="button-primary" disabled={submitting}>
                        {submitting ? (
                          <>
                            <Loader2 size={13} className="spin-icon" /> 处理中…
                          </>
                        ) : currentShare ? (
                          '更新分享设置'
                        ) : (
                          '开启网页外链并复制链接'
                        )}
                      </button>
                    </div>
                  </div>
                </form>
              </>
            ) : (
              <div className="web-share-list-panel">
                {activeShares.length === 0 ? (
                  <div className="web-share-empty">
                    <Globe size={24} />
                    <strong>当前暂无活跃的网页外链</strong>
                    <p>在聊天消息产物卡片、右侧产物工作区或文档阅读器中点击「网页外链」即可生成局域网 Web 查看/下载链接。</p>
                  </div>
                ) : (
                  <>
                    <div className="web-share-list-head">
                      <span>共 {activeShares.length} 个链接正在对外提供访问</span>
                      <button
                        type="button"
                        className="button-secondary web-share-danger-btn web-share-mini-btn"
                        onClick={() => void onStopAll()}
                      >
                        <StopCircle size={12} />
                        <span>全部停止</span>
                      </button>
                    </div>
                    <div className="web-share-active-list">
                      {activeShares.map((s) => (
                        <div className="web-share-list-item" key={s.token}>
                          <div className="web-share-list-item-main">
                            <div className="web-share-list-item-title">
                              <strong title={s.title}>{s.title}</strong>
                              <span className="artifact-format-badge">{s.format.toUpperCase()}</span>
                              {s.hasAccessCode && (
                                <span className="web-share-code-pill" title="已设提取码">
                                  <KeyRound size={10} /> {s.accessCode}
                                </span>
                              )}
                            </div>
                            <code className="web-share-list-item-url" title={s.primaryUrl}>
                              {s.primaryUrl}
                            </code>
                            <div className="web-share-list-item-meta">
                              <span>浏览 {s.views}</span>
                              <span>·</span>
                              <span>下载 {s.downloads}</span>
                              <span>·</span>
                              <span>{s.allowDownload ? '允许下载' : '仅查看'}</span>
                              <span>·</span>
                              <span>{formatExpiryLabel(s.expiresAt)}</span>
                            </div>
                          </div>
                          <div className="web-share-list-item-actions">
                            <Tooltip content="复制链接">
                              <button
                                type="button"
                                className="icon-btn"
                                onClick={() => void copyText(s.token, s.primaryUrl, '分享链接')}
                              >
                                {copiedKey === s.token ? <Check size={13} /> : <Copy size={13} />}
                              </button>
                            </Tooltip>
                            <Tooltip content="在浏览器打开">
                              <button
                                type="button"
                                className="icon-btn"
                                onClick={() => void window.desktopApi.window.openExternal(s.primaryUrl)}
                              >
                                <ExternalLink size={13} />
                              </button>
                            </Tooltip>
                            <Tooltip content="停止分享">
                              <button
                                type="button"
                                className="icon-btn is-danger"
                                onClick={() => void onRevoke(s.token)}
                              >
                                <Trash2 size={13} />
                              </button>
                            </Tooltip>
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
