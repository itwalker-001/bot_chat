import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { MessageCircle, Sparkles } from 'lucide-react'
import {
  DEFAULT_PROJECT_ID,
  defaultTabId,
  directConvId,
  directPaneKey,
  messageBucketKey,
  projectAssistantId,
  type ArtifactRef,
  type Conversation,
  type DirectTab,
  type EngineId,
  type InteractionResolution,
  type Message,
  type Person,
  type ThinkingLevel,
} from '@shared/types'
import { resolveBotWorkingDir } from '@shared/bot-cwd'
import { EMPTY_MESSAGES } from './store/message-buckets'
import {
  filterSimpleModeTabs,
  persistUiMode,
  readInitialUiMode,
  resolveSimpleModeTarget,
  type UiMode,
} from './store/ui-mode'
import { PeopleContext } from './components/Avatars'
import { AppModals } from './components/AppModals'
import { AppTitlebar } from './components/AppTitlebar'
import { AppRail } from './components/AppRail'
import { ChatHeaderBar } from './components/ChatHeaderBar'
import { SimpleModeHeader } from './components/SimpleModeHeader'
import { SimpleProjectSidebar } from './components/SimpleProjectSidebar'
import { SkillLibraryPanel } from './components/SkillLibraryPanel'
import { RemoteDirectoryDialog } from './components/RemoteDirectoryDialog'
import { DirectChatPane } from './components/DirectChatPane'
import { GroupChatPane } from './components/GroupChatPane'
import { BrowserPreviewPane } from './components/BrowserPreviewPane'
import { useBrowserPreview } from './hooks/useBrowserPreview'
import { useGitChanges } from './hooks/useGitChanges'
import { useComposerController } from './hooks/useComposerController'
import { useDirectTabs } from './hooks/useDirectTabs'
import { INITIAL_RENDER_WINDOW, useChatScrollAndShortcuts } from './hooks/useChatScrollAndShortcuts'
import { useEntityDialogs } from './hooks/useEntityDialogs'
import { SessionHistoryView } from './components/SessionHistoryView'
import { useBtw } from './components/BtwPanel'
import { confirmAction, toast } from './ui'
import { ConversationSidebar } from './components/ConversationSidebar'
import { DetailsSidebar } from './components/DetailsSidebar'
import { GitChangesSidebar } from './components/GitChangesSidebar'
import { GitDiffPane } from './components/GitDiffPane'
import { useWorkspaceStore } from './store/useWorkspaceStore'

