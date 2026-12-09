import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import Database from 'better-sqlite3'
import {
  DEFAULT_PROJECT_ID,
  DEFAULT_TOOL_POLICY,
  GENERAL_PROJECT_ID,
  INITIAL_MESSAGE_PAGE_SIZE,
  defaultTabId,
  directConvId,
  messageBucketKey,
  parseRecentContextCount,
  type ArtifactRef,
  type BotPaneState,
  type ContextScope,
  type ContextSnapshotItem,
  type Conversation,
  type DirectTab,
  type GroupDraft,
  type HostConfig,
  type HostDbSnapshot,
  type InteractionResolution,
  type Message,
  type MessageAttachment,
  type MessageTargetHost,
  type Person,
  type Project,
  type RoutePreview,
  type ThinkingLevel,
  type ToolPermissionPolicy,
} from '../../shared/types'
import { applyApprovalResolution } from '../../shared/interactions'
import { resolveGroupRouteModel } from '../router/group-route-model'
import type {
  CreateBotInput,
  CreateGroupInput,
  CreateProjectInput,
  LoadOlderMessagesInput,
  LoadOlderMessagesResult,
  RestoredSessionResult,
  SendMessageInput,
  SessionHistoryItem,
  UpdateProjectPatch,
} from '../../shared/ipc'
import type { BotFileStore } from './file-store'

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bots (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT 'blue',
  initials TEXT NOT NULL,
  online INTEGER NOT NULL DEFAULT 1,
  logo TEXT,
  avatar_seed TEXT,
  accessory TEXT NOT NULL DEFAULT 'none',
  engine TEXT NOT NULL DEFAULT 'pi',
  model TEXT NOT NULL DEFAULT '',
  cwd TEXT,
  tool_policy_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('group', 'direct')),
  name TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  logo TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  unread INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (conversation_id, member_id)
);

CREATE TABLE IF NOT EXISTS direct_tabs (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('chat', 'terminal')),
  cwd TEXT,
  branch TEXT,
  external_session_id TEXT,
  handoff_json TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bot_panes (
  bot_id TEXT PRIMARY KEY REFERENCES bots(id) ON DELETE CASCADE,
  active_tab_id TEXT NOT NULL,
  split_tab_id TEXT
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  tab_id TEXT,
  sender TEXT NOT NULL,
  text TEXT NOT NULL,
  time_label TEXT NOT NULL,
  label TEXT,
  routes_json TEXT,
  tools_json TEXT,
  approval_json TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_conv_tab_created
  ON messages(conversation_id, tab_id, created_at);

CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
  producer_bot_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('doc', 'commit', 'worktree', 'file')),
  title TEXT NOT NULL,
  ref TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  access TEXT NOT NULL CHECK (access IN ('read-only', 'branch-from')),
  preview TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_artifacts_conv_created
  ON artifacts(conversation_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_artifacts_message
  ON artifacts(message_id);

CREATE INDEX IF NOT EXISTS idx_messages_tab_created
  ON messages(tab_id, created_at DESC);
`

export type ProjectMeta = Omit<Project, 'memory'>

export interface HostStore {
  loadSnapshot(host: HostConfig): Promise<HostDbSnapshot>
  getActiveProjectId(host: HostConfig): Promise<string>
  getProject(host: HostConfig, projectId?: string): Promise<ProjectMeta | undefined>
  listProjectMetas(host: HostConfig): Promise<{ activeProjectId: string; projects: ProjectMeta[] }>
  getBot(host: HostConfig, botId: string): Promise<Person | undefined>
  getPeopleByIds(host: HostConfig, ids: string[]): Promise<Record<string, Person>>
  listBotIds(host: HostConfig): Promise<string[]>
  getConversation(host: HostConfig, conversationId: string): Promise<Conversation | undefined>
  getDirectTab(host: HostConfig, tabId: string): Promise<DirectTab | undefined>
  listBotDirectTabs(host: HostConfig, botId: string): Promise<DirectTab[]>
  getMessageById(host: HostConfig, messageId: string): Promise<Message | undefined>
  getLatestGroupReply(host: HostConfig, sourceMessageId: string, botId: string): Promise<Message | undefined>
  getDirectTabMessages(host: HostConfig, conversationId: string, tabId: string, defaultTid: string): Promise<Message[]>
  getRecentDirectProgressMessages(
    host: HostConfig,
    conversationId: string,
    preferredTabIds: string[],
    limit: number,
  ): Promise<Message[]>
  createProject(host: HostConfig, input: CreateProjectInput): Promise<{
    project: Project
    group?: Conversation
    assistantBot?: Person
    clonedBots: Person[]
    conversations: Conversation[]
    defaultTabs: DirectTab[]
    soul: Record<string, string>
    memory: Record<string, string>
  }>
  updateProject(host: HostConfig, projectId: string, patch: UpdateProjectPatch): Promise<Project>
  resetProjectsHost(host: HostConfig, removedHostId: string): Promise<void>
  deleteProject(host: HostConfig, projectId: string): Promise<void>
  reorderProjects(host: HostConfig, projectIds: string[]): Promise<void>
  toggleProjectBot(host: HostConfig, projectId: string, botId: string): Promise<Project>
  cloneTemplateBot(
    host: HostConfig,
    projectId: string,
    templateBotId: string,
  ): Promise<{
    project: Project
    bot: Person
    conversation: Conversation
    defaultTab: DirectTab
    soul: string
    memory: string
  }>
  setActiveProject(host: HostConfig, projectId: string): Promise<void>
  createBot(host: HostConfig, input: CreateBotInput): Promise<{ bot: Person; conversation: Conversation; defaultTab: DirectTab }>
  updateBot(host: HostConfig, botId: string, patch: Partial<Person>): Promise<Person>
  deleteBot(host: HostConfig, botId: string): Promise<void>
  createGroup(host: HostConfig, input: CreateGroupInput): Promise<{ group: Conversation; assistantBot: Person }>
  updateGroup(host: HostConfig, groupId: string, patch: GroupDraft): Promise<Conversation>
  deleteGroup(host: HostConfig, groupId: string): Promise<void>
  deleteArtifact(host: HostConfig, artifactId: string): Promise<void>
  markRead(host: HostConfig, conversationId: string): Promise<void>
  upsertTab(host: HostConfig, tab: DirectTab): Promise<DirectTab>
  closeTab(host: HostConfig, botId: string, tabId: string): Promise<void>
  listSessionHistory(
    host: HostConfig,
    input: { projectId: string; botId: string; query?: string },
  ): Promise<SessionHistoryItem[]>
  restoreSession(host: HostConfig, botId: string, tabId: string): Promise<RestoredSessionResult | null>
  deleteSession(host: HostConfig, botId: string, tabId: string): Promise<void>
  loadOlderMessages(host: HostConfig, input: LoadOlderMessagesInput): Promise<LoadOlderMessagesResult>
  updatePaneState(host: HostConfig, botId: string, pane: BotPaneState): Promise<void>
  sendMessage(host: HostConfig, input: SendMessageInput): Promise<Message>
  insertAssistantMessage(host: HostConfig, input: { conversationId: string; tabId?: string; sender: string; text?: string; sourceMessageId?: string }): Promise<Message>
  updateAssistantMessage(host: HostConfig, messageId: string, patch: { text?: string; tools?: Message['tools']; approval?: Message['approval']; failed?: boolean }): Promise<void>
  updateTabSessionId(host: HostConfig, tabId: string, externalSessionId: string): Promise<void>
  resolveApproval(
    host: HostConfig,
    messageId: string,
    decisionOrResolution: 'approved' | 'rejected' | InteractionResolution,
  ): Promise<Message | null>
  checkpointAndCloseAll(): void
  closeHost(hostId: string): void
  setDataDir(nextDataDir: string): void
}

function hostMePerson(host: HostConfig): Person {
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

const MAX_ROUTE_CONTEXT_ITEM_CHARS = 2000
const MAX_ROUTE_CONTEXT_TOTAL_CHARS = 24000
const MAX_ROUTE_ALL_SCAN_MESSAGES = 2000

function compareMessageRowDesc(a: Record<string, unknown>, b: Record<string, unknown>): number {
  const ca = String(a.created_at ?? '')
  const cb = String(b.created_at ?? '')
  if (ca !== cb) return ca > cb ? -1 : 1
  const ra = Number(a._rowid ?? 0)
  const rb = Number(b._rowid ?? 0)
  return rb - ra
}

function mergeTopMessageRows(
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

function compactedContextItemLen(text: string): number {
  return text.length > MAX_ROUTE_CONTEXT_ITEM_CHARS ? MAX_ROUTE_CONTEXT_ITEM_CHARS + 6 : text.length
}

function compactRouteContextItems(items: ContextSnapshotItem[]): ContextSnapshotItem[] {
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

function formatFtsTrigramQuery(q: string): string {
  return `"${q.replace(/"/g, '""')}"`
}

function nowTimeLabel(): string {
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date())
}

function safeJson<T>(raw: string | null | undefined): T | undefined {
  if (!raw) return undefined
  try {
    return JSON.parse(raw) as T
  } catch {
    return undefined
  }
}

function compactHistoryPreview(raw: string, maxLen = 140): string {
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, '[代码块]')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[#>*_~\[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return ''
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned
}

