import type Database from 'better-sqlite3'
import type {
  ListScopedArtifactsInput,
  ProjectArtifactSource,
  ProjectArtifactSourceKind,
} from '../../../shared/project-artifacts'
import type { ArtifactFormat, ArtifactKind, ArtifactRef, ArtifactShareScope } from '../../../shared/types'
import { mapArtifactRow } from './mappers'

function mapSourceRow(row: Record<string, unknown>): ProjectArtifactSource {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    name: String(row.name),
    kind: row.kind as ProjectArtifactSourceKind,
    hostId: row.host_id ? String(row.host_id) : 'local',
    gitUrl: row.git_url ? String(row.git_url) : undefined,
    branch: row.branch ? String(row.branch) : undefined,
    localPath: String(row.local_path),
    lastSyncedAt: row.last_synced_at ? String(row.last_synced_at) : undefined,
    lastCommit: row.last_commit ? String(row.last_commit) : undefined,
    lastError: row.last_error ? String(row.last_error) : undefined,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}

export function listArtifactSources(db: Database.Database, projectId: string): ProjectArtifactSource[] {
  const rows = db
    .prepare(
      `SELECT * FROM project_artifact_sources
       WHERE project_id = ?
       ORDER BY sort_order ASC, created_at ASC`,
    )
    .all(projectId) as Array<Record<string, unknown>>
  return rows.map(mapSourceRow)
}

export function getArtifactSource(
  db: Database.Database,
  sourceId: string,
  projectId?: string,
): ProjectArtifactSource | undefined {
  const row = (
    projectId
      ? db.prepare('SELECT * FROM project_artifact_sources WHERE id = ? AND project_id = ?').get(sourceId, projectId)
      : db.prepare('SELECT * FROM project_artifact_sources WHERE id = ?').get(sourceId)
  ) as Record<string, unknown> | undefined
  return row ? mapSourceRow(row) : undefined
}

export interface InsertArtifactSourceInput {
  id: string
  projectId: string
  name: string
  kind: ProjectArtifactSourceKind
  hostId: string
  gitUrl?: string
  branch?: string
  localPath: string
  lastSyncedAt?: string
  lastCommit?: string
  lastError?: string
}

export function insertArtifactSource(
  db: Database.Database,
  input: InsertArtifactSourceInput,
): ProjectArtifactSource {
  const now = new Date().toISOString()
  const maxOrder = (
    db
      .prepare('SELECT COALESCE(MAX(sort_order), -1) AS maxOrder FROM project_artifact_sources WHERE project_id = ?')
      .get(input.projectId) as { maxOrder: number }
  ).maxOrder
  db.prepare(
    `INSERT INTO project_artifact_sources(
      id, project_id, name, kind, host_id, git_url, branch, local_path,
      last_synced_at, last_commit, last_error, sort_order, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.projectId,
    input.name,
    input.kind,
    input.hostId || 'local',
    input.gitUrl ?? null,
    input.branch ?? null,
    input.localPath,
    input.lastSyncedAt ?? null,
    input.lastCommit ?? null,
    input.lastError ?? null,
    maxOrder + 1,
    now,
    now,
  )
  return getArtifactSource(db, input.id)!
}

export interface UpdateArtifactSourcePatch {
  name?: string
  branch?: string | null
  lastSyncedAt?: string | null
  lastCommit?: string | null
  lastError?: string | null
}

export function updateArtifactSource(
  db: Database.Database,
  sourceId: string,
  patch: UpdateArtifactSourcePatch,
): ProjectArtifactSource | undefined {
  const existing = getArtifactSource(db, sourceId)
  if (!existing) return undefined
  const now = new Date().toISOString()
  db.prepare(
    `UPDATE project_artifact_sources
     SET name = ?, branch = ?, last_synced_at = ?, last_commit = ?, last_error = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    patch.name !== undefined ? patch.name : existing.name,
    patch.branch !== undefined ? patch.branch : (existing.branch ?? null),
    patch.lastSyncedAt !== undefined ? patch.lastSyncedAt : (existing.lastSyncedAt ?? null),
    patch.lastCommit !== undefined ? patch.lastCommit : (existing.lastCommit ?? null),
    patch.lastError !== undefined ? patch.lastError : (existing.lastError ?? null),
    now,
    sourceId,
  )
  return getArtifactSource(db, sourceId)
}

