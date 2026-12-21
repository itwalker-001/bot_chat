import { create } from 'zustand'
import {
  DEFAULT_PROJECT_ID,
  DEFAULT_PROXY_CONFIG,
  ENABLED_ENGINES,
  GENERAL_PROJECT_ID,
  defaultTabId,
  directConvId,
  messageBucketKey,
  type BotPaneState,
  type Conversation,
  type DirectTab,
  type EngineId,
  type FavoriteMessage,
  type GroupDraft,
  type HostConfig,
  type HostDbSnapshot,
  type InteractionResolution,
  type Message,
  type MessageAttachment,
  type Person,
  type Project,
  type ProxyConfig,
  type SessionContextUsage,
} from '@shared/types'
import type { ModelOption, ScopedAgentEvent } from '@shared/events'
import type { EngineQuotaSnapshot, GitBranchInfo } from '@shared/composer-status'
import { buildApprovalCardFromEvent } from '@shared/interactions'
import { nextSendableItems, type QueuedSend, type SendInput } from './send-queue'
import { StreamDeltaBatcher } from './stream-batcher'
import { formatRemoteReadError, retryRemoteRead } from './ssh-retry'
import {
  appendMessagesToBuckets,
  applyStreamBatchToBuckets,
  buildMessageBucketState,
  hasMessageInBuckets,
  mergeRestoredMessagesToBucket,
  prependOlderMessagesToBucket,
  removeArtifactFromBuckets,
  removeBotFromBuckets,
  removeGroupBucket,
  removeMessagesFromBuckets,
  removeTabBucket,
  updateMessageInBuckets,
  type ConvMessageSummary,
  type MessageBucketState,
} from './message-buckets'
import {
  loadSelectedConversations,
  resolveBotIdFromConversation,
  resolveProjectSelection,
  saveSelectedConversations,
} from './project-selection'
import type {
  CreateBotInput,
  CreateGroupInput,
  CreateProjectInput,
  HostProfilePatch,
  SaveAttachmentInput,
  SessionHistoryItem,
  UpdateProjectPatch,
  UpsertHostInput,
} from '@shared/ipc'

interface WorkspaceState {
  ready: boolean
  dataDir: string
  defaultDataDir: string
  appVersion: string
  proxy: ProxyConfig
  hosts: HostConfig[]
  activeHostId: string
  projects: Project[]
  activeProjectId: string
  people: Record<string, Person>
  conversations: Conversation[]
  messagesByBucket: Record<string, Message[]>
  messageBucketById: Record<string, string>
  lastMessageSummaryByConv: Record<string, ConvMessageSummary>
  hasMoreMessages: Record<string, boolean>
  loadingOlderMessages: Record<string, boolean>
  soul: Record<string, string>
  memory: Record<string, string>
  directTabs: DirectTab[]
  paneState: Record<string, BotPaneState>
  favorites: FavoriteMessage[]
  selectedConversationId: string
  selectedConversationByProject: Record<string, string>
  activeBotId: string
  modelsByEngine: Record<string, ModelOption[]>
  availableEngines: EngineId[]
  adapterRevision: number
  gitBranchByKey: Record<string, GitBranchInfo>
  quotaByKey: Record<string, EngineQuotaSnapshot>
  contextUsageByTab: Record<string, SessionContextUsage>
  statusRefreshTick: number
  /** Map<sessionKey, { messageId, conversationId, tabId?, botId }> */
  activeStreams: Record<string, { messageId: string; conversationId: string; tabId?: string; botId: string }>
  /** Latest turn to receive explicit remote proxy settings, keyed by execution session. */
  remoteProxyBySession: Record<string, { url: string; tabId: string }>

  init(): Promise<void>
  refreshAdapters(): Promise<void>
  refreshAvailableEngines(): Promise<EngineId[]>
  refreshModels(engine?: EngineId): Promise<void>
  refreshGitBranch(cwd: string, hostId?: string): Promise<void>
  refreshQuota(engine: EngineId, model?: string, force?: boolean, hostId?: string): Promise<void>
  bumpStatusRefresh(): void
  applySnapshot(snapshot: HostDbSnapshot): void
  switchHost(hostId: string): Promise<void>
  upsertHost(input: UpsertHostInput): Promise<void>
  removeHost(hostId: string): Promise<void>
  updateActiveHostProfile(patch: HostProfilePatch): Promise<void>
  toggleHostConnection(hostId: string): Promise<void>
  ensureProjectHostConnected(projectId?: string): Promise<void>
  pickDataDir(): Promise<string | null>
  changeDataDir(nextDir: string, mode: 'move' | 'switch'): Promise<{ ok: boolean; dataDir: string; error?: string }>
  saveProxy(config: ProxyConfig): Promise<ProxyConfig>

  switchProject(projectId: string): Promise<void>
  createProject(input: CreateProjectInput): Promise<void>
  updateProject(projectId: string, patch: UpdateProjectPatch): Promise<void>
  deleteProject(projectId: string): Promise<void>
  reorderProjects(projectIds: string[]): Promise<void>
  toggleProjectBot(projectId: string, botId: string): Promise<void>
  cloneTemplateBot(projectId: string, templateBotId: string): Promise<void>
  writeProjectMemory(projectId: string, content: string): Promise<void>
  setWikiIndex(scope: 'bot' | 'project', id: string, content: string): void

  selectConversation(id: string): void
  createBot(input: CreateBotInput): Promise<void>
  ensureSkillCurator(): Promise<{ bot: Person; conversation: Conversation; tab: DirectTab }>
  updateBot(botId: string, patch: Partial<Person>): Promise<void>
  deleteBot(botId: string): Promise<void>
  createGroup(input: CreateGroupInput): Promise<void>
  updateGroup(groupId: string, patch: GroupDraft): Promise<void>
  deleteGroup(groupId: string): Promise<void>
  deleteArtifact(artifactId: string): Promise<void>
  upsertTab(tab: DirectTab): Promise<void>
  reorderTabs(projectId: string, botId: string, tabIds: string[]): Promise<void>
  closeTab(botId: string, tabId: string, paneKey: string, nextPane: BotPaneState): Promise<void>
  closeTabs(botId: string, tabIds: string[], paneKey: string, nextPane: BotPaneState): Promise<void>
  listSessionHistory(projectId: string, botId: string, query?: string): Promise<SessionHistoryItem[]>
  restoreSession(botId: string, tabId: string, paneKey: string): Promise<boolean>
  deleteSession(botId: string, tabId: string): Promise<void>
  loadOlderMessages(input: {
    conversationId: string
    tabId?: string
    defaultTabId?: string
    beforeMessageId: string
  }): Promise<number>
  updatePaneState(paneKey: string, pane: BotPaneState): Promise<void>
  toggleFavorite(input: import('@shared/ipc').ToggleFavoriteMessageInput): Promise<boolean>
  removeFavorite(favoriteId: string): Promise<void>
  sendQueue: QueuedSend[]
  enqueueMessage(input: SendInput): void
  drainSendQueue(): void
  cancelQueuedMessage(id: string): void
  retryQueuedMessage(id: string): void
  sendMessage(input: SendInput): Promise<Message>
  retryGroupBot(userMessageId: string, botId: string): Promise<void>
  pickAttachments(): Promise<MessageAttachment[]>
  saveAttachment(input: SaveAttachmentInput): Promise<MessageAttachment>
  abortStream(sessionKey: string): Promise<void>
  resolveApproval(
    messageId: string,
    decisionOrResolution: 'approved' | 'rejected' | InteractionResolution,
  ): Promise<void>
  writeBotDoc(botId: string, kind: 'soul' | 'memory', content: string): Promise<void>
}

