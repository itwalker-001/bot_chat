import {
  defaultTabId,
  directConvId,
  type HostConfig,
  type InteractionResolution,
  type Message,
  type MessageAttachment,
} from '@shared/types'
import type { ScopedAgentEvent } from '@shared/events'
import type { SaveAttachmentInput } from '@shared/ipc'
import { buildApprovalCardFromEvent } from '@shared/interactions'
import { nextSendableItems, type QueuedSend, type SendInput } from '../send-queue'
import { StreamDeltaBatcher } from '../stream-batcher'
import {
  appendMessagesToBuckets,
  applyStreamBatchToBuckets,
  hasMessageInBuckets,
  removeMessagesFromBuckets,
  updateMessageInBuckets,
  type ConvMessageSummary,
} from '../message-buckets'
import { pickBucketState, type WorkspaceSlice, type WorkspaceState } from './types'

export interface ChatStreamSlice {
  messagesByBucket: Record<string, Message[]>
  messageBucketById: Record<string, string>
  lastMessageSummaryByConv: Record<string, ConvMessageSummary>
  /** Map<sessionKey, { messageId, conversationId, tabId?, botId }> */
  activeStreams: Record<string, { messageId: string; conversationId: string; tabId?: string; botId: string }>
  /** Latest turn to receive explicit remote proxy settings, keyed by execution session. */
  remoteProxyBySession: Record<string, { url: string; tabId: string }>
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
}

// Events can arrive before the send IPC response has inserted the assistant bubble.
const EARLY_EVENT_TTL_MS = 60_000
const EARLY_EVENT_MAX_MESSAGES = 32
const EARLY_EVENT_MAX_PER_MESSAGE = 256
const earlyAgentEvents = new Map<string, { at: number; events: ScopedAgentEvent[] }>()
let handleAgentEvent: (event: ScopedAgentEvent) => void = () => {}
let streamBatcher: StreamDeltaBatcher | null = null

function bufferEarlyAgentEvent(messageId: string, scoped: ScopedAgentEvent) {
  const now = Date.now()
  for (const [id, entry] of earlyAgentEvents) {
    if (now - entry.at > EARLY_EVENT_TTL_MS) earlyAgentEvents.delete(id)
  }
  const existing = earlyAgentEvents.get(messageId)
  if (existing) {
    if (existing.events.length < EARLY_EVENT_MAX_PER_MESSAGE) {
      existing.events.push(scoped)
    }
    existing.at = now
    return
  }
  while (earlyAgentEvents.size >= EARLY_EVENT_MAX_MESSAGES) {
    const oldest = earlyAgentEvents.keys().next()
    if (oldest.done) break
    earlyAgentEvents.delete(oldest.value)
  }
  earlyAgentEvents.set(messageId, { at: now, events: [scoped] })
}

function drainEarlyAgentEvents(messageId: string): ScopedAgentEvent[] {
  const entry = earlyAgentEvents.get(messageId)
  if (!entry) return []
  earlyAgentEvents.delete(messageId)
  return entry.events
}

export function resetAgentStreamRuntime() {
  streamBatcher?.clear()
  earlyAgentEvents.clear()
}

