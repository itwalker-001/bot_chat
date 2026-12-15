import { tabDirectory } from './bot-cwd'
import type { DirectTab, DirectTabKind, Person } from './types'

/** Inherit model preferences, never an implicit Worktree, branch or native session. */
export function newDirectTab(
  botId: string,
  projectId: string,
  kind: DirectTabKind,
  bot?: Person,
  source?: DirectTab,
  overrides?: { title?: string; cwd?: string; branch?: string },
): DirectTab {
  return {
    id: crypto.randomUUID(),
    botId,
    projectId,
    kind,
    title: overrides?.title ?? (kind === 'chat' ? 'AI 聊天' : 'CLI'),
    ...(kind === 'chat' ? {
      engine: source?.engine ?? bot?.engine ?? 'pi',
      model: source?.model ?? bot?.model ?? '',
      thinkingLevel: source?.thinkingLevel ?? bot?.thinkingLevel ?? '',
    } : {}),
    ...tabDirectory(overrides?.cwd, overrides?.branch),
  }
}
