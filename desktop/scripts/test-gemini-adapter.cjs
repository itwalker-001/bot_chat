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

class FakeAcpTransport {
  alive = true
  emitter = new EventEmitter()
  lines = []
  signals = []
  lastPromptRpcId = null
  autoRespondHandshake = true
  onWriteHook = null

  writeLine(line) {
    const parsed = JSON.parse(line)
    this.lines.push(parsed)
    if (this.onWriteHook) this.onWriteHook(parsed)
    if (!this.autoRespondHandshake) return
    if (parsed.method === 'initialize') {
      queueMicrotask(() => this.receive({ jsonrpc: '2.0', id: parsed.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } }))
    } else if (parsed.method === 'session/new') {
      queueMicrotask(() => this.receive({ jsonrpc: '2.0', id: parsed.id, result: { sessionId } }))
    } else if (parsed.method === 'session/load') {
      queueMicrotask(() => this.receive({ jsonrpc: '2.0', id: parsed.id, result: { sessionId: parsed.params.sessionId } }))
    } else if (parsed.method === 'session/set_mode' || parsed.method === 'session/set_model') {
      queueMicrotask(() => this.receive({ jsonrpc: '2.0', id: parsed.id, result: {} }))
    } else if (parsed.method === 'session/prompt') {
      this.lastPromptRpcId = parsed.id
    }
  }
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
    const transport = new FakeAcpTransport()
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
    assert.equal(adapter.getCapabilities().toolApproval, true)
    const spec = await adapter.spec(input)
    assert.equal(spec.command, 'gemini')
    assert.equal(spec.cwd, input.cwd)
    assert.deepEqual(spec.args, ['--acp', '--model', 'gemini-test', '--approval-mode', 'default'])
    assert.equal((await adapter.spec({ ...input, toolPolicy: { ...input.toolPolicy, mode: 'ask' } })).args.at(-1), 'default')
    assert.equal((await adapter.spec({ ...input, toolPolicy: { ...input.toolPolicy, mode: 'allow-all' } })).args.at(-1), 'yolo')
    await assert.rejects(adapter.spec({ ...input, externalSessionId: 'latest' }), /无效/)
    await assert.rejects(adapter.spec({ ...input, externalSessionId: '/tmp/pi.jsonl' }), /无效/)
    await assert.rejects(adapter.spec({ ...input, toolPolicy: { ...input.toolPolicy, denyTools: ['bash'] } }), /拒绝启动/)

    const events = []
    await adapter.sendMessage(input, (e) => events.push(e))
    const first = adapter.transports[0]
    const promptMsg = first.lines.find((l) => l.method === 'session/prompt')
    assert.ok(promptMsg)
    assert.match(promptMsg.params.prompt[0].text, /managed context/)
    assert.equal(promptMsg.params.prompt[0].text.endsWith('hello'), true)
    await assert.rejects(adapter.sendMessage(input, () => {}), /上一轮/)

    first.receive('not json')
    first.receive('null')
    first.receive({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello' } } } })
    first.receive({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ' world' } } } })
    first.receive({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'read-1', title: 'read_file', status: 'in_progress', locations: [{ path: '/work/a' }] } } })
    first.receive({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'read-1', title: 'read_file', status: 'completed', rawOutput: 'contents' } } })

    // Interactive tool approval via session/request_permission
    first.receive({
      jsonrpc: '2.0',
      id: 77,
      method: 'session/request_permission',
      params: {
        sessionId,
        toolCall: { toolCallId: 'edit-1', title: 'Edit a.ts', kind: 'edit', content: [{ type: 'diff', path: '/work/a.ts', _meta: { kind: 'modify' } }] },
        options: [
          { optionId: 'proceed_always', name: 'Allow for this session', kind: 'allow_always' },
          { optionId: 'proceed_once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'cancel', name: 'Cancel', kind: 'reject_once' },
        ],
      },
    })
    const approvalEv = events.find((e) => e.type === 'interaction_request')
    assert.equal(approvalEv.kind, 'approval')
    assert.equal(approvalEv.command, '[modify] /work/a.ts')
    await adapter.replyInteraction(input.sessionKey, { requestId: 'acp-77', optionId: 'proceed_always' })
    assert.deepEqual(first.lines.at(-1), {
      jsonrpc: '2.0',
      id: 77,
      result: { outcome: { outcome: 'selected', optionId: 'proceed_always' } },
    })

    // Finish turn via session/prompt response
    first.receive({ jsonrpc: '2.0', id: first.lastPromptRpcId, result: { stopReason: 'end_turn' } })
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(events.filter((e) => e.type === 'turn_end').length, 1)
    assert.equal(events.filter((e) => e.type === 'text_delta').map((e) => e.delta).join(''), 'Hello world')
    assert.equal(events.find((e) => e.type === 'session_ready').externalSessionId, sessionId)
    assert.equal(events.find((e) => e.type === 'tool_start').target, '/work/a')

    // Abort sends session/cancel and settles cleanly
    const abortEvents = []
    await adapter.sendMessage(input, (e) => abortEvents.push(e))
    await adapter.abort(input.sessionKey)
    assert.ok(first.lines.some((l) => l.method === 'session/cancel'))
    first.receive({ jsonrpc: '2.0', id: first.lastPromptRpcId, result: { stopReason: 'cancelled' } })
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(abortEvents.find((e) => e.type === 'turn_end').aborted, true)

    // Resume in a fresh session key calls session/load
    await adapter.sendMessage({ ...input, sessionKey: 'tab-resume', externalSessionId: sessionId }, () => {})
    const resumed = adapter.transports[1]
    assert.ok(resumed.lines.some((l) => l.method === 'session/load' && l.params.sessionId === sessionId))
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
    assert.equal(
      commands
        .filter((c) => c.includes('gemini --list-models') || c.includes('command -v gemini'))
        .every((c) => c.includes('export PATH=')),
      true,
    )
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
  console.log('Gemini adapter tests passed (ACP protocol, permissions, resume, lifecycle, SSH discovery).')
}
main().catch((err) => { console.error(err); process.exitCode = 1 }).finally(() => {
  fs.rmSync(tempDir, { recursive: true, force: true })
})
