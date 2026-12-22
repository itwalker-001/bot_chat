import { useEffect, useMemo, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Check, Code2, Copy, Download, Eye, FileCode2, FileText, Loader2, Maximize2, Minimize2, RotateCw, WrapText, X } from 'lucide-react'
import type { FilePreviewInput, FilePreviewResult } from '@shared/ipc'
import { isBrowserFileLink, parseFileLink } from '@shared/file-links'
import { documentLinkRenderer, transformDocumentUrl } from './DocumentLink'
import { DocumentImage } from './DocumentImage'
import { highlightCodeToLines } from './code-highlight'
import { Tooltip } from './Tooltip'
import { useCopy } from '../hooks/useCopy'
import { toast } from '../ui'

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
  const [activeLine, setActiveLine] = useState<number | null>(null)
  const codeContainerRef = useRef<HTMLDivElement>(null)
  const onOpenUrlRef = useRef(onOpenUrl)
  onOpenUrlRef.current = onOpenUrl
  const doc = result?.ok ? result : null

  useEffect(() => {
    let cancelled = false
    setResult(null)
    setActiveLine(null)
    void window.desktopApi.files.readPreview(request).then((next) => {
      if (cancelled) return
      if (next.ok && next.previewUrl) {
        onOpenUrlRef.current(next.previewUrl)
        return
      }
      setMode(next.ok && !next.imageDataUrl && (!next.markdown || next.line) ? 'source' : 'preview')
      setActiveLine(next.ok && next.line ? next.line : null)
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

  const highlighted = useMemo(() => {
    if (!doc || doc.imageDataUrl || mode !== 'source') return null
    return highlightCodeToLines(doc.content, filePath)
  }, [doc, filePath, mode])

  useEffect(() => {
    if (!doc?.line || mode !== 'source' || !codeContainerRef.current) return
    const target = codeContainerRef.current.querySelector<HTMLElement>(`[data-line="${doc.line}"]`)
    if (target) {
      target.scrollIntoView({ block: 'center' })
    }
  }, [doc, mode, highlighted])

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
  const lineCount = highlighted?.lines.length ?? 0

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
              {isCodeView && highlighted ? (
                <>
                  <span className="file-preview-lang-badge">{highlighted.label}</span>
                  <span className="file-preview-label">
                    {lineCount} 行{activeLine ? ` · 第 ${activeLine} 行` : ''}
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
              {doc?.markdown && (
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
                <button type="button" className="button-secondary" onClick={() => setRevision((value) => value + 1)}>重试</button>
              </div>
            ) : result.imageDataUrl ? (
              <div className="file-image-preview">
                <DocumentImage src={request.href} alt={fileName} dataUrl={result.imageDataUrl} />
              </div>
            ) : mode === 'source' && highlighted ? (
              <div
                ref={codeContainerRef}
                className={`code-viewer${wordWrap ? ' is-wrapped' : ''}`}
                role="region"
                aria-label={`${fileName} 源码（只读）`}
                tabIndex={0}
              >
                {result.content.length === 0 ? (
                  <div className="code-viewer-empty">空文件</div>
                ) : (
                  <table className="code-viewer-table">
                    <tbody>
                      {highlighted.lines.map((lineHtml, idx) => {
                        const lineNo = idx + 1
                        const isHighlightedLine = activeLine === lineNo
                        return (
                          <tr
                            key={lineNo}
                            data-line={lineNo}
                            className={`code-viewer-row${isHighlightedLine ? ' is-active' : ''}`}
                          >
                            <td className="code-viewer-gutter">
                              <button
                                type="button"
                                className="code-viewer-line-btn"
                                onClick={() => setActiveLine((prev) => (prev === lineNo ? null : lineNo))}
                                aria-label={`第 ${lineNo} 行`}
                              >
                                {lineNo}
                              </button>
                            </td>
                            <td className="code-viewer-cell">
                              <code
                                className="code-viewer-line hljs"
                                dangerouslySetInnerHTML={{ __html: lineHtml || '\u00a0' }}
                              />
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            ) : (
              <div className="markdown-preview doc-dialog-preview">
                {result.content.trim() ? (
                  <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml urlTransform={transformDocumentUrl}
                    components={{ img: ({ src, alt }) => <DocumentImage src={typeof src === 'string' ? src : ''} alt={alt}
                      projectId={request.projectId} basePath={result.path} />,
                      a: documentLinkRenderer(onOpenUrl, (href) => {
                      if (isBrowserFileLink(href) && onOpenFile) {
                        onOpenFile({ projectId: request.projectId, href, basePath: result.path })
                        return
                      }
                      setResult(null)
                      setRequest({ projectId: request.projectId, href, basePath: result.path })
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
