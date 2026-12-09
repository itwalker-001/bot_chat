// Run with Electron's Node runtime for better-sqlite3 compatibility:
// ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron --test tests/p2-cache-cleanup.test.mjs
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

const { DocumentImageLruCache, buildDocumentImageCacheKey } = loadTs('../src/renderer/store/document-image-cache.ts')
const { BotFileStore } = loadTs('../src/main/storage/file-store.ts')
const { LocalSqliteHostStore } = loadTs('../src/main/storage/host-store.ts')

test('DocumentImageLruCache evicts LRU by entry count and total byte budget', () => {
  const cache = new DocumentImageLruCache({ maxEntries: 2, maxTotalBytes: 2048 })
  const k1 = buildDocumentImageCacheKey('p1', 'a.png')
  const k2 = buildDocumentImageCacheKey('p1', 'b.png')
  const k3 = buildDocumentImageCacheKey('p1', 'c.png')

  cache.set(k1, 'x'.repeat(600))
  cache.set(k2, 'y'.repeat(600))
  assert.equal(cache.size, 2)
  assert.equal(cache.bytes, 1200)

  // Refresh k1 so k2 becomes LRU
  assert.equal(cache.get(k1), 'x'.repeat(600))
  cache.set(k3, 'z'.repeat(600))
  assert.equal(cache.get(k2), undefined)
  assert.equal(cache.get(k1), 'x'.repeat(600))
  assert.equal(cache.get(k3), 'z'.repeat(600))

  // Oversized single entry is ignored without corrupting cache
  cache.set('huge', 'h'.repeat(3000))
  assert.equal(cache.get('huge'), undefined)
  assert.equal(cache.size, 2)

  // Byte budget eviction
  cache.set('big', 'b'.repeat(1800))
  assert.equal(cache.size, 1)
  assert.equal(cache.get('big'), 'b'.repeat(1800))
  assert.equal(cache.bytes, 1800)

  cache.delete('big')
  assert.equal(cache.size, 0)
  assert.equal(cache.bytes, 0)
})

test('deleting sessions and groups prunes orphaned attachments while keeping shared or external files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-p2-prune-'))
  const fileStore = new BotFileStore(dir)
  const store = new LocalSqliteHostStore(dir, fileStore)
  const host = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }
  const pngB64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64')
  try {
    const proj = await store.createProject(host, { name: 'PruneProj', hostId: 'local', botIds: [] })
    const bot = await store.createBot(host, {
      name: '开发',
      role: '开发',
      color: 'blue',
      engine: 'pi',
      model: 'openai/gpt-5',
      projectId: proj.project.id,
    })

    const exclusiveAtt = fileStore.saveAttachmentFromBase64({
      name: 'exclusive.png',
      mimeType: 'image/png',
      base64: pngB64,
    })
    const sharedAtt = fileStore.saveAttachmentFromBase64({
      name: 'shared.png',
      mimeType: 'image/png',
      base64: pngB64,
    })
    const outsideFile = path.join(dir, 'outside-do-not-delete.png')
    fs.writeFileSync(outsideFile, 'keep')

    await store.upsertTab(host, {
      id: 'tab-del-1',
      botId: bot.bot.id,
      projectId: proj.project.id,
      title: '待删会话1',
      kind: 'chat',
    })
    await store.upsertTab(host, {
      id: 'tab-keep-2',
      botId: bot.bot.id,
      projectId: proj.project.id,
      title: '保留会话2',
      kind: 'chat',
    })

    await store.sendMessage(host, {
      conversationId: bot.conversation.id,
      tabId: 'tab-del-1',
      text: '图1和共享图',
      attachments: [exclusiveAtt, sharedAtt],
    })
    await store.sendMessage(host, {
      conversationId: bot.conversation.id,
      tabId: 'tab-keep-2',
      text: '引用同一张共享图',
      attachments: [sharedAtt],
    })

    assert.equal(fs.existsSync(exclusiveAtt.path), true)
    assert.equal(fs.existsSync(sharedAtt.path), true)

    // Deleting tab-del-1 removes exclusiveAtt but preserves sharedAtt
    await store.deleteSession(host, bot.bot.id, 'tab-del-1')
    assert.equal(fs.existsSync(exclusiveAtt.path), false)
    assert.equal(fs.existsSync(sharedAtt.path), true)

    // Deleting tab-keep-2 removes sharedAtt now that zero messages reference it
    await store.deleteSession(host, bot.bot.id, 'tab-keep-2')
    assert.equal(fs.existsSync(sharedAtt.path), false)

    // Direct call to removeAttachmentFiles must never touch files outside attachments/
    assert.equal(fileStore.removeAttachmentFiles([outsideFile]), 0)
    assert.equal(fs.existsSync(outsideFile), true)
  } finally {
    store.checkpointAndCloseAll()
    fileStore.closeAllWatchers()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
