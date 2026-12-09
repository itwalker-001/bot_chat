import crypto from 'crypto'
import type Database from 'better-sqlite3'
import {
  DEFAULT_PROJECT_ID,
  INITIAL_MESSAGE_PAGE_SIZE,
  parseRecentContextCount,
  type ArtifactRef,
  type ContextScope,
  type ContextSnapshotItem,
  type HostConfig,
  type InteractionResolution,
  type Message,
  type RoutePreview,
} from '../../../shared/types'
import { applyApprovalResolution } from '../../../shared/interactions'
import type { LoadOlderMessagesInput, LoadOlderMessagesResult, SendMessageInput } from '../../../shared/ipc'
import { resolveGroupRouteModel } from '../../router/group-route-model'
import type { BotFileStore } from '../file-store'
import { getPeopleByIds } from './entities-repo'
import {
  MAX_ROUTE_ALL_SCAN_MESSAGES,
  MAX_ROUTE_CONTEXT_TOTAL_CHARS,
  compactHistoryPreview,
  compactRouteContextItems,
  compactedContextItemLen,
  compareMessageRowDesc,
  loadArtifactsForMessageIds,
  mapMessageRow,
  mergeTopMessageRows,
  nowTimeLabel,
  safeJson,
} from './mappers'

export function getMessageById(
  db: Database.Database,
  fileStore: BotFileStore,
  messageId: string,
): Message | undefined {
  const r = db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId) as Record<string, unknown> | undefined
  if (!r) return undefined
  const artRows = db.prepare('SELECT * FROM artifacts WHERE message_id = ? ORDER BY created_at ASC').all(messageId) as Array<Record<string, unknown>>
  const arts: ArtifactRef[] = artRows.map((a) => ({
    id: String(a.id),
    kind: a.kind as ArtifactRef['kind'],
    title: String(a.title),
    ref: String(a.ref),
    summary: String(a.summary ?? ''),
    access: a.access as 'read-only' | 'branch-from',
    producerBotId: String(a.producer_bot_id),
    preview: a.preview ? String(a.preview) : undefined,
  }))
  return mapMessageRow(fileStore, r, arts.length ? arts : undefined)
}

export function getLatestGroupReply(
  db: Database.Database,
  fileStore: BotFileStore,
  sourceMessageId: string,
  botId: string,
): Message | undefined {
  const r = db
    .prepare('SELECT * FROM messages WHERE source_message_id = ? AND sender = ? ORDER BY created_at DESC LIMIT 1')
    .get(sourceMessageId, botId) as Record<string, unknown> | undefined
  return r ? mapMessageRow(fileStore, r) : undefined
}

export function getDirectTabMessages(
  db: Database.Database,
  fileStore: BotFileStore,
  conversationId: string,
  tabId: string,
  defaultTid: string,
): Message[] {
  const rows = (
    tabId === defaultTid
      ? db
          .prepare('SELECT * FROM messages WHERE conversation_id = ? AND (tab_id = ? OR tab_id IS NULL) ORDER BY created_at ASC')
          .all(conversationId, tabId)
      : db
          .prepare('SELECT * FROM messages WHERE conversation_id = ? AND tab_id = ? ORDER BY created_at ASC')
          .all(conversationId, tabId)
  ) as Array<Record<string, unknown>>
  return rows.map((r) => mapMessageRow(fileStore, r))
}

export function getRecentDirectProgressMessages(
  db: Database.Database,
  fileStore: BotFileStore,
  conversationId: string,
  preferredTabIds: string[],
  limit: number,
): Message[] {
  if (preferredTabIds.length > 0) {
    const placeholders = preferredTabIds.map(() => '?').join(', ')
    const handoffRows = db
      .prepare(`
        SELECT m.* FROM messages m
        LEFT JOIN direct_tabs t ON m.tab_id = t.id
        WHERE m.conversation_id = ?
          AND m.tab_id IN (${placeholders})
          AND COALESCE(t.archived, 0) = 0
          AND TRIM(m.text) <> ''
        ORDER BY m.created_at DESC
        LIMIT ?
      `)
      .all(conversationId, ...preferredTabIds, limit) as Array<Record<string, unknown>>
    if (handoffRows.length > 0) {
      return handoffRows.reverse().map((r) => mapMessageRow(fileStore, r))
    }
  }
  const fallbackRows = db
    .prepare(`
      SELECT m.* FROM messages m
      LEFT JOIN direct_tabs t ON m.tab_id = t.id
      WHERE m.conversation_id = ?
        AND (m.tab_id IS NULL OR COALESCE(t.archived, 0) = 0)
        AND TRIM(m.text) <> ''
      ORDER BY m.created_at DESC
      LIMIT ?
    `)
    .all(conversationId, limit) as Array<Record<string, unknown>>
  return fallbackRows.reverse().map((r) => mapMessageRow(fileStore, r))
}

