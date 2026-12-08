// Use Electron's Node runtime to match the better-sqlite3 native module:
// ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron --test tests/bot-profile.test.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')

function loadTs(relativePath) {
  const { outputFiles } = buildSync({
    entryPoints: [fileURLToPath(new URL(relativePath, import.meta.url))],
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'cjs',
    write: false,
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', outputFiles[0].text)(mod, mod.exports, require)
  return mod.exports
}

const { LocalSqliteHostStore } = loadTs('../src/main/storage/host-store.ts')
const { BotFileStore } = loadTs('../src/main/storage/file-store.ts')
const { GENERAL_PROJECT_ID, directConvId } = loadTs('../src/shared/types.ts')

for (const scope of ['general', 'project']) {
  test(`Bot name and role persist in the direct chat after reopening ${scope}`, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-profile-'))
    const files = new BotFileStore(dir)
    const store = new LocalSqliteHostStore(dir, files)
    const host = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }
    try {
      const projectId = scope === 'general' ? GENERAL_PROJECT_ID
        : (await store.createProject(host, { name: '测试项目', botIds: [] })).project.id
      const { bot, conversation } = await store.createBot(host, { projectId, name: '流程图助手', role: '旧职责' })
      const other = await store.createBot(host, { projectId, name: '其他 Bot', role: '其他职责' })
      const { group } = await store.createGroup(host, { projectId, name: '讨论群', members: [bot.id] })
      await store.updateBot(host, bot.id, { name: '图表助手', role: '负责绘图' })
      store.closeHost(host.id)

      const snapshot = await store.loadSnapshot(host)
      assert.equal(snapshot.people[bot.id].name, '图表助手')
      const reloaded = snapshot.conversations.find((c) => c.id === conversation.id)
      assert.equal(reloaded.name, '图表助手')
      assert.equal(reloaded.subtitle, '负责绘图')
      assert.deepEqual(reloaded.members, ['me', bot.id])
      assert.equal(snapshot.conversations.find((c) => c.id === other.conversation.id).name, '其他 Bot')
      assert.equal(snapshot.conversations.find((c) => c.id === group.id).name, '讨论群')
    } finally {
      store.checkpointAndCloseAll()
      files.closeAllWatchers()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
}

test('renaming updates every direct chat for the Bot, including legacy IDs', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-profile-'))
  const files = new BotFileStore(dir)
  const store = new LocalSqliteHostStore(dir, files)
  const host = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }
  try {
    const { bot, conversation } = await store.createBot(host, { projectId: GENERAL_PROJECT_ID, name: '旧名字', role: '旧职责' })
    const { project } = await store.createProject(host, { name: '测试项目', botIds: [] })
    const db = store.openDb(host)
    const ids = [bot.id, directConvId(project.id, bot.id)]
    for (const id of ids) {
      db.prepare(`INSERT INTO conversations(id, project_id, kind, name, subtitle, created_at, updated_at)
        VALUES (?, ?, 'direct', '旧名字', '旧职责', ?, ?)`).run(id, project.id, '2026-01-01', '2026-01-01')
      db.prepare('INSERT INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, ?)').run(id, 'me', 0)
      db.prepare('INSERT INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, ?)').run(id, bot.id, 1)
    }
    await store.updateBot(host, bot.id, { name: '新名字', role: '新职责' })
    store.closeHost(host.id)
    const snapshot = await store.loadSnapshot(host)
    for (const id of [...ids, conversation.id]) {
      const chat = snapshot.conversations.find((c) => c.id === id)
      assert.equal(chat.name, '新名字')
      assert.equal(chat.subtitle, '新职责')
    }
  } finally {
    store.checkpointAndCloseAll()
    files.closeAllWatchers()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
