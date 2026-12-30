import path from 'path'
import type Database from 'better-sqlite3'
import {
  DEFAULT_PROJECT_ID,
  DEFAULT_TOOL_POLICY,
  isProjectAssistantId,
  projectAssistantId,
  type ArtifactRef,
  type ContextSnapshotItem,
  type DirectTab,
  type HostConfig,
  type Message,
  type MessageAttachment,
  type MessageTargetHost,
  type Person,
  type Project,
  type ThinkingLevel,
  type ToolPermissionPolicy,
} from '../../../shared/types'
import type { BotFileStore } from '../file-store'

export type ProjectMeta = Omit<Project, 'memory'>

export const MAX_ROUTE_CONTEXT_ITEM_CHARS = 2000
export const MAX_ROUTE_CONTEXT_TOTAL_CHARS = 24000
export const MAX_ROUTE_ALL_SCAN_MESSAGES = 2000

export function hostMePerson(host: HostConfig): Person {
  const name = host.profileName?.trim() || host.name
  return {
    id: 'me',
    name,
    role: host.kind === 'remote' ? (host.address ?? '远程主机') : '本地主机',
    color: 'self',
    initials: host.profileInitials || Array.from(name)[0] || '主',
    online: true,
    avatarSeed: host.profileAvatarSeed,
    logo: host.profileLogo,
  }
}

export function compareMessageRowDesc(a: Record<string, unknown>, b: Record<string, unknown>): number {
  const ca = String(a.created_at ?? '')
  const cb = String(b.created_at ?? '')
  if (ca !== cb) return ca > cb ? -1 : 1
  const ra = Number(a._rowid ?? 0)
  const rb = Number(b._rowid ?? 0)
  return rb - ra
}

export function mergeTopMessageRows(
  rowsA: Array<Record<string, unknown>>,
  rowsB: Array<Record<string, unknown>>,
  maxRows: number,
): Array<Record<string, unknown>> {
  if (rowsB.length === 0) return rowsA.slice(0, maxRows)
  if (rowsA.length === 0) return rowsB.slice(0, maxRows)
  const merged = [...rowsA, ...rowsB]
  merged.sort(compareMessageRowDesc)
  return merged.slice(0, maxRows)
}

export function compactedContextItemLen(text: string): number {
  return text.length > MAX_ROUTE_CONTEXT_ITEM_CHARS ? MAX_ROUTE_CONTEXT_ITEM_CHARS + 6 : text.length
}

export function compactRouteContextItems(items: ContextSnapshotItem[]): ContextSnapshotItem[] {
  if (!items.length) return items
  const keptReversed: ContextSnapshotItem[] = []
  let total = 0
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    const raw = item.text ?? ''
    const trimmed =
      raw.length > MAX_ROUTE_CONTEXT_ITEM_CHARS
        ? `${raw.slice(0, MAX_ROUTE_CONTEXT_ITEM_CHARS)}…（已截断）`
        : raw
    const nextTotal = total + trimmed.length
    if (keptReversed.length > 0 && nextTotal > MAX_ROUTE_CONTEXT_TOTAL_CHARS) {
      break
    }
    total = nextTotal
    keptReversed.push({ ...item, text: trimmed })
  }
  return keptReversed.reverse()
}

export function formatFtsTrigramQuery(q: string): string {
  return `"${q.replace(/"/g, '""')}"`
}

export function nowTimeLabel(): string {
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date())
}

export function safeJson<T>(raw: string | null | undefined): T | undefined {
  if (!raw) return undefined
  try {
    return JSON.parse(raw) as T
  } catch {
    return undefined
  }
}

export function compactHistoryPreview(raw: string, maxLen = 140): string {
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, '[代码块]')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[#>*_~\[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return ''
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned
}

