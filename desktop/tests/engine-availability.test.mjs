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

const tick = () => new Promise((resolve) => setImmediate(resolve))
const deferred = () => {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

const emptySnapshot = (projects, activeProjectId) => ({
  projects, activeProjectId, people: {}, conversations: [], messages: [],
  soul: {}, memory: {}, directTabs: [], paneState: {},
})

test('late adapter and model results cannot overwrite a different project host', async () => {
  const previousWindow = globalThis.window
  const previousState = useWorkspaceStore.getState()
  const health = deferred()
  const models = deferred()
  const calls = []
  globalThis.window = { desktopApi: { chat: {
    checkHealth(engine, hostId) { calls.push(['health', hostId]); return health.promise },
    listModels(engine, hostId) { calls.push(['models', hostId]); return models.promise },
  } } }
  try {
    useWorkspaceStore.setState({ projects: [{ id: 'a', hostId: 'host-a' }, { id: 'b', hostId: 'host-b' }], activeProjectId: 'a' })
    const oldHealth = useWorkspaceStore.getState().refreshAvailableEngines()
    const oldModels = useWorkspaceStore.getState().refreshModels('pi')
    useWorkspaceStore.setState({ activeProjectId: 'b', availableEngines: ['codex'], modelsByEngine: { pi: [{ id: 'b-model' }] } })
    health.resolve({ available: true })
    models.resolve([{ id: 'a-model' }])
    await Promise.all([oldHealth, oldModels])
    assert.deepEqual(useWorkspaceStore.getState().availableEngines, ['codex'])
    assert.deepEqual(useWorkspaceStore.getState().modelsByEngine.pi, [{ id: 'b-model' }])
    assert.ok(calls.every(([, hostId]) => hostId === 'host-a'), 'discovery must explicitly target the captured host')
  } finally {
    globalThis.window = previousWindow
    useWorkspaceStore.setState(previousState)
  }
})

test('rebinding a project clears old discovery and ignores requests from before a round trip to another host', async () => {
  const previousWindow = globalThis.window
  const previousState = useWorkspaceStore.getState()
  const old = deferred()
  const discovered = []
  let first = true
  globalThis.window = { desktopApi: {
    chat: {
      async checkHealth(engine, hostId) { return { available: hostId === 'host-b' ? engine === 'codex' : engine === 'pi' } },
      listModels(engine, hostId) {
        if (first) { first = false; return old.promise }
        discovered.push([engine, hostId])
        return Promise.resolve([{ id: `${hostId}-model` }])
      },
    },
    workspace: { async updateProject(id, patch) { return { id, ...patch } } },
  } }
  try {
    useWorkspaceStore.setState({ projects: [{ id: 'a', hostId: 'host-a' }], activeProjectId: 'a', availableEngines: ['pi'], modelsByEngine: { pi: [{ id: 'old' }] } })
    const request = useWorkspaceStore.getState().refreshModels('pi')
    await useWorkspaceStore.getState().updateProject('a', { hostId: 'host-b' })
    assert.deepEqual(useWorkspaceStore.getState().modelsByEngine, {})
    await tick()
    assert.deepEqual(useWorkspaceStore.getState().availableEngines, ['codex'])
    assert.deepEqual(useWorkspaceStore.getState().modelsByEngine, { codex: [{ id: 'host-b-model' }] })
    await useWorkspaceStore.getState().updateProject('a', { hostId: 'host-a' })
    await tick()
    old.resolve([{ id: 'outdated-host-a' }])
    await request
    assert.deepEqual(useWorkspaceStore.getState().modelsByEngine.pi, [{ id: 'host-a-model' }])
    assert.deepEqual(discovered, [['codex', 'host-b'], ['pi', 'host-a']])
  } finally {
    globalThis.window = previousWindow
    useWorkspaceStore.setState(previousState)
  }
})

test('rapid project switches target the visible host before active-project persistence finishes', async () => {
  const previousWindow = globalThis.window
  const previousState = useWorkspaceStore.getState()
  const pendingSave = deferred()
  const calls = []
  globalThis.window = { desktopApi: {
    workspace: { setActiveProject(id) { return id === 'b' ? pendingSave.promise : Promise.resolve() } },
    chat: {
      async checkHealth(engine, hostId) { calls.push(['health', hostId]); return { available: engine === 'pi' } },
      async listModels(engine, hostId) { calls.push(['models', hostId]); return [{ id: `${hostId}-model` }] },
    },
  } }
  try {
    useWorkspaceStore.getState().applySnapshot(emptySnapshot([
      { id: 'a', hostId: 'host-a', botIds: [] }, { id: 'b', hostId: 'host-b', botIds: [] },
    ], 'a'))
    useWorkspaceStore.setState({ modelsByEngine: { pi: [{ id: 'old' }] }, availableEngines: ['pi'] })
    const switchB = useWorkspaceStore.getState().switchProject('b')
    assert.deepEqual(useWorkspaceStore.getState().modelsByEngine, {})
    await useWorkspaceStore.getState().refreshModels('pi')
    assert.deepEqual(calls, [['models', 'host-b']])
    await useWorkspaceStore.getState().switchProject('a')
    await tick()
    const count = calls.length
    pendingSave.resolve()
    await switchB
    await tick()
    assert.equal(calls.length, count, 'an obsolete switch must not start a new discovery')
    assert.deepEqual(useWorkspaceStore.getState().modelsByEngine.pi, [{ id: 'host-a-model' }])
  } finally {
    globalThis.window = previousWindow
    useWorkspaceStore.setState(previousState)
  }
})

test('the host-switch entry point redetects every adapter and clears models for unavailable engines', async () => {
  const previousWindow = globalThis.window
  const previousState = useWorkspaceStore.getState()
  const checked = []
  globalThis.window = { desktopApi: {
    hosts: { async switch() { return { hosts: [], activeHostId: 'local', snapshot: emptySnapshot([{ id: 'b', hostId: 'host-b', botIds: [] }], 'b') } } },
    chat: {
      async checkHealth(engine, hostId) { checked.push([engine, hostId]); return { available: engine === 'codex' } },
      async listModels(engine, hostId) { return [{ id: `${hostId}-${engine}` }] },
    },
  } }
  try {
    useWorkspaceStore.setState({ availableEngines: ['pi'], modelsByEngine: { pi: [{ id: 'old' }] }, sendQueue: [] })
    await useWorkspaceStore.getState().switchHost('host-b')
    await tick()
    assert.deepEqual(checked, ['pi', 'agy', 'claude-code', 'codex', 'gemini'].map((engine) => [engine, 'host-b']))
    assert.deepEqual(useWorkspaceStore.getState().availableEngines, ['codex'])
    assert.deepEqual(useWorkspaceStore.getState().modelsByEngine, { codex: [{ id: 'host-b-codex' }] })
  } finally {
    globalThis.window = previousWindow
    useWorkspaceStore.setState(previousState)
  }
})

test('a failed model refresh removes obsolete entries instead of retaining another host catalog', async () => {
  const previousWindow = globalThis.window
  const previousState = useWorkspaceStore.getState()
  globalThis.window = { desktopApi: { chat: { async listModels() { throw new Error('SSH disconnected') } } } }
  try {
    useWorkspaceStore.setState({ modelsByEngine: { pi: [{ id: 'old' }] } })
    await useWorkspaceStore.getState().refreshModels('pi')
    assert.deepEqual(useWorkspaceStore.getState().modelsByEngine.pi, [])
  } finally {
    globalThis.window = previousWindow
    useWorkspaceStore.setState(previousState)
  }
})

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
