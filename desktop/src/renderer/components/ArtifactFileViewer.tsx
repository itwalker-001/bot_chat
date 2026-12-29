import { useEffect, useMemo, useState } from 'react'
import { File as PierreFile, Virtualizer, WorkerPoolContextProvider, type FileContents } from '@pierre/diffs/react'
import DiffWorker from '@pierre/diffs/worker/worker.js?worker'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { renderMarkdownPre } from './MarkdownCodeBlock'
import {
  ArrowLeft,
  Check,
  Code2,
  Copy,
  CornerDownLeft,
  Download,
  ExternalLink,
  Eye,
  Link2,
  Loader2,
  Paperclip,
  Pencil,
  RotateCw,
  WrapText,
  X,
} from 'lucide-react'
import type { FilePreviewInput, FilePreviewResult } from '@shared/ipc'
import { isBrowserFileLink } from '@shared/file-links'
import { isSvgPath } from '@shared/image-preview'
import type { ArtifactRef, ArtifactShareScope, Conversation, Person } from '@shared/types'
import { ArtifactShareControl } from './ArtifactShareControl'
import { DocumentImage } from './DocumentImage'
import { documentLinkRenderer, transformDocumentUrl } from './DocumentLink'
import { PanZoomImageViewer } from './PanZoomImageViewer'
import { Tooltip } from './Tooltip'
import { useCopy } from '../hooks/useCopy'
import { toast } from '../ui'

const VIEWER_WORKER_POOL_OPTIONS = {
  workerFactory: () => new DiffWorker(),
  poolSize: 1,
  totalASTLRUCacheSize: 10,
}

const VIEWER_HIGHLIGHTER_OPTIONS = {
  theme: {
    dark: 'github-dark-default' as const,
    light: 'github-light-default' as const,
  },
}

export interface ArtifactFileViewerProps {
  title: string
  fileInput: FilePreviewInput
  themeMode: 'light' | 'dark'
  simpleMode?: boolean
  artifact?: ArtifactRef
  projectBots: Person[]
  projectGroups: Conversation[]
  defaultBotId?: string
  defaultGroupId?: string
  onBack: () => void
  onOpenUrl: (url: string, opts?: { external?: boolean; title?: string }) => void
  onChangeShare?: (
    artifact: ArtifactRef,
    next: {
      shareScope: ArtifactShareScope
      sharedBotId?: string | null
      sharedGroupId?: string | null
    },
  ) => void | Promise<void>
  onQuoteToComposer?: () => void | Promise<void>
  onInsertTextToComposer?: (text: string) => void
  onRename?: (artifact: ArtifactRef, title: string) => Promise<boolean | void>
  onOpenWebShare?: () => void
  isWebShared?: boolean
}

