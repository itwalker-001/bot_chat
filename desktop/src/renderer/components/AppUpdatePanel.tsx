import { useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import { CNB_RELEASE_REPO, CNB_RELEASES_PAGE_URL, GITHUB_PROJECT_URL, formatBytes } from '@shared/app-updater'
import type { UseAppUpdaterReturn } from '../hooks/useAppUpdater'

export interface AppUpdatePanelProps {
  appVersion: string
  updater: UseAppUpdaterReturn
}

function formatPlatformLabel(platform: string, arch: string): string {
  const osName =
    platform === 'win32' ? 'Windows' : platform === 'linux' ? 'Linux' : platform === 'darwin' ? 'macOS' : platform
  return `${osName} (${arch})`
}

function formatCheckedTime(ts?: number): string {
  if (!ts) return '尚未检查'
  try {
    return new Date(ts).toLocaleString('zh-CN', {
      hour12: false,
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
  } catch {
    return ''
  }
}

export function AppUpdatePanel({ appVersion, updater }: AppUpdatePanelProps) {
  const [copiedCmd, setCopiedCmd] = useState(false)
  const [linkNotice, setLinkNotice] = useState('')
  const state = updater.state
  const status = state?.status ?? 'idle'
  const currentVersion = state?.currentVersion || appVersion || '0.0.0'
  const release = state?.release
  const asset = release?.asset ?? null
  const isIncremental = asset?.kind === 'asar-gz'
  const isChecking = status === 'checking'
  const isDownloading = status === 'downloading'
  const isDownloaded = status === 'downloaded'
  const isInstalling = status === 'installing'
  const isLinux = (state?.platform ?? '') === 'linux'

  const linuxManualCmd =
    updater.installFallbackCommand ||
    (isLinux && !isIncremental && state?.downloadedPath
      ? `sudo apt install -y "${state.downloadedPath.replace(/(["\\$`])/g, '\\$1')}"`
      : '')

  async function handleCopyCmd() {
    if (!linuxManualCmd) return
    try {
      await navigator.clipboard.writeText(linuxManualCmd)
      setCopiedCmd(true)
      setTimeout(() => setCopiedCmd(false), 1800)
    } catch {
      // ignore clipboard errors
    }
  }

  async function handleOpenLink(action: () => Promise<void>, fallbackUrl: string) {
    setLinkNotice('')
    try {
      await action()
    } catch {
      try {
        await navigator.clipboard.writeText(fallbackUrl)
        setLinkNotice(`无法自动调起系统浏览器，已复制链接：${fallbackUrl}`)
      } catch {
        setLinkNotice(`无法自动调起系统浏览器，请手动访问：${fallbackUrl}`)
      }
    }
  }

  return (
    <div className="update-panel">
      <div className="update-summary-card">
        <div className="update-summary-meta">
          <div className="update-summary-title">
            <strong>Bot Chat v{currentVersion}</strong>
            {state?.platform && (
              <span className="update-platform-badge">
                {formatPlatformLabel(state.platform, state.arch)}
              </span>
            )}
          </div>
          <small className="update-summary-sub">
            更新源：CNB Releases（<code>{CNB_RELEASE_REPO}</code>）· 上次检查：
            {formatCheckedTime(state?.lastCheckedAt)}
          </small>
        </div>
        <div className="update-summary-actions">
          <button
            type="button"
            className="button-secondary"
            onClick={() => void handleOpenLink(updater.openProjectPage, GITHUB_PROJECT_URL)}
          >
            <ExternalLink size={14} />
            前往发布页
          </button>
          <button
            type="button"
            className="button-secondary"
            disabled={isChecking || isDownloading || isInstalling}
            onClick={() => void updater.checkForUpdates()}
          >
            {isChecking ? <Loader2 size={14} className="spin-icon" /> : <RefreshCw size={14} />}
            {isChecking ? '检查中…' : '检查更新'}
          </button>
        </div>
      </div>

      {linkNotice && (
        <div className="update-status-box is-warning">
          <AlertCircle size={15} />
          <span>{linkNotice}</span>
        </div>
      )}

      {status === 'up-to-date' && (
        <div className="update-status-box is-success">
          <CheckCircle2 size={15} />
          <span>当前已是最新版本（v{currentVersion}）。</span>
        </div>
      )}

      {status === 'error' && state?.error && (
        <div className="update-status-box is-error">
          <AlertCircle size={15} />
          <div className="update-status-body">
            <span>{state.error}</span>
            <button
              type="button"
              className="text-button"
              onClick={() => void handleOpenLink(updater.openReleasePage, release?.htmlUrl || CNB_RELEASES_PAGE_URL)}
            >
              前往 CNB Releases 手动下载
            </button>
          </div>
        </div>
      )}

      {updater.hasNewVersion && release && (
        <div className="update-release-card">
          <div className="update-release-head">
            <div className="update-release-title-row">
              <Sparkles size={15} className="update-release-sparkle" />
              <strong>新版本 v{release.version}</strong>
              {updater.isSkipped && <span className="update-skipped-pill">已忽略提醒</span>}
              {release.publishedAt && (
                <span className="update-release-date">
                  发布于 {release.publishedAt.slice(0, 10)}
                </span>
              )}
            </div>
            <button
              type="button"
              className="text-button update-release-link"
              onClick={() => void handleOpenLink(updater.openReleasePage, release.htmlUrl || CNB_RELEASES_PAGE_URL)}
            >
              CNB 查看 <ExternalLink size={12} />
            </button>
          </div>

          {release.body.trim() ? (
            <div className="update-release-notes">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{release.body}</ReactMarkdown>
            </div>
          ) : (
            <p className="update-release-empty">该版本暂无附加更新说明，可前往 CNB 或 GitHub 发布页查看完整变更记录。</p>
          )}

          {asset ? (
            <div className="update-asset-row">
              <div className="update-asset-info">
                <code>{asset.name}</code>
                {asset.size > 0 && <span>{formatBytes(asset.size)}</span>}
                {(state?.verifiedSha256 || asset.sha256) && (
                  <span className="update-sha-badge">
                    <ShieldCheck size={12} />
                    {state?.verifiedSha256 ? 'SHA-256 已校验' : '支持 SHA-256 校验'}
                  </span>
                )}
              </div>
            </div>
          ) : (
            <div className="update-status-box is-warning">
              <AlertCircle size={15} />
              <span>该 Release 未包含适配当前平台的安装包，请点击右上角前往 CNB 下载。</span>
            </div>
          )}

          {isDownloading && (
            <div className="update-progress-box">
              <div className="update-progress-head">
                <span>正在下载安装包…</span>
                <span>
                  {state?.progressPct !== undefined ? `${state.progressPct}%` : ''}
                  {state?.downloadedBytes !== undefined
                    ? ` (${formatBytes(state.downloadedBytes)}${state.totalBytes ? ` / ${formatBytes(state.totalBytes)}` : ''})`
                    : ''}
                </span>
              </div>
              <div className="update-progress-track">
                <div
                  className="update-progress-fill"
                  style={{ width: `${Math.max(4, Math.min(100, state?.progressPct ?? 8))}%` }}
                />
              </div>
            </div>
          )}

          {state?.notice && (
            <div className="update-status-box is-info">
              <AlertCircle size={15} />
              <span>{state.notice}</span>
            </div>
          )}

          {isDownloaded && linuxManualCmd && (
            <div className="update-linux-cmd-box">
              <div className="update-linux-cmd-head">
                <span>Linux 终端手动安装命令（备选）</span>
                <button type="button" className="text-button" onClick={() => void handleCopyCmd()}>
                  {copiedCmd ? <Check size={12} /> : <Copy size={12} />}
                  {copiedCmd ? '已复制' : '复制命令'}
                </button>
              </div>
              <code className="update-linux-cmd-code">{linuxManualCmd}</code>
            </div>
          )}

          <div className="update-release-actions">
            <div className="update-release-actions-left">
              {updater.isSkipped ? (
                <button
                  type="button"
                  className="text-button"
                  disabled={isDownloading || isInstalling}
                  onClick={() => void updater.unskipVersion()}
                >
                  取消忽略此版本
                </button>
              ) : (
                <button
                  type="button"
                  className="text-button"
                  disabled={isDownloading || isInstalling}
                  onClick={() => void updater.skipVersion()}
                >
                  忽略此版本提醒
                </button>
              )}
            </div>

            <div className="update-release-actions-right">
              {isDownloading ? (
                <button
                  type="button"
                  className="button-secondary"
                  onClick={() => void updater.cancelDownload()}
                >
                  取消下载
                </button>
              ) : isDownloaded ? (
                <>
                  <button
                    type="button"
                    className="button-secondary"
                    disabled={isInstalling}
                    onClick={() => void updater.openDownloadedFolder()}
                  >
                    <FolderOpen size={14} /> 打开目录
                  </button>
                  <button
                    type="button"
                    className="button-primary"
                    disabled={isInstalling}
                    onClick={() => void updater.installUpdate()}
                  >
                    {isInstalling ? <Loader2 size={14} className="spin-icon" /> : <Download size={14} />}
                    {isInstalling
                      ? '安装中…'
                      : isIncremental
                        ? '应用增量更新并重启'
                        : isLinux
                          ? '提权安装并重启'
                          : '立即安装并重启'}
                  </button>
                </>
              ) : asset ? (
                <button
                  type="button"
                  className="button-primary"
                  disabled={isInstalling}
                  onClick={() => void updater.downloadUpdate()}
                >
                  <Download size={14} />{' '}
                  {isIncremental
                    ? `下载增量更新${asset.size ? ` (${formatBytes(asset.size)})` : ''}`
                    : `下载更新${asset.size ? ` (${formatBytes(asset.size)})` : ''}`}
                </button>
              ) : (
                <button
                  type="button"
                  className="button-primary"
                  onClick={() => void handleOpenLink(updater.openReleasePage, release.htmlUrl || CNB_RELEASES_PAGE_URL)}
                >
                  <ExternalLink size={14} /> 前往 CNB 下载
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {!updater.hasNewVersion && status !== 'up-to-date' && status !== 'error' && (
        <p className="host-panel-desc">
          启动后会自动静默检查 CNB Releases；如检测到新版本，顶部将弹出更新横幅并在左侧设置图标显示红点提醒。
        </p>
      )}
    </div>
  )
}