export default function App() {
  const store = useWorkspaceStore.getState()
  const {
    ready,
    dataDir,
    defaultDataDir,
    appVersion,
    proxy,
    hosts,
    activeHostId,
    projects,
    activeProjectId,
    people,
    conversations,
    messagesByBucket,
    lastMessageSummaryByConv,
    hasMoreMessages,
    loadingOlderMessages,
    soul,
    memory,
    directTabs,
    paneState,
    favorites,
    selectedConversationId,
    activeBotId,
    modelsByEngine,
    availableEngines,
    activeStreams,
    remoteProxyBySession,
    sendQueue,
  } = useWorkspaceStore(
    useShallow((s) => ({
      ready: s.ready,
      dataDir: s.dataDir,
      defaultDataDir: s.defaultDataDir,
      appVersion: s.appVersion,
      proxy: s.proxy,
      hosts: s.hosts,
      activeHostId: s.activeHostId,
      projects: s.projects,
      activeProjectId: s.activeProjectId,
      people: s.people,
      conversations: s.conversations,
      messagesByBucket: s.messagesByBucket,
      lastMessageSummaryByConv: s.lastMessageSummaryByConv,
      hasMoreMessages: s.hasMoreMessages,
      loadingOlderMessages: s.loadingOlderMessages,
      soul: s.soul,
      memory: s.memory,
      directTabs: s.directTabs,
      paneState: s.paneState,
      favorites: s.favorites,
      selectedConversationId: s.selectedConversationId,
      activeBotId: s.activeBotId,
      modelsByEngine: s.modelsByEngine,
      availableEngines: s.availableEngines,
      activeStreams: s.activeStreams,
      remoteProxyBySession: s.remoteProxyBySession,
      sendQueue: s.sendQueue,
    })),
  )

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem('bot-chat-theme') === 'dark' ? 'dark' : 'light'
    } catch {
      return 'light'
    }
  })

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try {
      localStorage.setItem('bot-chat-theme', theme)
    } catch {
      // ignore
    }
  }, [theme])

  const [winMaximized, setWinMaximized] = useState(false)
  const [winPlatform, setWinPlatform] = useState('')
  useEffect(() => {
    void store.init()
    void window.desktopApi.window.getState().then((st) => {
      setWinMaximized(st.maximized)
      setWinPlatform(st.platform)
    })
    return window.desktopApi.window.onStateChange((st) => setWinMaximized(st.maximized))
  }, [])

  const [query, setQuery] = useState('')
  const btw = useBtw(directTabs)
  const [uiMode, setUiMode] = useState<UiMode>(() => readInitialUiMode())
  const isSimpleMode = uiMode === 'simple'

  const [showMembers, setShowMembers] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('bot-chat-details-open')
      return saved === null ? true : saved === 'true'
    } catch {
      return true
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem('bot-chat-details-open', String(showMembers))
    } catch {
      // ignore
    }
  }, [showMembers])

  const favoriteMessageIds = useMemo(() => new Set(favorites.map((f) => f.messageId)), [favorites])
  const [botDetailTab, setBotDetailTab] = useState<'info' | 'appearance' | 'favorites'>('info')
  const [focusedPane, setFocusedPane] = useState<'primary' | 'secondary'>('primary')
  const [expandedRouteMsgId, setExpandedRouteMsgId] = useState<string | null>(null)
  const [expandedToolIds, setExpandedToolIds] = useState<Record<string, boolean>>({})
  const [expandedArtifactIds, setExpandedArtifactIds] = useState<Record<string, boolean>>({})
  const [compactingTabs, setCompactingTabs] = useState<Record<string, boolean>>({})
  const [retryingGroupBots, setRetryingGroupBots] = useState<Record<string, boolean>>({})
  const [retryError, setRetryError] = useState('')
  const [syncedMsgIds, setSyncedMsgIds] = useState<Record<string, boolean>>({})
  const [terminalSlots, setTerminalSlots] = useState<Record<string, HTMLDivElement>>({})
  const updateTerminalSlot = useCallback((tabId: string, element: HTMLDivElement | null) => {
    setTerminalSlots((slots) => {
      if (element) return slots[tabId] === element ? slots : { ...slots, [tabId]: element }
      if (!slots[tabId]) return slots
      const next = { ...slots }
      delete next[tabId]
      return next
    })
  }, [])
  const groupLogoInputRef = useRef<HTMLInputElement>(null)

  const activeHost = hosts.find((h) => h.id === activeHostId) ?? hosts[0]
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? projects[0]
  const projectExecHost =
    hosts.find((h) => h.id === activeProject?.hostId) ?? hosts.find((h) => h.id === 'local') ?? activeHost
  const effectiveProjectId = activeProject?.id ?? DEFAULT_PROJECT_ID

  const dialogs = useEntityDialogs({
    people,
    activeProject,
    effectiveProjectId,
    activeHostId,
    activeBotId,
    showMembers,
    setShowMembers,
  })

  const browser = useBrowserPreview({ setShowMembers, setFilePreview: dialogs.setFilePreview })

  const handleOpenBubbleFile = useCallback(
    (href: string, projectId?: string) => {
      if (projectId) browser.openFileInPreview({ projectId, href })
    },
    [browser.openFileInPreview],
  )

  const handleToggleFavorite = useCallback(
    (
      message: Message,
      meta: { projectId: string; botId: string; conversationId: string; tabId?: string },
    ) => {
      const state = useWorkspaceStore.getState()
      const senderName =
        state.people[message.sender]?.name ?? (message.sender === 'me' ? '我' : meta.botId)
      void state.toggleFavorite({
        projectId: meta.projectId,
        botId: meta.botId,
        conversationId: meta.conversationId,
        tabId: meta.tabId,
        messageId: message.id,
        sender: message.sender,
        senderName,
        text: message.text,
        attachments: message.attachments,
      })
    },
    [],
  )

  const handleToggleTool = useCallback((tid: string) => {
    setExpandedToolIds((p) => ({ ...p, [tid]: !p[tid] }))
  }, [])

  const handleToggleArtifact = useCallback((aid: string) => {
    setExpandedArtifactIds((p) => ({ ...p, [aid]: !p[aid] }))
  }, [])

  const handleResolveApproval = useCallback((mid: string, dec: 'approved' | 'rejected' | InteractionResolution) => {
    void useWorkspaceStore.getState().resolveApproval(mid, dec)
  }, [])

  const handleNoopPinArtifact = useCallback(() => {}, [])
  const handleNoopUnpinArtifact = useCallback(() => {}, [])
  const emptyArtifacts = useMemo<ArtifactRef[]>(() => [], [])

  const projectBotIds = useMemo(() => {
    if (!activeProject) return Object.keys(people).filter((id) => id !== 'me')
    if (activeProject.kind === 'general') return dialogs.templateBots.map((b) => b.id)
    const groupAssistantIds = conversations
      .filter((c) => c.kind === 'group' && (c.projectId ?? DEFAULT_PROJECT_ID) === activeProject.id)
      .map((g) => `ga-${g.id}`)
      .filter((id) => Boolean(people[id]))
    return Array.from(new Set([...groupAssistantIds, ...activeProject.botIds.filter((id) => Boolean(people[id]))]))
  }, [activeProject, dialogs.templateBots, people, conversations])
  const projectBotIdSet = useMemo(() => new Set(projectBotIds), [projectBotIds])

  const projectConversations = useMemo(() => {
    const groups = conversations.filter(
      (c) => c.kind === 'group' && (c.projectId ?? DEFAULT_PROJECT_ID) === effectiveProjectId,
    )
    const directs: Conversation[] = projectBotIds.map((botId) => {
      const cid = directConvId(effectiveProjectId, botId)
      const existing = conversations.find((c) => c.id === cid)
      const p = people[botId]
      if (existing) return { ...existing, name: p?.name ?? existing.name, subtitle: p?.role ?? existing.subtitle }
      return {
        id: cid,
        projectId: effectiveProjectId,
        name: p?.name ?? botId,
        kind: 'direct',
        subtitle: p?.role ?? '',
        members: ['me', botId],
      }
    })
    return [...groups, ...directs]
  }, [conversations, effectiveProjectId, projectBotIds, people])

  const { streamingConvIds, streamingTabIds, streamingProjectIds } = useMemo(() => {
    const convIds = new Set<string>()
    const tabIds = new Set<string>()
    const projIds = new Set<string>()
    const convProjectMap = new Map(conversations.map((c) => [c.id, c.projectId ?? DEFAULT_PROJECT_ID]))
    const tabProjectMap = new Map(directTabs.map((t) => [t.id, t.projectId ?? DEFAULT_PROJECT_ID]))
    for (const s of Object.values(activeStreams)) {
      if (s.conversationId) convIds.add(s.conversationId)
      if (s.tabId) tabIds.add(s.tabId)
      const pid =
        (s.tabId ? tabProjectMap.get(s.tabId) : undefined) ??
        (s.conversationId ? convProjectMap.get(s.conversationId) : undefined) ??
        (s.conversationId?.includes('::') ? s.conversationId.split('::')[0] : DEFAULT_PROJECT_ID)
      if (pid) projIds.add(pid)
    }
    return { streamingConvIds: convIds, streamingTabIds: tabIds, streamingProjectIds: projIds }
  }, [activeStreams, conversations, directTabs])

  const simplePaBotId = projectAssistantId(effectiveProjectId)
  const simplePaConvId = directConvId(effectiveProjectId, simplePaBotId)

  const conversation = useMemo(() => {
    if (isSimpleMode) {
      const paConv = projectConversations.find((c) => c.id === simplePaConvId)
      if (paConv) return paConv
      const paBot = people[simplePaBotId]
      if (paBot) {
        return {
          id: simplePaConvId,
          projectId: effectiveProjectId,
          name: paBot.name,
          kind: 'direct' as const,
          subtitle: paBot.role,
          members: ['me', paBot.id],
        }
      }
    }
    const found = projectConversations.find((c) => c.id === selectedConversationId)
    if (found) return found
    const candidateBotId = selectedConversationId.includes('::')
      ? selectedConversationId.split('::')[1]
      : selectedConversationId
    const assistant = people[candidateBotId]
    if (assistant && candidateBotId.startsWith('ga-')) {
      return {
        id: selectedConversationId,
        projectId: effectiveProjectId,
        name: assistant.name,
        kind: 'direct' as const,
        subtitle: assistant.role,
        members: ['me', assistant.id],
      }
    }
    return projectConversations[0]
  }, [isSimpleMode, simplePaConvId, simplePaBotId, projectConversations, selectedConversationId, people, effectiveProjectId])

  useEffect(() => {
    if (!ready || !isSimpleMode) return
    if (dialogs.skillLibraryOpen) dialogs.setSkillLibraryOpen(false)
    if (selectedConversationId !== simplePaConvId && people[simplePaBotId]) {
      store.selectConversation(simplePaConvId)
    }
  }, [ready, isSimpleMode, simplePaConvId, simplePaBotId, selectedConversationId, people, dialogs.skillLibraryOpen])

  const simpleModeTabs = useMemo(
    () => filterSimpleModeTabs({ directTabs, projectId: effectiveProjectId, query }),
    [directTabs, effectiveProjectId, query],
  )

  const handleSwitchUiMode = useCallback(
    async (nextMode: UiMode) => {
      persistUiMode(nextMode)
      setUiMode(nextMode)
      setQuery('')
      if (nextMode === 'simple') {
        dialogs.setSkillLibraryOpen(false)
        setShowMembers(false)
        const target = resolveSimpleModeTarget({
          projects,
          activeProjectId: activeProject?.id,
          directTabs,
        })
        if (target) {
          if (target.projectId !== activeProject?.id) {
            await store.switchProject(target.projectId)
          }
          store.selectConversation(target.conversationId)
        }
      }
    },
    [projects, activeProject?.id, directTabs],
  )

  const handleSimpleSelectProject = useCallback(async (projectId: string) => {
    setQuery('')
    await store.switchProject(projectId)
    store.selectConversation(directConvId(projectId, projectAssistantId(projectId)))
  }, [])

  const visible = useMemo(() => {
    if (!conversation) return EMPTY_MESSAGES
    return messagesByBucket[messageBucketKey(conversation.id)] ?? EMPTY_MESSAGES
  }, [messagesByBucket, conversation])
  const filtered = projectConversations.filter((c) => c.name.toLowerCase().includes(query.toLowerCase()))
  const directBotId = conversation?.kind === 'direct' ? conversation.members[1] : ''
  const activePaneKey = directBotId ? directPaneKey(effectiveProjectId, directBotId) : ''

  const getBotTabs = (botId: string, projId = effectiveProjectId): DirectTab[] => {
    const tabs = directTabs.filter(
      (t) => t.botId === botId && (t.projectId ?? DEFAULT_PROJECT_ID) === projId,
    )
    return tabs.length
      ? tabs
      : [{ id: defaultTabId(botId, projId), botId, projectId: projId, title: '主聊天', kind: 'chat' }]
  }

  const currentBotTabs = directBotId ? getBotTabs(directBotId) : []
  const currentPane = activePaneKey ? paneState[activePaneKey] : undefined
  const primaryTab = currentBotTabs.find((t) => t.id === currentPane?.activeTabId) ?? currentBotTabs[0]
  const secondaryTab = currentPane?.splitTabId
    ? currentBotTabs.find((t) => t.id === currentPane.splitTabId && t.id !== primaryTab?.id)
    : undefined
  const isSplit = Boolean(secondaryTab)
  const focusedTab = isSplit && focusedPane === 'secondary' ? secondaryTab : primaryTab

  const directoryDefaults = { botCwd: people[directBotId]?.cwd, projectRootPath: activeProject?.rootPath }
  const defaultDirectory = resolveBotWorkingDir(directoryDefaults)
  const resolveGroupModel = (bot: Person): { engine: EngineId; model: string; thinkingLevel: ThinkingLevel } => ({
    engine: bot.engine ?? 'pi',
    model: bot.model ?? '',
    thinkingLevel: (bot.thinkingLevel ?? '') as ThinkingLevel,
  })

  const composer = useComposerController({
    conversation,
    directBotId,
    effectiveProjectId,
    isSplit,
    focusedPane,
    primaryTab,
    secondaryTab,
    focusedTab,
    currentBotTabs,
    getBotTabs,
    people,
    hosts,
    activeHostId,
    availableEngines,
    modelsByEngine,
    sendQueue,
    resolveGroupModel,
    btwAsk: btw.ask,
  })

  const groupDraftText = conversation?.kind === 'group' ? composer.drafts[conversation.id] ?? '' : ''
  const groupMembers =
    conversation?.kind === 'group' ? conversation.members.filter((id) => id !== 'me' && Boolean(people[id])) : []
  const draftMentionNames = new Set(Array.from(groupDraftText.matchAll(/@([^\s@，。！、]+)/g), (m) => m[1]))
  const draftMentionedBots = groupMembers.filter((id) => draftMentionNames.has(people[id].name))
  const groupBots = draftMentionedBots.length ? draftMentionedBots : groupMembers
  const groupDirectory = resolveBotWorkingDir({
    botCwd: groupBots.length === 1 ? people[groupBots[0]]?.cwd : undefined,
    projectRootPath: activeProject?.rootPath,
  })
  const activeGitCwd = directBotId
    ? resolveBotWorkingDir({ ...directoryDefaults, tabCwd: focusedTab?.cwd }).cwd
    : groupDirectory.hasBoundRoot
      ? groupDirectory.cwd
      : ''

  const gitHostId = projectExecHost?.id
  const gitScopeKey = JSON.stringify([effectiveProjectId, conversation?.id, activeBotId, gitHostId, activeGitCwd])
  const git = useGitChanges({
    activeGitCwd,
    gitHostId,
    projectExecHost,
    gitScopeKey,
    activeStreamCount: Object.keys(activeStreams).length,
    onCloseBrowserPane: browser.closeBrowserPane,
  })

  function handleSelectConversation(id: string) {
    store.selectConversation(id)
    tabs.setSessionHistoryOpen(false)
    setBotDetailTab('info')
    setFocusedPane('primary')
    setExpandedToolIds({})
    setExpandedArtifactIds({})
    tabs.setEditingTabId(null)
    composer.setMentionOpen(false)
    composer.setMentionIndex(0)
    composer.setSendWarning('')
  }

  const tabs = useDirectTabs({
    conversation,
    directBotId,
    effectiveProjectId,
    selectedConversationId,
    activeProjectId,
    projectExecHost,
    people,
    paneState,
    currentBotTabs,
    primaryTab,
    secondaryTab,
    isSplit,
    streamingTabIds,
    focusedPane,
    setFocusedPane,
    getBotTabs,
    clearTabComposerState: composer.clearTabComposerState,
    onCleanupScrollRefs: (tabIds) => {
      for (const id of tabIds) delete scroll.directScrollRefs.current[id]
    },
    onSelectConversation: handleSelectConversation,
    onCloseDirectModal: () => dialogs.setDirectOpen(false),
  })

  const scroll = useChatScrollAndShortcuts({
    conversation,
    effectiveProjectId,
    primaryTab,
    secondaryTab,
    isSplit,
    focusedPane,
    visible,
    messagesByBucket,
    paneState,
    activeStreams,
    sessionHistoryOpen: tabs.sessionHistoryOpen,
    setSessionHistoryOpen: tabs.setSessionHistoryOpen,
  })

  async function handleRequestCompactContext(convId: string, tab: DirectTab, botId: string) {
    if (compactingTabs[tab.id]) return
    const ok = await confirmAction({
      title: '手动压缩上下文',
      description: '将对当前会话的历史上下文进行压缩摘要以释放上下文窗口，不会删除左侧聊天记录。确定现在压缩吗？',
      confirmLabel: '确认压缩',
      confirmTone: 'primary',
    })
    if (!ok) return
    setCompactingTabs((prev) => ({ ...prev, [tab.id]: true }))
    composer.setSendWarning('')
    try {
      const res = await window.desktopApi.chat.compact({
        conversationId: convId,
        projectId: tab.projectId ?? activeProjectId,
        botId,
        tabId: tab.id,
      })
      if (res.ok) toast.success(res.message)
      else toast.warning(res.message)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setCompactingTabs((prev) => {
        const next = { ...prev }
        delete next[tab.id]
        return next
      })
    }
  }

  async function syncDirectReplyToGroup(targetGroupId: string, botName: string, message: Message) {
    const cleanBody = message.text.trim().replace(/@/g, '@\u200b')
    if (!cleanBody) return
    await store.sendMessage({
      conversationId: targetGroupId,
      projectId: effectiveProjectId,
      text: `【同步自与 ${botName} 的私聊结论】\n\n${cleanBody}`,
    })
    setSyncedMsgIds((prev) => ({ ...prev, [message.id]: true }))
    window.setTimeout(() => {
      setSyncedMsgIds((prev) => {
        const next = { ...prev }
        delete next[message.id]
        return next
      })
    }, 2500)
  }

  async function retryGroupBot(userMessageId: string, botId: string) {
    const key = `${userMessageId}:${botId}`
    if (retryingGroupBots[key]) return
    setRetryError('')
    setRetryingGroupBots((state) => ({ ...state, [key]: true }))
    try {
      await store.retryGroupBot(userMessageId, botId)
    } catch (err) {
      setRetryError(err instanceof Error ? err.message : String(err))
    } finally {
      setRetryingGroupBots((state) => ({ ...state, [key]: false }))
    }
  }

  const isMac = winPlatform === 'darwin'

  if (!ready || !activeHost) {
    return (
      <div className="app-shell">
        <AppTitlebar isMac={isMac} winMaximized={winMaximized} />
        <div className="app" style={{ alignItems: 'center', justifyContent: 'center' }}>
          <div className="empty-chat" style={{ paddingTop: 0 }}>
            <Sparkles size={24} />
            <p>正在加载 Bot Chat 工作空间…</p>
          </div>
        </div>
      </div>
    )
  }

  const renderDirectPane = (botId: string, tab: DirectTab, pane: 'primary' | 'secondary', simpleMode = false) => (
    <DirectChatPane
      key={`${pane}-${tab.id}`}
      botId={botId}
      tab={tab}
      pane={pane}
      simpleMode={simpleMode}
      isSplit={simpleMode ? false : isSplit}
      focusedPane={focusedPane}
      setFocusedPane={setFocusedPane}
      conversation={conversation!}
      projectConversations={projectConversations}
      people={people}
      hosts={hosts}
      activeHost={activeHost}
      activeProject={activeProject}
      effectiveProjectId={effectiveProjectId}
      projectExecHost={projectExecHost}
      defaultDirectoryCwd={defaultDirectory.cwd}
      activeGitCwd={activeGitCwd}
      visibleGitEntries={git.visibleGitStatus?.entries}
      messagesByBucket={messagesByBucket}
      hasMoreMessages={hasMoreMessages}
      loadingOlderMessages={loadingOlderMessages}
      renderLimitByBucket={scroll.renderLimitByBucket}
      initialRenderWindow={INITIAL_RENDER_WINDOW}
      sendQueue={sendQueue}
      activeStreams={activeStreams}
      availableEngines={availableEngines}
      modelsByEngine={modelsByEngine}
      botSkillsById={dialogs.botSkillsById}
      drafts={composer.drafts}
      setDrafts={composer.setDrafts}
      pendingAttachments={composer.pendingAttachments}
      pickedElements={composer.pickedElements}
      selectedTargetHosts={composer.selectedTargetHosts}
      directMentionTabId={composer.directMentionTabId}
      setDirectMentionTabId={composer.setDirectMentionTabId}
      directMentionIndex={composer.directMentionIndex}
      setDirectMentionIndex={composer.setDirectMentionIndex}
      dragOverKey={composer.dragOverKey}
      setDragOverKey={composer.setDragOverKey}
      sendWarning={composer.sendWarning}
      setSendWarning={composer.setSendWarning}
      compactingTabs={compactingTabs}
      syncedMsgIds={syncedMsgIds}
      favoriteMessageIds={favoriteMessageIds}
      expandedToolIds={expandedToolIds}
      expandedArtifactIds={expandedArtifactIds}
      emptyArtifacts={emptyArtifacts}
      btw={btw}
      directScrollRefs={scroll.directScrollRefs}
      directInputRefs={composer.directInputRefs}
      toggleSplit={tabs.toggleSplit}
      updateTerminalSlot={updateTerminalSlot}
      handleLoadOlderForContainer={scroll.handleLoadOlderForContainer}
      handleSelectConversation={handleSelectConversation}
      syncDirectReplyToGroup={syncDirectReplyToGroup}
      openUrlInPreview={browser.openUrlInPreview}
      handleOpenBubbleFile={handleOpenBubbleFile}
      handleToggleFavorite={handleToggleFavorite}
      handleToggleTool={handleToggleTool}
      handleToggleArtifact={handleToggleArtifact}
      handleNoopPinArtifact={handleNoopPinArtifact}
      handleNoopUnpinArtifact={handleNoopUnpinArtifact}
      handleResolveApproval={handleResolveApproval}
      handleOpenFileDiff={git.handleOpenFileDiff}
      handleOpenAllDiffs={git.handleOpenAllDiffs}
      handleRequestCompactContext={handleRequestCompactContext}
      setTabDirectory={tabs.setTabDirectory}
      pickTabDirectory={tabs.pickTabDirectory}
      openNewTab={tabs.openNewTab}
      addFilesToComposer={composer.addFilesToComposer}
      handlePickComposerAttachments={composer.handlePickComposerAttachments}
      handleComposerPaste={composer.handleComposerPaste}
      handleComposerHistoryKeyDown={composer.handleComposerHistoryKeyDown}
      resetInputHistory={composer.resetInputHistory}
      ensureBotSkillsLoaded={dialogs.ensureBotSkillsLoaded}
      insertSkillMention={composer.insertSkillMention}
      attachTargetHost={composer.attachTargetHost}
      handleSend={composer.handleSend}
      renderSendQueue={composer.renderSendQueue}
      renderPendingAttachments={composer.renderPendingAttachments}
      renderPickedElements={composer.renderPickedElements}
      renderTargetHosts={composer.renderTargetHosts}
    />
  )

  const titlebarProjectLabel = isSimpleMode
    ? `${activeProject?.kind === 'general' ? '通用对话' : activeProject?.name ?? 'Bot Chat'} · 简洁模式`
    : dialogs.skillLibraryOpen
      ? '技能库'
      : activeProject?.name

  return (
    <PeopleContext.Provider value={people}>
      <div className="app-shell">
        <AppTitlebar
          isMac={isMac}
          winMaximized={winMaximized}
          projectLabel={titlebarProjectLabel}
        />
        <div className="app">
          <AppRail
            uiMode={uiMode}
            projects={projects}
            activeProjectId={activeProject?.id}
            streamingProjectIds={streamingProjectIds}
            skillLibraryOpen={!isSimpleMode && dialogs.skillLibraryOpen}
            theme={theme}
            appVersion={appVersion}
            onToggleUiMode={() => void handleSwitchUiMode(isSimpleMode ? 'bot' : 'simple')}
            onSelectProject={isSimpleMode ? (pid) => void handleSimpleSelectProject(pid) : undefined}
            onSetSkillLibraryOpen={dialogs.setSkillLibraryOpen}
            onOpenCreateProject={() => dialogs.setCreateProjectOpen(true)}
            onOpenHosts={() => dialogs.setHostsOpen(true)}
            onOpenRelay={() => dialogs.setRelayOpen(true)}
            onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            onOpenProfile={() => dialogs.setProfileOpen(true)}
          />

          {!isSimpleMode && dialogs.skillLibraryOpen ? (
            <SkillLibraryPanel onOpenUrl={browser.openUrlInPreview} />
          ) : (
            <>
              {isSimpleMode ? (
                <SimpleProjectSidebar
                  activeProject={activeProject}
                  hosts={hosts}
                  tabs={simpleModeTabs}
                  activeTabId={primaryTab?.id}
                  focusedTab={focusedTab}
                  activeGitCwd={activeGitCwd}
                  defaultDirectoryCwd={defaultDirectory.cwd}
                  streamingTabIds={streamingTabIds}
                  query={query}
                  editingTabId={tabs.editingTabId}
                  editingTabTitle={tabs.editingTabTitle}
                  onQueryChange={setQuery}
                  onOpenProjectSettings={() => dialogs.setProjectSettingsOpen(true)}
                  onOpenProjectMemory={() => dialogs.setProjectMemoryOpen(true)}
                  onSelectTab={(tabId) => {
                    tabs.setSessionHistoryOpen(false)
                    if (directBotId) void tabs.selectTab(directBotId, tabId)
                  }}
                  onOpenNewTab={(kind, opts) => {
                    tabs.setSessionHistoryOpen(false)
                    if (directBotId) void tabs.openNewTab(directBotId, kind, 'primary', opts)
                  }}
                  onStartRenameTab={(tab) => {
                    tabs.setEditingTabId(tab.id)
                    tabs.setEditingTabTitle(tab.title)
                  }}
                  onChangeEditingTitle={tabs.setEditingTabTitle}
                  onCommitRenameTab={() => void tabs.commitRenameTab()}
                  onCancelRenameTab={() => tabs.setEditingTabId(null)}
                  onCloseTab={(tabId) => {
                    if (directBotId) void tabs.handleCloseTab(directBotId, tabId)
                  }}
                />
              ) : (
                <ConversationSidebar
                  activeProject={activeProject}
                  hosts={hosts}
                  query={query}
                  onQueryChange={setQuery}
                  filteredConversations={filtered}
                  activeConversationId={conversation?.id}
                  streamingConvIds={streamingConvIds}
                  lastMessageSummaryByConv={lastMessageSummaryByConv}
                  onSelectConversation={handleSelectConversation}
                  onOpenProjectSettings={() => dialogs.setProjectSettingsOpen(true)}
                  onOpenProjectMemory={() => dialogs.setProjectMemoryOpen(true)}
                  onOpenCreateGroup={() => {
                    dialogs.setNewMembers([])
                    dialogs.setCreateOpen(true)
                  }}
                  onOpenCreateBot={() => dialogs.setBotOpen(true)}
                />
              )}

              <main className="chat">
                {conversation ? (
                  <>
                    {isSimpleMode ? (
                      <SimpleModeHeader
                        activeTab={primaryTab}
                        activeGitCwd={activeGitCwd}
                        gitChangeCount={git.gitChangeCount}
                        showGitChanges={git.showGitChanges}
                        gitDiffOpen={git.visibleGitDiffPane.open}
                        browserOpen={browser.browserState.open}
                        sessionHistoryOpen={tabs.sessionHistoryOpen}
                        editingTabId={tabs.editingTabId}
                        editingTabTitle={tabs.editingTabTitle}
                        onStartRenameTab={(tab) => {
                          tabs.setEditingTabId(tab.id)
                          tabs.setEditingTabTitle(tab.title)
                        }}
                        onChangeEditingTitle={tabs.setEditingTabTitle}
                        onCommitRenameTab={() => void tabs.commitRenameTab()}
                        onCancelRenameTab={() => tabs.setEditingTabId(null)}
                        onToggleGitChanges={() => {
                          git.setShowGitChanges((prev) => {
                            const next = !prev
                            if (next) void git.refreshGitChanges()
                            return next
                          })
                        }}
                        onToggleBrowser={() => {
                          git.closeGitDiffPane()
                          browser.toggleBrowserPane()
                        }}
                        onToggleSessionHistory={() => tabs.setSessionHistoryOpen((v) => !v)}
                      />
                    ) : (
                      <ChatHeaderBar
                      conversation={conversation}
                      directBotId={directBotId}
                      effectiveProjectId={effectiveProjectId}
                      people={people}
                      activeHost={activeHost}
                      projectExecHost={projectExecHost}
                      proxy={proxy}
                      modelsByEngine={modelsByEngine}
                      activeStreams={activeStreams}
                      remoteProxyBySession={remoteProxyBySession}
                      currentBotTabs={currentBotTabs}
                      primaryTab={primaryTab}
                      secondaryTab={secondaryTab}
                      focusedTab={focusedTab}
                      isSplit={isSplit}
                      focusedPane={focusedPane}
                      streamingTabIds={streamingTabIds}
                      activeGitCwd={activeGitCwd}
                      defaultDirectoryCwd={defaultDirectory.cwd}
                      gitChangeCount={git.gitChangeCount}
                      showGitChanges={git.showGitChanges}
                      gitDiffOpen={git.visibleGitDiffPane.open}
                      browserOpen={browser.browserState.open}
                      showMembers={showMembers}
                      sessionHistoryOpen={tabs.sessionHistoryOpen}
                      editingTabId={tabs.editingTabId}
                      editingTabTitle={tabs.editingTabTitle}
                      tabMenu={tabs.tabMenu}
                      tabMenuRef={tabs.tabMenuRef}
                      groupLogoInputRef={groupLogoInputRef}
                      onToggleGitChanges={() => {
                        git.setShowGitChanges((prev) => {
                          const next = !prev
                          if (next) {
                            setShowMembers(false)
                            void git.refreshGitChanges()
                          }
                          return next
                        })
                      }}
                      onToggleBrowser={() => {
                        git.closeGitDiffPane()
                        browser.toggleBrowserPane()
                      }}
                      onToggleMembers={() =>
                        setShowMembers((x) => {
                          const next = !x
                          if (next) {
                            browser.closeBrowserPane()
                            git.setShowGitChanges(false)
                          }
                          return next
                        })
                      }
                      onOpenGroupSettings={() => {
                        dialogs.setGroupDraft({
                          name: conversation.name,
                          logo: conversation.logo ?? '',
                          members: [...conversation.members],
                        })
                        dialogs.setLogoError('')
                        dialogs.setGroupSettingsOpen(true)
                      }}
                      onUploadGroupLogo={(file) => {
                        dialogs.readLogo(file, (logo) => dialogs.setGroupDraft((d) => (d ? { ...d, logo } : d)))
                      }}
                      onSelectTab={tabs.selectTab}
                      onSetSessionHistoryOpen={tabs.setSessionHistoryOpen}
                      onSetEditingTabId={tabs.setEditingTabId}
                      onSetEditingTabTitle={tabs.setEditingTabTitle}
                      onCommitRenameTab={tabs.commitRenameTab}
                      onSetTabMenu={tabs.setTabMenu}
                      onCloseTab={tabs.handleCloseTab}
                      onCloseTabBatch={tabs.handleCloseTabBatch}
                      onToggleSplit={tabs.toggleSplit}
                      onOpenNewTab={tabs.openNewTab}
                    />
                    )}

                    <div className="chat-body">
                      {conversation.kind === 'direct' && directBotId && tabs.sessionHistoryOpen ? (
                        <SessionHistoryView
                          projectId={effectiveProjectId}
                          botId={directBotId}
                          botName={
                            isSimpleMode
                              ? activeProject?.kind === 'general'
                                ? '通用对话'
                                : activeProject?.name ?? '会话'
                              : people[directBotId]?.name ?? 'Bot'
                          }
                          projectName={activeProject?.kind === 'project' ? activeProject.name : undefined}
                          activeTabId={primaryTab?.id}
                          splitTabId={isSimpleMode ? undefined : secondaryTab?.id}
                          activeStreamTabIds={
                            new Set(
                              Object.values(activeStreams)
                                .filter((s) => s.conversationId === conversation.id && s.tabId)
                                .map((s) => s.tabId!),
                            )
                          }
                          onLoadHistory={store.listSessionHistory}
                          onSelectSession={async (tabId) => {
                            const pKey = directPaneKey(effectiveProjectId, directBotId)
                            const alreadyOpen = currentBotTabs.some((t) => t.id === tabId)
                            if (alreadyOpen) {
                              await tabs.selectTab(directBotId, tabId)
                            } else {
                              await store.restoreSession(directBotId, tabId, pKey)
                            }
                            tabs.setSessionHistoryOpen(false)
                          }}
                          onNewChat={() => {
                            tabs.setSessionHistoryOpen(false)
                            void tabs.openNewTab(directBotId, 'chat')
                          }}
                          onDeleteSession={async (tabId) => {
                            const isOpen = currentBotTabs.some((t) => t.id === tabId)
                            if (isOpen && currentBotTabs.length > 1) {
                              await tabs.handleCloseTab(directBotId, tabId)
                            }
                            await store.deleteSession(directBotId, tabId)
                          }}
                        />
                      ) : conversation.kind === 'direct' && directBotId && primaryTab ? (
                        <div className={`chat-panes ${!isSimpleMode && isSplit ? 'split' : ''}`}>
                          {renderDirectPane(directBotId, primaryTab, 'primary', isSimpleMode)}
                          {!isSimpleMode && secondaryTab && renderDirectPane(directBotId, secondaryTab, 'secondary', false)}
                        </div>
                      ) : (
                        <GroupChatPane
                          conversation={conversation}
                          people={people}
                          hosts={hosts}
                          activeHost={activeHost}
                          activeProject={activeProject}
                          effectiveProjectId={effectiveProjectId}
                          projectExecHost={projectExecHost}
                          activeBotId={activeBotId}
                          activeGitCwd={activeGitCwd}
                          visibleGitEntries={git.visibleGitStatus?.entries}
                          visible={visible}
                          hasMoreMessages={hasMoreMessages}
                          loadingOlderMessages={loadingOlderMessages}
                          renderLimitByBucket={scroll.renderLimitByBucket}
                          initialRenderWindow={INITIAL_RENDER_WINDOW}
                          sendQueue={sendQueue}
                          activeStreams={activeStreams}
                          availableEngines={availableEngines}
                          modelsByEngine={modelsByEngine}
                          botSkillsById={dialogs.botSkillsById}
                          groupDraftText={groupDraftText}
                          draftMentionedBots={draftMentionedBots}
                          groupBots={groupBots}
                          setDrafts={composer.setDrafts}
                          pendingAttachments={composer.pendingAttachments}
                          pickedElements={composer.pickedElements}
                          selectedTargetHosts={composer.selectedTargetHosts}
                          pinnedArtifacts={composer.pinnedArtifacts}
                          selectedContextMessageIds={composer.selectedContextMessageIds}
                          setSelectedContextMessageIds={composer.setSelectedContextMessageIds}
                          contextScope={composer.contextScope}
                          setContextScope={composer.setContextScope}
                          mentionOpen={composer.mentionOpen}
                          setMentionOpen={composer.setMentionOpen}
                          mentionIndex={composer.mentionIndex}
                          setMentionIndex={composer.setMentionIndex}
                          expandedRouteMsgId={expandedRouteMsgId}
                          setExpandedRouteMsgId={setExpandedRouteMsgId}
                          dragOverKey={composer.dragOverKey}
                          setDragOverKey={composer.setDragOverKey}
                          sendWarning={composer.sendWarning}
                          setSendWarning={composer.setSendWarning}
                          retryError={retryError}
                          setRetryError={setRetryError}
                          retryingGroupBots={retryingGroupBots}
                          favoriteMessageIds={favoriteMessageIds}
                          expandedToolIds={expandedToolIds}
                          expandedArtifactIds={expandedArtifactIds}
                          groupScrollRef={scroll.groupScrollRef}
                          groupInputRef={composer.groupInputRef}
                          bottomRef={scroll.bottomRef}
                          resolveGroupModel={resolveGroupModel}
                          handleLoadOlderForContainer={scroll.handleLoadOlderForContainer}
                          openUrlInPreview={browser.openUrlInPreview}
                          handleOpenBubbleFile={handleOpenBubbleFile}
                          handleToggleFavorite={handleToggleFavorite}
                          retryGroupBot={retryGroupBot}
                          handleToggleTool={handleToggleTool}
                          handleToggleArtifact={handleToggleArtifact}
                          handlePinCurrentGroupArtifact={composer.handlePinCurrentGroupArtifact}
                          handleUnpinCurrentGroupArtifact={composer.handleUnpinCurrentGroupArtifact}
                          unpinArtifact={composer.unpinArtifact}
                          handleResolveApproval={handleResolveApproval}
                          handleOpenFileDiff={git.handleOpenFileDiff}
                          handleOpenAllDiffs={git.handleOpenAllDiffs}
                          openHandoffTab={tabs.openHandoffTab}
                          addFilesToComposer={composer.addFilesToComposer}
                          handlePickComposerAttachments={composer.handlePickComposerAttachments}
                          handleComposerPaste={composer.handleComposerPaste}
                          handleComposerHistoryKeyDown={composer.handleComposerHistoryKeyDown}
                          resetInputHistory={composer.resetInputHistory}
                          ensureBotSkillsLoaded={dialogs.ensureBotSkillsLoaded}
                          appendMention={composer.appendMention}
                          insertSkillMention={composer.insertSkillMention}
                          attachTargetHost={composer.attachTargetHost}
                          handleSend={composer.handleSend}
                          renderSendQueue={composer.renderSendQueue}
                          renderPendingAttachments={composer.renderPendingAttachments}
                          renderPickedElements={composer.renderPickedElements}
                          renderTargetHosts={composer.renderTargetHosts}
                        />
                      )}
                    </div>
                  </>
                ) : (
                  <div className="empty-chat">
                    <MessageCircle size={28} />
                    <p>当前主机下暂无聊天，点击左上角 + 新建群聊或创建 Bot。</p>
                  </div>
                )}
              </main>

              <GitDiffPane
                key={gitScopeKey}
                state={git.visibleGitDiffPane}
                cwd={activeGitCwd}
                hostId={gitHostId}
                themeMode={theme}
                width={git.gitDiffWidth}
                isResizing={git.isResizingGitDiff}
                busy={git.gitActionBusy}
                refreshTick={git.gitDiffRefreshTick}
                onStartResize={git.startResizeGitDiff}
                onClose={git.closeGitDiffPane}
                onRefresh={() => void git.refreshGitChanges()}
                onStagePaths={git.handleStageGitPaths}
                onUnstagePaths={git.handleUnstageGitPaths}
              />

              {browser.browserState.open && browser.browserState.tabs.length > 0 && (
                <BrowserPreviewPane
                  visible={browser.browserState.open}
                  tabs={browser.browserState.tabs}
                  activeTabId={browser.browserState.activeTabId}
                  width={browser.browserWidth}
                  isResizing={browser.isResizingBrowser}
                  onStartResize={browser.startResizeBrowser}
                  onSelectTab={browser.selectBrowserTab}
                  onAddTab={browser.handleAddBrowserTab}
                  onCloseTab={browser.handleCloseBrowserTab}
                  onUpdateTab={browser.handleUpdateBrowserTab}
                  onNavigateTab={browser.handleNavigateBrowserTab}
                  onClosePane={browser.closeBrowserPane}
                  onPickElement={composer.handlePickBrowserElement}
                />
              )}

              <GitChangesSidebar
                open={git.showGitChanges}
                cwd={activeGitCwd}
                summary={git.visibleGitStatus}
                loading={git.gitStatusLoading}
                busy={git.gitActionBusy}
                activeEntryKey={git.visibleGitDiffPane.open ? git.visibleGitDiffPane.activeKey : null}
                onClose={() => git.setShowGitChanges(false)}
                onRefresh={() => void git.refreshGitChanges()}
                onOpenFileDiff={git.handleOpenFileDiff}
                onOpenAllDiffs={git.handleOpenAllDiffs}
                onStagePaths={git.handleStageGitPaths}
                onUnstagePaths={git.handleUnstageGitPaths}
                onDiscardItems={git.handleDiscardGitItems}
              />

              {tabs.directoryPicker && (
                <RemoteDirectoryDialog
                  open
                  host={tabs.directoryPicker.host}
                  initialPath={tabs.directoryPicker.cwd}
                  onOpenChange={(open) => {
                    if (!open) tabs.setDirectoryPicker(null)
                  }}
                  onSelect={(path) =>
                    void tabs.setTabDirectory(tabs.directoryPicker!.tab, path).catch((err) => composer.setSendWarning(String(err)))
                  }
                />
              )}

              {!isSimpleMode && (
                <DetailsSidebar
                  botTabs={currentBotTabs}
                  focusedTab={focusedTab}
                  onFollowBot={(tab) => tabs.setTabDirectory(tab)}
                  conversation={conversation}
                  showMembers={showMembers}
                  onClose={() => setShowMembers(false)}
                  visibleMessages={visible}
                  people={people}
                  activeHost={activeHost}
                  activeProject={activeProject}
                  projectExecHost={projectExecHost}
                  activeBotId={activeBotId}
                  activeStreams={activeStreams}
                  pinnedArtifacts={composer.pinnedArtifacts}
                  soul={soul}
                  memory={memory}
                  botSkillsCount={dialogs.botSkills.skills.length}
                  botDetailTab={botDetailTab}
                  onBotDetailTabChange={setBotDetailTab}
                  favorites={favorites}
                  onRemoveFavorite={(id) => void store.removeFavorite(id)}
                  onInsertFavorite={composer.insertFavoriteIntoComposer}
                  onJumpToFavorite={scroll.jumpToFavorite}
                  logoError={dialogs.logoError}
                  onReadLogo={dialogs.readLogo}
                  onPickLocalDir={() => store.pickDataDir()}
                  onOpenGroupSettings={(draft) => {
                    dialogs.setGroupDraft(draft)
                    dialogs.setLogoError('')
                    dialogs.setGroupSettingsOpen(true)
                  }}
                  onStartDirect={tabs.startDirect}
                  onPinArtifact={composer.pinArtifactForHandoff}
                  onUnpinArtifact={composer.unpinArtifact}
                  onDeleteArtifact={(id) => store.deleteArtifact(id)}
                  onUpdateBot={(botId, patch) => store.updateBot(botId, patch)}
                  onDeleteBot={dialogs.handleDeleteBot}
                  onOpenDocModal={(kind) => {
                    dialogs.setDocModalKind(kind)
                    dialogs.setDocModalOpen(true)
                  }}
                  onOpenSkillsModal={(botId) => {
                    dialogs.setSkillsModalOpen(true)
                    void dialogs.refreshBotSkills(botId)
                  }}
                  onOpenToolPolicyModal={() => dialogs.setToolPolicyModalOpen(true)}
                />
              )}
            </>
          )}

          <AppModals
            simpleMode={isSimpleMode}
            people={people}
            hosts={hosts}
            projects={projects}
            activeHost={activeHost}
            activeProject={activeProject}
            activeBotId={activeBotId}
            templateBots={dialogs.templateBots}
            soul={soul}
            memory={memory}
            appVersion={appVersion}
            dataDir={dataDir}
            defaultDataDir={defaultDataDir}
            proxy={proxy}
            logoError={dialogs.logoError}
            onReadLogo={dialogs.readLogo}
            filePreview={dialogs.filePreview}
            setFilePreview={dialogs.setFilePreview}
            openFileInPreview={browser.openFileInPreview}
            openUrlInPreview={browser.openUrlInPreview}
            docModalOpen={dialogs.docModalOpen}
            setDocModalOpen={dialogs.setDocModalOpen}
            docModalKind={dialogs.docModalKind}
            setDocModalKind={dialogs.setDocModalKind}
            skillsModalOpen={dialogs.skillsModalOpen}
            setSkillsModalOpen={dialogs.setSkillsModalOpen}
            botSkills={dialogs.botSkills}
            setBotSkills={dialogs.setBotSkills}
            setBotSkillsById={dialogs.setBotSkillsById}
            skillsLoading={dialogs.skillsLoading}
            refreshBotSkills={dialogs.refreshBotSkills}
            toolPolicyModalOpen={dialogs.toolPolicyModalOpen}
            setToolPolicyModalOpen={dialogs.setToolPolicyModalOpen}
            createProjectOpen={dialogs.createProjectOpen}
            setCreateProjectOpen={dialogs.setCreateProjectOpen}
            projectMemoryOpen={dialogs.projectMemoryOpen}
            setProjectMemoryOpen={dialogs.setProjectMemoryOpen}
            projectSettingsOpen={dialogs.projectSettingsOpen}
            setProjectSettingsOpen={dialogs.setProjectSettingsOpen}
            hostsOpen={dialogs.hostsOpen}
            setHostsOpen={dialogs.setHostsOpen}
            connectOpen={dialogs.connectOpen}
            setConnectOpen={dialogs.setConnectOpen}
            editingHost={dialogs.editingHost}
            setEditingHost={dialogs.setEditingHost}
            openConnectModal={dialogs.openConnectModal}
            openEditHostModal={dialogs.openEditHostModal}
            relayOpen={dialogs.relayOpen}
            setRelayOpen={dialogs.setRelayOpen}
            profileOpen={dialogs.profileOpen}
            setProfileOpen={dialogs.setProfileOpen}
            entityDialogProps={{
              effectiveProjectId,
              projectExecHost,
              projectBotIds,
              projectBotIdSet,
              conversation,
              availableEngines,
              modelsByEngine,
              createOpen: dialogs.createOpen,
              onCreateOpenChange: dialogs.setCreateOpen,
              newName: dialogs.newName,
              onNewNameChange: dialogs.setNewName,
              newGroupLogo: dialogs.newGroupLogo,
              onNewGroupLogoChange: dialogs.setNewGroupLogo,
              newMembers: dialogs.newMembers,
              setNewMembers: dialogs.setNewMembers,
              onCreateGroup: dialogs.handleCreateGroup,
              groupSettingsOpen: dialogs.groupSettingsOpen,
              onGroupSettingsOpenChange: dialogs.setGroupSettingsOpen,
              groupDraft: dialogs.groupDraft,
              setGroupDraft: dialogs.setGroupDraft,
              groupLogoInputRef,
              onDeleteGroup: () => dialogs.handleDeleteGroup(conversation),
              onSaveGroupSettings: () => dialogs.handleSaveGroupSettings(conversation),
              botOpen: dialogs.botOpen,
              onBotOpenChange: dialogs.setBotOpen,
              newBotName: dialogs.newBotName,
              onNewBotNameChange: dialogs.setNewBotName,
              newBotNameError: dialogs.newBotNameError,
              newBotRole: dialogs.newBotRole,
              onNewBotRoleChange: dialogs.setNewBotRole,
              newBotCwd: dialogs.newBotCwd,
              onNewBotCwdChange: dialogs.setNewBotCwd,
              newBotEngine: dialogs.newBotEngine,
              onNewBotEngineChange: dialogs.setNewBotEngine,
              newBotModel: dialogs.newBotModel,
              onNewBotModelChange: dialogs.setNewBotModel,
              newBotLogo: dialogs.newBotLogo,
              onNewBotLogoChange: dialogs.setNewBotLogo,
              newBotSeed: dialogs.newBotSeed,
              onNewBotSeedChange: dialogs.setNewBotSeed,
              newBotAccessory: dialogs.newBotAccessory,
              onNewBotAccessoryChange: dialogs.setNewBotAccessory,
              onCreateBot: dialogs.handleCreateBot,
              directOpen: dialogs.directOpen,
              onDirectOpenChange: dialogs.setDirectOpen,
              onStartDirect: tabs.startDirect,
            }}
            directTabs={directTabs}
            terminalSlots={terminalSlots}
            isSplit={isSplit}
            secondaryTab={secondaryTab}
            setFocusedPane={setFocusedPane}
            setTabDirectory={tabs.setTabDirectory}
            composerLightbox={composer.composerLightbox}
            setComposerLightbox={composer.setComposerLightbox}
          />
        </div>
      </div>
    </PeopleContext.Provider>
  )
}