export function deleteArtifactSource(db: Database.Database, sourceId: string, projectId?: string): boolean {
  const res = projectId
    ? db.prepare('DELETE FROM project_artifact_sources WHERE id = ? AND project_id = ?').run(sourceId, projectId)
    : db.prepare('DELETE FROM project_artifact_sources WHERE id = ?').run(sourceId)
  return res.changes > 0
}

export interface InsertArtifactItemInput {
  id: string
  projectId: string
  conversationId: string
  tabId?: string | null
  messageId?: string | null
  producerBotId: string
  kind: ArtifactKind
  format: ArtifactFormat
  title: string
  ref: string
  summary: string
  access?: 'read-only' | 'branch-from'
  preview?: string | null
  filePath?: string | null
  hostId?: string
  shareScope?: ArtifactShareScope
  sharedBotId?: string | null
  sharedGroupId?: string | null
}

export function getArtifactItem(
  db: Database.Database,
  artifactId: string,
  projectId?: string,
): ArtifactRef | undefined {
  const row = (
    projectId
      ? db.prepare('SELECT * FROM artifacts WHERE id = ? AND project_id = ?').get(artifactId, projectId)
      : db.prepare('SELECT * FROM artifacts WHERE id = ?').get(artifactId)
  ) as Record<string, unknown> | undefined
  return row ? mapArtifactRow(row) : undefined
}

