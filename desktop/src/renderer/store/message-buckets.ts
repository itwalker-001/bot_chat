import {
  DEFAULT_PROJECT_ID,
  defaultTabId,
  messageBucketKey,
  type Conversation,
  type Message,
} from '../../shared/types'

export const EMPTY_MESSAGES: Message[] = []

export interface ConvMessageSummary {
  preview?: Message
  time?: string
}

export interface MessageBucketState {
  messagesByBucket: Record<string, Message[]>
  messageBucketById: Record<string, string>
  lastMessageSummaryByConv: Record<string, ConvMessageSummary>
}

export function buildDirectDefaultTabMap(conversations: Conversation[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const conv of conversations) {
    if (conv.kind !== 'direct') continue
    const botId =
      conv.members.find((m) => m !== 'me') ??
      (conv.id.includes('::') ? conv.id.split('::')[1] : conv.id)
    if (!botId) continue
    map.set(conv.id, defaultTabId(botId, conv.projectId ?? DEFAULT_PROJECT_ID))
  }
  return map
}

export function resolveMessageBucketKey(
  msg: Pick<Message, 'conversationId' | 'tabId'>,
  directDefaultTabByConv?: ReadonlyMap<string, string>,
): string {
  if (msg.tabId) {
    return messageBucketKey(msg.conversationId, msg.tabId)
  }
  const mappedDefault = directDefaultTabByConv?.get(msg.conversationId)
  if (mappedDefault) {
    return messageBucketKey(msg.conversationId, mappedDefault)
  }
  if (msg.conversationId.includes('::')) {
    const [projId, botId] = msg.conversationId.split('::')
    if (botId) {
      return messageBucketKey(msg.conversationId, defaultTabId(botId, projId || DEFAULT_PROJECT_ID))
    }
  }
  return messageBucketKey(msg.conversationId)
}

function updateSummaryWithMessage(
  prev: ConvMessageSummary | undefined,
  m: Message,
): ConvMessageSummary {
  const hasText = m.text.trim().length > 0
  return {
    preview: hasText ? m : prev?.preview,
    time: m.time || prev?.time,
  }
}

export function buildMessageBucketState(
  messages: Message[],
  conversations: Conversation[],
): MessageBucketState {
  const directDefaultTabByConv = buildDirectDefaultTabMap(conversations)
  const messagesByBucket: Record<string, Message[]> = {}
  const messageBucketById: Record<string, string> = {}
  const lastMessageSummaryByConv: Record<string, ConvMessageSummary> = {}

  for (const m of messages) {
    const bucketKey = resolveMessageBucketKey(m, directDefaultTabByConv)
    let list = messagesByBucket[bucketKey]
    if (!list) {
      list = []
      messagesByBucket[bucketKey] = list
    }
    list.push(m)
    messageBucketById[m.id] = bucketKey
    lastMessageSummaryByConv[m.conversationId] = updateSummaryWithMessage(
      lastMessageSummaryByConv[m.conversationId],
      m,
    )
  }

  return {
    messagesByBucket,
    messageBucketById,
    lastMessageSummaryByConv,
  }
}

function findMessageIndexReverse(messages: Message[], messageId: string): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].id === messageId) return i
  }
  return -1
}

export function hasMessageInBuckets(state: Pick<MessageBucketState, 'messageBucketById'>, messageId: string): boolean {
  return Object.prototype.hasOwnProperty.call(state.messageBucketById, messageId)
}

export function updateMessageInBuckets(
  state: MessageBucketState,
  messageId: string,
  updater: (msg: Message) => Message,
  opts?: { refreshSummary?: boolean },
): MessageBucketState {
  const bucketKey = state.messageBucketById[messageId]
  if (!bucketKey) return state
  const bucket = state.messagesByBucket[bucketKey]
  if (!bucket) return state
  const idx = findMessageIndexReverse(bucket, messageId)
  if (idx < 0) return state
  const prev = bucket[idx]
  const next = updater(prev)
  if (next === prev) return state

  const nextBucket = bucket.slice()
  nextBucket[idx] = next
  const nextByBucket = { ...state.messagesByBucket, [bucketKey]: nextBucket }

  let nextSummary = state.lastMessageSummaryByConv
  if (opts?.refreshSummary) {
    nextSummary = {
      ...state.lastMessageSummaryByConv,
      [next.conversationId]: updateSummaryWithMessage(state.lastMessageSummaryByConv[next.conversationId], next),
    }
  }

  return {
    messagesByBucket: nextByBucket,
    messageBucketById: state.messageBucketById,
    lastMessageSummaryByConv: nextSummary,
  }
}

