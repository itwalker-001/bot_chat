import path from 'path'
import type Database from 'better-sqlite3'
import { DEFAULT_PROJECT_ID, GENERAL_PROJECT_ID, type HostConfig } from '../../../shared/types'
import type { BotFileStore } from '../file-store'
import { compactHistoryPreview } from './mappers'
import { migrateFavoritesToArtifacts } from './migrate-favorites'

export const SCHEMA_SQL = `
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

CREATE TABLE IF NOT EXISTS favorite_messages (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  tab_id TEXT,
  message_id TEXT NOT NULL UNIQUE,
  sender TEXT NOT NULL,
  sender_name TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  attachments_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_favorites_project_created
  ON favorite_messages(project_id, created_at DESC);
`

function seedInitialData(db: Database.Database, host: HostConfig, fileStore: BotFileStore): void {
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
      fileStore.ensureBotWorkspace(host.id, b.id, b.soul, '')
    }
  })
  tx()
}

export function initializeHostDatabase(
  db: Database.Database,
  host: HostConfig,
  hostDir: string,
  fileStore: BotFileStore,
): void {
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = NORMAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')
  db.exec(SCHEMA_SQL)

  const migrated = db.prepare('SELECT version FROM schema_migrations WHERE version = 1').get()
  if (!migrated) {
    seedInitialData(db, host, fileStore)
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

    fileStore.ensureBotWorkspace(host.id, assistantId, assistantSoul, '')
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
        fileStore.ensureBotWorkspace(host.id, gaId, soul, '')
      }
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (5, ?)').run(now)
    })
    tx()
    db.pragma('foreign_keys = ON')
    fileStore.removeBotWorkspace(host.id, 'group-assistant')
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

  // Bind native session handles to the directory in which they started, independently
  // of tab.cwd (which must remain NULL for tabs following their Bot).
  if (!db.prepare('SELECT version FROM schema_migrations WHERE version = 15').get()) {
    db.transaction(() => {
      db.exec(`
        ALTER TABLE direct_tabs ADD COLUMN session_cwd TEXT;
        UPDATE direct_tabs SET session_cwd = COALESCE(
          NULLIF(TRIM(cwd), ''),
          (SELECT NULLIF(TRIM(b.cwd), '') FROM bots b WHERE b.id = direct_tabs.bot_id),
          (SELECT NULLIF(TRIM(p.root_path), '') FROM projects p WHERE p.id = direct_tabs.project_id),
          '~'
        ) WHERE external_session_id IS NOT NULL;
      `)
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (15, ?)').run(new Date().toISOString())
    })()
  }

  // Project-level artifact sources (Git design repos, linked folders, managed imported files).
  if (!db.prepare('SELECT version FROM schema_migrations WHERE version = 16').get()) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS project_artifact_sources (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('git', 'linked', 'managed')),
          host_id TEXT NOT NULL DEFAULT 'local',
          git_url TEXT,
          branch TEXT,
          local_path TEXT NOT NULL,
          last_synced_at TEXT,
          last_commit TEXT,
          last_error TEXT,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_project_artifact_sources_project
          ON project_artifact_sources(project_id, sort_order ASC, created_at ASC);
      `)
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (16, ?)').run(new Date().toISOString())
    })()
  }

  // Four-tier manual artifact sharing (L1 message -> L2 bot -> L3 group -> L4 project)
  // plus file-backed single artifact metadata.
  if (!db.prepare('SELECT version FROM schema_migrations WHERE version = 17').get()) {
    db.transaction(() => {
      db.exec(`
        ALTER TABLE artifacts ADD COLUMN project_id TEXT NOT NULL DEFAULT 'default';
        ALTER TABLE artifacts ADD COLUMN format TEXT NOT NULL DEFAULT 'markdown';
        ALTER TABLE artifacts ADD COLUMN file_path TEXT;
        ALTER TABLE artifacts ADD COLUMN host_id TEXT NOT NULL DEFAULT 'local';
        ALTER TABLE artifacts ADD COLUMN share_scope TEXT NOT NULL DEFAULT 'message';
        ALTER TABLE artifacts ADD COLUMN shared_bot_id TEXT;
        ALTER TABLE artifacts ADD COLUMN shared_group_id TEXT;
        ALTER TABLE artifacts ADD COLUMN updated_at TEXT;

        UPDATE artifacts
        SET project_id = COALESCE(
          (SELECT c.project_id FROM conversations c WHERE c.id = artifacts.conversation_id),
          'default'
        ),
        updated_at = COALESCE(updated_at, created_at);

        CREATE INDEX IF NOT EXISTS idx_artifacts_project_scope
          ON artifacts(project_id, share_scope, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_artifacts_shared_bot
          ON artifacts(project_id, shared_bot_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_artifacts_shared_group
          ON artifacts(project_id, shared_group_id, created_at DESC);
      `)
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (17, ?)').run(new Date().toISOString())
    })()
  }

  // Bind message-scoped artifacts to their direct chat tab_id so switching tabs/sessions
  // under the same Bot (and Simple Mode conversations) isolates "current conversation" artifacts.
  if (!db.prepare('SELECT version FROM schema_migrations WHERE version = 18').get()) {
    db.transaction(() => {
      const artCols = db.prepare('PRAGMA table_info(artifacts)').all() as Array<{ name: string }>
      if (!artCols.some((c) => c.name === 'tab_id')) {
        db.exec('ALTER TABLE artifacts ADD COLUMN tab_id TEXT;')
      }
      db.exec(`
        UPDATE artifacts
        SET tab_id = (SELECT m.tab_id FROM messages m WHERE m.id = artifacts.message_id)
        WHERE tab_id IS NULL AND message_id IS NOT NULL;

        CREATE INDEX IF NOT EXISTS idx_artifacts_conv_tab
          ON artifacts(project_id, conversation_id, tab_id, created_at DESC);
      `)
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (18, ?)').run(new Date().toISOString())
    })()
  }

  // Migrate legacy favorite_messages into file-backed project-scoped artifacts (Plan A).
  if (!db.prepare('SELECT version FROM schema_migrations WHERE version = 19').get()) {
    db.transaction(() => {
      migrateFavoritesToArtifacts(db, host, fileStore)
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (19, ?)').run(new Date().toISOString())
    })()
  }

  // Decouple artifacts from ON DELETE CASCADE on conversations/messages so deleting an AI chat,
  // Bot, or group never silently wipes saved artifacts; also rescue any previously orphaned
  // artifacts into project scope so they always keep a visible entry point.
  if (!db.prepare('SELECT version FROM schema_migrations WHERE version = 20').get()) {
    const now = new Date().toISOString()
    db.pragma('foreign_keys = OFF')
    const tx = db.transaction(() => {
      db.exec(`
        CREATE TABLE artifacts_v20 (
          id TEXT PRIMARY KEY,
          conversation_id TEXT NOT NULL,
          message_id TEXT,
          producer_bot_id TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('doc', 'commit', 'worktree', 'file')),
          title TEXT NOT NULL,
          ref TEXT NOT NULL,
          summary TEXT NOT NULL DEFAULT '',
          access TEXT NOT NULL CHECK (access IN ('read-only', 'branch-from')),
          preview TEXT,
          created_at TEXT NOT NULL,
          project_id TEXT NOT NULL DEFAULT 'default',
          format TEXT NOT NULL DEFAULT 'markdown',
          file_path TEXT,
          host_id TEXT NOT NULL DEFAULT 'local',
          share_scope TEXT NOT NULL DEFAULT 'message',
          shared_bot_id TEXT,
          shared_group_id TEXT,
          updated_at TEXT,
          tab_id TEXT
        );
        INSERT INTO artifacts_v20(
          id, conversation_id, message_id, producer_bot_id, kind, title, ref, summary,
          access, preview, created_at, project_id, format, file_path, host_id, share_scope,
          shared_bot_id, shared_group_id, updated_at, tab_id
        )
        SELECT
          id, conversation_id, message_id, producer_bot_id, kind, title, ref, summary,
          access, preview, created_at,
          COALESCE(project_id, 'default'),
          COALESCE(format, 'markdown'),
          file_path,
          COALESCE(host_id, 'local'),
          COALESCE(share_scope, 'message'),
          shared_bot_id, shared_group_id,
          COALESCE(updated_at, created_at),
          tab_id
        FROM artifacts;
        DROP TABLE artifacts;
        ALTER TABLE artifacts_v20 RENAME TO artifacts;

        CREATE INDEX IF NOT EXISTS idx_artifacts_conv_created
          ON artifacts(conversation_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_artifacts_message
          ON artifacts(message_id);
        CREATE INDEX IF NOT EXISTS idx_artifacts_project_scope
          ON artifacts(project_id, share_scope, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_artifacts_shared_bot
          ON artifacts(project_id, shared_bot_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_artifacts_shared_group
          ON artifacts(project_id, shared_group_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_artifacts_conv_tab
          ON artifacts(project_id, conversation_id, tab_id, created_at DESC);
      `)

      // Step 1: Rescue orphaned direct-chat artifacts up one level to their owning Bot when the Bot still exists.
      db.prepare(`
        UPDATE artifacts
        SET share_scope = 'bot',
            shared_bot_id = COALESCE(
              (SELECT cm.member_id
               FROM conversations c
               INNER JOIN conversation_members cm ON cm.conversation_id = c.id
               INNER JOIN bots b ON b.id = cm.member_id
               WHERE c.id = artifacts.conversation_id AND c.kind = 'direct' AND cm.member_id != 'me'
               LIMIT 1),
              (SELECT b.id FROM bots b WHERE b.id = artifacts.producer_bot_id LIMIT 1)
            ),
            shared_group_id = NULL,
            tab_id = NULL,
            message_id = NULL,
            updated_at = ?
        WHERE share_scope = 'message'
          AND tab_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM direct_tabs dt WHERE dt.id = artifacts.tab_id)
          AND (
            EXISTS (
              SELECT 1
              FROM conversations c
              INNER JOIN conversation_members cm ON cm.conversation_id = c.id
              INNER JOIN bots b ON b.id = cm.member_id
              WHERE c.id = artifacts.conversation_id AND c.kind = 'direct' AND cm.member_id != 'me'
            )
            OR EXISTS (SELECT 1 FROM bots b WHERE b.id = artifacts.producer_bot_id)
          )
      `).run(now)

      // Step 2: Rescue any remaining orphaned artifacts (deleted Bot / deleted Group / missing conversation) to project scope.
      db.prepare(`
        UPDATE artifacts
        SET share_scope = 'project',
            shared_bot_id = NULL,
            shared_group_id = NULL,
            tab_id = NULL,
            message_id = NULL,
            updated_at = ?
        WHERE (
          share_scope = 'message' AND (
            (tab_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM direct_tabs dt WHERE dt.id = artifacts.tab_id))
            OR (tab_id IS NULL AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = artifacts.conversation_id))
          )
        ) OR (
          share_scope = 'bot' AND (
            shared_bot_id IS NULL OR NOT EXISTS (SELECT 1 FROM bots b WHERE b.id = artifacts.shared_bot_id)
          )
        ) OR (
          share_scope = 'group' AND (
            shared_group_id IS NULL OR NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = artifacts.shared_group_id AND c.kind = 'group')
          )
        )
      `).run(now)

      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (20, ?)').run(now)
    })
    tx()
    db.pragma('foreign_keys = ON')
  }
}
