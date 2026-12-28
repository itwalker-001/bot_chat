import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { File as PierreFile, Virtualizer, WorkerPoolContextProvider, type FileContents, type SelectedLineRange } from '@pierre/diffs/react'
import DiffWorker from '@pierre/diffs/worker/worker.js?worker'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Check, Code2, Copy, Download, ExternalLink, Eye, FileCode2, FileText, Loader2, Maximize2, Minimize2, RotateCw, WrapText, X } from 'lucide-react'
import type { FilePreviewInput, FilePreviewResult } from '@shared/ipc'
import { isBrowserFileLink, parseFileLink } from '@shared/file-links'
import { documentLinkRenderer, transformDocumentUrl } from './DocumentLink'
import { DocumentImage } from './DocumentImage'
import { renderMarkdownPre } from './MarkdownCodeBlock'
import { detectCodeLanguage } from './code-highlight'
import { ImageLightbox } from './ImageLightbox'
import { PanZoomImageViewer } from './PanZoomImageViewer'
import { Tooltip } from './Tooltip'
import { useCopy } from '../hooks/useCopy'
import { toast } from '../ui'

const FILE_WORKER_POOL_OPTIONS = {
  workerFactory: () => new DiffWorker(),
  poolSize: 1,
  totalASTLRUCacheSize: 10,
}

const FILE_HIGHLIGHTER_OPTIONS = {
  theme: {
    dark: 'github-dark-default' as const,
    light: 'github-light-default' as const,
  },
}

function readDocumentThemeMode(): 'light' | 'dark' {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
}

