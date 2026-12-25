import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderOpen,
  Loader2,
  Sparkles,
  X,
} from 'lucide-react'
import { formatBytes } from '@shared/app-updater'
import type { UseAppUpdaterReturn } from '../hooks/useAppUpdater'

export interface AppUpdateBannerProps {
  updater: UseAppUpdaterReturn
  onOpenUpdateDetails: () => void
}

export function AppUpdateBanner({ updater, onOpenUpdateDetails }: AppUpdateBannerProps) {
  const { state, showBanner } = updater
  if (!showBanner || !state || !state.release) return null

  const { release, status } = state
  const hasAsset = Boolean(release.asset)
  const isError = status === 'error'
  const isDownloading = status === 'downloading'
  const isDownloaded = status === 'downloaded'
  const isInstalling = status === 'installing'

  const toneClass = isError
    ? 'is-error'
    : isDownloaded
      ? 'is-success'
      : 'is-info'

  const progressText =
    state.totalBytes && state.downloadedBytes !== undefined
      ? `${state.progressPct ?? 0}% (${formatBytes(state.downloadedBytes)} / ${formatBytes(state.totalBytes)})`
      : state.downloadedBytes !== undefined
        ? formatBytes(state.downloadedBytes)
        : '准备中…'

  return (
    <div className={`app-update-banner ${toneClass}`} role="status" aria-live="polite">
      <div className="app-update-banner-left">
        <span className="app-update-banner-icon" aria-hidden="true">
          {isError ? (
            <AlertCircle size={14} />
          ) : isDownloading || isInstalling ? (
            <Loader2 size={14} className="spin-icon" />
          ) : isDownloaded ? (
            <CheckCircle2 size={14} />
          ) : (
            <Sparkles size={14} />
          )}
        </span>

        {isDownloading ? (
          <div className="app-update-banner-progress-wrap">
            <span className="app-update-banner-text">
              正在下载 <strong>v{release.version}</strong> · {progressText}
            </span>
            <span className="app-update-banner-track" aria-hidden="true">
              <span
                className="app-update-banner-fill"
                style={{ width: `${Math.max(4, Math.min(100, state.progressPct ?? 8))}%` }}
              />
            </span>
          </div>
        ) : isInstalling ? (
          <span className="app-update-banner-text">
            正在安装 <strong>v{release.version}</strong>，请按系统提示完成操作…
          </span>
        ) : isDownloaded ? (
          <span className="app-update-banner-text">
            <strong>v{release.version}</strong> 已下载完成
            {state.verifiedSha256 ? '并通过 SHA-256 校验' : ''}
            {state.notice ? ` · ${state.notice}` : ''}
          </span>
        ) : isError ? (
          <span className="app-update-banner-text">
            <strong>v{release.version}</strong> 更新失败：{state.error || '网络异常'}
          </span>
        ) : (
          <span className="app-update-banner-text">
            发现新版本 <strong>v{release.version}</strong>
            <span className="app-update-banner-muted">（当前 v{state.currentVersion}）</span>
          </span>
        )}
      </div>

      <div className="app-update-banner-actions">
        {isDownloading ? (
          <button
            type="button"
            className="app-update-banner-btn"
            onClick={() => void updater.cancelDownload()}
          >
            取消下载
          </button>
        ) : isDownloaded ? (
          <>
            <button
              type="button"
              className="app-update-banner-btn is-primary"
              onClick={() => void updater.installUpdate()}
            >
              立即安装
            </button>
            <button
              type="button"
              className="app-update-banner-btn"
              onClick={() => void updater.openDownloadedFolder()}
            >
              <FolderOpen size={12} /> 打开目录
            </button>
            <button
              type="button"
              className="app-update-banner-btn"
              onClick={onOpenUpdateDetails}
            >
              查看详情
            </button>
          </>
        ) : isInstalling ? null : isError ? (
          <>
            {hasAsset && (
              <button
                type="button"
                className="app-update-banner-btn is-primary"
                onClick={() => void updater.downloadUpdate()}
              >
                重试下载
              </button>
            )}
            <button
              type="button"
              className="app-update-banner-btn"
              onClick={() => void updater.openReleasePage()}
            >
              <ExternalLink size={12} /> 浏览器下载
            </button>
            <button
              type="button"
              className="app-update-banner-close"
              aria-label="关闭提醒"
              onClick={updater.dismissBanner}
            >
              <X size={13} />
            </button>
          </>
        ) : (
          <>
            {hasAsset ? (
              <button
                type="button"
                className="app-update-banner-btn is-primary"
                onClick={() => void updater.downloadUpdate()}
              >
                <Download size={12} /> 立即下载
              </button>
            ) : (
              <button
                type="button"
                className="app-update-banner-btn is-primary"
                onClick={() => void updater.openReleasePage()}
              >
                <ExternalLink size={12} /> 前往下载
              </button>
            )}
            <button
              type="button"
              className="app-update-banner-btn"
              onClick={onOpenUpdateDetails}
            >
              查看详情
            </button>
            <button
              type="button"
              className="app-update-banner-btn is-ghost"
              onClick={() => void updater.skipVersion()}
            >
              忽略此版本
            </button>
            <button
              type="button"
              className="app-update-banner-close"
              aria-label="暂时关闭横幅"
              onClick={updater.dismissBanner}
            >
              <X size={13} />
            </button>
          </>
        )}
      </div>
    </div>
  )
}
