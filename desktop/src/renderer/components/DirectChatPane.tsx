import type {
  ClipboardEvent,
  Dispatch,
  KeyboardEvent as ReactKeyboardEvent,
  MutableRefObject,
  ReactNode,
  SetStateAction,
} from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import * as Popover from '@radix-ui/react-popover'
import {
  ArrowRight,
  Check,
  ChevronDown,
  FileText,
  GitCommitHorizontal,
  History,
  MessageCircle,
  TerminalSquare,
  Users,
  X,
} from 'lucide-react'
import type { BotSkillInfo } from '@shared/ipc'
import type { ModelOption } from '@shared/events'
import type { GitChangeEntry } from '@shared/git-changes'
import {
  defaultTabId,
  directConvId,
  engineNames,
  formatContextScopeLabel,
  messageBucketKey,
  type ArtifactRef,
  type Conversation,
  type DirectTab,
  type DirectTabKind,
  type EngineId,
  type HostConfig,
  type InteractionResolution,
  type Message,
  type MessageAttachment,
  type Person,
  type Project,
} from '@shared/types'
import { resolveBotWorkingDir } from '@shared/bot-cwd'
import { collectChatInputHistory } from '../store/input-history'
import { EMPTY_MESSAGES } from '../store/message-buckets'
import type { QueuedSend } from '../store/send-queue'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import { Avatar } from './Avatars'
import { customThinkingLabel, displayModel, EngineIcon, ModelFields } from './ModelFields'
import { MessageBubble, MessageExtras, MessageToolTrace } from './MessageCards'
import { MessagesViewport } from './MessagesViewport'
import { TerminalSlot } from './TerminalTab'
import { ComposerStatusBar } from './ComposerStatusBar'
import { ChatComposer } from './ChatComposer'
import { BtwButton, BtwPanel, btwCommand, type useBtw } from './BtwPanel'
import { DirectMentionMenu } from './DirectMentionMenu'
import { matchHostMentionQuery, matchSkillMentionQuery } from './ComposerParts'
import type { PickedWebElement } from './browser-element-picker'
import { Tooltip } from './Tooltip'

export interface LoadOlderInput {
  bucket: string
  totalLoaded: number
  conversationId: string
  tabId?: string
  defaultTabId?: string
  beforeMessageId?: string
}

export interface DirectChatPaneProps {
  botId: string
  tab: DirectTab
  pane: 'primary' | 'secondary'
  simpleMode?: boolean
  isSplit: boolean
  focusedPane: 'primary' | 'secondary'
  setFocusedPane: Dispatch<SetStateAction<'primary' | 'secondary'>>
  conversation: Conversation
  projectConversations: Conversation[]
  people: Record<string, Person>
  hosts: HostConfig[]
  activeHost: HostConfig
  activeProject: Project | undefined
  effectiveProjectId: string
  projectExecHost: HostConfig
  defaultDirectoryCwd: string
  activeGitCwd: string
  visibleGitEntries: GitChangeEntry[] | undefined
  messagesByBucket: Record<string, Message[]>
  hasMoreMessages: Record<string, boolean>
  loadingOlderMessages: Record<string, boolean>
  renderLimitByBucket: Record<string, number>
  initialRenderWindow: number
  sendQueue: QueuedSend[]
  activeStreams: Record<string, { conversationId: string; tabId?: string }>
  availableEngines: EngineId[]
  modelsByEngine: Partial<Record<EngineId, ModelOption[]>>
  botSkillsById: Record<string, BotSkillInfo[]>
  drafts: Record<string, string>
  setDrafts: Dispatch<SetStateAction<Record<string, string>>>
  pendingAttachments: Record<string, MessageAttachment[]>
  pickedElements: Record<string, Array<PickedWebElement & { id: string }>>
  selectedTargetHosts: Record<string, string[]>
  planModes: Record<string, boolean>
  togglePlanMode: (key: string) => void
  directMentionTabId: string | null
  setDirectMentionTabId: Dispatch<SetStateAction<string | null>>
  directMentionIndex: number
  setDirectMentionIndex: Dispatch<SetStateAction<number>>
  dragOverKey: string | null
  setDragOverKey: Dispatch<SetStateAction<string | null>>
  sendWarning: string
  setSendWarning: Dispatch<SetStateAction<string>>
  compactingTabs: Record<string, boolean>
  syncedMsgIds: Record<string, boolean>
  expandedToolIds: Record<string, boolean>
  expandedArtifactIds: Record<string, boolean>
  emptyArtifacts: ArtifactRef[]
  btw: ReturnType<typeof useBtw>
  directScrollRefs: MutableRefObject<Record<string, HTMLDivElement | null>>
  directInputRefs: MutableRefObject<Record<string, HTMLTextAreaElement | null>>

