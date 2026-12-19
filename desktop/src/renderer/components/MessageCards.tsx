import {
  Fragment,
  cloneElement,
  isValidElement,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import { parseAssistantMemoryProtocolSegments } from '@shared/memory-protocol'
import { documentLinkRenderer, transformDocumentUrl } from './DocumentLink'
import remarkGfm from 'remark-gfm'
import { ImageLightbox } from './ImageLightbox'
export { ImageLightbox } from './ImageLightbox'
import { DocumentImage } from './DocumentImage'
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  FileText,
  FolderOpen,
  GitCommitHorizontal,
  HelpCircle,
  Info,
  Loader2,
  Paperclip,
  Pencil,
  Search,
  Server,
  ShieldAlert,
  Star,
  Terminal,
  Wrench,
} from 'lucide-react'
import type { GitChangeEntry } from '../../shared/git-changes'
import { TurnDiffRollupCard } from './TurnDiffRollupCard'
import type {
  ApprovalCard,
  ArtifactRef,
  Conversation,
  InteractionOption,
  InteractionQuestionAnswer,
  InteractionResolution,
  Message,
  MessageAttachment,
  Person,
} from '@shared/types'
import { Tooltip } from './Tooltip'

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function MessageAttachmentsView({ attachments }: { attachments?: MessageAttachment[] }) {
  const [lightboxItem, setLightboxItem] = useState<{ src: string; name: string } | null>(null)
  if (!attachments?.length) return null
  return (
    <>
      <div className="msg-attachments">
        {attachments.map((att) =>
          att.kind === 'image' && att.previewDataUrl ? (
            <Tooltip key={att.id} content={`点击查看大图：${att.name}`}><button
              type="button"
              className="msg-attach-img-btn"
              onClick={() => setLightboxItem({ src: att.previewDataUrl!, name: att.name })}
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

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // fallback to execCommand below
  }
  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    textarea.style.pointerEvents = 'none'
    document.body.appendChild(textarea)
    textarea.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(textarea)
    return ok
  } catch {
    return false
  }
}

function extractTextContent(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractTextContent).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractTextContent(node.props.children)
  }
  return ''
}

function useCopyState() {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current)
    }
  }, [])

  const triggerCopy = async (text: string) => {
    if (!text) return
    const ok = await copyToClipboard(text)
    if (!ok) return
    setCopied(true)
    if (timerRef.current) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => setCopied(false), 1800)
  }

  return { copied, triggerCopy }
}

function MarkdownCodeBlock({ children, ...props }: ComponentPropsWithoutRef<'pre'>) {
  const { copied, triggerCopy } = useCopyState()
  return (
    <div className="md-code-block">
      <Tooltip content={copied ? '已复制代码' : '复制代码'}><button
        type="button"
        className={`md-code-copy-btn ${copied ? 'is-copied' : ''}`}
        aria-label={copied ? '已复制代码' : '复制代码'}
        onClick={() => void triggerCopy(extractTextContent(children).replace(/\n$/, ''))}
      >
        {copied ? (
          <>
            <Check size={11} />
            <span>已复制</span>
          </>
        ) : (
          <>
            <Copy size={11} />
            <span>复制</span>
          </>
        )}
      </button></Tooltip>
      <pre {...props}>{children}</pre>
    </div>
  )
}

