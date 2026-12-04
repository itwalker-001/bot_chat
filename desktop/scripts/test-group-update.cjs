// Run with: ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron scripts/test-group-update.cjs
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Database = require('better-sqlite3')
const { buildSync } = require('esbuild')

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-group-test-'))
const bundlePath = path.join(tempDir, 'host-store.cjs')
buildSync({
  entryPoints: [path.join(__dirname, '../src/main/storage/host-store.ts')],
  outfile: bundlePath, bundle: true, platform: 'node', format: 'cjs',
  external: ['better-sqlite3'],
  alias: { 'better-sqlite3': require.resolve('better-sqlite3') },
})
const { LocalSqliteHostStore } = require(bundlePath)
const db = new Database(':memory:')
try {
  db.exec(`
    CREATE TABLE conversations (
      id TEXT PRIMARY KEY, project_id TEXT, kind TEXT, name TEXT,
      logo TEXT, subtitle TEXT, updated_at TEXT, pinned INTEGER, unread INTEGER
    );
    CREATE TABLE conversation_members (
      conversation_id TEXT, member_id TEXT, sort_order INTEGER,
      PRIMARY KEY (conversation_id, member_id)
    );
    INSERT INTO conversations VALUES ('group-1', 'project-1', 'group', '项目群', NULL, '', '', 1, 0);
    INSERT INTO conversation_members VALUES ('group-1', 'me', 0), ('group-1', 'ga-group-1', 1);
  `)
  const store = new LocalSqliteHostStore(tempDir, {})
  store.openDb = () => db
  store.updateGroup({ id: 'local' }, 'group-1', {
    name: '项目群', logo: '', members: ['me', 'ga-group-1', 'bot-1'],
  }).then((group) => {
    assert.equal(group.projectId, 'project-1')
    assert.equal(group.pinned, true)
    assert.deepEqual(group.members, ['me', 'ga-group-1', 'bot-1'])
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM conversations WHERE id = ?').get('group-1').count, 1)
    assert.deepEqual(
      db.prepare('SELECT member_id FROM conversation_members WHERE conversation_id = ? ORDER BY sort_order')
        .all('group-1').map((row) => row.member_id),
      group.members,
    )
    console.log('group update: OK')
  }).catch((error) => { console.error(error); process.exitCode = 1 })
} finally {
  process.on('exit', () => { db.close(); fs.rmSync(tempDir, { recursive: true, force: true }) })
}
