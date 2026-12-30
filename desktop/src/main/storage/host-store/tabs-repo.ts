import type Database from 'better-sqlite3'
import {
  DEFAULT_PROJECT_ID,
  INITIAL_MESSAGE_PAGE_SIZE,
  defaultTabId,
  directConvId,
  type BotPaneState,
  type DirectTab,
  type Message,
} from '../../../shared/types'
import type { RestoredSessionResult, SessionHistoryItem } from '../../../shared/ipc'
import type { BotFileStore } from '../file-store'
import { detachArtifactsForDeletedTab } from './artifacts-repo'
import {
  escapeLike,
  extractAttachmentPaths,
  formatFtsTrigramQuery,
  loadArtifactsForMessageIds,
  mapMessageRow,
  mapTabRow,
  mergeTopMessageRows,
  pruneUnreferencedAttachments,
} from './mappers'

export function getDirectTab(db: Database.Database, tabId: string): DirectTab | undefined {
  const r = db.prepare('SELECT * FROM direct_tabs WHERE id = ?').get(tabId) as Record<string, unknown> | undefined
  return r ? mapTabRow(r) : undefined
}

export function upsertTab(db: Database.Database, tab: DirectTab): DirectTab {
  const existing = db
    .prepare('SELECT id, engine, external_session_id FROM direct_tabs WHERE id = ?')
    .get(tab.id) as { id: string; engine: string | null; external_session_id: string | null } | undefined
  if (existing) {
    const existingSessionId = existing.external_session_id ? String(existing.external_session_id) : null
    const engineChanged = Boolean(tab.engine && existing.engine && existing.engine !== tab.engine)
    const isScopedSessionId = Boolean(
      existingSessionId && /^([a-z0-9_-]+)(?::([a-z0-9_.-]+))?@([^:]+)::([\s\S]+)$/i.test(existingSessionId),
    )
    // Preserve runtime-managed external_session_id so renderer metadata edits never clobber scoped IDs;
    // drop legacy untagged session IDs on engine switch so the new engine does not misidentify them.
    const nextSessionId = engineChanged && !isScopedSessionId ? null : existingSessionId
    db.prepare(`
      UPDATE direct_tabs SET title = ?, engine = ?, model = ?, thinking_level = ?, cwd = ?, branch = ?, external_session_id = ?, handoff_json = ?
      WHERE id = ?
    `).run(
      tab.title,
      tab.engine ?? null,
      tab.model !== undefined ? tab.model : null,
      tab.thinkingLevel !== undefined ? tab.thinkingLevel : null,
      tab.cwd?.trim() || null,
      tab.branch?.trim() || null,
      nextSessionId,
      tab.handoff ? JSON.stringify(tab.handoff) : null,
      tab.id,
    )
    return {
      ...tab,
      externalSessionId: nextSessionId ?? undefined,
    }
  } else {
    const projId = tab.projectId ?? DEFAULT_PROJECT_ID
    const nextOrder = (
      db
        .prepare(
          'SELECT COALESCE(MAX(sort_order), -1) + 1 AS nextOrder FROM direct_tabs WHERE bot_id = ? AND project_id = ? AND COALESCE(archived, 0) = 0',
        )
        .get(tab.botId, projId) as { nextOrder: number }
    ).nextOrder
    db.prepare(`
      INSERT INTO direct_tabs(id, bot_id, project_id, title, kind, engine, model, thinking_level, cwd, branch, external_session_id, handoff_json, sort_order, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      tab.id,
      tab.botId,
      projId,
      tab.title,
      tab.kind,
      tab.engine ?? null,
      tab.model !== undefined ? tab.model : null,
      tab.thinkingLevel !== undefined ? tab.thinkingLevel : null,
      tab.cwd?.trim() || null,
      tab.branch?.trim() || null,
      tab.externalSessionId ?? null,
      tab.handoff ? JSON.stringify(tab.handoff) : null,
      nextOrder,
      new Date().toISOString(),
    )
    return tab
  }
}

export function reorderTabs(
  db: Database.Database,
  projectId: string,
  botId: string,
  tabIds: string[],
): void {
  const projId = projectId || DEFAULT_PROJECT_ID
  const defId = defaultTabId(botId, projId)
  const existingRows = db
    .prepare(
      'SELECT id FROM direct_tabs WHERE bot_id = ? AND project_id = ? AND COALESCE(archived, 0) = 0 ORDER BY sort_order ASC, created_at ASC',
    )
    .all(botId, projId) as Array<{ id: string }>
  const existingSet = new Set(existingRows.map((r) => r.id))

  const needsDefaultRow = tabIds.includes(defId) && !existingSet.has(defId)
  if (needsDefaultRow) {
    existingSet.add(defId)
  }

  const ordered: string[] = []
  const seen = new Set<string>()
  for (const id of tabIds) {
    if (existingSet.has(id) && !seen.has(id)) {
      ordered.push(id)
      seen.add(id)
    }
  }
  for (const row of existingRows) {
    if (!seen.has(row.id)) {
      ordered.push(row.id)
    }
  }

  const updateOrder = db.prepare(
    'UPDATE direct_tabs SET sort_order = ? WHERE id = ? AND bot_id = ? AND project_id = ?',
  )
  const tx = db.transaction(() => {
    if (needsDefaultRow) {
      const bot = db
        .prepare('SELECT engine, model, thinking_level FROM bots WHERE id = ?')
        .get(botId) as { engine?: string | null; model?: string | null; thinking_level?: string | null } | undefined
      if (bot) {
        db.prepare(`
          INSERT OR IGNORE INTO direct_tabs(id, bot_id, project_id, title, kind, engine, model, thinking_level, sort_order, created_at)
          VALUES (?, ?, ?, '主聊天', 'chat', ?, ?, ?, 0, ?)
        `).run(
          defId,
          botId,
          projId,
          bot.engine ?? 'pi',
          bot.model ?? null,
          bot.thinking_level ?? null,
          new Date().toISOString(),
        )
      }
    }
    ordered.forEach((id, idx) => {
      updateOrder.run(idx, id, botId, projId)
    })
  })
  tx()
}

export function closeTab(db: Database.Database, botId: string, tabId: string): void {
  const row = db
    .prepare('SELECT project_id, message_count, external_session_id FROM direct_tabs WHERE id = ? AND bot_id = ?')
    .get(tabId, botId) as { project_id?: string | null; message_count?: number; external_session_id?: string | null } | undefined
  if (!row) return
  if ((row.message_count ?? 0) > 0 || Boolean(row.external_session_id)) {
    // Preserve session in SQLite history; closing tab only hides it from the open tab bar
    db.prepare('UPDATE direct_tabs SET archived = 1 WHERE id = ? AND bot_id = ?').run(tabId, botId)
    return
  }
  const projId = row.project_id ? String(row.project_id) : DEFAULT_PROJECT_ID
  const convId = directConvId(projId, botId)
  const isDefault = tabId === defaultTabId(botId, projId)
  const tx = db.transaction(() => {
    detachArtifactsForDeletedTab(db, tabId, { botId, conversationId: convId, isDefaultTab: isDefault })
    db.prepare('DELETE FROM direct_tabs WHERE id = ? AND bot_id = ?').run(tabId, botId)
    db.prepare('DELETE FROM messages WHERE tab_id = ?').run(tabId)
  })
  tx()
}

export function listSessionHistory(
  db: Database.Database,
  input: { projectId: string; botId: string; query?: string },
): SessionHistoryItem[] {
  const q = input.query?.trim()
  let rows: Array<Record<string, unknown>>
  if (q) {
    let ftsRows: Array<Record<string, unknown>> | null = null
    if (Array.from(q).length >= 3) {
      try {
        ftsRows = db
          .prepare(`
            SELECT dt.id, dt.bot_id, dt.project_id, dt.title, dt.first_user_preview, dt.kind, dt.cwd, dt.branch,
                   COALESCE(dt.archived, 0) AS archived,
                   COALESCE(dt.message_count, 0) AS message_count,
                   dt.last_message_preview, dt.last_message_time,
                   COALESCE(dt.last_active_at, dt.created_at) AS last_active_at
            FROM direct_tabs dt
            INNER JOIN direct_tabs_fts fts ON fts.rowid = dt.rowid
            WHERE dt.project_id = ? AND dt.bot_id = ?
              AND direct_tabs_fts MATCH ?
            ORDER BY COALESCE(dt.last_active_at, dt.created_at) DESC
            LIMIT 200
          `)
          .all(input.projectId, input.botId, formatFtsTrigramQuery(q)) as Array<Record<string, unknown>>
      } catch {
        ftsRows = null
      }
    }
    rows =
      ftsRows ??
      (db
        .prepare(`
          SELECT id, bot_id, project_id, title, first_user_preview, kind, cwd, branch,
                 COALESCE(archived, 0) AS archived,
                 COALESCE(message_count, 0) AS message_count,
                 last_message_preview, last_message_time,
                 COALESCE(last_active_at, created_at) AS last_active_at
          FROM direct_tabs
          WHERE project_id = ? AND bot_id = ?
            AND (
              title LIKE ? ESCAPE '\\'
              OR COALESCE(first_user_preview, '') LIKE ? ESCAPE '\\'
              OR COALESCE(last_message_preview, '') LIKE ? ESCAPE '\\'
              OR COALESCE(branch, '') LIKE ? ESCAPE '\\'
            )
          ORDER BY COALESCE(last_active_at, created_at) DESC
          LIMIT 200
        `)
        .all(
          input.projectId,
          input.botId,
          `%${escapeLike(q)}%`,
          `%${escapeLike(q)}%`,
          `%${escapeLike(q)}%`,
          `%${escapeLike(q)}%`,
        ) as Array<Record<string, unknown>>)
  } else {
    rows = db
      .prepare(`
        SELECT id, bot_id, project_id, title, first_user_preview, kind, cwd, branch,
               COALESCE(archived, 0) AS archived,
               COALESCE(message_count, 0) AS message_count,
               last_message_preview, last_message_time,
               COALESCE(last_active_at, created_at) AS last_active_at
        FROM direct_tabs
        WHERE project_id = ? AND bot_id = ?
        ORDER BY COALESCE(last_active_at, created_at) DESC
        LIMIT 200
      `)
      .all(input.projectId, input.botId) as Array<Record<string, unknown>>
  }

  return rows.map((r) => ({
    id: String(r.id),
    botId: String(r.bot_id),
    projectId: r.project_id ? String(r.project_id) : DEFAULT_PROJECT_ID,
    title: String(r.title),
    firstUserPreview: r.first_user_preview ? String(r.first_user_preview) : undefined,
    kind: r.kind as 'chat' | 'terminal',
    cwd: r.cwd ? String(r.cwd) : undefined,
    branch: r.branch ? String(r.branch) : undefined,
    archived: Boolean(r.archived),
    messageCount: Number(r.message_count ?? 0),
    lastMessagePreview: r.last_message_preview ? String(r.last_message_preview) : undefined,
    lastMessageTime: r.last_message_time ? String(r.last_message_time) : undefined,
    lastActiveAt: String(r.last_active_at ?? ''),
  }))
}

export function restoreSession(
  db: Database.Database,
  fileStore: BotFileStore,
  botId: string,
  tabId: string,
): RestoredSessionResult | null {
  const row = db
    .prepare('SELECT * FROM direct_tabs WHERE id = ? AND bot_id = ?')
    .get(tabId, botId) as Record<string, unknown> | undefined
  if (!row) return null

  if (row.archived) {
    const projId = row.project_id ? String(row.project_id) : DEFAULT_PROJECT_ID
    const nextOrder = (
      db
        .prepare(
          'SELECT COALESCE(MAX(sort_order), -1) + 1 AS nextOrder FROM direct_tabs WHERE bot_id = ? AND project_id = ? AND COALESCE(archived, 0) = 0',
        )
        .get(botId, projId) as { nextOrder: number }
    ).nextOrder
    db.prepare('UPDATE direct_tabs SET archived = 0, sort_order = ? WHERE id = ? AND bot_id = ?').run(nextOrder, tabId, botId)
  }

  const tab = mapTabRow(row)

  const pageSize = INITIAL_MESSAGE_PAGE_SIZE
  const tabProjectId = tab.projectId ?? DEFAULT_PROJECT_ID
  const convId = directConvId(tabProjectId, tab.botId)
  const tabMsgRows = db
    .prepare('SELECT rowid AS _rowid, * FROM messages WHERE conversation_id = ? AND tab_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
    .all(convId, tabId, pageSize + 1) as Array<Record<string, unknown>>
  const isDefaultTab = tabId === defaultTabId(tab.botId, tabProjectId)
  let rawMsgRows = tabMsgRows
  if (isDefaultTab) {
    const nullRows = db
      .prepare('SELECT rowid AS _rowid, * FROM messages WHERE conversation_id = ? AND tab_id IS NULL ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(convId, pageSize + 1) as Array<Record<string, unknown>>
    rawMsgRows = mergeTopMessageRows(tabMsgRows, nullRows, pageSize + 1)
  }
  const hasMore = rawMsgRows.length > pageSize
  const msgRows = (hasMore ? rawMsgRows.slice(0, pageSize) : rawMsgRows).reverse()

  const artifactsByMsg = loadArtifactsForMessageIds(
    db,
    msgRows.map((r) => String(r.id)),
  )
  const messages: Message[] = msgRows.map((r) => mapMessageRow(fileStore, r, artifactsByMsg.get(String(r.id))))

  return { tab, messages, hasMore }
}

export function deleteSession(
  db: Database.Database,
  fileStore: BotFileStore,
  botId: string,
  tabId: string,
): void {
  const tabRow = db
    .prepare('SELECT project_id FROM direct_tabs WHERE id = ? AND bot_id = ?')
    .get(tabId, botId) as { project_id?: string | null } | undefined
  const projId = tabRow?.project_id ? String(tabRow.project_id) : DEFAULT_PROJECT_ID
  const convId = directConvId(projId, botId)
  const isDefault = tabId === defaultTabId(botId, projId)
  const candidateRows = db
    .prepare('SELECT attachments_json FROM messages WHERE tab_id = ? AND attachments_json IS NOT NULL')
    .all(tabId) as Array<{ attachments_json: string | null }>
  const candidatePaths = extractAttachmentPaths(candidateRows)
  const tx = db.transaction(() => {
    detachArtifactsForDeletedTab(db, tabId, { botId, conversationId: convId, isDefaultTab: isDefault })
    db.prepare('DELETE FROM direct_tabs WHERE id = ? AND bot_id = ?').run(tabId, botId)
    db.prepare('DELETE FROM messages WHERE tab_id = ?').run(tabId)
  })
  tx()
  pruneUnreferencedAttachments(db, fileStore, candidatePaths)
}

export function updatePaneState(db: Database.Database, paneKey: string, pane: BotPaneState): void {
  db.prepare(`
    INSERT INTO project_bot_panes(pane_key, active_tab_id, split_tab_id) VALUES (?, ?, ?)
    ON CONFLICT(pane_key) DO UPDATE SET active_tab_id = excluded.active_tab_id, split_tab_id = excluded.split_tab_id
  `).run(paneKey, pane.activeTabId, pane.splitTabId ?? null)
}

export function updateTabSessionId(db: Database.Database, tabId: string, externalSessionId: string, cwd?: string): void {
  db.prepare('UPDATE direct_tabs SET external_session_id = ?, session_cwd = ? WHERE id = ?').run(externalSessionId, cwd ?? null, tabId)
}
