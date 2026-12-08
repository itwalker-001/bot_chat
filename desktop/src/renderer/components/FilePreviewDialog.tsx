import { useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Code2, Eye, FileText, Loader2, RotateCw, X } from 'lucide-react'
import type { FilePreviewInput, FilePreviewResult } from '@shared/ipc'
import { isBrowserFileLink, parseFileLink } from '@shared/file-links'
import { documentLinkRenderer, transformDocumentUrl } from './DocumentLink'
import { DocumentImage } from './DocumentImage'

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
  const sourceRef = useRef<HTMLTextAreaElement>(null)
  const onOpenUrlRef = useRef(onOpenUrl)
  onOpenUrlRef.current = onOpenUrl
  const doc = result?.ok ? result : null

  useEffect(() => {
    let cancelled = false
    setResult(null)
    void window.desktopApi.files.readPreview(request).then((next) => {
      if (cancelled) return
      if (next.ok && next.previewUrl) {
        onOpenUrlRef.current(next.previewUrl)
        return
      }
      setMode(next.ok && !next.imageDataUrl && (!next.markdown || next.line) ? 'source' : 'preview')
      setResult(next)
    }).catch((error: unknown) => {
      if (!cancelled) setResult({ ok: false, error: error instanceof Error ? error.message : String(error) })
    })
    return () => { cancelled = true }
  }, [request, revision])

  useEffect(() => {
    if (!doc?.line || mode !== 'source' || !sourceRef.current) return
    const textarea = sourceRef.current
    const lines = doc.content.split('\n')
    const row = Math.min(doc.line - 1, lines.length - 1)
    const offset = lines.slice(0, row).reduce((total, line) => total + line.length + 1, 0)
    const column = Math.min((doc.column || 1) - 1, lines[row].length)
    textarea.focus()
    textarea.setSelectionRange(offset + column, offset + lines[row].length)
    textarea.scrollTop = Math.max(0, (row - 3) * parseFloat(getComputedStyle(textarea).lineHeight))
  }, [doc, mode])

  let pendingPath = request.href
  try {
    pendingPath = parseFileLink(request.href).path
  } catch {
    // Keep malformed links visible so the read failure can explain the problem.
  }
  const filePath = doc?.path ?? pendingPath
  const fileName = filePath.split(/[\\/]/).pop() || filePath
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog doc-dialog file-preview-dialog">
          <div className="dialog-head doc-dialog-head">
            <div className="file-preview-heading">
              <Dialog.Title className="dialog-title-inline"><FileText size={16} />{fileName}</Dialog.Title>
              <Dialog.Description className="file-preview-path" title={filePath}>{filePath}</Dialog.Description>
            </div>
            <Dialog.Close className="icon-btn" aria-label="关闭文件预览"><X size={18} /></Dialog.Close>
          </div>
          <div className="doc-dialog-toolbar">
            <span className="file-preview-label">文件预览{doc?.line ? ` · 第 ${doc.line} 行` : ''}</span>
            <div className="markdown-modes" role="group" aria-label="文件视图">
              <button type="button" className="icon-btn" title="重新读取" aria-label="重新读取文件"
                disabled={!result} onClick={() => setRevision((value) => value + 1)}><RotateCw size={15} /></button>
              <button type="button" className={mode === 'preview' ? 'selected-tool' : ''} disabled={!doc?.markdown && !doc?.imageDataUrl}
                title="预览" aria-label="预览" aria-pressed={mode === 'preview'} onClick={() => setMode('preview')}><Eye size={15} /></button>
              <button type="button" className={mode === 'source' ? 'selected-tool' : ''} disabled={!doc || Boolean(doc.imageDataUrl)}
                title="源码" aria-label="查看源码" aria-pressed={mode === 'source'} onClick={() => setMode('source')}><Code2 size={15} /></button>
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
            ) : mode === 'source' ? (
              <textarea ref={sourceRef} readOnly className="field-textarea doc-dialog-editor mono-input"
                aria-label={`${fileName} 源码（只读）`} value={result.content} />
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
