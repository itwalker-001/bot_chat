import { memo } from 'react'
import { FileText, GitCommitHorizontal, Paperclip } from 'lucide-react'
import type { GitChangeEntry } from '../../shared/git-changes'
import type {
  ArtifactRef,
  Conversation,
  InteractionResolution,
  Message,
} from '../../shared/types'
import { InteractionCardView } from './InteractionCardView'
import { TurnDiffRollupCard } from './TurnDiffRollupCard'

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