export function loadOlderMessages(
  db: Database.Database,
  fileStore: BotFileStore,
  input: LoadOlderMessagesInput,
): LoadOlderMessagesResult {
  const limit = Math.max(1, Math.min(200, input.limit ?? INITIAL_MESSAGE_PAGE_SIZE))
  const cursor = db
    .prepare('SELECT created_at, rowid FROM messages WHERE id = ?')
    .get(input.beforeMessageId) as { created_at: string; rowid: number } | undefined
  if (!cursor) return { messages: [], hasMore: false }

  let rows: Array<Record<string, unknown>>
  if (input.tabId) {
    const includeLegacyNull = Boolean(input.defaultTabId && input.tabId === input.defaultTabId)
    const tabRows = db
      .prepare(`
        SELECT rowid AS _rowid, * FROM messages
        WHERE conversation_id = ?
          AND tab_id = ?
          AND (created_at < ? OR (created_at = ? AND rowid < ?))
        ORDER BY created_at DESC, rowid DESC
        LIMIT ?
      `)
      .all(input.conversationId, input.tabId, cursor.created_at, cursor.created_at, cursor.rowid, limit + 1) as Array<Record<string, unknown>>
    if (includeLegacyNull) {
      const nullRows = db
        .prepare(`
          SELECT rowid AS _rowid, * FROM messages
          WHERE conversation_id = ?
            AND tab_id IS NULL
            AND (created_at < ? OR (created_at = ? AND rowid < ?))
          ORDER BY created_at DESC, rowid DESC
          LIMIT ?
        `)
        .all(input.conversationId, cursor.created_at, cursor.created_at, cursor.rowid, limit + 1) as Array<Record<string, unknown>>
      rows = mergeTopMessageRows(tabRows, nullRows, limit + 1)
    } else {
      rows = tabRows
    }
  } else {
    rows = db
      .prepare(`
        SELECT rowid AS _rowid, * FROM messages
        WHERE conversation_id = ?
          AND tab_id IS NULL
          AND (created_at < ? OR (created_at = ? AND rowid < ?))
        ORDER BY created_at DESC, rowid DESC
        LIMIT ?
      `)
      .all(input.conversationId, cursor.created_at, cursor.created_at, cursor.rowid, limit + 1) as Array<Record<string, unknown>>
  }

  const hasMore = rows.length > limit
  const pageRows = (hasMore ? rows.slice(0, limit) : rows).reverse()
  const artifactsByMsg = loadArtifactsForMessageIds(
    db,
    pageRows.map((r) => String(r.id)),
  )
  const messages = pageRows.map((r) => mapMessageRow(fileStore, r, artifactsByMsg.get(String(r.id))))
  return { messages, hasMore }
}

function loadGroupMessagesRecent(
  db: Database.Database,
  conversationId: string,
  limit: number,
): Array<{ id: string; sender: string; text: string; time: string }> {
  if (limit <= 0) return []
  const rows = db
    .prepare(`
      SELECT id, sender, text, time_label
      FROM messages
      WHERE conversation_id = ? AND tab_id IS NULL
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?
    `)
    .all(conversationId, limit) as Array<Record<string, unknown>>
  return rows.reverse().map((r) => ({
    id: String(r.id),
    sender: String(r.sender),
    text: String(r.text),
    time: String(r.time_label),
  }))
}

