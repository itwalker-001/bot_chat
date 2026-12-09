// Run with Electron's Node runtime for better-sqlite3 compatibility:
// ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron --test tests/adapter-handoff.test.mjs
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

const { BotFileStore } = loadTs('../src/main/storage/file-store.ts')
const { LocalSqliteHostStore } = loadTs('../src/main/storage/host-store.ts')
const { ChatOrchestrator, encodeExternalSessionId } = loadTs('../src/main/router/chat-orchestrator.ts')

function makeStubAdapter(id, handler) {
  return {
    id,
    getSessionRouteKey: () => 'official',
    sendMessage: handler,
  }
}

async function waitFor(predicate, timeoutMs = 2000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, 15))
  }
  throw new Error('Timed out waiting for condition')
}

test('switching adapters preserves scoped session IDs and injects direct handoff history into the new adapter', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-handoff-'))
  const fileStore = new BotFileStore(dir)
  const store = new LocalSqliteHostStore(dir, fileStore)
  const host = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }

  try {
    const proj = await store.createProject(host, { name: 'HandoffProj', hostId: 'local', botIds: [] })
    const botRes = await store.createBot(host, {
      name: '开发',
      role: '开发维护项目代码',
      color: 'blue',
      engine: 'codex',
      model: 'gpt-5',
      projectId: proj.project.id,
    })

    const emitted = []
    const codexCalls = []
    const agyCalls = []
    let agyShouldFail = false

    const adapters = new Map([
      [
        'codex',
        makeStubAdapter('codex', async (input, onEvent) => {
          codexCalls.push(input)
          onEvent({ type: 'session_ready', externalSessionId: '019d-codex-thread-uuid' })
          onEvent({ type: 'text_delta', delta: '查出 3 个 P1 问题：1. 默认私聊分页键不一致' })
          onEvent({ type: 'turn_end', runId: 'r1' })
        }),
      ],
      [
        'agy',
        makeStubAdapter('agy', async (input, onEvent) => {
          agyCalls.push(input)
          if (agyShouldFail) {
            onEvent({ type: 'error', message: 'temporary network error' })
            onEvent({ type: 'turn_end', runId: 'r2-fail' })
            return
          }
          onEvent({ type: 'session_ready', externalSessionId: 'agy-conv-uuid-999' })
          onEvent({ type: 'text_delta', delta: '已收到上面的 3 个 P1 问题并开始修复' })
          onEvent({ type: 'turn_end', runId: 'r2-ok' })
        }),
      ],
    ])

    const registry = {
      get: (id) => adapters.get(id),
      require: (id) => {
        const a = adapters.get(id)
        if (!a) throw new Error(`Missing adapter ${id}`)
        return a
      },
    }

    const orchestrator = new ChatOrchestrator({
      hostStore: store,
      fileStore,
      registry,
      emitScoped: (ev) => emitted.push(ev),
      resolveHost: () => host,
    })

    const convId = botRes.conversation.id
    const tabId = botRes.defaultTab.id

    // Turn 1 on Codex
    const userMsg1 = await store.sendMessage(host, {
      conversationId: convId,
      projectId: proj.project.id,
      tabId,
      text: '帮我审查当前改动',
    })
    await orchestrator.runDirectTurn({
      host,
      conversationId: convId,
      projectId: proj.project.id,
      botId: botRes.bot.id,
      tabId,
      userMessageId: userMsg1.id,
      userText: userMsg1.text,
    })
    await waitFor(() => emitted.some((e) => e.event.type === 'turn_end' && e.event.runId === 'r1'))

    // Emitted session_ready must already carry the scoped externalSessionId
    const sessionReadyEv = emitted.find((e) => e.event.type === 'session_ready')
    const expectedEncodedCodex = encodeExternalSessionId('codex', 'local', '019d-codex-thread-uuid', 'official')
    assert.equal(sessionReadyEv?.event.externalSessionId, expectedEncodedCodex)

    // Even if renderer calls upsertTab with a stale/raw externalSessionId during engine switch,
    // hostStore.upsertTab must preserve the scoped DB value instead of clobbering it with a raw UUID.
    const currentTab = await store.getDirectTab(host, tabId)
    assert.equal(currentTab.externalSessionId, expectedEncodedCodex)
    const switchedTab = await store.upsertTab(host, {
      ...currentTab,
      engine: 'agy',
      model: 'gemini-4',
      externalSessionId: '019d-codex-thread-uuid',
    })
    assert.equal(switchedTab.externalSessionId, expectedEncodedCodex)

    // Turn 2 on Agy fails before session_ready -> handoff must be injected AND retried on next turn
    agyShouldFail = true
    const userMsg2 = await store.sendMessage(host, {
      conversationId: convId,
      projectId: proj.project.id,
      tabId,
      text: '修正查出的问题',
    })
    await orchestrator.runDirectTurn({
      host,
      conversationId: convId,
      projectId: proj.project.id,
      botId: botRes.bot.id,
      tabId,
      userMessageId: userMsg2.id,
      userText: userMsg2.text,
    })
    await waitFor(() => emitted.some((e) => e.event.type === 'turn_end' && e.event.runId === 'r2-fail'))
    assert.equal(agyCalls.length, 1)
    assert.equal(agyCalls[0].externalSessionId, undefined)
    assert.match(agyCalls[0].promptText, /查出 3 个 P1 问题/)

    // Turn 3 retry on Agy succeeds -> must STILL inject direct handoff history because Turn 2 never reached session_ready
    agyShouldFail = false
    const userMsg3 = await store.sendMessage(host, {
      conversationId: convId,
      projectId: proj.project.id,
      tabId,
      text: '重试修正查出的问题',
    })
    await orchestrator.runDirectTurn({
      host,
      conversationId: convId,
      projectId: proj.project.id,
      botId: botRes.bot.id,
      tabId,
      userMessageId: userMsg3.id,
      userText: userMsg3.text,
    })
    await waitFor(() => emitted.some((e) => e.event.type === 'turn_end' && e.event.runId === 'r2-ok'))
    assert.equal(agyCalls.length, 2)
    assert.equal(agyCalls[1].externalSessionId, undefined)
    assert.match(agyCalls[1].promptText, /查出 3 个 P1 问题/)
  } finally {
    store.checkpointAndCloseAll()
    fileStore.closeAllWatchers()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('upsertTab clears legacy untagged external_session_id when switching engines', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-legacy-sid-'))
  const fileStore = new BotFileStore(dir)
  const store = new LocalSqliteHostStore(dir, fileStore)
  const host = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }

  try {
    const proj = await store.createProject(host, { name: 'LegacySidProj', hostId: 'local', botIds: [] })
    const botRes = await store.createBot(host, {
      name: '开发',
      role: '开发',
      color: 'blue',
      engine: 'codex',
      model: 'gpt-5',
      projectId: proj.project.id,
    })
    const tabId = botRes.defaultTab.id
    // Simulate a legacy untagged UUID stored in DB before the fix
    await store.updateTabSessionId(host, tabId, '019d-untagged-legacy-uuid')

    const tab = await store.getDirectTab(host, tabId)
    assert.equal(tab.externalSessionId, '019d-untagged-legacy-uuid')

    // Switching engine from codex -> agy must clear the untagged ID so agy does not misreuse it
    const updated = await store.upsertTab(host, {
      ...tab,
      engine: 'agy',
      model: 'gemini-4',
    })
    assert.equal(updated.externalSessionId, undefined)
    const reloaded = await store.getDirectTab(host, tabId)
    assert.equal(reloaded.externalSessionId, undefined)
  } finally {
    store.checkpointAndCloseAll()
    fileStore.closeAllWatchers()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
