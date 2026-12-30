import {
  Fragment,
  cloneElement,
  isValidElement,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import { parseAssistantMemoryProtocolSegments } from '@shared/memory-protocol'
import { documentLinkRenderer, transformDocumentUrl } from './DocumentLink'
import remarkGfm from 'remark-gfm'
import { ImageLightbox } from './ImageLightbox'
export { ImageLightbox } from './ImageLightbox'
export { MessageToolTrace } from './MessageToolTrace'
export { MessageExtras } from './MessageExtras'
import { DocumentImage } from './DocumentImage'
import {
  Check,
  Compass,
  Copy,
  FileText,
  Layers,
  Loader2,
  Server,
} from 'lucide-react'
import type { FilePreviewInput } from '@shared/ipc'
import type {
  Message,
  MessageAttachment,
  Person,
} from '@shared/types'
import { Tooltip } from './Tooltip'
import { copyText } from '../hooks/useCopy'
import { createMarkdownPreRenderer } from './MarkdownCodeBlock'

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

type SaveFileAsArtifactFn = (
  input: FilePreviewInput & { title?: string; forceLocal?: boolean },
) => Promise<boolean>

function MessageAttachmentsView({
  attachments,
  projectId,
  onSaveFileAsArtifact,
}: {
  attachments?: MessageAttachment[]
  projectId?: string
  onSaveFileAsArtifact?: SaveFileAsArtifactFn
}) {
  const [lightboxItem, setLightboxItem] = useState<{ src: string; name: string; att: MessageAttachment } | null>(null)
  const [savingArtifact, setSavingArtifact] = useState(false)
  const [savedArtifact, setSavedArtifact] = useState(false)
  if (!attachments?.length) return null

  const canSaveLightboxAttachment = Boolean(
    lightboxItem &&
      onSaveFileAsArtifact &&
      projectId &&
      (lightboxItem.att.path || lightboxItem.att.remotePath),
  )

  async function handleSaveLightboxAttachment() {
    if (!lightboxItem || !onSaveFileAsArtifact || !projectId || savingArtifact) return
    const href = lightboxItem.att.path || lightboxItem.att.remotePath
    if (!href) return
    setSavingArtifact(true)
    try {
      const ok = await onSaveFileAsArtifact({
        projectId,
        href,
        title: lightboxItem.att.name,
        forceLocal: Boolean(lightboxItem.att.path),
      })
      if (ok) {
        setSavedArtifact(true)
        window.setTimeout(() => setSavedArtifact(false), 2000)
      }
    } finally {
      setSavingArtifact(false)
    }
  }

  return (
    <>
      <div className="msg-attachments">
        {attachments.map((att) =>
          att.kind === 'image' && att.previewDataUrl ? (
            <Tooltip key={att.id} content={`点击查看大图：${att.name}`}><button
              type="button"
              className="msg-attach-img-btn"
              onClick={() => {
                setSavedArtifact(false)
                setLightboxItem({ src: att.previewDataUrl!, name: att.name, att })
              }}
            >
              <img className="msg-attach-img" src={att.previewDataUrl} alt={att.name} loading="lazy" decoding="async" />
            </button></Tooltip>
          ) : (
            <Tooltip key={att.id} content={att.path}><span className="msg-attach-file">
              <FileText size={13} />
              <span className="msg-attach-file-name">{att.name}</span>
              <small>{formatFileSize(att.size)}</small>
            </span></Tooltip>
          ),
        )}
      </div>
      {lightboxItem && (
        <ImageLightbox
          src={lightboxItem.src}
          name={lightboxItem.name}
          filePath={lightboxItem.att.path || lightboxItem.att.remotePath}
          savingArtifact={savingArtifact}
          savedArtifact={savedArtifact}
          onSaveAsArtifact={canSaveLightboxAttachment ? () => void handleSaveLightboxAttachment() : undefined}
          onClose={() => setLightboxItem(null)}
        />
      )}
    </>
  )
}

export function renderMentionText(text: string, people: Record<string, Person>) {
  return text.split(/(@[^\s@，。！、]+)/g).map((part, i) =>
    part.startsWith('@') && Object.values(people).some((p) => p.name === part.slice(1)) ? (
      <span className="mention" key={i}>
        {part}
      </span>
    ) : (
      part
    ),
  )
}

function remarkSoftBreaks() {
  return (tree: unknown) => {
    const walk = (node: { type?: string; value?: string; children?: unknown[] }) => {
      if (!node || !Array.isArray(node.children)) return
      const nextChildren: unknown[] = []
      for (const child of node.children as Array<{ type?: string; value?: string; children?: unknown[] }>) {
        if (child?.type === 'text' && typeof child.value === 'string' && child.value.includes('\n')) {
          const parts = child.value.split(/\r?\n/)
          parts.forEach((part, idx) => {
            if (part) nextChildren.push({ type: 'text', value: part })
            if (idx < parts.length - 1) nextChildren.push({ type: 'break' })
          })
        } else {
          walk(child)
          nextChildren.push(child)
        }
      }
      node.children = nextChildren
    }
    walk(tree as { children?: unknown[] })
  }
}

function highlightMentionsInNode(node: ReactNode, people: Record<string, Person>): ReactNode {
  if (typeof node === 'string') {
    return renderMentionText(node, people)
  }
  if (Array.isArray(node)) {
    return node.map((child, idx) => <Fragment key={idx}>{highlightMentionsInNode(child, people)}</Fragment>)
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    if (node.type === 'code' || node.type === 'pre' || node.type === 'a') {
      return node
    }
    if (node.props.children !== undefined) {
      return cloneElement(node, undefined, highlightMentionsInNode(node.props.children, people))
    }
  }
  return node
}

function MessageCopyButton({ text, attachments }: { text: string; attachments?: MessageAttachment[] }) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current)
    }
  }, [])

  const handleCopy = async () => {
    const hasAttachments = Boolean(attachments?.length)
    if (!text && !hasAttachments) return
    let ok = false
    if (hasAttachments && window.desktopApi?.window?.copyMessage) {
      try {
        ok = await window.desktopApi.window.copyMessage({ text, attachments })
      } catch {
        ok = false
      }
    }
    if (!ok && text) {
      ok = await copyText(text)
    }
    if (!ok) return
    setCopied(true)
    if (timerRef.current) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => setCopied(false), 1800)
  }

  return (
    <Tooltip content={copied ? '已复制消息' : '复制消息'}><button
      type="button"
      className={`msg-copy-btn ${copied ? 'is-copied' : ''}`}
      aria-label={copied ? '已复制消息' : '复制消息'}
      onClick={() => void handleCopy()}
    >
      {copied ? (
        <>
          <Check size={12} />
          <span>已复制</span>
        </>
      ) : (
        <>
          <Copy size={12} />
          <span>复制</span>
        </>
      )}
    </button></Tooltip>
  )
}