function loadGroupMessagesByIds(
  db: Database.Database,
  conversationId: string,
  selectedIds: string[],
): Array<{ id: string; sender: string; text: string; time: string }> {
  const uniqueIds = Array.from(new Set(selectedIds.filter(Boolean)))
  if (uniqueIds.length === 0) return []
  const matched: Array<Record<string, unknown>> = []
  const chunkSize = 500
  for (let i = 0; i < uniqueIds.length; i += chunkSize) {
    const chunk = uniqueIds.slice(i, i + chunkSize)
    const placeholders = chunk.map(() => '?').join(',')
    const rows = db
      .prepare(`
        SELECT rowid AS _rowid, id, sender, text, time_label, created_at
        FROM messages
        WHERE conversation_id = ? AND id IN (${placeholders})
      `)
      .all(conversationId, ...chunk) as Array<Record<string, unknown>>
    matched.push(...rows)
  }
  matched.sort((a, b) => compareMessageRowDesc(b, a))
  return matched.map((r) => ({
    id: String(r.id),
    sender: String(r.sender),
    text: String(r.text),
    time: String(r.time_label),
  }))
}

function loadGroupMessagesAllBounded(
  db: Database.Database,
  conversationId: string,
): Array<{ id: string; sender: string; text: string; time: string }> {
  const stmt = db.prepare(`
    SELECT id, sender, text, time_label
    FROM messages
    WHERE conversation_id = ? AND tab_id IS NULL
    ORDER BY created_at DESC, rowid DESC
  `)
  const collectedReversed: Array<{ id: string; sender: string; text: string; time: string }> = []
  let totalChars = 0
  let scanned = 0
  for (const r of stmt.iterate(conversationId) as Iterable<Record<string, unknown>>) {
    scanned += 1
    const text = String(r.text ?? '')
    const nextTotal = totalChars + compactedContextItemLen(text)
    if (collectedReversed.length > 0 && nextTotal > MAX_ROUTE_CONTEXT_TOTAL_CHARS) {
      break
    }
    totalChars = nextTotal
    collectedReversed.push({
      id: String(r.id),
      sender: String(r.sender),
      text,
      time: String(r.time_label),
    })
    if (scanned >= MAX_ROUTE_ALL_SCAN_MESSAGES) break
  }
  return collectedReversed.reverse()
}

function loadGroupMessagesSinceLast(
  db: Database.Database,
  conversationId: string,
  botId: string,
): Array<{ id: string; sender: string; text: string; time: string }> {
  const stmt = db.prepare(`
    SELECT id, sender, text, time_label, routes_json
    FROM messages
    WHERE conversation_id = ? AND tab_id IS NULL
    ORDER BY created_at DESC, rowid DESC
  `)
  const latest6Reversed: Array<{ id: string; sender: string; text: string; time: string }> = []
  const afterAnchorReversed: Array<{ id: string; sender: string; text: string; time: string }> = []
  let totalChars = 0
  let budgetFull = false
  let foundAnchor = false
  let scanned = 0

  for (const r of stmt.iterate(conversationId) as Iterable<Record<string, unknown>>) {
    scanned += 1
    const sender = String(r.sender)
    const routesRaw = r.routes_json as string | null | undefined
    const isBotAnchor =
      sender === botId ||
      Boolean(
        routesRaw &&
          routesRaw.includes(botId) &&
          safeJson<RoutePreview[]>(routesRaw)?.some((rt) => rt.botId === botId),
      )
    const item = {
      id: String(r.id),
      sender,
      text: String(r.text ?? ''),
      time: String(r.time_label),
    }
    if (latest6Reversed.length < 6) {
      latest6Reversed.push(item)
    }
    if (isBotAnchor) {
      foundAnchor = true
      break
    }
    if (!budgetFull) {
      const nextTotal = totalChars + compactedContextItemLen(item.text)
      if (afterAnchorReversed.length > 0 && nextTotal > MAX_ROUTE_CONTEXT_TOTAL_CHARS) {
        budgetFull = true
      } else {
        totalChars = nextTotal
        afterAnchorReversed.push(item)
      }
    }
    if (scanned >= MAX_ROUTE_ALL_SCAN_MESSAGES) break
  }

  if (foundAnchor) {
    return afterAnchorReversed.length > 0
      ? afterAnchorReversed.reverse()
      : latest6Reversed.slice(0, 3).reverse()
  }
  return latest6Reversed.reverse()
}

