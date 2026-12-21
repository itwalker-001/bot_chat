import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import {
  defaultTabId,
  directConvId,
  directPaneKey,
  groupHandoffTabId,
  type BotPaneState,
  type Conversation,
  type DirectTab,
  type DirectTabKind,
  type GroupHandoff,
  type HostConfig,
  type Message,
  type Person,
  type RoutePreview,
} from '@shared/types'
import { tabDirectory } from '@shared/bot-cwd'
import { newDirectTab } from '@shared/new-direct-tab'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import { confirmAction } from '../ui'

export interface UseDirectTabsParams {
  conversation: Conversation | undefined
  directBotId: string
  effectiveProjectId: string
  selectedConversationId: string
  activeProjectId: string
  projectExecHost: HostConfig
  people: Record<string, Person>
  paneState: Record<string, BotPaneState>
  currentBotTabs: DirectTab[]
  primaryTab: DirectTab | undefined
  secondaryTab: DirectTab | undefined
  isSplit: boolean
  streamingTabIds: Set<string>
  focusedPane: 'primary' | 'secondary'
  setFocusedPane: Dispatch<SetStateAction<'primary' | 'secondary'>>
  getBotTabs: (botId: string, projId?: string) => DirectTab[]
  clearTabComposerState: (tabIds: string[]) => void
  onCleanupScrollRefs?: (tabIds: string[]) => void
  onSelectConversation: (id: string) => void
  onCloseDirectModal: () => void
}

