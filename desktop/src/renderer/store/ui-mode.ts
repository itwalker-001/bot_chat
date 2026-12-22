import {
  DEFAULT_PROJECT_ID,
  defaultTabId,
  directConvId,
  projectAssistantId,
  type DirectTab,
  type Project,
} from '@shared/types'

export type UiMode = 'simple' | 'bot'

export const UI_MODE_STORAGE_KEY = 'bot-chat:ui-mode'

export function readInitialUiMode(storage?: Pick<Storage, 'getItem'>): UiMode {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined)
    const raw = store?.getItem(UI_MODE_STORAGE_KEY)
    return raw === 'simple' ? 'simple' : 'bot'
  } catch {
    return 'bot'
  }
}

export function persistUiMode(mode: UiMode, storage?: Pick<Storage, 'setItem'>): void {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined)
    store?.setItem(UI_MODE_STORAGE_KEY, mode)
  } catch {
    // ignore storage errors
  }
}

/**
 * Filter DirectTabs for Simple Mode: strictly scoped to the project's built-in
 * Project Assistant (`pa-${projectId}`), including both AI chat and CLI terminal tabs.
 * Tabs of other normal bots are NEVER shown in Simple Mode.
 */
export function filterSimpleModeTabs({
  directTabs,
  projectId,
  query = '',
}: {
  directTabs: DirectTab[]
  projectId: string
  query?: string
}): DirectTab[] {
  const paId = projectAssistantId(projectId)
  const scoped = directTabs.filter(
    (t) => t.botId === paId && (t.projectId ?? DEFAULT_PROJECT_ID) === projectId,
  )
  const q = query.trim().toLowerCase()
  if (!q) return scoped
  return scoped.filter(
    (t) =>
      t.title.toLowerCase().includes(q) ||
      (t.branch ?? '').toLowerCase().includes(q) ||
      (t.cwd ?? '').toLowerCase().includes(q),
  )
}

/**
 * Resolve the target (projectId, botId, conversationId, tabId) when entering
 * Simple Mode or switching projects in Simple Mode. Always lands on `pa-${projectId}`.
 */
export function resolveSimpleModeTarget({
  projects,
  activeProjectId,
  directTabs,
}: {
  projects: Project[]
  activeProjectId: string | undefined
  directTabs: DirectTab[]
}): {
  projectId: string
  botId: string
  conversationId: string
  tabId: string
} | null {
  const targetProject =
    projects.find((p) => p.id === activeProjectId) ??
    projects.find((p) => p.kind === 'project') ??
    projects[0]
  if (!targetProject) return null

  const botId = projectAssistantId(targetProject.id)
  const tabs = filterSimpleModeTabs({ directTabs, projectId: targetProject.id })
  const tabId = tabs[0]?.id ?? defaultTabId(botId, targetProject.id)
  return {
    projectId: targetProject.id,
    botId,
    conversationId: directConvId(targetProject.id, botId),
    tabId,
  }
}
