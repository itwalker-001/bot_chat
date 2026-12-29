import { useEffect, useMemo, useState } from 'react'
import { Image as ImageIcon, Loader2 } from 'lucide-react'
import { toast } from '../ui'
import type { FilePreviewInput } from '@shared/ipc'
import { isFileLink } from '@shared/file-links'
import { buildDocumentImageCacheKey, documentImageCache } from '../store/document-image-cache'
import { ImageLightbox } from './ImageLightbox'
import { Tooltip } from './Tooltip'

export function DocumentImage({ src, alt = '', projectId, basePath, artifactSourceId, artifactId, dataUrl, onSaveAsArtifact }: {
  src: string
  alt?: string
  projectId?: string
  basePath?: string
  artifactSourceId?: string
  artifactId?: string
  /** Already-read image content for the file preview dialog. */
  dataUrl?: string
  onSaveAsArtifact?: (input: FilePreviewInput & { title?: string; forceLocal?: boolean }) => Promise<boolean>
}) {
  const [result, setResult] = useState<{ key: symbol; url?: string; error?: string } | null>(null)
  const [retry, setRetry] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [savingArtifact, setSavingArtifact] = useState(false)
  const [savedArtifact, setSavedArtifact] = useState(false)
  const local = isFileLink(src)
  const cacheKey = local && projectId ? buildDocumentImageCacheKey(projectId, src, basePath) : ''
  const cachedUrl = !dataUrl && cacheKey ? documentImageCache.get(cacheKey) : undefined
  const key = useMemo(() => Symbol(), [src, projectId, basePath, dataUrl, retry])
  const current = result?.key === key ? result : null
  const url = dataUrl || (local ? (current?.url ?? cachedUrl) : /^https?:\/\//i.test(src) ? src : undefined)
  const canSaveAsArtifact = Boolean(onSaveAsArtifact && local && projectId && !artifactId && !artifactSourceId)

  async function handleDownload() {
    if (!local || !projectId || downloading) return
    setDownloading(true)
    try {
      const res = await window.desktopApi.files.download({
        projectId,
        href: src,
        basePath,
        artifactSourceId,
        artifactId,
      })
      if (!res.ok) {
        toast.error(res.error || '下载图片失败')
      } else if (!res.canceled) {
        toast.success(`已保存到 ${res.savedPath}`)
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setDownloading(false)
    }
  }

  async function handleSaveAsArtifact() {
    if (!onSaveAsArtifact || !projectId || savingArtifact) return
    setSavingArtifact(true)
    try {
      const ok = await onSaveAsArtifact({
        projectId,
        href: src,
        basePath,
        artifactSourceId,
        artifactId,
      })
      if (ok) {
        setSavedArtifact(true)
        window.setTimeout(() => setSavedArtifact(false), 2000)
      }
    } finally {
      setSavingArtifact(false)
    }
  }

  useEffect(() => {
    setExpanded(false)
    if (dataUrl || !local) return
    if (!projectId) {
      setResult({ key, error: '无法确定图片所属项目' })
      return
    }
    if (cachedUrl) return
    let cancelled = false
    const input: FilePreviewInput = { projectId, href: src, basePath, artifactSourceId, artifactId }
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
  }, [key, src, projectId, basePath, artifactSourceId, artifactId, dataUrl, local, cacheKey, cachedUrl])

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
      <Tooltip content={`点击查看大图：${name}`}><button type="button" className="document-image-trigger"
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
    {expanded && url && (
      <ImageLightbox
        src={url}
        name={name}
        filePath={local ? src : undefined}
        downloading={downloading}
        onDownload={local && projectId ? () => void handleDownload() : undefined}
        savingArtifact={savingArtifact}
        savedArtifact={savedArtifact}
        onSaveAsArtifact={canSaveAsArtifact ? () => void handleSaveAsArtifact() : undefined}
        onClose={() => setExpanded(false)}
      />
    )}
  </>
}
