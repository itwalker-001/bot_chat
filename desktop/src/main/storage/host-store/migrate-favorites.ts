import fs from 'fs'
import path from 'path'
import type Database from 'better-sqlite3'
import { GENERAL_PROJECT_ID, type HostConfig, type MessageAttachment } from '../../../shared/types'
import type { BotFileStore } from '../file-store'

export interface MigrateFavoritesResult {
  migrated: number
  skipped: number
}

function sanitizeFileStem(raw: string): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56)
  return cleaned || 'favorite'
}

function deriveTitle(content: string): string {
  const headingMatch = content.match(/^\s*#\s+(.+)$/m)
  if (headingMatch) {
    const cleaned = headingMatch[1]
      .replace(/\s+#+\s*$/, '')
      .replace(/[`*_~]/g, '')
      .trim()
      .slice(0, 48)
    if (cleaned) return cleaned
  }
  const firstLine = content
    .split(/\r?\n/)
    .map((line) => line.replace(/^[#>*\-\s`]+/, '').trim())
    .find(Boolean)
  return (firstLine || '收藏消息').slice(0, 48)
}

function deriveSummary(content: string): string {
  return content
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140)
}

function parseAttachments(raw: unknown): MessageAttachment[] {
  if (typeof raw !== 'string' || !raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as MessageAttachment[]) : []
  } catch {
    return []
  }
}

function toIsoTimestamp(raw: unknown, fallbackIso: string): string {
  const num = Number(raw)
  if (Number.isFinite(num) && num > 0) {
    const d = new Date(num)
    if (!Number.isNaN(d.getTime())) return d.toISOString()
  }
  if (typeof raw === 'string' && raw.trim()) {
    const d = new Date(raw)
    if (!Number.isNaN(d.getTime())) return d.toISOString()
  }
  return fallbackIso
}

function isSafeSegment(seg: string): boolean {
  return Boolean(seg) && !seg.includes('..') && !seg.includes('/') && !seg.includes('\\')
}

/**
 * One-time migration from legacy `favorite_messages` rows into file-backed `artifacts`.
 *
 * - Migrated entries use `share_scope = 'project'` so they remain immediately visible
 *   across both Bot mode and Simple/Chat mode (matching the old project-wide visibility).
 * - Preserves `message_id` and `tab_id` when the original message still exists so
 *   "locate original message" continues to work; falls back safely when the original
 *   message or conversation has been deleted.
 * - Leaves `favorite_messages` intact as a read-only backup table.
 */
export function migrateFavoritesToArtifacts(
  db: Database.Database,
  host: HostConfig,
  fileStore: BotFileStore,
): MigrateFavoritesResult {
  const tableExists = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'favorite_messages'")
    .get()
  if (!tableExists) return { migrated: 0, skipped: 0 }

  const rows = db
    .prepare('SELECT * FROM favorite_messages ORDER BY created_at ASC')
    .all() as Array<Record<string, unknown>>
  if (rows.length === 0) return { migrated: 0, skipped: 0 }

  const nowIso = new Date().toISOString()
  const hasArtifactIdStmt = db.prepare('SELECT id FROM artifacts WHERE id = ?')
  const hasArtifactMessageStmt = db.prepare('SELECT id FROM artifacts WHERE message_id = ?')
  const hasProjectStmt = db.prepare('SELECT id FROM projects WHERE id = ?')
  const hasConversationStmt = db.prepare('SELECT id FROM conversations WHERE id = ?')
  const fallbackConvByProjectStmt = db.prepare(
    'SELECT id FROM conversations WHERE project_id = ? ORDER BY updated_at DESC LIMIT 1',
  )
  const fallbackAnyConvStmt = db.prepare('SELECT id FROM conversations ORDER BY updated_at DESC LIMIT 1')
  const getMessageStmt = db.prepare('SELECT id, tab_id FROM messages WHERE id = ?')
  const insertStmt = db.prepare(`
    INSERT INTO artifacts(
      id, conversation_id, tab_id, message_id, producer_bot_id, kind, title, ref, summary,
      access, preview, project_id, format, file_path, host_id, share_scope,
      shared_bot_id, shared_group_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)

  let migrated = 0
  let skipped = 0

  for (const row of rows) {
    const favId = String(row.id ?? '').trim()
    const rawMessageId = row.message_id ? String(row.message_id) : ''
    const cleanFavId = favId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || String(migrated + skipped + 1)
    const artifactId = `art-fav-${cleanFavId}`

    if (hasArtifactIdStmt.get(artifactId)) {
      skipped += 1
      continue
    }
    if (rawMessageId && hasArtifactMessageStmt.get(rawMessageId)) {
      skipped += 1
      continue
    }

    const rawText = String(row.text ?? '').trim()
    const attachments = parseAttachments(row.attachments_json)
    let content = rawText
    if (!content && attachments.length > 0) {
      const names = attachments.map((a) => a.name).filter(Boolean)
      content = names.length > 0 ? `附件：${names.join('、')}` : ''
    }
    if (!content) {
      skipped += 1
      continue
    }

    const rawProjectId = String(row.project_id ?? '').trim()
    const projectId =
      rawProjectId && isSafeSegment(rawProjectId) && hasProjectStmt.get(rawProjectId)
        ? rawProjectId
        : GENERAL_PROJECT_ID

    const rawConvId = String(row.conversation_id ?? '').trim()
    let conversationId = rawConvId && hasConversationStmt.get(rawConvId) ? rawConvId : ''
    if (!conversationId) {
      const projConv = fallbackConvByProjectStmt.get(projectId) as { id: string } | undefined
      conversationId = projConv?.id ?? ''
    }
    if (!conversationId) {
      const anyConv = fallbackAnyConvStmt.get() as { id: string } | undefined
      conversationId = anyConv?.id ?? ''
    }
    if (!conversationId) {
      skipped += 1
      continue
    }

    const msgRow = rawMessageId
      ? (getMessageStmt.get(rawMessageId) as { id: string; tab_id: string | null } | undefined)
      : undefined
    const messageId = msgRow ? msgRow.id : null
    const tabId = (row.tab_id ? String(row.tab_id) : null) ?? msgRow?.tab_id ?? null

    const sender = String(row.sender ?? '').trim()
    const botId = String(row.bot_id ?? '').trim()
    const producerBotId = sender === 'me' ? (botId || 'me') : (sender || botId || 'me')

    const title = deriveTitle(content)
    const summary = deriveSummary(content)
    const fileName = `${sanitizeFileStem(title)}.md`
    const createdIso = toIsoTimestamp(row.created_at, nowIso)

    let filePath: string | null = null
    try {
      const itemsRoot = path.join(fileStore.getProjectArtifactsDir(host.id, projectId), 'items')
      const itemDir = path.join(itemsRoot, artifactId)
      fs.mkdirSync(itemDir, { recursive: true })
      const targetFile = path.join(itemDir, fileName)
      fs.writeFileSync(targetFile, content, 'utf-8')
      filePath = targetFile
    } catch {
      // Fall back to DB-only preview if disk write fails; do not abort the rest of migration.
      filePath = null
    }

    insertStmt.run(
      artifactId,
      conversationId,
      tabId,
      messageId,
      producerBotId,
      'doc',
      title,
      fileName,
      summary,
      'read-only',
      content.slice(0, 1200),
      projectId,
      'markdown',
      filePath,
      'local',
      'project',
      null,
      null,
      createdIso,
      createdIso,
    )
    migrated += 1
  }

  return { migrated, skipped }
}