export function setupAgentStreamRuntime(
  set: (
    partial:
      | WorkspaceState
      | Partial<WorkspaceState>
      | ((state: WorkspaceState) => WorkspaceState | Partial<WorkspaceState>),
  ) => void,
  get: () => WorkspaceState,
): () => void {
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

  handleAgentEvent = (scoped) => {
    if (scoped.hostId !== get().activeHostId) return
    const { messageId, sessionKey, conversationId, tabId, botId, event } = scoped
    if (!hasMessageInBuckets(get(), messageId)) {
      bufferEarlyAgentEvent(messageId, scoped)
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
                ? {
                    ...t,
                    status: event.status ?? (event.ok === false ? 'error' : 'done'),
                    output: event.output,
                    ...(event.errorCode ? { errorCode: event.errorCode } : {}),
                    ...(event.errorHint ? { errorHint: event.errorHint } : {}),
                    ...(event.suggestedAction ? { suggestedAction: event.suggestedAction } : {}),
                  }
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
            const formatted = event.label ? `⚠️ [${event.label}] ${event.message}` : `⚠️ ${event.message}`
            return { ...m, text: m.text ? `${m.text}\n\n${formatted}` : formatted }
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

  return window.desktopApi.chat.onAgentEvent(handleAgentEvent)
}

export const createChatStreamSlice: WorkspaceSlice<ChatStreamSlice> = (set, get) => ({
  messagesByBucket: {},
  messageBucketById: {},
  lastMessageSummaryByConv: {},
  activeStreams: {},
  remoteProxyBySession: {},
  sendQueue: [],

  enqueueMessage(input) {
    const state = get()
    set({
      sendQueue: [
        ...state.sendQueue,
        {
          id: crypto.randomUUID(),
          hostId: state.activeHostId,
          input: structuredClone(input),
          status: 'waiting',
        },
      ],
    })
    get().drainSendQueue()
  },

  drainSendQueue() {
    const state = get()
    for (const item of nextSendableItems(state.sendQueue, state.activeHostId, state.activeStreams)) {
      const current = get()
      const conversation = current.conversations.find((c) => c.id === item.input.conversationId)
      // The initial direct conversation/tab is virtual until its first message is saved.
      const virtualBotId = Object.keys(current.people).find(
        (id) =>
          id !== 'me' &&
          directConvId(item.input.projectId ?? current.activeProjectId, id) === item.input.conversationId,
      )
      const tabExists =
        !item.input.tabId ||
        current.directTabs.some((t) => t.id === item.input.tabId) ||
        (virtualBotId && item.input.tabId === defaultTabId(virtualBotId, item.input.projectId))
      if ((!conversation && !virtualBotId) || !tabExists) {
        set((s) => ({
          sendQueue: s.sendQueue.map((q) =>
            q.id === item.id ? { ...q, status: 'error', error: '会话已关闭或删除，请移除此消息' } : q,
          ),
        }))
        continue
      }
      set((s) => ({ sendQueue: s.sendQueue.map((q) => (q.id === item.id ? { ...q, status: 'sending' } : q)) }))
      void get()
        .sendMessage(item.input)
        .then(() => {
          set((s) => ({ sendQueue: s.sendQueue.filter((q) => q.id !== item.id) }))
          get().drainSendQueue()
        })
        .catch((err) => {
          set((s) => ({
            sendQueue: s.sendQueue.map((q) =>
              q.id === item.id ? { ...q, status: 'error', error: err instanceof Error ? err.message : String(err) } : q,
            ),
          }))
        })
    }
  },

  cancelQueuedMessage(id) {
    set((s) => ({ sendQueue: s.sendQueue.filter((q) => q.id !== id || q.status === 'sending') }))
    get().drainSendQueue()
  },

  retryQueuedMessage(id) {
    set((s) => ({
      sendQueue: s.sendQueue.map((q) =>
        q.id === id && q.status === 'error' ? { ...q, status: 'waiting', error: undefined } : q,
      ),
    }))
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
      for (const event of drainEarlyAgentEvents(message.id)) handleAgentEvent(event)
    }
    return res.userMessage
  },

  async retryGroupBot(userMessageId, botId) {
    const hostId = get().activeHostId
    const { assistantMessage, sessionKey } = await window.desktopApi.workspace.retryGroupBot({ userMessageId, botId })
    if (get().activeHostId !== hostId) return
    set((s) => ({
      ...appendMessagesToBuckets(pickBucketState(s), [{ ...assistantMessage, streaming: true }], s.conversations),
      activeStreams: {
        ...s.activeStreams,
        [sessionKey]: {
          messageId: assistantMessage.id,
          conversationId: assistantMessage.conversationId,
          botId,
        },
      },
    }))
    for (const event of drainEarlyAgentEvents(assistantMessage.id)) handleAgentEvent(event)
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
})
