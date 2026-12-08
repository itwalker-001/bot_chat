import { defaultTabId, type MessageAttachment, type ContextScope, type ArtifactRef } from '@shared/types'

export interface SendInput {
  conversationId: string
  projectId?: string
  tabId?: string
  text: string
  scope?: ContextScope
  selectedMessageIds?: string[]
  pinnedArtifacts?: ArtifactRef[]
  attachments?: MessageAttachment[]
  targetHostIds?: string[]
}

export interface QueuedSend {
  id: string
  hostId: string
  input: SendInput
  status: 'waiting' | 'sending' | 'error'
  error?: string
}

export const sendTargetKey = (input: SendInput) => `${input.conversationId}:${input.tabId ?? ''}`

export function isSendTargetBusy(
  input: SendInput,
  streams: Record<string, { conversationId: string; tabId?: string; botId: string }>,
) {
  return Object.values(streams).some((s) =>
    s.conversationId === input.conversationId &&
    (!input.tabId || (s.tabId ?? defaultTabId(s.botId, input.projectId)) === input.tabId),
  )
}

/** One in-flight IPC request per conversation/tab; a failed head pauses only its own queue. */
export function nextSendableItems(
  queue: QueuedSend[],
  hostId: string,
  streams: Parameters<typeof isSendTargetBusy>[1],
) {
  const seen = new Set<string>()
  return queue.filter((item) => {
    if (item.hostId !== hostId) return false
    const key = sendTargetKey(item.input)
    if (seen.has(key)) return false
    seen.add(key)
    return item.status === 'waiting' && !isSendTargetBusy(item.input, streams)
  })
}