function MessageFavoriteButton({
  favorited,
  onToggle,
}: {
  favorited: boolean
  onToggle: () => void
}) {
  return (
    <Tooltip content={favorited ? '取消收藏' : '收藏消息'}>
      <button
        type="button"
        className={`msg-copy-btn msg-fav-btn ${favorited ? 'is-favorited' : ''}`}
        aria-label={favorited ? '取消收藏' : '收藏消息'}
        onClick={onToggle}
      >
        <Star size={12} fill={favorited ? 'currentColor' : 'none'} />
        <span>{favorited ? '已收藏' : '收藏'}</span>
      </button>
    </Tooltip>
  )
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
      ok = await copyToClipboard(text)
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

const renderMarkdownPre: Components['pre'] = ({ node: _node, ...props }) => <MarkdownCodeBlock {...props} />

export const MessageBubble = memo(function MessageBubble({
  message,
  people,
  onOpenUrl,
  onOpenFile,
  projectId,
  conversationId,
  tabId,
  favoriteBotId,
  isFavorited,
  onToggleFavorite,
}: {
  message: Message
  people: Record<string, Person>
  onOpenUrl?: (url: string, opts?: { external?: boolean }) => void
  onOpenFile?: (href: string, projectId?: string) => void
  projectId?: string
  conversationId?: string
  tabId?: string
  favoriteBotId?: string
  isFavorited?: boolean
  onToggleFavorite?: (
    message: Message,
    meta: { projectId: string; botId: string; conversationId: string; tabId?: string },
  ) => void
}) {
  const isMine = message.sender === 'me'
  const handleToggleFav = useMemo(() => {
    if (!onToggleFavorite || !projectId || !conversationId || !favoriteBotId) return undefined
    return () => onToggleFavorite(message, { projectId, botId: favoriteBotId, conversationId, tabId })
  }, [onToggleFavorite, message, projectId, favoriteBotId, conversationId, tabId])
  const markdownComponents = useMemo<Components>(() => {
    const handleFile = onOpenFile ? (href: string) => onOpenFile(href, projectId) : undefined
    const renderLink = documentLinkRenderer(onOpenUrl, handleFile)
    const renderImage: Components['img'] = ({ src, alt }) => <DocumentImage src={typeof src === 'string' ? src : ''} alt={alt} projectId={projectId} />
    if (!isMine) {
      return {
        pre: renderMarkdownPre,
        a: renderLink,
        img: renderImage,
      }
    }
    return {
      pre: renderMarkdownPre,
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
  }, [isMine, people, onOpenUrl, onOpenFile, projectId])

  if (isMine) {
    const hasText = Boolean(message.text.trim())
    return (
      <div className="bubble-wrap">
        <div className="bubble bubble-md">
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
          <MessageAttachmentsView attachments={message.attachments} />
          {hasText ? (
            <ReactMarkdown remarkPlugins={REMARK_PLUGINS} skipHtml urlTransform={transformDocumentUrl} components={markdownComponents}>
              {message.text}
            </ReactMarkdown>
          ) : null}
        </div>
        {(hasText || Boolean(message.attachments?.length)) && (
          <div className={`bubble-actions ${isFavorited ? 'has-favorited' : ''}`}>
            <MessageCopyButton text={message.text} attachments={message.attachments} />
            {handleToggleFav && (
              <MessageFavoriteButton favorited={Boolean(isFavorited)} onToggle={handleToggleFav} />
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
        <div className={`bubble-actions ${isFavorited ? 'has-favorited' : ''}`}>
          <MessageCopyButton text={message.text} attachments={message.attachments} />
          {handleToggleFav && (
            <MessageFavoriteButton favorited={Boolean(isFavorited)} onToggle={handleToggleFav} />
          )}
        </div>
      )}
    </div>
  )
})

function ToolSemanticIcon({ name }: { name: string }) {
  const n = name.toLowerCase()
  if (n.includes('bash') || n.includes('shell') || n.includes('exec') || n.includes('command')) {
    return <Terminal size={12} />
  }
  if (n.includes('read') || n.includes('cat') || n.includes('view')) {
    return <FileText size={12} />
  }
  if (n.includes('edit') || n.includes('write') || n.includes('patch') || n.includes('replace')) {
    return <Pencil size={12} />
  }
  if (n.includes('grep') || n.includes('find') || n.includes('search') || n.includes('web')) {
    return <Search size={12} />
  }
  if (n === 'ls' || n.includes('dir') || n.includes('list')) {
    return <FolderOpen size={12} />
  }
  if (n.includes('code') || n.includes('mcp')) {
    return <Code2 size={12} />
  }
  return <Wrench size={12} />
}

export const MessageToolTrace = memo(function MessageToolTrace({
  message,
  expandedToolIds,
  onToggleTool,
}: {
  message: Message
  expandedToolIds: Record<string, boolean>
  onToggleTool: (toolId: string) => void
}) {
  const tools = message.tools
  const isRunning = Boolean(message.streaming)
  const [manualOpen, setManualOpen] = useState<boolean | null>(null)
  const prevRunningRef = useRef(isRunning)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (prevRunningRef.current && !isRunning) {
      setManualOpen(null)
    }
    prevRunningRef.current = isRunning
  }, [isRunning])

  const expanded = manualOpen ?? isRunning

  useEffect(() => {
    if (isRunning && expanded && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight
    }
  }, [isRunning, expanded, tools?.length])

  if (!tools?.length) return null

  const counts = new Map<string, number>()
  for (const t of tools) {
    counts.set(t.name, (counts.get(t.name) ?? 0) + 1)
  }
  const breakdown = Array.from(counts.entries())
    .slice(0, 3)
    .map(([name, cnt]) => (cnt > 1 ? `${name} ×${cnt}` : name))
    .join(' · ')
  const activeTool = [...tools].reverse().find((t) => t.status === 'running') ?? tools[tools.length - 1]
  const hasError = tools.some((t) => t.status === 'error')

  return (
    <div className={`trace-root ${isRunning ? 'is-running' : hasError ? 'is-done has-error' : 'is-done'}`}>
      <button
        type="button"
        className="trace-trigger"
        aria-expanded={expanded}
        onClick={() => setManualOpen((prev) => !(prev ?? isRunning))}
      >
        <span className="trace-trigger-icon">
          {isRunning ? (
            <Loader2 size={12} className="spin-icon" />
          ) : hasError ? (
            <AlertCircle size={12} />
          ) : (
            <Check size={12} />
          )}
        </span>
        <span className="trace-trigger-label">
          {isRunning ? (
            <>
              <span className="trace-shimmer">正在执行第 {tools.length} 步</span>
              <span className="trace-trigger-meta">
                <code>{activeTool.name}</code>
                {activeTool.target}
              </span>
            </>
          ) : (
            <>
              <span>{hasError ? `已执行 ${tools.length} 个步骤（含失败）` : `已执行 ${tools.length} 个步骤`}</span>
              {breakdown && <span className="trace-trigger-meta">{breakdown}</span>}
            </>
          )}
        </span>
        <span className="trace-trigger-chevron">
          {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </span>
      </button>

      {expanded && (
        <div ref={listRef} className={`trace-timeline ${isRunning ? 'is-capped' : ''}`}>
          {tools.map((tool) => {
            const isOpen = Boolean(expandedToolIds[tool.id])
            const stepRunning = isRunning && tool.status === 'running'
            const stepError = tool.status === 'error'
            const stepNotice = tool.status === 'notice'
            return (
              <div
                className={`trace-step ${stepRunning ? 'is-running' : ''} ${stepError ? 'is-error' : ''} ${stepNotice ? 'is-notice' : ''} ${isOpen ? 'is-open' : ''}`}
                key={tool.id}
              >
                <button type="button" className="trace-step-head" onClick={() => onToggleTool(tool.id)}>
                  <span className="trace-step-icon">
                    {stepRunning ? (
                      <Loader2 size={11} className="spin-icon" />
                    ) : stepError ? (
                      <AlertCircle size={11} />
                    ) : stepNotice ? (
                      <Info size={11} />
                    ) : (
                      <ToolSemanticIcon name={tool.name} />
                    )}
                  </span>
                  <code className="trace-step-name">{tool.name}</code>
                  <span className="trace-step-target">{tool.target}</span>
                  <span className="trace-step-chevron">
                    {isOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                  </span>
                </button>
                {isOpen && <pre className="trace-step-output">{tool.output || '（无输出）'}</pre>}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
})

export const MessageExtras = memo(function MessageExtras({
  message,
  conversation,
  expandedArtifactIds,
  pinnedArtifacts,
  onToggleArtifact,
  onPinArtifact,
  onUnpinArtifact,
  onResolveApproval,
  gitCwd,
  gitEntries,
  onOpenFileDiff,
  onOpenAllDiffs,
}: {
  message: Message
  conversation?: Conversation
  expandedToolIds?: Record<string, boolean>
  expandedArtifactIds: Record<string, boolean>
  pinnedArtifacts: ArtifactRef[]
  onToggleTool?: (toolId: string) => void
  onToggleArtifact: (artifactId: string) => void
  onPinArtifact: (artifact: ArtifactRef) => void
  onUnpinArtifact: (artifactId: string) => void
  onResolveApproval: (
    messageId: string,
    decisionOrResolution: 'approved' | 'rejected' | InteractionResolution,
  ) => void
  gitCwd?: string
  gitEntries?: GitChangeEntry[]
  onOpenFileDiff?: (entry: GitChangeEntry) => void
  onOpenAllDiffs?: (entries: GitChangeEntry[], title: string) => void
}) {
  return (
    <>
      {message.tools?.length ? (
        <TurnDiffRollupCard
          tools={message.tools}
          cwd={gitCwd}
          gitEntries={gitEntries}
          onOpenFileDiff={onOpenFileDiff}
          onOpenAllDiffs={onOpenAllDiffs}
        />
      ) : null}

      {message.artifacts?.length ? (
        <div className="artifact-list">
          {message.artifacts.map((art) => {
            const isOpen = Boolean(expandedArtifactIds[art.id])
            const isPinned = conversation?.kind === 'group' && pinnedArtifacts.some((a) => a.id === art.id)
            return (
              <div className="artifact-card" key={art.id}>
                <div className="artifact-head">
                  <span className={`artifact-icon kind-${art.kind}`}>
                    {art.kind === 'commit' || art.kind === 'worktree' ? (
                      <GitCommitHorizontal size={14} />
                    ) : (
                      <FileText size={14} />
                    )}
                  </span>
                  <div className="artifact-info">
                    <div className="artifact-title-row">
                      <strong>{art.title}</strong>
                      <span className={`artifact-access ${art.access}`}>
                        {art.access === 'read-only' ? '只读引用' : '可拉分支'}
                      </span>
                    </div>
                    <code className="artifact-ref">{art.ref}</code>
                  </div>
                  <div className="artifact-actions">
                    {art.preview && (
                      <button type="button" className="artifact-btn" onClick={() => onToggleArtifact(art.id)}>
                        {isOpen ? '收起' : '预览'}
                      </button>
                    )}
                    {conversation?.kind === 'group' && (
                      <button
                        type="button"
                        className={`artifact-btn ${isPinned ? 'pinned' : ''}`}
                        onClick={() => (isPinned ? onUnpinArtifact(art.id) : onPinArtifact(art))}
                      >
                        <Paperclip size={11} />
                        {isPinned ? '已附加' : '引用交接'}
                      </button>
                    )}
                  </div>
                </div>
                <div className="artifact-summary">{art.summary}</div>
                {isOpen && art.preview && <pre className="artifact-preview">{art.preview}</pre>}
              </div>
            )
          })}
        </div>
      ) : null}

      {message.approval ? (
        <InteractionCardView
          messageId={message.id}
          approval={message.approval}
          onResolve={onResolveApproval}
        />
      ) : null}
    </>
  )
})

function approvalOptionClass(option: InteractionOption): string {
  switch (option.intent) {
    case 'reject_once':
    case 'reject_always':
    case 'cancel':
      return 'approval-reject'
    case 'allow_session':
    case 'allow_always':
      return 'approval-allow-session'
    case 'allow_once':
      return 'approval-allow'
    default:
      return 'approval-neutral'
  }
}

function InteractionCardView({
  messageId,
  approval,
  onResolve,
}: {
  messageId: string
  approval: ApprovalCard
  onResolve: (messageId: string, resolution: 'approved' | 'rejected' | InteractionResolution) => void
}) {
  const isQuestion = approval.kind === 'question' && (approval.questions?.length ?? 0) > 0
  const questions = approval.questions ?? []

  const [selectedByQ, setSelectedByQ] = useState<Record<string, string[]>>({})
  const [otherByQ, setOtherByQ] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {}
    for (const q of questions) {
      if (q.initialValue) init[q.id] = q.initialValue
    }
    return init
  })

  useEffect(() => {
    setSelectedByQ({})
    const init: Record<string, string> = {}
    for (const q of approval.questions ?? []) {
      if (q.initialValue) init[q.id] = q.initialValue
    }
    setOtherByQ(init)
  }, [approval.id])

  if (isQuestion) {
    const singleInstantSelect =
      questions.length === 1 &&
      !questions[0].multiSelect &&
      questions[0].options.length > 0 &&
      !questions[0].allowFreeText

    const toggleOption = (qId: string, optId: string, multiSelect?: boolean) => {
      if (singleInstantSelect) {
        onResolve(messageId, {
          kind: 'answers',
          answers: [{ questionId: qId, optionIds: [optId] }],
        })
        return
      }
      setSelectedByQ((prev) => {
        const current = prev[qId] ?? []
        if (multiSelect) {
          return {
            ...prev,
            [qId]: current.includes(optId) ? current.filter((x) => x !== optId) : [...current, optId],
          }
        }
        return { ...prev, [qId]: [optId] }
      })
    }

    const canSubmit = questions.every((q) => {
      if (q.skippable) return true
      const picks = selectedByQ[q.id] ?? []
      const text = (otherByQ[q.id] ?? '').trim()
      if (q.options.length === 0) return q.allowFreeText ? text.length > 0 : true
      return picks.length > 0 || (Boolean(q.allowFreeText) && text.length > 0)
    })

    const handleSubmit = () => {
      const answers: InteractionQuestionAnswer[] = questions.map((q) => {
        const optionIds = selectedByQ[q.id] ?? []
        const rawOther = otherByQ[q.id]
        const other = rawOther !== undefined && (q.options.length === 0 || rawOther.trim().length > 0)
          ? rawOther
          : undefined
        return {
          questionId: q.id,
          optionIds,
          ...(other !== undefined ? { other } : {}),
        }
      })
      onResolve(messageId, { kind: 'answers', answers })
    }

    const pillText =
      approval.status === 'pending'
        ? '待选择'
        : approval.status === 'answered'
          ? '已提交'
          : '已取消'

    return (
      <div className={`approval-card question-card approval-${approval.status}`}>
        <div className="approval-head">
          <span className="approval-title">
            <HelpCircle size={14} />
            <strong>{approval.tool || '需要你的选择'}</strong>
          </span>
          <span className={`approval-pill ${approval.status}`}>{pillText}</span>
        </div>

        {approval.description ? <div className="approval-desc">{approval.description}</div> : null}

        {approval.status === 'pending' ? (
          <>
            <div className="question-list">
              {questions.map((q, idx) => {
                const picked = selectedByQ[q.id] ?? []
                const otherVal = otherByQ[q.id] ?? ''
                return (
                  <div className="question-block" key={q.id}>
                    <div className="question-prompt">
                      {questions.length > 1 ? <span className="question-index">{idx + 1}.</span> : null}
                      {q.header && q.header !== q.question ? (
                        <span className="question-header-tag">{q.header}</span>
                      ) : null}
                      <span>{q.question}</span>
                      {q.multiSelect ? <span className="question-hint">可多选</span> : null}
                    </div>
                    {q.options.length > 0 ? (
                      <div className="question-options">
                        {q.options.map((opt) => {
                          const active = picked.includes(opt.id)
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              className={`question-option ${active ? 'selected' : ''}`}
                              onClick={() => toggleOption(q.id, opt.id, q.multiSelect)}
                            >
                              <span className="question-option-label">{opt.label}</span>
                              {opt.description ? (
                                <span className="question-option-desc">{opt.description}</span>
                              ) : null}
                            </button>
                          )
                        })}
                      </div>
                    ) : null}
                    {q.allowFreeText ? (
                      q.multiline ? (
                        <textarea
                          className="question-textarea"
                          rows={4}
                          placeholder={q.freeTextPlaceholder || (q.options.length ? '其他 / 补充说明（可选）' : '请输入内容…')}
                          value={otherVal}
                          onChange={(e) => setOtherByQ((prev) => ({ ...prev, [q.id]: e.target.value }))}
                        />
                      ) : (
                        <input
                          type="text"
                          className="question-input"
                          placeholder={q.freeTextPlaceholder || (q.options.length ? '其他 / 补充说明（可选）' : '请输入内容…')}
                          value={otherVal}
                          onChange={(e) => setOtherByQ((prev) => ({ ...prev, [q.id]: e.target.value }))}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.shiftKey && questions.length === 1 && canSubmit) {
                              e.preventDefault()
                              handleSubmit()
                            }
                          }}
                        />
                      )
                    ) : null}
                  </div>
                )
              })}
            </div>
            <div className="approval-actions">
              <button
                type="button"
                className="approval-reject"
                onClick={() => onResolve(messageId, { kind: 'cancelled' })}
              >
                取消
              </button>
              {!singleInstantSelect ? (
                <button
                  type="button"
                  className="approval-allow"
                  disabled={!canSubmit}
                  onClick={handleSubmit}
                >
                  <Check size={13} /> 提交选择
                </button>
              ) : null}
            </div>
          </>
        ) : approval.status === 'answered' ? (
          <div className="question-summary">
            {questions.map((q) => {
              const ans = approval.answers?.find((a) => a.questionId === q.id)
              const labels = (ans?.optionIds ?? []).map(
                (oid) => q.options.find((o) => o.id === oid)?.label ?? oid,
              )
              if (ans?.other?.trim()) labels.push(ans.other.trim())
              return (
                <div className="question-summary-row" key={q.id}>
                  <span className="question-summary-q">{q.header || q.question}：</span>
                  <strong>{labels.length ? labels.join('、') : '已跳过'}</strong>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="approval-result">已取消该选择。</div>
        )}
      </div>
    )
  }

  const dynamicOptions = approval.options && approval.options.length > 0 ? approval.options : null
  const pillText =
    approval.status === 'pending'
      ? approval.risk === 'high'
        ? '高危操作'
        : '待确认'
      : approval.status === 'approved'
        ? '已允许'
        : approval.status === 'cancelled'
          ? '已取消'
          : '已拒绝'

  return (
    <div className={`approval-card approval-${approval.status}`}>
      <div className="approval-head">
        <span className="approval-title">
          <ShieldAlert size={14} />
          <strong>需要人工审批 · {approval.tool}</strong>
        </span>
        <span className={`approval-pill ${approval.status}`}>{pillText}</span>
      </div>
      {approval.description ? <div className="approval-desc">{approval.description}</div> : null}
      {approval.cwd ? (
        <div className="approval-meta">
          <span>
            工作目录：<code>{approval.cwd}</code>
          </span>
        </div>
      ) : null}
      {approval.command ? <pre className="approval-cmd">{approval.command}</pre> : null}
      {approval.status === 'pending' ? (
        <div className="approval-actions">
          {dynamicOptions ? (
            dynamicOptions.map((opt) => (
              <Tooltip key={opt.id} content={opt.description}><button
                type="button"
                className={approvalOptionClass(opt)}
                onClick={() => onResolve(messageId, { kind: 'option', optionId: opt.id })}
              >
                {opt.intent === 'allow_once' || opt.intent === 'allow_session' || opt.intent === 'allow_always' ? (
                  <Check size={13} />
                ) : null}
                {opt.label}
              </button></Tooltip>
            ))
          ) : (
            <>
              <button
                type="button"
                className="approval-reject"
                onClick={() => onResolve(messageId, 'rejected')}
              >
                拒绝
              </button>
              <button
                type="button"
                className="approval-allow"
                onClick={() => onResolve(messageId, 'approved')}
              >
                <Check size={13} /> 允许执行
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="approval-result">
          {approval.status === 'cancelled'
            ? '已取消该审批。'
            : approval.selectedOptionLabel
              ? `已选择：${approval.selectedOptionLabel}`
              : approval.status === 'approved'
                ? '已人工放行。'
                : '已拒绝该操作。'}
        </div>
      )}
    </div>
  )
}
