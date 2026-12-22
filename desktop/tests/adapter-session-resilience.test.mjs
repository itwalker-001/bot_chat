import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')

function loadTsModule(relPath) {
  const entry = fileURLToPath(new URL(relPath, import.meta.url))
  const { outputFiles } = buildSync({
    entryPoints: [entry],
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

const { BaseAgentAdapter, SessionNotReadyError } = loadTsModule('../src/main/adapters/base-adapter.ts')
const { AgyAdapter } = loadTsModule('../src/main/adapters/agy-adapter.ts')
const { GeminiAdapter } = loadTsModule('../src/main/adapters/gemini-adapter.ts')

const REMOTE_HOST = { id: 'ssh-test', name: 'Remote', kind: 'remote', status: 'connected' }

class FakeAcpTransport {
  alive = true
  emitter = new EventEmitter()
  lines = []
  signals = []
  autoExitOnKill = true
  sessionId

  constructor(sessionId, { autoExitOnKill = true } = {}) {
    this.sessionId = sessionId
    this.autoExitOnKill = autoExitOnKill
  }

  writeLine(line) {
    const parsed = JSON.parse(line)
    this.lines.push(parsed)
    if (parsed.method === 'initialize') {
      queueMicrotask(() =>
        this.receive({
          jsonrpc: '2.0',
          id: parsed.id,
          result: { protocolVersion: 1, agentCapabilities: { loadSession: true } },
        }),
      )
    } else if (parsed.method === 'session/new') {
      queueMicrotask(() => this.receive({ jsonrpc: '2.0', id: parsed.id, result: { sessionId: this.sessionId } }))
    } else if (parsed.method === 'session/resume' || parsed.method === 'session/load') {
      queueMicrotask(() =>
        this.receive({ jsonrpc: '2.0', id: parsed.id, result: { sessionId: parsed.params.sessionId } }),
      )
    } else if (
      parsed.method === 'session/set_mode' ||
      parsed.method === 'session/set_model' ||
      parsed.method === 'session/set_config_option'
    ) {
      queueMicrotask(() => this.receive({ jsonrpc: '2.0', id: parsed.id, result: {} }))
    }
  }

  onLine(handler) {
    this.emitter.on('line', handler)
    return () => this.emitter.off('line', handler)
  }
  onStderr(handler) {
    this.emitter.on('stderr', handler)
    return () => this.emitter.off('stderr', handler)
  }
  onExit(handler) {
    this.emitter.on('exit', handler)
    return () => this.emitter.off('exit', handler)
  }
  kill(signal) {
    this.signals.push(signal)
    if (this.autoExitOnKill) {
      this.exit(0, signal)
    }
  }
  isAlive() {
    return this.alive
  }
  receive(msg) {
    this.emitter.emit('line', typeof msg === 'string' ? msg : JSON.stringify(msg))
  }
  exit(code, signal = null) {
    if (!this.alive) return
    this.alive = false
    this.emitter.emit('exit', code, signal)
  }
}

class DelayedExitAgyAdapter extends AgyAdapter {
  transports = []
  async buildSpawnSpec(input) {
    this.pendingSessionConfigs.set(input.sessionKey, {
      externalSessionId: input.externalSessionId,
      permissionMode: input.toolPolicy?.mode ?? 'allow-all',
    })
    return { command: 'agy', args: ['acp'], cwd: input.cwd || '~' }
  }
  async createTransport() {
    const idx = this.transports.length + 1
    // First transport does NOT exit synchronously on SIGTERM so we can simulate delayed exit.
    const transport = new FakeAcpTransport(`agy-sess-${idx}`, { autoExitOnKill: idx > 1 })
    this.transports.push(transport)
    return transport
  }
}

class DelayedExitGeminiAdapter extends GeminiAdapter {
  transports = []
  async createTransport() {
    const idx = this.transports.length + 1
    const sid = idx === 1
      ? '11111111-1111-4111-8111-111111111111'
      : '22222222-2222-4222-8222-222222222222'
    const transport = new FakeAcpTransport(sid, { autoExitOnKill: idx > 1 })
    this.transports.push(transport)
    return transport
  }
}

test('AgyAdapter: delayed exit of disposed process does not wipe new session ACP state', async () => {
  const adapter = new DelayedExitAgyAdapter()
  try {
    const baseInput = {
      sessionKey: 'remote:agy-race',
      host: REMOTE_HOST,
      botId: 'dev',
      cwd: '/srv/app',
      model: 'model-a',
      promptText: 'first',
      toolPolicy: { mode: 'allow-all', allowTools: [], denyTools: [] },
    }

    await adapter.sendMessage(baseInput, () => {})
    const t1 = adapter.transports[0]
    const p1 = t1.lines.find((m) => m.method === 'session/prompt')
    assert.ok(p1)
    t1.receive({ jsonrpc: '2.0', id: p1.id, result: { stopReason: 'end_turn' } })
    await new Promise((r) => setImmediate(r))

    // Switch model -> disposes session 1 (SIGTERM sent, but t1 has NOT exited yet) and spawns session 2
    await adapter.sendMessage({ ...baseInput, model: 'model-b', promptText: 'second' }, () => {})
    const t2 = adapter.transports[1]
    assert.ok(t2)
    const p2 = t2.lines.find((m) => m.method === 'session/prompt')
    assert.ok(p2)
    t2.receive({ jsonrpc: '2.0', id: p2.id, result: { stopReason: 'end_turn' } })
    await new Promise((r) => setImmediate(r))

    // Now the old process t1 finally exits asynchronously
    t1.exit(0, 'SIGTERM')

    // Subsequent prompt on session 2 must still succeed without "Antigravity ACP 会话尚未就绪"
    await adapter.sendMessage({ ...baseInput, model: 'model-b', promptText: 'third' }, () => {})
    const promptsOnT2 = t2.lines.filter((m) => m.method === 'session/prompt')
    assert.equal(promptsOnT2.length, 2)
    t2.receive({ jsonrpc: '2.0', id: promptsOnT2[1].id, result: { stopReason: 'end_turn' } })
  } finally {
    await adapter.disposeAll()
  }
})

test('GeminiAdapter: delayed exit of disposed process does not wipe new session ACP state', async () => {
  const adapter = new DelayedExitGeminiAdapter()
  try {
    const baseInput = {
      sessionKey: 'remote:gemini-race',
      host: REMOTE_HOST,
      botId: 'dev',
      cwd: '/srv/app',
      model: 'gemini-2.5-pro',
      promptText: 'first',
      toolPolicy: { mode: 'allow-all', allowTools: [], denyTools: [] },
    }

    await adapter.sendMessage(baseInput, () => {})
    const t1 = adapter.transports[0]
    const p1 = t1.lines.find((m) => m.method === 'session/prompt')
    assert.ok(p1)
    t1.receive({ jsonrpc: '2.0', id: p1.id, result: { stopReason: 'end_turn' } })
    await new Promise((r) => setImmediate(r))

    await adapter.sendMessage({ ...baseInput, model: 'gemini-2.5-flash', promptText: 'second' }, () => {})
    const t2 = adapter.transports[1]
    assert.ok(t2)
    const p2 = t2.lines.find((m) => m.method === 'session/prompt')
    assert.ok(p2)
    t2.receive({ jsonrpc: '2.0', id: p2.id, result: { stopReason: 'end_turn' } })
    await new Promise((r) => setImmediate(r))

    t1.exit(0, 'SIGTERM')

    await adapter.sendMessage({ ...baseInput, model: 'gemini-2.5-flash', promptText: 'third' }, () => {})
    const promptsOnT2 = t2.lines.filter((m) => m.method === 'session/prompt')
    assert.equal(promptsOnT2.length, 2)
    t2.receive({ jsonrpc: '2.0', id: promptsOnT2[1].id, result: { stopReason: 'end_turn' } })
  } finally {
    await adapter.disposeAll()
  }
})

class SimpleTransport {
  alive = true
  emitter = new EventEmitter()
  killed = false
  writeLine() {}
  onLine(h) {
    this.emitter.on('line', h)
    return () => this.emitter.off('line', h)
  }
  onStderr(h) {
    this.emitter.on('stderr', h)
    return () => this.emitter.off('stderr', h)
  }
  onExit(h) {
    this.emitter.on('exit', h)
    return () => this.emitter.off('exit', h)
  }
  kill(sig) {
    this.killed = true
    if (this.alive) {
      this.alive = false
      this.emitter.emit('exit', 0, sig)
    }
  }
  isAlive() {
    return this.alive
  }
}

class SyntheticAdapter extends BaseAgentAdapter {
  id = 'agy'
  spawnCount = 0
  dispatchCount = 0
  compactCount = 0
  readyMap = new WeakMap()
  holdHandshake = null
  nextDispatchBehavior = null
  nextCompactBehavior = null

  getCapabilities() {
    return {
      streaming: true,
      sessionResume: true,
      terminalAttach: false,
      customModelId: true,
      toolApproval: false,
      hotModelSwitch: false,
    }
  }
  async checkHealth() {
    return { ok: true }
  }
  async listModels() {
    return []
  }
  async buildSpawnSpec(input) {
    return { command: 'fake', args: [], cwd: input.cwd || '/tmp' }
  }
  async createTransport() {
    this.spawnCount += 1
    return new SimpleTransport()
  }
  isSessionReady(session) {
    return this.readyMap.get(session) === true
  }
  onSessionDisposed(session) {
    this.readyMap.delete(session)
  }
  async onSessionStarted(session) {
    if (this.holdHandshake) {
      await this.holdHandshake
    }
    this.readyMap.set(session, true)
    session.externalSessionId = `ext-${this.spawnCount}`
  }
  async dispatchPrompt(session, _input, runId) {
    this.dispatchCount += 1
    if (this.nextDispatchBehavior) {
      const fn = this.nextDispatchBehavior
      this.nextDispatchBehavior = null
      await fn(session, runId)
      return
    }
    if (!this.isSessionReady(session)) {
      throw new SessionNotReadyError('合成会话尚未就绪')
    }
    session.emit({ type: 'turn_start', runId })
  }
  supportsManualCompact() {
    return true
  }
  async dispatchCompact(session) {
    this.compactCount += 1
    if (this.nextCompactBehavior) {
      const fn = this.nextCompactBehavior
      this.nextCompactBehavior = null
      return await fn(session)
    }
    return { ok: true, message: 'ok' }
  }
  async dispatchAbort() {}
  async dispatchInteractionReply() {}
  handleProtocolLine() {}
}

test('BaseAgentAdapter: concurrent sendMessage during onSessionStarted waits instead of exposing unready session', async () => {
  const adapter = new SyntheticAdapter()
  try {
    let releaseHandshake
    adapter.holdHandshake = new Promise((resolve) => {
      releaseHandshake = resolve
    })

    const input = {
      sessionKey: 'local:concurrent-init',
      host: REMOTE_HOST,
      botId: 'dev',
      cwd: '/srv/app',
      model: 'm1',
      promptText: 'hello',
    }

    const p1 = adapter.sendMessage(input, () => {})
    // Yield so p1 enters onSessionStarted
    await new Promise((r) => setTimeout(r, 15))
    assert.equal(adapter.spawnCount, 1)
    assert.equal(adapter.hasAliveSession(input.sessionKey), false)

    // Second concurrent sendMessage while first is still initializing
    const p2 = adapter.sendMessage({ ...input, promptText: 'second' }, () => {})
    await new Promise((r) => setTimeout(r, 10))
    // Must not spawn a second process or call dispatchPrompt before handshake finishes
    assert.equal(adapter.spawnCount, 1)
    assert.equal(adapter.dispatchCount, 0)

    releaseHandshake()
    const runId1 = await p1
    assert.ok(runId1)
    await assert.rejects(p2, /仍在处理上一轮任务/)
    assert.equal(adapter.dispatchCount, 1)
  } finally {
    await adapter.disposeAll()
  }
})

test('BaseAgentAdapter: auto-rebuilds and retries once when reused session fails pre-dispatch', async () => {
  const adapter = new SyntheticAdapter()
  try {
    const input = {
      sessionKey: 'local:retry-send',
      host: REMOTE_HOST,
      botId: 'dev',
      cwd: '/srv/app',
      model: 'm1',
      promptText: 'turn 1',
    }

    const run1 = await adapter.sendMessage(input, () => {})
    const s1 = adapter.sessions.get(input.sessionKey)
    s1.busy = false
    s1.activeRunId = null
    s1.emit({ type: 'turn_end', runId: run1 })

    // Simulate a stale reused session throwing SessionNotReadyError before turn_start
    adapter.nextDispatchBehavior = async () => {
      throw new SessionNotReadyError('Antigravity ACP 会话尚未就绪')
    }
    const notices = []
    const run2 = await adapter.sendMessage({ ...input, promptText: 'turn 2' }, (ev) => {
      if (ev.type === 'status_notice') notices.push(ev.text)
    })

    assert.ok(run2)
    assert.equal(adapter.spawnCount, 2, 'should have respawned session after SessionNotReadyError')
    assert.equal(adapter.dispatchCount, 3, '1st turn + failed attempt + retried attempt')
    assert.ok(notices.some((t) => /自动重建/.test(t)))

    // Finish turn 2 and verify EPIPE also triggers auto-rebuild
    const s2 = adapter.sessions.get(input.sessionKey)
    s2.busy = false
    s2.activeRunId = null
    s2.emit({ type: 'turn_end', runId: run2 })

    adapter.nextDispatchBehavior = async () => {
      const err = new Error('write EPIPE')
      err.code = 'EPIPE'
      throw err
    }
    const run3 = await adapter.sendMessage({ ...input, promptText: 'turn 3' }, () => {})
    assert.ok(run3)
    assert.equal(adapter.spawnCount, 3)
  } finally {
    await adapter.disposeAll()
  }
})

test('BaseAgentAdapter: does NOT retry non-retryable errors or errors after turn_start', async () => {
  const adapter = new SyntheticAdapter()
  try {
    const input = {
      sessionKey: 'local:no-retry',
      host: REMOTE_HOST,
      botId: 'dev',
      cwd: '/srv/app',
      model: 'm1',
      promptText: 'turn 1',
    }

    const run1 = await adapter.sendMessage(input, () => {})
    const s1 = adapter.sessions.get(input.sessionKey)
    s1.busy = false
    s1.activeRunId = null
    s1.emit({ type: 'turn_end', runId: run1 })

    // Business error (not session-level) must not trigger respawn
    adapter.nextDispatchBehavior = async () => {
      throw new Error('模型额度不足')
    }
    await assert.rejects(adapter.sendMessage({ ...input, promptText: 'turn 2' }, () => {}), /模型额度不足/)
    assert.equal(adapter.spawnCount, 1)

    // Error after turn_start has already been emitted must not retry
    adapter.nextDispatchBehavior = async (session, runId) => {
      session.emit({ type: 'turn_start', runId })
      throw new SessionNotReadyError('late error')
    }
    await assert.rejects(adapter.sendMessage({ ...input, promptText: 'turn 3' }, () => {}), /late error/)
    assert.equal(adapter.spawnCount, 1)
  } finally {
    await adapter.disposeAll()
  }
})

test('BaseAgentAdapter: compactSession auto-rebuilds and retries once on SessionNotReadyError', async () => {
  const adapter = new SyntheticAdapter()
  try {
    const input = {
      sessionKey: 'local:retry-compact',
      host: REMOTE_HOST,
      botId: 'dev',
      cwd: '/srv/app',
      model: 'm1',
      promptText: 'turn 1',
    }

    const run1 = await adapter.sendMessage(input, () => {})
    const s1 = adapter.sessions.get(input.sessionKey)
    s1.busy = false
    s1.activeRunId = null
    s1.emit({ type: 'turn_end', runId: run1 })

    adapter.nextCompactBehavior = async () => {
      throw new SessionNotReadyError('Antigravity 会话尚未就绪，无法压缩上下文')
    }
    const res = await adapter.compactSession(input, () => {})
    assert.equal(res.ok, true)
    assert.equal(adapter.spawnCount, 2)
    assert.equal(adapter.compactCount, 2)
  } finally {
    await adapter.disposeAll()
  }
})