export function FilePreviewDialog({ input, onClose, onOpenUrl, onOpenFile }: {
  input: FilePreviewInput
  onClose: () => void
  onOpenUrl: (url: string, opts?: { external?: boolean }) => void
  onOpenFile?: (input: FilePreviewInput) => void
}) {
  const [request, setRequest] = useState(input)
  const [result, setResult] = useState<FilePreviewResult | null>(null)
  const [mode, setMode] = useState<'preview' | 'source'>('preview')
  const [revision, setRevision] = useState(0)
  const [wordWrap, setWordWrap] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const { copied, copy } = useCopy()
  const [selectedLines, setSelectedLines] = useState<SelectedLineRange | null>(null)
  const [themeMode, setThemeMode] = useState<'light' | 'dark'>(readDocumentThemeMode)
  const scrolledTargetLineRef = useRef<string | null>(null)
  const onOpenUrlRef = useRef(onOpenUrl)
  onOpenUrlRef.current = onOpenUrl
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const doc = result?.ok ? result : null

  useEffect(() => {
    const root = document.documentElement
    const observer = new MutationObserver(() => {
      setThemeMode(readDocumentThemeMode())
    })
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    let cancelled = false
    setResult(null)
    setSelectedLines(null)
    scrolledTargetLineRef.current = null
    void window.desktopApi.files.readPreview(request).then((next) => {
      if (cancelled) return
      if (next.ok && next.previewUrl && /\.pdf$/i.test(next.path)) {
        onOpenUrlRef.current(next.previewUrl)
        onCloseRef.current()
        return
      }
      const isRichPreviewable = next.ok && !next.imageDataUrl && (
        next.markdown ||
        /\.html?$/i.test(next.path) ||
        /\.svg$/i.test(next.path)
      )
      setMode(isRichPreviewable && !next.line ? 'preview' : 'source')
      setSelectedLines(next.ok && next.line ? { start: next.line, end: next.line } : null)
      setResult(next)
    }).catch((error: unknown) => {
      if (!cancelled) setResult({ ok: false, error: error instanceof Error ? error.message : String(error) })
    })
    return () => { cancelled = true }
  }, [request, revision])

  let pendingPath = request.href
  try {
    pendingPath = parseFileLink(request.href).path
  } catch {
    // Keep malformed links visible so the read failure can explain the problem.
  }
  const filePath = doc?.path ?? pendingPath
  const fileName = filePath.split(/[\\/]/).pop() || filePath
  const isHtmlDoc = Boolean(doc && !doc.imageDataUrl && /\.html?$/i.test(doc.path))
  const isSvgDoc = Boolean(doc && !doc.imageDataUrl && /\.svg$/i.test(doc.path))
  const supportsPreviewToggle = Boolean(doc && !doc.imageDataUrl && (doc.markdown || isHtmlDoc || isSvgDoc))

  const [svgBlobUrl, setSvgBlobUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!isSvgDoc || !doc) {
      setSvgBlobUrl(null)
      return
    }
    const url = URL.createObjectURL(new Blob([doc.content], { type: 'image/svg+xml' }))
    setSvgBlobUrl(url)
    return () => {
      URL.revokeObjectURL(url)
    }
  }, [isSvgDoc, doc])

  const langLabel = useMemo(() => detectCodeLanguage(filePath).label, [filePath])
  const lineCount = useMemo(() => {
    if (!doc || doc.imageDataUrl || mode !== 'source') return 0
    if (doc.content.length === 0) return 0
    return doc.content.replace(/\r\n/g, '\n').split('\n').length
  }, [doc, mode])

  const pierreFile: FileContents | null = useMemo(() => {
    if (!doc || doc.imageDataUrl || mode !== 'source') return null
    return {
      name: filePath,
      contents: doc.content,
    }
  }, [doc, filePath, mode])

  const handlePostRender = useCallback(
    (node: HTMLElement) => {
      if (!doc?.line) return
      const key = `${doc.path}:${doc.line}:${revision}`
      if (scrolledTargetLineRef.current === key) return
      const target =
        node.shadowRoot?.querySelector<HTMLElement>(`[data-line="${doc.line}"]`) ??
        node.querySelector<HTMLElement>(`[data-line="${doc.line}"]`)
      if (target) {
        scrolledTargetLineRef.current = key
        target.scrollIntoView({ block: 'center' })
      }
    },
    [doc?.line, doc?.path, revision],
  )

  const pierreOptions = useMemo(
    () => ({
      theme: {
        dark: 'github-dark-default' as const,
        light: 'github-light-default' as const,
      },
      themeType: themeMode,
      overflow: wordWrap ? ('wrap' as const) : ('scroll' as const),
      disableFileHeader: true,
      enableLineSelection: true,
      onLineSelected: (range: SelectedLineRange | null) => {
        setSelectedLines(range)
      },
      onPostRender: handlePostRender,
    }),
    [themeMode, wordWrap, handlePostRender],
  )

  async function handleCopy() {
    if (!doc || doc.imageDataUrl) return
    await copy(doc.content)
  }

  async function handleDownload() {
    if (downloading) return
    setDownloading(true)
    try {
      const res = await window.desktopApi.files.download(request)
      if (!res.ok) {
        toast.error(res.error || '下载文件失败')
      } else if (!res.canceled) {
        toast.success(`已保存到 ${res.savedPath}`)
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setDownloading(false)
    }
  }

  const isCodeView = Boolean(doc && !doc.imageDataUrl && mode === 'source')
  const selectedLineSummary = selectedLines
    ? selectedLines.start === selectedLines.end
      ? ` · 第 ${selectedLines.start} 行`
      : ` · 第 ${Math.min(selectedLines.start, selectedLines.end)}–${Math.max(selectedLines.start, selectedLines.end)} 行`
    : ''

  if (result?.ok && result.imageDataUrl) {
    return (
      <ImageLightbox
        src={result.imageDataUrl}
        name={fileName}
        filePath={filePath}
        downloading={downloading}
        onDownload={() => void handleDownload()}
        onClose={onClose}
      />
    )
  }

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className={`dialog doc-dialog file-preview-dialog${fullscreen ? ' is-fullscreen' : ''}`}>
          <div className="dialog-head doc-dialog-head">
            <div className="file-preview-heading">
              <Dialog.Title className="dialog-title-inline">
                {doc && !doc.markdown && !doc.imageDataUrl ? <FileCode2 size={16} /> : <FileText size={16} />}
                {fileName}
              </Dialog.Title>
              <Tooltip content={filePath}><Dialog.Description className="file-preview-path" >{filePath}</Dialog.Description></Tooltip>
            </div>
            <div className="file-preview-head-actions">
              <Tooltip content={fullscreen ? '退出全屏' : '全屏预览'}>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={fullscreen ? '退出全屏' : '全屏预览'}
                  aria-pressed={fullscreen}
                  onClick={() => setFullscreen((prev) => !prev)}
                >
                  {fullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
                </button>
              </Tooltip>
              <Dialog.Close className="icon-btn" aria-label="关闭文件预览"><X size={18} /></Dialog.Close>
            </div>
          </div>
          <div className="doc-dialog-toolbar">
            <div className="file-preview-meta">
              {isCodeView ? (
                <>
                  <span className="file-preview-lang-badge">{langLabel}</span>
                  <span className="file-preview-label">
                    {lineCount} 行{selectedLineSummary}
                  </span>
                </>
              ) : (
                <span className="file-preview-label">文件预览{doc?.line ? ` · 第 ${doc.line} 行` : ''}</span>
              )}
            </div>
            <div className="markdown-modes" role="group" aria-label="文件视图">
              <Tooltip content="重新读取"><button type="button" className="icon-btn"  aria-label="重新读取文件"
                disabled={!result} onClick={() => setRevision((value) => value + 1)}><RotateCw size={15} /></button></Tooltip>
              <Tooltip content={downloading ? '正在下载…' : '下载文件'}><button
                type="button"
                className="icon-btn"
                aria-label="下载文件"
                disabled={downloading}
                onClick={() => void handleDownload()}
              >
                {downloading ? <Loader2 size={15} className="spin-icon" /> : <Download size={15} />}
              </button></Tooltip>
              {isCodeView && (
                <>
                  <Tooltip content={wordWrap ? '取消自动换行' : '自动换行'}><button
                    type="button"
                    className={wordWrap ? 'selected-tool' : ''}
                    aria-label="切换自动换行"
                    aria-pressed={wordWrap}
                    onClick={() => setWordWrap((prev) => !prev)}
                  >
                    <WrapText size={15} />
                  </button></Tooltip>
                  <Tooltip content={copied ? '已复制全文' : '复制全文'}><button
                    type="button"
                    className={copied ? 'selected-tool' : ''}
                    aria-label="复制全文"
                    onClick={() => void handleCopy()}
                  >
                    {copied ? <Check size={15} /> : <Copy size={15} />}
                  </button></Tooltip>
                </>
              )}
              {isHtmlDoc && doc?.previewUrl && (
                <Tooltip content="在右侧内置浏览器打开">
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="在右侧内置浏览器打开"
                    onClick={() => {
                      onOpenUrl(doc.previewUrl!)
                      onClose()
                    }}
                  >
                    <ExternalLink size={15} />
                  </button>
                </Tooltip>
              )}
              {supportsPreviewToggle && (
                <>
                  <Tooltip content="预览"><button type="button" className={mode === 'preview' ? 'selected-tool' : ''}
                     aria-label="预览" aria-pressed={mode === 'preview'} onClick={() => setMode('preview')}><Eye size={15} /></button></Tooltip>
                  <Tooltip content="源码"><button type="button" className={mode === 'source' ? 'selected-tool' : ''}
                     aria-label="查看源码" aria-pressed={mode === 'source'} onClick={() => setMode('source')}><Code2 size={15} /></button></Tooltip>
                </>
              )}
            </div>
          </div>
          <div className="doc-dialog-body">
            {!result ? (
              <div className="file-preview-status" role="status"><Loader2 size={20} className="spin-icon" />正在读取文件…</div>
            ) : !result.ok ? (
              <div className="file-preview-status" role="alert">
                <p>{result.error}</p>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="button-primary"
                    disabled={downloading}
                    onClick={() => void handleDownload()}
                  >
                    {downloading ? '正在下载…' : '下载文件'}
                  </button>
                  <button type="button" className="button-secondary" onClick={() => setRevision((value) => value + 1)}>重试</button>
                </div>
              </div>
            ) : mode === 'source' && pierreFile ? (
              <div
                className="file-pierre-viewer"
                role="region"
                aria-label={`${fileName} 源码（只读）`}
                tabIndex={0}
              >
                {result.content.length === 0 ? (
                  <div className="code-viewer-empty">空文件</div>
                ) : (
                  <WorkerPoolContextProvider
                    poolOptions={FILE_WORKER_POOL_OPTIONS}
                    highlighterOptions={FILE_HIGHLIGHTER_OPTIONS}
                  >
                    <Virtualizer className="file-pierre-virtualizer">
                      <PierreFile
                        file={pierreFile}
                        options={pierreOptions}
                        selectedLines={selectedLines}
                      />
                    </Virtualizer>
                  </WorkerPoolContextProvider>
                )}
              </div>
            ) : isHtmlDoc ? (
              <div className="file-html-preview">
                {result.previewUrl ? (
                  <webview
                    key={`${result.previewUrl}:${revision}`}
                    className="file-html-webview"
                    src={result.previewUrl}
                    partition="persist:preview"
                  />
                ) : (
                  <iframe
                    title={fileName}
                    className="file-html-webview"
                    srcDoc={result.content}
                    sandbox="allow-scripts"
                  />
                )}
              </div>
            ) : isSvgDoc && svgBlobUrl ? (
              <div className="file-image-preview">
                <PanZoomImageViewer src={svgBlobUrl} alt={fileName} />
              </div>
            ) : (
              <div className="markdown-preview doc-dialog-preview">
                {result.content.trim() ? (
                  <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml urlTransform={transformDocumentUrl}
                    components={{ pre: renderMarkdownPre, img: ({ src, alt }) => <DocumentImage src={typeof src === 'string' ? src : ''} alt={alt}
                      projectId={request.projectId} basePath={result.path} artifactSourceId={request.artifactSourceId} artifactId={request.artifactId} />,
                      a: documentLinkRenderer(onOpenUrl, (href) => {
                      if (isBrowserFileLink(href) && onOpenFile) {
                        onOpenFile({
                          projectId: request.projectId,
                          href,
                          basePath: result.path,
                          artifactSourceId: request.artifactSourceId,
                          artifactId: request.artifactId,
                        })
                        return
                      }
                      setResult(null)
                      setRequest({
                        projectId: request.projectId,
                        href,
                        basePath: result.path,
                        artifactSourceId: request.artifactSourceId,
                        artifactId: request.artifactId,
                      })
                    }) }}>{result.content}</ReactMarkdown>
                ) : <span className="markdown-empty">空文件</span>}
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
