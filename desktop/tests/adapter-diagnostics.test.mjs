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

const { classifyAdapterError } = loadTsModule('../src/shared/adapter-diagnostics.ts')
const {
  AdapterSessionPoolCoordinator,
  sanitizeDiagnosticText,
  summarizeProtocolLine,
} = loadTsModule('../src/main/adapters/session-diagnostics.ts')
const { BaseAgentAdapter } = loadTsModule('../src/main/adapters/base-adapter.ts')

class FakeTransport {
  alive = true
  emitter = new EventEmitter()
  lines = []

  writeLine(line) {
    if (!this.alive) throw new Error('EPIPE: broken pipe')
    this.lines.push(line)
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

  emitLine(obj) {
    this.emitter.emit('line', typeof obj === 'string' ? obj : JSON.stringify(obj))
  }

  emitStderr(chunk) {
    this.emitter.emit('stderr', chunk)
  }

  crash(code = 1) {
    if (!this.alive) return
    this.alive = false
    this.emitter.emit('exit', code, null)
  }

  kill() {
    if (!this.alive) return
    this.alive = false
    this.emitter.emit('exit', 0, 'SIGTERM')
  }

  isAlive() {
    return this.alive
  }
}

class MockAdapter extends BaseAgentAdapter {
  transports = []
  autoFinish = true

  constructor(engineId) {
    super()
    this.id = engineId
  }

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
    return { available: true }
  }

  async listModels() {
    return []
  }

  async buildSpawnSpec(input) {
    return { command: this.id, args: ['--serve'], cwd: input.cwd }
  }

  async createTransport() {
    const t = new FakeTransport()
    this.transports.push(t)
    return t
  }

  async dispatchPrompt(session, input, runId) {
    session.transport.writeLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'session/prompt', params: { text: input.promptText } }))
    session.emit({ type: 'turn_start', runId })
    if (this.autoFinish) {
      session.busy = false
      session.activeRunId = null
      session.emit({ type: 'turn_end', runId, finalText: 'ok' })
    }
  }

  async dispatchAbort() {}
  async dispatchInteractionReply() {}

  handleProtocolLine(session, line) {
    const msg = JSON.parse(line)
    if (msg.type === 'emit_error' && session.activeRunId) {
      session.emit({ type: 'error', runId: session.activeRunId, message: msg.message })
    }
  }
}

test('classifyAdapterError maps major error categories and respects explicit code', () => {
  assert.equal(classifyAdapterError('HTTP 401 unauthorized: invalid_api_key').code, 'auth_expired')
  assert.equal(classifyAdapterError('Error 402: insufficient_quota / credit balance is zero').code, 'quota_exceeded')
  assert.equal(classifyAdapterError('429 Too Many Requests: rate limit exceeded').code, 'rate_limited')
  assert.equal(classifyAdapterError('prompt is too long: maximum context length exceeded').code, 'context_overflow')
  assert.equal(classifyAdapterError('ECONNREFUSED via proxy 127.0.0.1:7890').code, 'network_proxy')
  assert.equal(classifyAdapterError('找不到可执行文件：claude').code, 'binary_missing')
  assert.equal(classifyAdapterError('RPC 请求超时 (session/new)').code, 'timeout')
  assert.equal(classifyAdapterError('进程异常退出 (code=137)').code, 'process_crashed')
  assert.equal(classifyAdapterError('用户已取消本次回复').code, 'cancelled')
  assert.equal(classifyAdapterError('路径超出工作目录范围').code, 'permission_denied')

  const overridden = classifyAdapterError('custom provider text', 'auth_expired')
  assert.equal(overridden.code, 'auth_expired')
  assert.equal(overridden.suggestedAction, 'reauth')
})

test('sanitizeDiagnosticText redacts secrets/base64 and summarizeProtocolLine filters delta noise', () => {
  const bigBase64 = 'A'.repeat(240)
  const raw = JSON.stringify({
    authorization: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
    apiKey: 'sk-ant-1234567890abcdef12345',
    data: bigBase64,
  })
  const clean = sanitizeDiagnosticText(raw, 800)
  assert.doesNotMatch(clean, /eyJhbGciOiJIUzI1Ni/)
  assert.doesNotMatch(clean, /sk-ant-1234567890/)
  assert.match(clean, /\[base64 redacted, 240 chars\]/)

  // Noisy streaming deltas must be skipped
  assert.equal(
    summarizeProtocolLine(
      JSON.stringify({ method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: 'hi' } } }),
      'in',
    ),
    null,
  )
  assert.equal(
    summarizeProtocolLine(
      JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { text: 'a' } } }),
      'in',
    ),
    null,
  )

  // Meaningful RPC error frame must be kept
  const errFrame = summarizeProtocolLine(
    JSON.stringify({ jsonrpc: '2.0', id: 7, error: { code: -32000, message: 'rate limit' } }),
    'in',
  )
  assert.ok(errFrame)
  assert.equal(errFrame.level, 'error')
  assert.match(errFrame.summary, /rpc_error #7/)
})

