import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { loadTs } from './helpers/load-ts.mjs'

const { BaseAgentAdapter } = loadTs('../src/main/adapters/base-adapter.ts', { baseUrl: import.meta.url })
const { ChatOrchestrator } = loadTs('../src/main/router/chat-orchestrator.ts', { baseUrl: import.meta.url })

class TestAdapter extends BaseAgentAdapter {
  abortRequests = 0
  signals = []
  prompts = []
  transportCount = 0

  getCapabilities() { return { hotModelSwitch: false } }
  async buildSpawnSpec() { return {} }

  async createTransport() {
    this.transportCount += 1
    const listeners = new Set()
    let alive = true
    return {
      isAlive: () => alive,
      onLine: () => {},
      onStderr: () => {},
      onExit: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      kill: (signal) => {
        this.signals.push(signal)
        alive = false
        for (const listener of listeners) listener(null, signal)
      },
    }
  }

  async dispatchPrompt(session, input, runId) {
    this.prompts.push(input.promptText)
    session.emit({ type: 'turn_start', runId })
  }

  async dispatchAbort() { this.abortRequests += 1 }

  endTurn(sessionKey) {
    const session = this.sessions.get(sessionKey)
    const runId = session.activeRunId
    session.busy = false
    session.activeRunId = null
    session.emit({ type: 'turn_end', runId })
  }
}

function setup(t, options = {}) {
  const adapter = new TestAdapter()
  t.after(() => adapter.disposeAll())
  const host = { id: 'host', kind: options.ensureHostConnected ? 'remote' : 'local' }
  const events = []
  const sessionKey = `${host.id}:group:conversation:bot`
  const orchestrator = new ChatOrchestrator({
    hostStore: { updateAssistantMessage: async () => {} },
    fileStore: {},
    registry: { require: () => adapter, get: () => adapter },
    emitScoped: ({ event }) => events.push(event),
    resolveHost: () => host,
    ...options,
  })
  function launch(promptText) {
    orchestrator.launchTurn({
      storageHost: host,
      execHost: host,
      conversationId: 'conversation',
      botId: 'bot',
      engineId: 'pi',
      model: 'test',
      cwd: '/tmp',
      promptText,
      sessionKey,
      assistantMessage: { id: promptText },
    })
  }
  return { adapter, orchestrator, events, sessionKey, launch }
}

test('abort acknowledgment keeps the session busy until the agent ends its turn', async (t) => {
  const { adapter, orchestrator, events, sessionKey, launch } = setup(t)
  launch('first')
  await setImmediate()

  const cancelling = orchestrator.abort(sessionKey)
  await setImmediate()
  assert.equal(adapter.abortRequests, 1)
  assert.equal(events.some((event) => event.type === 'turn_end'), false)
  assert.equal(orchestrator.isGroupRouteActive('host', 'conversation', 'bot'), true)

  adapter.endTurn(sessionKey)
  await cancelling
  assert.equal(events.at(-1).finalText, '已取消本次回复')
  assert.equal(orchestrator.isGroupRouteActive('host', 'conversation', 'bot'), false)
  assert.deepEqual(adapter.signals, [])

  launch('second')
  await setImmediate()
  assert.deepEqual(adapter.prompts, ['first', 'second'])
  assert.equal(adapter.transportCount, 1)
  adapter.endTurn(sessionKey)
})

test('abort kills the adapter session when an acknowledged cancellation never ends', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { adapter, orchestrator, events, sessionKey, launch } = setup(t)
  launch('first')
  await setImmediate()

  const cancelling = orchestrator.abort(sessionKey)
  await setImmediate()
  assert.equal(events.at(-1).type, 'turn_start')
  t.mock.timers.tick(3000)
  await cancelling

  assert.deepEqual(adapter.signals, ['SIGKILL'])
  assert.equal(events.filter((event) => event.type === 'turn_end').length, 1)
  assert.equal(events.at(-1).finalText, '已取消本次回复')

  launch('second')
  await setImmediate()
  assert.deepEqual(adapter.prompts, ['first', 'second'])
  assert.equal(adapter.transportCount, 2)
  adapter.endTurn(sessionKey)
})

test('cancelling during the remote connection prevents the old prompt from being sent', async (t) => {
  let finishConnect
  const connected = new Promise((resolve) => { finishConnect = resolve })
  const { adapter, orchestrator, events, sessionKey, launch } = setup(t, {
    ensureHostConnected: () => connected,
  })
  launch('cancelled')
  await orchestrator.abort(sessionKey)
  assert.equal(events.at(-1).finalText, '已取消本次回复')

  launch('second')
  finishConnect()
  await setImmediate()
  assert.deepEqual(adapter.prompts, ['second'])
  adapter.endTurn(sessionKey)
})

test('an adapter transport that opens after cancellation is killed without interrupting the next turn', async (t) => {
  const { adapter, orchestrator, events, sessionKey, launch } = setup(t)
  let finishOpening
  const opening = new Promise((resolve) => { finishOpening = resolve })
  const createTransport = adapter.createTransport.bind(adapter)
  adapter.createTransport = async () => {
    await opening
    return createTransport()
  }
  launch('cancelled')
  await setImmediate()
  await orchestrator.abort(sessionKey)
  assert.equal(events.at(-1).finalText, '已取消本次回复')

  adapter.createTransport = createTransport
  launch('second')
  await setImmediate()
  finishOpening()
  await setImmediate()

  assert.deepEqual(adapter.signals, ['SIGKILL'])
  assert.deepEqual(adapter.prompts, ['second'])
  assert.equal(adapter.transportCount, 2)
  assert.equal(orchestrator.isGroupRouteActive('host', 'conversation', 'bot'), true)
  adapter.endTurn(sessionKey)
})