function loadRecentGroupArtifactsForBot(
  db: Database.Database,
  conversationId: string,
  botId: string,
): ArtifactRef[] {
  const stmt = db.prepare(`
    SELECT a.message_id, m.sender
    FROM artifacts a
    JOIN messages m ON m.id = a.message_id
    WHERE a.conversation_id = ?
      AND a.message_id IS NOT NULL
    ORDER BY a.created_at DESC
  `)
  const matchedMsgIds: string[] = []
  const seen = new Set<string>()
  for (const row of stmt.iterate(conversationId) as Iterable<{ message_id: string; sender: string }>) {
    const msgId = String(row.message_id)
    if (seen.has(msgId)) continue
    seen.add(msgId)
    if (String(row.sender) === botId) continue
    matchedMsgIds.push(msgId)
    if (matchedMsgIds.length >= 2) break
  }
  if (matchedMsgIds.length === 0) return []
  const orderedMsgIds = matchedMsgIds.reverse()
  const byMsg = loadArtifactsForMessageIds(db, orderedMsgIds)
  const result: ArtifactRef[] = []
  for (const msgId of orderedMsgIds) {
    const list = byMsg.get(msgId)
    if (list) result.push(...list)
  }
  return result
}

export function sendMessage(db: Database.Database, host: HostConfig, input: SendMessageInput): Message {
  let conv = db.prepare('SELECT id, kind FROM conversations WHERE id = ?').get(input.conversationId) as
    | { id: string; kind: 'group' | 'direct' }
    | undefined
  if (!conv && input.tabId) {
    // Auto-provision direct conversation row for cross-project direct chats (e.g. projId::botId)
    const botId = input.conversationId.includes('::') ? input.conversationId.split('::')[1] : input.conversationId
    const projId = input.projectId ?? (input.conversationId.includes('::') ? input.conversationId.split('::')[0] : DEFAULT_PROJECT_ID)
    const botRow = db.prepare('SELECT name, role FROM bots WHERE id = ?').get(botId) as { name: string; role: string } | undefined
    if (botRow) {
      const now = new Date().toISOString()
      db.prepare(`
        INSERT OR IGNORE INTO conversations(id, project_id, kind, name, subtitle, logo, pinned, unread, created_at, updated_at)
        VALUES (?, ?, 'direct', ?, ?, NULL, 0, 0, ?, ?)
      `).run(input.conversationId, projId, botRow.name, botRow.role ?? '', now, now)
      db.prepare('INSERT OR IGNORE INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, ?)').run(input.conversationId, 'me', 0)
      db.prepare('INSERT OR IGNORE INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, ?)').run(input.conversationId, botId, 1)
      conv = { id: input.conversationId, kind: 'direct' }
    }
  }
  if (!conv) throw new Error(`Conversation not found: ${input.conversationId}`)

  let routes: RoutePreview[] | undefined
  if (conv.kind === 'group') {
    const mentionedNames = new Set(Array.from(input.text.matchAll(/@([^\s@，。！、]+)/g), (m) => m[1]))
    if (mentionedNames.size > 0) {
      const memberIds = (
        db
          .prepare('SELECT member_id FROM conversation_members WHERE conversation_id = ? ORDER BY sort_order ASC')
          .all(input.conversationId) as Array<{ member_id: string }>
      ).map((m) => m.member_id)

      const people = getPeopleByIds(db, host, memberIds)
      const mentionedBotIds = memberIds.filter(
        (id) => id !== 'me' && people[id] && mentionedNames.has(people[id].name),
      )

      if (mentionedBotIds.length > 0) {
        const scope: ContextScope = input.scope ?? 'recent1'
        const recentCount = parseRecentContextCount(scope)

        let sharedSlice: Array<{ id: string; sender: string; text: string; time: string }> | null = null
        if (scope === 'selected') {
          sharedSlice = loadGroupMessagesByIds(db, input.conversationId, input.selectedMessageIds ?? [])
        } else if (recentCount !== null) {
          sharedSlice = loadGroupMessagesRecent(db, input.conversationId, recentCount)
        } else if (scope === 'all') {
          sharedSlice = loadGroupMessagesAllBounded(db, input.conversationId)
        }

        const slicesByBot = new Map<string, Array<{ id: string; sender: string; text: string; time: string }>>()
        const missingSenderIds = new Set<string>()
        for (const botId of mentionedBotIds) {
          const slice =
            sharedSlice ?? loadGroupMessagesSinceLast(db, input.conversationId, botId)
          slicesByBot.set(botId, slice)
          for (const m of slice) {
            if (!people[m.sender]) missingSenderIds.add(m.sender)
          }
        }

        if (missingSenderIds.size > 0) {
          Object.assign(people, getPeopleByIds(db, host, Array.from(missingSenderIds)))
        }

        routes = mentionedBotIds.map((botId) => {
          const bot = people[botId]
          const slice = slicesByBot.get(botId) ?? []
          const contextItems: ContextSnapshotItem[] = compactRouteContextItems(
            slice.map((m) => ({
              senderName: people[m.sender]?.name ?? '成员',
              role: people[m.sender]?.role,
              time: m.time,
              text: m.text,
            })),
          )
          const artMap = new Map<string, ArtifactRef>()
          for (const a of input.pinnedArtifacts ?? []) artMap.set(a.id, a)
          for (const a of loadRecentGroupArtifactsForBot(db, input.conversationId, botId)) {
            artMap.set(a.id, a)
          }
          const groupModel = resolveGroupRouteModel(bot)
          return {
            botId,
            name: bot.name,
            engine: groupModel.engine ?? 'pi',
            model: groupModel.model?.trim() || '默认模型',
            thinkingLevel: groupModel.thinkingLevel,
            scope,
            contextItems,
            artifacts: Array.from(artMap.values()),
          }
        })
        if (!routes.length) routes = undefined
      }
    }
  }

  const id = crypto.randomUUID()
  const time = nowTimeLabel()
  const now = new Date().toISOString()
  const storedAttachments = input.attachments?.length
    ? input.attachments.map(({ previewDataUrl: _p, ...rest }) => rest)
    : undefined
  const storedTargetHosts = input.targetHosts?.length ? input.targetHosts : undefined
  db.prepare(`
    INSERT INTO messages(id, conversation_id, tab_id, sender, text, time_label, label, routes_json, tools_json, approval_json, attachments_json, target_hosts_json, created_at)
    VALUES (?, ?, ?, 'me', ?, ?, NULL, ?, NULL, NULL, ?, ?, ?)
  `).run(
    id,
    input.conversationId,
    input.tabId ?? null,
    input.text,
    time,
    routes ? JSON.stringify(routes) : null,
    storedAttachments ? JSON.stringify(storedAttachments) : null,
    storedTargetHosts ? JSON.stringify(storedTargetHosts) : null,
    now,
  )

  if (input.tabId) {
    const botId = input.conversationId.includes('::') ? input.conversationId.split('::')[1] : input.conversationId
    const projId =
      input.projectId ?? (input.conversationId.includes('::') ? input.conversationId.split('::')[0] : DEFAULT_PROJECT_ID)
    const botRow = db.prepare('SELECT engine, model, thinking_level FROM bots WHERE id = ?').get(botId) as
      | { engine?: string; model?: string; thinking_level?: string | null }
      | undefined
    db.prepare(`
      INSERT OR IGNORE INTO direct_tabs(id, bot_id, project_id, title, kind, engine, model, thinking_level, sort_order, created_at, last_active_at)
      VALUES (?, ?, ?, 'AI 聊天', 'chat', ?, ?, ?, 0, ?, ?)
    `).run(
      input.tabId,
      botId,
      projId,
      botRow?.engine ?? 'pi',
      botRow?.model ?? '',
      botRow?.thinking_level ?? '',
      now,
      now,
    )
    const preview = compactHistoryPreview(input.text, 160) || (input.attachments?.length ? `[附件 ×${input.attachments.length}]` : '')
    const firstPreview = compactHistoryPreview(input.text, 64)
    db.prepare(`
      UPDATE direct_tabs
      SET archived = 0,
          message_count = COALESCE(message_count, 0) + 1,
          first_user_preview = COALESCE(first_user_preview, ?),
          last_message_preview = ?,
          last_message_time = ?,
          last_active_at = ?
      WHERE id = ?
    `).run(firstPreview || null, preview || null, time, now, input.tabId)
  }

  return {
    id,
    conversationId: input.conversationId,
    tabId: input.tabId,
    sender: 'me',
    text: input.text,
    time,
    routes,
    ...(input.attachments?.length ? { attachments: input.attachments } : {}),
    ...(storedTargetHosts ? { targetHosts: storedTargetHosts } : {}),
  }
}

