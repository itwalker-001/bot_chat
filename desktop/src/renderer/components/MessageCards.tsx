import {
  Fragment,
  cloneElement,
  isValidElement,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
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
  Loader2,
  Paperclip,
  Pencil,
  Search,
  ShieldAlert,
  Terminal,
  Wrench,
} from 'lucide-react'
import type { ArtifactRef, Conversation, Message, MessageAttachment, Person } from '@shared/types'

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function MessageAttachmentsView({ attachments }: { attachments?: MessageAttachment[] }) {
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null)
  if (!attachments?.length) return null
  return (
    <>
      <div className="msg-attachments">
        {attachments.map((att) =>
          att.kind === 'image' && att.previewDataUrl ? (
            <button
              key={att.id}
              type="button"
              className="msg-attach-img-btn"
              title={`点击查看大图：${att.name}`}
              onClick={() => setLightboxSrc(att.previewDataUrl!)}
            >
              <img className="msg-attach-img" src={att.previewDataUrl} alt={att.name} />
            </button>
          ) : (
            <span className="msg-attach-file" key={att.id} title={att.path}>
              <FileText size={13} />
              <span className="msg-attach-file-name">{att.name}</span>
              <small>{formatFileSize(att.size)}</small>
            </span>
          ),
        )}
      </div>
      {lightboxSrc && (
        <div className="image-lightbox" role="dialog" aria-modal="true" onClick={() => setLightboxSrc(null)}>
          <img src={lightboxSrc} alt="图片预览" onClick={(e) => e.stopPropagation()} />
        </div>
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
      <button
        type="button"
        className={`md-code-copy-btn ${copied ? 'is-copied' : ''}`}
        title={copied ? '已复制代码' : '复制代码'}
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
      </button>
      <pre {...props}>{children}</pre>
    </div>
  )
}

function MessageCopyButton({ text }: { text: string }) {
  const { copied, triggerCopy } = useCopyState()
  return (
    <button
      type="button"
      className={`msg-copy-btn ${copied ? 'is-copied' : ''}`}
      title={copied ? '已复制消息' : '复制消息'}
      aria-label={copied ? '已复制消息' : '复制消息'}
      onClick={() => void triggerCopy(text)}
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
    </button>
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

const memoryProtocolPattern = /<bot_chat_wiki_page\s+scope="(bot|project)"\s+file="([a-z0-9-]+\.md|MEMORY\.md)">[\s\S]*?<\/bot_chat_wiki_page>/gi
const memoryProtocolStartPattern = /<bot_chat_wiki_page\b[\s\S]*$/i

function renderAssistantText(text: string, markdownComponents: Components): ReactNode {
  const nodes: ReactNode[] = []
  let cursor = 0
  let match: RegExpExecArray | null
  memoryProtocolPattern.lastIndex = 0
  while ((match = memoryProtocolPattern.exec(text))) {
    const before = text.slice(cursor, match.index)
    if (before) {
      nodes.push(<ReactMarkdown key={`text-${cursor}`} remarkPlugins={[remarkGfm]} skipHtml components={markdownComponents}>{before}</ReactMarkdown>)
    }
    nodes.push(<MemoryProtocolCard key={`memory-${match.index}`} scope={match[1]} file={match[2]} complete />)
    cursor = match.index + match[0].length
  }
  const remainder = text.slice(cursor)
  const partial = remainder.match(memoryProtocolStartPattern)
  if (partial) {
    const before = remainder.slice(0, partial.index)
    if (before) {
      nodes.push(<ReactMarkdown key={`text-${cursor}-partial`} remarkPlugins={[remarkGfm]} skipHtml components={markdownComponents}>{before}</ReactMarkdown>)
    }
    const protocolText = partial[0]
    nodes.push(<MemoryProtocolCard key={`memory-partial-${cursor}`} scope={protocolText.match(/scope="(bot|project)"/i)?.[1]} file={protocolText.match(/file="([a-z0-9-]+\.md|MEMORY\.md)"/i)?.[1]} complete={false} />)
  } else if (remainder) {
    nodes.push(<ReactMarkdown key={`text-${cursor}-end`} remarkPlugins={[remarkGfm]} skipHtml components={markdownComponents}>{remainder}</ReactMarkdown>)
  }
  return nodes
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

export function MessageBubble({
  message,
  people,
  onOpenUrl,
}: {
  message: Message
  people: Record<string, Person>
  onOpenUrl?: (url: string, opts?: { external?: boolean }) => void
}) {
  const isMine = message.sender === 'me'
  const markdownComponents = useMemo<Components>(() => {
    const renderLink: Components['a'] = ({ node: _node, href, children, onClick, ...props }) => (
      <a
        {...props}
        href={href}
        title={
          href && /^https?:\/\//i.test(href)
            ? `${href}\n点击在内置浏览器预览 · Ctrl/Cmd+点击在系统浏览器打开`
            : href
        }
        onClick={(e) => {
          onClick?.(e)
          if (!href || href.startsWith('#')) return
          e.preventDefault()
          if (/^https?:\/\//i.test(href)) {
            const external = e.metaKey || e.ctrlKey
            if (onOpenUrl) {
              onOpenUrl(href, { external })
            } else {
              void window.desktopApi.window.openExternal(href)
            }
          } else if (/^mailto:/i.test(href)) {
            void window.desktopApi.window.openExternal(href)
          }
        }}
      >
        {children}
      </a>
    )
    if (!isMine) {
      return {
        pre: renderMarkdownPre,
        a: renderLink,
      }
    }
    return {
      pre: renderMarkdownPre,
      a: renderLink,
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
  }, [isMine, people, onOpenUrl])

  if (isMine) {
    const hasText = Boolean(message.text.trim())
    return (
      <div className="bubble-wrap">
        <div className="bubble bubble-md">
          <MessageAttachmentsView attachments={message.attachments} />
          {hasText ? (
            <ReactMarkdown remarkPlugins={[remarkGfm, remarkSoftBreaks]} skipHtml components={markdownComponents}>
              {message.text}
            </ReactMarkdown>
          ) : null}
        </div>
        {hasText && (
          <div className="bubble-actions">
            <MessageCopyButton text={message.text} />
          </div>
        )}
      </div>
    )
  }
  const hasText = Boolean(message.text.trim())
  const isThinkingOnly = Boolean(message.streaming && !hasText)
  const isStreamingWithText = Boolean(message.streaming && hasText)
  const hasRunningTool = Boolean(message.tools?.some((t) => t.status === 'running'))

  return (
    <div className="bubble-wrap">
      <div
        className={`bubble bubble-md ${isThinkingOnly ? 'is-thinking-only' : ''} ${isStreamingWithText ? 'is-streaming-active' : ''}`}
      >
        {hasText ? renderAssistantText(message.text, markdownComponents) : null}
        {isThinkingOnly && <StreamThinkingIndicator hasRunningTool={hasRunningTool} />}
        {isStreamingWithText && <div className="stream-progress-bar" aria-label="生成中" />}
      </div>
      {hasText && !message.streaming && (
        <div className="bubble-actions">
          <MessageCopyButton text={message.text} />
        </div>
      )}
    </div>
  )
}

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

export function MessageToolTrace({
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
            return (
              <div
                className={`trace-step ${stepRunning ? 'is-running' : ''} ${stepError ? 'is-error' : ''} ${isOpen ? 'is-open' : ''}`}
                key={tool.id}
              >
                <button type="button" className="trace-step-head" onClick={() => onToggleTool(tool.id)}>
                  <span className="trace-step-icon">
                    {stepRunning ? (
                      <Loader2 size={11} className="spin-icon" />
                    ) : stepError ? (
                      <AlertCircle size={11} />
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
}

export function MessageExtras({
  message,
  conversation,
  expandedArtifactIds,
  pinnedArtifacts,
  onToggleArtifact,
  onPinArtifact,
  onUnpinArtifact,
  onResolveApproval,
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
  onResolveApproval: (messageId: string, decision: 'approved' | 'rejected') => void
}) {
  return (
    <>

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
        <div className={`approval-card approval-${message.approval.status}`}>
          <div className="approval-head">
            <span className="approval-title">
              <ShieldAlert size={14} />
              <strong>需要人工审批 · {message.approval.tool}</strong>
            </span>
            <span className={`approval-pill ${message.approval.status}`}>
              {message.approval.status === 'pending'
                ? message.approval.risk === 'high'
                  ? '高危操作'
                  : '待确认'
                : message.approval.status === 'approved'
                  ? '已允许'
                  : '已拒绝'}
            </span>
          </div>
          <div className="approval-meta">
            <span>
              工作目录：<code>{message.approval.cwd}</code>
            </span>
          </div>
          <pre className="approval-cmd">{message.approval.command}</pre>
          {message.approval.status === 'pending' ? (
            <div className="approval-actions">
              <button
                type="button"
                className="approval-reject"
                onClick={() => onResolveApproval(message.id, 'rejected')}
              >
                拒绝
              </button>
              <button
                type="button"
                className="approval-allow"
                onClick={() => onResolveApproval(message.id, 'approved')}
              >
                <Check size={13} /> 允许执行
              </button>
            </div>
          ) : (
            <div className="approval-result">
              {message.approval.status === 'approved' ? '已人工放行。' : '已拒绝该操作。'}
            </div>
          )}
        </div>
      ) : null}
    </>
  )
}