export function applyStreamBatchToBuckets(
  state: MessageBucketState,
  textDeltas: ReadonlyArray<{ messageId: string; delta: string }>,
  toolUpdates: ReadonlyArray<{ messageId: string; toolId: string; output: string }>,
): { next: MessageBucketState; changed: boolean } {
  let nextByBucket = state.messagesByBucket
  let byBucketCloned = false
  const clonedBuckets = new Set<string>()

  const getMutableBucket = (bucketKey: string): Message[] | null => {
    const cur = nextByBucket[bucketKey]
    if (!cur) return null
    if (!byBucketCloned) {
      nextByBucket = { ...state.messagesByBucket }
      byBucketCloned = true
    }
    if (!clonedBuckets.has(bucketKey)) {
      nextByBucket[bucketKey] = cur.slice()
      clonedBuckets.add(bucketKey)
    }
    return nextByBucket[bucketKey]
  }

  for (const item of textDeltas) {
    const bucketKey = state.messageBucketById[item.messageId]
    if (!bucketKey) continue
    const cur = nextByBucket[bucketKey]
    if (!cur) continue
    const idx = findMessageIndexReverse(cur, item.messageId)
    if (idx < 0) continue
    const mutable = getMutableBucket(bucketKey)!
    const prev = mutable[idx]
    mutable[idx] = { ...prev, text: prev.text + item.delta, streaming: true }
  }

  for (const item of toolUpdates) {
    const bucketKey = state.messageBucketById[item.messageId]
    if (!bucketKey) continue
    const cur = nextByBucket[bucketKey]
    if (!cur) continue
    const idx = findMessageIndexReverse(cur, item.messageId)
    if (idx < 0) continue
    const prev = cur[idx]
    if (!prev.tools?.some((t) => t.id === item.toolId)) continue
    const mutable = getMutableBucket(bucketKey)!
    mutable[idx] = {
      ...prev,
      tools: prev.tools.map((t) => (t.id === item.toolId ? { ...t, output: item.output } : t)),
    }
  }

  if (!byBucketCloned) return { next: state, changed: false }
  return {
    changed: true,
    next: {
      messagesByBucket: nextByBucket,
      messageBucketById: state.messageBucketById,
      lastMessageSummaryByConv: state.lastMessageSummaryByConv,
    },
  }
}

export function removeMessagesFromBuckets(
  state: MessageBucketState,
  messageIds: string[],
): MessageBucketState {
  if (!messageIds.length) return state
  const removeSet = new Set(messageIds)
  let changed = false
  const nextByBucket: Record<string, Message[]> = { ...state.messagesByBucket }
  const nextBucketById: Record<string, string> = { ...state.messageBucketById }

  const affectedBuckets = new Set<string>()
  for (const id of removeSet) {
    const bucketKey = state.messageBucketById[id]
    if (bucketKey) {
      affectedBuckets.add(bucketKey)
      delete nextBucketById[id]
      changed = true
    }
  }
  if (!changed) return state

  for (const bucketKey of affectedBuckets) {
    const list = state.messagesByBucket[bucketKey]
    if (!list) continue
    nextByBucket[bucketKey] = list.filter((m) => !removeSet.has(m.id))
  }

  return {
    messagesByBucket: nextByBucket,
    messageBucketById: nextBucketById,
    lastMessageSummaryByConv: state.lastMessageSummaryByConv,
  }
}

export function appendMessagesToBuckets(
  state: MessageBucketState,
  newMessages: Message[],
  conversations: Conversation[],
): MessageBucketState {
  if (!newMessages.length) return state
  const directDefaultTabByConv = buildDirectDefaultTabMap(conversations)
  const nextByBucket = { ...state.messagesByBucket }
  const nextBucketById = { ...state.messageBucketById }
  const nextSummary = { ...state.lastMessageSummaryByConv }
  const clonedBuckets = new Set<string>()

  for (const m of newMessages) {
    const bucketKey = resolveMessageBucketKey(m, directDefaultTabByConv)
    if (!clonedBuckets.has(bucketKey)) {
      nextByBucket[bucketKey] = (nextByBucket[bucketKey] ?? []).slice()
      clonedBuckets.add(bucketKey)
    }
    nextByBucket[bucketKey].push(m)
    nextBucketById[m.id] = bucketKey
    nextSummary[m.conversationId] = updateSummaryWithMessage(nextSummary[m.conversationId], m)
  }

  return {
    messagesByBucket: nextByBucket,
    messageBucketById: nextBucketById,
    lastMessageSummaryByConv: nextSummary,
  }
}