export function insertAssistantMessage(
  db: Database.Database,
  input: { conversationId: string; tabId?: string; sender: string; text?: string; sourceMessageId?: string },
): Message {
  const id = crypto.randomUUID()
  const time = nowTimeLabel()
  const now = new Date().toISOString()
  const text = input.text ?? ''
  db.prepare(`
    INSERT INTO messages(id, conversation_id, tab_id, sender, text, time_label, label, routes_json, tools_json, approval_json, created_at, source_message_id)
    VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?)
  `).run(id, input.conversationId, input.tabId ?? null, input.sender, text, time, now, input.sourceMessageId ?? null)
  if (input.tabId) {
    db.prepare(`
      UPDATE direct_tabs
      SET message_count = COALESCE(message_count, 0) + 1,
          last_message_time = ?,
          last_active_at = ?
      WHERE id = ?
    `).run(time, now, input.tabId)
  }
  return {
    id,
    conversationId: input.conversationId,
    tabId: input.tabId,
    sender: input.sender,
    text,
    time,
    sourceMessageId: input.sourceMessageId,
    streaming: true,
  }
}

export function updateAssistantMessage(
  db: Database.Database,
  messageId: string,
  patch: { text?: string; tools?: Message['tools']; approval?: Message['approval']; failed?: boolean },
): void {
  const row = db.prepare('SELECT tab_id, text, tools_json, approval_json FROM messages WHERE id = ?').get(messageId) as
    | { tab_id: string | null; text: string; tools_json: string | null; approval_json: string | null }
    | undefined
  if (!row) return
  const nextText = patch.text !== undefined ? patch.text : row.text
  const nextTools = patch.tools !== undefined ? JSON.stringify(patch.tools) : row.tools_json
  const nextApproval = patch.approval !== undefined ? JSON.stringify(patch.approval) : row.approval_json
  db.prepare('UPDATE messages SET text = ?, tools_json = ?, approval_json = ? WHERE id = ?').run(
    nextText,
    nextTools,
    nextApproval,
    messageId,
  )
  if (patch.failed !== undefined) {
    db.prepare('UPDATE messages SET failed = ? WHERE id = ?').run(patch.failed ? 1 : 0, messageId)
  }
  if (row.tab_id && patch.text !== undefined && patch.text.trim()) {
    const preview = compactHistoryPreview(patch.text, 160)
    if (preview) {
      db.prepare('UPDATE direct_tabs SET last_message_preview = ?, last_active_at = ? WHERE id = ?').run(
        preview,
        new Date().toISOString(),
        row.tab_id,
      )
    }
  }
}

export function resolveApproval(
  db: Database.Database,
  messageId: string,
  decisionOrResolution: 'approved' | 'rejected' | InteractionResolution,
): Message | null {
  const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId) as Record<string, unknown> | undefined
  if (!row || !row.approval_json) return null
  const approval = safeJson<Message['approval']>(String(row.approval_json))
  if (!approval) return null
  const resolution: InteractionResolution =
    typeof decisionOrResolution === 'string'
      ? { kind: 'option', optionId: decisionOrResolution === 'approved' ? 'allow' : 'deny' }
      : decisionOrResolution
  const nextApproval = applyApprovalResolution(approval, resolution)
  db.prepare('UPDATE messages SET approval_json = ? WHERE id = ?').run(JSON.stringify(nextApproval), messageId)
  return {
    id: String(row.id),
    conversationId: String(row.conversation_id),
    tabId: row.tab_id ? String(row.tab_id) : undefined,
    sender: String(row.sender),
    text: String(row.text),
    time: String(row.time_label),
    routes: safeJson(row.routes_json as string | null),
    tools: safeJson(row.tools_json as string | null),
    approval: nextApproval,
  }
}
