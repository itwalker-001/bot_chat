import { useMemo } from 'react'
import {
  DEFAULT_PROJECT_ID,
  defaultTabId,
  directConvId,
  directPaneKey,
  messageBucketKey,
  projectAssistantId,
  type Conversation,
  type DirectTab,
  type EngineId,
  type HostConfig,
  type Message,
  type Person,
  type Project,
  type ThinkingLevel,
} from '@shared/types'
import { resolveBotWorkingDir } from '@shared/bot-cwd'
import { EMPTY_MESSAGES } from '../store/message-buckets'
import { filterSimpleModeTabs } from '../store/ui-mode'

export function resolveGroupModel(bot: Person): { engine: EngineId; model: string; thinkingLevel: ThinkingLevel } {
  return {
    engine: bot.engine ?? 'pi',
    model: bot.model ?? '',
    thinkingLevel: (bot.thinkingLevel ?? '') as ThinkingLevel,
  }
}

export function useAppWorkspaceDerived(params: {
  hosts: HostConfig[]
  activeHostId: string
  projects: Project[]
  activeProjectId: string
  people: Record<string, Person>
  templateBots: Person[]
  conversations: Conversation[]
  messagesByBucket: Record<string, Message[]>
  directTabs: DirectTab[]
  paneState: Record<string, { activeTabId: string; splitTabId?: string | null }>
  activeStreams: Record<string, { conversationId: string; tabId?: string }>
  selectedConversationId: string
  isSimpleMode: boolean
  query: string
  focusedPane: 'primary' | 'secondary'
}) {
  const {
    hosts,
    activeHostId,
    projects,
    activeProjectId,
    people,
    templateBots,
    conversations,
    messagesByBucket,
    directTabs,
    paneState,
    activeStreams,
    selectedConversationId,
    isSimpleMode,
    query,
    focusedPane,
  } = params

  const activeHost = hosts.find((h) => h.id === activeHostId) ?? hosts[0]
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? projects[0]
  const projectExecHost =
    hosts.find((h) => h.id === activeProject?.hostId) ?? hosts.find((h) => h.id === 'local') ?? activeHost
  const effectiveProjectId = activeProject?.id ?? DEFAULT_PROJECT_ID

  const projectBotIds = useMemo(() => {
    if (!activeProject) return Object.keys(people).filter((id) => id !== 'me')
    if (activeProject.kind === 'general') return templateBots.map((b) => b.id)
    const groupAssistantIds = conversations
      .filter((c) => c.kind === 'group' && (c.projectId ?? DEFAULT_PROJECT_ID) === activeProject.id)
      .map((g) => `ga-${g.id}`)
      .filter((id) => Boolean(people[id]))
    return Array.from(new Set([...groupAssistantIds, ...activeProject.botIds.filter((id) => Boolean(people[id]))]))
  }, [activeProject, templateBots, people, conversations])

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

  const simpleModeTabs = useMemo(
    () => filterSimpleModeTabs({ directTabs, projectId: effectiveProjectId, query }),
    [directTabs, effectiveProjectId, query],
  )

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

  return {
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
    activePaneKey,
    getBotTabs,
    currentBotTabs,
    currentPane,
    primaryTab,
    secondaryTab,
    isSplit,
    focusedTab,
    directoryDefaults,
    defaultDirectory,
  }
}
