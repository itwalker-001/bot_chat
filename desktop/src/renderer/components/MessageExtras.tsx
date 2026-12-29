import { memo } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import {
  FileText,
  GitCommitHorizontal,
  Link2,
  MoreHorizontal,
  Paperclip,
  Pin,
  Trash2,
} from 'lucide-react'
import type { GitChangeEntry } from '../../shared/git-changes'
import type {
  ArtifactRef,
  ArtifactShareScope,
  Conversation,
  InteractionResolution,
  Message,
  Person,
} from '../../shared/types'
import { ArtifactShareControl } from './ArtifactShareControl'
import { InteractionCardView } from './InteractionCardView'
import { Tooltip } from './Tooltip'
import { TurnDiffRollupCard } from './TurnDiffRollupCard'
import { confirmAction } from '../ui'

function formatCardBadge(art: ArtifactRef): string {
  switch (art.format) {
    case 'html':
      return 'HTML'
    case 'pdf':
      return 'PDF'
    case 'svg':
      return 'SVG'
    case 'code':
      return 'CODE'
    case 'markdown':
      return 'MD'
    default:
      return art.kind === 'commit' ? 'COMMIT' : art.kind === 'worktree' ? 'WORKTREE' : 'DOC'
  }
}

export const MessageExtras = memo(function MessageExtras({
  message,
  conversation,
  simpleMode = false,
  expandedArtifactIds,
  pinnedArtifacts,
  projectBots,
  projectGroups,
  activeBotId,
  onToggleArtifact,
  onOpenArtifact,
  onQuoteArtifact,
  onShareArtifactWeb,
  activeWebShareTargetKeys,
  onUpdateArtifactShare,
  onDeleteArtifact,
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
  simpleMode?: boolean
  expandedToolIds?: Record<string, boolean>
  expandedArtifactIds: Record<string, boolean>
  pinnedArtifacts: ArtifactRef[]
  projectBots?: Person[]
  projectGroups?: Conversation[]
  activeBotId?: string
  onToggleTool?: (toolId: string) => void
  onToggleArtifact: (artifactId: string) => void
  onOpenArtifact?: (artifact: ArtifactRef) => void | Promise<void>
  onQuoteArtifact?: (artifact: ArtifactRef) => void | Promise<void>
  onShareArtifactWeb?: (artifact: ArtifactRef) => void
  activeWebShareTargetKeys?: Set<string>
  onUpdateArtifactShare?: (
    artifact: ArtifactRef,
    next: {
      shareScope: ArtifactShareScope
      sharedBotId?: string | null
      sharedGroupId?: string | null
    },
  ) => void | Promise<void>
  onDeleteArtifact?: (artifact: ArtifactRef) => void | Promise<void>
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
            const isGroup = conversation?.kind === 'group'
            const isPinned = isGroup && pinnedArtifacts.some((a) => a.id === art.id)
            const hasFileBacked = Boolean(art.filePath)
            const isWebShared = Boolean(activeWebShareTargetKeys?.has(`item:${art.id}`))
            const canPreview = Boolean((hasFileBacked && onOpenArtifact) || art.preview)
            const hasMoreMenu = Boolean(
              (hasFileBacked && onShareArtifactWeb) || isGroup || onDeleteArtifact,
            )

            const handleOpenPrimary = () => {
              if (hasFileBacked && onOpenArtifact) {
                void onOpenArtifact(art)
              } else if (art.preview) {
                onToggleArtifact(art.id)
              }
            }

            return (
              <div className={`artifact-card ${canPreview ? 'is-clickable' : ''}`} key={art.id}>
                <div className="artifact-head">
                  <button
                    type="button"
                    className="artifact-card-main"
                    disabled={!canPreview}
                    title={canPreview ? '点击打开产物预览' : undefined}
                    onClick={handleOpenPrimary}
                  >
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
                        <span className="artifact-format-badge">{formatCardBadge(art)}</span>
                      </div>
                      <code className="artifact-ref">{art.ref}</code>
                    </div>
                  </button>

                  <div className="artifact-actions">
                    {isWebShared && hasFileBacked && onShareArtifactWeb && (
                      <Tooltip content="网页外链已开启（点击管理链接）">
                        <button
                          type="button"
                          className="artifact-btn is-web-shared"
                          onClick={() => onShareArtifactWeb(art)}
                        >
                          <span className="web-share-live-dot" />
                          <span>外链中</span>
                        </button>
                      </Tooltip>
                    )}
                    {isPinned && (
                      <Tooltip content="已添加到群交接（点击取消）">
                        <button
                          type="button"
                          className="artifact-btn pinned"
                          onClick={() => onUnpinArtifact(art.id)}
                        >
                          <Pin size={11} />
                          <span>已交接</span>
                        </button>
                      </Tooltip>
                    )}
                    {onUpdateArtifactShare && projectBots && projectGroups && (
                      <ArtifactShareControl
                        artifact={art}
                        projectBots={projectBots}
                        projectGroups={projectGroups}
                        defaultBotId={activeBotId}
                        defaultGroupId={isGroup ? conversation?.id : undefined}
                        simpleMode={simpleMode}
                        onChangeShare={onUpdateArtifactShare}
                      />
                    )}
                    {hasFileBacked && onQuoteArtifact && (
                      <Tooltip content={simpleMode ? '引用到输入框' : '引用到输入框（支持跨 Bot 与远端主机）'}>
                        <button
                          type="button"
                          className="artifact-btn"
                          onClick={() => void onQuoteArtifact(art)}
                        >
                          <Paperclip size={11} />
                          <span>引用</span>
                        </button>
                      </Tooltip>
                    )}
                    {hasMoreMenu && (
                      <DropdownMenu.Root>
                        <DropdownMenu.Trigger asChild>
                          <button
                            type="button"
                            className="artifact-btn artifact-more-btn"
                            aria-label={`更多操作 ${art.title}`}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <MoreHorizontal size={13} />
                          </button>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Portal>
                          <DropdownMenu.Content className="popup artifact-popup" align="end" sideOffset={4}>
                            {hasFileBacked && onShareArtifactWeb && (
                              <DropdownMenu.Item
                                className="popup-item"
                                onSelect={() => onShareArtifactWeb(art)}
                              >
                                <Link2 size={14} />
                                <span>{isWebShared ? '管理网页外链' : '生成网页外链'}</span>
                              </DropdownMenu.Item>
                            )}
                            {isGroup && (
                              <DropdownMenu.Item
                                className="popup-item"
                                onSelect={() => (isPinned ? onUnpinArtifact(art.id) : onPinArtifact(art))}
                              >
                                <Pin size={14} />
                                <span>{isPinned ? '取消群交接' : '添加到群交接'}</span>
                              </DropdownMenu.Item>
                            )}
                            {onDeleteArtifact && (
                              <>
                                <DropdownMenu.Separator className="popup-separator" />
                                <DropdownMenu.Item
                                  className="popup-item is-danger"
                                  onSelect={() => {
                                    void confirmAction({
                                      title: `删除产物「${art.title}」？`,
                                      description: '删除后将移除该产物及其托管文件。',
                                      confirmLabel: '确认删除',
                                      onConfirm: async () => {
                                        await onDeleteArtifact(art)
                                      },
                                    })
                                  }}
                                >
                                  <Trash2 size={14} />
                                  <span>删除产物</span>
                                </DropdownMenu.Item>
                              </>
                            )}
                          </DropdownMenu.Content>
                        </DropdownMenu.Portal>
                      </DropdownMenu.Root>
                    )}
                  </div>
                </div>
                {art.summary && <div className="artifact-summary">{art.summary}</div>}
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