function MemoryProtocolCard({
  scope,
  file,
  complete,
}: {
  scope?: string
  file?: string
  complete: boolean
}) {
  const scopeLabel = scope === 'project' ? '项目记忆' : scope === 'bot' ? '个人记忆' : '记忆页面'
  return (
    <div className={`memory-protocol-card ${complete ? 'is-complete' : 'is-active'}`} role="status">
      <span className="memory-protocol-icon" aria-hidden="true">
        {complete ? <FileText size={14} /> : <Loader2 size={14} className="memory-protocol-spinner" />}
      </span>
      <span className="memory-protocol-copy">
        <strong>{complete ? '记忆更新内容' : '正在整理记忆'}</strong>
        <small>{file ? `${scopeLabel} · ${file}` : '记忆页面'}</small>
      </span>
    </div>
  )
}

const REMARK_PLUGINS = [remarkGfm, remarkSoftBreaks]

function renderAssistantText(text: string, markdownComponents: Components, streaming?: boolean): ReactNode {
  const segments = parseAssistantMemoryProtocolSegments(text, { streaming })
  return segments.map((seg, idx) =>
    seg.kind === 'memory_card' ? (
      <MemoryProtocolCard
        key={`memory-${seg.complete ? 'done' : 'partial'}-${seg.offset}-${idx}`}
        scope={seg.scope}
        file={seg.file}
        complete={seg.complete}
      />
    ) : (
      <ReactMarkdown
        key={`text-${idx}`}
        remarkPlugins={REMARK_PLUGINS}
        skipHtml
        urlTransform={transformDocumentUrl}
        components={markdownComponents}
      >
        {seg.content}
      </ReactMarkdown>
    ),
  )
}

