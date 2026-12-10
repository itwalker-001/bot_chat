/**
 * Direct (private chat) -> Group bounded context handoff.
 *
 * The group envelope is posted into a group conversation, so anything we pull
 * from the bot's private chats can end up being quoted back to the whole room.
 * Only the bot's own progress is eligible here: user-authored private messages
 * and tabs that belong to another group's handoff never leave their session.
 */

export interface DirectProgressItem {
  senderName: string
  time: string
  tabTitle?: string
  text: string
}

export interface DirectProgressSource {
  sender: string
  time: string
  text: string
  tabId?: string
}

export interface DirectProgressTabInfo {
  title?: string
  /** Source group of a group->direct handoff tab, when this tab was opened from a group message. */
  handoffGroupId?: string
}

export interface SelectGroupDirectProgressInput {
  messages: readonly DirectProgressSource[]
  botId: string
  botName: string
  /** Group that is currently being answered. */
  groupId: string
  tabById: ReadonlyMap<string, DirectProgressTabInfo>
  limit: number
  maxChars?: number
}

export interface SelectGroupDirectProgressResult {
  items: DirectProgressItem[]
  skippedUserAuthored: number
  skippedForeignGroup: number
}

const DEFAULT_MAX_CHARS = 320

export function selectGroupDirectProgress(
  input: SelectGroupDirectProgressInput,
): SelectGroupDirectProgressResult {
  const maxChars =
    Number.isFinite(input.maxChars) && (input.maxChars as number) > 0
      ? Math.floor(input.maxChars as number)
      : DEFAULT_MAX_CHARS
  const limit = Number.isFinite(input.limit) && input.limit > 0 ? Math.floor(input.limit) : 0
  const items: DirectProgressItem[] = []
  let skippedUserAuthored = 0
  let skippedForeignGroup = 0
  if (limit === 0) return { items, skippedUserAuthored, skippedForeignGroup }

  for (const message of input.messages) {
    // Progress means what the Bot itself did in private, never what the user typed there.
    if (message.sender !== input.botId) {
      skippedUserAuthored += 1
      continue
    }
    const tab = message.tabId ? input.tabById.get(message.tabId) : undefined
    if (tab?.handoffGroupId && tab.handoffGroupId !== input.groupId) {
      skippedForeignGroup += 1
      continue
    }
    const text = message.text.replace(/\s+/g, ' ').trim().slice(0, maxChars)
    if (!text) continue
    items.push({
      senderName: input.botName,
      time: message.time,
      tabTitle: tab?.title,
      text,
    })
  }

  return {
    items: items.slice(-limit),
    skippedUserAuthored,
    skippedForeignGroup,
  }
}