let ipcCleanups: Array<() => void> = []
// Events can arrive before the send IPC response has inserted the assistant bubble.
const earlyAgentEvents = new Map<string, ScopedAgentEvent[]>()
let handleAgentEvent: (event: ScopedAgentEvent) => void = () => {}
let streamBatcher: StreamDeltaBatcher | null = null

function pickBucketState(s: MessageBucketState): MessageBucketState {
  return {
    messagesByBucket: s.messagesByBucket,
    messageBucketById: s.messageBucketById,
    lastMessageSummaryByConv: s.lastMessageSummaryByConv,
  }
}

function adapterScope(state: WorkspaceState) {
  const hostId = state.projects.find((p) => p.id === state.activeProjectId)?.hostId ?? 'local'
  return { hostId, key: JSON.stringify([state.activeProjectId, hostId, state.adapterRevision]) }
}

function clearAdapterDiscovery(state: WorkspaceState) {
  return { availableEngines: [] as EngineId[], modelsByEngine: {}, adapterRevision: state.adapterRevision + 1 }
}

const pendingBranchReads = new Map<string, Promise<void>>()

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  ready: false,
  dataDir: '',
  defaultDataDir: '',
  appVersion: '',
  proxy: { ...DEFAULT_PROXY_CONFIG },
  hosts: [],
  activeHostId: 'local',
  projects: [],
  activeProjectId: DEFAULT_PROJECT_ID,
  people: {},
  conversations: [],
  messagesByBucket: {},
  messageBucketById: {},
  lastMessageSummaryByConv: {},
  hasMoreMessages: {},
  loadingOlderMessages: {},
  soul: {},
  memory: {},
  directTabs: [],
  paneState: {},
  favorites: [],
  selectedConversationId: '',
  selectedConversationByProject: {},
  activeBotId: '',
  modelsByEngine: {},
  availableEngines: [],
  adapterRevision: 0,
  gitBranchByKey: {},
  quotaByKey: {},
  contextUsageByTab: {},
  statusRefreshTick: 0,
  activeStreams: {},
  remoteProxyBySession: {},
  sendQueue: [],

  async refreshAdapters() {
    set((s) => clearAdapterDiscovery(s))
    const scope = adapterScope(get())
    const available = await get().refreshAvailableEngines()
    if (adapterScope(get()).key !== scope.key) return
    await Promise.all(available.map((engine) => get().refreshModels(engine)))
  },

  async refreshAvailableEngines() {
    const scope = adapterScope(get())
    const candidates: EngineId[] = ENABLED_ENGINES
    const checks = await Promise.all(
      candidates.map(async (eng) => {
        try {
          const res = await window.desktopApi.chat.checkHealth(eng, scope.hostId)
          return res.available ? eng : null
        } catch {
          return null
        }
      }),
    )
    const available = checks.filter((e): e is EngineId => e !== null)
    if (adapterScope(get()).key !== scope.key) return []
    set({ availableEngines: available })
    return available
  },

  async refreshModels(engine = 'pi') {
    const scope = adapterScope(get())
    let list: ModelOption[] = []
    try {
      list = await window.desktopApi.chat.listModels(engine, scope.hostId)
    } catch {
      // Failed discovery must not leave models from a previous host visible.
    }
    if (adapterScope(get()).key !== scope.key) return
    set((s) => ({ modelsByEngine: { ...s.modelsByEngine, [engine]: list } }))
  },

  async refreshGitBranch(cwd, hostId) {
    const trimmed = cwd.trim()
    if (!trimmed) return
    const activeProj = get().projects.find((p) => p.id === get().activeProjectId)
    const execHostId = hostId ?? activeProj?.hostId ?? 'local'
    const key = `${execHostId}:${trimmed}`
    // Share only pending reads. A new refresh after a completed read always hits Git.
    const pending = pendingBranchReads.get(key)
    if (pending) return pending
    const read = async () => {
      try {
        const info = await retryRemoteRead(execHostId, 'git:currentBranch', () =>
          window.desktopApi.git.currentBranch(trimmed, execHostId),
        )
        set((s) => ({ gitBranchByKey: { ...s.gitBranchByKey, [key]: info } }))
      } catch (err) {
        set((s) => {
          const cached = s.gitBranchByKey[key]
          const hasCachedState = Boolean(cached && !cached.directoryError && (cached.isGitRepo || !cached.refreshError))
          const formatted = formatRemoteReadError(execHostId, err, {
            hasCache: hasCachedState,
            fallbackPrefix: '无法检查工作目录：',
          })
          if (formatted.transient) {
            return {
              gitBranchByKey: {
                ...s.gitBranchByKey,
                [key]: hasCachedState
                  ? { ...cached!, refreshError: formatted.message }
                  : { isGitRepo: false, refreshError: formatted.message },
              },
            }
          }
          return { gitBranchByKey: { ...s.gitBranchByKey, [key]: { isGitRepo: false, directoryError: formatted.message } } }
        })
      }
    }
    const task = read().finally(() => { pendingBranchReads.delete(key) })
    pendingBranchReads.set(key, task)
    return task
  },

  async refreshQuota(engine, model, force = false, hostId) {
    const activeProj = get().projects.find((p) => p.id === get().activeProjectId)
    const execHostId = hostId ?? activeProj?.hostId ?? 'local'
    const modelKey = model?.trim() ?? ''
    const key = `${execHostId}:${engine}:${modelKey}`
    try {
      const snapshot = await window.desktopApi.chat.getQuota({
        engine,
        model: modelKey || undefined,
        force,
        hostId: execHostId,
      })
      set((s) => ({
        quotaByKey: { ...s.quotaByKey, [key]: snapshot },
      }))
    } catch {
      // Ignore transient quota lookup failures
    }
  },

  bumpStatusRefresh() {
    set((s) => ({ statusRefreshTick: s.statusRefreshTick + 1 }))
  },

  applySnapshot(snapshot) {
    streamBatcher?.clear()
    const activeProjId = snapshot.activeProjectId || snapshot.projects[0]?.id || DEFAULT_PROJECT_ID
    const activeProj = snapshot.projects.find((p) => p.id === activeProjId) ?? snapshot.projects[0]
    const hostId = get().activeHostId
    const rememberedByProject = loadSelectedConversations(hostId)
    let selectedConversationId = ''
    let activeBotId = ''
    if (activeProj) {
      const resolved = resolveProjectSelection({
        project: activeProj,
        people: snapshot.people,
        conversations: snapshot.conversations,
        messages: snapshot.messages,
        directTabs: snapshot.directTabs,
        paneState: snapshot.paneState,
        rememberedConversationId: rememberedByProject[activeProjId],
      })
      selectedConversationId = resolved.selectedConversationId
      activeBotId = resolved.activeBotId
    } else {
      const firstGroup = snapshot.conversations.find(
        (c) => c.kind === 'group' && (c.projectId ?? DEFAULT_PROJECT_ID) === activeProjId,
      )
      const firstBotId = Object.keys(snapshot.people).find((k) => k !== 'me') ?? ''
      selectedConversationId = firstGroup?.id ?? (firstBotId ? directConvId(activeProjId, firstBotId) : '')
      activeBotId = firstBotId
    }
    const nextByProject = selectedConversationId
      ? { ...rememberedByProject, [activeProjId]: selectedConversationId }
      : rememberedByProject
    saveSelectedConversations(hostId, nextByProject)
    earlyAgentEvents.clear()
    const bucketed = buildMessageBucketState(snapshot.messages, snapshot.conversations)
    set({
      ...clearAdapterDiscovery(get()),
      projects: snapshot.projects,
      activeProjectId: activeProjId,
      people: snapshot.people,
      conversations: snapshot.conversations,
      ...bucketed,
      hasMoreMessages: snapshot.hasMoreMessages ?? {},
      loadingOlderMessages: {},
      remoteProxyBySession: {},
      soul: snapshot.soul,
      memory: snapshot.memory,
      directTabs: snapshot.directTabs,
      paneState: snapshot.paneState,
      favorites: snapshot.favorites ?? [],
      selectedConversationId,
      selectedConversationByProject: nextByProject,
      activeBotId,
    })
  },

  async init() {
    const api = window.desktopApi
    const [storageInfo, proxyConfig, hostList] = await Promise.all([
      api.storage.getInfo(),
      api.proxy.get(),
      api.hosts.list(),
    ])
    const snapshot = await api.workspace.load('local')
    set({
      dataDir: storageInfo.dataDir,
      defaultDataDir: storageInfo.defaultDataDir,
      appVersion: storageInfo.appVersion,
      proxy: proxyConfig,
      hosts: hostList.hosts,
      activeHostId: 'local',
      ready: true,
    })
    get().applySnapshot(snapshot)
    // Detect actually installed CLI adapters and prefetch models only for available ones
    void get().refreshAdapters()

    // Clean up any prior IPC listeners (prevents duplicate events under React StrictMode)
    for (const off of ipcCleanups) off()
    ipcCleanups = []
    streamBatcher?.clear()
    streamBatcher = new StreamDeltaBatcher({
      onFlush: ({ textDeltas, toolUpdates }) => {
        if (!textDeltas.length && !toolUpdates.length) return
        set((s) => {
          let nextStreams = s.activeStreams
          let streamsCloned = false

          for (const item of textDeltas) {
            const existingStream = nextStreams[item.sessionKey]
            if (
              !existingStream ||
              existingStream.messageId !== item.messageId ||
              existingStream.conversationId !== item.conversationId ||
              existingStream.tabId !== item.tabId ||
              existingStream.botId !== item.botId
            ) {
              if (!streamsCloned) {
                nextStreams = { ...s.activeStreams }
                streamsCloned = true
              }
              nextStreams[item.sessionKey] = {
                messageId: item.messageId,
                conversationId: item.conversationId,
                tabId: item.tabId,
                botId: item.botId,
              }
            }
          }

          const { next: nextBuckets, changed: messagesChanged } = applyStreamBatchToBuckets(
            pickBucketState(s),
            textDeltas,
            toolUpdates,
          )

          if (!messagesChanged && !streamsCloned) return s
          return {
            ...(streamsCloned ? { activeStreams: nextStreams } : {}),
            ...(messagesChanged ? nextBuckets : {}),
          }
        })
      },
    })

    ipcCleanups.push(
      api.hosts.onStatusChange((ev) => {
        set((s) => ({
          hosts: s.hosts.map((h) => (h.id === ev.hostId ? { ...h, status: ev.status } : h)),
        }))
        const activeProj = get().projects.find((p) => p.id === get().activeProjectId)
        if (ev.hostId === (activeProj?.hostId ?? 'local')) {
          set((s) => ({ statusRefreshTick: s.statusRefreshTick + 1 }))
          void get().refreshAdapters()
        }
      }),
    )
    // Main may have finished (auto-)connecting before this listener existed; resync once.
    void api.hosts.list().then((res) => {
      set((s) => ({
        hosts: s.hosts.map((h) => {
          const fresh = res.hosts.find((x) => x.id === h.id)
          return fresh ? { ...h, status: fresh.status } : h
        }),
      }))
      // Startup auto-connect may have failed or still be pending; make sure the active project's host is retried.
      void get().ensureProjectHostConnected()
    })
    ipcCleanups.push(
      api.workspace.onBotDocChanged((ev) => {
        if (ev.hostId !== get().activeHostId) return
        set((s) =>
          ev.kind === 'soul'
            ? { soul: { ...s.soul, [ev.botId]: ev.content } }
            : { memory: { ...s.memory, [ev.botId]: ev.content } },
        )
      }),
      api.workspace.onProjectMemoryChanged((ev) => {
        if (ev.hostId !== get().activeHostId) return
        set((s) => ({
          projects: s.projects.map((p) => (p.id === ev.projectId ? { ...p, memory: ev.content } : p)),
        }))
      }),
    )
    handleAgentEvent = (scoped) => {
        if (scoped.hostId !== get().activeHostId) return
        const { messageId, sessionKey, conversationId, tabId, botId, event } = scoped
        if (!hasMessageInBuckets(get(), messageId)) {
          earlyAgentEvents.set(messageId, [...(earlyAgentEvents.get(messageId) ?? []), scoped])
          return
        }
        if (event.type === 'text_delta') {
          streamBatcher?.enqueueTextDelta({
            messageId,
            delta: event.delta,
            sessionKey,
            conversationId,
            tabId,
            botId,
          })
          return
        }
        if (event.type === 'tool_update') {
          streamBatcher?.enqueueToolUpdate({
            messageId,
            toolId: event.toolId,
            output: event.output,
          })
          return
        }
        if (event.type === 'remote_agent_proxy_applied') {
          if (tabId) {
            set((s) => ({ remoteProxyBySession: { ...s.remoteProxyBySession, [sessionKey]: { url: event.url, tabId } } }))
          }
          return
        }
        // Flush any buffered deltas before applying structural/terminal events to preserve ordering
        streamBatcher?.flush()
        set((s) => {
          const nextStreams = { ...s.activeStreams }
          let nextBuckets = pickBucketState(s)
          let nextTabs = s.directTabs
          let nextContextUsage = s.contextUsageByTab

          switch (event.type) {
            case 'session_ready':
              if (tabId) {
                nextTabs = s.directTabs.map((t) =>
                  t.id === tabId ? { ...t, externalSessionId: event.externalSessionId } : t,
                )
              }
              break
            case 'context_usage':
              if (tabId) {
                nextContextUsage = { ...s.contextUsageByTab, [tabId]: event.usage }
              }
              break
            case 'turn_start':
              nextStreams[sessionKey] = { messageId, conversationId, tabId, botId }
              break
            case 'tool_start':
              nextStreams[sessionKey] = { messageId, conversationId, tabId, botId }
              nextBuckets = updateMessageInBuckets(nextBuckets, messageId, (m) => {
                if (m.tools?.some((t) => t.id === event.toolId)) return m
                return {
                  ...m,
                  streaming: true,
                  tools: [
                    ...(m.tools ?? []),
                    { id: event.toolId, name: event.name, target: event.target, status: 'running', output: '' },
                  ],
                }
              })
              break
            case 'tool_end':
              nextBuckets = updateMessageInBuckets(nextBuckets, messageId, (m) => ({
                ...m,
                tools: (m.tools ?? []).map((t) =>
                  t.id === event.toolId
                    ? { ...t, status: event.status ?? (event.ok === false ? 'error' : 'done'), output: event.output }
                    : t,
                ),
              }))
              break
            case 'interaction_request':
              nextBuckets = updateMessageInBuckets(nextBuckets, messageId, (m) => ({
                ...m,
                approval: buildApprovalCardFromEvent(event),
              }))
              break
            case 'interaction_cancelled':
              nextBuckets = updateMessageInBuckets(nextBuckets, messageId, (m) =>
                m.approval && m.approval.id === event.requestId && m.approval.status === 'pending'
                  ? {
                      ...m,
                      approval: { ...m.approval, status: 'cancelled' },
                    }
                  : m,
              )
              break
            case 'error':
              nextBuckets = updateMessageInBuckets(nextBuckets, messageId, (m) => {
                if (m.text.includes(event.message)) return m
                return { ...m, text: m.text ? `${m.text}\n\n⚠️ ${event.message}` : `⚠️ ${event.message}` }
              })
              break
            case 'turn_end':
              delete nextStreams[sessionKey]
              nextBuckets = updateMessageInBuckets(
                nextBuckets,
                messageId,
                (m) => {
                  const cleaned = (event.finalText ?? m.text).trim()
                  return {
                    ...m,
                    streaming: false,
                    failed: event.failed ?? event.aborted ?? false,
                    approval:
                      m.approval && m.approval.status === 'pending'
                        ? { ...m.approval, status: 'cancelled' }
                        : m.approval,
                    text:
                      cleaned ||
                      (event.aborted
                        ? '已取消本次回复'
                        : '⚠️ 模型未返回文本输出（请检查该 Bot 的模型配置、API 凭据或网络代理设置）'),
                  }
                },
                { refreshSummary: true },
              )
              break
            default:
              break
          }
          return {
            activeStreams: nextStreams,
            ...nextBuckets,
            directTabs: nextTabs,
            contextUsageByTab: nextContextUsage,
          }
        })
        if (event.type === 'turn_end') {
          set((s) => ({ statusRefreshTick: s.statusRefreshTick + 1 }))
          get().drainSendQueue()
        }
    }
    ipcCleanups.push(api.chat.onAgentEvent(handleAgentEvent))
  },

  async switchHost(hostId) {
    const res = await window.desktopApi.hosts.switch(hostId)
    set({ hosts: res.hosts, activeHostId: res.activeHostId })
    get().applySnapshot(res.snapshot)
    get().drainSendQueue()
    void get().refreshAdapters()
  },

  async upsertHost(input) {
    const res = await window.desktopApi.hosts.upsert(input)
    set({ hosts: res.hosts, activeHostId: 'local' })
  },

  async removeHost(hostId) {
    const res = await window.desktopApi.hosts.remove(hostId)
    set({ hosts: res.hosts, activeHostId: 'local' })
    get().applySnapshot(res.snapshot)
    void get().refreshAdapters()
  },

  async updateActiveHostProfile(patch) {
    const res = await window.desktopApi.hosts.updateProfile('local', patch)
    set((s) => {
      const name = res.host.profileName?.trim() || res.host.name
      const nextMe: Person = {
        ...s.people.me,
        name,
        initials: res.host.profileInitials || Array.from(name)[0] || '主',
        avatarSeed: res.host.profileAvatarSeed,
        logo: res.host.profileLogo,
      }
      return { hosts: res.hosts, people: { ...s.people, me: nextMe } }
    })
  },

  async toggleHostConnection(hostId) {
    const host = get().hosts.find((h) => h.id === hostId)
    if (!host || host.kind === 'local') return
    if (host.status === 'connected') {
      await window.desktopApi.hosts.disconnect(hostId)
    } else {
      await window.desktopApi.hosts.connect(hostId)
    }
  },

  async ensureProjectHostConnected(projectId) {
    const s = get()
    const project = s.projects.find((p) => p.id === (projectId ?? s.activeProjectId))
    const hostId = project?.hostId ?? 'local'
    if (hostId === 'local') return
    const host = s.hosts.find((h) => h.id === hostId)
    if (!host || host.kind !== 'remote' || !host.host?.trim()) return
    if (host.status === 'connected' || host.status === 'connecting') return
    try {
      // Status updates arrive via onStatusChange, which also refreshes adapters.
      await window.desktopApi.hosts.connect(hostId)
    } catch {
      // Connection failures are surfaced through host status; don't break project switching.
    }
  },

  async pickDataDir() {
    return window.desktopApi.storage.pickDirectory()
  },

  async saveProxy(config) {
    const saved = await window.desktopApi.proxy.set(config)
    set({ proxy: saved })
    const available = get().availableEngines
    for (const eng of available.length ? available : ENABLED_ENGINES) {
      void get().refreshModels(eng)
    }
    return saved
  },

  async changeDataDir(nextDir, mode) {
    const res = await window.desktopApi.storage.changeDataDir({ nextDir, mode })
    if (res.ok) {
      const hostList = await window.desktopApi.hosts.list()
      const snapshot = await window.desktopApi.workspace.load(hostList.activeHostId)
      set({ dataDir: res.dataDir, hosts: hostList.hosts, activeHostId: hostList.activeHostId })
      get().applySnapshot(snapshot)
      void get().refreshAdapters()
    }
    return res
  },

  async switchProject(projectId) {
    const s = get()
    if (projectId === s.activeProjectId) return
    const target = s.projects.find((p) => p.id === projectId)
    if (!target) return
    const nextByProject = { ...s.selectedConversationByProject }
    if (s.activeProjectId && s.selectedConversationId) {
      nextByProject[s.activeProjectId] = s.selectedConversationId
    }
    const resolved = resolveProjectSelection({
      project: target,
      people: s.people,
      conversations: s.conversations,
      messagesByBucket: s.messagesByBucket,
      directTabs: s.directTabs,
      paneState: s.paneState,
      activeStreams: s.activeStreams,
      rememberedConversationId: nextByProject[projectId],
      fallbackActiveBotId: s.activeBotId,
    })
    if (resolved.selectedConversationId) {
      nextByProject[projectId] = resolved.selectedConversationId
    }
    saveSelectedConversations(s.activeHostId, nextByProject)
    set({
      activeProjectId: projectId,
      selectedConversationId: resolved.selectedConversationId,
      selectedConversationByProject: nextByProject,
      activeBotId: resolved.activeBotId,
      ...(resolved.paneUpdate
        ? { paneState: { ...s.paneState, [resolved.paneUpdate.paneKey]: resolved.paneUpdate.pane } }
        : {}),
      ...clearAdapterDiscovery(s),
    })
    const scope = adapterScope(get())
    void get().ensureProjectHostConnected(projectId)
    await window.desktopApi.workspace.setActiveProject(projectId)
    if (resolved.paneUpdate) {
      await window.desktopApi.workspace.updatePaneState(resolved.paneUpdate.paneKey, resolved.paneUpdate.pane)
    }
    if (adapterScope(get()).key === scope.key) void get().refreshAdapters()
  },

  async createProject(input) {
    const {
      project,
      group,
      assistantBot,
      clonedBots = [],
      conversations: clonedConvs = [],
      defaultTabs: clonedTabs = [],
      soul: clonedSoul = {},
      memory: clonedMemory = {},
    } = await window.desktopApi.workspace.createProject(input)
    set((s) => {
      const nextPeople = { ...s.people }
      if (assistantBot) nextPeople[assistantBot.id] = assistantBot
      for (const b of clonedBots) {
        nextPeople[b.id] = b
      }
      const addedConvs: Conversation[] = []
      if (group) addedConvs.push(group)
      for (const c of clonedConvs) {
        addedConvs.push(c)
      }
      const nextSelected = group?.id ?? (project.botIds[0] ? directConvId(project.id, project.botIds[0]) : '')
      const nextByProject = { ...s.selectedConversationByProject }
      if (s.activeProjectId && s.selectedConversationId) {
        nextByProject[s.activeProjectId] = s.selectedConversationId
      }
      if (nextSelected) {
        nextByProject[project.id] = nextSelected
      }
      saveSelectedConversations(s.activeHostId, nextByProject)
      return {
        people: nextPeople,
        projects: [...s.projects, project],
        activeProjectId: project.id,
        conversations: [...addedConvs, ...s.conversations],
        directTabs: [...s.directTabs, ...clonedTabs],
        soul: { ...s.soul, ...clonedSoul },
        memory: { ...s.memory, ...clonedMemory },
        selectedConversationId: nextSelected,
        selectedConversationByProject: nextByProject,
        activeBotId: project.botIds[0] ?? assistantBot?.id ?? s.activeBotId,
        ...clearAdapterDiscovery(s),
      }
    })
    void get().ensureProjectHostConnected(project.id)
    void get().refreshAdapters()
  },

  async updateProject(projectId, patch) {
    const prevHostId = get().projects.find((p) => p.id === projectId)?.hostId ?? 'local'
    const updated = await window.desktopApi.workspace.updateProject(projectId, patch)
    const hostChanged = prevHostId !== (updated.hostId ?? 'local')
    set((s) => ({
      projects: s.projects.map((p) => (p.id === projectId ? updated : p)),
      ...(hostChanged && s.activeProjectId === projectId ? clearAdapterDiscovery(s) : {}),
    }))
    if (hostChanged && get().activeProjectId === projectId) {
      void get().refreshAdapters()
    }
  },

  async deleteProject(projectId) {
    const wasActive = get().activeProjectId === projectId
    await window.desktopApi.workspace.deleteProject(projectId)
    set((s) => {
      const nextProjects = s.projects.filter((p) => p.id !== projectId)
      const nextActive = s.activeProjectId === projectId ? DEFAULT_PROJECT_ID : s.activeProjectId
      const nextConvs = s.conversations.filter((c) => (c.projectId ?? DEFAULT_PROJECT_ID) !== projectId)
      const nextPeople = { ...s.people }
      for (const [bid, person] of Object.entries(nextPeople)) {
        if (bid !== 'me' && person.ownerProjectId === projectId) {
          delete nextPeople[bid]
        }
      }
      const nextDirectTabs = s.directTabs.filter((t) => (t.projectId ?? DEFAULT_PROJECT_ID) !== projectId)
      const nextByProject = { ...s.selectedConversationByProject }
      delete nextByProject[projectId]
      let nextSelected = s.selectedConversationId
      let nextActiveBotId = s.activeBotId
      if (s.activeProjectId === projectId) {
        const nextProject = nextProjects.find((p) => p.id === nextActive)
        if (nextProject) {
          const resolved = resolveProjectSelection({
            project: nextProject,
            people: nextPeople,
            conversations: nextConvs,
            messagesByBucket: s.messagesByBucket,
            directTabs: nextDirectTabs,
            paneState: s.paneState,
            activeStreams: s.activeStreams,
            rememberedConversationId: nextByProject[nextActive],
            fallbackActiveBotId: s.activeBotId,
          })
          nextSelected = resolved.selectedConversationId
          nextActiveBotId = resolved.activeBotId
        } else {
          const firstGroup = nextConvs.find((c) => c.kind === 'group' && (c.projectId ?? DEFAULT_PROJECT_ID) === nextActive)
          nextSelected = firstGroup?.id ?? nextConvs[0]?.id ?? ''
        }
        if (nextSelected) {
          nextByProject[nextActive] = nextSelected
        }
      }
      saveSelectedConversations(s.activeHostId, nextByProject)
      return {
        people: nextPeople,
        projects: nextProjects,
        activeProjectId: nextActive,
        ...(s.activeProjectId === projectId ? clearAdapterDiscovery(s) : {}),
        conversations: nextConvs,
        directTabs: nextDirectTabs,
        selectedConversationId: nextSelected,
        selectedConversationByProject: nextByProject,
        activeBotId: nextActiveBotId,
      }
    })
    if (wasActive) void get().refreshAdapters()
  },

  async reorderProjects(projectIds) {
    const prevProjects = get().projects
    const generalProjects = prevProjects.filter((p) => p.kind === 'general')
    const projectMap = new Map(prevProjects.filter((p) => p.kind === 'project').map((p) => [p.id, p]))
    const ordered: Project[] = []
    const seen = new Set<string>()
    for (const id of projectIds) {
      const p = projectMap.get(id)
      if (p && !seen.has(id)) {
        ordered.push(p)
        seen.add(id)
      }
    }
    for (const p of prevProjects) {
      if (p.kind === 'project' && !seen.has(p.id)) {
        ordered.push(p)
      }
    }
    const nextProjects = [...generalProjects, ...ordered]
    set({ projects: nextProjects })
    try {
      await window.desktopApi.workspace.reorderProjects(ordered.map((p) => p.id))
    } catch (err) {
      set({ projects: prevProjects })
      throw err
    }
  },

  async toggleProjectBot(projectId, botId) {
    const updated = await window.desktopApi.workspace.toggleProjectBot(projectId, botId)
    set((s) => ({
      projects: s.projects.map((p) => (p.id === projectId ? updated : p)),
    }))
  },

  async cloneTemplateBot(projectId, templateBotId) {
    const { project, bot, conversation, defaultTab, soul, memory } =
      await window.desktopApi.workspace.cloneTemplateBot(projectId, templateBotId)
    set((s) => ({
      people: { ...s.people, [bot.id]: bot },
      projects: s.projects.map((p) => (p.id === projectId ? project : p)),
      conversations: [conversation, ...s.conversations],
      directTabs: [...s.directTabs, defaultTab],
      soul: { ...s.soul, [bot.id]: soul },
      memory: { ...s.memory, [bot.id]: memory },
    }))
  },

  setWikiIndex(scope, id, content) {
    if (scope === 'bot') {
      set((s) => ({ memory: { ...s.memory, [id]: content } }))
    } else {
      set((s) => ({ projects: s.projects.map((p) => p.id === id ? { ...p, memory: content } : p) }))
    }
  },

  async writeProjectMemory(projectId, content) {
    set((s) => ({
      projects: s.projects.map((p) => (p.id === projectId ? { ...p, memory: content } : p)),
    }))
    await window.desktopApi.workspace.writeProjectMemory(projectId, content)
  },

  selectConversation(id) {
    const s = get()
    const botId = resolveBotIdFromConversation(id, s.conversations, s.people, s.activeBotId)
    const nextByProject = s.activeProjectId
      ? { ...s.selectedConversationByProject, [s.activeProjectId]: id }
      : s.selectedConversationByProject
    saveSelectedConversations(s.activeHostId, nextByProject)
    set((st) => ({
      selectedConversationId: id,
      selectedConversationByProject: nextByProject,
      activeBotId: botId,
      conversations: st.conversations.map((c) => (c.id === id ? { ...c, unread: 0 } : c)),
    }))
    void window.desktopApi.workspace.markRead(id)
  },

  async createBot(input) {
    const { bot, conversation, defaultTab } = await window.desktopApi.workspace.createBot(input)
    const projId = input.projectId ?? get().activeProjectId
    set((s) => {
      const nextByProject = { ...s.selectedConversationByProject, [projId]: conversation.id }
      saveSelectedConversations(s.activeHostId, nextByProject)
      return {
        people: { ...s.people, [bot.id]: bot },
        projects: s.projects.map((p) => {
          if (p.id === projId && p.kind === 'project') {
            return { ...p, botIds: p.botIds.includes(bot.id) ? p.botIds : [...p.botIds, bot.id] }
          }
          if (p.id === GENERAL_PROJECT_ID && bot.isTemplate) {
            return { ...p, botIds: p.botIds.includes(bot.id) ? p.botIds : [...p.botIds, bot.id] }
          }
          return p
        }),
        conversations: [conversation, ...s.conversations],
        directTabs: [...s.directTabs, defaultTab],
        soul: { ...s.soul, [bot.id]: `# ${bot.name}\n\n${bot.role}` },
        memory: { ...s.memory, [bot.id]: '' },
        selectedConversationId: conversation.id,
        selectedConversationByProject: nextByProject,
        activeBotId: bot.id,
      }
    })
  },

  async ensureSkillCurator() {
    const res = await window.desktopApi.workspace.ensureSkillCurator()
    set((s) => ({
      people: { ...s.people, [res.bot.id]: res.bot },
      conversations: s.conversations.some((c) => c.id === res.conversation.id)
        ? s.conversations.map((c) => (c.id === res.conversation.id ? res.conversation : c))
        : [...s.conversations, res.conversation],
      directTabs: s.directTabs.some((t) => t.id === res.tab.id)
        ? s.directTabs.map((t) => (t.id === res.tab.id ? res.tab : t))
        : [...s.directTabs, res.tab],
    }))
    return res
  },

  async updateBot(botId, patch) {
    const updated = await window.desktopApi.workspace.updateBot(botId, patch)
    set((s) => ({
      people: { ...s.people, [botId]: updated },
      conversations: s.conversations.map((c) =>
        c.kind === 'direct' && c.members.includes(botId)
          ? { ...c, name: updated.name, subtitle: updated.role }
          : c,
      ),
    }))
  },

  async deleteBot(botId) {
    await window.desktopApi.workspace.deleteBot(botId)
    set((s) => {
      const nextPeople = { ...s.people }
      delete nextPeople[botId]
      const nextConvs = s.conversations
        .filter((c) => !(c.kind === 'direct' && c.members.includes(botId)))
        .map((c) => {
          const members = c.members.filter((m) => m !== botId)
          return {
            ...c,
            members,
            subtitle: c.kind === 'group' ? `${members.length - 1} 个 bot · 1 位成员` : c.subtitle,
          }
        })
      const nextPanes = { ...s.paneState }
      delete nextPanes[botId]
      const isDeletedBotConv = (convId: string) => convId === botId || convId.endsWith(`::${botId}`)
      const nextByProject = Object.fromEntries(
        Object.entries(s.selectedConversationByProject).filter(([, convId]) => !isDeletedBotConv(convId)),
      )
      const nextDirectTabs = s.directTabs.filter((t) => t.botId !== botId)
      let nextSelected = s.selectedConversationId
      let nextActiveBotId = s.activeBotId === botId ? (Object.keys(nextPeople).find((k) => k !== 'me') ?? '') : s.activeBotId
      if (isDeletedBotConv(s.selectedConversationId)) {
        const activeProj = s.projects.find((p) => p.id === s.activeProjectId)
        if (activeProj) {
          const resolved = resolveProjectSelection({
            project: activeProj,
            people: nextPeople,
            conversations: nextConvs,
            messagesByBucket: s.messagesByBucket,
            directTabs: nextDirectTabs,
            paneState: nextPanes,
            activeStreams: s.activeStreams,
            fallbackActiveBotId: nextActiveBotId,
          })
          nextSelected = resolved.selectedConversationId
          nextActiveBotId = resolved.activeBotId
        } else {
          nextSelected = nextConvs[0]?.id ?? ''
        }
        if (nextSelected && s.activeProjectId) {
          nextByProject[s.activeProjectId] = nextSelected
        }
      }
      saveSelectedConversations(s.activeHostId, nextByProject)
      return {
        people: nextPeople,
        conversations: nextConvs,
        ...removeBotFromBuckets(pickBucketState(s), botId, isDeletedBotConv),
        directTabs: nextDirectTabs,
        paneState: nextPanes,
        activeBotId: nextActiveBotId,
        selectedConversationId: nextSelected,
        selectedConversationByProject: nextByProject,
      }
    })
  },

  async createGroup(input) {
    const { group, assistantBot } = await window.desktopApi.workspace.createGroup(input)
    set((s) => {
      const projId = group.projectId ?? s.activeProjectId
      const nextByProject = projId
        ? { ...s.selectedConversationByProject, [projId]: group.id }
        : s.selectedConversationByProject
      saveSelectedConversations(s.activeHostId, nextByProject)
      return {
        people: { ...s.people, [assistantBot.id]: assistantBot },
        conversations: [group, ...s.conversations],
        selectedConversationId: group.id,
        selectedConversationByProject: nextByProject,
      }
    })
  },

  async updateGroup(groupId, patch) {
    const updated = await window.desktopApi.workspace.updateGroup(groupId, patch)
    set((s) => ({
      conversations: s.conversations.map((c) => (c.id === groupId ? updated : c)),
    }))
  },

  async deleteGroup(groupId) {
    await window.desktopApi.workspace.deleteGroup(groupId)
    const gaId = `ga-${groupId}`
    set((s) => {
      const nextConvs = s.conversations.filter((c) => c.id !== groupId)
      const nextPeople = { ...s.people }
      delete nextPeople[gaId]
      const isDeletedGroupConv = (convId: string) =>
        convId === groupId || convId === gaId || convId.endsWith(`::${gaId}`)
      const nextByProject = Object.fromEntries(
        Object.entries(s.selectedConversationByProject).filter(([, convId]) => !isDeletedGroupConv(convId)),
      )
      let nextSelected = s.selectedConversationId
      let nextActiveBotId = s.activeBotId
      if (isDeletedGroupConv(s.selectedConversationId)) {
        const activeProj = s.projects.find((p) => p.id === s.activeProjectId)
        if (activeProj) {
          const resolved = resolveProjectSelection({
            project: activeProj,
            people: nextPeople,
            conversations: nextConvs,
            messagesByBucket: s.messagesByBucket,
            directTabs: s.directTabs,
            paneState: s.paneState,
            activeStreams: s.activeStreams,
            fallbackActiveBotId: s.activeBotId,
          })
          nextSelected = resolved.selectedConversationId
          nextActiveBotId = resolved.activeBotId
        } else {
          nextSelected = nextConvs[0]?.id ?? ''
        }
        if (nextSelected && s.activeProjectId) {
          nextByProject[s.activeProjectId] = nextSelected
        }
      }
      saveSelectedConversations(s.activeHostId, nextByProject)
      return {
        people: nextPeople,
        conversations: nextConvs,
        ...removeGroupBucket(pickBucketState(s), groupId),
        selectedConversationId: nextSelected,
        selectedConversationByProject: nextByProject,
        activeBotId: nextActiveBotId,
      }
    })
  },

  async deleteArtifact(artifactId) {
    await window.desktopApi.workspace.deleteArtifact(artifactId)
    set((s) => removeArtifactFromBuckets(pickBucketState(s), artifactId))
  },

  async upsertTab(tab) {
    const savedTab = await window.desktopApi.workspace.upsertTab(tab)
    const projId = savedTab.projectId ?? get().activeProjectId
    const defId = defaultTabId(savedTab.botId, projId)
    set((s) => {
      const exists = s.directTabs.some((t) => t.id === savedTab.id)
      const hasDefault =
        savedTab.id === defId ||
        s.directTabs.some((t) => t.botId === savedTab.botId && (t.projectId ?? DEFAULT_PROJECT_ID) === projId)
      const bot = s.people[savedTab.botId]
      const base = hasDefault
        ? s.directTabs
        : [
            ...s.directTabs,
            {
              id: defId,
              botId: savedTab.botId,
              projectId: projId,
              title: '主聊天',
              kind: 'chat' as const,
              engine: bot?.engine ?? 'pi',
              model: bot?.model ?? '',
              thinkingLevel: bot?.thinkingLevel ?? '',
            },
          ]
      return {
        directTabs: exists ? base.map((t) => (t.id === savedTab.id ? savedTab : t)) : [...base, savedTab],
      }
    })
  },

  async reorderTabs(projectId, botId, tabIds) {
    const projId = projectId || DEFAULT_PROJECT_ID
    const matches = (t: DirectTab) => t.botId === botId && (t.projectId ?? DEFAULT_PROJECT_ID) === projId
    const reorderSlice = (allTabs: DirectTab[], desiredIds: string[]) => {
      const scoped = allTabs.filter(matches)
      const byId = new Map(scoped.map((t) => [t.id, t]))
      const ordered: DirectTab[] = []
      const seen = new Set<string>()
      for (const id of desiredIds) {
        const tab = byId.get(id)
        if (tab && !seen.has(id)) {
          ordered.push(tab)
          seen.add(id)
        }
      }
      for (const tab of scoped) {
        if (!seen.has(tab.id)) ordered.push(tab)
      }
      let cursor = 0
      const nextTabs = allTabs.map((t) => (matches(t) ? ordered[cursor++] : t))
      return { nextTabs, orderedIds: ordered.map((t) => t.id) }
    }

    const prevScopedIds = get().directTabs.filter(matches).map((t) => t.id)
    const { nextTabs, orderedIds } = reorderSlice(get().directTabs, tabIds)
    if (orderedIds.length <= 1) return
    set({ directTabs: nextTabs })
    try {
      await window.desktopApi.workspace.reorderTabs(projId, botId, orderedIds)
    } catch (err) {
      set((s) => ({ directTabs: reorderSlice(s.directTabs, prevScopedIds).nextTabs }))
      throw err
    }
  },

  async closeTab(botId, tabId, paneKey, nextPane) {
    await Promise.all([
      window.desktopApi.workspace.closeTab(botId, tabId),
      window.desktopApi.workspace.updatePaneState(paneKey, nextPane),
    ])
    set((s) => ({
      directTabs: s.directTabs.filter((t) => t.id !== tabId),
      ...removeTabBucket(pickBucketState(s), tabId),
      remoteProxyBySession: Object.fromEntries(Object.entries(s.remoteProxyBySession).filter(([, status]) => status.tabId !== tabId)),
      paneState: { ...s.paneState, [paneKey]: nextPane },
    }))
  },

  async closeTabs(botId, tabIds, paneKey, nextPane) {
    if (!tabIds.length) return
    // Close sequentially so a failure leaves local state consistent with what was persisted.
    const closedIds: string[] = []
    let firstError: unknown = null
    for (const tabId of tabIds) {
      try {
        await window.desktopApi.workspace.closeTab(botId, tabId)
        closedIds.push(tabId)
      } catch (err) {
        firstError ??= err
      }
    }
    const closing = new Set(closedIds)
    if (closedIds.length) {
      // Only persist the new pane layout if at least one tab actually closed.
      const stillOpen = tabIds.length !== closedIds.length
      const pane = stillOpen ? get().paneState[paneKey] ?? nextPane : nextPane
      await window.desktopApi.workspace.updatePaneState(paneKey, pane)
      set((s) => {
        let buckets = pickBucketState(s)
        for (const tabId of closedIds) buckets = removeTabBucket(buckets, tabId)
        return {
          directTabs: s.directTabs.filter((t) => !closing.has(t.id)),
          remoteProxyBySession: Object.fromEntries(Object.entries(s.remoteProxyBySession).filter(([, status]) => !closing.has(status.tabId))),
          ...buckets,
          paneState: { ...s.paneState, [paneKey]: pane },
        }
      })
    }
    if (firstError) throw firstError
  },

  async listSessionHistory(projectId, botId, query) {
    return window.desktopApi.workspace.listSessionHistory({ projectId, botId, query })
  },

  async restoreSession(botId, tabId, paneKey) {
    const res = await window.desktopApi.workspace.restoreSession(botId, tabId)
    if (!res) return false
    const currentPane = get().paneState[paneKey]
    const nextPane: BotPaneState = {
      activeTabId: res.tab.id,
      splitTabId: currentPane?.splitTabId === res.tab.id ? null : (currentPane?.splitTabId ?? null),
    }
    await window.desktopApi.workspace.updatePaneState(paneKey, nextPane)
    set((s) => {
      const hasTab = s.directTabs.some((t) => t.id === res.tab.id)
      const bucket = messageBucketKey('', res.tab.id)
      return {
        directTabs: hasTab ? s.directTabs.map((t) => (t.id === res.tab.id ? res.tab : t)) : [...s.directTabs, res.tab],
        ...mergeRestoredMessagesToBucket(pickBucketState(s), bucket, res.messages),
        hasMoreMessages: { ...s.hasMoreMessages, [bucket]: Boolean(res.hasMore) },
        paneState: { ...s.paneState, [paneKey]: nextPane },
      }
    })
    return true
  },

  async loadOlderMessages(input) {
    const bucket = messageBucketKey(input.conversationId, input.tabId)
    const state = get()
    if (state.loadingOlderMessages[bucket]) return 0
    if (state.hasMoreMessages[bucket] === false) return 0
    set((s) => ({
      loadingOlderMessages: { ...s.loadingOlderMessages, [bucket]: true },
    }))
    try {
      const res = await window.desktopApi.workspace.loadOlderMessages(input)
      let addedCount = 0
      set((s) => {
        const { next, addedCount: added } = prependOlderMessagesToBucket(pickBucketState(s), bucket, res.messages)
        addedCount = added
        return {
          ...next,
          hasMoreMessages: { ...s.hasMoreMessages, [bucket]: res.hasMore },
          loadingOlderMessages: { ...s.loadingOlderMessages, [bucket]: false },
        }
      })
      return addedCount
    } catch {
      set((s) => ({
        loadingOlderMessages: { ...s.loadingOlderMessages, [bucket]: false },
      }))
      return 0
    }
  },

  async deleteSession(botId, tabId) {
    await window.desktopApi.workspace.deleteSession(botId, tabId)
    set((s) => ({
      directTabs: s.directTabs.filter((t) => t.id !== tabId),
      ...removeTabBucket(pickBucketState(s), tabId),
    }))
  },

  async updatePaneState(paneKey, pane) {
    set((s) => ({ paneState: { ...s.paneState, [paneKey]: pane } }))
    await window.desktopApi.workspace.updatePaneState(paneKey, pane)
  },

  async toggleFavorite(input) {
    const res = await window.desktopApi.workspace.toggleFavorite(input)
    set({ favorites: res.favorites })
    return res.favorited
  },

  async removeFavorite(favoriteId) {
    const res = await window.desktopApi.workspace.removeFavorite(favoriteId)
    set({ favorites: res.favorites })
  },

  enqueueMessage(input) {
    const state = get()
    set({ sendQueue: [...state.sendQueue, {
      id: crypto.randomUUID(), hostId: state.activeHostId, input: structuredClone(input), status: 'waiting',
    }] })
    get().drainSendQueue()
  },

  drainSendQueue() {
    const state = get()
    for (const item of nextSendableItems(state.sendQueue, state.activeHostId, state.activeStreams)) {
      const current = get()
      const conversation = current.conversations.find((c) => c.id === item.input.conversationId)
      // The initial direct conversation/tab is virtual until its first message is saved.
      const virtualBotId = Object.keys(current.people).find((id) => id !== 'me' &&
        directConvId(item.input.projectId ?? current.activeProjectId, id) === item.input.conversationId)
      const tabExists = !item.input.tabId || current.directTabs.some((t) => t.id === item.input.tabId) ||
        (virtualBotId && item.input.tabId === defaultTabId(virtualBotId, item.input.projectId))
      if ((!conversation && !virtualBotId) || !tabExists) {
        set((s) => ({ sendQueue: s.sendQueue.map((q) => q.id === item.id
          ? { ...q, status: 'error', error: '会话已关闭或删除，请移除此消息' } : q) }))
        continue
      }
      set((s) => ({ sendQueue: s.sendQueue.map((q) => q.id === item.id ? { ...q, status: 'sending' } : q) }))
      void get().sendMessage(item.input).then(() => {
        set((s) => ({ sendQueue: s.sendQueue.filter((q) => q.id !== item.id) }))
        get().drainSendQueue()
      }).catch((err) => {
        set((s) => ({ sendQueue: s.sendQueue.map((q) => q.id === item.id
          ? { ...q, status: 'error', error: err instanceof Error ? err.message : String(err) } : q) }))
      })
    }
  },

  cancelQueuedMessage(id) {
    set((s) => ({ sendQueue: s.sendQueue.filter((q) => q.id !== id || q.status === 'sending') }))
    get().drainSendQueue()
  },

  retryQueuedMessage(id) {
    set((s) => ({ sendQueue: s.sendQueue.map((q) => q.id === id && q.status === 'error'
      ? { ...q, status: 'waiting', error: undefined } : q) }))
    get().drainSendQueue()
  },

  async sendMessage(input) {
    const hostId = get().activeHostId
    const now = new Date()
    const nowTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
    const stateBefore = get()
    const resolvedTargetHosts = input.targetHostIds?.length
      ? input.targetHostIds
          .map((id) => stateBefore.hosts.find((h) => h.id === id))
          .filter((h): h is HostConfig => Boolean(h))
          .map((h) => ({ id: h.id, name: h.name, address: h.address || h.host }))
      : undefined
    const optUserId = `optimistic-user-${crypto.randomUUID()}`
    const optimisticMessages: Message[] = [
      {
        id: optUserId,
        conversationId: input.conversationId,
        tabId: input.tabId,
        sender: 'me',
        time: nowTime,
        text: input.text,
        attachments: input.attachments,
        targetHosts: resolvedTargetHosts?.length ? resolvedTargetHosts : undefined,
      },
    ]
    if (input.tabId) {
      const botId = input.conversationId.includes('::')
        ? input.conversationId.split('::')[1]
        : input.conversationId
      if (botId) {
        optimisticMessages.push({
          id: `optimistic-bot-${crypto.randomUUID()}`,
          conversationId: input.conversationId,
          tabId: input.tabId,
          sender: botId,
          time: nowTime,
          text: '',
          streaming: true,
        })
      }
    } else {
      const conv = stateBefore.conversations.find((c) => c.id === input.conversationId)
      if (conv?.kind === 'group' && input.text) {
        const mentionedNames = new Set(Array.from(input.text.matchAll(/@([^\s@，。！、]+)/g), (m) => m[1]))
        for (const memberId of conv.members) {
          if (memberId === 'me') continue
          const person = stateBefore.people[memberId]
          if (person && mentionedNames.has(person.name)) {
            optimisticMessages.push({
              id: `optimistic-bot-${crypto.randomUUID()}`,
              conversationId: input.conversationId,
              sender: memberId,
              time: nowTime,
              text: '',
              streaming: true,
            })
          }
        }
      }
    }
    const optimisticIds = optimisticMessages.map((m) => m.id)
    set((s) => appendMessagesToBuckets(pickBucketState(s), optimisticMessages, s.conversations))

    let res: Awaited<ReturnType<typeof window.desktopApi.workspace.sendMessage>>
    try {
      res = await window.desktopApi.workspace.sendMessage(input)
    } catch (err) {
      if (get().activeHostId === hostId) {
        set((s) => removeMessagesFromBuckets(pickBucketState(s), optimisticIds))
      }
      throw err
    }

    if (get().activeHostId !== hostId) return res.userMessage
    set((s) => {
      const nextStreams = { ...s.activeStreams }
      const remoteProxyBySession = { ...s.remoteProxyBySession }
      for (const assistantMsg of res.assistantMessages) {
        const matchedKey = Object.values(res.sessionKeys).find((k) =>
          assistantMsg.tabId ? k.endsWith(`:${assistantMsg.tabId}`) : k.endsWith(`:${assistantMsg.sender}`),
        )
        if (matchedKey) {
          delete remoteProxyBySession[matchedKey]
          nextStreams[matchedKey] = {
            messageId: assistantMsg.id,
            conversationId: assistantMsg.conversationId,
            tabId: assistantMsg.tabId,
            botId: assistantMsg.sender,
          }
        }
      }
      const streamingAssistants = res.assistantMessages.map((m) => ({ ...m, streaming: true }))
      const cleaned = removeMessagesFromBuckets(pickBucketState(s), optimisticIds)
      return {
        ...appendMessagesToBuckets(cleaned, [res.userMessage, ...streamingAssistants], s.conversations),
        activeStreams: nextStreams,
        remoteProxyBySession,
      }
    })
    for (const message of res.assistantMessages) {
      const events = earlyAgentEvents.get(message.id) ?? []
      earlyAgentEvents.delete(message.id)
      for (const event of events) handleAgentEvent(event)
    }
    return res.userMessage
  },

  async retryGroupBot(userMessageId, botId) {
    const hostId = get().activeHostId
    const { assistantMessage, sessionKey } = await window.desktopApi.workspace.retryGroupBot({ userMessageId, botId })
    if (get().activeHostId !== hostId) return
    set((s) => ({
      ...appendMessagesToBuckets(pickBucketState(s), [{ ...assistantMessage, streaming: true }], s.conversations),
      activeStreams: { ...s.activeStreams, [sessionKey]: {
        messageId: assistantMessage.id, conversationId: assistantMessage.conversationId, botId,
      } },
    }))
    const events = earlyAgentEvents.get(assistantMessage.id) ?? []
    earlyAgentEvents.delete(assistantMessage.id)
    for (const event of events) handleAgentEvent(event)
  },

  async pickAttachments() {
    return window.desktopApi.workspace.pickAttachments()
  },

  async saveAttachment(input) {
    return window.desktopApi.workspace.saveAttachment(input)
  },

  async abortStream(sessionKey) {
    // Keep the target busy until turn_end acknowledges that the adapter really stopped.
    await window.desktopApi.chat.abort(sessionKey)
  },

  async resolveApproval(messageId, decisionOrResolution) {
    const payload =
      typeof decisionOrResolution === 'string'
        ? { messageId, decision: decisionOrResolution }
        : { messageId, resolution: decisionOrResolution }
    const updated = await window.desktopApi.workspace.resolveApproval(payload)
    if (!updated) return
    set((s) =>
      updateMessageInBuckets(pickBucketState(s), messageId, (m) => ({ ...m, approval: updated.approval })),
    )
  },

  async writeBotDoc(botId, kind, content) {
    set((s) =>
      kind === 'soul'
        ? { soul: { ...s.soul, [botId]: content } }
        : { memory: { ...s.memory, [botId]: content } },
    )
    await window.desktopApi.workspace.writeBotDoc(botId, kind, content)
  },
}))
