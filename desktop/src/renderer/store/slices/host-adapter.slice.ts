import {
  DEFAULT_AUTO_COMPACT_CONFIG,
  DEFAULT_PROJECT_ID,
  DEFAULT_PROXY_CONFIG,
  ENABLED_ENGINES,
  directConvId,
  type AutoCompactConfig,
  type EngineId,
  type HostConfig,
  type HostDbSnapshot,
  type Person,
  type ProxyConfig,
  type SessionContextUsage,
} from '@shared/types'
import type { ModelOption } from '@shared/events'
import type { EngineQuotaSnapshot, GitBranchInfo } from '@shared/composer-status'
import type { HostProfilePatch, UpsertHostInput } from '@shared/ipc'
import { buildMessageBucketState } from '../message-buckets'
import {
  loadSelectedConversations,
  resolveProjectSelection,
  saveSelectedConversations,
} from '../project-selection'
import { formatRemoteReadError, retryRemoteRead } from '../ssh-retry'
import { resetAgentStreamRuntime, setupAgentStreamRuntime } from './chat-stream.slice'
import { adapterScope, clearAdapterDiscovery, upsertBoundedRecord, type WorkspaceSlice } from './types'

export interface HostAdapterSlice {
  ready: boolean
  dataDir: string
  defaultDataDir: string
  appVersion: string
  proxy: ProxyConfig
  autoCompact: AutoCompactConfig
  hosts: HostConfig[]
  activeHostId: string
  modelsByEngine: Record<string, ModelOption[]>
  availableEngines: EngineId[]
  adapterRevision: number
  gitBranchByKey: Record<string, GitBranchInfo>
  quotaByKey: Record<string, EngineQuotaSnapshot>
  contextUsageByTab: Record<string, SessionContextUsage>
  statusRefreshTick: number

  init(): Promise<void>
  applySnapshot(snapshot: HostDbSnapshot): void
  refreshAdapters(): Promise<void>
  refreshAvailableEngines(): Promise<EngineId[]>
  refreshModels(engine?: EngineId): Promise<void>
  refreshGitBranch(cwd: string, hostId?: string): Promise<void>
  refreshQuota(engine: EngineId, model?: string, force?: boolean, hostId?: string): Promise<void>
  bumpStatusRefresh(): void
  switchHost(hostId: string): Promise<void>
  upsertHost(input: UpsertHostInput): Promise<void>
  removeHost(hostId: string): Promise<void>
  updateActiveHostProfile(patch: HostProfilePatch): Promise<void>
  toggleHostConnection(hostId: string): Promise<void>
  ensureProjectHostConnected(projectId?: string): Promise<void>
  pickDataDir(): Promise<string | null>
  changeDataDir(nextDir: string, mode: 'move' | 'switch'): Promise<{ ok: boolean; dataDir: string; error?: string }>
  saveProxy(config: ProxyConfig): Promise<ProxyConfig>
  saveAutoCompact(config: AutoCompactConfig): Promise<AutoCompactConfig>
}

let ipcCleanups: Array<() => void> = []
const pendingBranchReads = new Map<string, Promise<void>>()

export const createHostAdapterSlice: WorkspaceSlice<HostAdapterSlice> = (set, get) => ({
  ready: false,
  dataDir: '',
  defaultDataDir: '',
  appVersion: '',
  proxy: { ...DEFAULT_PROXY_CONFIG },
  autoCompact: { ...DEFAULT_AUTO_COMPACT_CONFIG },
  hosts: [],
  activeHostId: 'local',
  modelsByEngine: {},
  availableEngines: [],
  adapterRevision: 0,
  gitBranchByKey: {},
  quotaByKey: {},
  contextUsageByTab: {},
  statusRefreshTick: 0,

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
        set((s) => ({ gitBranchByKey: upsertBoundedRecord(s.gitBranchByKey, key, info, 64) }))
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
              gitBranchByKey: upsertBoundedRecord(
                s.gitBranchByKey,
                key,
                hasCachedState
                  ? { ...cached!, refreshError: formatted.message }
                  : { isGitRepo: false, refreshError: formatted.message },
                64,
              ),
            }
          }
          return {
            gitBranchByKey: upsertBoundedRecord(
              s.gitBranchByKey,
              key,
              { isGitRepo: false, directoryError: formatted.message },
              64,
            ),
          }
        })
      }
    }
    const task = read().finally(() => {
      pendingBranchReads.delete(key)
    })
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
        quotaByKey: upsertBoundedRecord(s.quotaByKey, key, snapshot, 64),
      }))
    } catch {
      // Ignore transient quota lookup failures
    }
  },

  bumpStatusRefresh() {
    set((s) => ({ statusRefreshTick: s.statusRefreshTick + 1 }))
  },

  applySnapshot(snapshot) {
    resetAgentStreamRuntime()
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
      contextUsageByTab: {},
      gitBranchByKey: {},
      quotaByKey: {},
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
    const [storageInfo, proxyConfig, autoCompactConfig, hostList] = await Promise.all([
      api.storage.getInfo(),
      api.proxy.get(),
      api.autoCompact.get(),
      api.hosts.list(),
    ])
    const snapshot = await api.workspace.load('local')
    set({
      dataDir: storageInfo.dataDir,
      defaultDataDir: storageInfo.defaultDataDir,
      appVersion: storageInfo.appVersion,
      proxy: proxyConfig,
      autoCompact: autoCompactConfig,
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
      setupAgentStreamRuntime(set, get),
    )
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

  async saveAutoCompact(config) {
    const saved = await window.desktopApi.autoCompact.set(config)
    set({ autoCompact: saved })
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
})