  // Handlers
  toggleSplit: (botId: string) => Promise<void>
  updateTerminalSlot: (tabId: string, el: HTMLDivElement | null) => void
  handleLoadOlderForContainer: (container: HTMLDivElement | null, input: LoadOlderInput) => Promise<void>
  handleSelectConversation: (id: string) => void
  syncDirectReplyToGroup: (groupId: string, botName: string, message: Message) => Promise<void>
  openUrlInPreview: (rawUrl: string, opts?: { external?: boolean }) => void
  handleOpenBubbleFile: (href: string, projectId?: string) => void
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
  handleNoopPinArtifact: () => void
  handleNoopUnpinArtifact: () => void
  handleResolveApproval: (mid: string, dec: 'approved' | 'rejected' | InteractionResolution) => void
  handleOpenFileDiff: (entry: GitChangeEntry) => void
  handleOpenAllDiffs: (entries: GitChangeEntry[], title: string) => void
  handleRequestCompactContext: (convId: string, tab: DirectTab, botId: string) => void
  setTabDirectory: (tab: DirectTab, dir?: string, branch?: string) => Promise<void>
  pickTabDirectory: (tab: DirectTab, cwd: string) => Promise<void>
  openNewTab: (
    botId: string,
    kind: DirectTabKind,
    pane: 'primary' | 'secondary',
    opts?: { cwd?: string; branch?: string },
  ) => Promise<string>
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
  insertSkillMention: (key: string, skillName: string, isGroup: boolean) => void
  attachTargetHost: (key: string, hostId: string, isGroup: boolean) => void
  handleSend: (tabId?: string) => Promise<void>
  renderSendQueue: (conversationId: string, tabId?: string) => ReactNode
  renderPendingAttachments: (key: string) => ReactNode
  renderPickedElements: (key: string) => ReactNode
  renderTargetHosts: (key: string) => ReactNode
}

