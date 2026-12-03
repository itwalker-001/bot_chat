// Bundle TypeScript into an isolated temp directory; no new test dependencies.
// Run: node scripts/test-gemini-adapter.cjs
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { buildSync } = require('esbuild')

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-gemini-test-'))
const bundlePath = path.join(tempDir, 'adapter.cjs')
buildSync({
  entryPoints: [path.join(__dirname, '../src/main/adapters/gemini-adapter.ts')],
  outfile: bundlePath, bundle: true, platform: 'node', format: 'cjs',
})
const { GeminiAdapter, parseGeminiModels } = require(bundlePath)
const sessionId = 'e8dbd194-fca8-4c0a-8d05-f995bb0b08d7'
const host = { id: 'ssh-test', kind: 'remote' }
const input = {
  sessionKey: 'tab-a', host, botId: 'bot-a', cwd: '/workspace with spaces',
  model: 'gemini-test', promptText: 'hello', systemPrompt: 'managed context',
  toolPolicy: { mode: 'allow-read-ask-write', allowTools: ['read'], denyTools: [] },
}

class FakeTransport {
  alive = true
  emitter = new EventEmitter()
  lines = []
  ended = false
  signals = []
  writeLine(line) { this.lines.push(line) }
  endStdin() { this.ended = true }
  onLine(handler) { this.emitter.on('line', handler); return () => this.emitter.off('line', handler) }
  onStderr(handler) { this.emitter.on('stderr', handler); return () => this.emitter.off('stderr', handler) }
  onExit(handler) { this.emitter.on('exit', handler); return () => this.emitter.off('exit', handler) }
  kill(signal) { this.signals.push(signal); this.exit(null, signal) }
  isAlive() { return this.alive }
  receive(msg) { this.emitter.emit('line', typeof msg === 'string' ? msg : JSON.stringify(msg)) }
  exit(code, signal = null) { this.alive = false; this.emitter.emit('exit', code, signal) }
}
class TestAdapter extends GeminiAdapter {
  transports = []
  specs = []
  async createTransport(spec) {
    this.specs.push(spec)
    const transport = new FakeTransport()
    this.transports.push(transport)
    return transport
  }
  spec(input) { return this.buildSpawnSpec(input) }
}

