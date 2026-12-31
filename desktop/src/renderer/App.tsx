import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Sparkles } from 'lucide-react'
import {
  directConvId,
  projectAssistantId,
  type ArtifactRef,
  type DirectTab,
  type InteractionResolution,
  type Message,
  type Person,
} from '@shared/types'
import { resolveBotWorkingDir } from '@shared/bot-cwd'
import {
  persistUiMode,
  readInitialUiMode,
  resolveSimpleModeTarget,
  type UiMode,
} from './store/ui-mode'
import { PeopleContext } from './components/Avatars'
import { AppModals } from './components/AppModals'
import { type AppSettingsTab } from './components/AppSettingsDialog'
import { AppTitlebar } from './components/AppTitlebar'
import { AppRail } from './components/AppRail'
import { AppUpdateBanner } from './components/AppUpdateBanner'
import { SimpleProjectSidebar } from './components/SimpleProjectSidebar'
import { SkillLibraryPanel } from './components/SkillLibraryPanel'
import { WorkspaceChatMain } from './components/WorkspaceChatMain'
import { WorkspaceSidePanels } from './components/WorkspaceSidePanels'
import { useArtifactsWorkspace } from './hooks/useArtifactsWorkspace'
import { useBrowserPreview } from './hooks/useBrowserPreview'
import { useGitChanges } from './hooks/useGitChanges'
import { useComposerController } from './hooks/useComposerController'
import { useDirectTabs } from './hooks/useDirectTabs'
import { useChatScrollAndShortcuts } from './hooks/useChatScrollAndShortcuts'
import { useEntityDialogs } from './hooks/useEntityDialogs'
import { useAppUpdater } from './hooks/useAppUpdater'
import { resolveGroupModel, useAppWorkspaceDerived } from './hooks/useAppWorkspaceDerived'
import { useBtw } from './components/BtwPanel'
import { confirmAction, toast } from './ui'
import { ConversationSidebar } from './components/ConversationSidebar'
import { useWorkspaceStore } from './store/useWorkspaceStore'

