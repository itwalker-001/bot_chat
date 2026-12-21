import {
  DEFAULT_PROJECT_ID,
  defaultTabId,
  messageBucketKey,
  type BotPaneState,
  type DirectTab,
  type FavoriteMessage,
} from '@shared/types'
import type { SessionHistoryItem, ToggleFavoriteMessageInput } from '@shared/ipc'
import {
  mergeRestoredMessagesToBucket,
  prependOlderMessagesToBucket,
  removeTabBucket,
} from '../message-buckets'
import { omitKeys, pickBucketState, type WorkspaceSlice } from './types'

export interface TabsSessionsSlice {
  directTabs: DirectTab[]
  paneState: Record<string, BotPaneState>
  favorites: FavoriteMessage[]
  hasMoreMessages: Record<string, boolean>
  loadingOlderMessages: Record<string, boolean>

  upsertTab(tab: DirectTab): Promise<void>
  reorderTabs(projectId: string, botId: string, tabIds: string[]): Promise<void>
  closeTab(botId: string, tabId: string, paneKey: string, nextPane: BotPaneState): Promise<void>
  closeTabs(botId: string, tabIds: string[], paneKey: string, nextPane: BotPaneState): Promise<void>
  listSessionHistory(projectId: string, botId: string, query?: string): Promise<SessionHistoryItem[]>
  restoreSession(botId: string, tabId: string, paneKey: string): Promise<boolean>
  deleteSession(botId: string, tabId: string): Promise<void>
  loadOlderMessages(input: {
    conversationId: string
    tabId?: string
    defaultTabId?: string
    beforeMessageId: string
  }): Promise<number>
  updatePaneState(paneKey: string, pane: BotPaneState): Promise<void>
  toggleFavorite(input: ToggleFavoriteMessageInput): Promise<boolean>
  removeFavorite(favoriteId: string): Promise<void>
}

