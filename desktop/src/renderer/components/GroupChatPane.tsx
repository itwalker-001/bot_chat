import type {
  ClipboardEvent,
  Dispatch,
  KeyboardEvent as ReactKeyboardEvent,
  MutableRefObject,
  ReactNode,
  SetStateAction,
} from 'react'
import * as Popover from '@radix-ui/react-popover'
import {
  ArrowRight,
  Check,
  ChevronDown,
  FileText,
  GitCommitHorizontal,
  History,
  MessageCircle,
  Paperclip,
  RotateCw,
  Square,
  Users,
  X,
} from 'lucide-react'
import type { BotSkillInfo } from '@shared/ipc'
import type { ModelOption } from '@shared/events'
import type { GitChangeEntry } from '@shared/git-changes'
import {
  engineNames,
  formatContextScopeLabel,
  messageBucketKey,
  type ArtifactRef,
  type ContextScope,
  type Conversation,
  type EngineId,
  type HostConfig,
  type InteractionResolution,
  type Message,
  type MessageAttachment,
  type Person,
  type Project,
  type RoutePreview,
  type ThinkingLevel,
} from '@shared/types'
import { matchGroupRouteCards } from '@shared/group-route-match'
import { collectChatInputHistory } from '../store/input-history'
import type { QueuedSend } from '../store/send-queue'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import { Avatar } from './Avatars'
import { displayModel, EngineIcon, ModelFields } from './ModelFields'
import { MessageBubble, MessageExtras, MessageToolTrace } from './MessageCards'
import { MessagesViewport } from './MessagesViewport'
import { ComposerStatusBar } from './ComposerStatusBar'
import { ChatComposer } from './ChatComposer'
import { GroupContextBar, GroupMentionMenu, matchHostMentionQuery, matchSkillMentionQuery } from './ComposerParts'
import type { LoadOlderInput } from './DirectChatPane'
import type { PickedWebElement } from './browser-element-picker'
import { Tooltip } from './Tooltip'

export interface GroupChatPaneProps {
  conversation: Conversation
  people: Record<string, Person>
  hosts: HostConfig[]
  activeHost: HostConfig
  activeProject: Project | undefined
  effectiveProjectId: string
  projectExecHost: HostConfig
  activeBotId: string
  activeGitCwd: string
  visibleGitEntries: GitChangeEntry[] | undefined
  visible: Message[]
  hasMoreMessages: Record<string, boolean>
  loadingOlderMessages: Record<string, boolean>
  renderLimitByBucket: Record<string, number>
  initialRenderWindow: number
  sendQueue: QueuedSend[]
  activeStreams: Record<string, { conversationId: string; botId: string; tabId?: string }>
  availableEngines: EngineId[]
  modelsByEngine: Partial<Record<EngineId, ModelOption[]>>
  botSkillsById: Record<string, BotSkillInfo[]>
  groupDraftText: string
  draftMentionedBots: string[]
  groupBots: string[]
  setDrafts: Dispatch<SetStateAction<Record<string, string>>>
  pendingAttachments: Record<string, MessageAttachment[]>
  pickedElements: Record<string, Array<PickedWebElement & { id: string }>>
  selectedTargetHosts: Record<string, string[]>
  planModes: Record<string, boolean>
  togglePlanMode: (key: string) => void
  pinnedArtifacts: Record<string, ArtifactRef[]>
  selectedContextMessageIds: Record<string, string[]>
  setSelectedContextMessageIds: Dispatch<SetStateAction<Record<string, string[]>>>
  contextScope: ContextScope
  setContextScope: Dispatch<SetStateAction<ContextScope>>
  mentionOpen: boolean
  setMentionOpen: Dispatch<SetStateAction<boolean>>
  mentionIndex: number
  setMentionIndex: Dispatch<SetStateAction<number>>
  expandedRouteMsgId: string | null
  setExpandedRouteMsgId: Dispatch<SetStateAction<string | null>>
  dragOverKey: string | null
  setDragOverKey: Dispatch<SetStateAction<string | null>>
  sendWarning: string
  setSendWarning: Dispatch<SetStateAction<string>>
  retryError: string
  setRetryError: Dispatch<SetStateAction<string>>
  retryingGroupBots: Record<string, boolean>
  expandedToolIds: Record<string, boolean>
  expandedArtifactIds: Record<string, boolean>
  groupScrollRef: MutableRefObject<HTMLDivElement | null>
  groupInputRef: MutableRefObject<HTMLTextAreaElement | null>
  bottomRef: MutableRefObject<HTMLDivElement | null>