export function prependOlderMessagesToBucket(
  state: MessageBucketState,
  bucketKey: string,
  olderMessages: Message[],
): { next: MessageBucketState; addedCount: number } {
  const existing = state.messagesByBucket[bucketKey] ?? []
  const existingIds = new Set(existing.map((m) => m.id))
  const uniqueOlder = olderMessages.filter((m) => !existingIds.has(m.id))
  if (uniqueOlder.length === 0) {
    return { next: state, addedCount: 0 }
  }

  const nextBucket = [...uniqueOlder, ...existing]
  const nextBucketById = { ...state.messageBucketById }
  for (const m of uniqueOlder) {
    nextBucketById[m.id] = bucketKey
  }

  let nextSummary = state.lastMessageSummaryByConv
  const sampleConvId = uniqueOlder[uniqueOlder.length - 1]?.conversationId
  if (sampleConvId && !state.lastMessageSummaryByConv[sampleConvId]) {
    let summary: ConvMessageSummary | undefined
    for (const m of nextBucket) {
      summary = updateSummaryWithMessage(summary, m)
    }
    if (summary) {
      nextSummary = { ...state.lastMessageSummaryByConv, [sampleConvId]: summary }
    }
  }

  return {
    addedCount: uniqueOlder.length,
    next: {
      messagesByBucket: { ...state.messagesByBucket, [bucketKey]: nextBucket },
      messageBucketById: nextBucketById,
      lastMessageSummaryByConv: nextSummary,
    },
  }
}

export function mergeRestoredMessagesToBucket(
  state: MessageBucketState,
  bucketKey: string,
  restoredMessages: Message[],
): MessageBucketState {
  const existing = state.messagesByBucket[bucketKey] ?? []
  const existingIds = new Set(existing.map((m) => m.id))
  const uniqueNew = restoredMessages.filter((m) => !existingIds.has(m.id))
  if (uniqueNew.length === 0) return state

  const nextBucket = [...existing, ...uniqueNew]
  const nextBucketById = { ...state.messageBucketById }
  const nextSummary = { ...state.lastMessageSummaryByConv }
  for (const m of uniqueNew) {
    nextBucketById[m.id] = bucketKey
    nextSummary[m.conversationId] = updateSummaryWithMessage(nextSummary[m.conversationId], m)
  }

  return {
    messagesByBucket: { ...state.messagesByBucket, [bucketKey]: nextBucket },
    messageBucketById: nextBucketById,
    lastMessageSummaryByConv: nextSummary,
  }
}

export function removeTabBucket(state: MessageBucketState, tabId: string): MessageBucketState {
  const bucketKey = messageBucketKey('', tabId)
  const existing = state.messagesByBucket[bucketKey]
  if (!existing) return state

  const nextByBucket = { ...state.messagesByBucket }
  delete nextByBucket[bucketKey]
  const nextBucketById = { ...state.messageBucketById }
  for (const m of existing) {
    delete nextBucketById[m.id]
  }
  return {
    messagesByBucket: nextByBucket,
    messageBucketById: nextBucketById,
    lastMessageSummaryByConv: state.lastMessageSummaryByConv,
  }
}

export function removeGroupBucket(state: MessageBucketState, groupId: string): MessageBucketState {
  const bucketKey = messageBucketKey(groupId)
  const existing = state.messagesByBucket[bucketKey]
  if (!existing && !state.lastMessageSummaryByConv[groupId]) return state

  const nextByBucket = { ...state.messagesByBucket }
  delete nextByBucket[bucketKey]
  const nextBucketById = { ...state.messageBucketById }
  if (existing) {
    for (const m of existing) {
      delete nextBucketById[m.id]
    }
  }
  const nextSummary = { ...state.lastMessageSummaryByConv }
  delete nextSummary[groupId]
  return {
    messagesByBucket: nextByBucket,
    messageBucketById: nextBucketById,
    lastMessageSummaryByConv: nextSummary,
  }
}

