import crypto from 'crypto'
import type Database from 'better-sqlite3'
import type { FavoriteMessage, MessageAttachment } from '../../../shared/types'

function parseJson<T>(raw: unknown): T | undefined {
  if (typeof raw !== 'string' || !raw) return undefined
  try {
    return JSON.parse(raw) as T
  } catch {
    return undefined
  }
}

export interface ToggleFavoriteInput {
  projectId: string
  botId: string
  conversationId: string
  tabId?: string
  messageId: string
  sender: string
  senderName: string
  text: string
  attachments?: MessageAttachment[]
}

function rowToFavorite(row: Record<string, unknown>): FavoriteMessage {
  const attachments = parseJson<MessageAttachment[]>(row.attachments_json)
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    botId: String(row.bot_id),
    conversationId: String(row.conversation_id),
    ...(row.tab_id ? { tabId: String(row.tab_id) } : {}),
    messageId: String(row.message_id),
    sender: String(row.sender),
    senderName: String(row.sender_name ?? ''),
    text: String(row.text ?? ''),
    ...(attachments?.length ? { attachments } : {}),
    createdAt: Number(row.created_at ?? 0),
  }
}

export function listFavorites(db: Database.Database): FavoriteMessage[] {
  const rows = db
    .prepare('SELECT * FROM favorite_messages ORDER BY created_at DESC')
    .all() as Record<string, unknown>[]
  return rows.map(rowToFavorite)
}

export function toggleFavorite(
  db: Database.Database,
  input: ToggleFavoriteInput,
): { favorited: boolean; item?: FavoriteMessage; favorites: FavoriteMessage[] } {
  const existing = db
    .prepare('SELECT id FROM favorite_messages WHERE message_id = ?')
    .get(input.messageId) as { id: string } | undefined

  if (existing) {
    db.prepare('DELETE FROM favorite_messages WHERE id = ?').run(existing.id)
    return { favorited: false, favorites: listFavorites(db) }
  }

  const id = `fav-${crypto.randomUUID().slice(0, 12)}`
  const createdAt = Date.now()
  const cleanAttachments = input.attachments?.map((a) => ({
    ...a,
    ...(a.previewDataUrl?.startsWith('data:') ? { previewDataUrl: undefined } : {}),
  }))
  db.prepare(`
    INSERT INTO favorite_messages(
      id, project_id, bot_id, conversation_id, tab_id, message_id,
      sender, sender_name, text, attachments_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    input.projectId,
    input.botId,
    input.conversationId,
    input.tabId ?? null,
    input.messageId,
    input.sender,
    input.senderName,
    input.text,
    cleanAttachments?.length ? JSON.stringify(cleanAttachments) : null,
    createdAt,
  )

  const item: FavoriteMessage = {
    id,
    projectId: input.projectId,
    botId: input.botId,
    conversationId: input.conversationId,
    ...(input.tabId ? { tabId: input.tabId } : {}),
    messageId: input.messageId,
    sender: input.sender,
    senderName: input.senderName,
    text: input.text,
    ...(cleanAttachments?.length ? { attachments: cleanAttachments } : {}),
    createdAt,
  }
  return { favorited: true, item, favorites: listFavorites(db) }
}

export function removeFavorite(
  db: Database.Database,
  favoriteId: string,
): { favorites: FavoriteMessage[] } {
  db.prepare('DELETE FROM favorite_messages WHERE id = ?').run(favoriteId)
  return { favorites: listFavorites(db) }
}