export function useDirectTabs({
  conversation,
  directBotId,
  effectiveProjectId,
  selectedConversationId,
  activeProjectId,
  projectExecHost,
  people,
  paneState,
  currentBotTabs,
  primaryTab,
  secondaryTab,
  isSplit,
  streamingTabIds,
  focusedPane,
  setFocusedPane,
  getBotTabs,
  clearTabComposerState,
  onCleanupScrollRefs,
  onSelectConversation,
  onCloseDirectModal,
}: UseDirectTabsParams) {
  const [sessionHistoryOpen, setSessionHistoryOpen] = useState(false)
  const [editingTabId, setEditingTabId] = useState<string | null>(null)
  const [editingTabTitle, setEditingTabTitle] = useState('')
  const [tabMenu, setTabMenu] = useState<{ botId: string; tabId: string; x: number; y: number } | null>(null)
  const tabMenuRef = useRef<HTMLDivElement | null>(null)
  const [directoryPicker, setDirectoryPicker] = useState<{ tab: DirectTab; cwd: string; host: HostConfig } | null>(null)

  useEffect(() => {
    setSessionHistoryOpen(false)
  }, [selectedConversationId, activeProjectId])

  useEffect(() => {
    if (!tabMenu) return
    const onPointerDown = (e: MouseEvent) => {
      if (tabMenuRef.current && !tabMenuRef.current.contains(e.target as Node)) setTabMenu(null)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTabMenu(null)
    }
    const closeMenu = () => setTabMenu(null)
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', closeMenu)
    window.addEventListener('blur', closeMenu)
    document.addEventListener('scroll', closeMenu, true)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', closeMenu)
      window.removeEventListener('blur', closeMenu)
      document.removeEventListener('scroll', closeMenu, true)
    }
  }, [tabMenu])

  async function setTabDirectory(tab: DirectTab, cwd?: string, branch?: string) {
    const store = useWorkspaceStore.getState()
    const latest = store.directTabs.find((t) => t.id === tab.id)
    if (!latest && tab.id !== defaultTabId(tab.botId, tab.projectId ?? effectiveProjectId)) return
    await store.upsertTab({ ...(latest ?? tab), ...tabDirectory(cwd, branch) })
  }

  async function pickTabDirectory(tab: DirectTab, cwd: string) {
    if (projectExecHost.kind === 'remote') {
      setDirectoryPicker({ tab, cwd, host: projectExecHost })
      return
    }
    const selected = await useWorkspaceStore.getState().pickDataDir()
    if (selected) await setTabDirectory(tab, selected)
  }

  async function openNewTab(
    botId: string,
    kind: DirectTabKind,
    targetPane?: 'primary' | 'secondary',
    overrides?: { title?: string; cwd?: string; branch?: string },
  ): Promise<string> {
    const store = useWorkspaceStore.getState()
    const existing = getBotTabs(botId, effectiveProjectId)
    const pKey = directPaneKey(effectiveProjectId, botId)
    const sourceTab =
      (botId === directBotId ? (isSplit && focusedPane === 'secondary' ? secondaryTab : primaryTab) : undefined) ??
      existing[0]
    const newTab = newDirectTab(botId, effectiveProjectId, kind, people[botId], sourceTab, overrides)
    await store.upsertTab(newTab)
    const pane = targetPane ?? (isSplit ? focusedPane : 'primary')
    const cur = useWorkspaceStore.getState().paneState[pKey] ?? {
      activeTabId: defaultTabId(botId, effectiveProjectId),
      splitTabId: null,
    }
    await store.updatePaneState(
      pKey,
      pane === 'secondary'
        ? { ...cur, splitTabId: newTab.id }
        : { ...cur, activeTabId: newTab.id, splitTabId: targetPane === 'primary' ? null : cur.splitTabId },
    )
    if (pane === 'secondary') setFocusedPane('secondary')
    return newTab.id
  }

  async function selectTab(botId: string, tabId: string) {
    const pKey = directPaneKey(effectiveProjectId, botId)
    const cur = paneState[pKey] ?? {
      activeTabId: primaryTab?.id ?? defaultTabId(botId, effectiveProjectId),
      splitTabId: null,
    }
    if (cur.splitTabId && cur.splitTabId === tabId) {
      setFocusedPane('secondary')
      return
    }
    if (cur.activeTabId === tabId) {
      setFocusedPane('primary')
      return
    }
    const next =
      cur.splitTabId && focusedPane === 'secondary' ? { ...cur, splitTabId: tabId } : { ...cur, activeTabId: tabId }
    await useWorkspaceStore.getState().updatePaneState(pKey, next)
  }

  async function handleCloseTab(botId: string, tabId: string) {
    const visibleTabs = getBotTabs(botId, effectiveProjectId)
    if (visibleTabs.length <= 1) return
    const pKey = directPaneKey(effectiveProjectId, botId)
    const remaining = visibleTabs.filter((t) => t.id !== tabId)
    const cur = paneState[pKey] ?? { activeTabId: remaining[0].id, splitTabId: null }
    let nextActive =
      cur.activeTabId === tabId
        ? cur.splitTabId && cur.splitTabId !== tabId
          ? cur.splitTabId
          : remaining[0].id
        : cur.activeTabId
    let nextSplit = cur.splitTabId === tabId || cur.splitTabId === nextActive ? null : cur.splitTabId
    if (nextSplit && !remaining.some((t) => t.id === nextSplit)) nextSplit = null
    if (!remaining.some((t) => t.id === nextActive)) nextActive = remaining[0].id
    if (!nextSplit) setFocusedPane('primary')
    clearTabComposerState([tabId])
    onCleanupScrollRefs?.([tabId])
    await useWorkspaceStore.getState().closeTab(botId, tabId, pKey, { activeTabId: nextActive, splitTabId: nextSplit })
  }

  async function handleCloseTabBatch(botId: string, tabId: string, mode: 'left' | 'right' | 'others') {
    const visibleTabs = getBotTabs(botId, effectiveProjectId)
    const index = visibleTabs.findIndex((t) => t.id === tabId)
    if (index < 0) return
    const closing =
      mode === 'left'
        ? visibleTabs.slice(0, index)
        : mode === 'right'
          ? visibleTabs.slice(index + 1)
          : visibleTabs.filter((t) => t.id !== tabId)
    if (!closing.length) return
    const closingIds = closing.map((t) => t.id)
    const closingSet = new Set(closingIds)
    const remaining = visibleTabs.filter((t) => !closingSet.has(t.id))
    if (!remaining.length) return
    const busyCount = closingIds.filter((id) => streamingTabIds.has(id)).length
    if (busyCount > 0) {
      const ok = await confirmAction({
        title: '关闭正在生成的标签页',
        description: `有 ${busyCount} 个标签页正在生成回复，确定要关闭吗？`,
        confirmLabel: '确认关闭',
        confirmTone: 'danger',
      })
      if (!ok) return
    }
    const pKey = directPaneKey(effectiveProjectId, botId)
    const cur = paneState[pKey] ?? { activeTabId: remaining[0].id, splitTabId: null }
    const nextActive = remaining.some((t) => t.id === cur.activeTabId) ? cur.activeTabId : tabId
    const nextSplit =
      cur.splitTabId && cur.splitTabId !== nextActive && remaining.some((t) => t.id === cur.splitTabId)
        ? cur.splitTabId
        : null
    if (!nextSplit) setFocusedPane('primary')
    clearTabComposerState(closingIds)
    onCleanupScrollRefs?.(closingIds)
    await useWorkspaceStore
      .getState()
      .closeTabs(botId, closingIds, pKey, { activeTabId: nextActive, splitTabId: nextSplit })
  }

  async function toggleSplit(botId: string) {
    const pKey = directPaneKey(effectiveProjectId, botId)
    const store = useWorkspaceStore.getState()
    if (isSplit) {
      await store.updatePaneState(pKey, {
        activeTabId: primaryTab?.id ?? defaultTabId(botId, effectiveProjectId),
        splitTabId: null,
      })
      setFocusedPane('primary')
      return
    }
    const other = currentBotTabs.find((t) => t.id !== primaryTab?.id)
    if (other) {
      await store.updatePaneState(pKey, {
        activeTabId: primaryTab?.id ?? defaultTabId(botId, effectiveProjectId),
        splitTabId: other.id,
      })
      setFocusedPane('secondary')
    } else {
      await openNewTab(botId, 'chat', 'secondary')
    }
  }

  async function commitRenameTab() {
    if (!editingTabId || !directBotId) {
      setEditingTabId(null)
      return
    }
    const nextTitle = editingTabTitle.trim()
    const target = currentBotTabs.find((t) => t.id === editingTabId)
    if (nextTitle && target) {
      await useWorkspaceStore.getState().upsertTab({ ...target, title: nextTitle })
    }
    setEditingTabId(null)
  }

  async function openHandoffTab(route: RoutePreview, msg: Message, replyMsg?: Message) {
    if (!conversation) return
    const bot = people[route.botId]
    if (!bot) return
    const store = useWorkspaceStore.getState()
    const pKey = directPaneKey(effectiveProjectId, route.botId)
    // A group message and target Bot identify one handoff session; never reuse another message's session.
    const tabId = groupHandoffTabId(conversation.id, msg.id, route.botId)
    const replyText = replyMsg?.text?.trim() ? replyMsg.text : undefined
    const handoff: GroupHandoff = {
      sourceGroupId: conversation.id,
      sourceGroupName: conversation.name,
      scope: route.scope ?? 'sinceLast',
      triggerText: msg.text,
      triggerTime: msg.time,
      items: route.contextItems ?? [],
      artifacts: route.artifacts ?? [],
      replyMessageId: replyText ? replyMsg?.id : undefined,
      replyText,
      replyTime: replyText ? replyMsg?.time : undefined,
    }
    const existingTab = useWorkspaceStore.getState().directTabs.find((tab) => tab.id === tabId)
    if (!existingTab) {
      // A closed handoff may still have messages in session history. Restore it instead of overwriting it.
      const restored = await store.restoreSession(route.botId, tabId, pKey)
      if (!restored) {
        await store.upsertTab({
          id: tabId,
          botId: route.botId,
          projectId: effectiveProjectId,
          title: `群接续 · ${conversation.name}`,
          kind: 'chat',
          handoff,
        })
      } else if (handoff.replyText) {
        const restoredTab = useWorkspaceStore.getState().directTabs.find((tab) => tab.id === tabId)
        if (
          restoredTab &&
          (restoredTab.handoff?.replyMessageId !== handoff.replyMessageId ||
            restoredTab.handoff?.replyText !== handoff.replyText)
        ) {
          await store.upsertTab({ ...restoredTab, handoff })
        }
      }
    } else if (
      handoff.replyText &&
      (existingTab.handoff?.replyMessageId !== handoff.replyMessageId ||
        existingTab.handoff?.replyText !== handoff.replyText)
    ) {
      await store.upsertTab({ ...existingTab, handoff })
    }
    await store.updatePaneState(pKey, { activeTabId: tabId, splitTabId: null })
    onSelectConversation(directConvId(effectiveProjectId, route.botId))
  }

  async function startDirect(botId: string) {
    onCloseDirectModal()
    const tabId = await openNewTab(botId, 'chat', 'primary')
    // Select the newly created session, not the Bot's previously active chat.
    if (tabId) onSelectConversation(directConvId(effectiveProjectId, botId))
  }

  return {
    sessionHistoryOpen,
    setSessionHistoryOpen,
    editingTabId,
    setEditingTabId,
    editingTabTitle,
    setEditingTabTitle,
    tabMenu,
    setTabMenu,
    tabMenuRef,
    directoryPicker,
    setDirectoryPicker,
    setTabDirectory,
    pickTabDirectory,
    openNewTab,
    selectTab,
    handleCloseTab,
    handleCloseTabBatch,
    toggleSplit,
    commitRenameTab,
    openHandoffTab,
    startDirect,
  }
}