  // Handlers
  resolveGroupModel: (bot: Person) => { engine: EngineId; model: string; thinkingLevel: ThinkingLevel }
  handleLoadOlderForContainer: (container: HTMLDivElement | null, input: LoadOlderInput) => Promise<void>
  openUrlInPreview: (rawUrl: string, opts?: { external?: boolean }) => void
  handleOpenBubbleFile: (href: string, projectId?: string) => void
  retryGroupBot: (sourceMessageId: string, botId: string) => Promise<void>
  handleToggleTool: (tid: string) => void
  handleToggleArtifact: (aid: string) => void
  projectBots: Person[]
  projectGroups: Conversation[]
  onSaveAsArtifact: (
    message: Message,
    meta: { projectId: string; conversationId: string; tabId?: string; producerBotId: string },
  ) => Promise<void>
  onSaveFileAsArtifact?: (
    input: import('@shared/ipc').FilePreviewInput & { title?: string; forceLocal?: boolean },
  ) => Promise<boolean>
  onSaveContentAsArtifact?: (input: {
    content: string
    title?: string
    format?: import('@shared/types').ArtifactFormat
    fileName?: string
    messageId?: string | null
    producerBotId?: string
  }) => Promise<boolean>
  onOpenArtifact: (artifact: ArtifactRef) => Promise<void>
  onQuoteArtifact: (artifact: ArtifactRef) => Promise<void>
  onShareArtifactWeb: (artifact: ArtifactRef) => void
  activeWebShareTargetKeys: Set<string>
  onUpdateArtifactShare: (
    artifact: ArtifactRef,
    next: {
      shareScope: import('@shared/types').ArtifactShareScope
      sharedBotId?: string | null
      sharedGroupId?: string | null
    },
  ) => Promise<void>
  onDeleteArtifactItem: (artifact: ArtifactRef) => Promise<void>
  handlePinCurrentGroupArtifact: (art: ArtifactRef) => void
  handleUnpinCurrentGroupArtifact: (aid: string) => void
  unpinArtifact: (groupId: string, artifactId: string) => void
  handleResolveApproval: (mid: string, dec: 'approved' | 'rejected' | InteractionResolution) => void
  handleOpenFileDiff: (entry: GitChangeEntry) => void
  handleOpenAllDiffs: (entries: GitChangeEntry[], title: string) => void
  openHandoffTab: (route: RoutePreview, sourceMessage: Message, replyMessage?: Message) => Promise<void>
  addFilesToComposer: (key: string, files: File[]) => Promise<void>
  handlePickComposerAttachments: (key: string) => Promise<void>
  handleComposerPaste: (key: string, e: ClipboardEvent<HTMLTextAreaElement>) => void
  handleComposerHistoryKeyDown: (
    e: ReactKeyboardEvent<HTMLTextAreaElement>,
    key: string,
    value: string,
    history: string[],
    onApply?: (nextValue: string) => void,
  ) => boolean
  resetInputHistory: (key: string) => void
  ensureBotSkillsLoaded: (botId: string) => void
  appendMention: (id: string) => void
  insertSkillMention: (key: string, skillName: string, isGroup: boolean) => void
  attachTargetHost: (key: string, hostId: string, isGroup: boolean) => void
  handleSend: (tabId?: string) => Promise<void>
  renderSendQueue: (conversationId: string, tabId?: string) => ReactNode
  renderPendingAttachments: (key: string) => ReactNode
  renderPickedElements: (key: string) => ReactNode
  renderTargetHosts: (key: string) => ReactNode
}

