import ReactMarkdown from 'react-markdown'
import {
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  GitCommitHorizontal,
  Paperclip,
  ShieldAlert,
  Wrench,
} from 'lucide-react'
import type { ArtifactRef, Conversation, Message, Person } from '@shared/types'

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

export function MessageBubble({ message, people }: { message: Message; people: Record<string, Person> }) {
  if (message.sender === 'me') {
    return <div className="bubble">{renderMentionText(message.text, people)}</div>
  }
  const hasText = Boolean(message.text.trim())
  return (
    <div className="bubble bubble-md">
      {hasText ? <ReactMarkdown skipHtml>{message.text}</ReactMarkdown> : null}
      {message.streaming && (
        <div className={`stream-indicator ${hasText ? 'after-text' : ''}`} aria-label="思考与生成中">
          <span className="stream-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span className="stream-label">{hasText ? '继续处理中' : '思考中'}</span>
        </div>
      )}
    </div>
  )
}

export function MessageExtras({
  message,
  conversation,
  expandedToolIds,
  expandedArtifactIds,
  pinnedArtifacts,
  onToggleTool,
  onToggleArtifact,
  onPinArtifact,
  onUnpinArtifact,
  onResolveApproval,
}: {
  message: Message
  conversation?: Conversation
  expandedToolIds: Record<string, boolean>
  expandedArtifactIds: Record<string, boolean>
  pinnedArtifacts: ArtifactRef[]
  onToggleTool: (toolId: string) => void
  onToggleArtifact: (artifactId: string) => void
  onPinArtifact: (artifact: ArtifactRef) => void
  onUnpinArtifact: (artifactId: string) => void
  onResolveApproval: (messageId: string, decision: 'approved' | 'rejected') => void
}) {
  return (
    <>
      {message.tools?.length ? (
        <div className="tool-list">
          {message.tools.map((tool) => {
            const isOpen = Boolean(expandedToolIds[tool.id])
            return (
              <div className={`tool-block ${tool.status === 'running' ? 'tool-running' : ''}`} key={tool.id}>
                <button type="button" className="tool-head" onClick={() => onToggleTool(tool.id)}>
                  <Wrench size={12} />
                  <code>{tool.name}</code>
                  <span className="tool-target">{tool.target}</span>
                  <span className={`tool-state ${tool.status}`}>
                    {tool.status === 'running' ? '执行中…' : '已完成'}
                  </span>
                  {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                </button>
                {isOpen && <div className="tool-output">{tool.output}</div>}
              </div>
            )
          })}
        </div>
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
