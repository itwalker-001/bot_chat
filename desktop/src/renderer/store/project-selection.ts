import {
  DEFAULT_PROJECT_ID,
  directConvId,
  directPaneKey,
  type BotPaneState,
  type Conversation,
  type DirectTab,
  type Message,
  type Person,
  type Project,
} from '@shared/types'

const STORAGE_KEY = 'bot-chat-selected-conversation-by-project'

type ActiveStreamMap = Record<string, { messageId: string; conversationId: string; tabId?: string; botId: string }>

export interface ProjectSelectionContext {
  project: Project
  people: Record<string, Person>
  conversations: Conversation[]
  messages?: Message[]
  messagesByBucket?: Record<string, Message[]>
  directTabs?: DirectTab[]
  paneState?: Record<string, BotPaneState>
  activeStreams?: ActiveStreamMap
  rememberedConversationId?: string
  fallbackActiveBotId?: string
}

export interface ProjectSelectionResult {
  selectedConversationId: string
  activeBotId: string
  paneUpdate?: { paneKey: string; pane: BotPaneState }
}

export function getProjectBotIds(
  project: Project,
  people: Record<string, Person>,
  conversations: Conversation[],
): string[] {
  if (project.kind === 'general') {
    return Object.values(people)
      .filter((p) => p.id !== 'me' && Boolean(p.isTemplate))
      .map((p) => p.id)
  }
  const groupAssistantIds = conversations
    .filter((c) => c.kind === 'group' && (c.projectId ?? DEFAULT_PROJECT_ID) === project.id)
    .map((c) => `ga-${c.id}`)
    .filter((id) => Boolean(people[id]))
  return Array.from(new Set([...groupAssistantIds, ...project.botIds.filter((id) => Boolean(people[id]))]))
}

export function isConversationValidInProject(
  project: Project,
  conversationId: string | undefined,
  people: Record<string, Person>,
  conversations: Conversation[],
): boolean {
  if (!conversationId) return false
  const isGroup = conversations.some(
    (c) => c.id === conversationId && c.kind === 'group' && (c.projectId ?? DEFAULT_PROJECT_ID) === project.id,
  )
  if (isGroup) return true
  const botIds = getProjectBotIds(project, people, conversations)
  return botIds.some((botId) => directConvId(project.id, botId) === conversationId)
}

export function resolveBotIdFromConversation(
  conversationId: string,
  conversations: Conversation[],
  people: Record<string, Person>,
  fallbackBotId: string,
): string {
  const conv = conversations.find((c) => c.id === conversationId)
  if (conv?.kind === 'direct') {
    return conv.members[1] ?? fallbackBotId
  }
  if (conv?.kind === 'group') {
    return fallbackBotId
  }
  const candidate = conversationId.includes('::') ? conversationId.split('::')[1] : conversationId
  if (candidate && people[candidate]) return candidate
  return fallbackBotId
}

export function resolveProjectSelection(ctx: ProjectSelectionContext): ProjectSelectionResult {
  const {
    project,
    people,
    conversations,
    messages = [],
    messagesByBucket,
    directTabs = [],
    paneState = {},
    activeStreams = {},
    rememberedConversationId,
    fallbackActiveBotId = '',
  } = ctx
  const projectId = project.id
  const firstGroup = conversations.find(
    (c) => c.kind === 'group' && (c.projectId ?? DEFAULT_PROJECT_ID) === projectId,
  )
  const firstBotId =
    project.kind === 'general'
      ? Object.values(people).find((p) => p.id !== 'me' && Boolean(p.isTemplate))?.id ?? ''
      : project.botIds.find((id) => Boolean(people[id])) ?? ''

  if (rememberedConversationId && isConversationValidInProject(project, rememberedConversationId, people, conversations)) {
    return {
      selectedConversationId: rememberedConversationId,
      activeBotId: resolveBotIdFromConversation(
        rememberedConversationId,
        conversations,
        people,
        firstBotId || fallbackActiveBotId,
      ),
    }
  }

  const allMessages = messagesByBucket ? Object.values(messagesByBucket).flat() : messages
  const projectBotIds = getProjectBotIds(project, people, conversations)
  const runningBotId = projectBotIds.find((id) => {
    const conversationId = directConvId(projectId, id)
    return Object.values(activeStreams).some((stream) => stream.conversationId === conversationId) ||
      allMessages.some((message) => message.conversationId === conversationId && message.streaming)
  })
  const runningTabId = runningBotId && (
    Object.values(activeStreams).find((stream) =>
      stream.conversationId === directConvId(projectId, runningBotId) && stream.tabId)?.tabId ??
    allMessages.find((message) =>
      message.conversationId === directConvId(projectId, runningBotId) && message.streaming && message.tabId)?.tabId
  )
  const paneKey = runningBotId ? directPaneKey(projectId, runningBotId) : undefined
  const pane = paneKey ? paneState[paneKey] : undefined
  const runningTabExists = runningTabId && directTabs.some((tab) =>
    tab.id === runningTabId && tab.botId === runningBotId && (tab.projectId ?? DEFAULT_PROJECT_ID) === projectId)
  const paneUpdate = paneKey && runningTabExists && runningTabId !== pane?.activeTabId && runningTabId !== pane?.splitTabId
    ? { paneKey, pane: { activeTabId: runningTabId, splitTabId: pane?.splitTabId ?? null } }
    : undefined

  const selectedConversationId = runningBotId
    ? directConvId(projectId, runningBotId)
    : firstGroup?.id ?? (firstBotId ? directConvId(projectId, firstBotId) : '')

  return {
    selectedConversationId,
    activeBotId: runningBotId || firstBotId || fallbackActiveBotId,
    ...(paneUpdate ? { paneUpdate } : {}),
  }
}

export function loadSelectedConversations(hostId: string): Record<string, string> {
  try {
    if (typeof localStorage === 'undefined') return {}
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const byHost = parsed?.[hostId]
    if (!byHost || typeof byHost !== 'object' || Array.isArray(byHost)) return {}
    const result: Record<string, string> = {}
    for (const [projectId, convId] of Object.entries(byHost as Record<string, unknown>)) {
      if (typeof convId === 'string' && convId) {
        result[projectId] = convId
      }
    }
    return result
  } catch {
    return {}
  }
}

export function saveSelectedConversations(hostId: string, map: Record<string, string>): void {
  try {
    if (typeof localStorage === 'undefined') return
    let parsed: Record<string, Record<string, string>> = {}
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const existing = JSON.parse(raw)
      if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
        parsed = existing as Record<string, Record<string, string>>
      }
    }
    parsed[hostId] = map
    localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed))
  } catch {
    // Ignore storage quota or serialization errors
  }
}
