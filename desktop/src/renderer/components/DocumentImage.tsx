import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Image as ImageIcon, Loader2 } from 'lucide-react'
import type { FilePreviewInput } from '@shared/ipc'
import { isFileLink } from '@shared/file-links'
import { buildDocumentImageCacheKey, documentImageCache } from '../store/document-image-cache'
import { ImageLightbox } from './ImageLightbox'
import { Tooltip } from './Tooltip'

export function DocumentImage({ src, alt = '', projectId, basePath, dataUrl }: {
  src: string
  alt?: string
  projectId?: string
  basePath?: string
  /** Already-read image content for the file preview dialog. */
  dataUrl?: string
}) {
  const [result, setResult] = useState<{ key: symbol; url?: string; error?: string } | null>(null)
  const [retry, setRetry] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const local = isFileLink(src)
  const cacheKey = local && projectId ? buildDocumentImageCacheKey(projectId, src, basePath) : ''
  const cachedUrl = !dataUrl && cacheKey ? documentImageCache.get(cacheKey) : undefined
  const key = useMemo(() => Symbol(), [src, projectId, basePath, dataUrl, retry])
  const current = result?.key === key ? result : null
  const url = dataUrl || (local ? (current?.url ?? cachedUrl) : /^https?:\/\//i.test(src) ? src : undefined)

  useEffect(() => {
    setExpanded(false)
    if (dataUrl || !local) return
    if (!projectId) {
      setResult({ key, error: '无法确定图片所属项目' })
      return
    }
    if (cachedUrl) return
    let cancelled = false
    const input: FilePreviewInput = { projectId, href: src, basePath }
    void window.desktopApi.files.readPreview(input).then((next) => {
      if (cancelled) return
      if (next.ok && next.imageDataUrl) {
        if (cacheKey) documentImageCache.set(cacheKey, next.imageDataUrl)
        setResult({ key, url: next.imageDataUrl })
      } else {
        setResult({ key, error: next.ok ? '该文件不是支持预览的图片' : next.error })
      }
    }).catch((error: unknown) => {
      if (!cancelled) setResult({ key, error: error instanceof Error ? error.message : String(error) })
    })
    return () => { cancelled = true }
  }, [key, src, projectId, basePath, dataUrl, local, cacheKey, cachedUrl])

  const error = current?.error || (!url && !local ? '不支持此图片地址' : '')
  const name = alt || '图片预览'
  return <>
    {error ? (
      <span className="document-image-status" role="alert"><ImageIcon size={16} />{name}：{error}
        <button
          type="button"
          className="text-button"
          onClick={() => {
            if (cacheKey) documentImageCache.delete(cacheKey)
            setRetry((value) => value + 1)
          }}
        >
          重试
        </button>
      </span>
    ) : !url ? (
      <span className="document-image-status" role="status"><Loader2 size={16} className="spin-icon" />正在读取图片…</span>
    ) : (
      <Tooltip content={`点击查看大图：${name}`}><button ref={triggerRef} type="button" className="document-image-trigger"
        onClick={(event) => { event.preventDefault(); event.stopPropagation(); setExpanded(true) }}>
        <img
          src={url}
          alt={name}
          className="document-image"
          loading="lazy"
          decoding="async"
          onError={() => {
            if (cacheKey) documentImageCache.delete(cacheKey)
            setResult({ key, error: '图片加载失败或格式无效' })
          }}
        />
      </button></Tooltip>
    )}
    {expanded && url && createPortal(<ImageLightbox src={url} name={name} onClose={() => setExpanded(false)} />,
      triggerRef.current?.closest('.dialog') ?? document.body)}
  </>
}