function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`)
}

export class LocalSqliteHostStore implements HostStore {
  private dataDir: string
  private readonly fileStore: BotFileStore
  private dbs = new Map<string, Database.Database>()

  constructor(dataDir: string, fileStore: BotFileStore) {
    this.dataDir = dataDir
    this.fileStore = fileStore
  }

  setDataDir(nextDataDir: string): void {
    this.checkpointAndCloseAll()
    this.dataDir = nextDataDir
  }

  private getDbPath(hostId: string): string {
    return path.join(this.fileStore.getHostDir(hostId), 'bot-chat.sqlite')
  }

  private openDb(host: HostConfig): Database.Database {
    const cached = this.dbs.get(host.id)
    if (cached) return cached

    const hostDir = this.fileStore.getHostDir(host.id)
    fs.mkdirSync(hostDir, { recursive: true })
    const dbPath = this.getDbPath(host.id)
    const db = new Database(dbPath)
    db.pragma('journal_mode = WAL')
    db.pragma('synchronous = NORMAL')
    db.pragma('foreign_keys = ON')
    db.pragma('busy_timeout = 5000')
    db.exec(SCHEMA_SQL)

    const migrated = db.prepare('SELECT version FROM schema_migrations WHERE version = 1').get()
    if (!migrated) {
      this.seedInitialData(db, host)
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (1, ?)').run(new Date().toISOString())
    }

    const migratedV2 = db.prepare('SELECT version FROM schema_migrations WHERE version = 2').get()
    if (!migratedV2) {
      const cols = db.prepare('PRAGMA table_info(bots)').all() as Array<{ name: string }>
      if (!cols.some((c) => c.name === 'tool_policy_json')) {
        db.exec('ALTER TABLE bots ADD COLUMN tool_policy_json TEXT')
      }
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (2, ?)').run(new Date().toISOString())
    }

    const migratedV3 = db.prepare('SELECT version FROM schema_migrations WHERE version = 3').get()
    if (!migratedV3) {
      const now = new Date().toISOString()
      db.exec(`
        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('general', 'project')),
          initials TEXT NOT NULL,
          logo TEXT,
          color TEXT NOT NULL DEFAULT 'indigo',
          root_path TEXT,
          is_active INTEGER NOT NULL DEFAULT 0,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS project_bots (
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
          sort_order INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (project_id, bot_id)
        );
        CREATE TABLE IF NOT EXISTS project_bot_panes (
          pane_key TEXT PRIMARY KEY,
          active_tab_id TEXT NOT NULL,
          split_tab_id TEXT
        );
      `)
      const botCols = db.prepare('PRAGMA table_info(bots)').all() as Array<{ name: string }>
      if (!botCols.some((c) => c.name === 'scope')) {
        db.exec("ALTER TABLE bots ADD COLUMN scope TEXT NOT NULL DEFAULT 'global'")
      }
      if (!botCols.some((c) => c.name === 'owner_project_id')) {
        db.exec('ALTER TABLE bots ADD COLUMN owner_project_id TEXT')
      }
      const convCols = db.prepare('PRAGMA table_info(conversations)').all() as Array<{ name: string }>
      if (!convCols.some((c) => c.name === 'project_id')) {
        db.exec('ALTER TABLE conversations ADD COLUMN project_id TEXT')
      }
      const tabCols = db.prepare('PRAGMA table_info(direct_tabs)').all() as Array<{ name: string }>
      if (!tabCols.some((c) => c.name === 'project_id')) {
        db.exec('ALTER TABLE direct_tabs ADD COLUMN project_id TEXT')
      }

      // Seed only the general workspace as the active project (no demo project preset)
      db.prepare(`
        INSERT OR IGNORE INTO projects(id, name, kind, initials, logo, color, root_path, is_active, sort_order, created_at, updated_at)
        VALUES (?, '通用空间', 'general', '通', NULL, 'zinc', NULL, 1, 0, ?, ?)
      `).run(GENERAL_PROJECT_ID, now, now)

      // Rows created before projects existed land in the general workspace
      db.prepare('UPDATE conversations SET project_id = ? WHERE project_id IS NULL').run(GENERAL_PROJECT_ID)
      db.prepare('UPDATE direct_tabs SET project_id = ? WHERE project_id IS NULL').run(GENERAL_PROJECT_ID)
      db.exec(`
        INSERT OR IGNORE INTO project_bot_panes(pane_key, active_tab_id, split_tab_id)
        SELECT bot_id, active_tab_id, split_tab_id FROM bot_panes
      `)
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (3, ?)').run(now)
    }

    const migratedV4 = db.prepare('SELECT version FROM schema_migrations WHERE version = 4').get()
    if (!migratedV4) {
      const now = new Date().toISOString()
      const assistantId = 'group-assistant'
      const assistantSoul =
        '# 群助手\n\n负责整理群聊讨论结论、提炼待办事项，并维护当前项目的共享记忆（MEMORY.md）与群产物。回复简洁、结构化，不直接修改业务源码。'
      db.prepare(`
        INSERT OR IGNORE INTO bots(id, name, role, color, initials, online, logo, avatar_seed, accessory, engine, model, cwd, scope, owner_project_id, created_at, updated_at)
        VALUES (?, '群助手', '整理讨论 · 维护项目记忆', 'green', '助', 1, NULL, 'beam:mint', 'sparkle', 'pi', '', NULL, 'global', NULL, ?, ?)
      `).run(assistantId, now, now)

      const projs = db.prepare("SELECT id FROM projects WHERE kind = 'project'").all() as Array<{ id: string }>
      for (const p of projs) {
        const cnt = (db.prepare('SELECT COUNT(*) AS cnt FROM project_bots WHERE project_id = ?').get(p.id) as { cnt: number }).cnt
        db.prepare('INSERT OR IGNORE INTO project_bots(project_id, bot_id, sort_order) VALUES (?, ?, ?)').run(p.id, assistantId, cnt)
      }

      const groups = db.prepare("SELECT id FROM conversations WHERE kind = 'group'").all() as Array<{ id: string }>
      for (const g of groups) {
        const cnt = (db.prepare('SELECT COUNT(*) AS cnt FROM conversation_members WHERE conversation_id = ?').get(g.id) as { cnt: number }).cnt
        db.prepare('INSERT OR IGNORE INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, ?)').run(g.id, assistantId, cnt)
        const botCnt = (db.prepare("SELECT COUNT(*) AS cnt FROM conversation_members WHERE conversation_id = ? AND member_id != 'me'").get(g.id) as { cnt: number }).cnt
        db.prepare('UPDATE conversations SET subtitle = ? WHERE id = ?').run(`${botCnt} 个 bot · 1 位成员`, g.id)
      }

      this.fileStore.ensureBotWorkspace(host.id, assistantId, assistantSoul, '')
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (4, ?)').run(now)
    }

    const migratedV5 = db.prepare('SELECT version FROM schema_migrations WHERE version = 5').get()
    if (!migratedV5) {
      const now = new Date().toISOString()
      // Rebuild bots table without UNIQUE constraint on name so each group can own its dedicated "群助手"
      db.pragma('foreign_keys = OFF')
      const tx = db.transaction(() => {
        db.exec(`
          CREATE TABLE bots_v5 (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT '',
            color TEXT NOT NULL DEFAULT 'blue',
            initials TEXT NOT NULL,
            online INTEGER NOT NULL DEFAULT 1,
            logo TEXT,
            avatar_seed TEXT,
            accessory TEXT NOT NULL DEFAULT 'none',
            engine TEXT NOT NULL DEFAULT 'pi',
            model TEXT NOT NULL DEFAULT '',
            cwd TEXT,
            tool_policy_json TEXT,
            scope TEXT NOT NULL DEFAULT 'global',
            owner_project_id TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          INSERT INTO bots_v5(id, name, role, color, initials, online, logo, avatar_seed, accessory, engine, model, cwd, tool_policy_json, scope, owner_project_id, created_at, updated_at)
          SELECT id, name, role, color, initials, online, logo, avatar_seed, accessory, engine, model, cwd, tool_policy_json, COALESCE(scope, 'global'), owner_project_id, created_at, updated_at FROM bots;
          DROP TABLE bots;
          ALTER TABLE bots_v5 RENAME TO bots;
        `)

        // Remove old global group-assistant created in v4
        db.prepare("DELETE FROM conversation_members WHERE member_id = 'group-assistant'").run()
        db.prepare("DELETE FROM project_bots WHERE bot_id = 'group-assistant'").run()
        db.prepare("DELETE FROM bots WHERE id = 'group-assistant'").run()

        // Create a dedicated per-group "群助手" placed directly below "me" (sort_order = 1)
        const groups = db.prepare("SELECT id, name, project_id FROM conversations WHERE kind = 'group'").all() as Array<{
          id: string
          name: string
          project_id: string | null
        }>
        for (const g of groups) {
          const gaId = `ga-${g.id}`
          const projId = g.project_id ?? DEFAULT_PROJECT_ID
          db.prepare(`
            INSERT OR IGNORE INTO bots(id, name, role, color, initials, online, logo, avatar_seed, accessory, engine, model, cwd, scope, owner_project_id, created_at, updated_at)
            VALUES (?, '群助手', '整理讨论 · 维护项目记忆', 'green', '助', 1, NULL, 'beam:mint', 'sparkle', 'pi', '', NULL, 'project', ?, ?, ?)
          `).run(gaId, projId, now, now)

          const existingMembers = (
            db
              .prepare('SELECT member_id FROM conversation_members WHERE conversation_id = ? ORDER BY sort_order ASC')
              .all(g.id) as Array<{ member_id: string }>
          )
            .map((m) => m.member_id)
            .filter((m) => m !== 'me' && m !== gaId)

          const ordered = ['me', gaId, ...existingMembers]
          db.prepare('DELETE FROM conversation_members WHERE conversation_id = ?').run(g.id)
          ordered.forEach((m, idx) => {
            db.prepare('INSERT INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, ?)').run(g.id, m, idx)
          })
          db.prepare('UPDATE conversations SET subtitle = ? WHERE id = ?').run(`${ordered.length - 1} 个 bot · 1 位成员`, g.id)

          const soul = `# 群助手\n\n负责「${g.name}」的讨论整理、每日汇报、待办追踪，以及维护当前项目的共享记忆（MEMORY.md）与群产物。回复简洁、结构化，不直接修改业务源码。`
          this.fileStore.ensureBotWorkspace(host.id, gaId, soul, '')
        }
        db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (5, ?)').run(now)
      })
      tx()
      db.pragma('foreign_keys = ON')
      this.fileStore.removeBotWorkspace(host.id, 'group-assistant')
    }

    const migratedV6 = db.prepare('SELECT version FROM schema_migrations WHERE version = 6').get()
    if (!migratedV6) {
      const botCols = db.prepare('PRAGMA table_info(bots)').all() as Array<{ name: string }>
      if (!botCols.some((c) => c.name === 'thinking_level')) {
        db.exec("ALTER TABLE bots ADD COLUMN thinking_level TEXT NOT NULL DEFAULT ''")
      }
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (6, ?)').run(new Date().toISOString())
    }

    const migratedV7 = db.prepare('SELECT version FROM schema_migrations WHERE version = 7').get()
    if (!migratedV7) {
      const projCols = db.prepare('PRAGMA table_info(projects)').all() as Array<{ name: string }>
      if (!projCols.some((c) => c.name === 'host_id')) {
        db.exec("ALTER TABLE projects ADD COLUMN host_id TEXT NOT NULL DEFAULT 'local'")
      }
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (7, ?)').run(new Date().toISOString())
    }

    const migratedV8 = db.prepare('SELECT version FROM schema_migrations WHERE version = 8').get()
    if (!migratedV8) {
      const msgCols = db.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>
      if (!msgCols.some((c) => c.name === 'attachments_json')) {
        db.exec('ALTER TABLE messages ADD COLUMN attachments_json TEXT')
      }
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (8, ?)').run(new Date().toISOString())
    }

    const migratedV9 = db.prepare('SELECT version FROM schema_migrations WHERE version = 9').get()
    if (!migratedV9) {
      const tabCols = db.prepare('PRAGMA table_info(direct_tabs)').all() as Array<{ name: string }>
      const colNames = new Set(tabCols.map((c) => c.name))
      if (!colNames.has('archived')) db.exec('ALTER TABLE direct_tabs ADD COLUMN archived INTEGER NOT NULL DEFAULT 0')
      if (!colNames.has('message_count')) db.exec('ALTER TABLE direct_tabs ADD COLUMN message_count INTEGER NOT NULL DEFAULT 0')
      if (!colNames.has('first_user_preview')) db.exec('ALTER TABLE direct_tabs ADD COLUMN first_user_preview TEXT')
      if (!colNames.has('last_message_preview')) db.exec('ALTER TABLE direct_tabs ADD COLUMN last_message_preview TEXT')
      if (!colNames.has('last_message_time')) db.exec('ALTER TABLE direct_tabs ADD COLUMN last_message_time TEXT')
      if (!colNames.has('last_active_at')) db.exec('ALTER TABLE direct_tabs ADD COLUMN last_active_at TEXT')
      db.exec('CREATE INDEX IF NOT EXISTS idx_direct_tabs_history ON direct_tabs(project_id, bot_id, last_active_at DESC)')

      // Backfill summary metadata for existing tabs in one pass
      const existingTabs = db.prepare('SELECT id, created_at FROM direct_tabs').all() as Array<{
        id: string
        created_at: string
      }>
      const countStmt = db.prepare('SELECT COUNT(*) AS cnt FROM messages WHERE tab_id = ?')
      const firstUserStmt = db.prepare(
        "SELECT text FROM messages WHERE tab_id = ? AND sender = 'me' AND TRIM(text) != '' ORDER BY created_at ASC LIMIT 1",
      )
      const lastMsgStmt = db.prepare(
        'SELECT text, time_label, created_at FROM messages WHERE tab_id = ? ORDER BY created_at DESC LIMIT 1',
      )
      const updateStmt = db.prepare(`
        UPDATE direct_tabs
        SET message_count = ?, first_user_preview = ?, last_message_preview = ?, last_message_time = ?, last_active_at = ?
        WHERE id = ?
      `)
      const backfillTx = db.transaction(() => {
        for (const t of existingTabs) {
          const cnt = (countStmt.get(t.id) as { cnt: number }).cnt
          const firstUser = firstUserStmt.get(t.id) as { text: string } | undefined
          const lastMsg = lastMsgStmt.get(t.id) as { text: string; time_label: string; created_at: string } | undefined
          updateStmt.run(
            cnt,
            firstUser?.text ? compactHistoryPreview(firstUser.text, 64) : null,
            lastMsg?.text ? compactHistoryPreview(lastMsg.text, 160) : null,
            lastMsg?.time_label ?? null,
            lastMsg?.created_at ?? t.created_at,
            t.id,
          )
        }
      })
      backfillTx()
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (9, ?)').run(new Date().toISOString())
    }

    const migratedV10 = db.prepare('SELECT version FROM schema_migrations WHERE version = 10').get()
    if (!migratedV10) {
      const tabCols = db.prepare('PRAGMA table_info(direct_tabs)').all() as Array<{ name: string }>
      if (!tabCols.some((c) => c.name === 'engine')) {
        db.exec('ALTER TABLE direct_tabs ADD COLUMN engine TEXT')
      }
      if (!tabCols.some((c) => c.name === 'model')) {
        db.exec('ALTER TABLE direct_tabs ADD COLUMN model TEXT')
      }
      if (!tabCols.some((c) => c.name === 'thinking_level')) {
        db.exec('ALTER TABLE direct_tabs ADD COLUMN thinking_level TEXT')
      }
      db.exec(`
        UPDATE direct_tabs
        SET engine = COALESCE(engine, (SELECT b.engine FROM bots b WHERE b.id = direct_tabs.bot_id)),
            model = COALESCE(model, (SELECT b.model FROM bots b WHERE b.id = direct_tabs.bot_id)),
            thinking_level = COALESCE(thinking_level, (SELECT b.thinking_level FROM bots b WHERE b.id = direct_tabs.bot_id))
        WHERE kind = 'chat'
      `)
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (10, ?)').run(new Date().toISOString())
    }

    const migratedV11 = db.prepare('SELECT version FROM schema_migrations WHERE version = 11').get()
    if (!migratedV11) {
      const now = new Date().toISOString()
      db.prepare(
        "UPDATE projects SET name = 'Bot 库', initials = '库', updated_at = ? WHERE id = ? AND name = '通用空间'",
      ).run(now, GENERAL_PROJECT_ID)
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (11, ?)').run(now)
    }

    const migratedV12 = db.prepare('SELECT version FROM schema_migrations WHERE version = 12').get()
    if (!migratedV12) {
      const now = new Date().toISOString()
      // Bot templates must no longer be shared by projects: unlink them from existing projects & project groups.
      // Non-destructive: chat history rows are kept; template bots stay in the template library.
      const templateIds = (
        db
          .prepare(
            "SELECT id FROM bots WHERE id NOT LIKE 'ga-%' AND owner_project_id IS NULL AND COALESCE(scope, 'global') = 'global'",
          )
          .all() as Array<{ id: string }>
      ).map((r) => r.id)
      const linked = templateIds.length
        ? (db
            .prepare(
              `SELECT COUNT(*) AS cnt FROM project_bots WHERE bot_id IN (${templateIds.map(() => '?').join(',')})`,
            )
            .get(...templateIds) as { cnt: number }).cnt
        : 0
      if (linked > 0) {
        try {
          const backupPath = path.join(hostDir, `bot-chat.pre-v12-${Date.now()}.sqlite`)
          db.exec(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`)
        } catch {
          // Non-fatal: continue migration even if backup fails
        }
      }
      const tx = db.transaction(() => {
        if (templateIds.length) {
          const placeholders = templateIds.map(() => '?').join(',')
          db.prepare(`DELETE FROM project_bots WHERE bot_id IN (${placeholders})`).run(...templateIds)
          db.prepare(`
            DELETE FROM conversation_members
            WHERE member_id IN (${placeholders})
              AND conversation_id IN (
                SELECT id FROM conversations WHERE kind = 'group' AND COALESCE(project_id, '') != ?
              )
          `).run(...templateIds, GENERAL_PROJECT_ID)
          const groups = db.prepare("SELECT id FROM conversations WHERE kind = 'group'").all() as Array<{ id: string }>
          const countStmt = db.prepare(
            "SELECT COUNT(*) AS cnt FROM conversation_members WHERE conversation_id = ? AND member_id != 'me'",
          )
          const updateSub = db.prepare('UPDATE conversations SET subtitle = ? WHERE id = ?')
          for (const g of groups) {
            const row = countStmt.get(g.id) as { cnt: number }
            updateSub.run(`${row.cnt} 个 bot · 1 位成员`, g.id)
          }
        }
        db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (12, ?)').run(now)
      })
      tx()
    }

    const migratedV13 = db.prepare('SELECT version FROM schema_migrations WHERE version = 13').get()
    if (!migratedV13) {
      const now = new Date().toISOString()
      db.transaction(() => {
        db.prepare("UPDATE projects SET name = 'Bot 库', initials = '库', updated_at = ? WHERE id = ? AND name = 'Bot 模板'")
          .run(now, GENERAL_PROJECT_ID)
        db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (13, ?)').run(now)
      })()
    }

    const messageCols = db.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>
    if (!messageCols.some((column) => column.name === 'source_message_id')) {
      db.exec('ALTER TABLE messages ADD COLUMN source_message_id TEXT')
    }
    if (!messageCols.some((column) => column.name === 'failed')) {
      db.exec('ALTER TABLE messages ADD COLUMN failed INTEGER NOT NULL DEFAULT 0')
    }
    if (!messageCols.some((column) => column.name === 'target_hosts_json')) {
      db.exec('ALTER TABLE messages ADD COLUMN target_hosts_json TEXT')
    }

    const migratedV14 = db.prepare('SELECT version FROM schema_migrations WHERE version = 14').get()
    if (!migratedV14) {
      const now = new Date().toISOString()
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_artifacts_message ON artifacts(message_id);
        CREATE INDEX IF NOT EXISTS idx_messages_source_sender ON messages(source_message_id, sender);
        CREATE INDEX IF NOT EXISTS idx_messages_tab_created ON messages(tab_id, created_at DESC);
      `)
      try {
        db.exec(`
          CREATE VIRTUAL TABLE IF NOT EXISTS direct_tabs_fts USING fts5(
            title,
            first_user_preview,
            last_message_preview,
            branch,
            content='direct_tabs',
            content_rowid='rowid',
            tokenize='trigram'
          );
          CREATE TRIGGER IF NOT EXISTS direct_tabs_fts_ai AFTER INSERT ON direct_tabs BEGIN
            INSERT INTO direct_tabs_fts(rowid, title, first_user_preview, last_message_preview, branch)
            VALUES (new.rowid, COALESCE(new.title, ''), COALESCE(new.first_user_preview, ''), COALESCE(new.last_message_preview, ''), COALESCE(new.branch, ''));
          END;
          CREATE TRIGGER IF NOT EXISTS direct_tabs_fts_ad AFTER DELETE ON direct_tabs BEGIN
            INSERT INTO direct_tabs_fts(direct_tabs_fts, rowid, title, first_user_preview, last_message_preview, branch)
            VALUES ('delete', old.rowid, COALESCE(old.title, ''), COALESCE(old.first_user_preview, ''), COALESCE(old.last_message_preview, ''), COALESCE(old.branch, ''));
          END;
          CREATE TRIGGER IF NOT EXISTS direct_tabs_fts_au AFTER UPDATE OF title, first_user_preview, last_message_preview, branch ON direct_tabs BEGIN
            INSERT INTO direct_tabs_fts(direct_tabs_fts, rowid, title, first_user_preview, last_message_preview, branch)
            VALUES ('delete', old.rowid, COALESCE(old.title, ''), COALESCE(old.first_user_preview, ''), COALESCE(old.last_message_preview, ''), COALESCE(old.branch, ''));
            INSERT INTO direct_tabs_fts(rowid, title, first_user_preview, last_message_preview, branch)
            VALUES (new.rowid, COALESCE(new.title, ''), COALESCE(new.first_user_preview, ''), COALESCE(new.last_message_preview, ''), COALESCE(new.branch, ''));
          END;
          INSERT INTO direct_tabs_fts(direct_tabs_fts) VALUES('rebuild');
        `)
      } catch {
        // Non-fatal: fall back to LIKE search when FTS5/trigram is unavailable
      }
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (14, ?)').run(now)
    }
    this.dbs.set(host.id, db)
    return db
  }

  private seedInitialData(db: Database.Database, host: HostConfig): void {
    const now = new Date().toISOString()
    const insertBot = db.prepare(`
      INSERT INTO bots(id, name, role, color, initials, online, logo, avatar_seed, accessory, engine, model, cwd, created_at, updated_at)
      VALUES (@id, @name, @role, @color, @initials, @online, @logo, @avatarSeed, @accessory, @engine, @model, @cwd, @now, @now)
    `)

    const tx = db.transaction(() => {
      const bots =
        host.id === 'local'
          ? [
              { id: 'design', name: '设计', role: '产品与交互', color: 'coral', initials: '设', online: 1, logo: null, avatarSeed: 'beam:coral', accessory: 'palette', engine: 'pi', model: '', cwd: null, soul: '负责产品体验与交互设计，明确需求和验收标准。' },
              { id: 'audit', name: '安全审计', role: '审查与风险', color: 'green', initials: '审', online: 1, logo: null, avatarSeed: 'beam:mint', accessory: 'shield', engine: 'pi', model: '', cwd: null, soul: '负责安全审查和风险评估。' },
            ]
          : []

      // Direct conversations & "主会话" tabs are provisioned on demand by the renderer,
      // so only the bot identities and their SOUL.md workspaces need seeding here.
      for (const b of bots) {
        insertBot.run({ ...b, now })
        this.fileStore.ensureBotWorkspace(host.id, b.id, b.soul, '')
      }
    })
    tx()
  }

  private mapBotRow(r: Record<string, unknown>): Person {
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
    const isTemplate = !id.startsWith('ga-') && !ownerProjectId && (r.scope === 'global' || !r.scope)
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

  private mapTabRow(r: Record<string, unknown>): DirectTab {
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
      handoff: safeJson(r.handoff_json as string | null),
    }
  }

  private mapMessageRow(r: Record<string, unknown>, arts?: ArtifactRef[]): Message {
    const id = String(r.id)
    const rawAttachments = safeJson<MessageAttachment[]>(r.attachments_json as string | null)
    const attachments = rawAttachments?.length
      ? rawAttachments.map((a) => this.fileStore.hydrateAttachmentPreview(a))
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

  private loadProjectMetaRow(db: Database.Database, r: Record<string, unknown>): ProjectMeta {
    const pid = String(r.id)
    const kind = r.kind === 'general' ? 'general' : 'project'
    let pBotIds: string[]
    if (kind === 'general') {
      const botRows = db.prepare('SELECT id, owner_project_id, scope FROM bots ORDER BY created_at ASC').all() as Array<Record<string, unknown>>
      pBotIds = botRows
        .filter((b) => {
          const bid = String(b.id)
          const ownerProjectId = b.owner_project_id ? String(b.owner_project_id) : undefined
          return !bid.startsWith('ga-') && !ownerProjectId && (b.scope === 'global' || !b.scope)
        })
        .map((b) => String(b.id))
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

  async getActiveProjectId(host: HostConfig): Promise<string> {
    const db = this.openDb(host)
    const active = db.prepare('SELECT id FROM projects WHERE is_active = 1 LIMIT 1').get() as { id: string } | undefined
    if (active?.id) return active.id
    const first = db.prepare('SELECT id FROM projects ORDER BY sort_order ASC, created_at ASC LIMIT 1').get() as { id: string } | undefined
    return first?.id ?? DEFAULT_PROJECT_ID
  }

  async getProject(host: HostConfig, projectId?: string): Promise<ProjectMeta | undefined> {
    const db = this.openDb(host)
    const targetId = projectId ?? (await this.getActiveProjectId(host))
    const row = db.prepare('SELECT * FROM projects WHERE id = ?').get(targetId) as Record<string, unknown> | undefined
    return row ? this.loadProjectMetaRow(db, row) : undefined
  }

  async listProjectMetas(host: HostConfig): Promise<{ activeProjectId: string; projects: ProjectMeta[] }> {
    const db = this.openDb(host)
    const rows = db.prepare('SELECT * FROM projects ORDER BY sort_order ASC, created_at ASC').all() as Array<Record<string, unknown>>
    let activeProjectId = DEFAULT_PROJECT_ID
    const projects: ProjectMeta[] = rows.map((r) => {
      if (Number(r.is_active)) activeProjectId = String(r.id)
      return this.loadProjectMetaRow(db, r)
    })
    if (!projects.some((p) => p.id === activeProjectId) && projects[0]) {
      activeProjectId = projects[0].id
    }
    return { activeProjectId, projects }
  }

  async getBot(host: HostConfig, botId: string): Promise<Person | undefined> {
    if (botId === 'me') return hostMePerson(host)
    const db = this.openDb(host)
    const row = db.prepare('SELECT * FROM bots WHERE id = ?').get(botId) as Record<string, unknown> | undefined
    return row ? this.mapBotRow(row) : undefined
  }

  async getPeopleByIds(host: HostConfig, ids: string[]): Promise<Record<string, Person>> {
    const people: Record<string, Person> = { me: hostMePerson(host) }
    const uniqueBotIds = Array.from(new Set(ids.filter((id) => id && id !== 'me')))
    if (uniqueBotIds.length === 0) return people
    const db = this.openDb(host)
    const placeholders = uniqueBotIds.map(() => '?').join(', ')
    const rows = db.prepare(`SELECT * FROM bots WHERE id IN (${placeholders})`).all(...uniqueBotIds) as Array<Record<string, unknown>>
    for (const r of rows) {
      const p = this.mapBotRow(r)
      people[p.id] = p
    }
    return people
  }

  async listBotIds(host: HostConfig): Promise<string[]> {
    const db = this.openDb(host)
    const rows = db.prepare('SELECT id FROM bots ORDER BY created_at ASC').all() as Array<{ id: string }>
    return rows.map((r) => r.id)
  }

  async getConversation(host: HostConfig, conversationId: string): Promise<Conversation | undefined> {
    const db = this.openDb(host)
    const r = db.prepare('SELECT * FROM conversations WHERE id = ?').get(conversationId) as Record<string, unknown> | undefined
    if (!r) return undefined
    const members = (
      db.prepare('SELECT member_id FROM conversation_members WHERE conversation_id = ? ORDER BY sort_order ASC').all(conversationId) as Array<{ member_id: string }>
    ).map((m) => m.member_id)
    return {
      id: String(r.id),
      projectId: r.project_id ? String(r.project_id) : DEFAULT_PROJECT_ID,
      kind: r.kind as 'group' | 'direct',
      name: String(r.name),
      subtitle: String(r.subtitle ?? ''),
      logo: r.logo ? String(r.logo) : undefined,
      pinned: Boolean(r.pinned),
      unread: Number(r.unread ?? 0),
      members,
    }
  }

  async getDirectTab(host: HostConfig, tabId: string): Promise<DirectTab | undefined> {
    const db = this.openDb(host)
    const r = db.prepare('SELECT * FROM direct_tabs WHERE id = ?').get(tabId) as Record<string, unknown> | undefined
    return r ? this.mapTabRow(r) : undefined
  }

  async listBotDirectTabs(host: HostConfig, botId: string): Promise<DirectTab[]> {
    const db = this.openDb(host)
    const rows = db
      .prepare('SELECT * FROM direct_tabs WHERE bot_id = ? AND COALESCE(archived, 0) = 0 ORDER BY sort_order ASC, created_at ASC')
      .all(botId) as Array<Record<string, unknown>>
    return rows.map((r) => this.mapTabRow(r))
  }

  async getMessageById(host: HostConfig, messageId: string): Promise<Message | undefined> {
    const db = this.openDb(host)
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
    return this.mapMessageRow(r, arts.length ? arts : undefined)
  }

  async getLatestGroupReply(host: HostConfig, sourceMessageId: string, botId: string): Promise<Message | undefined> {
    const db = this.openDb(host)
    const r = db
      .prepare('SELECT * FROM messages WHERE source_message_id = ? AND sender = ? ORDER BY created_at DESC LIMIT 1')
      .get(sourceMessageId, botId) as Record<string, unknown> | undefined
    return r ? this.mapMessageRow(r) : undefined
  }

  async getDirectTabMessages(host: HostConfig, conversationId: string, tabId: string, defaultTid: string): Promise<Message[]> {
    const db = this.openDb(host)
    const rows = (
      tabId === defaultTid
        ? db
            .prepare('SELECT * FROM messages WHERE conversation_id = ? AND (tab_id = ? OR tab_id IS NULL) ORDER BY created_at ASC')
            .all(conversationId, tabId)
        : db
            .prepare('SELECT * FROM messages WHERE conversation_id = ? AND tab_id = ? ORDER BY created_at ASC')
            .all(conversationId, tabId)
    ) as Array<Record<string, unknown>>
    return rows.map((r) => this.mapMessageRow(r))
  }

  async getRecentDirectProgressMessages(
    host: HostConfig,
    conversationId: string,
    preferredTabIds: string[],
    limit: number,
  ): Promise<Message[]> {
    const db = this.openDb(host)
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
        return handoffRows.reverse().map((r) => this.mapMessageRow(r))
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
    return fallbackRows.reverse().map((r) => this.mapMessageRow(r))
  }

  private loadArtifactsForMessageIds(db: Database.Database, messageIds: string[]): Map<string, ArtifactRef[]> {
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
        list.push({
          id: String(r.id),
          kind: r.kind as ArtifactRef['kind'],
          title: String(r.title),
          ref: String(r.ref),
          summary: String(r.summary ?? ''),
          access: r.access as 'read-only' | 'branch-from',
          producerBotId: String(r.producer_bot_id),
          preview: r.preview ? String(r.preview) : undefined,
        })
        artifactsByMsg.set(msgId, list)
      }
    }
    return artifactsByMsg
  }

  async loadOlderMessages(host: HostConfig, input: LoadOlderMessagesInput): Promise<LoadOlderMessagesResult> {
    const db = this.openDb(host)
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
    const artifactsByMsg = this.loadArtifactsForMessageIds(
      db,
      pageRows.map((r) => String(r.id)),
    )
    const messages = pageRows.map((r) => this.mapMessageRow(r, artifactsByMsg.get(String(r.id))))
    return { messages, hasMore }
  }

  async loadSnapshot(host: HostConfig): Promise<HostDbSnapshot> {
    const db = this.openDb(host)
    const botRows = db.prepare('SELECT * FROM bots ORDER BY created_at ASC').all() as Array<Record<string, unknown>>
    const people: Record<string, Person> = { me: hostMePerson(host) }
    const botIds: string[] = []
    for (const r of botRows) {
      const id = String(r.id)
      botIds.push(id)
      let toolPolicy: ToolPermissionPolicy | undefined
      if (r.tool_policy_json) {
        try {
          toolPolicy = JSON.parse(String(r.tool_policy_json)) as ToolPermissionPolicy
        } catch {
          toolPolicy = { ...DEFAULT_TOOL_POLICY }
        }
      }
      const ownerProjectId = r.owner_project_id ? String(r.owner_project_id) : undefined
      const isTemplate = !id.startsWith('ga-') && !ownerProjectId && (r.scope === 'global' || !r.scope)
      people[id] = {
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

    const projRows = db.prepare('SELECT * FROM projects ORDER BY sort_order ASC, created_at ASC').all() as Array<Record<string, unknown>>
    const projBotStmt = db.prepare('SELECT bot_id FROM project_bots WHERE project_id = ? ORDER BY sort_order ASC')
    let activeProjectId = DEFAULT_PROJECT_ID
    const projects: Project[] = projRows.map((r) => {
      const pid = String(r.id)
      if (Number(r.is_active)) activeProjectId = pid
      const kind = r.kind === 'general' ? 'general' : 'project'
      const pBotIds =
        kind === 'general'
          ? botIds.filter((bid) => Boolean(people[bid]?.isTemplate))
          : (projBotStmt.all(pid) as Array<{ bot_id: string }>).map((b) => b.bot_id).filter((bid) => Boolean(people[bid]))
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
        memory: this.fileStore.readProjectMemory(host.id, pid),
      }
    })
    if (!projects.some((p) => p.id === activeProjectId) && projects[0]) {
      activeProjectId = projects[0].id
    }

    const convRows = db.prepare('SELECT * FROM conversations ORDER BY pinned DESC, created_at ASC').all() as Array<Record<string, unknown>>
    const memberStmt = db.prepare('SELECT member_id FROM conversation_members WHERE conversation_id = ? ORDER BY sort_order ASC')
    const conversations: Conversation[] = convRows.map((r) => ({
      id: String(r.id),
      projectId: r.project_id ? String(r.project_id) : DEFAULT_PROJECT_ID,
      kind: r.kind as 'group' | 'direct',
      name: String(r.name),
      subtitle: String(r.subtitle ?? ''),
      logo: r.logo ? String(r.logo) : undefined,
      pinned: Boolean(r.pinned),
      unread: Number(r.unread ?? 0),
      members: (memberStmt.all(String(r.id)) as Array<{ member_id: string }>).map((m) => m.member_id),
    }))

    const tabRows = db
      .prepare('SELECT * FROM direct_tabs WHERE COALESCE(archived, 0) = 0 ORDER BY sort_order ASC, created_at ASC')
      .all() as Array<Record<string, unknown>>
    const directTabs: DirectTab[] = tabRows.map((r) => ({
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
      handoff: safeJson(r.handoff_json as string | null),
    }))

    const paneRows = db.prepare('SELECT * FROM project_bot_panes').all() as Array<Record<string, unknown>>
    const paneState: Record<string, BotPaneState> = {}
    for (const r of paneRows) {
      paneState[String(r.pane_key)] = {
        activeTabId: String(r.active_tab_id),
        splitTabId: r.split_tab_id ? String(r.split_tab_id) : null,
      }
    }

    // Load only the latest page of messages per active conversation/tab via indexed Top-K queries;
    // older history is paginated on demand and legacy direct messages (tab_id IS NULL) are folded
    // into their default tab bucket so the renderer always sees matching pagination state.
    const pageSize = INITIAL_MESSAGE_PAGE_SIZE
    const limitPlusOne = pageSize + 1
    const tabPageStmt = db.prepare(`
      SELECT rowid AS _rowid, * FROM messages
      WHERE conversation_id = ? AND tab_id = ?
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?
    `)
    const convNullPageStmt = db.prepare(`
      SELECT rowid AS _rowid, * FROM messages
      WHERE conversation_id = ? AND tab_id IS NULL
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?
    `)

    const directDefaultTabByConv = new Map<string, string>()
    const directConvByDefaultTab = new Map<string, string>()
    for (const conv of conversations) {
      if (conv.kind !== 'direct') continue
      const botId =
        conv.members.find((m) => m !== 'me') ??
        (conv.id.includes('::') ? conv.id.split('::')[1] : conv.id)
      if (!botId) continue
      const defTid = defaultTabId(botId, conv.projectId)
      directDefaultTabByConv.set(conv.id, defTid)
      directConvByDefaultTab.set(defTid, conv.id)
    }

    const hasMoreMessages: Record<string, boolean> = {}
    const msgRows: Array<Record<string, unknown>> = []
    const seenLegacyDirectConvIds = new Set<string>()

    const appendBucketRows = (bucketKey: string, descRows: Array<Record<string, unknown>>) => {
      if (descRows.length > pageSize) {
        hasMoreMessages[bucketKey] = true
      }
      const pageRows = descRows.length > pageSize ? descRows.slice(0, pageSize) : descRows
      for (let i = pageRows.length - 1; i >= 0; i--) {
        msgRows.push(pageRows[i])
      }
    }

    for (const conv of conversations) {
      if (conv.kind !== 'group') continue
      const rows = convNullPageStmt.all(conv.id, limitPlusOne) as Array<Record<string, unknown>>
      appendBucketRows(messageBucketKey(conv.id), rows)
    }

    for (const tab of directTabs) {
      const convId = directConvId(tab.projectId ?? DEFAULT_PROJECT_ID, tab.botId)
      const tabRowsPage = tabPageStmt.all(convId, tab.id, limitPlusOne) as Array<Record<string, unknown>>
      const legacyConvId = directConvByDefaultTab.get(tab.id)
      let combined = tabRowsPage
      if (legacyConvId) {
        seenLegacyDirectConvIds.add(legacyConvId)
        const nullRows = convNullPageStmt.all(legacyConvId, limitPlusOne) as Array<Record<string, unknown>>
        combined = mergeTopMessageRows(tabRowsPage, nullRows, limitPlusOne)
      }
      appendBucketRows(messageBucketKey(legacyConvId ?? convId, tab.id), combined)
    }

    for (const [convId, defTid] of directDefaultTabByConv) {
      if (seenLegacyDirectConvIds.has(convId)) continue
      const nullRows = convNullPageStmt.all(convId, limitPlusOne) as Array<Record<string, unknown>>
      if (nullRows.length > 0) {
        appendBucketRows(messageBucketKey(convId, defTid), nullRows)
      }
    }

    msgRows.sort((a, b) => compareMessageRowDesc(b, a))

    const artifactsByMsg = this.loadArtifactsForMessageIds(
      db,
      msgRows.map((r) => String(r.id)),
    )
    const messages: Message[] = msgRows.map((r) => this.mapMessageRow(r, artifactsByMsg.get(String(r.id))))

    const { soul, memory } = this.fileStore.readAllDocs(host.id, botIds)
    this.fileStore.watchHostBots(host.id, botIds)
    this.fileStore.watchHostProjects(
      host.id,
      projects.map((p) => p.id),
    )

    return {
      projects,
      activeProjectId,
      people,
      conversations,
      messages,
      hasMoreMessages,
      soul,
      memory,
      directTabs,
      paneState,
    }
  }

  private cloneTemplateRowInTx(
    db: Database.Database,
    templateRow: Record<string, unknown>,
    projectId: string,
    sortOrder: number,
    now: string,
  ): {
    sourceBotId: string
    bot: Person
    conversation: Conversation
    defaultTab: DirectTab
  } {
    const sourceBotId = String(templateRow.id)
    const newId = crypto.randomUUID()
    const name = String(templateRow.name)
    const role = String(templateRow.role ?? '')
    const color = String(templateRow.color ?? 'blue')
    const initials = String(templateRow.initials ?? (Array.from(name)[0] ?? '?'))
    const logo = templateRow.logo ? String(templateRow.logo) : undefined
    const avatarSeed = templateRow.avatar_seed ? String(templateRow.avatar_seed) : undefined
    const accessory = (templateRow.accessory as Person['accessory']) ?? 'none'
    const engine = String(templateRow.engine ?? 'pi')
    const model = String(templateRow.model ?? '')
    const thinkingLevel = (String(templateRow.thinking_level ?? '') as ThinkingLevel) || ''
    const cwd = templateRow.cwd ? String(templateRow.cwd) : undefined
    const toolPolicyJson = templateRow.tool_policy_json ? String(templateRow.tool_policy_json) : null
    let toolPolicy: ToolPermissionPolicy | undefined
    if (toolPolicyJson) {
      try {
        toolPolicy = JSON.parse(toolPolicyJson) as ToolPermissionPolicy
      } catch {
        toolPolicy = undefined
      }
    }

    const bot: Person = {
      id: newId,
      name,
      role,
      color,
      initials,
      online: true,
      logo,
      avatarSeed,
      accessory,
      engine,
      model,
      thinkingLevel,
      cwd,
      toolPolicy,
      isTemplate: false,
      ownerProjectId: projectId,
    }
    const convId = directConvId(projectId, newId)
    const conversation: Conversation = {
      id: convId,
      projectId,
      name,
      kind: 'direct',
      subtitle: role,
      members: ['me', newId],
      pinned: false,
      unread: 0,
    }
    const defaultTab: DirectTab = {
      id: defaultTabId(newId, projectId),
      botId: newId,
      projectId,
      title: '主会话',
      kind: 'chat',
      engine,
      model,
      thinkingLevel,
    }

    db.prepare(`
      INSERT INTO bots(id, name, role, color, initials, online, logo, avatar_seed, accessory, engine, model, thinking_level, cwd, tool_policy_json, scope, owner_project_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, 'project', ?, ?, ?)
    `).run(
      newId,
      name,
      role,
      color,
      initials,
      logo ?? null,
      avatarSeed ?? null,
      accessory,
      engine,
      model,
      thinkingLevel,
      cwd ?? null,
      toolPolicyJson,
      projectId,
      now,
      now,
    )

    db.prepare('INSERT OR IGNORE INTO project_bots(project_id, bot_id, sort_order) VALUES (?, ?, ?)').run(
      projectId,
      newId,
      sortOrder,
    )

    db.prepare(`
      INSERT OR IGNORE INTO conversations(id, project_id, kind, name, subtitle, logo, pinned, unread, created_at, updated_at)
      VALUES (?, ?, 'direct', ?, ?, NULL, 0, 0, ?, ?)
    `).run(convId, projectId, name, role, now, now)
    db.prepare('INSERT OR IGNORE INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, ?)').run(
      convId,
      'me',
      0,
    )
    db.prepare('INSERT OR IGNORE INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, ?)').run(
      convId,
      newId,
      1,
    )

    db.prepare(`
      INSERT INTO direct_tabs(id, bot_id, project_id, title, kind, engine, model, thinking_level, sort_order, created_at)
      VALUES (?, ?, ?, '主会话', 'chat', ?, ?, ?, 0, ?)
    `).run(defaultTab.id, newId, projectId, engine, model, thinkingLevel, now)

    return { sourceBotId, bot, conversation, defaultTab }
  }

  async createProject(
    host: HostConfig,
    input: CreateProjectInput,
  ): Promise<{
    project: Project
    group?: Conversation
    assistantBot?: Person
    clonedBots: Person[]
    conversations: Conversation[]
    defaultTabs: DirectTab[]
    soul: Record<string, string>
    memory: Record<string, string>
  }> {
    const db = this.openDb(host)
    const id = `proj-${crypto.randomUUID().slice(0, 8)}`
    const now = new Date().toISOString()
    const name = input.name.trim()
    const initials = Array.from(name.replace(/\s+/g, '')).slice(0, 2).join('').toUpperCase() || 'P'
    const hostId = input.hostId?.trim() || 'local'
    const rootPath = input.rootPath?.trim() || undefined
    const templateIds = Array.from(new Set(input.botIds))
    const maxSortOrder = (
      db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS maxOrder FROM projects').get() as { maxOrder: number }
    ).maxOrder
    const sortOrder = maxSortOrder + 1

    const groupId = `${id}-group`
    const groupName = `${name} 项目群`
    const gaId = `ga-${groupId}`
    const assistantBot: Person = {
      id: gaId,
      name: '群助手',
      role: '整理讨论 · 维护项目记忆',
      color: 'green',
      initials: '助',
      online: true,
      avatarSeed: 'beam:mint',
      accessory: 'sparkle',
      engine: 'pi',
      model: '',
      isTemplate: false,
      ownerProjectId: id,
    }

    const clonedEntries: Array<{
      sourceBotId: string
      bot: Person
      conversation: Conversation
      defaultTab: DirectTab
    }> = []

    const tx = db.transaction(() => {
      db.prepare('UPDATE projects SET is_active = 0').run()
      db.prepare(`
        INSERT INTO projects(id, name, kind, initials, logo, color, host_id, root_path, is_active, sort_order, created_at, updated_at)
        VALUES (?, ?, 'project', ?, ?, 'indigo', ?, ?, 1, ?, ?, ?)
      `).run(id, name, initials, input.logo || null, hostId, rootPath ?? null, sortOrder, now, now)

      db.prepare(`
        INSERT INTO bots(id, name, role, color, initials, online, logo, avatar_seed, accessory, engine, model, cwd, scope, owner_project_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 1, NULL, ?, ?, 'pi', '', NULL, 'project', ?, ?, ?)
      `).run(gaId, assistantBot.name, assistantBot.role, assistantBot.color, assistantBot.initials, assistantBot.avatarSeed, assistantBot.accessory, id, now, now)

      const selectBot = db.prepare('SELECT * FROM bots WHERE id = ?')
      templateIds.forEach((tplId) => {
        const tplRow = selectBot.get(tplId) as Record<string, unknown> | undefined
        if (!tplRow) return
        const entry = this.cloneTemplateRowInTx(db, tplRow, id, clonedEntries.length, now)
        clonedEntries.push(entry)
      })

      const clonedBotIds = clonedEntries.map((e) => e.bot.id)
      const groupMembers = ['me', gaId, ...clonedBotIds]
      const groupSubtitle = `${groupMembers.length - 1} 个 bot · 1 位成员`

      db.prepare(`
        INSERT INTO conversations(id, project_id, kind, name, subtitle, logo, pinned, unread, created_at, updated_at)
        VALUES (?, ?, 'group', ?, ?, NULL, 1, 0, ?, ?)
      `).run(groupId, id, groupName, groupSubtitle, now, now)

      groupMembers.forEach((m, idx) => {
        db.prepare('INSERT INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, ?)').run(groupId, m, idx)
      })
    })
    tx()

    const clonedBotIds = clonedEntries.map((e) => e.bot.id)
    const groupMembers = ['me', gaId, ...clonedBotIds]
    const group: Conversation = {
      id: groupId,
      projectId: id,
      name: groupName,
      kind: 'group',
      subtitle: `${groupMembers.length - 1} 个 bot · 1 位成员`,
      members: groupMembers,
      pinned: true,
      unread: 0,
    }

    const defaultMemory = `# ${name} 项目记忆\n\n${rootPath ? `- 仓库根目录：\`${rootPath}\`\n` : ''}- 在此记录本项目独有的架构、端口与开发约定。`
    this.fileStore.writeProjectMemory(host.id, id, defaultMemory)
    const assistantSoul = `# 群助手\n\n负责「${groupName}」的讨论整理、每日汇报、待办追踪，以及维护当前项目的共享记忆（MEMORY.md）与群产物。回复简洁、结构化，不直接修改业务源码。`
    this.fileStore.ensureBotWorkspace(host.id, gaId, assistantSoul, '')

    const soul: Record<string, string> = { [gaId]: assistantSoul }
    const memory: Record<string, string> = { [gaId]: '' }
    for (const entry of clonedEntries) {
      const docs = this.fileStore.cloneBotWorkspace(
        host.id,
        entry.sourceBotId,
        entry.bot.id,
        `# ${entry.bot.name}\n\n${entry.bot.role}`,
        '',
      )
      soul[entry.bot.id] = docs.soul
      memory[entry.bot.id] = docs.memory
    }

    const project: Project = {
      id,
      name,
      kind: 'project',
      initials,
      logo: input.logo || undefined,
      color: 'indigo',
      hostId,
      rootPath,
      botIds: clonedBotIds,
      memory: defaultMemory,
    }
    return {
      project,
      group,
      assistantBot,
      clonedBots: clonedEntries.map((e) => e.bot),
      conversations: clonedEntries.map((e) => e.conversation),
      defaultTabs: clonedEntries.map((e) => e.defaultTab),
      soul,
      memory,
    }
  }

  async updateProject(host: HostConfig, projectId: string, patch: UpdateProjectPatch): Promise<Project> {
    const db = this.openDb(host)
    const row = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as Record<string, unknown> | undefined
    if (!row) throw new Error(`Project not found: ${projectId}`)
    const nextName = patch.name !== undefined ? patch.name.trim() || String(row.name) : String(row.name)
    const nextInitials = patch.name !== undefined ? (Array.from(nextName.replace(/\s+/g, '')).slice(0, 2).join('').toUpperCase() || 'P') : String(row.initials)
    const nextHostId = patch.hostId !== undefined ? (patch.hostId.trim() || 'local') : String(row.host_id ?? 'local')
    const nextRootPath = patch.rootPath !== undefined ? (patch.rootPath.trim() || null) : (row.root_path as string | null)
    const nextLogo = patch.logo !== undefined ? (patch.logo || null) : (row.logo as string | null)
    const now = new Date().toISOString()

    db.prepare(`
      UPDATE projects SET name = ?, initials = ?, host_id = ?, root_path = ?, logo = ?, updated_at = ?
      WHERE id = ?
    `).run(nextName, nextInitials, nextHostId, nextRootPath, nextLogo, now, projectId)

    const botIds = (db.prepare('SELECT bot_id FROM project_bots WHERE project_id = ? ORDER BY sort_order ASC').all(projectId) as Array<{ bot_id: string }>).map((b) => b.bot_id)
    return {
      id: projectId,
      name: nextName,
      kind: row.kind === 'general' ? 'general' : 'project',
      initials: nextInitials,
      logo: nextLogo ?? undefined,
      color: String(row.color ?? 'indigo'),
      hostId: nextHostId,
      rootPath: nextRootPath ?? undefined,
      botIds,
      memory: this.fileStore.readProjectMemory(host.id, projectId),
    }
  }

  async resetProjectsHost(host: HostConfig, removedHostId: string): Promise<void> {
    const db = this.openDb(host)
    db.prepare("UPDATE projects SET host_id = 'local', updated_at = ? WHERE host_id = ?").run(
      new Date().toISOString(),
      removedHostId,
    )
  }

  private extractAttachmentPaths(rows: Array<{ attachments_json?: unknown }>): string[] {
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

  private pruneUnreferencedAttachments(db: Database.Database, candidatePaths: string[]): number {
    if (!candidatePaths.length) return 0
    const remainingRows = db
      .prepare('SELECT attachments_json FROM messages WHERE attachments_json IS NOT NULL')
      .all() as Array<{ attachments_json: string | null }>
    const referenced = new Set(this.extractAttachmentPaths(remainingRows).map((p) => path.resolve(p)))
    const orphans = candidatePaths.filter((p) => !referenced.has(path.resolve(p)))
    return this.fileStore.removeAttachmentFiles(orphans)
  }

  async deleteProject(host: HostConfig, projectId: string): Promise<void> {
    if (projectId === GENERAL_PROJECT_ID || projectId === DEFAULT_PROJECT_ID) return
    const db = this.openDb(host)
    const ownedBots = (
      db.prepare('SELECT id FROM bots WHERE owner_project_id = ?').all(projectId) as Array<{ id: string }>
    ).map((b) => b.id)
    const candidateRows = db
      .prepare(`
        SELECT m.attachments_json FROM messages m
        INNER JOIN conversations c ON c.id = m.conversation_id
        WHERE c.project_id = ? AND m.attachments_json IS NOT NULL
      `)
      .all(projectId) as Array<{ attachments_json: string | null }>
    const candidatePaths = this.extractAttachmentPaths(candidateRows)
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM conversations WHERE project_id = ?').run(projectId)
      db.prepare('DELETE FROM direct_tabs WHERE project_id = ?').run(projectId)
      if (ownedBots.length > 0) {
        const delBot = db.prepare('DELETE FROM bots WHERE id = ?')
        for (const bid of ownedBots) {
          delBot.run(bid)
        }
      }
      db.prepare('DELETE FROM projects WHERE id = ?').run(projectId)
      db.prepare('UPDATE projects SET is_active = 1 WHERE id = ?').run(DEFAULT_PROJECT_ID)
    })
    tx()
    for (const bid of ownedBots) {
      this.fileStore.removeBotWorkspace(host.id, bid)
    }
    this.pruneUnreferencedAttachments(db, candidatePaths)
  }

  async reorderProjects(host: HostConfig, projectIds: string[]): Promise<void> {
    const db = this.openDb(host)
    const existingRows = db
      .prepare("SELECT id FROM projects WHERE kind = 'project' ORDER BY sort_order ASC, created_at ASC")
      .all() as Array<{ id: string }>
    const existingSet = new Set(existingRows.map((r) => r.id))
    const ordered: string[] = []
    const seen = new Set<string>()
    for (const id of projectIds) {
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
    const now = new Date().toISOString()
    const updateGeneral = db.prepare("UPDATE projects SET sort_order = 0 WHERE kind = 'general'")
    const updateProject = db.prepare('UPDATE projects SET sort_order = ?, updated_at = ? WHERE id = ?')
    const tx = db.transaction(() => {
      updateGeneral.run()
      ordered.forEach((id, idx) => {
        updateProject.run(idx + 1, now, id)
      })
    })
    tx()
  }

  async toggleProjectBot(host: HostConfig, projectId: string, botId: string): Promise<Project> {
    const db = this.openDb(host)
    const exists = db.prepare('SELECT 1 FROM project_bots WHERE project_id = ? AND bot_id = ?').get(projectId, botId)
    if (exists) {
      db.prepare('DELETE FROM project_bots WHERE project_id = ? AND bot_id = ?').run(projectId, botId)
    } else {
      const cnt = (db.prepare('SELECT COUNT(*) AS cnt FROM project_bots WHERE project_id = ?').get(projectId) as { cnt: number }).cnt
      db.prepare('INSERT INTO project_bots(project_id, bot_id, sort_order) VALUES (?, ?, ?)').run(projectId, botId, cnt)
    }
    return this.updateProject(host, projectId, {})
  }

  async cloneTemplateBot(
    host: HostConfig,
    projectId: string,
    templateBotId: string,
  ): Promise<{
    project: Project
    bot: Person
    conversation: Conversation
    defaultTab: DirectTab
    soul: string
    memory: string
  }> {
    const db = this.openDb(host)
    const tplRow = db.prepare('SELECT * FROM bots WHERE id = ?').get(templateBotId) as Record<string, unknown> | undefined
    if (!tplRow) throw new Error(`Template bot not found: ${templateBotId}`)
    const now = new Date().toISOString()
    let cloned!: {
      sourceBotId: string
      bot: Person
      conversation: Conversation
      defaultTab: DirectTab
    }
    const tx = db.transaction(() => {
      const cnt = (
        db.prepare('SELECT COUNT(*) AS cnt FROM project_bots WHERE project_id = ?').get(projectId) as { cnt: number }
      ).cnt
      cloned = this.cloneTemplateRowInTx(db, tplRow, projectId, cnt, now)
    })
    tx()

    const docs = this.fileStore.cloneBotWorkspace(
      host.id,
      cloned.sourceBotId,
      cloned.bot.id,
      `# ${cloned.bot.name}\n\n${cloned.bot.role}`,
      '',
    )
    const project = await this.updateProject(host, projectId, {})
    return {
      project,
      bot: cloned.bot,
      conversation: cloned.conversation,
      defaultTab: cloned.defaultTab,
      soul: docs.soul,
      memory: docs.memory,
    }
  }

  async setActiveProject(host: HostConfig, projectId: string): Promise<void> {
    const db = this.openDb(host)
    const tx = db.transaction(() => {
      db.prepare('UPDATE projects SET is_active = 0').run()
      db.prepare('UPDATE projects SET is_active = 1 WHERE id = ?').run(projectId)
    })
    tx()
  }

  async createBot(host: HostConfig, input: CreateBotInput): Promise<{ bot: Person; conversation: Conversation; defaultTab: DirectTab }> {
    const db = this.openDb(host)
    const id = crypto.randomUUID()
    const now = new Date().toISOString()
    const name = input.name.trim()
    const role = input.role.trim() || '自定义 Bot'
    const initials = Array.from(name)[0] ?? '?'
    const projId = input.projectId || DEFAULT_PROJECT_ID
    const isTemplate = projId === GENERAL_PROJECT_ID
    const dbScope = isTemplate ? 'global' : 'project'
    const ownerProjectId = isTemplate ? undefined : projId
    const convId = directConvId(projId, id)

    const bot: Person = {
      id,
      name,
      role,
      color: 'blue',
      initials,
      online: true,
      logo: input.logo || undefined,
      avatarSeed: input.avatarSeed || 'beam:moss',
      accessory: input.accessory ?? 'none',
      engine: input.engine ?? 'pi',
      model: input.model?.trim() ?? '',
      cwd: input.cwd?.trim() || undefined,
      isTemplate,
      ownerProjectId,
    }
    const conversation: Conversation = {
      id: convId,
      projectId: projId,
      name,
      kind: 'direct',
      subtitle: role,
      members: ['me', id],
      pinned: false,
      unread: 0,
    }
    const defaultTab: DirectTab = {
      id: defaultTabId(id, projId),
      botId: id,
      projectId: projId,
      title: '主会话',
      kind: 'chat',
      engine: bot.engine ?? 'pi',
      model: bot.model ?? '',
      thinkingLevel: bot.thinkingLevel ?? '',
    }

    const tx = db.transaction(() => {
      db.prepare(`
        INSERT INTO bots(id, name, role, color, initials, online, logo, avatar_seed, accessory, engine, model, cwd, scope, owner_project_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, name, role, bot.color, initials, 1, bot.logo ?? null, bot.avatarSeed ?? null, bot.accessory ?? 'none', bot.engine ?? 'pi', bot.model ?? '', bot.cwd ?? null, dbScope, ownerProjectId ?? null, now, now)

      if (projId !== GENERAL_PROJECT_ID) {
        const cnt = (db.prepare('SELECT COUNT(*) AS cnt FROM project_bots WHERE project_id = ?').get(projId) as { cnt: number }).cnt
        db.prepare('INSERT OR IGNORE INTO project_bots(project_id, bot_id, sort_order) VALUES (?, ?, ?)').run(projId, id, cnt)
      }

      db.prepare(`
        INSERT OR IGNORE INTO conversations(id, project_id, kind, name, subtitle, logo, pinned, unread, created_at, updated_at)
        VALUES (?, ?, 'direct', ?, ?, NULL, 0, 0, ?, ?)
      `).run(convId, projId, name, role, now, now)
      db.prepare('INSERT OR IGNORE INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, ?)').run(convId, 'me', 0)
      db.prepare('INSERT OR IGNORE INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, ?)').run(convId, id, 1)

      db.prepare(`
        INSERT INTO direct_tabs(id, bot_id, project_id, title, kind, engine, model, thinking_level, sort_order, created_at)
        VALUES (?, ?, ?, '主会话', 'chat', ?, ?, ?, 0, ?)
      `).run(defaultTab.id, id, projId, defaultTab.engine ?? 'pi', defaultTab.model ?? '', defaultTab.thinkingLevel ?? '', now)
    })
    tx()

    this.fileStore.ensureBotWorkspace(host.id, id, `# ${name}\n\n${role}`, '')
    return { bot, conversation, defaultTab }
  }

  async updateBot(host: HostConfig, botId: string, patch: Partial<Person>): Promise<Person> {
    const db = this.openDb(host)
    const existing = db.prepare('SELECT * FROM bots WHERE id = ?').get(botId) as Record<string, unknown> | undefined
    if (!existing) throw new Error(`Bot not found: ${botId}`)

    const nextName = patch.name !== undefined ? patch.name : String(existing.name)
    const nextRole = patch.role !== undefined ? patch.role : String(existing.role ?? '')
    const nextInitials = patch.name !== undefined ? (Array.from(nextName)[0] ?? '?') : String(existing.initials)
    const nextLogo = patch.logo !== undefined ? (patch.logo || null) : (existing.logo as string | null)
    const nextAvatarSeed = patch.avatarSeed !== undefined ? (patch.avatarSeed || null) : (existing.avatar_seed as string | null)
    const nextAccessory = patch.accessory !== undefined ? patch.accessory : String(existing.accessory ?? 'none')
    const nextEngine = patch.engine !== undefined ? patch.engine : String(existing.engine ?? 'pi')
    const nextModel = patch.model !== undefined ? patch.model : String(existing.model ?? '')
    const nextThinkingLevel: ThinkingLevel =
      patch.thinkingLevel !== undefined
        ? patch.thinkingLevel
        : ((String(existing.thinking_level ?? '') as ThinkingLevel) || '')
    const nextCwd = patch.cwd !== undefined ? (patch.cwd.trim() || null) : (existing.cwd as string | null)
    let existingToolPolicy: ToolPermissionPolicy | undefined
    if (existing.tool_policy_json) {
      try {
        existingToolPolicy = JSON.parse(String(existing.tool_policy_json)) as ToolPermissionPolicy
      } catch {
        existingToolPolicy = undefined
      }
    }
    const nextToolPolicy = patch.toolPolicy !== undefined ? patch.toolPolicy : existingToolPolicy
    const nextToolPolicyJson = nextToolPolicy ? JSON.stringify(nextToolPolicy) : null
    const now = new Date().toISOString()

    const tx = db.transaction(() => {
      db.prepare(`
        UPDATE bots SET name = ?, role = ?, initials = ?, logo = ?, avatar_seed = ?, accessory = ?, engine = ?, model = ?, thinking_level = ?, cwd = ?, tool_policy_json = ?, updated_at = ?
        WHERE id = ?
      `).run(nextName, nextRole, nextInitials, nextLogo, nextAvatarSeed, nextAccessory, nextEngine, nextModel, nextThinkingLevel, nextCwd, nextToolPolicyJson, now, botId)

      db.prepare(`
        UPDATE conversations SET name = ?, subtitle = ?, updated_at = ?
        WHERE kind = 'direct' AND id IN (
          SELECT conversation_id FROM conversation_members WHERE member_id = ?
        )
      `).run(nextName, nextRole, now, botId)
    })
    tx()

    const existingOwnerProjectId = existing.owner_project_id ? String(existing.owner_project_id) : undefined
    const existingIsTemplate = !botId.startsWith('ga-') && !existingOwnerProjectId && (existing.scope === 'global' || !existing.scope)

    return {
      id: botId,
      name: nextName,
      role: nextRole,
      color: String(existing.color ?? 'blue'),
      initials: nextInitials,
      online: Boolean(existing.online),
      logo: nextLogo ?? undefined,
      avatarSeed: nextAvatarSeed ?? undefined,
      accessory: nextAccessory as Person['accessory'],
      engine: nextEngine,
      model: nextModel,
      thinkingLevel: nextThinkingLevel,
      cwd: nextCwd ?? undefined,
      toolPolicy: nextToolPolicy,
      isTemplate: existingIsTemplate,
      ownerProjectId: existingOwnerProjectId,
    }
  }

  async deleteBot(host: HostConfig, botId: string): Promise<void> {
    const db = this.openDb(host)
    const candidateRows = db
      .prepare(`
        SELECT attachments_json FROM messages
        WHERE attachments_json IS NOT NULL
          AND (
            sender = ?
            OR conversation_id = ?
            OR conversation_id IN (
              SELECT id FROM conversations WHERE kind = 'direct' AND (id = ? OR id LIKE ?)
            )
          )
      `)
      .all(botId, botId, botId, `%::${botId}`) as Array<{ attachments_json: string | null }>
    const candidatePaths = this.extractAttachmentPaths(candidateRows)
    const tx = db.transaction(() => {
      db.prepare("DELETE FROM conversations WHERE kind = 'direct' AND (id = ? OR id LIKE ?)").run(botId, `%::${botId}`)
      db.prepare('DELETE FROM direct_tabs WHERE bot_id = ?').run(botId)
      db.prepare('DELETE FROM conversation_members WHERE member_id = ?').run(botId)
      db.prepare('DELETE FROM messages WHERE sender = ? OR conversation_id = ?').run(botId, botId)
      db.prepare('DELETE FROM bots WHERE id = ?').run(botId)

      const groups = db.prepare("SELECT id FROM conversations WHERE kind = 'group'").all() as Array<{ id: string }>
      const countStmt = db.prepare("SELECT COUNT(*) AS cnt FROM conversation_members WHERE conversation_id = ? AND member_id != 'me'")
      const updateSub = db.prepare('UPDATE conversations SET subtitle = ? WHERE id = ?')
      for (const g of groups) {
        const row = countStmt.get(g.id) as { cnt: number }
        updateSub.run(`${row.cnt} 个 bot · 1 位成员`, g.id)
      }
    })
    tx()
    this.fileStore.removeBotWorkspace(host.id, botId)
    this.pruneUnreferencedAttachments(db, candidatePaths)
  }

  async createGroup(host: HostConfig, input: CreateGroupInput): Promise<{ group: Conversation; assistantBot: Person }> {
    const db = this.openDb(host)
    const id = crypto.randomUUID()
    const now = new Date().toISOString()
    const projId = input.projectId || DEFAULT_PROJECT_ID
    const groupName = input.name.trim()
    const gaId = `ga-${id}`
    const assistantBot: Person = {
      id: gaId,
      name: '群助手',
      role: '整理讨论 · 维护项目记忆',
      color: 'green',
      initials: '助',
      online: true,
      avatarSeed: 'beam:mint',
      accessory: 'sparkle',
      engine: 'pi',
      model: '',
      isTemplate: false,
      ownerProjectId: projId,
    }
    const rawBots = input.members.filter((m) => m !== 'me' && m !== gaId)
    const members = ['me', gaId, ...Array.from(new Set(rawBots))]
    const subtitle = `${members.length - 1} 个 bot · 1 位成员`
    const tx = db.transaction(() => {
      db.prepare(`
        INSERT INTO bots(id, name, role, color, initials, online, logo, avatar_seed, accessory, engine, model, cwd, scope, owner_project_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 1, NULL, ?, ?, 'pi', '', NULL, 'project', ?, ?, ?)
      `).run(gaId, assistantBot.name, assistantBot.role, assistantBot.color, assistantBot.initials, assistantBot.avatarSeed, assistantBot.accessory, projId, now, now)

      db.prepare(`
        INSERT INTO conversations(id, project_id, kind, name, subtitle, logo, pinned, unread, created_at, updated_at)
        VALUES (?, ?, 'group', ?, ?, ?, 0, 0, ?, ?)
      `).run(id, projId, groupName, subtitle, input.logo || null, now, now)
      members.forEach((m, idx) => {
        db.prepare('INSERT INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, ?)').run(id, m, idx)
      })
    })
    tx()
    this.fileStore.getGroupArtifactsDir(host.id, id)
    this.fileStore.ensureBotWorkspace(
      host.id,
      gaId,
      `# 群助手\n\n负责「${groupName}」的讨论整理、每日汇报、待办追踪，以及维护当前项目的共享记忆（MEMORY.md）与群产物。回复简洁、结构化，不直接修改业务源码。`,
      '',
    )
    const group: Conversation = {
      id,
      projectId: projId,
      kind: 'group',
      name: groupName,
      subtitle,
      logo: input.logo || undefined,
      members,
      pinned: false,
      unread: 0,
    }
    return { group, assistantBot }
  }

  async updateGroup(host: HostConfig, groupId: string, patch: GroupDraft): Promise<Conversation> {
    const db = this.openDb(host)
    const now = new Date().toISOString()
    const gaId = `ga-${groupId}`
    const others = patch.members.filter((m) => m !== 'me' && m !== gaId)
    const hasGa = patch.members.includes(gaId)
    const members = hasGa ? ['me', gaId, ...others] : ['me', ...others]
    const subtitle = `${members.length - 1} 个 bot · 1 位成员`
    const tx = db.transaction(() => {
      db.prepare(`
        UPDATE conversations SET name = ?, logo = ?, subtitle = ?, updated_at = ?
        WHERE id = ? AND kind = 'group'
      `).run(patch.name.trim(), patch.logo || null, subtitle, now, groupId)
      db.prepare('DELETE FROM conversation_members WHERE conversation_id = ?').run(groupId)
      members.forEach((m, idx) => {
        db.prepare('INSERT INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, ?)').run(groupId, m, idx)
      })
    })
    tx()
    const row = db.prepare('SELECT project_id, pinned, unread FROM conversations WHERE id = ?').get(groupId) as {
      project_id: string | null
      pinned: number
      unread: number
    } | undefined
    return {
      id: groupId,
      projectId: row?.project_id ?? DEFAULT_PROJECT_ID,
      kind: 'group',
      name: patch.name.trim(),
      subtitle,
      logo: patch.logo || undefined,
      members,
      pinned: Boolean(row?.pinned),
      unread: Number(row?.unread ?? 0),
    }
  }

  async deleteGroup(host: HostConfig, groupId: string): Promise<void> {
    const db = this.openDb(host)
    const gaId = `ga-${groupId}`
    const candidateRows = db
      .prepare('SELECT attachments_json FROM messages WHERE conversation_id = ? AND attachments_json IS NOT NULL')
      .all(groupId) as Array<{ attachments_json: string | null }>
    const candidatePaths = this.extractAttachmentPaths(candidateRows)
    const tx = db.transaction(() => {
      db.prepare("DELETE FROM conversations WHERE id = ? AND kind = 'group'").run(groupId)
      db.prepare('DELETE FROM bots WHERE id = ?').run(gaId)
    })
    tx()
    this.fileStore.removeBotWorkspace(host.id, gaId)
    this.pruneUnreferencedAttachments(db, candidatePaths)
  }

  async deleteArtifact(host: HostConfig, artifactId: string): Promise<void> {
    const db = this.openDb(host)
    db.prepare('DELETE FROM artifacts WHERE id = ?').run(artifactId)
  }

  async markRead(host: HostConfig, conversationId: string): Promise<void> {
    const db = this.openDb(host)
    db.prepare('UPDATE conversations SET unread = 0 WHERE id = ?').run(conversationId)
  }

  async upsertTab(host: HostConfig, tab: DirectTab): Promise<DirectTab> {
    const db = this.openDb(host)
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
      const cnt = (db.prepare('SELECT COUNT(*) AS cnt FROM direct_tabs WHERE bot_id = ?').get(tab.botId) as { cnt: number }).cnt
      db.prepare(`
        INSERT INTO direct_tabs(id, bot_id, project_id, title, kind, engine, model, thinking_level, cwd, branch, external_session_id, handoff_json, sort_order, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        tab.id,
        tab.botId,
        tab.projectId ?? DEFAULT_PROJECT_ID,
        tab.title,
        tab.kind,
        tab.engine ?? null,
        tab.model !== undefined ? tab.model : null,
        tab.thinkingLevel !== undefined ? tab.thinkingLevel : null,
        tab.cwd?.trim() || null,
        tab.branch?.trim() || null,
        tab.externalSessionId ?? null,
        tab.handoff ? JSON.stringify(tab.handoff) : null,
        cnt,
        new Date().toISOString(),
      )
      return tab
    }
  }

  async closeTab(host: HostConfig, botId: string, tabId: string): Promise<void> {
    const db = this.openDb(host)
    const row = db
      .prepare('SELECT message_count, external_session_id FROM direct_tabs WHERE id = ? AND bot_id = ?')
      .get(tabId, botId) as { message_count?: number; external_session_id?: string | null } | undefined
    if (!row) return
    if ((row.message_count ?? 0) > 0 || Boolean(row.external_session_id)) {
      // Preserve session in SQLite history; closing tab only hides it from the open tab bar
      db.prepare('UPDATE direct_tabs SET archived = 1 WHERE id = ? AND bot_id = ?').run(tabId, botId)
      return
    }
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM direct_tabs WHERE id = ? AND bot_id = ?').run(tabId, botId)
      db.prepare('DELETE FROM messages WHERE tab_id = ?').run(tabId)
    })
    tx()
  }

  async listSessionHistory(
    host: HostConfig,
    input: { projectId: string; botId: string; query?: string },
  ): Promise<SessionHistoryItem[]> {
    const db = this.openDb(host)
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

  async restoreSession(host: HostConfig, botId: string, tabId: string): Promise<RestoredSessionResult | null> {
    const db = this.openDb(host)
    const row = db
      .prepare('SELECT * FROM direct_tabs WHERE id = ? AND bot_id = ?')
      .get(tabId, botId) as Record<string, unknown> | undefined
    if (!row) return null

    if (row.archived) {
      db.prepare('UPDATE direct_tabs SET archived = 0 WHERE id = ? AND bot_id = ?').run(tabId, botId)
    }

    const tab: DirectTab = {
      id: String(row.id),
      botId: String(row.bot_id),
      projectId: row.project_id ? String(row.project_id) : DEFAULT_PROJECT_ID,
      title: String(row.title),
      kind: row.kind as 'chat' | 'terminal',
      engine: row.engine ? String(row.engine) : undefined,
      model: typeof row.model === 'string' ? row.model : undefined,
      thinkingLevel: typeof row.thinking_level === 'string' ? (row.thinking_level as ThinkingLevel) : undefined,
      cwd: row.cwd ? String(row.cwd) : undefined,
      branch: row.branch ? String(row.branch) : undefined,
      externalSessionId: row.external_session_id ? String(row.external_session_id) : undefined,
      handoff: safeJson(row.handoff_json as string | null),
    }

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

    const artifactsByMsg = this.loadArtifactsForMessageIds(
      db,
      msgRows.map((r) => String(r.id)),
    )
    const messages: Message[] = msgRows.map((r) => this.mapMessageRow(r, artifactsByMsg.get(String(r.id))))

    return { tab, messages, hasMore }
  }

  async deleteSession(host: HostConfig, botId: string, tabId: string): Promise<void> {
    const db = this.openDb(host)
    const candidateRows = db
      .prepare('SELECT attachments_json FROM messages WHERE tab_id = ? AND attachments_json IS NOT NULL')
      .all(tabId) as Array<{ attachments_json: string | null }>
    const candidatePaths = this.extractAttachmentPaths(candidateRows)
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM direct_tabs WHERE id = ? AND bot_id = ?').run(tabId, botId)
      db.prepare('DELETE FROM messages WHERE tab_id = ?').run(tabId)
    })
    tx()
    this.pruneUnreferencedAttachments(db, candidatePaths)
  }

  async updatePaneState(host: HostConfig, paneKey: string, pane: BotPaneState): Promise<void> {
    const db = this.openDb(host)
    db.prepare(`
      INSERT INTO project_bot_panes(pane_key, active_tab_id, split_tab_id) VALUES (?, ?, ?)
      ON CONFLICT(pane_key) DO UPDATE SET active_tab_id = excluded.active_tab_id, split_tab_id = excluded.split_tab_id
    `).run(paneKey, pane.activeTabId, pane.splitTabId ?? null)
  }

  private loadGroupMessagesRecent(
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

  private loadGroupMessagesByIds(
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

  private loadGroupMessagesAllBounded(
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

  private loadGroupMessagesSinceLast(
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

  private loadRecentGroupArtifactsForBot(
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
    const byMsg = this.loadArtifactsForMessageIds(db, orderedMsgIds)
    const result: ArtifactRef[] = []
    for (const msgId of orderedMsgIds) {
      const list = byMsg.get(msgId)
      if (list) result.push(...list)
    }
    return result
  }

  async sendMessage(host: HostConfig, input: SendMessageInput): Promise<Message> {
    const db = this.openDb(host)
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

        const people = await this.getPeopleByIds(host, memberIds)
        const mentionedBotIds = memberIds.filter(
          (id) => id !== 'me' && people[id] && mentionedNames.has(people[id].name),
        )

        if (mentionedBotIds.length > 0) {
          const scope: ContextScope = input.scope ?? 'recent1'
          const recentCount = parseRecentContextCount(scope)

          let sharedSlice: Array<{ id: string; sender: string; text: string; time: string }> | null = null
          if (scope === 'selected') {
            sharedSlice = this.loadGroupMessagesByIds(db, input.conversationId, input.selectedMessageIds ?? [])
          } else if (recentCount !== null) {
            sharedSlice = this.loadGroupMessagesRecent(db, input.conversationId, recentCount)
          } else if (scope === 'all') {
            sharedSlice = this.loadGroupMessagesAllBounded(db, input.conversationId)
          }

          const slicesByBot = new Map<string, Array<{ id: string; sender: string; text: string; time: string }>>()
          const missingSenderIds = new Set<string>()
          for (const botId of mentionedBotIds) {
            const slice =
              sharedSlice ?? this.loadGroupMessagesSinceLast(db, input.conversationId, botId)
            slicesByBot.set(botId, slice)
            for (const m of slice) {
              if (!people[m.sender]) missingSenderIds.add(m.sender)
            }
          }

          if (missingSenderIds.size > 0) {
            Object.assign(people, await this.getPeopleByIds(host, Array.from(missingSenderIds)))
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
            for (const a of this.loadRecentGroupArtifactsForBot(db, input.conversationId, botId)) {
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

  async insertAssistantMessage(
    host: HostConfig,
    input: { conversationId: string; tabId?: string; sender: string; text?: string; sourceMessageId?: string },
  ): Promise<Message> {
    const db = this.openDb(host)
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

  async updateAssistantMessage(
    host: HostConfig,
    messageId: string,
    patch: { text?: string; tools?: Message['tools']; approval?: Message['approval']; failed?: boolean },
  ): Promise<void> {
    const db = this.openDb(host)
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

  async updateTabSessionId(host: HostConfig, tabId: string, externalSessionId: string): Promise<void> {
    const db = this.openDb(host)
    db.prepare('UPDATE direct_tabs SET external_session_id = ? WHERE id = ?').run(externalSessionId, tabId)
  }

  async resolveApproval(
    host: HostConfig,
    messageId: string,
    decisionOrResolution: 'approved' | 'rejected' | InteractionResolution,
  ): Promise<Message | null> {
    const db = this.openDb(host)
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

  closeHost(hostId: string): void {
    const db = this.dbs.get(hostId)
    if (!db) return
    try {
      db.pragma('wal_checkpoint(TRUNCATE)')
    } catch {
      // Ignore checkpoint errors on close
    }
    try {
      db.close()
    } catch {
      // Ignore close errors
    }
    this.dbs.delete(hostId)
  }

  checkpointAndCloseAll(): void {
    for (const hostId of Array.from(this.dbs.keys())) {
      this.closeHost(hostId)
    }
  }
}
