// Run with Electron's Node runtime for better-sqlite3 compatibility:
// ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron --test tests/p1-pagination-sqlite.test.mjs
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

const { INITIAL_MESSAGE_PAGE_SIZE, messageBucketKey } = loadTs('../src/shared/types.ts')
const { BotFileStore } = loadTs('../src/main/storage/file-store.ts')
const { LocalSqliteHostStore } = loadTs('../src/main/storage/host-store.ts')

test('SQLite v14 creates performance indexes and FTS5 trigram search for session history', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-p1-fts-'))
  const fileStore = new BotFileStore(dir)
  const store = new LocalSqliteHostStore(dir, fileStore)
  const host = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }
  try {
    const proj = await store.createProject(host, { name: 'FtsProj', hostId: 'local', botIds: [] })
    const bot = await store.createBot(host, {
      name: '架构师',
      role: '设计',
      color: 'blue',
      engine: 'pi',
      model: 'openai/gpt-5',
      projectId: proj.project.id,
    })

    // Verify indexes & FTS5 table exist
    const db = store.dbs.get('local')
    const indexNames = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
      .all()
      .map((r) => r.name)
    assert.ok(indexNames.includes('idx_artifacts_message'))
    assert.ok(indexNames.includes('idx_messages_source_sender'))
    assert.ok(indexNames.includes('idx_messages_tab_created'))

    const ftsTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'direct_tabs_fts'")
      .get()
    assert.equal(ftsTable?.name, 'direct_tabs_fts')

    await store.upsertTab(host, {
      id: 'tab-alpha',
      botId: bot.bot.id,
      projectId: proj.project.id,
      title: '支付网关性能优化',
      kind: 'chat',
      branch: 'feat/payment-perf',
    })
    await store.upsertTab(host, {
      id: 'tab-beta',
      botId: bot.bot.id,
      projectId: proj.project.id,
      title: '登录样式微调',
      kind: 'chat',
      branch: 'fix/login-css',
    })

    // >=3 chars hits FTS5 trigram
    const ftsHits = await store.listSessionHistory(host, {
      projectId: proj.project.id,
      botId: bot.bot.id,
      query: '支付网关',
    })
    assert.equal(ftsHits.length, 1)
    assert.equal(ftsHits[0].id, 'tab-alpha')

    // <3 chars falls back to LIKE cleanly
    const shortHits = await store.listSessionHistory(host, {
      projectId: proj.project.id,
      botId: bot.bot.id,
      query: '登录',
    })
    assert.equal(shortHits.length, 1)
    assert.equal(shortHits[0].id, 'tab-beta')

    // Update triggers keep FTS5 in sync
    await store.upsertTab(host, {
      id: 'tab-beta',
      botId: bot.bot.id,
      projectId: proj.project.id,
      title: '重构鉴权中间件',
      kind: 'chat',
      branch: 'feat/auth-mw',
    })
    const updatedHits = await store.listSessionHistory(host, {
      projectId: proj.project.id,
      botId: bot.bot.id,
      query: '鉴权中间件',
    })
    assert.equal(updatedHits.length, 1)
    assert.equal(updatedHits[0].id, 'tab-beta')
  } finally {
    store.checkpointAndCloseAll()
    fileStore.closeAllWatchers()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('loadSnapshot paginates initial messages and loadOlderMessages pages backward cleanly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-p1-page-'))
  const fileStore = new BotFileStore(dir)
  const store = new LocalSqliteHostStore(dir, fileStore)
  const host = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }
  try {
    const proj = await store.createProject(host, { name: 'PageProj', hostId: 'local', botIds: [] })
    const bot = await store.createBot(host, {
      name: '开发',
      role: '开发',
      color: 'blue',
      engine: 'pi',
      model: 'openai/gpt-5',
      projectId: proj.project.id,
    })

    const db = store.dbs.get('local')
    const convId = bot.conversation.id
    const tabId = bot.defaultTab.id
    const total = INITIAL_MESSAGE_PAGE_SIZE + 35
    const insertStmt = db.prepare(`
      INSERT INTO messages(id, conversation_id, tab_id, sender, text, time_label, created_at)
      VALUES (?, ?, ?, 'me', ?, '10:00', ?)
    `)
    const baseTime = Date.UTC(2026, 0, 1, 10, 0, 0)
    db.transaction(() => {
      for (let i = 0; i < total; i++) {
        insertStmt.run(
          `msg-${String(i).padStart(4, '0')}`,
          convId,
          tabId,
          `message #${i}`,
          new Date(baseTime + i * 1000).toISOString(),
        )
      }
    })()

    const snapshot = await store.loadSnapshot(host)
    const tabMsgs = snapshot.messages.filter((m) => m.tabId === tabId)
    assert.equal(tabMsgs.length, INITIAL_MESSAGE_PAGE_SIZE)
    assert.equal(tabMsgs[0].id, `msg-${String(35).padStart(4, '0')}`)
    assert.equal(tabMsgs.at(-1).id, `msg-${String(total - 1).padStart(4, '0')}`)
    assert.equal(snapshot.hasMoreMessages?.[messageBucketKey(convId, tabId)], true)

    // Page 1 backward (limit 20 -> gets 15..34, hasMore = true)
    const page1 = await store.loadOlderMessages(host, {
      conversationId: convId,
      tabId,
      defaultTabId: tabId,
      beforeMessageId: tabMsgs[0].id,
      limit: 20,
    })
    assert.equal(page1.messages.length, 20)
    assert.equal(page1.hasMore, true)
    assert.equal(page1.messages[0].id, 'msg-0015')
    assert.equal(page1.messages.at(-1).id, 'msg-0034')

    // Page 2 backward (limit 20 -> gets 0..14, hasMore = false)
    const page2 = await store.loadOlderMessages(host, {
      conversationId: convId,
      tabId,
      defaultTabId: tabId,
      beforeMessageId: page1.messages[0].id,
      limit: 20,
    })
    assert.equal(page2.messages.length, 15)
    assert.equal(page2.hasMore, false)
    assert.equal(page2.messages[0].id, 'msg-0000')
    assert.equal(page2.messages.at(-1).id, 'msg-0014')
  } finally {
    store.checkpointAndCloseAll()
    fileStore.closeAllWatchers()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('restoreSession handles >1000 messages without SQLite IN limit error and bounds routes_json', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-p1-large-'))
  const fileStore = new BotFileStore(dir)
  const store = new LocalSqliteHostStore(dir, fileStore)
  const host = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }
  try {
    const proj = await store.createProject(host, { name: 'LargeProj', hostId: 'local', botIds: [] })
    const bot = await store.createBot(host, {
      name: '开发',
      role: '开发',
      color: 'blue',
      engine: 'pi',
      model: 'openai/gpt-5',
      projectId: proj.project.id,
    })
    const group = await store.createGroup(host, {
      projectId: proj.project.id,
      name: '大群',
      subtitle: '测试',
      members: [bot.bot.id],
    })

    const db = store.dbs.get('local')
    const bigTabId = 'tab-1200'
    await store.upsertTab(host, {
      id: bigTabId,
      botId: bot.bot.id,
      projectId: proj.project.id,
      title: '千条历史',
      kind: 'chat',
    })
    const insertStmt = db.prepare(`
      INSERT INTO messages(id, conversation_id, tab_id, sender, text, time_label, created_at)
      VALUES (?, ?, ?, 'me', ?, '11:00', ?)
    `)
    const baseTime = Date.UTC(2026, 0, 2, 11, 0, 0)
    db.transaction(() => {
      for (let i = 0; i < 1200; i++) {
        insertStmt.run(
          `big-${String(i).padStart(4, '0')}`,
          bot.conversation.id,
          bigTabId,
          `line ${i}`,
          new Date(baseTime + i * 1000).toISOString(),
        )
      }
    })()

    const restored = await store.restoreSession(host, bot.bot.id, bigTabId)
    assert.ok(restored)
    assert.equal(restored.messages.length, INITIAL_MESSAGE_PAGE_SIZE)
    assert.equal(restored.hasMore, true)
    assert.equal(restored.messages.at(-1).id, 'big-1199')

    // routes_json context bounding under scope='all'
    const longText = 'A'.repeat(3500)
    db.transaction(() => {
      for (let i = 0; i < 20; i++) {
        insertStmt.run(
          `grp-${String(i).padStart(3, '0')}`,
          group.group.id,
          null,
          longText,
          new Date(baseTime + i * 1000).toISOString(),
        )
      }
    })()

    const routed = await store.sendMessage(host, {
      conversationId: group.group.id,
      text: '@开发 总结全部群聊',
      scope: 'all',
    })
    const ctx = routed.routes?.[0]?.contextItems ?? []
    assert.ok(ctx.length > 0 && ctx.length < 20)
    const totalChars = ctx.reduce((sum, item) => sum + item.text.length, 0)
    assert.ok(totalChars <= 25000, `expected bounded context total chars, got ${totalChars}`)
    assert.ok(ctx.every((item) => item.text.length <= 2010))
  } finally {
    store.checkpointAndCloseAll()
    fileStore.closeAllWatchers()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('legacy direct messages (tab_id IS NULL) report hasMore under default tab bucket and page backward cleanly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-p1-legacy-direct-'))
  const fileStore = new BotFileStore(dir)
  const store = new LocalSqliteHostStore(dir, fileStore)
  const host = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }
  try {
    const proj = await store.createProject(host, { name: 'LegacyProj', hostId: 'local', botIds: [] })
    const bot = await store.createBot(host, {
      name: '开发',
      role: '开发',
      color: 'blue',
      engine: 'pi',
      model: 'openai/gpt-5',
      projectId: proj.project.id,
    })

    const db = store.dbs.get('local')
    const convId = bot.conversation.id
    const defaultTid = bot.defaultTab.id
    const insertStmt = db.prepare(`
      INSERT INTO messages(id, conversation_id, tab_id, sender, text, time_label, created_at)
      VALUES (?, ?, ?, 'me', ?, '09:00', ?)
    `)
    const baseTime = Date.UTC(2026, 0, 3, 9, 0, 0)
    // 90 legacy messages (tab_id IS NULL) + 10 modern messages (tab_id = defaultTid) = 100 total
    db.transaction(() => {
      for (let i = 0; i < 90; i++) {
        insertStmt.run(
          `legacy-${String(i).padStart(3, '0')}`,
          convId,
          null,
          `legacy #${i}`,
          new Date(baseTime + i * 1000).toISOString(),
        )
      }
      for (let i = 90; i < 100; i++) {
        insertStmt.run(
          `modern-${String(i).padStart(3, '0')}`,
          convId,
          defaultTid,
          `modern #${i}`,
          new Date(baseTime + i * 1000).toISOString(),
        )
      }
    })()

    // Ensure loadSnapshot does not use ROW_NUMBER() window full-table scan
    const origPrepare = db.prepare.bind(db)
    const executedSql = []
    db.prepare = (sql) => {
      executedSql.push(String(sql))
      return origPrepare(sql)
    }
    const snapshot = await store.loadSnapshot(host)
    db.prepare = origPrepare

    assert.ok(
      !executedSql.some((s) => /ROW_NUMBER\s*\(/i.test(s)),
      'loadSnapshot must use indexed Top-K queries instead of ROW_NUMBER() over all messages',
    )

    const defaultBucket = messageBucketKey(convId, defaultTid)
    const visibleDefaultMsgs = snapshot.messages.filter(
      (m) => m.conversationId === convId && (m.tabId ?? defaultTid) === defaultTid,
    )
    assert.equal(visibleDefaultMsgs.length, INITIAL_MESSAGE_PAGE_SIZE)
    assert.equal(visibleDefaultMsgs[0].id, 'legacy-020')
    assert.equal(visibleDefaultMsgs.at(-1).id, 'modern-099')
    assert.equal(snapshot.hasMoreMessages?.[defaultBucket], true)
    assert.equal(snapshot.hasMoreMessages?.[convId], undefined)

    // Paging backward from the first visible message (legacy-020) returns legacy-000..legacy-019
    const older = await store.loadOlderMessages(host, {
      conversationId: convId,
      tabId: defaultTid,
      defaultTabId: defaultTid,
      beforeMessageId: visibleDefaultMsgs[0].id,
      limit: 30,
    })
    assert.equal(older.messages.length, 20)
    assert.equal(older.hasMore, false)
    assert.equal(older.messages[0].id, 'legacy-000')
    assert.equal(older.messages.at(-1).id, 'legacy-019')
  } finally {
    store.checkpointAndCloseAll()
    fileStore.closeAllWatchers()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('group sendMessage reads bounded context and latest artifacts without scanning full history', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-p1-group-scoped-'))
  const fileStore = new BotFileStore(dir)
  const store = new LocalSqliteHostStore(dir, fileStore)
  const host = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }
  try {
    const proj = await store.createProject(host, { name: 'GroupScopeProj', hostId: 'local', botIds: [] })
    const dev = await store.createBot(host, {
      name: '开发',
      role: '后端',
      color: 'blue',
      engine: 'pi',
      model: 'openai/gpt-5',
      projectId: proj.project.id,
    })
    const qa = await store.createBot(host, {
      name: '测试',
      role: '质量',
      color: 'green',
      engine: 'pi',
      model: 'openai/gpt-5',
      projectId: proj.project.id,
    })
    const group = await store.createGroup(host, {
      projectId: proj.project.id,
      name: '协作群',
      subtitle: '测试',
      members: [dev.bot.id, qa.bot.id],
    })

    const db = store.dbs.get('local')
    const baseTime = Date.UTC(2026, 0, 4, 12, 0, 0)
    const insertMsg = db.prepare(`
      INSERT INTO messages(id, conversation_id, tab_id, sender, text, time_label, created_at)
      VALUES (?, ?, NULL, ?, ?, '12:00', ?)
    `)
    const insertArt = db.prepare(`
      INSERT INTO artifacts(id, conversation_id, message_id, producer_bot_id, kind, title, ref, summary, access, created_at)
      VALUES (?, ?, ?, ?, 'doc', ?, ?, 'summary', 'read-only', ?)
    `)

    db.transaction(() => {
      for (let i = 0; i < 120; i++) {
        const msgId = `g-${String(i).padStart(3, '0')}`
        const sender = i === 115 ? dev.bot.id : i % 3 === 0 ? qa.bot.id : 'me'
        const ts = new Date(baseTime + i * 1000).toISOString()
        insertMsg.run(msgId, group.group.id, sender, `group msg #${i}`, ts)
        if (i === 10 || i === 114 || i === 115 || i === 117) {
          insertArt.run(`art-${i}`, group.group.id, msgId, sender, `Doc ${i}`, `doc-${i}.md`, ts)
        }
      }
    })()

    // Instrument db.prepare to ensure sendMessage never runs unbounded full-history .all() queries
    const origPrepare = db.prepare.bind(db)
    const allCalls = []
    db.prepare = (sql) => {
      const stmt = origPrepare(sql)
      const origAll = stmt.all.bind(stmt)
      stmt.all = (...args) => {
        allCalls.push(String(sql))
        return origAll(...args)
      }
      return stmt
    }

    // 1) Default recent1: only latest 1 message + latest 2 non-self artifact messages (114 and 117, skipping dev's 115)
    const r1 = await store.sendMessage(host, {
      conversationId: group.group.id,
      text: '@开发 看一下',
      scope: 'recent1',
    })
    assert.equal(r1.routes?.length, 1)
    assert.deepEqual(
      r1.routes[0].contextItems.map((c) => c.text),
      ['group msg #119'],
    )
    assert.deepEqual(
      r1.routes[0].artifacts.map((a) => a.id),
      ['art-114', 'art-117'],
    )
    assert.ok(
      !allCalls.some((s) => /SELECT \* FROM artifacts WHERE conversation_id/i.test(s)),
      'sendMessage must not load all group artifacts via .all()',
    )
    assert.ok(
      !allCalls.some((s) => /FROM messages WHERE conversation_id = \? ORDER BY created_at ASC/i.test(s)),
      'sendMessage must not load all group messages via .all()',
    )

    // 2) sinceLast: dev last spoke at g-115, then r1 routed to dev! Let's test qa (last spoke at g-117)
    const r2 = await store.sendMessage(host, {
      conversationId: group.group.id,
      text: '@测试 帮我验收',
      scope: 'sinceLast',
    })
    assert.equal(r2.routes?.length, 1)
    assert.deepEqual(
      r2.routes[0].contextItems.map((c) => c.text),
      ['group msg #118', 'group msg #119', '@开发 看一下'],
    )

    // 3) selected: only explicitly selected IDs in chronological order
    const r3 = await store.sendMessage(host, {
      conversationId: group.group.id,
      text: '@开发 按选中的来',
      scope: 'selected',
      selectedMessageIds: ['g-100', 'g-005'],
    })
    assert.equal(r3.routes?.length, 1)
    assert.deepEqual(
      r3.routes[0].contextItems.map((c) => c.text),
      ['group msg #5', 'group msg #100'],
    )

    db.prepare = origPrepare
  } finally {
    store.checkpointAndCloseAll()
    fileStore.closeAllWatchers()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
