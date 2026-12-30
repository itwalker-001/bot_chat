import { useCallback, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { MAX_ATTACHMENT_BYTES, formatAttachmentSize } from '@shared/attachment-limits'
import { decodeMessageClipboardHtml } from '@shared/message-clipboard'
import type {
  ArtifactRef,
  ContextScope,
  Conversation,
  DirectTab,
  EngineId,
  HostConfig,
  MessageAttachment,
  Person,
  ThinkingLevel,
} from '@shared/types'
import type { ModelOption } from '@shared/events'
import { formatPickedWebElement, type PickedWebElement } from '../components/browser-element-picker'
import { btwCommand } from '../components/BtwPanel'
import { stepInputHistory, type InputHistoryCursor } from '../store/input-history'
import type { QueuedSend } from '../store/send-queue'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import { ComposerAttachmentsStrip } from '../components/ComposerAttachmentsStrip'
import {
  ComposerPickedElements,
  ComposerSendQueue,
  ComposerTargetHosts,
  readFileAsBase64,
} from '../components/ComposerParts'
import { toast } from '../ui'

export interface UseComposerControllerParams {
  conversation: Conversation | undefined
  directBotId: string
  effectiveProjectId: string
  isSplit: boolean
  focusedPane: 'primary' | 'secondary'
  primaryTab: DirectTab | undefined
  secondaryTab: DirectTab | undefined
  focusedTab: DirectTab | undefined
  currentBotTabs: DirectTab[]
  getBotTabs: (botId: string, projectId?: string) => DirectTab[]
  people: Record<string, Person>
  hosts: HostConfig[]
  activeHostId: string
  availableEngines: EngineId[]
  modelsByEngine: Record<string, ModelOption[]>
  sendQueue: QueuedSend[]
  resolveGroupModel: (bot: Person) => { engine: EngineId; model: string; thinkingLevel: ThinkingLevel }
  btwAsk: (tabId: string, prompt: string) => void
}

export function useComposerController({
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
  btwAsk,
}: UseComposerControllerParams) {
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [pickedElements, setPickedElements] = useState<Record<string, Array<PickedWebElement & { id: string }>>>({})
  const [pendingAttachments, setPendingAttachments] = useState<Record<string, MessageAttachment[]>>({})
  const [composerLightbox, setComposerLightbox] = useState<{ src: string; name: string } | null>(null)
  const [dragOverKey, setDragOverKey] = useState<string | null>(null)
  const [contextScope, setContextScope] = useState<ContextScope>('recent1')
  const [selectedContextMessageIds, setSelectedContextMessageIds] = useState<Record<string, string[]>>({})
  const [mentionOpen, setMentionOpen] = useState(false)
  const [mentionIndex, setMentionIndex] = useState(0)
  const [directMentionTabId, setDirectMentionTabId] = useState<string | null>(null)
  const [directMentionIndex, setDirectMentionIndex] = useState(0)
  const [selectedTargetHosts, setSelectedTargetHosts] = useState<Record<string, string[]>>({})
  const [pinnedArtifacts, setPinnedArtifacts] = useState<Record<string, ArtifactRef[]>>({})
  const [planModes, setPlanModes] = useState<Record<string, boolean>>({})
  const [sendWarning, setSendWarning] = useState('')

  const groupInputRef = useRef<HTMLTextAreaElement>(null)
  const directInputRefs = useRef<Record<string, HTMLTextAreaElement | null>>({})
  const inputHistoryCursorsRef = useRef<Record<string, InputHistoryCursor>>({})

  const resetInputHistory = useCallback((key: string) => {
    delete inputHistoryCursorsRef.current[key]
  }, [])

  const clearTabComposerState = useCallback((tabIds: string[]) => {
    if (!tabIds.length) return
    const idSet = new Set(tabIds)
    const omitClosed = <T,>(prev: Record<string, T>): Record<string, T> => {
      let next: Record<string, T> | null = null
      for (const id of idSet) {
        if (Object.prototype.hasOwnProperty.call(prev, id)) {
          if (!next) next = { ...prev }
          delete next[id]
        }
      }
      return next ?? prev
    }
    setDrafts(omitClosed)
    setPendingAttachments(omitClosed)
    setPickedElements(omitClosed)
    setSelectedTargetHosts(omitClosed)
    setPlanModes(omitClosed)
    for (const id of idSet) {
      delete inputHistoryCursorsRef.current[id]
      delete directInputRefs.current[id]
    }
  }, [])

  const togglePlanMode = useCallback((key: string) => {
    setPlanModes((prev) => ({ ...prev, [key]: !prev[key] }))
  }, [])

  const setPlanMode = useCallback((key: string, enabled: boolean) => {
    setPlanModes((prev) => (Boolean(prev[key]) === enabled ? prev : { ...prev, [key]: enabled }))
  }, [])

  const pinArtifactForHandoff = useCallback((groupId: string, artifact: ArtifactRef) => {
    setPinnedArtifacts((prev) => {
      const cur = prev[groupId] ?? []
      if (cur.some((a) => a.id === artifact.id)) return prev
      return { ...prev, [groupId]: [...cur, artifact] }
    })
    groupInputRef.current?.focus()
  }, [])

  const unpinArtifact = useCallback((groupId: string, artifactId: string) => {
    setPinnedArtifacts((prev) => ({
      ...prev,
      [groupId]: (prev[groupId] ?? []).filter((a) => a.id !== artifactId),
    }))
  }, [])

  const handlePinCurrentGroupArtifact = useCallback(
    (art: ArtifactRef) => {
      if (conversation?.id) pinArtifactForHandoff(conversation.id, art)
    },
    [conversation?.id, pinArtifactForHandoff],
  )

  const handleUnpinCurrentGroupArtifact = useCallback(
    (aid: string) => {
      if (conversation?.id) unpinArtifact(conversation.id, aid)
    },
    [conversation?.id, unpinArtifact],
  )

  const handlePickBrowserElement = useCallback(
    (element: PickedWebElement) => {
      if (!conversation) return
      const tab = isSplit && focusedPane === 'secondary' ? secondaryTab : primaryTab
      const key = conversation.kind === 'direct' ? (tab?.kind === 'chat' ? tab.id : null) : conversation.id
      if (!key) return
      setPickedElements((items) => ({
        ...items,
        [key]: [...(items[key] ?? []), { ...element, id: crypto.randomUUID() }],
      }))
      requestAnimationFrame(() => {
        if (conversation.kind === 'direct') directInputRefs.current[key]?.focus()
        else groupInputRef.current?.focus()
      })
    },
    [conversation, focusedPane, isSplit, primaryTab, secondaryTab],
  )

  function showAttachmentNotice(_key: string, text: string) {
    toast.warning(text, { duration: 6000 })
  }

  async function addFilesToComposer(key: string, files: File[]) {
    const store = useWorkspaceStore.getState()
    const saved: MessageAttachment[] = []
    const tooLarge: string[] = []
    const failed: string[] = []
    for (const file of files) {
      const displayName = file.name || '未命名文件'
      if (file.size > MAX_ATTACHMENT_BYTES) {
        tooLarge.push(`${displayName}（${formatAttachmentSize(file.size)}）`)
        continue
      }
      try {
        const base64 = await readFileAsBase64(file)
        const att = await store.saveAttachment({
          name: file.name || (file.type.startsWith('image/') ? `screenshot-${Date.now()}.png` : `file-${Date.now()}`),
          mimeType: file.type || 'application/octet-stream',
          base64,
        })
        saved.push(att)
      } catch {
        failed.push(displayName)
      }
    }
    const notices: string[] = []
    if (tooLarge.length) {
      notices.push(
        `拖拽或粘贴时，单个文件不能超过 ${formatAttachmentSize(MAX_ATTACHMENT_BYTES)}。如需添加，请点击附件按钮选择。已跳过：${tooLarge.join('、')}`,
      )
    }
    if (failed.length) notices.push(`读取失败：${failed.join('、')}`)
    if (notices.length) showAttachmentNotice(key, notices.join('；'))
    if (saved.length > 0) {
      setPendingAttachments((prev) => ({
        ...prev,
        [key]: [...(prev[key] ?? []), ...saved],
      }))
    }
  }

  const appendPendingAttachment = useCallback(
    (attachment: MessageAttachment) => {
      if (!conversation) return
      const tab = isSplit && focusedPane === 'secondary' ? secondaryTab : primaryTab
      const key = conversation.kind === 'direct' ? (tab?.kind === 'chat' ? tab.id : null) : conversation.id
      if (!key) return
      setPendingAttachments((prev) => ({
        ...prev,
        [key]: [...(prev[key] ?? []), attachment],
      }))
      requestAnimationFrame(() => {
        if (conversation.kind === 'direct') directInputRefs.current[key]?.focus()
        else groupInputRef.current?.focus()
      })
    },
    [conversation, focusedPane, isSplit, primaryTab, secondaryTab],
  )

  async function handlePickComposerAttachments(key: string) {
    const picked = await useWorkspaceStore.getState().pickAttachments()
    if (picked.length > 0) {
      setPendingAttachments((prev) => ({
        ...prev,
        [key]: [...(prev[key] ?? []), ...picked],
      }))
    }
  }

  function removePendingAttachment(key: string, attachmentId: string) {
    setPendingAttachments((prev) => ({
      ...prev,
      [key]: (prev[key] ?? []).filter((a) => a.id !== attachmentId),
    }))
  }

  function insertTextAtCursor(key: string, inputEl: HTMLTextAreaElement, insertText: string) {
    if (!insertText) return
    const start = inputEl.selectionStart ?? inputEl.value.length
    const end = inputEl.selectionEnd ?? start
    const nextValue = `${inputEl.value.slice(0, start)}${insertText}${inputEl.value.slice(end)}`
    const nextCursor = start + insertText.length
    setDrafts((ds) => ({ ...ds, [key]: nextValue }))
    resetInputHistory(key)
    requestAnimationFrame(() => {
      inputEl.focus()
      inputEl.setSelectionRange(nextCursor, nextCursor)
    })
  }

  function handleComposerPaste(key: string, e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const html = e.clipboardData?.getData('text/html') ?? ''
    const decoded = decodeMessageClipboardHtml(html)
    if (decoded && decoded.attachments.length > 0) {
      e.preventDefault()
      const stamp = Date.now()
      const restored = decoded.attachments.map((att, idx) => ({
        ...att,
        id: `${att.id}-paste-${stamp}-${idx}`,
      }))
      setPendingAttachments((prev) => ({
        ...prev,
        [key]: [...(prev[key] ?? []), ...restored],
      }))
      const pasteText = e.clipboardData?.getData('text/plain') || decoded.text || ''
      if (pasteText) {
        insertTextAtCursor(key, e.currentTarget, pasteText)
      }
      return
    }

    const items = Array.from(e.clipboardData?.items ?? [])
    const files = items
      .filter((it) => it.kind === 'file')
      .map((it) => it.getAsFile())
      .filter((f): f is File => Boolean(f))
    if (files.length > 0) {
      e.preventDefault()
      void addFilesToComposer(key, files)
      const plainText = e.clipboardData?.getData('text/plain') ?? ''
      if (plainText && !files.some((f) => f.name && f.name === plainText.trim())) {
        insertTextAtCursor(key, e.currentTarget, plainText)
      }
    }
  }

  function renderPendingAttachments(key: string) {
    return (
      <ComposerAttachmentsStrip
        attachments={pendingAttachments[key] ?? []}
        onRemove={(attId) => removePendingAttachment(key, attId)}
        onPreviewImage={setComposerLightbox}
      />
    )
  }

  function renderPickedElements(key: string) {
    return (
      <ComposerPickedElements
        elements={pickedElements[key]}
        onRemove={(id) =>
          setPickedElements((items) => ({ ...items, [key]: (items[key] ?? []).filter((item) => item.id !== id) }))
        }
      />
    )
  }

  function insertSkillMention(key: string, skillName: string, isGroup: boolean) {
    const current = drafts[key] ?? ''
    const next = current.replace(/@[^@\s]*$/u, `@skill:${skillName} `)
    setDrafts((ds) => ({ ...ds, [key]: next }))
    resetInputHistory(key)
    if (isGroup) {
      setMentionOpen(false)
      setMentionIndex(0)
      requestAnimationFrame(() => {
        const input = groupInputRef.current
        input?.focus()
        input?.setSelectionRange(next.length, next.length)
      })
    } else {
      setDirectMentionTabId(null)
      setDirectMentionIndex(0)
      requestAnimationFrame(() => {
        const input = directInputRefs.current[key]
        input?.focus()
        input?.setSelectionRange(next.length, next.length)
      })
    }
  }

  function attachTargetHost(key: string, hostId: string, isGroup: boolean) {
    setSelectedTargetHosts((prev) => {
      const current = prev[key] ?? []
      if (current.includes(hostId)) return prev
      return { ...prev, [key]: [...current, hostId] }
    })
    setDrafts((ds) => ({
      ...ds,
      [key]: (ds[key] ?? '').replace(/@[^@\s]*$/u, ''),
    }))
    resetInputHistory(key)
    if (isGroup) {
      setMentionOpen(false)
      setMentionIndex(0)
      requestAnimationFrame(() => groupInputRef.current?.focus())
    } else {
      setDirectMentionTabId(null)
      setDirectMentionIndex(0)
      requestAnimationFrame(() => directInputRefs.current[key]?.focus())
    }
  }

  function removeTargetHost(key: string, hostId: string) {
    setSelectedTargetHosts((prev) => {
      const next = (prev[key] ?? []).filter((id) => id !== hostId)
      if (next.length === 0) {
        const copy = { ...prev }
        delete copy[key]
        return copy
      }
      return { ...prev, [key]: next }
    })
  }

  function renderTargetHosts(key: string) {
    return (
      <ComposerTargetHosts
        hostIds={selectedTargetHosts[key]}
        hosts={hosts}
        onRemove={(hostId) => removeTargetHost(key, hostId)}
      />
    )
  }

  function editQueuedMessage(item: QueuedSend) {
    if (item.status === 'sending') return
    const key = item.input.tabId ?? item.input.conversationId
    useWorkspaceStore.getState().cancelQueuedMessage(item.id)
    if (item.input.text) {
      setDrafts((ds) => {
        const existing = ds[key] ?? ''
        const next = existing.trim() ? `${item.input.text}\n${existing}` : item.input.text
        return { ...ds, [key]: next }
      })
      resetInputHistory(key)
    }
    if (item.input.attachments?.length) {
      setPendingAttachments((prev) => {
        const existing = prev[key] ?? []
        const seen = new Set(existing.map((a) => a.id))
        const merged = [...existing, ...item.input.attachments!.filter((a) => !seen.has(a.id))]
        return { ...prev, [key]: merged }
      })
    }
    if (item.input.targetHostIds?.length) {
      setSelectedTargetHosts((prev) => {
        const existing = prev[key] ?? []
        const merged = Array.from(new Set([...existing, ...item.input.targetHostIds!]))
        return { ...prev, [key]: merged }
      })
    }
    if (!item.input.tabId && item.input.pinnedArtifacts?.length) {
      setPinnedArtifacts((prev) => {
        const existing = prev[item.input.conversationId] ?? []
        const seen = new Set(existing.map((a) => a.id))
        const merged = [...existing, ...item.input.pinnedArtifacts!.filter((a) => !seen.has(a.id))]
        return { ...prev, [item.input.conversationId]: merged }
      })
    }
    requestAnimationFrame(() => {
      const input = item.input.tabId ? directInputRefs.current[item.input.tabId] : groupInputRef.current
      if (!input) return
      input.focus()
      const pos = input.value.length
      input.setSelectionRange(pos, pos)
    })
  }

  function renderSendQueue(conversationId: string, tabId?: string) {
    const store = useWorkspaceStore.getState()
    const queue = sendQueue.filter(
      (q) =>
        q.hostId === activeHostId &&
        q.input.conversationId === conversationId &&
        q.input.tabId === tabId &&
        q.status !== 'sending',
    )
    return (
      <ComposerSendQueue
        queue={queue}
        onRetry={(id) => store.retryQueuedMessage(id)}
        onEdit={editQueuedMessage}
        onCancel={(id) => store.cancelQueuedMessage(id)}
      />
    )
  }

  function handleComposerHistoryKeyDown(
    e: ReactKeyboardEvent<HTMLTextAreaElement>,
    key: string,
    value: string,
    history: string[],
    onApply?: (nextValue: string) => void,
  ): boolean {
    if (
      e.nativeEvent.isComposing ||
      e.repeat ||
      e.shiftKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')
    ) {
      return false
    }
    const target = e.currentTarget
    const result = stepInputHistory({
      direction: e.key === 'ArrowUp' ? 'up' : 'down',
      value,
      selectionStart: target.selectionStart ?? value.length,
      selectionEnd: target.selectionEnd ?? value.length,
      history,
      cursor: inputHistoryCursorsRef.current[key],
      repeat: e.repeat,
    })
    if (!result.handled) return false
    e.preventDefault()
    if (result.nextCursor) {
      inputHistoryCursorsRef.current[key] = result.nextCursor
    } else {
      delete inputHistoryCursorsRef.current[key]
    }
    setDrafts((ds) => ({ ...ds, [key]: result.nextValue }))
    onApply?.(result.nextValue)
    requestAnimationFrame(() => {
      target.setSelectionRange(result.cursorPos, result.cursorPos)
    })
    return true
  }

  async function handleSend(tabId?: string) {
    if (!conversation) return
    const key = tabId ?? conversation.id
    const draft = (drafts[key] ?? '').trim()
    const elements = pickedElements[key] ?? []
    const text = [draft, ...elements.map((element) => formatPickedWebElement(element).replace(/@/g, '@\u200b'))]
      .filter(Boolean)
      .join('\n\n')
    const attachments = pendingAttachments[key] ?? []
    if (!text && attachments.length === 0) return
    if (conversation.kind === 'direct' && tabId && btwCommand.test(draft)) {
      if (attachments.length || elements.length || selectedTargetHosts[key]?.length) {
        setSendWarning('BTW 仅支持文字提问，请移除附件、网页元素和临时授权主机，或使用独立 BTW 输入框。')
        return
      }
      setSendWarning('')
      btwAsk(tabId, draft)
      setDrafts((ds) => ({ ...ds, [key]: '' }))
      resetInputHistory(key)
      setDirectMentionTabId(null)
      return
    }

    if (conversation.kind === 'direct' && directBotId) {
      const targetBot = people[directBotId]
      const targetTab = tabId ? getBotTabs(directBotId).find((t) => t.id === tabId) : undefined
      const effectiveModel = targetTab?.model !== undefined ? targetTab.model : targetBot?.model
      if (!effectiveModel?.trim()) {
        setSendWarning(`请先点击右下角「未选模型」为「${targetBot?.name ?? '当前 Bot'}」选择运行模型后再发送。`)
        return
      }
    } else if (conversation.kind === 'group') {
      const mentionedNames = new Set(Array.from(draft.matchAll(/@([^\s@，。！、]+)/g), (m) => m[1]))
      const targets = conversation.members
        .filter((id) => id !== 'me' && people[id] && mentionedNames.has(people[id].name))
        .map((id) => ({ bot: people[id], config: resolveGroupModel(people[id]) }))
      const invalid = targets.filter(
        ({ config }) =>
          !config.model?.trim() ||
          !availableEngines.includes(config.engine) ||
          (config.engine === 'pi' &&
            Boolean(modelsByEngine.pi?.length) &&
            !modelsByEngine.pi.some((model) => model.id === config.model)),
      )
      if (invalid.length) {
        setSendWarning(
          `请先检查被 @ Bot 的模型配置：${invalid.map(({ bot }) => bot.name).join('、')}。可在输入框右下角直接调整。`,
        )
        return
      }
      if (targets.length > 0 && contextScope === 'selected') {
        const picked = selectedContextMessageIds[conversation.id] ?? []
        if (picked.length === 0) {
          setSendWarning('请先在上方勾选要带入的聊天记录，或切换其他上下文范围。')
          return
        }
      }
    }

    const targetHostIds = (selectedTargetHosts[key] ?? []).filter((id) => hosts.some((h) => h.id === id))
    const selectedMsgIds =
      conversation.kind === 'group' && contextScope === 'selected'
        ? selectedContextMessageIds[conversation.id]
        : undefined
    setSendWarning('')
    const isPlanMode = Boolean(planModes[key])
    useWorkspaceStore.getState().enqueueMessage({
      conversationId: conversation.id,
      projectId: effectiveProjectId,
      tabId,
      text,
      scope: conversation.kind === 'group' ? contextScope : undefined,
      selectedMessageIds: selectedMsgIds?.length ? selectedMsgIds : undefined,
      pinnedArtifacts: conversation.kind === 'group' ? pinnedArtifacts[conversation.id] : undefined,
      attachments: attachments.length ? attachments : undefined,
      targetHostIds: targetHostIds.length ? targetHostIds : undefined,
      ...(isPlanMode ? { planMode: true } : {}),
    })
    if (conversation.kind === 'group') {
      setPinnedArtifacts((prev) => ({ ...prev, [conversation.id]: [] }))
      if (contextScope === 'selected') {
        setSelectedContextMessageIds((prev) => ({ ...prev, [conversation.id]: [] }))
        setContextScope('recent1')
      }
    }
    setDrafts((ds) => ({ ...ds, [key]: '' }))
    resetInputHistory(key)
    setPickedElements((items) => ({ ...items, [key]: [] }))
    setPendingAttachments((prev) => ({ ...prev, [key]: [] }))
    setMentionOpen(false)
    setMentionIndex(0)
    if (!tabId) groupInputRef.current?.focus()
  }

  function appendMention(id: string) {
    if (!conversation) return
    setDrafts((ds) => ({
      ...ds,
      [conversation.id]: (ds[conversation.id] ?? '').replace(/@[^@\s]*$/, '') + `@${people[id].name} `,
    }))
    resetInputHistory(conversation.id)
    setMentionOpen(false)
    setMentionIndex(0)
    groupInputRef.current?.focus()
  }

  function insertTextIntoComposer(text: string) {
    const trimmed = text.trim()
    if (!trimmed) return
    const targetKey =
      conversation?.kind === 'direct'
        ? (focusedTab?.id ?? currentBotTabs[0]?.id ?? '')
        : (conversation?.id ?? '')
    if (!targetKey) return
    setDrafts((ds) => {
      const existing = ds[targetKey] ?? ''
      const next = existing.trim() ? `${existing}\n\n${trimmed}` : trimmed
      return { ...ds, [targetKey]: next }
    })
    resetInputHistory(targetKey)
    requestAnimationFrame(() => {
      const input =
        conversation?.kind === 'direct' ? directInputRefs.current[targetKey] : groupInputRef.current
      if (!input) return
      input.focus()
      const pos = input.value.length
      input.setSelectionRange(pos, pos)
    })
  }

  return {
    drafts,
    setDrafts,
    pickedElements,
    pendingAttachments,
    composerLightbox,
    setComposerLightbox,
    dragOverKey,
    setDragOverKey,
    contextScope,
    setContextScope,
    selectedContextMessageIds,
    setSelectedContextMessageIds,
    mentionOpen,
    setMentionOpen,
    mentionIndex,
    setMentionIndex,
    directMentionTabId,
    setDirectMentionTabId,
    directMentionIndex,
    setDirectMentionIndex,
    selectedTargetHosts,
    pinnedArtifacts,
    planModes,
    togglePlanMode,
    setPlanMode,
    sendWarning,
    setSendWarning,
    groupInputRef,
    directInputRefs,
    resetInputHistory,
    clearTabComposerState,
    pinArtifactForHandoff,
    unpinArtifact,
    handlePinCurrentGroupArtifact,
    handleUnpinCurrentGroupArtifact,
    handlePickBrowserElement,
    addFilesToComposer,
    appendPendingAttachment,
    handlePickComposerAttachments,
    handleComposerPaste,
    insertSkillMention,
    attachTargetHost,
    handleComposerHistoryKeyDown,
    handleSend,
    appendMention,
    insertTextIntoComposer,
    renderPendingAttachments,
    renderPickedElements,
    renderTargetHosts,
    renderSendQueue,
  }
}
