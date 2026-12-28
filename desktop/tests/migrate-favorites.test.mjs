import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')
const Database = require('better-sqlite3')

function load(relative) {
  const { outputFiles } = buildSync({
    entryPoints: [fileURLToPath(new URL(relative, import.meta.url))],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    write: false,
    alias: { '@shared': fileURLToPath(new URL('../src/shared', import.meta.url)) },
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', outputFiles[0].text)(mod, mod.exports, require)
  return mod.exports
}

const { BotFileStore } = load('../src/main/storage/file-store.ts')
const { initializeHostDatabase } = load('../src/main/storage/host-store/schema.ts')
const { migrateFavoritesToArtifacts } = load('../src/main/storage/host-store/migrate-favorites.ts')
const { listScopedArtifacts } = load('../src/main/storage/host-store/artifacts-repo.ts')

const localHost = { id: 'local', name: '本机', kind: 'local', status: 'connected' }

test('schema v19 migrates legacy favorite_messages into project-scoped file artifacts safely and idempotently', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'bot-chat-mig-fav-'))
  try {
    const fileStore = new BotFileStore(tmpDir)
    const hostDir = fileStore.getHostDir(localHost.id)
    const dbPath = path.join(hostDir, 'bot-chat.sqlite')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(hostDir, { recursive: true })

    // 1. Initialize database and simulate pre-v19 state
    const db = new Database(dbPath)
    initializeHostDatabase(db, localHost, hostDir, fileStore)
    db.prepare('DELETE FROM schema_migrations WHERE version = 19').run()

    const now = new Date().toISOString()
    db.prepare(
      `INSERT INTO projects(id, name, kind, initials, color, is_active, sort_order, created_at, updated_at)
       VALUES ('proj-1', '测试项目', 'project', '测', 'indigo', 1, 1, ?, ?)`,
    ).run(now, now)
    db.prepare(
      `INSERT INTO conversations(id, kind, name, project_id, created_at, updated_at)
       VALUES ('conv-1', 'direct', '设计', 'proj-1', ?, ?)`,
    ).run(now, now)
    db.prepare(
      `INSERT INTO messages(id, conversation_id, tab_id, sender, text, time_label, created_at)
       VALUES ('msg-live', 'conv-1', 'tab-1', 'me', '# 常用排查命令\n\ngit status && npm test', '10:00', ?)`,
    ).run(now)
    db.prepare(
      `INSERT INTO messages(id, conversation_id, tab_id, sender, text, time_label, created_at)
       VALUES ('msg-dup', 'conv-1', 'tab-1', 'design', '已经存过产物的消息', '10:01', ?)`,
    ).run(now)

    // Existing artifact for msg-dup so migration skips duplicating it
    db.prepare(
      `INSERT INTO artifacts(
         id, conversation_id, tab_id, message_id, producer_bot_id, kind, title, ref, summary,
         access, project_id, format, share_scope, created_at, updated_at
       ) VALUES ('art-existing', 'conv-1', 'tab-1', 'msg-dup', 'design', 'doc', '已存在', 'existing.md', '', 'read-only', 'proj-1', 'markdown', 'message', ?, ?)`,
    ).run(now, now)

    // Seed legacy favorite_messages covering normal, deleted message, deleted conversation, attachment-only, duplicate, and empty
    const insertFav = db.prepare(`
      INSERT INTO favorite_messages(
        id, project_id, bot_id, conversation_id, tab_id, message_id,
        sender, sender_name, text, attachments_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    const ts1 = Date.parse('2026-01-10T08:00:00.000Z')
    const ts2 = Date.parse('2026-01-11T09:00:00.000Z')
    const ts3 = Date.parse('2026-01-12T10:00:00.000Z')
    const ts4 = Date.parse('2026-01-13T11:00:00.000Z')

    // Case A: live message
    insertFav.run('fav-1', 'proj-1', 'design', 'conv-1', 'tab-1', 'msg-live', 'me', '我', '# 常用排查命令\n\ngit status && npm test', null, ts1)
    // Case B: message was deleted, conversation exists
    insertFav.run('fav-2', 'proj-1', 'design', 'conv-1', null, 'msg-deleted', 'design', '设计', '请按简洁风格输出方案', null, ts2)
    // Case C: both conversation and message were deleted (must fallback to proj-1's conv-1)
    insertFav.run('fav-3', 'proj-1', 'design', 'conv-deleted', null, 'msg-gone', 'me', '我', '跨对话已删除但仍需保留的 Prompt', null, ts3)
    // Case D: attachment-only favorite
    insertFav.run('fav-4', 'proj-1', 'design', 'conv-1', null, 'msg-att-only', 'me', '我', '', JSON.stringify([{ id: 'a1', name: 'spec.pdf', path: '/tmp/spec.pdf', mimeType: 'application/pdf', size: 123 }]), ts4)
    // Case E: duplicate of already-saved artifact
    insertFav.run('fav-5', 'proj-1', 'design', 'conv-1', 'tab-1', 'msg-dup', 'design', '设计', '已经存过产物的消息', null, ts4 + 1000)
    // Case F: empty favorite (skipped)
    insertFav.run('fav-6', 'proj-1', 'design', 'conv-1', null, 'msg-empty', 'me', '我', '   ', null, ts4 + 2000)

    // 2. Run initializeHostDatabase to trigger v19 migration
    initializeHostDatabase(db, localHost, hostDir, fileStore)

    const v19 = db.prepare('SELECT version FROM schema_migrations WHERE version = 19').get()
    assert.ok(v19, 'schema_migrations version 19 should be recorded')

    // 3. Verify migrated project-scoped artifacts
    const projectArtifacts = listScopedArtifacts(db, { projectId: 'proj-1', scope: 'project' })
    assert.equal(projectArtifacts.length, 4)

    const byId = Object.fromEntries(projectArtifacts.map((a) => [a.id, a]))
    assert.ok(byId['art-fav-fav-1'])
    assert.equal(byId['art-fav-fav-1'].title, '常用排查命令')
    assert.equal(byId['art-fav-fav-1'].messageId, 'msg-live')
    assert.equal(byId['art-fav-fav-1'].tabId, 'tab-1')
    assert.equal(byId['art-fav-fav-1'].shareScope, 'project')
    assert.equal(byId['art-fav-fav-1'].createdAt, new Date(ts1).toISOString())
    assert.ok(byId['art-fav-fav-1'].filePath)
    const diskContent = await readFile(byId['art-fav-fav-1'].filePath, 'utf-8')
    assert.equal(diskContent, '# 常用排查命令\n\ngit status && npm test')

    // Deleted message should have messageId omitted/undefined but still migrated
    assert.ok(byId['art-fav-fav-2'])
    assert.equal(byId['art-fav-fav-2'].messageId, undefined)
    assert.equal(byId['art-fav-fav-2'].title, '请按简洁风格输出方案')

    // Deleted conversation should fall back to conv-1
    assert.ok(byId['art-fav-fav-3'])
    assert.equal(byId['art-fav-fav-3'].conversationId, 'conv-1')
    assert.equal(byId['art-fav-fav-3'].messageId, undefined)

    // Attachment-only favorite
    assert.ok(byId['art-fav-fav-4'])
    assert.equal(byId['art-fav-fav-4'].title, '附件：spec.pdf')

    // Duplicate & empty were not created
    assert.equal(byId['art-fav-fav-5'], undefined)
    assert.equal(byId['art-fav-fav-6'], undefined)

    // 4. Legacy table remains intact as read-only backup
    const backupCount = db.prepare('SELECT COUNT(*) AS cnt FROM favorite_messages').get().cnt
    assert.equal(backupCount, 6)

    // 5. Running migrateFavoritesToArtifacts again is strictly idempotent
    const secondRun = migrateFavoritesToArtifacts(db, localHost, fileStore)
    assert.equal(secondRun.migrated, 0)
    assert.equal(secondRun.skipped, 6)

    db.close()
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})