export const createTabsSessionsSlice: WorkspaceSlice<TabsSessionsSlice> = (set, get) => ({
  directTabs: [],
  paneState: {},
  favorites: [],
  hasMoreMessages: {},
  loadingOlderMessages: {},

  async upsertTab(tab) {
    const savedTab = await window.desktopApi.workspace.upsertTab(tab)
    const projId = savedTab.projectId ?? get().activeProjectId
    const defId = defaultTabId(savedTab.botId, projId)
    set((s) => {
      const exists = s.directTabs.some((t) => t.id === savedTab.id)
      const hasDefault =
        savedTab.id === defId ||
        s.directTabs.some((t) => t.botId === savedTab.botId && (t.projectId ?? DEFAULT_PROJECT_ID) === projId)
      const bot = s.people[savedTab.botId]
      const base = hasDefault
        ? s.directTabs
        : [
            ...s.directTabs,
            {
              id: defId,
              botId: savedTab.botId,
              projectId: projId,
              title: '主聊天',
              kind: 'chat' as const,
              engine: bot?.engine ?? 'pi',
              model: bot?.model ?? '',
              thinkingLevel: bot?.thinkingLevel ?? '',
            },
          ]
      return {
        directTabs: exists ? base.map((t) => (t.id === savedTab.id ? savedTab : t)) : [...base, savedTab],
      }
    })
  },

  async reorderTabs(projectId, botId, tabIds) {
    const projId = projectId || DEFAULT_PROJECT_ID
    const matches = (t: DirectTab) => t.botId === botId && (t.projectId ?? DEFAULT_PROJECT_ID) === projId
    const reorderSlice = (allTabs: DirectTab[], desiredIds: string[]) => {
      const scoped = allTabs.filter(matches)
      const byId = new Map(scoped.map((t) => [t.id, t]))
      const ordered: DirectTab[] = []
      const seen = new Set<string>()
      for (const id of desiredIds) {
        const tab = byId.get(id)
        if (tab && !seen.has(id)) {
          ordered.push(tab)
          seen.add(id)
        }
      }
      for (const tab of scoped) {
        if (!seen.has(tab.id)) ordered.push(tab)
      }
      let cursor = 0
      const nextTabs = allTabs.map((t) => (matches(t) ? ordered[cursor++] : t))
      return { nextTabs, orderedIds: ordered.map((t) => t.id) }
    }

    const prevScopedIds = get().directTabs.filter(matches).map((t) => t.id)
    const { nextTabs, orderedIds } = reorderSlice(get().directTabs, tabIds)
    if (orderedIds.length <= 1) return
    set({ directTabs: nextTabs })
    try {
      await window.desktopApi.workspace.reorderTabs(projId, botId, orderedIds)
    } catch (err) {
      set((s) => ({ directTabs: reorderSlice(s.directTabs, prevScopedIds).nextTabs }))
      throw err
    }
  },

  async closeTab(botId, tabId, paneKey, nextPane) {
    await Promise.all([
      window.desktopApi.workspace.closeTab(botId, tabId),
      window.desktopApi.workspace.updatePaneState(paneKey, nextPane),
    ])
    const bucket = messageBucketKey('', tabId)
    set((s) => ({
      directTabs: s.directTabs.filter((t) => t.id !== tabId),
      ...removeTabBucket(pickBucketState(s), tabId),
      hasMoreMessages: omitKeys(s.hasMoreMessages, [bucket]),
      loadingOlderMessages: omitKeys(s.loadingOlderMessages, [bucket]),
      contextUsageByTab: omitKeys(s.contextUsageByTab, [tabId]),
      remoteProxyBySession: Object.fromEntries(
        Object.entries(s.remoteProxyBySession).filter(([, status]) => status.tabId !== tabId),
      ),
      paneState: { ...s.paneState, [paneKey]: nextPane },
    }))
  },

  async closeTabs(botId, tabIds, paneKey, nextPane) {
    if (!tabIds.length) return
    // Close sequentially so a failure leaves local state consistent with what was persisted.
    const closedIds: string[] = []
    let firstError: unknown = null
    for (const tabId of tabIds) {
      try {
        await window.desktopApi.workspace.closeTab(botId, tabId)
        closedIds.push(tabId)
      } catch (err) {
        firstError ??= err
      }
    }
    const closing = new Set(closedIds)
    if (closedIds.length) {
      // Only persist the new pane layout if at least one tab actually closed.
      const stillOpen = tabIds.length !== closedIds.length
      const pane = stillOpen ? get().paneState[paneKey] ?? nextPane : nextPane
      await window.desktopApi.workspace.updatePaneState(paneKey, pane)
      set((s) => {
        let buckets = pickBucketState(s)
        const closedBuckets: string[] = []
        for (const tabId of closedIds) {
          buckets = removeTabBucket(buckets, tabId)
          closedBuckets.push(messageBucketKey('', tabId))
        }
        return {
          directTabs: s.directTabs.filter((t) => !closing.has(t.id)),
          hasMoreMessages: omitKeys(s.hasMoreMessages, closedBuckets),
          loadingOlderMessages: omitKeys(s.loadingOlderMessages, closedBuckets),
          contextUsageByTab: omitKeys(s.contextUsageByTab, closedIds),
          remoteProxyBySession: Object.fromEntries(
            Object.entries(s.remoteProxyBySession).filter(([, status]) => !closing.has(status.tabId)),
          ),
          ...buckets,
          paneState: { ...s.paneState, [paneKey]: pane },
        }
      })
    }
    if (firstError) throw firstError
  },

  async listSessionHistory(projectId, botId, query) {
    return window.desktopApi.workspace.listSessionHistory({ projectId, botId, query })
  },

  async restoreSession(botId, tabId, paneKey) {
    const res = await window.desktopApi.workspace.restoreSession(botId, tabId)
    if (!res) return false
    const currentPane = get().paneState[paneKey]
    const nextPane: BotPaneState = {
      activeTabId: res.tab.id,
      splitTabId: currentPane?.splitTabId === res.tab.id ? null : (currentPane?.splitTabId ?? null),
    }
    await window.desktopApi.workspace.updatePaneState(paneKey, nextPane)
    set((s) => {
      const hasTab = s.directTabs.some((t) => t.id === res.tab.id)
      const bucket = messageBucketKey('', res.tab.id)
      return {
        directTabs: hasTab ? s.directTabs.map((t) => (t.id === res.tab.id ? res.tab : t)) : [...s.directTabs, res.tab],
        ...mergeRestoredMessagesToBucket(pickBucketState(s), bucket, res.messages),
        hasMoreMessages: { ...s.hasMoreMessages, [bucket]: Boolean(res.hasMore) },
        paneState: { ...s.paneState, [paneKey]: nextPane },
      }
    })
    return true
  },

  async loadOlderMessages(input) {
    const bucket = messageBucketKey(input.conversationId, input.tabId)
    const state = get()
    if (state.loadingOlderMessages[bucket]) return 0
    if (state.hasMoreMessages[bucket] === false) return 0
    set((s) => ({
      loadingOlderMessages: { ...s.loadingOlderMessages, [bucket]: true },
    }))
    try {
      const res = await window.desktopApi.workspace.loadOlderMessages(input)
      let addedCount = 0
      set((s) => {
        const { next, addedCount: added } = prependOlderMessagesToBucket(pickBucketState(s), bucket, res.messages)
        addedCount = added
        return {
          ...next,
          hasMoreMessages: { ...s.hasMoreMessages, [bucket]: res.hasMore },
          loadingOlderMessages: { ...s.loadingOlderMessages, [bucket]: false },
        }
      })
      return addedCount
    } catch {
      set((s) => ({
        loadingOlderMessages: { ...s.loadingOlderMessages, [bucket]: false },
      }))
      return 0
    }
  },

  async deleteSession(botId, tabId) {
    await window.desktopApi.workspace.deleteSession(botId, tabId)
    const bucket = messageBucketKey('', tabId)
    set((s) => ({
      directTabs: s.directTabs.filter((t) => t.id !== tabId),
      ...removeTabBucket(pickBucketState(s), tabId),
      hasMoreMessages: omitKeys(s.hasMoreMessages, [bucket]),
      loadingOlderMessages: omitKeys(s.loadingOlderMessages, [bucket]),
      contextUsageByTab: omitKeys(s.contextUsageByTab, [tabId]),
      remoteProxyBySession: Object.fromEntries(
        Object.entries(s.remoteProxyBySession).filter(([, status]) => status.tabId !== tabId),
      ),
    }))
  },

  async updatePaneState(paneKey, pane) {
    set((s) => ({ paneState: { ...s.paneState, [paneKey]: pane } }))
    await window.desktopApi.workspace.updatePaneState(paneKey, pane)
  },

  async toggleFavorite(input) {
    const res = await window.desktopApi.workspace.toggleFavorite(input)
    set({ favorites: res.favorites })
    return res.favorited
  },

  async removeFavorite(favoriteId) {
    const res = await window.desktopApi.workspace.removeFavorite(favoriteId)
    set({ favorites: res.favorites })
  },
})