export function removeBotFromBuckets(
  state: MessageBucketState,
  botId: string,
  isDeletedBotConv: (convId: string) => boolean,
): MessageBucketState {
  const nextByBucket: Record<string, Message[]> = {}
  const nextBucketById: Record<string, string> = {}
  const nextSummary: Record<string, ConvMessageSummary> = {}

  for (const [bucketKey, list] of Object.entries(state.messagesByBucket)) {
    const filtered = list.filter((m) => m.sender !== botId && !isDeletedBotConv(m.conversationId))
    if (filtered.length === 0) continue
    nextByBucket[bucketKey] = filtered
    for (const m of filtered) {
      nextBucketById[m.id] = bucketKey
      nextSummary[m.conversationId] = updateSummaryWithMessage(nextSummary[m.conversationId], m)
    }
  }

  return {
    messagesByBucket: nextByBucket,
    messageBucketById: nextBucketById,
    lastMessageSummaryByConv: nextSummary,
  }
}

export function removeProjectFromBuckets(
  state: MessageBucketState,
  removedConvIds: ReadonlySet<string>,
  removedTabIds: ReadonlySet<string>,
): MessageBucketState {
  if (removedConvIds.size === 0 && removedTabIds.size === 0) return state
  const removedTabBuckets = new Set<string>()
  for (const tabId of removedTabIds) removedTabBuckets.add(messageBucketKey('', tabId))

  const nextByBucket: Record<string, Message[]> = {}
  const nextBucketById: Record<string, string> = {}
  const nextSummary: Record<string, ConvMessageSummary> = {}
  let changed = false

  for (const [bucketKey, list] of Object.entries(state.messagesByBucket)) {
    if (removedTabBuckets.has(bucketKey) || removedConvIds.has(bucketKey)) {
      changed = true
      continue
    }
    const filtered = list.filter(
      (m) => !removedConvIds.has(m.conversationId) && (!m.tabId || !removedTabIds.has(m.tabId)),
    )
    if (filtered.length !== list.length) changed = true
    if (filtered.length === 0) continue
    nextByBucket[bucketKey] = filtered
    for (const m of filtered) {
      nextBucketById[m.id] = bucketKey
    }
  }

  for (const [convId, summary] of Object.entries(state.lastMessageSummaryByConv)) {
    if (removedConvIds.has(convId)) {
      changed = true
      continue
    }
    nextSummary[convId] = summary
  }

  if (!changed) return state
  return {
    messagesByBucket: nextByBucket,
    messageBucketById: nextBucketById,
    lastMessageSummaryByConv: nextSummary,
  }
}

export function upsertArtifactInBuckets(
  state: MessageBucketState,
  artifact: import('@shared/types').ArtifactRef,
): MessageBucketState {
  if (!artifact.messageId) return state
  let changed = false
  const nextByBucket: Record<string, Message[]> = { ...state.messagesByBucket }

  for (const [bucketKey, list] of Object.entries(state.messagesByBucket)) {
    let bucketChanged = false
    const nextList = list.map((m) => {
      if (m.id !== artifact.messageId) return m
      bucketChanged = true
      const existing = m.artifacts ?? []
      const idx = existing.findIndex((a) => a.id === artifact.id)
      const nextArts =
        idx >= 0
          ? existing.map((a, i) => (i === idx ? artifact : a))
          : [...existing, artifact]
      return { ...m, artifacts: nextArts }
    })
    if (bucketChanged) {
      changed = true
      nextByBucket[bucketKey] = nextList
    }
  }

  if (!changed) return state
  return {
    messagesByBucket: nextByBucket,
    messageBucketById: state.messageBucketById,
    lastMessageSummaryByConv: state.lastMessageSummaryByConv,
  }
}

export function removeArtifactFromBuckets(
  state: MessageBucketState,
  artifactId: string,
): MessageBucketState {
  let changed = false
  const nextByBucket: Record<string, Message[]> = { ...state.messagesByBucket }

  for (const [bucketKey, list] of Object.entries(state.messagesByBucket)) {
    let bucketChanged = false
    const nextList = list.map((m) => {
      if (!m.artifacts?.some((a) => a.id === artifactId)) return m
      bucketChanged = true
      return { ...m, artifacts: m.artifacts.filter((a) => a.id !== artifactId) }
    })
    if (bucketChanged) {
      changed = true
      nextByBucket[bucketKey] = nextList
    }
  }

  if (!changed) return state
  return {
    messagesByBucket: nextByBucket,
    messageBucketById: state.messageBucketById,
    lastMessageSummaryByConv: state.lastMessageSummaryByConv,
  }
}
