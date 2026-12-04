// Run with: ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron scripts/test-template-unlink-migration.cjs
// Verifies migration v12 unlinks template bots from existing projects without deleting history.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Database = require('better-sqlite3')
const { build } = require('esbuild')

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-v12-test-'))

async function main() {
  const betterSqlitePath = require.resolve('better-sqlite3')
  const externalSqlite = {
    name: 'external-better-sqlite3',
    setup(b) {
      b.onResolve({ filter: /^better-sqlite3$/ }, () => ({ path: betterSqlitePath, external: true }))
    },
  }
  await build({
    entryPoints: [path.join(__dirname, '../src/main/storage/host-store.ts')],
    outfile: path.join(tempDir, 'host-store.cjs'),
    bundle: true, platform: 'node', format: 'cjs', plugins: [externalSqlite],
  })
  await build({
    entryPoints: [path.join(__dirname, '../src/main/storage/file-store.ts')],
    outfile: path.join(tempDir, 'file-store.cjs'),
    bundle: true, platform: 'node', format: 'cjs',
  })
  const { LocalSqliteHostStore } = require(path.join(tempDir, 'host-store.cjs'))
  const { BotFileStore } = require(path.join(tempDir, 'file-store.cjs'))

  const dataDir = path.join(tempDir, 'data')
  const fileStore = new BotFileStore(dataDir)
  const store = new LocalSqliteHostStore(dataDir, fileStore)
  const host = { id: 'local', kind: 'local', name: '本机', status: 'connected' }

  // 1. Build a DB in the pre-v12 shape: run all migrations, then roll back v12 and re-link templates
  await store.loadSnapshot(host)
  const tpl = await store.createBot(host, { name: '设计', role: 'UI', projectId: 'general' })
  const proj = await store.createProject(host, { name: '老项目', botIds: [] })
  store.checkpointAndCloseAll()

  const dbPath = path.join(dataDir, 'hosts', 'local', 'bot-chat.sqlite')
  const raw = new Database(dbPath)
  const projId = proj.project.id
  const groupId = proj.group.id
  raw.prepare('DELETE FROM schema_migrations WHERE version = 12').run()
  raw.prepare('INSERT INTO project_bots(project_id, bot_id, sort_order) VALUES (?, ?, 0)').run(projId, tpl.bot.id)
  raw.prepare('INSERT INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, 9)').run(groupId, tpl.bot.id)
  raw.prepare(`INSERT INTO messages(id, conversation_id, sender, text, time_label, created_at)
               VALUES ('m-old', ?, ?, '老群消息', '10:00', ?)`).run(groupId, tpl.bot.id, new Date().toISOString())
  raw.close()

  // 2. Re-open -> v12 runs
  const store2 = new LocalSqliteHostStore(dataDir, fileStore)
  const snap = await store2.loadSnapshot(host)
  const p = snap.projects.find((x) => x.id === projId)
  assert.ok(!p.botIds.includes(tpl.bot.id), 'template must be unlinked from project')
  const g = snap.conversations.find((c) => c.id === groupId)
  assert.ok(!g.members.includes(tpl.bot.id), 'template must be removed from project group')
  assert.ok(snap.people[tpl.bot.id]?.isTemplate, 'template bot must remain in template library')
  assert.ok(snap.messages.some((m) => m.id === 'm-old'), 'history must be preserved')
  const backups = fs.readdirSync(path.join(dataDir, 'hosts', 'local')).filter((f) => f.startsWith('bot-chat.pre-v12-'))
  assert.equal(backups.length, 1, 'a pre-migration backup should be created')
  store2.checkpointAndCloseAll()
  fileStore.closeAllWatchers()
  console.log('template unlink migration (v12): OK')
}

main()
  .catch((err) => { console.error(err); process.exitCode = 1 })
  .finally(() => fs.rmSync(tempDir, { recursive: true, force: true }))