export default function App() {
  const store = useWorkspaceStore.getState()
  const {
    ready,
    dataDir,
    defaultDataDir,
    appVersion,
    proxy,
    autoCompact,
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
      autoCompact: s.autoCompact,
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
      return localStorage.getItem('bot-chat-details-open') === 'true'
    } catch {
      return false
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem('bot-chat-details-open', String(showMembers))
    } catch {
      // ignore
    }
  }, [showMembers])

  const [botDetailTab, setBotDetailTab] = useState<'info' | 'appearance'>('info')
  const [focusedPane, setFocusedPane] = useState<'primary' | 'secondary'>('primary')
  const [expandedRouteMsgId, setExpandedRouteMsgId] = useState<string | null>(null)
  const [expandedToolIds, setExpandedToolIds] = useState<Record<string, boolean>>({})
  const [expandedArtifactIds, setExpandedArtifactIds] = useState<Record<string, boolean>>({})
  const [compactingTabs, setCompactingTabs] = useState<Record<string, boolean>>({})
  const [retryingGroupBots, setRetryingGroupBots] = useState<Record<string, boolean>>({})
  const [retryError, setRetryError] = useState('')
  const [syncedMsgIds, setSyncedMsgIds] = useState<Record<string, boolean>>({})
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false)
  const [diagnosticsSessionKey, setDiagnosticsSessionKey] = useState<string | undefined>(undefined)
  const [profileInitialTab, setProfileInitialTab] = useState<AppSettingsTab>('identity')
  const appUpdater = useAppUpdater()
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

  const preliminaryActiveProject = projects.find((p) => p.id === activeProjectId) ?? projects[0]
  const dialogs = useEntityDialogs({
    people,
    activeProject: preliminaryActiveProject,
    effectiveProjectId: preliminaryActiveProject?.id ?? 'default',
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

  const handleToggleTool = useCallback((tid: string) => {
    setExpandedToolIds((p) => ({ ...p, [tid]: !p[tid] }))
  }, [])

  const handleToggleArtifact = useCallback((aid: string) => {
    setExpandedArtifactIds((p) => ({ ...p, [aid]: !p[aid] }))
  }, [])

  const handleNoopPinArtifact = useCallback(() => {}, [])
  const handleNoopUnpinArtifact = useCallback(() => {}, [])
  const emptyArtifacts = useMemo<ArtifactRef[]>(() => [], [])

  const {
    activeHost,
    activeProject,
    projectExecHost,
    effectiveProjectId,
    projectBotIds,
    projectBotIdSet,
    projectConversations,
    streamingConvIds,
    streamingTabIds,
    streamingProjectIds,
    simplePaBotId,
    simplePaConvId,
    conversation,
    simpleModeTabs,
    visible,
    filtered,
    directBotId,
    getBotTabs,
    currentBotTabs,
    primaryTab,
    secondaryTab,
    isSplit,
    focusedTab,
    directoryDefaults,
    defaultDirectory,
  } = useAppWorkspaceDerived({
    hosts,
    activeHostId,
    projects,
    activeProjectId,
    people,
    templateBots: dialogs.templateBots,
    conversations,
    messagesByBucket,
    directTabs,
    paneState,
    activeStreams,
    selectedConversationId,
    isSimpleMode,
    query,
    focusedPane,
  })

  useEffect(() => {
    if (!ready || !isSimpleMode) return
    if (dialogs.skillLibraryOpen) dialogs.setSkillLibraryOpen(false)
    if (selectedConversationId !== simplePaConvId && people[simplePaBotId]) {
      store.selectConversation(simplePaConvId)
    }
  }, [ready, isSimpleMode, simplePaConvId, simplePaBotId, selectedConversationId, people, dialogs.skillLibraryOpen])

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

  const handleResolveApproval = useCallback(
    (mid: string, dec: 'approved' | 'rejected' | InteractionResolution) => {
      const state = useWorkspaceStore.getState()
      let msg: (typeof state.messagesByBucket)[string][number] | undefined
      for (const bucket of Object.values(state.messagesByBucket)) {
        const found = bucket.find((m) => m.id === mid)
        if (found) {
          msg = found
          break
        }
      }
      const isApproved =
        dec === 'approved' ||
        (typeof dec === 'object' &&
          dec.kind === 'option' &&
          (dec.optionId === 'approve' || dec.optionId === 'allow'))
      if (msg && isApproved && msg.approval?.tool === 'ExitPlanMode') {
        composer.setPlanMode(msg.tabId || msg.conversationId, false)
      }
      void state.resolveApproval(mid, dec)
    },
    [composer.setPlanMode],
  )

  const projectBots = useMemo(
    () => projectBotIds.map((id) => people[id]).filter((p): p is Person => Boolean(p && p.id !== 'me')),
    [projectBotIds, people],
  )
  const projectGroups = useMemo(
    () => projectConversations.filter((c) => c.kind === 'group'),
    [projectConversations],
  )

  const artifacts = useArtifactsWorkspace({
    projectId: effectiveProjectId,
    conversation,
    directBotId,
    activeBotId,
    activeTabId: focusedTab?.id,
    setShowMembers,
    closeBrowserPane: browser.closeBrowserPane,
    openUrlInPreview: browser.openUrlInPreview,
    onAttachToComposer: composer.appendPendingAttachment,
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

  // Keep Group Details open by default in group chats and collapsed by default in direct bot chats,
  // so group vs. bot conversations stay visually distinct when switching.
  const activeConversationId = conversation?.id
  const activeConversationKind = conversation?.kind
  const { closePane: closeArtifactsPane } = artifacts
  const { closeBrowserPane } = browser
  const { closeCodeWorkspace } = git
  useEffect(() => {
    if (isSimpleMode || !activeConversationId || !activeConversationKind) return
    if (activeConversationKind === 'group') {
      closeArtifactsPane()
      closeBrowserPane()
      closeCodeWorkspace()
      setShowMembers(true)
    } else {
      setShowMembers(false)
    }
  }, [
    isSimpleMode,
    activeConversationId,
    activeConversationKind,
    closeArtifactsPane,
    closeBrowserPane,
    closeCodeWorkspace,
  ])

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

  const activeDiagnosticSessionKey = useMemo(() => {
    const hostId = projectExecHost?.id ?? activeHost?.id
    if (!hostId || !conversation) return undefined
    if (conversation.kind === 'direct') {
      const focusedTabId =
        (isSplit && focusedPane === 'secondary' ? secondaryTab?.id : primaryTab?.id) ?? primaryTab?.id
      return focusedTabId ? `${hostId}:${effectiveProjectId}:${focusedTabId}` : undefined
    }
    return `${hostId}:group:${conversation.id}:`
  }, [
    projectExecHost?.id,
    activeHost?.id,
    conversation,
    isSplit,
    focusedPane,
    secondaryTab?.id,
    primaryTab?.id,
    effectiveProjectId,
  ])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey) return
      const isLKey = e.key.toLowerCase() === 'l' || e.code === 'KeyL'
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && isLKey) {
        e.preventDefault()
        setDiagnosticsOpen((prev) => {
          const next = !prev
          if (next) setDiagnosticsSessionKey(activeDiagnosticSessionKey)
          return next
        })
      }
    }
    const onOpenDiagnostics = (e: Event) => {
      const detail = (e as CustomEvent<{ sessionKey?: string }>).detail
      setDiagnosticsSessionKey(detail?.sessionKey || activeDiagnosticSessionKey)
      setDiagnosticsOpen(true)
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('botchat:open-diagnostics', onOpenDiagnostics)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('botchat:open-diagnostics', onOpenDiagnostics)
    }
  }, [activeDiagnosticSessionKey])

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

  return (
    <PeopleContext.Provider value={people}>
      <div className="app-shell">
        <AppTitlebar
          isMac={isMac}
          winMaximized={winMaximized}
          uiMode={uiMode}
          onToggleUiMode={() => void handleSwitchUiMode(isSimpleMode ? 'bot' : 'simple')}
        />
        <AppUpdateBanner
          updater={appUpdater}
          onOpenUpdateDetails={() => {
            setProfileInitialTab('update')
            dialogs.setProfileOpen(true)
          }}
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
            hasUpdate={appUpdater.showRedDot}
            availableVersion={appUpdater.state?.release?.version}
            onSelectProject={isSimpleMode ? (pid) => void handleSimpleSelectProject(pid) : undefined}
            onSetSkillLibraryOpen={dialogs.setSkillLibraryOpen}
            onOpenCreateProject={() => dialogs.setCreateProjectOpen(true)}
            onOpenHosts={() => dialogs.setHostsOpen(true)}
            onOpenRelay={() => dialogs.setRelayOpen(true)}
            onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            onOpenUpdate={() => {
              setProfileInitialTab('update')
              dialogs.setProfileOpen(true)
            }}
            onOpenProfile={() => {
              setProfileInitialTab('identity')
              dialogs.setProfileOpen(true)
            }}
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
                  sessionHistoryOpen={tabs.sessionHistoryOpen}
                  editingTabId={tabs.editingTabId}
                  editingTabTitle={tabs.editingTabTitle}
                  onQueryChange={setQuery}
                  onOpenProjectSettings={() => dialogs.setProjectSettingsOpen(true)}
                  onOpenProjectMemory={() => dialogs.setProjectMemoryOpen(true)}
                  onOpenProjectArtifacts={() => {
                    git.closeCodeWorkspace()
                    artifacts.openPane('all')
                  }}
                  artifactsCount={
                    artifacts.conversationArtifacts.length +
                    artifacts.projectSharedArtifacts.length +
                    artifacts.sourceEntriesCount
                  }
                  onToggleSessionHistory={() => tabs.setSessionHistoryOpen((v) => !v)}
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
                  onOpenProjectArtifacts={() => {
                    git.closeCodeWorkspace()
                    artifacts.openPane('all')
                  }}
                  artifactsCount={
                    artifacts.conversationArtifacts.length +
                    (conversation?.kind === 'group'
                      ? artifacts.groupArtifacts.length
                      : artifacts.botArtifacts.length) +
                    artifacts.projectSharedArtifacts.length +
                    artifacts.sourceEntriesCount
                  }
                  onOpenCreateGroup={() => {
                    dialogs.setNewMembers([])
                    dialogs.setCreateOpen(true)
                  }}
                  onOpenCreateBot={() => dialogs.setBotOpen(true)}
                />
              )}

              <WorkspaceChatMain
                isSimpleMode={isSimpleMode}
                conversation={conversation}
                directBotId={directBotId}
                effectiveProjectId={effectiveProjectId}
                projectConversations={projectConversations}
                people={people}
                hosts={hosts}
                activeHost={activeHost}
                activeProject={activeProject}
                projectExecHost={projectExecHost}
                activeBotId={activeBotId}
                proxy={proxy}
                availableEngines={availableEngines}
                modelsByEngine={modelsByEngine}
                activeStreams={activeStreams}
                remoteProxyBySession={remoteProxyBySession}
                sendQueue={sendQueue}
                messagesByBucket={messagesByBucket}
                visible={visible}
                hasMoreMessages={hasMoreMessages}
                loadingOlderMessages={loadingOlderMessages}
                currentBotTabs={currentBotTabs}
                primaryTab={primaryTab}
                secondaryTab={secondaryTab}
                focusedTab={focusedTab}
                isSplit={isSplit}
                focusedPane={focusedPane}
                setFocusedPane={setFocusedPane}
                streamingTabIds={streamingTabIds}
                activeGitCwd={activeGitCwd}
                defaultDirectoryCwd={defaultDirectory.cwd}
                groupDraftText={groupDraftText}
                draftMentionedBots={draftMentionedBots}
                groupBots={groupBots}
                showMembers={showMembers}
                setShowMembers={setShowMembers}
                botSkillsById={dialogs.botSkillsById}
                compactingTabs={compactingTabs}
                syncedMsgIds={syncedMsgIds}
                expandedToolIds={expandedToolIds}
                expandedArtifactIds={expandedArtifactIds}
                expandedRouteMsgId={expandedRouteMsgId}
                setExpandedRouteMsgId={setExpandedRouteMsgId}
                retryError={retryError}
                setRetryError={setRetryError}
                retryingGroupBots={retryingGroupBots}
                emptyArtifacts={emptyArtifacts}
                groupLogoInputRef={groupLogoInputRef}
                btw={btw}
                tabs={tabs}
                git={git}
                browser={browser}
                artifacts={artifacts}
                projectBots={projectBots}
                projectGroups={projectGroups}
                composer={composer}
                scroll={scroll}
                resolveGroupModel={resolveGroupModel}
                updateTerminalSlot={updateTerminalSlot}
                handleSelectConversation={handleSelectConversation}
                syncDirectReplyToGroup={syncDirectReplyToGroup}
                retryGroupBot={retryGroupBot}
                handleOpenBubbleFile={handleOpenBubbleFile}
                handleToggleTool={handleToggleTool}
                handleToggleArtifact={handleToggleArtifact}
                handleNoopPinArtifact={handleNoopPinArtifact}
                handleNoopUnpinArtifact={handleNoopUnpinArtifact}
                handleResolveApproval={handleResolveApproval}
                handleRequestCompactContext={handleRequestCompactContext}
                ensureBotSkillsLoaded={dialogs.ensureBotSkillsLoaded}
                onUploadGroupLogo={(file) => {
                  dialogs.readLogo(file, (logo) => dialogs.setGroupDraft((d) => (d ? { ...d, logo } : d)))
                }}
                onLoadHistory={store.listSessionHistory}
                onRestoreSession={store.restoreSession}
                onDeleteSession={async (botId, tabId) => {
                  await store.deleteSession(botId, tabId)
                  void artifacts.refresh()
                }}
              />

              <WorkspaceSidePanels
                isSimpleMode={isSimpleMode}
                theme={theme}
                gitScopeKey={gitScopeKey}
                activeGitCwd={activeGitCwd}
                gitHostId={gitHostId}
                currentBotTabs={currentBotTabs}
                focusedTab={focusedTab}
                conversation={conversation}
                showMembers={showMembers}
                onCloseMembers={() => setShowMembers(false)}
                visible={visible}
                people={people}
                activeHost={activeHost}
                activeProject={activeProject}
                projectExecHost={projectExecHost}
                activeBotId={activeBotId}
                activeStreams={activeStreams}
                soul={soul}
                memory={memory}
                botDetailTab={botDetailTab}
                onBotDetailTabChange={setBotDetailTab}
                onPickLocalDir={() => store.pickDataDir()}
                onUpdateBot={(botId, patch) => store.updateBot(botId, patch)}
                git={git}
                browser={browser}
                artifacts={artifacts}
                projectBots={projectBots}
                projectGroups={projectGroups}
                tabs={tabs}
                composer={composer}
                scroll={scroll}
                dialogs={dialogs}
              />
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
            autoCompact={autoCompact}
            logoError={dialogs.logoError}
            onReadLogo={dialogs.readLogo}
            filePreview={dialogs.filePreview}
            setFilePreview={dialogs.setFilePreview}
            openFileInPreview={browser.openFileInPreview}
            openUrlInPreview={browser.openUrlInPreview}
            onSaveFileAsArtifact={artifacts.createFromFile}
            onSaveContentAsArtifact={artifacts.createFromContent}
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
            profileInitialTab={profileInitialTab}
            updater={appUpdater}
            diagnosticsOpen={diagnosticsOpen}
            setDiagnosticsOpen={setDiagnosticsOpen}
            diagnosticsSessionKey={diagnosticsSessionKey}
            isMac={isMac}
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