test('AdapterSessionPoolCoordinator enforces per-host LRU across adapters without killing busy turns', async () => {
  const coordinator = new AdapterSessionPoolCoordinator({ localMaxSessions: 2, remoteMaxSessions: 2 })
  const pi = new MockAdapter('pi')
  const claude = new MockAdapter('claude-code')
  pi.setPoolCoordinator(coordinator)
  claude.setPoolCoordinator(coordinator)
  coordinator.registerAdapter(pi)
  coordinator.registerAdapter(claude)

  const host = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }

  // 1) Start idle session S1 on pi
  await pi.sendMessage({ sessionKey: 'local:p1:t1', host, botId: 'b1', cwd: '/tmp', promptText: 'one' }, () => {})

  // 2) Start busy session S2 on claude (never finishes)
  claude.autoFinish = false
  await claude.sendMessage({ sessionKey: 'local:p1:t2', host, botId: 'b2', cwd: '/tmp', promptText: 'two' }, () => {})

  // 3) Start session S3 on pi -> limit=2 reached -> must evict idle S1 (NOT busy S2)
  await pi.sendMessage({ sessionKey: 'local:p1:t3', host, botId: 'b3', cwd: '/tmp', promptText: 'three' }, () => {})

  const snap = coordinator.getSnapshot()
  const activeKeys = snap.activeSessions.map((s) => s.sessionKey).sort()
  assert.deepEqual(activeKeys, ['local:p1:t2', 'local:p1:t3'])
  assert.equal(snap.hosts.length, 1)
  assert.equal(snap.hosts[0].activeCount, 2)
  assert.equal(snap.hosts[0].busyCount, 1)
  assert.equal(snap.hosts[0].idleCount, 1)
  assert.equal(snap.hosts[0].limit, 2)

  // Evicted S1 should be preserved in recentClosedSessions with LRU log
  assert.equal(snap.recentClosedSessions.length, 1)
  assert.equal(snap.recentClosedSessions[0].sessionKey, 'local:p1:t1')
  const s1Logs = coordinator.getSessionLogs('local:p1:t1')
  assert.ok(s1Logs.logs.some((l) => /LRU 淘汰/.test(l.summary)))

  // disposeIdleSessions should only dispose S3 (not busy S2)
  const disposedCount = await coordinator.disposeIdleSessions('local')
  assert.equal(disposedCount, 1)
  const snapAfter = coordinator.getSnapshot()
  assert.deepEqual(snapAfter.activeSessions.map((s) => s.sessionKey), ['local:p1:t2'])

  await pi.disposeAll()
  await claude.disposeAll()
})

test('BaseAgentAdapter enriches emitted errors and retains post-crash ring buffer logs', async () => {
  const coordinator = new AdapterSessionPoolCoordinator()
  const adapter = new MockAdapter('agy')
  adapter.autoFinish = false
  adapter.setPoolCoordinator(coordinator)
  coordinator.registerAdapter(adapter)

  const host = { id: 'ssh-1', name: 'VM', kind: 'remote', status: 'connected' }
  const events = []
  await adapter.sendMessage(
    { sessionKey: 'ssh-1:p1:t1', host, botId: 'b1', cwd: '/work', promptText: 'hello' },
    (ev) => events.push(ev),
  )

  const transport = adapter.transports[0]
  transport.emitStderr('WARN: Authorization: Bearer secret_token_123456789\n')
  transport.emitLine({ type: 'emit_error', message: '429 Too Many Requests' })

  const rateErr = events.find((e) => e.type === 'error' && e.code === 'rate_limited')
  assert.ok(rateErr)
  assert.equal(rateErr.label, '触发限流')
  assert.equal(rateErr.retryable, true)

  // Simulate abnormal process crash
  transport.crash(137)

  const crashErr = events.find((e) => e.type === 'error' && e.code === 'process_crashed')
  assert.ok(crashErr)

  // Logs should remain inspectable after crash and have redacted secrets
  const postMortem = coordinator.getSessionLogs('ssh-1:p1:t1')
  assert.ok(postMortem.session)
  assert.equal(postMortem.session.phase, 'closed')
  assert.equal(postMortem.session.lastErrorCode, 'process_crashed')
  assert.ok(postMortem.logs.some((l) => l.kind === 'rpc_out' && /session\/prompt/.test(l.summary)))
  const stderrLog = postMortem.logs.find((l) => l.kind === 'stderr')
  assert.ok(stderrLog)
  assert.doesNotMatch(stderrLog.summary, /secret_token_123456789/)
  assert.match(stderrLog.summary, /\[REDACTED\]/)

  await adapter.disposeAll()
})
