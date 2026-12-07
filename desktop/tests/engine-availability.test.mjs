import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')
const { outputFiles } = buildSync({
  entryPoints: [fileURLToPath(new URL('../src/renderer/store/useWorkspaceStore.ts', import.meta.url))],
  alias: { '@shared': fileURLToPath(new URL('../src/shared', import.meta.url)) },
  bundle: true,
  packages: 'external',
  platform: 'node',
  format: 'cjs',
  write: false,
})
const storeModule = { exports: {} }
new Function('module', 'exports', 'require', outputFiles[0].text)(storeModule, storeModule.exports, require)
const { useWorkspaceStore } = storeModule.exports

test('engine detection includes agy and claude-code and only enables healthy adapters', async () => {
  const previousWindow = globalThis.window
  const checked = []
  globalThis.window = { desktopApi: { chat: {
    async checkHealth(engine) {
      checked.push(engine)
      return { available: engine !== 'gemini' }
    },
  } } }
  try {
    const available = await useWorkspaceStore.getState().refreshAvailableEngines()
    assert.deepEqual(checked, ['pi', 'agy', 'claude-code', 'codex', 'gemini'])
    assert.deepEqual(available, ['pi', 'agy', 'claude-code', 'codex'])
    assert.deepEqual(useWorkspaceStore.getState().availableEngines, available)

    globalThis.window.desktopApi.chat.checkHealth = async (engine) => {
      if (engine === 'agy') throw new Error('CLI unavailable')
      return { available: true }
    }
    assert.deepEqual(await useWorkspaceStore.getState().refreshAvailableEngines(), ['pi', 'claude-code', 'codex', 'gemini'])
  } finally {
    globalThis.window = previousWindow
    useWorkspaceStore.setState({ availableEngines: [] })
  }
})

test('proxy refresh includes agy and claude-code when the available engine list is not loaded', async () => {
  const previousWindow = globalThis.window
  const refreshed = []
  globalThis.window = { desktopApi: {
    proxy: { async set(config) { return config } },
    chat: { async listModels(engine) { refreshed.push(engine); return [] } },
  } }
  try {
    useWorkspaceStore.setState({ availableEngines: [] })
    await useWorkspaceStore.getState().saveProxy(useWorkspaceStore.getState().proxy)
    assert.deepEqual(refreshed, ['pi', 'agy', 'claude-code', 'codex', 'gemini'])
  } finally {
    globalThis.window = previousWindow
    useWorkspaceStore.setState({ modelsByEngine: {} })
  }
})
