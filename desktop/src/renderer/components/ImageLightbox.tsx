import { useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Check, Copy, Download, Layers, Loader2, X } from 'lucide-react'
import { PanZoomImageViewer } from './PanZoomImageViewer'
import { Tooltip } from './Tooltip'

async function copyImageToClipboard(dataUrl: string): Promise<boolean> {
  if (!dataUrl) return false
  try {
    if (window.desktopApi?.window?.copyImage) {
      const ok = await window.desktopApi.window.copyImage(dataUrl)
      if (ok) return true
    }
  } catch {
    // fallback to Web Clipboard API below
  }
  try {
    if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) return false
    const img = new Image()
    img.src = dataUrl
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return false
    ctx.drawImage(img, 0, 0)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!blob) return false
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    return true
  } catch {
    return false
  }
}

function inferImageDownloadName(src: string, name?: string, filePath?: string): string {
  const fromPath = filePath?.split(/[\\/]/).pop()?.trim()
  const rawName = (name && name !== '图片预览' ? name : fromPath || name || 'image').trim()
  const safeBase = rawName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'image'
  if (/\.[a-z0-9]{2,5}$/i.test(safeBase)) return safeBase
  const pathExt = fromPath?.match(/(\.[a-z0-9]{2,5})$/i)?.[1]
  if (pathExt) return `${safeBase}${pathExt}`
  const mimeMatch = src.match(/^data:image\/([a-z0-9+.-]+);/i)
  if (mimeMatch) {
    const sub = mimeMatch[1].toLowerCase()
    const extMap: Record<string, string> = {
      'svg+xml': 'svg',
      jpeg: 'jpg',
      'x-icon': 'ico',
      'vnd.microsoft.icon': 'ico',
    }
    return `${safeBase}.${extMap[sub] || sub}`
  }
  return `${safeBase}.png`
}

async function downloadImageFromSrc(src: string, name?: string, filePath?: string): Promise<void> {
  if (!src) return
  const filename = inferImageDownloadName(src, name, filePath)
  let downloadUrl = src
  let revokeUrl = false
  if (/^https?:\/\//i.test(src)) {
    try {
      const resp = await fetch(src)
      if (resp.ok) {
        const blob = await resp.blob()
        downloadUrl = URL.createObjectURL(blob)
        revokeUrl = true
      }
    } catch {
      // fall back to direct href
    }
  }
  const anchor = document.createElement('a')
  anchor.href = downloadUrl
  anchor.download = filename
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  if (revokeUrl) {
    window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 10_000)
  }
}

export function ImageLightbox({
  src = '',
  loading = false,
  name,
  filePath,
  downloading = false,
  onDownload,
  savingArtifact = false,
  savedArtifact = false,
  onSaveAsArtifact,
  onClose,
}: {
  src?: string
  loading?: boolean
  name?: string
  filePath?: string
  downloading?: boolean
  onDownload?: () => void
  savingArtifact?: boolean
  savedArtifact?: boolean
  onSaveAsArtifact?: () => void
  onClose: () => void
}) {
  const [copied, setCopied] = useState(false)
  const [localDownloading, setLocalDownloading] = useState(false)
  const copyTimerRef = useRef<number | null>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const isDownloading = downloading || localDownloading

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  const handleCopyImage = async () => {
    const ok = await copyImageToClipboard(src)
    if (!ok) return
    setCopied(true)
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current)
    copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800)
  }

  const handleDownload = async () => {
    if (isDownloading) return
    if (onDownload) {
      onDownload()
      return
    }
    setLocalDownloading(true)
    try {
      await downloadImageFromSrc(src, name, filePath)
    } finally {
      setLocalDownloading(false)
    }
  }

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose() }}>
      {/* Keep the overlay outside message-row containment and scroll clipping. */}
      <Dialog.Portal>
        <Dialog.Overlay className="image-lightbox-backdrop" />
        <Dialog.Content
          className="image-lightbox"
          aria-modal="true"
          aria-describedby={undefined}
          onOpenAutoFocus={() => {
            previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            previousFocus.current?.focus({ preventScroll: true })
          }}
          onClick={(e) => {
            e.stopPropagation()
          }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (!loading && src && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
              e.preventDefault()
              void handleCopyImage()
            }
          }}
        >
          <Dialog.Title className="visually-hidden">{name || '图片预览'}</Dialog.Title>
          {(name || filePath) && (
            <Tooltip content={filePath || name || ''}>
              <div className="image-lightbox-title">
                <strong>{name || filePath}</strong>
                {filePath && filePath !== name && <span>{filePath}</span>}
              </div>
            </Tooltip>
          )}
          <Tooltip content="关闭 (Esc)" side="bottom">
            <Dialog.Close className="image-lightbox-close" aria-label="关闭预览">
              <X size={18} />
            </Dialog.Close>
          </Tooltip>
          {loading || !src ? (
            <div className="image-lightbox-loading" role="status" onClick={onClose}>
              <Loader2 size={22} className="spin-icon" />
              <span>正在读取图片…</span>
            </div>
          ) : (
            <PanZoomImageViewer
              src={src}
              alt={name || '图片预览'}
              variant="lightbox"
              enableKeyboardZoom
              onBackdropClick={onClose}
              extraControls={
                <>
                  <Tooltip content="复制图片 (Ctrl/Cmd+C)">
                    <button
                      type="button"
                      className={`image-lightbox-copy-btn${copied ? ' copied' : ''}`}
                      onClick={() => void handleCopyImage()}
                    >
                      {copied ? <Check size={14} /> : <Copy size={14} />}
                      <span>{copied ? '已复制' : '复制图片'}</span>
                    </button>
                  </Tooltip>
                  {onSaveAsArtifact && (
                    <Tooltip content={savingArtifact ? '正在存为产物…' : savedArtifact ? '已存为产物' : '存为产物'}>
                      <button
                        type="button"
                        className="lightbox-tool-btn is-labeled"
                        disabled={savingArtifact}
                        onClick={onSaveAsArtifact}
                      >
                        {savingArtifact ? (
                          <Loader2 size={14} className="spin-icon" />
                        ) : savedArtifact ? (
                          <Check size={14} />
                        ) : (
                          <Layers size={14} />
                        )}
                        <span>{savedArtifact ? '已存' : '存为产物'}</span>
                      </button>
                    </Tooltip>
                  )}
                  <Tooltip content={isDownloading ? '正在下载…' : '下载图片'}>
                    <button
                      type="button"
                      className="lightbox-tool-btn is-labeled"
                      disabled={isDownloading}
                      onClick={() => void handleDownload()}
                    >
                      {isDownloading ? <Loader2 size={14} className="spin-icon" /> : <Download size={14} />}
                      <span>下载</span>
                    </button>
                  </Tooltip>
                </>
              }
            />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