export function ArtifactFileViewer({
  title,
  fileInput,
  themeMode,
  simpleMode = false,
  artifact,
  projectBots,
  projectGroups,
  defaultBotId,
  defaultGroupId,
  onBack,
  onOpenUrl,
  onChangeShare,
  onQuoteToComposer,
  onInsertTextToComposer,
  onRename,
  onOpenWebShare,
  isWebShared = false,
}: ArtifactFileViewerProps) {
  const [request, setRequest] = useState<FilePreviewInput>(fileInput)
  const [result, setResult] = useState<FilePreviewResult | null>(null)
  const [mode, setMode] = useState<'preview' | 'source'>('preview')
  const [revision, setRevision] = useState(0)
  const [wordWrap, setWordWrap] = useState(true)
  const [downloading, setDownloading] = useState(false)
  const [isRenaming, setIsRenaming] = useState(false)
  const [renameDraft, setRenameDraft] = useState(title)
  const [renamingBusy, setRenamingBusy] = useState(false)
  const { copied, copy } = useCopy()

  useEffect(() => {
    setIsRenaming(false)
    setRenameDraft(title)
  }, [artifact?.id, title])

  async function commitRename() {
    if (!artifact || !onRename || renamingBusy) return
    const next = renameDraft.trim()
    if (!next || next === title) {
      setIsRenaming(false)
      setRenameDraft(title)
      return
    }
    setRenamingBusy(true)
    try {
      const ok = await onRename(artifact, next)
      if (ok !== false) {
        setIsRenaming(false)
      }
    } finally {
      setRenamingBusy(false)
    }
  }

  useEffect(() => {
    setRequest(fileInput)
  }, [fileInput])

  useEffect(() => {
    let cancelled = false
    setResult(null)
    void window.desktopApi.files
      .readPreview(request)
      .then((next) => {
        if (cancelled) return
        if (next.ok && next.previewUrl && /\.pdf$/i.test(next.path)) {
          onOpenUrl(next.previewUrl, { title })
          return
        }
        const nextIsSvg = next.ok && isSvgPath(next.path)
        const isRich =
          next.ok &&
          ((!next.imageDataUrl && (next.markdown || /\.html?$/i.test(next.path))) ||
            (nextIsSvg && Boolean(next.imageDataUrl || next.content)))
        setMode(isRich ? 'preview' : 'source')
        setResult(next)
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setResult({ ok: false, error: error instanceof Error ? error.message : String(error) })
        }
      })
    return () => {
      cancelled = true
    }
  }, [request, revision, onOpenUrl, title])

  const doc = result?.ok ? result : null
  const filePath = doc?.path ?? request.href
  const isSvgDoc = Boolean(doc && isSvgPath(doc.path))
  const isRasterImage = Boolean(doc && doc.imageDataUrl && !isSvgDoc)
  const isHtmlDoc = Boolean(doc && !doc.imageDataUrl && /\.html?$/i.test(doc.path))
  const supportsToggle = Boolean(
    doc && ((!doc.imageDataUrl && (doc.markdown || isHtmlDoc)) || (isSvgDoc && doc.content.length > 0)),
  )

  const [svgBlobUrl, setSvgBlobUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!isSvgDoc || !doc || doc.imageDataUrl) {
      setSvgBlobUrl(null)
      return
    }
    const url = URL.createObjectURL(new Blob([doc.content], { type: 'image/svg+xml' }))
    setSvgBlobUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [isSvgDoc, doc])

  const pierreFile: FileContents | null = useMemo(() => {
    if (!doc || isRasterImage || mode !== 'source') return null
    return { name: filePath, contents: doc.content }
  }, [doc, isRasterImage, filePath, mode])

  const pierreOptions = useMemo(
    () => ({
      theme: {
        dark: 'github-dark-default' as const,
        light: 'github-light-default' as const,
      },
      themeType: themeMode,
      overflow: wordWrap ? ('wrap' as const) : ('scroll' as const),
      disableFileHeader: true,
    }),
    [themeMode, wordWrap],
  )

  async function handleDownload() {
    if (downloading) return
    setDownloading(true)
    try {
      const res = await window.desktopApi.files.download(request)
      if (!res.ok) toast.error(res.error || '保存文件失败')
      else if (!res.canceled) toast.success(`已保存到 ${res.savedPath}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setDownloading(false)
    }
  }

  const fileName = useMemo(() => filePath.split(/[\\/]/).pop() || filePath, [filePath])
  const showSubtitle = useMemo(() => {
    const cleanTitle = title.trim().toLowerCase()
    const baseName = fileName.replace(/\.[^.]+$/, '').trim().toLowerCase()
    if (!baseName) return false
    if (baseName === cleanTitle) return false
    // Skip redundant subtitle when filename is just a prefix/truncation of the title (e.g. message-saved markdown).
    const prefix = cleanTitle.slice(0, Math.min(8, cleanTitle.length))
    if (prefix.length >= 4 && baseName.startsWith(prefix)) return false
    return true
  }, [title, fileName])
  const hasSecondaryBar = Boolean(
    (artifact && onChangeShare) ||
      onQuoteToComposer ||
      (onInsertTextToComposer && doc && !isRasterImage && doc.content.trim()) ||
      onOpenWebShare ||
      supportsToggle ||
      mode === 'source',
  )

  return (
    <div className="artifact-viewer-shell">
      <div className="artifact-viewer-toolbar">
        <div className="artifact-viewer-top-row">
          <div className="artifact-viewer-nav">
            <Tooltip content="返回产物列表">
              <button type="button" className="icon-btn" aria-label="返回产物列表" onClick={onBack}>
                <ArrowLeft size={15} />
              </button>
            </Tooltip>
            <div className="artifact-viewer-title-block">
              {isRenaming && artifact && onRename ? (
                <div className="artifact-viewer-rename-row">
                  <input
                    type="text"
                    className="artifacts-rename-input"
                    value={renameDraft}
                    maxLength={160}
                    autoFocus
                    disabled={renamingBusy}
                    aria-label="重命名产物"
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        void commitRename()
                      } else if (e.key === 'Escape') {
                        e.preventDefault()
                        setIsRenaming(false)
                        setRenameDraft(title)
                      }
                    }}
                  />
                  <Tooltip content="保存名称">
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="保存名称"
                      disabled={renamingBusy || !renameDraft.trim()}
                      onClick={() => void commitRename()}
                    >
                      <Check size={13} />
                    </button>
                  </Tooltip>
                  <Tooltip content="取消">
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="取消重命名"
                      disabled={renamingBusy}
                      onClick={() => {
                        setIsRenaming(false)
                        setRenameDraft(title)
                      }}
                    >
                      <X size={13} />
                    </button>
                  </Tooltip>
                </div>
              ) : (
                <div className="artifact-viewer-title-row">
                  <strong
                    title={artifact && onRename ? `${title}（双击可重命名）\n${filePath}` : `${title}\n${filePath}`}
                    onDoubleClick={() => {
                      if (artifact && onRename) {
                        setRenameDraft(title)
                        setIsRenaming(true)
                      }
                    }}
                  >
                    {title}
                  </strong>
                  {artifact && onRename && (
                    <Tooltip content="重命名产物">
                      <button
                        type="button"
                        className="icon-btn artifact-viewer-rename-trigger"
                        aria-label="重命名产物"
                        onClick={() => {
                          setRenameDraft(title)
                          setIsRenaming(true)
                        }}
                      >
                        <Pencil size={12} />
                      </button>
                    </Tooltip>
                  )}
                </div>
              )}
              {showSubtitle && !isRenaming && <span title={filePath}>{fileName}</span>}
            </div>
          </div>
          <div className="artifact-viewer-utility-actions">
            {doc && !isRasterImage && (!isSvgDoc || doc.content.length > 0) && (
              <Tooltip content={copied ? '已复制' : '复制内容'}>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="复制内容"
                  onClick={() => void copy(doc.content)}
                >
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                </button>
              </Tooltip>
            )}
            <Tooltip content="下载到本地">
              <button
                type="button"
                className="icon-btn"
                aria-label="下载文件"
                disabled={downloading}
                onClick={() => void handleDownload()}
              >
                {downloading ? <Loader2 size={13} className="spin-icon" /> : <Download size={13} />}
              </button>
            </Tooltip>
            <Tooltip content="刷新">
              <button
                type="button"
                className="icon-btn"
                aria-label="刷新"
                onClick={() => setRevision((v) => v + 1)}
              >
                <RotateCw size={13} />
              </button>
            </Tooltip>
            {isHtmlDoc && doc?.previewUrl && (
              <Tooltip content="在内置浏览器中打开">
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="在内置浏览器中打开"
                  onClick={() => onOpenUrl(doc.previewUrl!, { title })}
                >
                  <ExternalLink size={13} />
                </button>
              </Tooltip>
            )}
          </div>
        </div>

        {hasSecondaryBar && (
          <div className="artifact-viewer-action-row">
            <div className="artifact-viewer-actions-left">
              {artifact && onChangeShare && (
                <ArtifactShareControl
                  artifact={artifact}
                  projectBots={projectBots}
                  projectGroups={projectGroups}
                  defaultBotId={defaultBotId}
                  defaultGroupId={defaultGroupId}
                  simpleMode={simpleMode}
                  compact
                  onChangeShare={onChangeShare}
                />
              )}
              {onQuoteToComposer && (
                <Tooltip content={simpleMode ? '作为文件附件引用到当前输入框' : '作为文件附件引用到当前输入框（支持跨 Bot 与远端主机）'}>
                  <button
                    type="button"
                    className="artifact-quote-btn"
                    onClick={() => void onQuoteToComposer()}
                  >
                    <Paperclip size={12} />
                    <span>引用附件</span>
                  </button>
                </Tooltip>
              )}
              {onInsertTextToComposer && doc && !isRasterImage && doc.content.trim() && (
                <Tooltip content="将正文直接插入当前输入框">
                  <button
                    type="button"
                    className="artifact-quote-btn"
                    onClick={() => {
                      onInsertTextToComposer(doc.content)
                      toast.success('已插入正文到输入框')
                    }}
                  >
                    <CornerDownLeft size={12} />
                    <span>插入正文</span>
                  </button>
                </Tooltip>
              )}
              {onOpenWebShare && (
                <Tooltip content={isWebShared ? '网页外链已开启（点击管理链接）' : '生成网页外链供查看或下载'}>
                  <button
                    type="button"
                    className={`artifact-quote-btn ${isWebShared ? 'is-web-shared' : ''}`}
                    onClick={onOpenWebShare}
                  >
                    <Link2 size={12} />
                    <span>{isWebShared ? '外链中' : '网页外链'}</span>
                  </button>
                </Tooltip>
              )}
            </div>
            <div className="artifact-viewer-actions-right">
              {mode === 'source' && (
                <Tooltip content={wordWrap ? '取消自动换行' : '自动换行'}>
                  <button
                    type="button"
                    className={`icon-btn ${wordWrap ? 'is-active' : ''}`}
                    aria-label="自动换行"
                    onClick={() => setWordWrap((v) => !v)}
                  >
                    <WrapText size={13} />
                  </button>
                </Tooltip>
              )}
              {supportsToggle && (
                <div className="artifact-mode-switch" role="group" aria-label="阅读模式">
                  <Tooltip content="预览">
                    <button
                      type="button"
                      className={mode === 'preview' ? 'is-active' : ''}
                      aria-label="预览"
                      onClick={() => setMode('preview')}
                    >
                      <Eye size={13} />
                    </button>
                  </Tooltip>
                  <Tooltip content="源码">
                    <button
                      type="button"
                      className={mode === 'source' ? 'is-active' : ''}
                      aria-label="源码"
                      onClick={() => setMode('source')}
                    >
                      <Code2 size={13} />
                    </button>
                  </Tooltip>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="artifact-viewer-body">
        {!result ? (
          <div className="file-preview-status" role="status">
            <Loader2 size={18} className="spin-icon" />
            <span>正在读取产物…</span>
          </div>
        ) : !result.ok ? (
          <div className="file-preview-status" role="alert">
            <p>{result.error}</p>
            <button type="button" className="button-secondary" onClick={() => setRevision((v) => v + 1)}>
              重试
            </button>
          </div>
        ) : isRasterImage && result.imageDataUrl ? (
          <div className="file-image-preview">
            <PanZoomImageViewer src={result.imageDataUrl} alt={title} />
          </div>
        ) : mode === 'source' && pierreFile ? (
          <div className="file-pierre-viewer" role="region" aria-label={`${title} 源码`}>
            {result.content.length === 0 ? (
              <div className="code-viewer-empty">空文件</div>
            ) : (
              <WorkerPoolContextProvider
                poolOptions={VIEWER_WORKER_POOL_OPTIONS}
                highlighterOptions={VIEWER_HIGHLIGHTER_OPTIONS}
              >
                <Virtualizer className="file-pierre-virtualizer">
                  <PierreFile file={pierreFile} options={pierreOptions} />
                </Virtualizer>
              </WorkerPoolContextProvider>
            )}
          </div>
        ) : isSvgDoc && (result.imageDataUrl || svgBlobUrl) ? (
          <div className="file-image-preview">
            <PanZoomImageViewer src={result.imageDataUrl || svgBlobUrl!} alt={title} />
          </div>
        ) : isHtmlDoc ? (
          <div className="file-preview-status">
            <p>HTML 原型需在内置浏览器中交互预览，或切换至「源码」查看代码。</p>
            <div style={{ display: 'flex', gap: 8 }}>
              {doc?.previewUrl && (
                <button
                  type="button"
                  className="button-primary"
                  onClick={() => onOpenUrl(doc.previewUrl!, { title })}
                >
                  <ExternalLink size={13} /> 在内置浏览器中打开
                </button>
              )}
              <button type="button" className="button-secondary" onClick={() => setMode('source')}>
                <Code2 size={13} /> 查看源码
              </button>
            </div>
          </div>
        ) : (
          <div className="markdown-preview artifact-viewer-markdown">
            {result.content.trim() ? (
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                skipHtml
                urlTransform={transformDocumentUrl}
                components={{
                  pre: renderMarkdownPre,
                  img: ({ src, alt }) => (
                    <DocumentImage
                      src={typeof src === 'string' ? src : ''}
                      alt={alt}
                      projectId={request.projectId}
                      basePath={result.path}
                      artifactSourceId={request.artifactSourceId}
                      artifactId={request.artifactId}
                    />
                  ),
                  a: documentLinkRenderer(onOpenUrl, (href) => {
                    if (isBrowserFileLink(href)) {
                      void window.desktopApi.files
                        .readPreview({
                          projectId: request.projectId,
                          href,
                          basePath: result.path,
                          artifactSourceId: request.artifactSourceId,
                          artifactId: request.artifactId,
                        })
                        .then((next) => {
                          if (next.ok && next.previewUrl) onOpenUrl(next.previewUrl)
                        })
                      return
                    }
                    setRequest({
                      projectId: request.projectId,
                      href,
                      basePath: result.path,
                      artifactSourceId: request.artifactSourceId,
                      artifactId: request.artifactId,
                    })
                  }),
                }}
              >
                {result.content}
              </ReactMarkdown>
            ) : (
              <span className="markdown-empty">空文件</span>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