async function main() {
  assert.deepEqual(parseGeminiModels('Available Gemini Models:\n\nauto (Auto)\n  Description: model\ngemini-3.5-flash (Flash)\nauto (Auto)\nnoise').map((m) => m.id), ['auto', 'gemini-3.5-flash'])
  assert.deepEqual(parseGeminiModels('\x1b[1mgemini-test (Test)\x1b[0m')[0].supportedEfforts, [])

  const adapter = new TestAdapter()
  try {
    const spec = await adapter.spec(input)
    assert.equal(spec.command, 'gemini')
    assert.equal(spec.cwd, input.cwd)
    assert.deepEqual(spec.args, ['--output-format', 'stream-json', '--model', 'gemini-test', '--approval-mode', 'default'])
    assert.equal((await adapter.spec({ ...input, toolPolicy: { ...input.toolPolicy, mode: 'ask' } })).args.at(-1), 'default')
    assert.equal((await adapter.spec({ ...input, toolPolicy: { ...input.toolPolicy, mode: 'allow-all' } })).args.at(-1), 'yolo')
    await assert.rejects(adapter.spec({ ...input, externalSessionId: 'latest' }), /无效/)
    await assert.rejects(adapter.spec({ ...input, externalSessionId: '/tmp/pi.jsonl' }), /无效/)
    await assert.rejects(adapter.spec({ ...input, toolPolicy: { ...input.toolPolicy, denyTools: ['bash'] } }), /拒绝启动/)

    const events = []
    await adapter.sendMessage(input, (e) => events.push(e))
    const first = adapter.transports[0]
    assert.equal(first.ended, true)
    assert.match(first.lines[0], /managed context/)
    assert.equal(first.lines[0].endsWith('hello'), true)
    await assert.rejects(adapter.sendMessage(input, () => {}), /上一轮/)
    first.receive('not json')
    first.receive('null')
    first.receive({ type: 'init', session_id: sessionId })
    first.receive({ type: 'message', role: 'user', content: 'do not echo' })
    first.receive({ type: 'message', role: 'assistant', content: 'Hello', delta: true })
    first.receive({ type: 'message', role: 'assistant', content: ' world', delta: true })
    first.receive({ type: 'tool_use', tool_id: 'read-1', tool_name: 'read_file', parameters: { file_path: '/work/a' } })
    first.receive({ type: 'tool_result', tool_id: 'read-1', status: 'success', output: 'contents' })
    first.receive({ type: 'tool_result', tool_id: 'write-1', status: 'error', error: { message: 'permission denied' } })
    first.receive({ type: 'result', status: 'success' })
    first.receive({ type: 'result', status: 'success' })
    assert.equal(events.filter((e) => e.type === 'turn_end').length, 1)
    assert.equal(events.filter((e) => e.type === 'text_delta').map((e) => e.delta).join(''), 'Hello world')
    assert.equal(events.find((e) => e.type === 'session_ready').externalSessionId, sessionId)
    assert.equal(events.find((e) => e.type === 'tool_start').target, '/work/a')
    assert.equal(events.filter((e) => e.type === 'tool_end')[1].ok, false)

    // A result must retire the process before exit. An old exit cannot erase a new session.
    await adapter.sendMessage({ ...input, externalSessionId: sessionId }, (e) => events.push(e))
    const second = adapter.transports[1]
    assert.equal(adapter.specs[1].args.includes(sessionId), true)
    assert.match(second.lines[0], /managed context/)
    first.exit(0)
    assert.equal(adapter.sessions.size, 1)
    second.receive({ type: 'error', severity: 'warning', message: 'warning only' })
    second.receive({ type: 'error', severity: 'error', message: 'auth failed' })
    second.receive({ type: 'result', status: 'error', error: { message: 'auth failed' } })
    second.exit(1)
    assert.equal(events.filter((e) => e.type === 'error').length, 1)

    const failedEvents = []
    await adapter.sendMessage(input, (e) => failedEvents.push(e))
    adapter.transports[2].receive({ type: 'result', status: 'error', error: { message: 'bad credentials' } })
    assert.equal(failedEvents.find((e) => e.type === 'error').message, 'bad credentials')

    const abortEvents = []
    await adapter.sendMessage(input, (e) => abortEvents.push(e))
    await adapter.abort(input.sessionKey)
    assert.equal(abortEvents.filter((e) => e.type === 'turn_end').length, 1)
    assert.equal(abortEvents.find((e) => e.type === 'turn_end').aborted, true)

    const exitEvents = []
    await adapter.sendMessage(input, (e) => exitEvents.push(e))
    adapter.transports[4].emitter.emit('stderr', 'authentication required')
    adapter.transports[4].exit(1)
    assert.match(exitEvents.find((e) => e.type === 'error').message, /authentication required/)
    assert.equal(exitEvents.filter((e) => e.type === 'turn_end').length, 1)
  } finally {
    await adapter.disposeAll()
  }

  const commands = []
  const remote = new GeminiAdapter({
    isConnected: () => true,
    resolveRemotePath: async () => '/custom/bin:/usr/bin',
    execCommand: async (_id, command) => {
      commands.push(command)
      return command.includes('--list-models')
        ? { code: 0, stdout: 'auto (Auto)\ngemini-test (Test)\n', stderr: '' }
        : { code: 0, stdout: '/custom/bin/gemini\n', stderr: '' }
    },
  })
  try {
    assert.equal((await remote.checkHealth(host)).available, true)
    assert.deepEqual((await remote.listModels(host)).map((m) => m.id), ['auto', 'gemini-test'])
    assert.equal(commands.every((c) => c.includes('export PATH=')), true)
  } finally {
    await remote.disposeAll()
  }
  const disconnected = new GeminiAdapter()
  try {
    assert.equal((await disconnected.checkHealth(host)).available, false)
    assert.equal((await disconnected.listModels(host))[0].id, 'auto')
  } finally {
    await disconnected.disposeAll()
  }
  console.log('Gemini adapter tests passed (protocol, permissions, resume, lifecycle, SSH discovery).')
}
main().catch((err) => { console.error(err); process.exitCode = 1 }).finally(() => {
  fs.rmSync(tempDir, { recursive: true, force: true })
})