export function GroupChatPane({
  conversation,
  people,
  hosts,
  activeHost,
  activeProject,
  effectiveProjectId,
  projectExecHost,
  activeBotId,
  activeGitCwd,
  visibleGitEntries,
  visible,
  hasMoreMessages,
  loadingOlderMessages,
  renderLimitByBucket,
  initialRenderWindow,
  sendQueue,
  activeStreams,
  availableEngines,
  modelsByEngine,
  botSkillsById,
  groupDraftText,
  draftMentionedBots,
  groupBots,
  setDrafts,
  pendingAttachments,
  pickedElements,
  selectedTargetHosts,
  planModes,
  togglePlanMode,
  pinnedArtifacts,
  selectedContextMessageIds,
  setSelectedContextMessageIds,
  contextScope,
  setContextScope,
  mentionOpen,
  setMentionOpen,
  mentionIndex,
  setMentionIndex,
  expandedRouteMsgId,
  setExpandedRouteMsgId,
  dragOverKey,
  setDragOverKey,
  sendWarning,
  setSendWarning,
  retryError,
  setRetryError,
  retryingGroupBots,
  expandedToolIds,
  expandedArtifactIds,
  groupScrollRef,
  groupInputRef,
  bottomRef,
  resolveGroupModel,
  handleLoadOlderForContainer,
  openUrlInPreview,
  handleOpenBubbleFile,
  retryGroupBot,
  handleToggleTool,
  handleToggleArtifact,
  projectBots,
  projectGroups,
  onSaveAsArtifact,
  onSaveFileAsArtifact,
  onSaveContentAsArtifact,
  onOpenArtifact,
  onQuoteArtifact,
  onShareArtifactWeb,
  activeWebShareTargetKeys,
  onUpdateArtifactShare,
  onDeleteArtifactItem,
  handlePinCurrentGroupArtifact,
  handleUnpinCurrentGroupArtifact,
  unpinArtifact,
  handleResolveApproval,
  handleOpenFileDiff,
  handleOpenAllDiffs,
  openHandoffTab,
  addFilesToComposer,
  handlePickComposerAttachments,
  handleComposerPaste,
  handleComposerHistoryKeyDown,
  resetInputHistory,
  ensureBotSkillsLoaded,
  appendMention,
  insertSkillMention,
  attachTargetHost,
  handleSend,
  renderSendQueue,
  renderPendingAttachments,
  renderPickedElements,
  renderTargetHosts,
}: GroupChatPaneProps) {
  const store = useWorkspaceStore.getState()

  const groupQueuedTexts = sendQueue
    .filter(
      (item) =>
        item.hostId === activeHost.id &&
        item.input.conversationId === conversation.id &&
        !item.input.tabId,
    )
    .map((item) => item.input.text)
  const groupInputHistory = collectChatInputHistory(visible, groupQueuedTexts)
  const mentionQuery = groupDraftText.split('@').at(-1) ?? ''
  const mentionCandidates = conversation.members.filter(
    (id) => id !== 'me' && people[id]?.name.includes(mentionQuery),
  )
  const groupSkillCandidates: Array<{ skill: BotSkillInfo; ownerLabel: string }> = []
  if (draftMentionedBots.length > 0) {
    const seenSkillKeys = new Map<string, number>()
    for (const botId of draftMentionedBots) {
      const botName = people[botId]?.name ?? botId
      for (const skill of botSkillsById[botId] ?? []) {
        if (!matchSkillMentionQuery(skill, mentionQuery)) continue
        const key = skill.name.toLowerCase()
        const existingIdx = seenSkillKeys.get(key)
        if (existingIdx !== undefined) {
          const existing = groupSkillCandidates[existingIdx]
          if (draftMentionedBots.length > 1 && !existing.ownerLabel.includes(botName)) {
            existing.ownerLabel = `${existing.ownerLabel} / ${botName}`
          }
        } else {
          seenSkillKeys.set(key, groupSkillCandidates.length)
          groupSkillCandidates.push({
            skill,
            ownerLabel: draftMentionedBots.length > 1 ? botName : '',
          })
        }
      }
    }
  }
  const groupSelectedHostIds = selectedTargetHosts[conversation.id] ?? []
  const groupHostCandidates = hosts.filter(
    (h) =>
      h.kind === 'remote' &&
      h.id !== projectExecHost.id &&
      !groupSelectedHostIds.includes(h.id) &&
      matchHostMentionQuery(h, mentionQuery),
  )
  const groupMentionItems: Array<
    | { kind: 'member'; id: string }
    | { kind: 'skill'; skill: BotSkillInfo; ownerLabel: string }
    | { kind: 'host'; host: HostConfig }
  > = [
    ...mentionCandidates.map((id) => ({ kind: 'member' as const, id })),
    ...groupSkillCandidates.map((entry) => ({ kind: 'skill' as const, ...entry })),
    ...groupHostCandidates.map((host) => ({ kind: 'host' as const, host })),
  ]
  const selectGroupMention = (item: (typeof groupMentionItems)[number]) => {
    if (item.kind === 'member') {
      appendMention(item.id)
    } else if (item.kind === 'skill') {
      insertSkillMention(conversation.id, item.skill.name, true)
    } else {
      attachTargetHost(conversation.id, item.host.id, true)
    }
  }
  const currentPinned = pinnedArtifacts[conversation.id] ?? []
  const currentSelectedMsgIds = selectedContextMessageIds[conversation.id] ?? []
  const currentSelectedMsgSet = new Set(currentSelectedMsgIds)
  const isGroupSelectingMessages = draftMentionedBots.length > 0 && contextScope === 'selected'
  const toggleGroupContextMessage = (messageId: string) => {
    setSelectedContextMessageIds((prev) => {
      const existing = prev[conversation.id] ?? []
      const next = existing.includes(messageId)
        ? existing.filter((id) => id !== messageId)
        : [...existing, messageId]
      return { ...prev, [conversation.id]: next }
    })
    setSendWarning('')
  }
  const activeGroupStreams = Object.entries(activeStreams).filter(
    ([, info]) => info.conversationId === conversation.id && !info.tabId,
  )

  const bucket = messageBucketKey(conversation.id)
  const renderLimit = renderLimitByBucket[bucket] ?? initialRenderWindow
  const hiddenLocalCount = Math.max(0, visible.length - renderLimit)
  const firstMsg = visible[0]
  const isLoadingOlder = Boolean(loadingOlderMessages[bucket])
  const { byReplyId, unmatchedBySourceId } = matchGroupRouteCards(visible)
  const visibleById = new Map<string, Message>()
  const latestReplyBySourceBot = new Map<string, string>()
  for (const item of visible) {
    visibleById.set(item.id, item)
    if (item.sourceMessageId && item.sender !== 'me') {
      latestReplyBySourceBot.set(`${item.sourceMessageId}:${item.sender}`, item.id)
    }
  }
  const busyGroupBotIds = new Set<string>()
  for (const stream of Object.values(activeStreams)) {
    if (stream.conversationId === conversation.id) {
      busyGroupBotIds.add(stream.botId)
    }
  }
  const renderedVisible = visible.length > renderLimit ? visible.slice(visible.length - renderLimit) : visible
  const groupProjectId = conversation.projectId ?? effectiveProjectId
  const primaryResolved = groupBots.length ? resolveGroupModel(people[groupBots[0]]) : undefined

  return (
    <>
      <MessagesViewport
        resetKey={conversation.id}
        scrollContainerRef={(el) => {
          groupScrollRef.current = el
        }}
        onScroll={(e) => {
          const el = e.currentTarget
          if (el.scrollTop > 80) return
          const hasHiddenLocal = visible.length > renderLimit
          if (!hasHiddenLocal && (!firstMsg || !hasMoreMessages[bucket] || loadingOlderMessages[bucket])) return
          void handleLoadOlderForContainer(el, {
            bucket,
            totalLoaded: visible.length,
            conversationId: conversation.id,
            beforeMessageId: firstMsg?.id,
          })
        }}
      >
        <div className="timeline">
          <div className="date-divider">
            <span>今天</span>
          </div>
          <div className="conversation-note">
            <div className="note-icon">
              <Users size={19} />
            </div>
            <div>
              <strong>{conversation.name}</strong>
              <span>
                你和 {conversation.members.length - 1} 位 bot 在这里协作。@ 提及成员时会自动带入群聊上下文与上游产物引用。
              </span>
            </div>
          </div>
          {(hiddenLocalCount > 0 || (firstMsg && hasMoreMessages[bucket])) && (
            <div className="load-older-bar">
              <button
                type="button"
                className="load-older-btn"
                disabled={isLoadingOlder}
                onClick={() =>
                  void handleLoadOlderForContainer(groupScrollRef.current, {
                    bucket,
                    totalLoaded: visible.length,
                    conversationId: conversation.id,
                    beforeMessageId: firstMsg?.id,
                  })
                }
              >
                <History size={12} />
                {isLoadingOlder ? '加载更早消息中…' : '加载更早消息'}
              </button>
            </div>
          )}
          {renderedVisible.map((m) => {
            const matchedRoute = m.sender !== 'me' ? byReplyId.get(m.id) : undefined
            const unmatchedRoutes = m.sender === 'me' ? unmatchedBySourceId.get(m.id) : undefined
            const isMsgSelected = isGroupSelectingMessages && currentSelectedMsgSet.has(m.id)
            return (
              <div
                className={`message-row ${m.sender === 'me' ? 'mine' : ''} ${isGroupSelectingMessages ? 'is-selectable' : ''} ${isMsgSelected ? 'is-context-selected' : ''}`}
                key={m.id}
                data-message-id={m.id}
                onClick={(e) => {
                  if (!isGroupSelectingMessages) return
                  const target = e.target as HTMLElement | null
                  if (target?.closest('a, button, input, textarea, select, pre, code')) return
                  toggleGroupContextMessage(m.id)
                }}
              >
                {isGroupSelectingMessages && (
                  <button
                    type="button"
                    className={`msg-select-checkbox ${isMsgSelected ? 'checked' : ''}`}
                    aria-label={isMsgSelected ? '取消选择此条消息' : '选择此条消息作为上下文'}
                    aria-pressed={isMsgSelected}
                    onClick={(e) => {
                      e.stopPropagation()
                      toggleGroupContextMessage(m.id)
                    }}
                  >
                    {isMsgSelected && <Check size={11} strokeWidth={3} />}
                  </button>
                )}
                <Avatar id={m.sender} size="small" />
                <div className="message-content">
                  <div className="message-meta">
                    <strong>{people[m.sender]?.name ?? '已移除的 Bot'}</strong>
                    <span>{m.time}</span>
                  </div>
                  <MessageBubble
                    message={m}
                    people={people}
                    onOpenUrl={openUrlInPreview}
                    projectId={groupProjectId}
                    conversationId={conversation.id}
                    isGroupConversation
                    contextBotId={m.sender === 'me' ? activeBotId : m.sender}
                    onOpenFile={handleOpenBubbleFile}
                    onSaveAsArtifact={(msg, meta) => void onSaveAsArtifact(msg, meta)}
                    onSaveFileAsArtifact={onSaveFileAsArtifact}
                    onSaveContentAsArtifact={onSaveContentAsArtifact}
                  />
                  {m.sender !== 'me' &&
                    !m.streaming &&
                    m.failed &&
                    m.sourceMessageId &&
                    (() => {
                      const source = visibleById.get(m.sourceMessageId)
                      if (!source?.routes?.some((route) => route.botId === m.sender)) return null
                      const key = `${source.id}:${m.sender}`
                      if (latestReplyBySourceBot.get(key) !== m.id) return null
                      const busy = busyGroupBotIds.has(m.sender)
                      return (
                        <button
                          type="button"
                          className="group-retry-btn"
                          disabled={busy || retryingGroupBots[key]}
                          onClick={() => void retryGroupBot(source.id, m.sender)}
                        >
                          <RotateCw size={12} /> {busy || retryingGroupBots[key] ? '处理中' : '重试此 Bot'}
                        </button>
                      )
                    })()}
                  <MessageToolTrace
                    message={m}
                    expandedToolIds={expandedToolIds}
                    onToggleTool={handleToggleTool}
                  />
                  <MessageExtras
                    message={m}
                    conversation={conversation}
                    expandedToolIds={expandedToolIds}
                    expandedArtifactIds={expandedArtifactIds}
                    pinnedArtifacts={currentPinned}
                    projectBots={projectBots}
                    projectGroups={projectGroups}
                    activeBotId={activeBotId}
                    onToggleTool={handleToggleTool}
                    onToggleArtifact={handleToggleArtifact}
                    onOpenArtifact={onOpenArtifact}
                    onQuoteArtifact={onQuoteArtifact}
                    onShareArtifactWeb={onShareArtifactWeb}
                    activeWebShareTargetKeys={activeWebShareTargetKeys}
                    onUpdateArtifactShare={onUpdateArtifactShare}
                    onDeleteArtifact={onDeleteArtifactItem}
                    onPinArtifact={handlePinCurrentGroupArtifact}
                    onUnpinArtifact={handleUnpinCurrentGroupArtifact}
                    onResolveApproval={handleResolveApproval}
                    gitCwd={activeGitCwd}
                    gitEntries={visibleGitEntries}
                    onOpenFileDiff={handleOpenFileDiff}
                    onOpenAllDiffs={handleOpenAllDiffs}
                  />
                  {matchedRoute &&
                    (() => {
                      const { source, route } = matchedRoute
                      const hasReply = !m.streaming && Boolean(m.text.trim())
                      return (
                        <div className="route-card">
                          <div className="route-card-inline">
                            <div className="route-target">
                              <small>
                                <strong>@{route.name}</strong> · {route.model} · 带入{' '}
                                {route.contextItems?.length ?? 0} 条前情
                                {route.artifacts?.length ? ` + ${route.artifacts.length} 个产物` : ''}（
                                {formatContextScopeLabel(route.scope ?? 'sinceLast')}）
                              </small>
                              <button
                                type="button"
                                className="route-toggle"
                                onClick={() => setExpandedRouteMsgId((id) => (id === m.id ? null : m.id))}
                              >
                                {expandedRouteMsgId === m.id ? '收起带入内容' : '查看带入内容'}
                              </button>
                            </div>
                            <Tooltip
                              content={
                                m.streaming
                                  ? '等待本次回复完成后即可接续'
                                  : `带着本次群聊前情与 @${route.name} 的回复结果进入私聊继续`
                              }
                            >
                              <button
                                type="button"
                                className="route-handoff-btn"
                                disabled={Boolean(m.streaming)}
                                onClick={() => void openHandoffTab(route, source, m)}
                              >
                                {m.streaming ? (
                                  '回复中…'
                                ) : (
                                  <>
                                    私聊标签接续 <ArrowRight size={12} />
                                  </>
                                )}
                              </button>
                            </Tooltip>
                          </div>
                          {expandedRouteMsgId === m.id && (
                            <div className="route-context-box">
                              <div className="route-context-group">
                                <div className="route-context-title">
                                  注入给 @{route.name} 的交接信封（{route.contextItems?.length ?? 0} 条前情
                                  {route.artifacts?.length ? ` · ${route.artifacts.length} 个产物` : ''}
                                  {hasReply ? ' · 接续将含上方本次回复' : ''}）
                                </div>
                                {route.artifacts && route.artifacts.length > 0 && (
                                  <div className="handoff-artifacts">
                                    {route.artifacts.map((art) => (
                                      <div className="handoff-artifact-chip" key={art.id}>
                                        {art.kind === 'commit' || art.kind === 'worktree' ? (
                                          <GitCommitHorizontal size={12} />
                                        ) : (
                                          <FileText size={12} />
                                        )}
                                        <strong>{art.title}</strong>
                                        <code>{art.ref}</code>
                                        <span>{art.access === 'read-only' ? '只读' : '拉分支'}</span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                                {route.contextItems?.length ? (
                                  route.contextItems.map((item, idx) => (
                                    <div className="handoff-item" key={idx}>
                                      <strong>{item.senderName}</strong>
                                      <small>{item.time}</small>
                                      <span>{item.text}</span>
                                    </div>
                                  ))
                                ) : (
                                  <div className="route-context-empty">暂无历史群消息，仅发送当前指令。</div>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      )
                    })()}
                  {unmatchedRoutes?.length ? (
                    <div className="route-card">
                      {unmatchedRoutes.map((route) => (
                        <div className="route-card-inline" key={route.botId}>
                          <div className="route-target">
                            <small>
                              <strong>@{route.name}</strong> · {route.model} · 带入{' '}
                              {route.contextItems?.length ?? 0} 条前情（
                              {formatContextScopeLabel(route.scope ?? 'sinceLast')}）
                            </small>
                          </div>
                          <button
                            type="button"
                            className="route-handoff-btn"
                            onClick={() => void openHandoffTab(route, m)}
                          >
                            私聊标签接续 <ArrowRight size={12} />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              </div>
            )
          })}
          {!visible.length && (
            <div className="empty-chat">
              <MessageCircle size={24} />
              <p>开始这段聊天</p>
            </div>
          )}
          <div ref={bottomRef} />
        </div>
      </MessagesViewport>

      <ChatComposer
        warning={sendWarning}
        onDismissWarning={() => setSendWarning('')}
        beforeComposer={
          <>
            {activeGroupStreams.length > 0 && (
              <div className="group-stream-bar">
                {activeGroupStreams.map(([key, info]) => (
                  <span className="group-stream-pill" key={key}>
                    <span>{people[info.botId]?.name ?? 'Bot'} 正在回复…</span>
                    <Tooltip content="中止该 Bot 输出 (Esc)">
                      <button type="button" onClick={() => void store.abortStream(key)}>
                        <Square size={10} /> 停止
                      </button>
                    </Tooltip>
                  </span>
                ))}
              </div>
            )}
            <ComposerStatusBar
              execHostId={projectExecHost.id}
              hostReady={projectExecHost.kind === 'local' || projectExecHost.status === 'connected'}
              cwd={activeGitCwd}
              groupDirectoryLabel={groupBots.length > 1 ? '项目视图 · 各 Bot 独立执行' : '群聊工作目录'}
              engine={primaryResolved?.engine}
              model={primaryResolved?.model}
            />
          </>
        }
        topSlot={
          <>
            {renderSendQueue(conversation.id)}
            {renderPendingAttachments(conversation.id)}
            {renderPickedElements(conversation.id)}
            {renderTargetHosts(conversation.id)}
            {currentPinned.length > 0 && (
              <div className="pinned-artifacts-bar">
                <span className="pinned-label">
                  <Paperclip size={11} /> 将随本次 @ 交接的产物：
                </span>
                {currentPinned.map((art) => (
                  <span className="pinned-chip" key={art.id}>
                    <strong>{art.title}</strong>
                    <button
                      type="button"
                      aria-label={`移除产物 ${art.title}`}
                      onClick={() => unpinArtifact(conversation.id, art.id)}
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </>
        }
        textareaRef={(el) => {
          groupInputRef.current = el
        }}
        ariaLabel="输入消息"
        placeholder={
          planModes[conversation.id]
            ? '计划模式：@ 提及 Bot，仅只读分析并输出实现方案，不修改文件…'
            : '发送消息到群聊，输入 @ 提及 bot、技能或主机...'
        }
        value={groupDraftText}
        onPaste={(e) => handleComposerPaste(conversation.id, e)}
        onChange={(val) => {
          resetInputHistory(conversation.id)
          setDrafts((ds) => ({ ...ds, [conversation.id]: val }))
          const nextMentionOpen = /@[^@\s]*$/.test(val)
          setMentionOpen(nextMentionOpen)
          setMentionIndex(0)
          if (nextMentionOpen) {
            const names = new Set(Array.from(val.matchAll(/@([^\s@，。！、]+)/g), (m) => m[1]))
            for (const id of conversation.members) {
              if (id !== 'me' && people[id] && names.has(people[id].name)) {
                ensureBotSkillsLoaded(id)
              }
            }
          }
        }}
        onKeyDown={(e) => {
          if (mentionOpen && groupMentionItems.length > 0) {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setMentionIndex((i) => (i + 1) % groupMentionItems.length)
              return
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault()
              setMentionIndex((i) => (i - 1 + groupMentionItems.length) % groupMentionItems.length)
              return
            }
            if ((e.key === 'Enter' || e.key === 'Tab') && !e.nativeEvent.isComposing) {
              e.preventDefault()
              selectGroupMention(groupMentionItems[Math.min(mentionIndex, groupMentionItems.length - 1)])
              return
            }
          }
          if (
            handleComposerHistoryKeyDown(e, conversation.id, groupDraftText, groupInputHistory, () => {
              setMentionOpen(false)
              setMentionIndex(0)
            })
          ) {
            return
          }
          if (e.key === 'Tab' && e.shiftKey && !e.nativeEvent.isComposing && !(mentionOpen && groupMentionItems.length > 0)) {
            e.preventDefault()
            togglePlanMode(conversation.id)
            return
          }
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void handleSend()
          } else if (e.key === 'Escape') {
            setMentionOpen(false)
          }
        }}
        isDragOver={dragOverKey === conversation.id}
        onDragOverChange={(over) =>
          setDragOverKey(over ? conversation.id : (k) => (k === conversation.id ? null : k))
        }
        onDropFiles={(files) => void addFilesToComposer(conversation.id, files)}
        mentionMenu={
          mentionOpen ? (
            <GroupMentionMenu
              people={people}
              mentionCandidates={mentionCandidates}
              groupSkillCandidates={groupSkillCandidates}
              groupHostCandidates={groupHostCandidates}
              totalCount={groupMentionItems.length}
              activeIndex={mentionIndex}
              onHoverIndex={setMentionIndex}
              onSelectMember={appendMention}
              onSelectSkill={(name) => insertSkillMention(conversation.id, name, true)}
              onSelectHost={(hostId) => attachTargetHost(conversation.id, hostId, true)}
            />
          ) : null
        }
        aboveBottomSlot={
          <>
            {retryError && (
              <div className="composer-warning" role="alert">
                {retryError}
                <button type="button" aria-label="关闭重试提示" onClick={() => setRetryError('')}>
                  <X size={13} />
                </button>
              </div>
            )}
            <GroupContextBar
              people={people}
              draftMentionedBots={draftMentionedBots}
              contextScope={contextScope}
              selectedCount={currentSelectedMsgIds.length}
              onClearSelected={() =>
                setSelectedContextMessageIds((prev) => ({ ...prev, [conversation.id]: [] }))
              }
              onSelectScope={(scope) => {
                setContextScope(scope)
                setSendWarning('')
              }}
            />
          </>
        }
        onPickAttachments={() => void handlePickComposerAttachments(conversation.id)}
        planMode={Boolean(planModes[conversation.id])}
        onTogglePlanMode={() => togglePlanMode(conversation.id)}
        actionsSlot={draftMentionedBots.map((id) => {
          const bot = people[id]
          const { engine, model, thinkingLevel } = resolveGroupModel(bot)
          const available = availableEngines.includes(engine)
          const known =
            engine !== 'pi' ||
            !modelsByEngine.pi?.length ||
            modelsByEngine.pi.some((item) => item.id === model)
          const ready = available && Boolean(model.trim()) && known
          return (
            <Popover.Root key={id}>
              <Tooltip
                content={`@${bot.name} · ${ready ? `${engineNames[engine] ?? engine} · ${model}` : '模型未就绪'} · 选择模型`}
              >
                <Popover.Trigger asChild>
                  <button
                    type="button"
                    className={`composer-model group-composer-model ${ready ? '' : 'is-unset'}`}
                    aria-label={`为 ${bot.name} 选择适配器和模型`}
                  >
                    <EngineIcon engine={engine} />
                    <span>
                      @{bot.name} · {ready ? displayModel(engine, model, modelsByEngine[engine]) : '未选模型'}
                    </span>
                    <ChevronDown size={14} />
                  </button>
                </Popover.Trigger>
              </Tooltip>
              <Popover.Portal>
                <Popover.Content className="model-popover" align="end" side="top" sideOffset={10}>
                  <ModelFields
                    key={`${effectiveProjectId}:${activeProject?.hostId ?? 'local'}`}
                    prefix={`group-${id}`}
                    engine={engine}
                    model={model}
                    thinkingLevel={thinkingLevel}
                    availableEngines={availableEngines}
                    dynamicModels={modelsByEngine[engine]}
                    onEngine={(next) => {
                      void store.updateBot(id, { engine: next, model: '', thinkingLevel: '' })
                      void store.refreshModels(next)
                    }}
                    onModel={(next) => {
                      void store.updateBot(id, { engine, model: next })
                      setSendWarning('')
                    }}
                    onThinkingLevel={(next) => {
                      void store.updateBot(id, { thinkingLevel: next })
                    }}
                    onRefreshModels={async (next) => {
                      await store.refreshAvailableEngines()
                      await store.refreshModels(next)
                    }}
                  />
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
          )
        })}
        sendMode={activeGroupStreams.length ? 'queue' : 'send'}
        sendTooltip={activeGroupStreams.length ? '加入队列，当前任务完成后执行' : '发送消息'}
        sendAriaLabel={activeGroupStreams.length ? '加入队列' : '发送消息'}
        sendDisabled={
          !groupDraftText.trim() &&
          !(pendingAttachments[conversation.id]?.length) &&
          !(pickedElements[conversation.id]?.length)
        }
        onSend={() => void handleSend()}
      />
    </>
  )
}
