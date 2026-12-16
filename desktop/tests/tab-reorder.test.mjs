import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')

function loadBundle(relPath) {
  const { outputFiles } = buildSync({
    entryPoints: [fileURLToPath(new URL(relPath, import.meta.url))],
    alias: { '@shared': fileURLToPath(new URL('../src/shared', import.meta.url)) },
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

const { LocalSqliteHostStore } = loadBundle('../src/main/storage/host-store.ts')
const { BotFileStore } = loadBundle('../src/main/storage/file-store.ts')
const { useWorkspaceStore } = loadBundle('../src/renderer/store/useWorkspaceStore.ts')

const LOCAL_HOST = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }

test('LocalSqliteHostStore.reorderTabs persists tab order, isolates bots, and appends new/restored tabs to the end', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-tab-reorder-'))
  const fileStore = new BotFileStore(tmpDir)
  const store = new LocalSqliteHostStore(tmpDir, fileStore)
  try {
    const snap0 = await store.loadSnapshot(LOCAL_HOST)
    const projectId = snap0.activeProjectId
    const { bot: botA, defaultTab: tabA0 } = await store.createBot(LOCAL_HOST, {
      name: 'Bot A',
      role: 'dev',
      projectId,
    })
    const { bot: botB, defaultTab: tabB0 } = await store.createBot(LOCAL_HOST, {
      name: 'Bot B',
      role: 'qa',
      projectId,
    })

    await store.upsertTab(LOCAL_HOST, { id: 'tab-a-1', botId: botA.id, projectId, title: '聊天 1', kind: 'chat' })
    await store.upsertTab(LOCAL_HOST, { id: 'tab-a-2', botId: botA.id, projectId, title: '聊天 2', kind: 'chat' })
    await store.upsertTab(LOCAL_HOST, { id: 'tab-b-1', botId: botB.id, projectId, title: 'B 聊天 1', kind: 'chat' })

    // Reorder Bot A's tabs and confirm persistence across snapshot reload while Bot B stays untouched.
    await store.reorderTabs(LOCAL_HOST, projectId, botA.id, ['tab-a-2', tabA0.id, 'tab-a-1'])
    const snap1 = await store.loadSnapshot(LOCAL_HOST)
    assert.deepEqual(
      snap1.directTabs.filter((t) => t.botId === botA.id).map((t) => t.id),
      ['tab-a-2', tabA0.id, 'tab-a-1'],
    )
    assert.deepEqual(
      snap1.directTabs.filter((t) => t.botId === botB.id).map((t) => t.id),
      [tabB0.id, 'tab-b-1'],
    )

    // Archive tab-a-2 (with a message so it archives instead of deleting), add a new tab, then restore tab-a-2.
    await store.sendMessage(LOCAL_HOST, {
      conversationId: `${projectId}::${botA.id}`,
      projectId,
      tabId: 'tab-a-2',
      text: 'hello',
    })
    await store.closeTab(LOCAL_HOST, botA.id, 'tab-a-2')
    await store.upsertTab(LOCAL_HOST, { id: 'tab-a-3', botId: botA.id, projectId, title: '聊天 3', kind: 'chat' })
    await store.restoreSession(LOCAL_HOST, botA.id, 'tab-a-2')

    const snap2 = await store.loadSnapshot(LOCAL_HOST)
    assert.deepEqual(
      snap2.directTabs.filter((t) => t.botId === botA.id).map((t) => t.id),
      [tabA0.id, 'tab-a-1', 'tab-a-3', 'tab-a-2'],
    )
  } finally {
    store.checkpointAndCloseAll()
    fileStore.closeAllWatchers()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('useWorkspaceStore.reorderTabs optimistically reorders scoped tabs and rolls back only that bot on error', async () => {
  const previousWindow = globalThis.window
  const previousState = useWorkspaceStore.getState()
  const calls = []
  let shouldFail = false
  globalThis.window = {
    desktopApi: {
      workspace: {
        reorderTabs: async (projectId, botId, tabIds) => {
          calls.push([projectId, botId, tabIds])
          if (shouldFail) throw new Error('disk full')
        },
      },
    },
  }
  try {
    useWorkspaceStore.setState({
      directTabs: [
        { id: 'a1', botId: 'bot-a', projectId: 'p1', title: 'A1', kind: 'chat' },
        { id: 'b1', botId: 'bot-b', projectId: 'p1', title: 'B1', kind: 'chat' },
        { id: 'a2', botId: 'bot-a', projectId: 'p1', title: 'A2', kind: 'chat' },
        { id: 'a3', botId: 'bot-a', projectId: 'p1', title: 'A3', kind: 'chat' },
        { id: 'b2', botId: 'bot-b', projectId: 'p1', title: 'B2', kind: 'chat' },
      ],
    })

    await useWorkspaceStore.getState().reorderTabs('p1', 'bot-a', ['a3', 'a1', 'a2'])
    assert.deepEqual(calls[0], ['p1', 'bot-a', ['a3', 'a1', 'a2']])
    assert.deepEqual(
      useWorkspaceStore.getState().directTabs.filter((t) => t.botId === 'bot-a').map((t) => t.id),
      ['a3', 'a1', 'a2'],
    )
    assert.deepEqual(
      useWorkspaceStore.getState().directTabs.filter((t) => t.botId === 'bot-b').map((t) => t.id),
      ['b1', 'b2'],
    )

    shouldFail = true
    await assert.rejects(
      () => useWorkspaceStore.getState().reorderTabs('p1', 'bot-a', ['a2', 'a3', 'a1']),
      /disk full/,
    )
    assert.deepEqual(
      useWorkspaceStore.getState().directTabs.filter((t) => t.botId === 'bot-a').map((t) => t.id),
      ['a3', 'a1', 'a2'],
    )
  } finally {
    useWorkspaceStore.setState(previousState)
    globalThis.window = previousWindow
  }
})