export function insertArtifactItem(db: Database.Database, input: InsertArtifactItemInput): ArtifactRef {
  const now = new Date().toISOString()
  let resolvedTabId = input.tabId ?? null
  if (!resolvedTabId && input.messageId) {
    const msgRow = db.prepare('SELECT tab_id FROM messages WHERE id = ?').get(input.messageId) as
      | { tab_id: string | null }
      | undefined
    if (msgRow?.tab_id) resolvedTabId = msgRow.tab_id
  }
  db.prepare(
    `INSERT INTO artifacts(
      id, conversation_id, tab_id, message_id, producer_bot_id, kind, title, ref, summary,
      access, preview, project_id, format, file_path, host_id, share_scope,
      shared_bot_id, shared_group_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.conversationId,
    resolvedTabId,
    input.messageId ?? null,
    input.producerBotId,
    input.kind,
    input.title,
    input.ref,
    input.summary,
    input.access ?? 'read-only',
    input.preview ?? null,
    input.projectId,
    input.format,
    input.filePath ?? null,
    input.hostId || 'local',
    input.shareScope ?? 'message',
    input.sharedBotId ?? null,
    input.sharedGroupId ?? null,
    now,
    now,
  )
  return getArtifactItem(db, input.id)!
}

export interface UpdateArtifactItemSharePatch {
  shareScope: ArtifactShareScope
  sharedBotId?: string | null
  sharedGroupId?: string | null
}

export function updateArtifactItemShare(
  db: Database.Database,
  artifactId: string,
  patch: UpdateArtifactItemSharePatch,
  projectId?: string,
): ArtifactRef | undefined {
  const existing = getArtifactItem(db, artifactId, projectId)
  if (!existing) return undefined
  const now = new Date().toISOString()
  const nextBotId = patch.shareScope === 'bot' ? (patch.sharedBotId ?? existing.producerBotId) : null
  const nextGroupId = patch.shareScope === 'group' ? (patch.sharedGroupId ?? null) : null
  db.prepare(
    `UPDATE artifacts
     SET share_scope = ?, shared_bot_id = ?, shared_group_id = ?, updated_at = ?
     WHERE id = ?`,
  ).run(patch.shareScope, nextBotId, nextGroupId, now, artifactId)
  return getArtifactItem(db, artifactId)
}

export function renameArtifactItem(
  db: Database.Database,
  artifactId: string,
  title: string,
  projectId?: string,
): ArtifactRef | undefined {
  const existing = getArtifactItem(db, artifactId, projectId)
  if (!existing) return undefined
  const cleanTitle = title.trim().slice(0, 160)
  if (!cleanTitle) return undefined
  const now = new Date().toISOString()
  db.prepare(
    `UPDATE artifacts
     SET title = ?, updated_at = ?
     WHERE id = ?`,
  ).run(cleanTitle, now, artifactId)
  return getArtifactItem(db, artifactId)
}

export function deleteArtifactItem(db: Database.Database, artifactId: string, projectId?: string): boolean {
  const res = projectId
    ? db.prepare('DELETE FROM artifacts WHERE id = ? AND project_id = ?').run(artifactId, projectId)
    : db.prepare('DELETE FROM artifacts WHERE id = ?').run(artifactId)
  return res.changes > 0
}

/**
 * When a direct chat tab/session is permanently deleted, detach its message/tab references and
 * promote any chat-scoped ('message') artifacts up one level:
 * - to 'bot' scope (shared_bot_id = botId) when the owning Bot still exists,
 * - otherwise falling back to 'project' scope so they never lose their entry point.
 */
export function detachArtifactsForDeletedTab(
  db: Database.Database,
  tabId: string,
  opts?: { botId?: string; conversationId?: string; isDefaultTab?: boolean },
): void {
  const now = new Date().toISOString()
  const botExists = Boolean(
    opts?.botId &&
      db.prepare('SELECT 1 FROM bots WHERE id = ?').get(opts.botId),
  )
  const promotedScope: ArtifactShareScope = botExists ? 'bot' : 'project'
  const promotedBotId = botExists ? (opts?.botId ?? null) : null

  if (opts?.isDefaultTab && opts.conversationId) {
    db.prepare(
      `UPDATE artifacts
       SET share_scope = CASE WHEN share_scope = 'message' THEN ? ELSE share_scope END,
           shared_bot_id = CASE WHEN share_scope = 'message' THEN ? ELSE shared_bot_id END,
           shared_group_id = CASE WHEN share_scope = 'message' THEN NULL ELSE shared_group_id END,
           tab_id = NULL,
           message_id = NULL,
           updated_at = ?
       WHERE tab_id = ?
          OR (conversation_id = ? AND tab_id IS NULL)`,
    ).run(promotedScope, promotedBotId, now, tabId, opts.conversationId)
    return
  }
  db.prepare(
    `UPDATE artifacts
     SET share_scope = CASE WHEN share_scope = 'message' THEN ? ELSE share_scope END,
         shared_bot_id = CASE WHEN share_scope = 'message' THEN ? ELSE shared_bot_id END,
         shared_group_id = CASE WHEN share_scope = 'message' THEN NULL ELSE shared_group_id END,
         tab_id = NULL,
         message_id = NULL,
         updated_at = ?
     WHERE tab_id = ?`,
  ).run(promotedScope, promotedBotId, now, tabId)
}

/**
 * When a Bot is deleted, preserve all artifacts associated with its direct chats or Bot scope
 * by promoting them to 'project' scope and clearing stale message/tab pointers.
 */
export function detachArtifactsForDeletedBot(db: Database.Database, botId: string): void {
  const now = new Date().toISOString()
  const suffixPattern = `%::${botId}`
  db.prepare(
    `UPDATE artifacts
     SET share_scope = CASE WHEN share_scope IN ('message', 'bot') THEN 'project' ELSE share_scope END,
         shared_bot_id = CASE WHEN share_scope IN ('message', 'bot') OR shared_bot_id = ? THEN NULL ELSE shared_bot_id END,
         shared_group_id = CASE WHEN share_scope IN ('message', 'bot') THEN NULL ELSE shared_group_id END,
         tab_id = NULL,
         message_id = NULL,
         updated_at = ?
     WHERE shared_bot_id = ?
        OR conversation_id = ?
        OR conversation_id LIKE ?`,
  ).run(botId, now, botId, botId, suffixPattern)
}

/**
 * When a group conversation is deleted, preserve all artifacts belonging to that group
 * by promoting group/chat-scoped items to 'project' scope and clearing stale pointers.
 */
export function detachArtifactsForDeletedGroup(db: Database.Database, groupId: string): void {
  const now = new Date().toISOString()
  db.prepare(
    `UPDATE artifacts
     SET share_scope = CASE WHEN share_scope IN ('message', 'group') THEN 'project' ELSE share_scope END,
         shared_bot_id = CASE WHEN share_scope IN ('message', 'group') THEN NULL ELSE shared_bot_id END,
         shared_group_id = CASE WHEN share_scope IN ('message', 'group') OR shared_group_id = ? THEN NULL ELSE shared_group_id END,
         tab_id = NULL,
         message_id = NULL,
         updated_at = ?
     WHERE shared_group_id = ?
        OR conversation_id = ?`,
  ).run(groupId, now, groupId, groupId)
}

export function listScopedArtifacts(
  db: Database.Database,
  input: ListScopedArtifactsInput,
): ArtifactRef[] {
  const projectId = input.projectId
  if (!projectId) return []

  if (input.scope === 'project') {
    const rows = db
      .prepare(
        `SELECT * FROM artifacts
         WHERE project_id = ? AND share_scope = 'project'
         ORDER BY updated_at DESC, created_at DESC`,
      )
      .all(projectId) as Array<Record<string, unknown>>
    return rows.map(mapArtifactRow)
  }

  if (input.scope === 'group') {
    if (!input.groupId) return []
    const rows = db
      .prepare(
        `SELECT * FROM artifacts
         WHERE project_id = ? AND share_scope = 'group' AND shared_group_id = ?
         ORDER BY updated_at DESC, created_at DESC`,
      )
      .all(projectId, input.groupId) as Array<Record<string, unknown>>
    return rows.map(mapArtifactRow)
  }

  if (input.scope === 'bot') {
    if (!input.botId) return []
    const rows = db
      .prepare(
        `SELECT * FROM artifacts
         WHERE project_id = ? AND share_scope = 'bot' AND shared_bot_id = ?
         ORDER BY updated_at DESC, created_at DESC`,
      )
      .all(projectId, input.botId) as Array<Record<string, unknown>>
    return rows.map(mapArtifactRow)
  }

  const buildMessageScopeClause = (): { sql: string; params: unknown[] } | null => {
    if (!input.conversationId) return null
    if (input.tabId) {
      const includeLegacyNull = Boolean(input.defaultTabId && input.tabId === input.defaultTabId)
      if (includeLegacyNull) {
        return {
          sql: `(share_scope = 'message' AND conversation_id = ? AND (tab_id = ? OR tab_id IS NULL))`,
          params: [input.conversationId, input.tabId],
        }
      }
      return {
        sql: `(share_scope = 'message' AND conversation_id = ? AND tab_id = ?)`,
        params: [input.conversationId, input.tabId],
      }
    }
    return {
      sql: `(share_scope = 'message' AND conversation_id = ?)`,
      params: [input.conversationId],
    }
  }

  if (input.scope === 'message') {
    const messageClause = buildMessageScopeClause()
    if (!messageClause) return []
    const rows = db
      .prepare(
        `SELECT * FROM artifacts
         WHERE project_id = ? AND ${messageClause.sql}
         ORDER BY updated_at DESC, created_at DESC`,
      )
      .all(projectId, ...messageClause.params) as Array<Record<string, unknown>>
    return rows.map(mapArtifactRow)
  }

  // Default: return all manually saved artifacts visible in the current context
  // (project + matching group + matching bot + current conversation/tab's message-scoped items).
  const clauses: string[] = [`share_scope = 'project'`]
  const params: unknown[] = [projectId]
  const messageClause = buildMessageScopeClause()
  if (messageClause) {
    clauses.push(messageClause.sql)
    params.push(...messageClause.params)
  }
  if (input.groupId) {
    clauses.push(`(share_scope = 'group' AND shared_group_id = ?)`)
    params.push(input.groupId)
  }
  if (input.botId) {
    clauses.push(`(share_scope = 'bot' AND shared_bot_id = ?)`)
    params.push(input.botId)
  }
  const rows = db
    .prepare(
      `SELECT * FROM artifacts
       WHERE project_id = ? AND (${clauses.join(' OR ')})
       ORDER BY updated_at DESC, created_at DESC`,
    )
    .all(...params) as Array<Record<string, unknown>>
  return rows.map(mapArtifactRow)
}
