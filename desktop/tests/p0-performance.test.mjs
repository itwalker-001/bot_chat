// Run with Electron's Node runtime for better-sqlite3 compatibility:
// ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron --test tests/p0-performance.test.mjs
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

const {
  buildAttachmentAssetUrl,
  parseAttachmentAssetFileName,
  isAttachmentAssetUrl,
} = loadTs('../src/shared/bot-asset.ts')
const { BotFileStore } = loadTs('../src/main/storage/file-store.ts')
const { LocalSqliteHostStore } = loadTs('../src/main/storage/host-store.ts')
const { StreamDeltaBatcher } = loadTs('../src/renderer/store/stream-batcher.ts')

test('bot-asset protocol encodes/decodes safe names and blocks traversal', () => {
  const url = buildAttachmentAssetUrl('abc-截图 1.png')
  assert.equal(isAttachmentAssetUrl(url), true)
  assert.equal(parseAttachmentAssetFileName(url), 'abc-截图 1.png')

  assert.throws(() => buildAttachmentAssetUrl('../secret.png'))
  assert.throws(() => buildAttachmentAssetUrl('nested/file.png'))
  assert.throws(() => buildAttachmentAssetUrl('nested\\file.png'))

  assert.equal(parseAttachmentAssetFileName('bot-asset://attachment/..%2Fsecret.png'), null)
  assert.equal(parseAttachmentAssetFileName('bot-asset://attachment/a/b.png'), null)
  assert.equal(parseAttachmentAssetFileName('bot-asset://other/file.png'), null)
  assert.equal(parseAttachmentAssetFileName('file:///etc/passwd'), null)
})

test('BotFileStore hydrates image attachments with bot-asset URLs instead of sync base64', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-p0-asset-'))
  try {
    const fileStore = new BotFileStore(dir)
    const pngBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64')
    const saved = fileStore.saveAttachmentFromBase64({
      name: 'demo.png',
      mimeType: 'image/png',
      base64: pngBase64,
    })

    assert.match(saved.previewDataUrl ?? '', /^bot-asset:\/\/attachment\//)
    assert.ok(!(saved.previewDataUrl ?? '').startsWith('data:image/'))
    assert.equal(fileStore.resolveAttachmentAssetPath(saved.previewDataUrl), path.resolve(saved.path))
    assert.equal(fileStore.resolveAttachmentAssetPath('bot-asset://attachment/..%2Foutside.png'), null)

    // External path outside attachments dir must not be exposed as bot-asset://
    const outside = fileStore.hydrateAttachmentPreview({
      id: 'ext',
      kind: 'image',
      name: 'outside.png',
      mimeType: 'image/png',
      size: 8,
      path: path.join(dir, 'outside.png'),
    })
    assert.equal(outside.previewDataUrl, undefined)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('LocalSqliteHostStore point queries and group sendMessage avoid loadSnapshot', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-p0-store-'))
  const fileStore = new BotFileStore(dir)
  const store = new LocalSqliteHostStore(dir, fileStore)
  const host = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }
  try {
    const created = await store.createProject(host, {
      name: 'PerfProj',
      hostId: 'local',
      rootPath: '/tmp/perf-proj',
      botIds: [],
    })
    const botRes = await store.createBot(host, {
      name: '开发',
      role: '后端开发',
      color: 'blue',
      engine: 'pi',
      model: 'openai/gpt-5',
      projectId: created.project.id,
    })
    const groupRes = await store.createGroup(host, {
      projectId: created.project.id,
      name: '研发群',
      subtitle: '协作',
      members: [botRes.bot.id],
    })

    // Point queries work without loadSnapshot
    store.loadSnapshot = async () => {
      throw new Error('loadSnapshot must not be called for point queries or sendMessage')
    }

    const proj = await store.getProject(host, created.project.id)
    assert.equal(proj?.rootPath, '/tmp/perf-proj')

    const bot = await store.getBot(host, botRes.bot.id)
    assert.equal(bot?.name, '开发')

    const conv = await store.getConversation(host, groupRes.group.id)
    assert.equal(conv?.name, '研发群')
    assert.ok(conv?.members.includes(botRes.bot.id))

    const tab = await store.getDirectTab(host, botRes.defaultTab.id)
    assert.equal(tab?.botId, botRes.bot.id)

    const botIds = await store.listBotIds(host)
    assert.ok(botIds.includes(botRes.bot.id))

    // Seed a prior group message, then send an @开发 message
    await store.sendMessage(host, {
      conversationId: groupRes.group.id,
      text: '先同步一下背景',
    })
    const routedMsg = await store.sendMessage(host, {
      conversationId: groupRes.group.id,
      text: '@开发 帮我看下这个接口',
      scope: 'recent1',
    })
    assert.equal(routedMsg.routes?.length, 1)
    assert.equal(routedMsg.routes?.[0].botId, botRes.bot.id)
    assert.equal(routedMsg.routes?.[0].contextItems?.length, 1)
    assert.equal(routedMsg.routes?.[0].contextItems?.[0].text, '先同步一下背景')

    const fetchedMsg = await store.getMessageById(host, routedMsg.id)
    assert.equal(fetchedMsg?.id, routedMsg.id)

    const failedReply = await store.insertAssistantMessage(host, {
      conversationId: groupRes.group.id,
      sender: botRes.bot.id,
      text: 'timeout',
      sourceMessageId: routedMsg.id,
    })
    await store.updateAssistantMessage(host, failedReply.id, { failed: true })
    const latestReply = await store.getLatestGroupReply(host, routedMsg.id, botRes.bot.id)
    assert.equal(latestReply?.id, failedReply.id)
    assert.equal(latestReply?.failed, true)
  } finally {
    store.checkpointAndCloseAll()
    fileStore.closeAllWatchers()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('StreamDeltaBatcher coalesces text_delta and tool_update per frame and flushes in order', () => {
  const flushes = []
  let scheduledCb = null
  let cancelledCount = 0

  const batcher = new StreamDeltaBatcher({
    onFlush: (payload) => flushes.push(payload),
    schedule: (cb) => {
      scheduledCb = cb
      return () => {
        cancelledCount += 1
        scheduledCb = null
      }
    },
  })

  for (let i = 0; i < 10; i++) {
    batcher.enqueueTextDelta({
      messageId: 'm1',
      delta: String(i),
      sessionKey: 's1',
      conversationId: 'c1',
      botId: 'b1',
    })
  }
  batcher.enqueueToolUpdate({ messageId: 'm1', toolId: 't1', output: 'line 1' })
  batcher.enqueueToolUpdate({ messageId: 'm1', toolId: 't1', output: 'line 1\nline 2' })

  // Still buffered until frame fires
  assert.equal(flushes.length, 0)
  assert.equal(typeof scheduledCb, 'function')

  scheduledCb()
  assert.equal(flushes.length, 1)
  assert.equal(flushes[0].textDeltas.length, 1)
  assert.equal(flushes[0].textDeltas[0].delta, '0123456789')
  assert.equal(flushes[0].toolUpdates.length, 1)
  assert.equal(flushes[0].toolUpdates[0].output, 'line 1\nline 2')

  // Manual flush before terminal event cancels pending frame and flushes synchronously
  batcher.enqueueTextDelta({
    messageId: 'm1',
    delta: 'tail',
    sessionKey: 's1',
    conversationId: 'c1',
    botId: 'b1',
  })
  batcher.flush()
  assert.equal(flushes.length, 2)
  assert.equal(flushes[1].textDeltas[0].delta, 'tail')
  assert.equal(cancelledCount, 1)
  assert.equal(scheduledCb, null)
})