export function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`)
}

export function mapBotRow(r: Record<string, unknown>): Person {
  const id = String(r.id)
  let toolPolicy: ToolPermissionPolicy | undefined
  if (r.tool_policy_json) {
    try {
      toolPolicy = JSON.parse(String(r.tool_policy_json)) as ToolPermissionPolicy
    } catch {
      toolPolicy = { ...DEFAULT_TOOL_POLICY }
    }
  }
  const ownerProjectId = r.owner_project_id ? String(r.owner_project_id) : undefined
  const isTemplate =
    !id.startsWith('ga-') &&
    !isProjectAssistantId(id) &&
    !id.startsWith('sys-') &&
    !ownerProjectId &&
    (r.scope === 'global' || !r.scope)
  return {
    id,
    name: String(r.name),
    role: String(r.role ?? ''),
    color: String(r.color ?? 'blue'),
    initials: String(r.initials ?? '?'),
    online: Boolean(r.online),
    logo: r.logo ? String(r.logo) : undefined,
    avatarSeed: r.avatar_seed ? String(r.avatar_seed) : undefined,
    accessory: (r.accessory as Person['accessory']) ?? 'none',
    engine: String(r.engine ?? 'pi'),
    model: String(r.model ?? ''),
    thinkingLevel: (String(r.thinking_level ?? '') as ThinkingLevel) || '',
    cwd: r.cwd ? String(r.cwd) : undefined,
    toolPolicy,
    isTemplate,
    ownerProjectId,
  }
}

export function mapTabRow(r: Record<string, unknown>): DirectTab {
  return {
    id: String(r.id),
    botId: String(r.bot_id),
    projectId: r.project_id ? String(r.project_id) : DEFAULT_PROJECT_ID,
    title: String(r.title),
    kind: r.kind as 'chat' | 'terminal',
    engine: r.engine ? String(r.engine) : undefined,
    model: typeof r.model === 'string' ? r.model : undefined,
    thinkingLevel: typeof r.thinking_level === 'string' ? (r.thinking_level as ThinkingLevel) : undefined,
    cwd: r.cwd ? String(r.cwd) : undefined,
    branch: r.branch ? String(r.branch) : undefined,
    externalSessionId: r.external_session_id ? String(r.external_session_id) : undefined,
    sessionCwd: r.session_cwd ? String(r.session_cwd) : undefined,
    handoff: safeJson(r.handoff_json as string | null),
  }
}

export function mapMessageRow(
  fileStore: BotFileStore,
  r: Record<string, unknown>,
  arts?: ArtifactRef[],
): Message {
  const id = String(r.id)
  const rawAttachments = safeJson<MessageAttachment[]>(r.attachments_json as string | null)
  const attachments = rawAttachments?.length
    ? rawAttachments.map((a) => fileStore.hydrateAttachmentPreview(a))
    : undefined
  const targetHosts = safeJson<MessageTargetHost[]>(r.target_hosts_json as string | null)
  return {
    id,
    conversationId: String(r.conversation_id),
    tabId: r.tab_id ? String(r.tab_id) : undefined,
    sender: String(r.sender),
    text: String(r.text),
    time: String(r.time_label),
    label: r.label ? String(r.label) : undefined,
    ...(r.label === '计划模式' ? { planMode: true } : {}),
    sourceMessageId: r.source_message_id ? String(r.source_message_id) : undefined,
    failed: Boolean(r.failed),
    routes: safeJson(r.routes_json as string | null),
    tools: safeJson(r.tools_json as string | null),
    approval: safeJson(r.approval_json as string | null),
    ...(arts?.length ? { artifacts: arts } : {}),
    ...(attachments?.length ? { attachments } : {}),
    ...(targetHosts?.length ? { targetHosts } : {}),
  }
}

export function loadProjectMetaRow(db: Database.Database, r: Record<string, unknown>): ProjectMeta {
  const pid = String(r.id)
  const kind = r.kind === 'general' ? 'general' : 'project'
  let pBotIds: string[]
  if (kind === 'general') {
    const botRows = db.prepare('SELECT id, owner_project_id, scope FROM bots ORDER BY created_at ASC').all() as Array<Record<string, unknown>>
    const paId = projectAssistantId(pid)
    const hasPa = botRows.some((b) => String(b.id) === paId)
    const tplIds = botRows
      .filter((b) => {
        const bid = String(b.id)
        const ownerProjectId = b.owner_project_id ? String(b.owner_project_id) : undefined
        return !bid.startsWith('ga-') && !isProjectAssistantId(bid) && !bid.startsWith('sys-') && !ownerProjectId && (b.scope === 'global' || !b.scope)
      })
      .map((b) => String(b.id))
    pBotIds = hasPa ? [paId, ...tplIds] : tplIds
  } else {
    pBotIds = (
      db.prepare(`
        SELECT pb.bot_id FROM project_bots pb
        INNER JOIN bots b ON b.id = pb.bot_id
        WHERE pb.project_id = ?
        ORDER BY pb.sort_order ASC
      `).all(pid) as Array<{ bot_id: string }>
    ).map((b) => b.bot_id)
  }
  return {
    id: pid,
    name: String(r.name),
    kind,
    initials: String(r.initials ?? 'P'),
    logo: r.logo ? String(r.logo) : undefined,
    color: String(r.color ?? 'indigo'),
    hostId: r.host_id ? String(r.host_id) : 'local',
    rootPath: r.root_path ? String(r.root_path) : undefined,
    botIds: pBotIds,
  }
}

export function mapArtifactRow(r: Record<string, unknown>): ArtifactRef {
  const rawScope = r.share_scope ? String(r.share_scope) : 'message'
  const shareScope: ArtifactRef['shareScope'] =
    rawScope === 'bot' || rawScope === 'group' || rawScope === 'project' ? rawScope : 'message'
  const rawFormat = r.format ? String(r.format) : undefined
  const format: ArtifactRef['format'] =
    rawFormat === 'markdown' ||
    rawFormat === 'html' ||
    rawFormat === 'pdf' ||
    rawFormat === 'svg' ||
    rawFormat === 'code' ||
    rawFormat === 'file'
      ? rawFormat
      : undefined
  return {
    id: String(r.id),
    kind: r.kind as ArtifactRef['kind'],
    title: String(r.title),
    ref: String(r.ref),
    summary: String(r.summary ?? ''),
    access: r.access as 'read-only' | 'branch-from',
    producerBotId: String(r.producer_bot_id),
    preview: r.preview ? String(r.preview) : undefined,
    projectId: r.project_id ? String(r.project_id) : undefined,
    conversationId: r.conversation_id ? String(r.conversation_id) : undefined,
    tabId: r.tab_id ? String(r.tab_id) : undefined,
    messageId: r.message_id ? String(r.message_id) : undefined,
    format,
    filePath: r.file_path ? String(r.file_path) : undefined,
    hostId: r.host_id ? String(r.host_id) : 'local',
    shareScope,
    sharedBotId: r.shared_bot_id ? String(r.shared_bot_id) : undefined,
    sharedGroupId: r.shared_group_id ? String(r.shared_group_id) : undefined,
    createdAt: r.created_at ? String(r.created_at) : undefined,
    updatedAt: r.updated_at ? String(r.updated_at) : undefined,
  }
}

export function loadArtifactsForMessageIds(db: Database.Database, messageIds: string[]): Map<string, ArtifactRef[]> {
  const artifactsByMsg = new Map<string, ArtifactRef[]>()
  if (messageIds.length === 0) return artifactsByMsg
  const CHUNK = 400
  for (let i = 0; i < messageIds.length; i += CHUNK) {
    const slice = messageIds.slice(i, i + CHUNK)
    const placeholders = slice.map(() => '?').join(',')
    const rows = db
      .prepare(`SELECT * FROM artifacts WHERE message_id IN (${placeholders}) ORDER BY created_at ASC`)
      .all(...slice) as Array<Record<string, unknown>>
    for (const r of rows) {
      const msgId = r.message_id ? String(r.message_id) : ''
      if (!msgId) continue
      const list = artifactsByMsg.get(msgId) ?? []
      list.push(mapArtifactRow(r))
      artifactsByMsg.set(msgId, list)
    }
  }
  return artifactsByMsg
}

export function extractAttachmentPaths(rows: Array<{ attachments_json?: unknown }>): string[] {
  const paths: string[] = []
  for (const row of rows) {
    const atts = safeJson<MessageAttachment[]>(row.attachments_json as string | null)
    if (!atts?.length) continue
    for (const att of atts) {
      if (att.path) paths.push(att.path)
    }
  }
  return paths
}

export function pruneUnreferencedAttachments(
  db: Database.Database,
  fileStore: BotFileStore,
  candidatePaths: string[],
): number {
  if (!candidatePaths.length) return 0
  const remainingRows = db
    .prepare('SELECT attachments_json FROM messages WHERE attachments_json IS NOT NULL')
    .all() as Array<{ attachments_json: string | null }>
  const referenced = new Set(extractAttachmentPaths(remainingRows).map((p) => path.resolve(p)))
  const orphans = candidatePaths.filter((p) => !referenced.has(path.resolve(p)))
  return fileStore.removeAttachmentFiles(orphans)
}