export function DirectChatPane({
  botId,
  tab,
  pane,
  simpleMode = false,
  isSplit,
  focusedPane,
  setFocusedPane,
  conversation,
  projectConversations,
  people,
  hosts,
  activeHost,
  activeProject,
  effectiveProjectId,
  projectExecHost,
  defaultDirectoryCwd,
  activeGitCwd,
  visibleGitEntries,
  messagesByBucket,
  hasMoreMessages,
  loadingOlderMessages,
  renderLimitByBucket,
  initialRenderWindow,
  sendQueue,
  activeStreams,
  availableEngines,
  modelsByEngine,
  botSkillsById,
  drafts,
  setDrafts,
  pendingAttachments,
  pickedElements,
  selectedTargetHosts,
  planModes,
  togglePlanMode,
  directMentionTabId,
  setDirectMentionTabId,
  directMentionIndex,
  setDirectMentionIndex,
  dragOverKey,
  setDragOverKey,
  sendWarning,
  setSendWarning,
  compactingTabs,
  syncedMsgIds,
  expandedToolIds,
  expandedArtifactIds,
  emptyArtifacts,
  btw,
  directScrollRefs,
  directInputRefs,
  toggleSplit,
  updateTerminalSlot,
  handleLoadOlderForContainer,
  handleSelectConversation,
  syncDirectReplyToGroup,
  openUrlInPreview,
  handleOpenBubbleFile,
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
  handleNoopPinArtifact,
  handleNoopUnpinArtifact,
  handleResolveApproval,
  handleOpenFileDiff,
  handleOpenAllDiffs,
  handleRequestCompactContext,
  setTabDirectory,
  pickTabDirectory,
  openNewTab,
  addFilesToComposer,
  handlePickComposerAttachments,
  handleComposerPaste,
  handleComposerHistoryKeyDown,
  resetInputHistory,
  ensureBotSkillsLoaded,
  insertSkillMention,
  attachTargetHost,
  handleSend,
  renderSendQueue,
  renderPendingAttachments,
  renderPickedElements,
  renderTargetHosts,
}: DirectChatPaneProps) {
  const store = useWorkspaceStore.getState()
  const bot = people[botId]
  if (!bot) return null

  const convId = directConvId(effectiveProjectId, botId)
  const defaultTid = defaultTabId(botId, effectiveProjectId)
  const tabMessages = messagesByBucket[messageBucketKey(convId, tab.id)] ?? EMPTY_MESSAGES
  const tabQueuedTexts = sendQueue
    .filter(
      (item) =>
        item.hostId === activeHost.id &&
        item.input.conversationId === convId &&
        (item.input.tabId ?? defaultTabId(botId, effectiveProjectId)) === tab.id,
    )
    .map((item) => item.input.text)
  const tabInputHistory = collectChatInputHistory(tabMessages, tabQueuedTexts)
  const tabDraft = drafts[tab.id] ?? ''
  const isBtw = btwCommand.test(tabDraft.trimStart())
  const memoryMentionQuery = tabDraft.match(/(?:^|[\s，,])@([^\s@]*)$/u)?.[1]
  const memoryOptions = [
    { name: '个人记忆', detail: bot.name },
    ...(activeProject?.kind === 'project' && (!bot.id.startsWith('ga-') || activeProject.id === bot.ownerProjectId)
      ? [{ name: '项目记忆', detail: activeProject.name }]
      : []),
  ].filter(
    (option) =>
      directMentionTabId === tab.id && memoryMentionQuery !== undefined && option.name.includes(memoryMentionQuery),
  )
  const tabSelectedHostIds = selectedTargetHosts[tab.id] ?? []
  const directSkillOptions =
    directMentionTabId === tab.id && memoryMentionQuery !== undefined
      ? (botSkillsById[botId] ?? []).filter((skill) => matchSkillMentionQuery(skill, memoryMentionQuery))
      : []
  const directHostOptions =
    directMentionTabId === tab.id && memoryMentionQuery !== undefined
      ? hosts.filter(
          (h) =>
            h.kind === 'remote' &&
            h.id !== projectExecHost.id &&
            !tabSelectedHostIds.includes(h.id) &&
            matchHostMentionQuery(h, memoryMentionQuery),
        )
      : []
  const directMentionItems: Array<
    | { kind: 'skill'; skill: BotSkillInfo }
    | { kind: 'memory'; name: string; detail: string }
    | { kind: 'host'; host: HostConfig }
  > = [
    ...directSkillOptions.map((skill) => ({ kind: 'skill' as const, skill })),
    ...memoryOptions.map((option) => ({ kind: 'memory' as const, name: option.name, detail: option.detail })),
    ...directHostOptions.map((host) => ({ kind: 'host' as const, host })),
  ]
  const insertMemoryMention = (name: string) => {
    const next = tabDraft.replace(/@[^@\s]*$/u, `@${name} `)
    setDrafts((ds) => ({ ...ds, [tab.id]: next }))
    resetInputHistory(tab.id)
    setDirectMentionTabId(null)
    setDirectMentionIndex(0)
    requestAnimationFrame(() => {
      const input = directInputRefs.current[tab.id]
      input?.focus()
      input?.setSelectionRange(next.length, next.length)
    })
  }
  const selectDirectMention = (item: (typeof directMentionItems)[number]) => {
    if (item.kind === 'skill') {
      insertSkillMention(tab.id, item.skill.name, false)
    } else if (item.kind === 'memory') {
      insertMemoryMention(item.name)
    } else {
      attachTargetHost(tab.id, item.host.id, false)
    }
  }
  const { cwd: effectiveCwd, source } = resolveBotWorkingDir({
    tabCwd: tab.cwd,
    botCwd: bot.cwd,
    projectRootPath: activeProject?.rootPath,
  })
  const activeTabStream = Object.entries(activeStreams).find(([, s]) => s.tabId === tab.id)
  const tabSessionKey = activeTabStream?.[0] ?? `${activeHost.id}:${effectiveProjectId}:${tab.id}`
  const isTabStreaming = Boolean(activeTabStream) || tabMessages.some((m) => m.streaming)
  const tabEngine = tab.engine ?? bot.engine ?? 'pi'
  const tabModel = tab.model !== undefined ? tab.model : (bot.model ?? '')
  const tabThinkingLevel = tab.thinkingLevel !== undefined ? tab.thinkingLevel : (bot.thinkingLevel ?? '')
  const tabThinkingText = customThinkingLabel(tabEngine, tabModel, tabThinkingLevel, modelsByEngine[tabEngine])
  const hasTabSendable = !!tabDraft.trim() || !!pendingAttachments[tab.id]?.length || !!pickedElements[tab.id]?.length

  return (
    <div
      className={`chat-pane ${simpleMode ? 'is-simple-mode' : ''} ${isSplit && focusedPane === pane ? 'pane-focused' : ''}`}
      onMouseDown={() => {
        if (isSplit) setFocusedPane(pane)
      }}
    >
      {isSplit && (
        <div className="pane-header">
          <span className="pane-title">
            {tab.kind === 'terminal' ? <TerminalSquare size={14} /> : <MessageCircle size={14} />}
            {tab.title}
          </span>
          {pane === 'secondary' && (
            <Tooltip content="关闭分屏">
              <button
                type="button"
                className="pane-close"
                aria-label="关闭分屏"
                onClick={(e) => {
                  e.stopPropagation()
                  void toggleSplit(botId)
                }}
              >
                <X size={13} />
              </button>
            </Tooltip>
          )}
        </div>
      )}
      {tab.kind === 'terminal' ? (
        <TerminalSlot tabId={tab.id} onSlotChange={updateTerminalSlot} />
      ) : (
        <>
          <MessagesViewport
            resetKey={`${conversation.id}:${tab.id}`}
            scrollContainerRef={(el) => {
              directScrollRefs.current[tab.id] = el
            }}
            onScroll={(e) => {
              const el = e.currentTarget
              if (el.scrollTop > 80) return
              const bucket = messageBucketKey(conversation.id, tab.id)
              const renderLimit = renderLimitByBucket[bucket] ?? initialRenderWindow
              const hasHiddenLocal = tabMessages.length > renderLimit
              const firstMsg = tabMessages[0]
              if (!hasHiddenLocal && (!firstMsg || !hasMoreMessages[bucket] || loadingOlderMessages[bucket])) return
              void handleLoadOlderForContainer(el, {
                bucket,
                totalLoaded: tabMessages.length,
                conversationId: conversation.id,
                tabId: tab.id,
                defaultTabId: defaultTid,
                beforeMessageId: firstMsg?.id,
              })
            }}
          >
            <div className="timeline">
              {!simpleMode && (
                <div className="date-divider">
                  <span>{tab.title}</span>
                </div>
              )}
              {(() => {
                const bucket = messageBucketKey(conversation.id, tab.id)
                const renderLimit = renderLimitByBucket[bucket] ?? initialRenderWindow
                const hiddenLocalCount = Math.max(0, tabMessages.length - renderLimit)
                const firstMsg = tabMessages[0]
                if (hiddenLocalCount === 0 && (!firstMsg || !hasMoreMessages[bucket])) return null
                const isLoading = Boolean(loadingOlderMessages[bucket])
                return (
                  <div className="load-older-bar">
                    <button
                      type="button"
                      className="load-older-btn"
                      disabled={isLoading}
                      onClick={() =>
                        void handleLoadOlderForContainer(directScrollRefs.current[tab.id] ?? null, {
                          bucket,
                          totalLoaded: tabMessages.length,
                          conversationId: conversation.id,
                          tabId: tab.id,
                          defaultTabId: defaultTid,
                          beforeMessageId: firstMsg?.id,
                        })
                      }
                    >
                      <History size={12} />
                      {isLoading ? '加载更早消息中…' : '加载更早消息'}
                    </button>
                  </div>
                )
              })()}
              {tab.handoff && (
                <div className="handoff-card">
                  <div className="handoff-head">
                    <div className="handoff-title">
                      <Users size={14} />
                      <strong>群聊上下文接续 · {tab.handoff.sourceGroupName}</strong>
                      <span className="handoff-badge">
                        {formatContextScopeLabel(tab.handoff.scope)} · {tab.handoff.items.length} 条
                        {tab.handoff.artifacts?.length ? ` · ${tab.handoff.artifacts.length} 个产物` : ''}
                        {tab.handoff.replyText ? ' · 含本次回复' : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => handleSelectConversation(tab.handoff!.sourceGroupId)}
                    >
                      返回群聊
                    </button>
                  </div>
                  <div className="handoff-trigger">
                    <span>触发指令（{tab.handoff.triggerTime}）：</span>
                    {tab.handoff.triggerText}
                  </div>
                  {tab.handoff.replyText && (
                    <div className="handoff-reply">
                      <span>本次群聊回复{tab.handoff.replyTime ? `（${tab.handoff.replyTime}）` : ''}：</span>
                      <div className="handoff-reply-body">{tab.handoff.replyText}</div>
                    </div>
                  )}
                  {tab.handoff.artifacts && tab.handoff.artifacts.length > 0 && (
                    <div className="handoff-artifacts">
                      {tab.handoff.artifacts.map((art) => (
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
                  {tab.handoff.items.length > 0 && (
                    <div className="handoff-items">
                      {tab.handoff.items.map((item, idx) => (
                        <div className="handoff-item" key={idx}>
                          <strong>{item.senderName}</strong>
                          <small>{item.time}</small>
                          <span>{item.text}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {(() => {
                const bucket = messageBucketKey(conversation.id, tab.id)
                const renderLimit = renderLimitByBucket[bucket] ?? initialRenderWindow
                const renderedTabMessages =
                  tabMessages.length > renderLimit ? tabMessages.slice(tabMessages.length - renderLimit) : tabMessages
                const projectGroups = simpleMode ? [] : projectConversations.filter((c) => c.kind === 'group')
                const defaultTargetGroup =
                  (tab.handoff?.sourceGroupId
                    ? projectGroups.find((g) => g.id === tab.handoff?.sourceGroupId)
                    : undefined) ?? projectGroups[0]
                const tabProjectId = tab.projectId ?? effectiveProjectId
                return renderedTabMessages.map((m) => {
                  const canSyncToGroup =
                    m.sender !== 'me' && !m.streaming && Boolean(m.text.trim()) && projectGroups.length > 0
                  const isSynced = Boolean(syncedMsgIds[m.id])

                  return (
                    <div className={`message-row ${m.sender === 'me' ? 'mine' : ''}`} key={m.id} data-message-id={m.id}>
                      {!simpleMode && <Avatar id={m.sender} size="small" />}
                      <div className="message-content">
                        {!simpleMode && (
                          <div className="message-meta">
                            <strong>{people[m.sender]?.name ?? '已移除的 Bot'}</strong>
                            <span>{m.time}</span>
                            {canSyncToGroup &&
                              (projectGroups.length === 1 && defaultTargetGroup ? (
                                <button
                                  type="button"
                                  className={`sync-group-btn ${isSynced ? 'is-synced' : ''}`}
                                  onClick={() => void syncDirectReplyToGroup(defaultTargetGroup.id, bot.name, m)}
                                >
                                  {isSynced ? (
                                    <>
                                      <Check size={12} /> 已同步到「{defaultTargetGroup.name}」
                                    </>
                                  ) : (
                                    <>
                                      同步到「{defaultTargetGroup.name}」 <ArrowRight size={12} />
                                    </>
                                  )}
                                </button>
                              ) : (
                                <DropdownMenu.Root>
                                  <DropdownMenu.Trigger asChild>
                                    <button type="button" className={`sync-group-btn ${isSynced ? 'is-synced' : ''}`}>
                                      {isSynced ? (
                                        <>
                                          <Check size={12} /> 已同步到群聊
                                        </>
                                      ) : (
                                        <>
                                          同步到群聊 <ChevronDown size={12} />
                                        </>
                                      )}
                                    </button>
                                  </DropdownMenu.Trigger>
                                  <DropdownMenu.Portal>
                                    <DropdownMenu.Content className="popup" sideOffset={4} align="start">
                                      {projectGroups.map((g) => (
                                        <DropdownMenu.Item
                                          key={g.id}
                                          className="popup-item"
                                          onSelect={() => void syncDirectReplyToGroup(g.id, bot.name, m)}
                                        >
                                          <Users size={14} /> {g.name}
                                        </DropdownMenu.Item>
                                      ))}
                                    </DropdownMenu.Content>
                                  </DropdownMenu.Portal>
                                </DropdownMenu.Root>
                              ))}
                          </div>
                        )}
                        <MessageBubble
                          message={m}
                          people={people}
                          simpleMode={simpleMode}
                          onOpenUrl={openUrlInPreview}
                          projectId={tabProjectId}
                          conversationId={convId}
                          tabId={tab.id}
                          contextBotId={botId}
                          onOpenFile={handleOpenBubbleFile}
                          onSaveAsArtifact={(msg, meta) => void onSaveAsArtifact(msg, meta)}
                          onSaveFileAsArtifact={onSaveFileAsArtifact}
                          onSaveContentAsArtifact={onSaveContentAsArtifact}
                        />
                        <MessageToolTrace
                          message={m}
                          expandedToolIds={expandedToolIds}
                          onToggleTool={handleToggleTool}
                        />
                        <MessageExtras
                          message={m}
                          conversation={conversation}
                          simpleMode={simpleMode}
                          expandedToolIds={expandedToolIds}
                          expandedArtifactIds={expandedArtifactIds}
                          pinnedArtifacts={emptyArtifacts}
                          projectBots={projectBots}
                          projectGroups={projectGroups}
                          activeBotId={botId}
                          onToggleTool={handleToggleTool}
                          onToggleArtifact={handleToggleArtifact}
                          onOpenArtifact={onOpenArtifact}
                          onQuoteArtifact={onQuoteArtifact}
                          onShareArtifactWeb={onShareArtifactWeb}
                          activeWebShareTargetKeys={activeWebShareTargetKeys}
                          onUpdateArtifactShare={onUpdateArtifactShare}
                          onDeleteArtifact={onDeleteArtifactItem}
                          onPinArtifact={handleNoopPinArtifact}
                          onUnpinArtifact={handleNoopUnpinArtifact}
                          onResolveApproval={handleResolveApproval}
                          gitCwd={effectiveCwd}
                          gitEntries={effectiveCwd === activeGitCwd ? visibleGitEntries : undefined}
                          onOpenFileDiff={handleOpenFileDiff}
                          onOpenAllDiffs={handleOpenAllDiffs}
                        />
                      </div>
                    </div>
                  )
                })
              })()}
              {!tabMessages.length && !tab.handoff && (
                <div className="empty-chat">
                  <MessageCircle size={24} />
                  <p>在「{tab.title}」中开始新聊天</p>
                </div>
              )}
            </div>
          </MessagesViewport>
          <ChatComposer
            warning={sendWarning}
            onDismissWarning={() => setSendWarning('')}
            beforeComposer={
              <>
                <BtwPanel
                  btw={btw}
                  tabId={tab.id}
                  onInsert={(body) => {
                    setDrafts((prev) => ({ ...prev, [tab.id]: [prev[tab.id], body].filter(Boolean).join('\n\n') }))
                    resetInputHistory(tab.id)
                    requestAnimationFrame(() => directInputRefs.current[tab.id]?.focus())
                  }}
                />
                <ComposerStatusBar
                  tabId={tab.id}
                  messages={tabMessages}
                  execHostId={projectExecHost.id}
                  hostReady={projectExecHost.kind === 'local' || projectExecHost.status === 'connected'}
                  cwd={effectiveCwd}
                  engine={tabEngine}
                  model={tabModel}
                  compact={isSplit}
                  compactingContext={Boolean(compactingTabs[tab.id])}
                  onCompactContext={() => handleRequestCompactContext(convId, tab, botId)}
                  directory={{
                    source,
                    defaultCwd: defaultDirectoryCwd,
                    onFollow: () => setTabDirectory(tab),
                    onPick: () => pickTabDirectory(tab, effectiveCwd),
                    onOpenCli: () => openNewTab(botId, 'terminal', pane, { cwd: effectiveCwd, branch: tab.branch }),
                  }}
                  onBranchChanged={async (nextBranch) => {
                    if (tab.cwd) await setTabDirectory(tab, tab.cwd, nextBranch)
                  }}
                  onSelectWorktree={async (worktreePath, branch) => {
                    await setTabDirectory(tab, worktreePath, branch)
                  }}
                />
              </>
            }
            topSlot={
              <>
                {renderSendQueue(convId, tab.id)}
                {renderPendingAttachments(tab.id)}
                {renderPickedElements(tab.id)}
                {renderTargetHosts(tab.id)}
              </>
            }
            textareaRef={(el) => {
              directInputRefs.current[tab.id] = el
            }}
            ariaLabel={`在 ${tab.title} 输入消息`}
            placeholder={
              planModes[tab.id]
                ? '计划模式：描述需求，仅只读分析并输出实现方案，不修改文件…'
                : simpleMode
                  ? '输入消息，@ 引用技能或文件…'
                  : `在「${tab.title}」发送消息给 ${bot.name}，输入 @ 关联技能、主机或记忆...`
            }
            value={tabDraft}
            onChange={(value) => {
              resetInputHistory(tab.id)
              setDrafts((ds) => ({ ...ds, [tab.id]: value }))
              const isMentioning = /(?:^|[\s，,])@[^\s@]*$/u.test(value)
              setDirectMentionTabId(isMentioning ? tab.id : null)
              setDirectMentionIndex(0)
              if (isMentioning) ensureBotSkillsLoaded(botId)
            }}
            onBlur={() => {
              setDirectMentionTabId(null)
              setDirectMentionIndex(0)
            }}
            onPaste={(e) => handleComposerPaste(tab.id, e)}
            onKeyDown={(e) => {
              if (directMentionItems.length > 0 && !e.nativeEvent.isComposing) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  setDirectMentionIndex((i) => (i + 1) % directMentionItems.length)
                  return
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  setDirectMentionIndex((i) => (i - 1 + directMentionItems.length) % directMentionItems.length)
                  return
                }
                if (!e.shiftKey && (e.key === 'Enter' || e.key === 'Tab')) {
                  e.preventDefault()
                  selectDirectMention(
                    directMentionItems[Math.min(directMentionIndex, directMentionItems.length - 1)],
                  )
                  return
                }
              }
              if (
                directMentionItems.length === 0 &&
                handleComposerHistoryKeyDown(e, tab.id, tabDraft, tabInputHistory, () => {
                  setDirectMentionTabId(null)
                  setDirectMentionIndex(0)
                })
              ) {
                return
              }
              if (e.key === 'Tab' && e.shiftKey && !e.nativeEvent.isComposing && directMentionItems.length === 0) {
                e.preventDefault()
                togglePlanMode(tab.id)
                return
              }
              if (e.key === 'Escape') {
                if (isBtw && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  setDrafts((ds) => ({ ...ds, [tab.id]: tabDraft.trimStart().replace(btwCommand, '') }))
                }
                setDirectMentionTabId(null)
                setDirectMentionIndex(0)
                return
              }
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void handleSend(tab.id)
              }
            }}
            isDragOver={dragOverKey === tab.id}
            onDragOverChange={(over) => setDragOverKey(over ? tab.id : (k) => (k === tab.id ? null : k))}
            onDropFiles={(files) => void addFilesToComposer(tab.id, files)}
            mentionMenu={
              <DirectMentionMenu
                skillOptions={directSkillOptions}
                memoryOptions={memoryOptions}
                hostOptions={directHostOptions}
                activeIndex={directMentionIndex}
                onHoverIndex={setDirectMentionIndex}
                onSelectSkill={(name) => insertSkillMention(tab.id, name, false)}
                onSelectMemory={insertMemoryMention}
                onSelectHost={(hostId) => attachTargetHost(tab.id, hostId, false)}
              />
            }
            onPickAttachments={() => void handlePickComposerAttachments(tab.id)}
            planMode={Boolean(planModes[tab.id])}
            onTogglePlanMode={() => togglePlanMode(tab.id)}
            actionsSlot={
              <>
                <BtwButton btw={btw} tabId={tab.id} />
                <Popover.Root key={`${botId}-${tab.id}`}>
                  <Tooltip
                    content={`${engineNames[tabEngine] ?? tabEngine} · 切换适配器、模型与思考等级${tabThinkingText ? `（当前：${tabThinkingText}）` : ''}`}
                  >
                    <Popover.Trigger asChild>
                      <button
                        type="button"
                        className={`composer-model ${!tabModel.trim() ? 'is-unset' : ''}`}
                        aria-label="选择适配器和模型"
                      >
                        <EngineIcon engine={tabEngine} />
                        <span>{displayModel(tabEngine, tabModel, modelsByEngine[tabEngine])}</span>
                        {tabThinkingText && <em className="composer-model-effort">{tabThinkingText}</em>}
                        <ChevronDown size={14} />
                      </button>
                    </Popover.Trigger>
                  </Tooltip>
                  <Popover.Portal>
                    <Popover.Content className="model-popover" align="end" side="top" sideOffset={10}>
                      <ModelFields
                        key={`${effectiveProjectId}:${activeProject?.hostId ?? 'local'}`}
                        prefix={`composer-${tab.id}`}
                        engine={tabEngine}
                        model={tabModel}
                        thinkingLevel={tabThinkingLevel}
                        availableEngines={availableEngines}
                        dynamicModels={modelsByEngine[tabEngine]}
                        onEngine={(engine) => {
                          const latestTab = useWorkspaceStore.getState().directTabs.find((t) => t.id === tab.id) ?? tab
                          void store.upsertTab({ ...latestTab, engine, model: '', thinkingLevel: '' })
                          void store.updateBot(botId, { engine, model: '', thinkingLevel: '' })
                          void store.refreshModels(engine)
                        }}
                        onModel={(model) => {
                          setSendWarning('')
                          const latestTab = useWorkspaceStore.getState().directTabs.find((t) => t.id === tab.id) ?? tab
                          const latestEngine = latestTab.engine ?? tabEngine
                          const latestThinkingLevel = latestTab.thinkingLevel ?? tabThinkingLevel
                          void store.upsertTab({
                            ...latestTab,
                            engine: latestEngine,
                            model,
                            thinkingLevel: latestThinkingLevel,
                          })
                          void store.updateBot(botId, {
                            engine: latestEngine,
                            model,
                            thinkingLevel: latestThinkingLevel,
                          })
                        }}
                        onThinkingLevel={(thinkingLevel) => {
                          const latestTab = useWorkspaceStore.getState().directTabs.find((t) => t.id === tab.id) ?? tab
                          const latestEngine = latestTab.engine ?? tabEngine
                          const latestModel = latestTab.model !== undefined ? latestTab.model : tabModel
                          void store.upsertTab({
                            ...latestTab,
                            engine: latestEngine,
                            model: latestModel,
                            thinkingLevel,
                          })
                          void store.updateBot(botId, {
                            engine: latestEngine,
                            model: latestModel,
                            thinkingLevel,
                          })
                        }}
                        onRefreshModels={async (eng) => {
                          await store.refreshAvailableEngines()
                          await store.refreshModels(eng)
                        }}
                      />
                    </Popover.Content>
                  </Popover.Portal>
                </Popover.Root>
              </>
            }
            showStop={isTabStreaming}
            onStop={() => void store.abortStream(tabSessionKey)}
            sendMode={isBtw ? 'btw' : isTabStreaming ? 'queue' : 'send'}
            sendDisabled={!hasTabSendable}
            onSend={() => void handleSend(tab.id)}
          />
        </>
      )}
    </div>
  )
}
