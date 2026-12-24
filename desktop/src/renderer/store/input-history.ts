import type { Message } from '@shared/types'

export interface InputHistoryCursor {
  /** Index from the end of history: 0 is the most recent entry, -1 means not browsing history. */
  index: number
  /** Draft text captured before entering history navigation. */
  draft: string
}

export interface StepInputHistoryParams {
  direction: 'up' | 'down'
  value: string
  selectionStart: number
  selectionEnd: number
  history: string[]
  cursor?: InputHistoryCursor
  /** Ignore OS key-repeat events so holding ArrowUp/ArrowDown never rapidly cycles history. */
  repeat?: boolean
}

export interface StepInputHistoryResult {
  handled: boolean
  nextValue: string
  cursorPos: number
  nextCursor?: InputHistoryCursor
}

/**
 * Collect user-sent input history for a single isolated chat scope (a group conversation or a direct tab).
 * Returns entries ordered oldest -> newest with consecutive duplicates collapsed.
 */
export function collectChatInputHistory(
  messages: ReadonlyArray<Pick<Message, 'sender' | 'text'>>,
  queuedTexts: ReadonlyArray<string> = [],
): string[] {
  const entries: string[] = []
  const push = (raw: string) => {
    const trimmed = raw.trim()
    if (!trimmed) return
    if (entries.at(-1) === trimmed) return
    entries.push(trimmed)
  }
  for (const m of messages) {
    if (m.sender === 'me') push(m.text)
  }
  for (const text of queuedTexts) {
    push(text)
  }
  return entries
}

export function isCursorOnFirstLine(value: string, pos: number): boolean {
  return !value.slice(0, pos).includes('\n')
}

export function isCursorOnLastLine(value: string, pos: number): boolean {
  return !value.slice(pos).includes('\n')
}

export function stepInputHistory(params: StepInputHistoryParams): StepInputHistoryResult {
  const { direction, value, selectionStart, selectionEnd, history, cursor, repeat } = params
  if (repeat || selectionStart !== selectionEnd || history.length === 0) {
    return { handled: false, nextValue: value, cursorPos: selectionStart, nextCursor: cursor }
  }

  const currentIndex = cursor?.index ?? -1

  if (direction === 'up') {
    if (!isCursorOnFirstLine(value, selectionStart)) {
      return { handled: false, nextValue: value, cursorPos: selectionStart, nextCursor: cursor }
    }
    const nextIndex = Math.min(currentIndex + 1, history.length - 1)
    const draft = currentIndex === -1 ? value : (cursor?.draft ?? '')
    const nextValue = history[history.length - 1 - nextIndex]
    const cursorPos = nextValue.includes('\n') ? 0 : nextValue.length
    return {
      handled: true,
      nextValue,
      cursorPos,
      nextCursor: { index: nextIndex, draft },
    }
  }

  // direction === 'down'
  if (currentIndex === -1 || !isCursorOnLastLine(value, selectionStart)) {
    return { handled: false, nextValue: value, cursorPos: selectionStart, nextCursor: cursor }
  }

  if (currentIndex === 0) {
    const nextValue = cursor?.draft ?? ''
    return {
      handled: true,
      nextValue,
      cursorPos: nextValue.length,
      nextCursor: undefined,
    }
  }

  const nextIndex = currentIndex - 1
  const nextValue = history[history.length - 1 - nextIndex]
  return {
    handled: true,
    nextValue,
    cursorPos: nextValue.length,
    nextCursor: { index: nextIndex, draft: cursor?.draft ?? '' },
  }
}
