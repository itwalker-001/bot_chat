import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')
const sourcePath = fileURLToPath(new URL('../src/main/adapters/pi-adapter.ts', import.meta.url))
const { outputFiles } = buildSync({ entryPoints: [sourcePath], bundle: true, platform: 'node', format: 'cjs', write: false })
const adapterModule = { exports: {} }
new Function('module', 'exports', 'require', outputFiles[0].text)(adapterModule, adapterModule.exports, require)
const { PiAdapter } = adapterModule.exports

test('Pi model labels hide managed provider UUIDs while discovery is pending or stale', () => {
  const { outputFiles } = buildSync({
    entryPoints: [fileURLToPath(new URL('../src/renderer/components/ModelFields.tsx', import.meta.url))],
    tsconfig: fileURLToPath(new URL('../tsconfig.web.json', import.meta.url)),
    bundle: true, platform: 'node', format: 'cjs', write: false,
  })
  const fields = { exports: {} }
  new Function('module', 'exports', 'require', outputFiles[0].text)(fields, fields.exports, require)
  const { displayModel, resolveModelOption } = fields.exports
  const provider = 'botchat-d2583afb-be2c-42ba-9d01-123456789abc'
  const id = `${provider}:vendor/model:latest`
  const option = { id, provider: '中转', modelId: 'vendor/model:latest', label: '模型别名' }
  assert.equal(displayModel('pi', id), 'vendor/model:latest')
  assert.equal(displayModel('pi', id, [{ ...option, id: 'other:vendor/model:latest' }]), 'vendor/model:latest')
  assert.equal(displayModel('pi', id, [option]), '模型别名')
  assert.equal(resolveModelOption('pi', id, [option]).id, id)
  assert.equal(displayModel('pi', 'botchat-custom:my-model'), 'botchat-custom:my-model')
  assert.equal(displayModel('pi', ''), '未选模型')
  assert.equal(displayModel('codex', 'relay:demo:gpt-5'), 'gpt-5')
})

class TestAdapter extends PiAdapter {
  requests = []
  async sendRpcRequest(_session, payload) {
    this.requests.push(payload)
    if (this.failure && payload.type === 'set_model') throw new Error('Model not found')
    if (payload.type === 'get_state') return { model: this.selectedModel }
    this.selectedModel = { provider: payload.provider, id: payload.modelId }
  }
  async select(model) { return this.dispatchSetModel({}, model) }
}

test('Pi refuses to proceed when the selected model is not confirmed', async () => {
  const adapter = new TestAdapter()
  try {
    adapter.sendRpcRequest = async (_session, payload) => {
      if (payload.type === 'get_state') return { model: { provider: 'other', id: 'wrong' } }
    }
    await assert.rejects(adapter.select('magpie:micu/gpt-6-sol'), /模型切换后验证失败.*other:wrong/)
  } finally { await adapter.disposeAll() }
})

class SessionAdapter extends PiAdapter {
  transports = []
  failInit = false
  async buildSpawnSpec() { return { command: 'fake', args: [], cwd: '/tmp' } }
  async createTransport() {
    const transport = {
      alive: true,
      lines: [],
      writeLine(line) {
        const payload = JSON.parse(line)
        this.lines.push(payload)
        queueMicrotask(() => {
          if (this.alive) this.lineHandler(JSON.stringify({
            type: 'response', id: payload.id, success: true,
            data: payload.type === 'get_state'
              ? { model: { provider: 'magpie', id: 'micu/gpt-6-sol' } }
              : undefined,
          }))
        })
      },
      onLine(handler) { this.lineHandler = handler },
      onStderr() {},
      onExit(handler) { this.exitHandler = handler },
      isAlive() { return this.alive },
      kill() { this.alive = false; this.exitHandler?.(null) },
    }
    this.transports.push(transport)
    return transport
  }
  async sendRpcRequest(session, payload, timeout) {
    if (this.failInit && payload.type === 'get_state') throw new Error('startup timeout')
    return super.sendRpcRequest(session, payload, timeout)
  }
  async dispatchPrompt() {}
}

const input = {
  sessionKey: 'test', host: { id: 'local', kind: 'local' }, botId: 'bot', cwd: '/tmp',
  model: 'magpie:micu/gpt-6-sol', promptText: 'hello',
}

test('Pi waits for RPC readiness before switching model and clears failed initialization', async () => {
  const adapter = new SessionAdapter()
  try {
    adapter.failInit = true
    await assert.rejects(adapter.sendMessage(input, () => {}), /startup timeout/)
    assert.equal(adapter.transports[0].alive, false)
    adapter.failInit = false
    await adapter.sendMessage(input, () => {})
    assert.equal(adapter.transports.length, 2)
    assert.deepEqual(adapter.transports[1].lines.map((line) => line.type),
      ['get_state', 'set_model', 'get_state'])
  } finally { await adapter.disposeAll() }
})

test('Pi selects the explicit provider/model before the first prompt', async () => {
  const adapter = new TestAdapter()
  try {
    await adapter.select('magpie:micu/gpt-6-sol')
    assert.deepEqual(adapter.requests, [
      { type: 'set_model', provider: 'magpie', modelId: 'micu/gpt-6-sol' },
      { type: 'get_state' },
    ])
    adapter.failure = true
    await assert.rejects(adapter.select('magpie:micu/gpt-6-sol'), /Pi 无法选中模型.*Model not found/)
    assert.equal(adapter.requests.length, 3)
  } finally { await adapter.disposeAll() }
})

test('Pi re-applies user thinkingLevel when set_model resets it to model default', async () => {
  const adapter = new TestAdapter()
  try {
    adapter.sendRpcRequest = async (_session, payload) => {
      adapter.requests.push(payload)
      if (payload.type === 'get_state') {
        return { model: { provider: 'magpie', id: 'claude-sonnet-5-6' }, thinkingLevel: 'high' }
      }
      return undefined
    }
    await adapter.dispatchSetModel({ thinkingLevel: 'medium' }, 'magpie:claude-sonnet-5-6')
    assert.deepEqual(adapter.requests, [
      { type: 'set_model', provider: 'magpie', modelId: 'claude-sonnet-5-6' },
      { type: 'get_state' },
      { type: 'set_thinking_level', level: 'medium' },
    ])
  } finally { await adapter.disposeAll() }
})

test('Pi deduplicates identical error events across message_end and agent_end in the same turn', async () => {
  const adapter = new PiAdapter()
  const events = []
  const session = {
    sessionKey: 'local:test:dedupe',
    activeRunId: 'run-1',
    busy: false,
    cwd: '/tmp',
    emit: (ev) => events.push(ev),
  }
  try {
    adapter.handleProtocolLine(session, JSON.stringify({ type: 'agent_start' }))
    adapter.handleProtocolLine(session, JSON.stringify({
      type: 'message_end',
      message: { role: 'assistant', stopReason: 'error', errorMessage: '400: bad request' },
    }))
    adapter.handleProtocolLine(session, JSON.stringify({
      type: 'agent_end',
      messages: [{ role: 'assistant', stopReason: 'error', errorMessage: '400: bad request' }],
    }))
    const errorEvents = events.filter((e) => e.type === 'error')
    assert.equal(errorEvents.length, 1)
    assert.equal(errorEvents[0].message, '400: bad request')
    assert.equal(events.filter((e) => e.type === 'turn_end').length, 1)
  } finally { await adapter.disposeAll() }
})
