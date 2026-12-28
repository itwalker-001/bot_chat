import {
  DEFAULT_PROJECT_ID,
  GENERAL_PROJECT_ID,
  directConvId,
  type Conversation,
  type DirectTab,
  type GroupDraft,
  type Person,
  type Project,
} from '@shared/types'
import type {
  CreateBotInput,
  CreateGroupInput,
  CreateProjectInput,
  UpdateProjectPatch,
} from '@shared/ipc'
import {
  removeArtifactFromBuckets,
  removeBotFromBuckets,
  removeGroupBucket,
  removeProjectFromBuckets,
  upsertArtifactInBuckets,
} from '../message-buckets'
import {
  resolveBotIdFromConversation,
  resolveProjectSelection,
  saveSelectedConversations,
} from '../project-selection'
import {
  adapterScope,
  clearAdapterDiscovery,
  omitKeys,
  pickBucketState,
  type WorkspaceSlice,
} from './types'

export interface WorkspaceEntitiesSlice {
  projects: Project[]
  activeProjectId: string
  people: Record<string, Person>
  conversations: Conversation[]
  soul: Record<string, string>
  memory: Record<string, string>
  selectedConversationId: string
  selectedConversationByProject: Record<string, string>
  activeBotId: string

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
  upsertLocalArtifact(artifact: import('@shared/types').ArtifactRef): void
  removeLocalArtifact(artifactId: string): void
  deleteArtifact(artifactId: string): Promise<void>
  writeBotDoc(botId: string, kind: 'soul' | 'memory', content: string): Promise<void>
}

export const createWorkspaceEntitiesSlice: WorkspaceSlice<WorkspaceEntitiesSlice> = (set, get) => ({
  projects: [],
  activeProjectId: DEFAULT_PROJECT_ID,
  people: {},
  conversations: [],
  soul: {},
  memory: {},
  selectedConversationId: '',
  selectedConversationByProject: {},
  activeBotId: '',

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
      const removedConvIds = new Set<string>()
      const nextConvs = s.conversations.filter((c) => {
        const belongs = (c.projectId ?? DEFAULT_PROJECT_ID) === projectId
        if (belongs) removedConvIds.add(c.id)
        return !belongs
      })
      const removedBotIds: string[] = []
      const nextPeople = { ...s.people }
      for (const [bid, person] of Object.entries(nextPeople)) {
        if (bid !== 'me' && person.ownerProjectId === projectId) {
          delete nextPeople[bid]
          removedBotIds.push(bid)
        }
      }
      const removedTabIds = new Set<string>()
      const nextDirectTabs = s.directTabs.filter((t) => {
        const belongs = (t.projectId ?? DEFAULT_PROJECT_ID) === projectId
        if (belongs) removedTabIds.add(t.id)
        return !belongs
      })
      const removedPaneKeys = Object.keys(s.paneState).filter((k) => k.startsWith(`${projectId}::`))
      const nextPanes = omitKeys(s.paneState, removedPaneKeys)
      const nextBuckets = removeProjectFromBuckets(pickBucketState(s), removedConvIds, removedTabIds)
      const removedBucketKeys = [
        ...removedConvIds,
        ...Array.from(removedTabIds, (id) => `tab:${id}`),
      ]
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
            messagesByBucket: nextBuckets.messagesByBucket,
            directTabs: nextDirectTabs,
            paneState: nextPanes,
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
        ...nextBuckets,
        hasMoreMessages: omitKeys(s.hasMoreMessages, removedBucketKeys),
        loadingOlderMessages: omitKeys(s.loadingOlderMessages, removedBucketKeys),
        contextUsageByTab: omitKeys(s.contextUsageByTab, removedTabIds),
        remoteProxyBySession: Object.fromEntries(
          Object.entries(s.remoteProxyBySession).filter(([, status]) => !removedTabIds.has(status.tabId)),
        ),
        soul: omitKeys(s.soul, removedBotIds),
        memory: omitKeys(s.memory, removedBotIds),
        directTabs: nextDirectTabs,
        paneState: nextPanes,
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
      set((s) => ({ projects: s.projects.map((p) => (p.id === id ? { ...p, memory: content } : p)) }))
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
      const removedTabIds = new Set(s.directTabs.filter((t) => t.botId === botId).map((t) => t.id))
      const removedBucketKeys = Array.from(removedTabIds, (id) => `tab:${id}`)
      const nextDirectTabs = s.directTabs.filter((t) => t.botId !== botId)
      const nextBuckets = removeBotFromBuckets(pickBucketState(s), botId, isDeletedBotConv)
      let nextSelected = s.selectedConversationId
      let nextActiveBotId = s.activeBotId === botId ? (Object.keys(nextPeople).find((k) => k !== 'me') ?? '') : s.activeBotId
      if (isDeletedBotConv(s.selectedConversationId)) {
        const activeProj = s.projects.find((p) => p.id === s.activeProjectId)
        if (activeProj) {
          const resolved = resolveProjectSelection({
            project: activeProj,
            people: nextPeople,
            conversations: nextConvs,
            messagesByBucket: nextBuckets.messagesByBucket,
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
        ...nextBuckets,
        hasMoreMessages: omitKeys(s.hasMoreMessages, removedBucketKeys),
        loadingOlderMessages: omitKeys(s.loadingOlderMessages, removedBucketKeys),
        contextUsageByTab: omitKeys(s.contextUsageByTab, removedTabIds),
        remoteProxyBySession: Object.fromEntries(
          Object.entries(s.remoteProxyBySession).filter(([, status]) => !removedTabIds.has(status.tabId)),
        ),
        soul: omitKeys(s.soul, [botId]),
        memory: omitKeys(s.memory, [botId]),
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
        hasMoreMessages: omitKeys(s.hasMoreMessages, [groupId]),
        loadingOlderMessages: omitKeys(s.loadingOlderMessages, [groupId]),
        soul: omitKeys(s.soul, [gaId]),
        memory: omitKeys(s.memory, [gaId]),
        selectedConversationId: nextSelected,
        selectedConversationByProject: nextByProject,
        activeBotId: nextActiveBotId,
      }
    })
  },

  upsertLocalArtifact(artifact) {
    set((s) => upsertArtifactInBuckets(pickBucketState(s), artifact))
  },

  removeLocalArtifact(artifactId) {
    set((s) => removeArtifactFromBuckets(pickBucketState(s), artifactId))
  },

  async deleteArtifact(artifactId) {
    await window.desktopApi.workspace.deleteArtifact(artifactId)
    set((s) => removeArtifactFromBuckets(pickBucketState(s), artifactId))
  },

  async writeBotDoc(botId, kind, content) {
    set((s) =>
      kind === 'soul'
        ? { soul: { ...s.soul, [botId]: content } }
        : { memory: { ...s.memory, [botId]: content } },
    )
    await window.desktopApi.workspace.writeBotDoc(botId, kind, content)
  },
})
