import { useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Check, Copy, X } from 'lucide-react'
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

export function ImageLightbox({ src, name, onClose }: { src: string; name?: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<number | null>(null)
  const previousFocus = useRef<HTMLElement | null>(null)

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
            if (e.target === e.currentTarget) onClose()
          }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
              e.preventDefault()
              void handleCopyImage()
            }
          }}
        >
          <Dialog.Title className="visually-hidden">{name || '图片预览'}</Dialog.Title>
          <Tooltip content="关闭 (Esc)" side="bottom">
            <Dialog.Close className="image-lightbox-close" aria-label="关闭预览">
              <X size={18} />
            </Dialog.Close>
          </Tooltip>
          <img className="image-lightbox-img" src={src} alt={name || '图片预览'} />
          <div className="image-lightbox-bar">
            <Tooltip content="复制图片 (Ctrl/Cmd+C)"><button
              type="button"
              className={`image-lightbox-copy-btn${copied ? ' copied' : ''}`}
              onClick={() => void handleCopyImage()}
            >
              {copied ? <Check size={15} /> : <Copy size={15} />}
              <span>{copied ? '已复制到剪贴板' : '复制图片'}</span>
            </button></Tooltip>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