function StreamThinkingIndicator({ hasRunningTool }: { hasRunningTool: boolean }) {
  const [elapsedSec, setElapsedSec] = useState(0)

  useEffect(() => {
    const startAt = Date.now()
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - startAt) / 1000))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [])

  return (
    <div className="stream-thinking" role="status" aria-label={hasRunningTool ? '处理中' : '思考中'}>
      <span className="stream-spark" aria-hidden="true">
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
          <path
            d="M8 1.25L9.55 6.45L14.75 8L9.55 9.55L8 14.75L6.45 9.55L1.25 8L6.45 6.45L8 1.25Z"
            fill="currentColor"
          />
        </svg>
      </span>
      <span className="stream-thinking-label">
        <span className="stream-shimmer-text">{hasRunningTool ? '处理中' : '思考中'}</span>
        {elapsedSec > 0 && <span className="stream-elapsed">{elapsedSec}s</span>}
      </span>
    </div>
  )
}

export const MessageBubble = memo(function MessageBubble({
  message,
  people,
  simpleMode = false,
  onOpenUrl,
  onOpenFile,
  projectId,
  conversationId,
  tabId,
  isGroupConversation,
  contextBotId,
  onSaveAsArtifact,
  onSaveFileAsArtifact,
  onSaveContentAsArtifact,
}: {
  message: Message
  people: Record<string, Person>
  simpleMode?: boolean
  onOpenUrl?: (url: string, opts?: { external?: boolean }) => void
  onOpenFile?: (href: string, projectId?: string) => void
  projectId?: string
  conversationId?: string
  tabId?: string
  isGroupConversation?: boolean
  contextBotId?: string
  onSaveAsArtifact?: (
    message: Message,
    meta: { projectId: string; conversationId: string; tabId?: string; producerBotId: string },
  ) => void
  onSaveFileAsArtifact?: SaveFileAsArtifactFn
  onSaveContentAsArtifact?: (input: {
    content: string
    title?: string
    format?: import('@shared/types').ArtifactFormat
    fileName?: string
    messageId?: string | null
    producerBotId?: string
  }) => Promise<boolean>
}) {
  const isMine = message.sender === 'me'
  const handleSaveArtifact = useMemo(() => {
    if (!onSaveAsArtifact || !projectId || !conversationId) return undefined
    const producerBotId = message.sender === 'me' ? (contextBotId || 'me') : message.sender
    return () => onSaveAsArtifact(message, { projectId, conversationId, tabId, producerBotId })
  }, [onSaveAsArtifact, message, projectId, conversationId, tabId, contextBotId])
  const markdownComponents = useMemo<Components>(() => {
    const handleFile = onOpenFile ? (href: string) => onOpenFile(href, projectId) : undefined
    const renderLink = documentLinkRenderer(onOpenUrl, handleFile)
    const producerBotId = message.sender === 'me' ? (contextBotId || 'me') : message.sender
    const renderPre = createMarkdownPreRenderer(
      onSaveContentAsArtifact && projectId
        ? ({ svg, title, fileName }) =>
            onSaveContentAsArtifact({
              content: svg,
              title,
              format: 'svg',
              fileName,
              messageId: message.id,
              producerBotId,
            })
        : undefined,
    )
    const renderImage: Components['img'] = ({ src, alt }) => (
      <DocumentImage
        src={typeof src === 'string' ? src : ''}
        alt={alt}
        projectId={projectId}
        onSaveAsArtifact={onSaveFileAsArtifact}
      />
    )
    if (!isMine) {
      return {
        pre: renderPre,
        a: renderLink,
        img: renderImage,
      }
    }
    return {
      pre: renderPre,
      a: renderLink,
      img: renderImage,
      p: ({ node: _node, children, ...props }) => <p {...props}>{highlightMentionsInNode(children, people)}</p>,
      li: ({ node: _node, children, ...props }) => <li {...props}>{highlightMentionsInNode(children, people)}</li>,
      blockquote: ({ node: _node, children, ...props }) => (
        <blockquote {...props}>{highlightMentionsInNode(children, people)}</blockquote>
      ),
      h1: ({ node: _node, children, ...props }) => <h1 {...props}>{highlightMentionsInNode(children, people)}</h1>,
      h2: ({ node: _node, children, ...props }) => <h2 {...props}>{highlightMentionsInNode(children, people)}</h2>,
      h3: ({ node: _node, children, ...props }) => <h3 {...props}>{highlightMentionsInNode(children, people)}</h3>,
      h4: ({ node: _node, children, ...props }) => <h4 {...props}>{highlightMentionsInNode(children, people)}</h4>,
      td: ({ node: _node, children, ...props }) => <td {...props}>{highlightMentionsInNode(children, people)}</td>,
      th: ({ node: _node, children, ...props }) => <th {...props}>{highlightMentionsInNode(children, people)}</th>,
    }
  }, [isMine, people, onOpenUrl, onOpenFile, projectId, onSaveFileAsArtifact, onSaveContentAsArtifact, message.id, message.sender, contextBotId])

  if (isMine) {
    const hasText = Boolean(message.text.trim())
    const isPlanMsg = Boolean(message.planMode || message.label === '计划模式')
    return (
      <div className="bubble-wrap">
        <div className="bubble bubble-md">
          {isPlanMsg ? (
            <div className="msg-plan-badge-row">
              <span className="msg-plan-badge">
                <Compass size={11} />
                <span>计划模式</span>
              </span>
            </div>
          ) : null}
          {message.targetHosts?.length ? (
            <div className="msg-target-hosts" aria-label="临时授权目标主机">
              {message.targetHosts.map((host) => (
                <Tooltip key={host.id} content={host.address || host.name}><span className="msg-host-badge">
                  <Server size={11} />
                  <span>@主机:{host.name}</span>
                </span></Tooltip>
              ))}
            </div>
          ) : null}
          <MessageAttachmentsView
            attachments={message.attachments}
            projectId={projectId}
            onSaveFileAsArtifact={onSaveFileAsArtifact}
          />
          {hasText ? (
            <ReactMarkdown remarkPlugins={REMARK_PLUGINS} skipHtml urlTransform={transformDocumentUrl} components={markdownComponents}>
              {message.text}
            </ReactMarkdown>
          ) : null}
        </div>
        {(hasText || Boolean(message.attachments?.length)) && (
          <div className="bubble-actions">
            {simpleMode && message.time && <span className="simple-msg-time">{message.time}</span>}
            <MessageCopyButton text={message.text} attachments={message.attachments} />
            {handleSaveArtifact && hasText && (
              <Tooltip
                content={
                  isGroupConversation
                    ? '将此消息存为群产物（默认本群共享，可按需调整范围）'
                    : '将此消息存为产物（默认仅本对话可见，可按需调整范围）'
                }
              >
                <button
                  type="button"
                  className="msg-copy-btn"
                  aria-label={isGroupConversation ? '存为群产物' : '存为产物'}
                  onClick={handleSaveArtifact}
                >
                  <Layers size={12} />
                  <span>{isGroupConversation ? '存为群产物' : '存为产物'}</span>
                </button>
              </Tooltip>
            )}
          </div>
        )}
      </div>
    )
  }
  const hasText = Boolean(message.text.trim())
  const hasAttachments = Boolean(message.attachments?.length)
  const isThinkingOnly = Boolean(message.streaming && !hasText)
  const isStreamingWithText = Boolean(message.streaming && hasText)
  const hasRunningTool = Boolean(message.tools?.some((t) => t.status === 'running'))

  return (
    <div className="bubble-wrap">
      <div
        className={`bubble bubble-md ${isThinkingOnly ? 'is-thinking-only' : ''} ${isStreamingWithText ? 'is-streaming-active' : ''}`}
      >
        {hasText ? renderAssistantText(message.text, markdownComponents, message.streaming) : null}
        {isThinkingOnly && <StreamThinkingIndicator hasRunningTool={hasRunningTool} />}
        {isStreamingWithText && <div className="stream-progress-bar" aria-label="生成中" />}
      </div>
      {(hasText || hasAttachments) && !message.streaming && (
        <div className="bubble-actions">
          <MessageCopyButton text={message.text} attachments={message.attachments} />
          {handleSaveArtifact && hasText && (
            <Tooltip
              content={
                isGroupConversation
                  ? '将此消息存为群产物（默认本群共享，可按需调整范围）'
                  : '将此消息存为产物（默认仅本对话可见，可按需调整范围）'
              }
            >
              <button
                type="button"
                className="msg-copy-btn"
                aria-label={isGroupConversation ? '存为群产物' : '存为产物'}
                onClick={handleSaveArtifact}
              >
                <Layers size={12} />
                <span>{isGroupConversation ? '存为群产物' : '存为产物'}</span>
              </button>
            </Tooltip>
          )}
          {message.failed && (
            <button
              type="button"
              className="bubble-diag-link"
              onClick={() => window.dispatchEvent(new CustomEvent('botchat:open-diagnostics'))}
            >
              诊断
            </button>
          )}
          {simpleMode && message.time && <span className="simple-msg-time">{message.time}</span>}
        </div>
      )}
    </div>
  )
})
