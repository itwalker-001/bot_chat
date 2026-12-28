import { useCallback, useEffect, useRef, useState } from 'react'
import {
  directPaneKey,
  messageBucketKey,
  type BotPaneState,
  type Conversation,
  type DirectTab,
  type Message,
} from '@shared/types'
import { EMPTY_MESSAGES } from '../store/message-buckets'
import { useWorkspaceStore } from '../store/useWorkspaceStore'

export const INITIAL_RENDER_WINDOW = 24
const RENDER_WINDOW_STEP = 24

export interface UseChatScrollAndShortcutsParams {
  conversation: Conversation | undefined
  effectiveProjectId: string
  primaryTab: DirectTab | undefined
  secondaryTab: DirectTab | undefined
  isSplit: boolean
  focusedPane: 'primary' | 'secondary'
  visible: Message[]
  messagesByBucket: Record<string, Message[]>
  paneState: Record<string, BotPaneState>
  activeStreams: Record<string, { messageId: string; conversationId: string; tabId?: string; botId: string }>
  sessionHistoryOpen: boolean
  setSessionHistoryOpen: (open: boolean) => void
}

export function useChatScrollAndShortcuts({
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
  sessionHistoryOpen,
  setSessionHistoryOpen,
}: UseChatScrollAndShortcutsParams) {
  const [renderLimitByBucket, setRenderLimitByBucket] = useState<Record<string, number>>({})
  const renderLimitByBucketRef = useRef(renderLimitByBucket)
  renderLimitByBucketRef.current = renderLimitByBucket

  const bottomRef = useRef<HTMLDivElement>(null)
  const groupScrollRef = useRef<HTMLDivElement>(null)
  const directScrollRefs = useRef<Record<string, HTMLDivElement | null>>({})

  const handleLoadOlderForContainer = useCallback(
    async (
      container: HTMLDivElement | null,
      input: {
        bucket: string
        totalLoaded: number
        conversationId: string
        tabId?: string
        defaultTabId?: string
        beforeMessageId?: string
      },
    ) => {
      const prevHeight = container?.scrollHeight ?? 0
      const prevTop = container?.scrollTop ?? 0
      const currentLimit = renderLimitByBucketRef.current[input.bucket] ?? INITIAL_RENDER_WINDOW
      if (input.totalLoaded > currentLimit) {
        setRenderLimitByBucket((prev) => ({
          ...prev,
          [input.bucket]: (prev[input.bucket] ?? INITIAL_RENDER_WINDOW) + RENDER_WINDOW_STEP,
        }))
        if (container) {
          requestAnimationFrame(() => {
            const delta = container.scrollHeight - prevHeight
            if (delta > 0) container.scrollTop = prevTop + delta
          })
        }
        return
      }
      if (!input.beforeMessageId) return
      const added = await useWorkspaceStore.getState().loadOlderMessages({
        conversationId: input.conversationId,
        tabId: input.tabId,
        defaultTabId: input.defaultTabId,
        beforeMessageId: input.beforeMessageId,
      })
      if (added > 0) {
        setRenderLimitByBucket((prev) => ({
          ...prev,
          [input.bucket]: (prev[input.bucket] ?? INITIAL_RENDER_WINDOW) + added,
        }))
        if (container) {
          requestAnimationFrame(() => {
            const delta = container.scrollHeight - prevHeight
            if (delta > 0) container.scrollTop = prevTop + delta
          })
        }
      }
    },
    [],
  )

  const primaryTabMsgs =
    conversation?.kind === 'direct' && primaryTab?.id
      ? (messagesByBucket[messageBucketKey(conversation.id, primaryTab.id)] ?? EMPTY_MESSAGES)
      : EMPTY_MESSAGES
  const secondaryTabMsgs =
    conversation?.kind === 'direct' && secondaryTab?.id
      ? (messagesByBucket[messageBucketKey(conversation.id, secondaryTab.id)] ?? EMPTY_MESSAGES)
      : EMPTY_MESSAGES

  const lastVisibleMessageId =
    conversation?.kind === 'direct'
      ? `${primaryTabMsgs.at(-1)?.id ?? ''}|${secondaryTabMsgs.at(-1)?.id ?? ''}`
      : (visible.at(-1)?.id ?? '')

  // Reset expanded render windows for inactive buckets when switching conversations/tabs
  useEffect(() => {
    const activeBuckets = new Set<string>()
    if (conversation?.kind === 'direct') {
      if (primaryTab?.id) activeBuckets.add(messageBucketKey(conversation.id, primaryTab.id))
      if (secondaryTab?.id) activeBuckets.add(messageBucketKey(conversation.id, secondaryTab.id))
    } else if (conversation?.id) {
      activeBuckets.add(messageBucketKey(conversation.id))
    }
    setRenderLimitByBucket((prev) => {
      const entries = Object.entries(prev).filter(([bucket]) => activeBuckets.has(bucket))
      return entries.length === Object.keys(prev).length ? prev : Object.fromEntries(entries)
    })
  }, [conversation?.id, conversation?.kind, primaryTab?.id, secondaryTab?.id])

  // Instant jump to bottom when opening a conversation, switching tabs, or sending/receiving a new message
  useEffect(() => {
    const scrollToBottom = () => {
      if (conversation?.kind === 'direct') {
        for (const tid of [primaryTab?.id, secondaryTab?.id]) {
          if (!tid) continue
          const el = directScrollRefs.current[tid]
          if (el) el.scrollTop = el.scrollHeight
        }
      } else if (groupScrollRef.current) {
        groupScrollRef.current.scrollTop = groupScrollRef.current.scrollHeight
      } else {
        bottomRef.current?.scrollIntoView({ behavior: 'auto' })
      }
    }
    scrollToBottom()
    let raf2 = 0
    const raf1 = requestAnimationFrame(() => {
      scrollToBottom()
      raf2 = requestAnimationFrame(scrollToBottom)
    })
    return () => {
      cancelAnimationFrame(raf1)
      if (raf2) cancelAnimationFrame(raf2)
    }
  }, [conversation?.id, conversation?.kind, primaryTab?.id, secondaryTab?.id, lastVisibleMessageId])

  // Follow streaming output smoothly when user is already near the bottom
  const formatStreamTick = (msg: Message | undefined) =>
    msg ? `${msg.id}:${msg.text.length}:${msg.tools?.length ?? 0}` : ''
  const streamingTick =
    conversation?.kind === 'direct'
      ? `${formatStreamTick(primaryTabMsgs.at(-1))}|${formatStreamTick(secondaryTabMsgs.at(-1))}`
      : formatStreamTick(visible.at(-1))
  useEffect(() => {
    if (!streamingTick || streamingTick === '|') return
    const followIfNearBottom = (el: HTMLDivElement | null | undefined) => {
      if (!el) return
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
      if (distanceFromBottom < 140) {
        el.scrollTop = el.scrollHeight
      }
    }
    if (conversation?.kind === 'direct') {
      followIfNearBottom(primaryTab?.id ? directScrollRefs.current[primaryTab.id] : null)
      followIfNearBottom(secondaryTab?.id ? directScrollRefs.current[secondaryTab.id] : null)
    } else {
      followIfNearBottom(groupScrollRef.current)
    }
  }, [streamingTick, conversation?.kind, primaryTab?.id, secondaryTab?.id])

  // Press Esc to close session history or abort the currently active streaming session
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return
      if (!conversation) return
      if (
        document.querySelector(
          '[role="dialog"], [role="alertdialog"], [data-radix-popper-content-wrapper], .lightbox-overlay',
        )
      ) {
        return
      }
      if (sessionHistoryOpen) {
        e.preventDefault()
        setSessionHistoryOpen(false)
        return
      }
      const activeEl = document.activeElement as HTMLElement | null
      if (activeEl?.closest('.xterm, .terminal-pane, .btw-panel, .btw-toggle')) return

      const entries = Object.entries(activeStreams)
      if (entries.length === 0) return

      const store = useWorkspaceStore.getState()
      if (conversation.kind === 'direct') {
        const focusedTabId =
          (isSplit && focusedPane === 'secondary' ? secondaryTab?.id : primaryTab?.id) ?? primaryTab?.id
        const focusedMatch = focusedTabId
          ? entries.filter(([, info]) => info.conversationId === conversation.id && info.tabId === focusedTabId)
          : []
        const targets =
          focusedMatch.length > 0
            ? focusedMatch
            : entries.filter(([, info]) => info.conversationId === conversation.id)
        if (targets.length === 0) return
        e.preventDefault()
        for (const [key] of targets) {
          void store.abortStream(key)
        }
      } else {
        const targets = entries.filter(([, info]) => info.conversationId === conversation.id && !info.tabId)
        if (targets.length === 0) return
        e.preventDefault()
        for (const [key] of targets) {
          void store.abortStream(key)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeStreams, conversation, focusedPane, isSplit, primaryTab?.id, secondaryTab?.id, sessionHistoryOpen, setSessionHistoryOpen])

  const jumpToMessage = useCallback(
    (conversationId: string, messageId: string, preferredTabId?: string) => {
      const store = useWorkspaceStore.getState()
      let matchedBucket: string | null = null
      let matchedTabId: string | undefined = preferredTabId
      let matchedIdx = -1

      const directPrefix = `${conversationId}::`
      for (const [bucketKey, msgs] of Object.entries(store.messagesByBucket)) {
        if (bucketKey !== conversationId && !bucketKey.startsWith(directPrefix)) continue
        const idx = msgs.findIndex((item) => item.id === messageId)
        if (idx >= 0) {
          matchedBucket = bucketKey
          matchedIdx = idx
          if (bucketKey.startsWith(directPrefix)) {
            matchedTabId = bucketKey.slice(directPrefix.length)
          }
          break
        }
      }

      if (matchedBucket && matchedIdx >= 0) {
        const bucketMsgs = store.messagesByBucket[matchedBucket] ?? EMPTY_MESSAGES
        const needed = bucketMsgs.length - matchedIdx + 4
        setRenderLimitByBucket((prev) =>
          (prev[matchedBucket!] ?? INITIAL_RENDER_WINDOW) >= needed ? prev : { ...prev, [matchedBucket!]: needed },
        )
      }

      store.selectConversation(conversationId)
      if (matchedTabId) {
        const conv = store.conversations.find((c) => c.id === conversationId)
        const targetBotId =
          conv?.kind === 'direct'
            ? conv.members.find((id) => id !== 'me')
            : conversationId.includes('::')
              ? conversationId.split('::')[1]
              : undefined
        if (targetBotId) {
          const paneKey = directPaneKey(conv?.projectId || effectiveProjectId, targetBotId)
          const curPane = paneState[paneKey]
          void store.updatePaneState(paneKey, {
            activeTabId: matchedTabId,
            splitTabId: curPane?.splitTabId === matchedTabId ? null : (curPane?.splitTabId ?? null),
          })
        }
      }

      window.setTimeout(() => {
        const el = document.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`) as HTMLElement | null
        if (!el) return
        el.scrollIntoView({ behavior: 'smooth', block: 'center' })
        el.classList.add('is-jump-highlight')
        window.setTimeout(() => el.classList.remove('is-jump-highlight'), 1800)
      }, 120)
    },
    [effectiveProjectId, paneState],
  )

  return {
    renderLimitByBucket,
    bottomRef,
    groupScrollRef,
    directScrollRefs,
    handleLoadOlderForContainer,
    jumpToMessage,
  }
}
