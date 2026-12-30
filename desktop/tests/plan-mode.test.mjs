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

const { BaseAgentAdapter } = loadTsModule('../src/main/adapters/base-adapter.ts')
const { wrapPromptForPlanMode } = loadTsModule('../src/main/adapters/adapter-utils.ts')
const { AgyAdapter } = loadTsModule('../src/main/adapters/agy-adapter.ts')
const { GeminiAdapter } = loadTsModule('../src/main/adapters/gemini-adapter.ts')
const { ClaudeCodeAdapter } = loadTsModule('../src/main/adapters/claude-adapter.ts')
const { CodexAppServerAdapter } = loadTsModule('../src/main/adapters/codex-app-server-adapter.ts')
const { PiAdapter } = loadTsModule('../src/main/adapters/pi-adapter.ts')

const REMOTE_HOST = { id: 'ssh-test', name: 'Remote', kind: 'remote', status: 'connected' }

class SimpleTransport {
  alive = true
  emitter = new EventEmitter()
  lines = []

  writeLine(line) {
    this.lines.push(line)
  }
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
  kill() {
    if (!this.alive) return
    this.alive = false
    this.emitter.emit('exit', 0)
  }
  isAlive() {
    return this.alive
  }
}

class FakeAcpTransport {
  alive = true
  emitter = new EventEmitter()
  lines = []
  sessionId

  constructor(sessionId) {
    this.sessionId = sessionId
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
    } else if (parsed.method === 'session/prompt') {
      queueMicrotask(() => this.receive({ jsonrpc: '2.0', id: parsed.id, result: { stopReason: 'end_turn' } }))
    }
  }

  receive(msg) {
    this.emitter.emit('line', JSON.stringify(msg))
  }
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
  kill() {
    if (!this.alive) return
    this.alive = false
    this.emitter.emit('exit', 0)
  }
  isAlive() {
    return this.alive
  }
}

test('BaseAgentAdapter hot-switches planMode when supported and recreates with externalSessionId otherwise', async () => {
  // 1. Dynamic plan mode adapter reuses session and calls dispatchSetPlanMode
  let dynamicSpawns = 0
  const dynamicSwitches = []
  class DynamicAdapter extends BaseAgentAdapter {
    id = 'agy'
    supportsDynamicPlanMode() {
      return true
    }
    async dispatchSetPlanMode(_session, planMode) {
      dynamicSwitches.push(planMode)
    }
    async buildSpawnSpec() {
      dynamicSpawns += 1
      return { command: 'fake', args: [], cwd: '/tmp' }
    }
    async createTransport() {
      return new SimpleTransport()
    }
    async dispatchPrompt(session, _input, runId) {
      session.emit({ type: 'turn_start', runId })
      queueMicrotask(() => {
        session.busy = false
        session.activeRunId = null
        session.emit({ type: 'turn_end', runId })
      })
    }
    async dispatchAbort() {}
    async dispatchInteractionReply() {}
    handleProtocolLine() {}
    async checkHealth() {
      return { engine: this.id, installed: true }
    }
    getCapabilities() {
      return { streaming: true, toolCalls: true, approvals: true, hotModelSwitch: false, attachments: false }
    }
    async listModels() {
      return []
    }
  }

  const dyn = new DynamicAdapter()
  const baseInput = {
    sessionKey: 'dyn-1',
    host: REMOTE_HOST,
    botId: 'b1',
    cwd: '/tmp',
    promptText: 'analyze',
  }
  await dyn.sendMessage({ ...baseInput, planMode: true }, () => {})
  await dyn.sendMessage({ ...baseInput, planMode: false }, () => {})
  assert.equal(dynamicSpawns, 1)
  assert.deepEqual(dynamicSwitches, [false])
  dyn.disposeAll()

  // 2. Non-dynamic adapter recreates session when planMode toggles and preserves externalSessionId
  const staticSpawnExternalIds = []
  class StaticAdapter extends BaseAgentAdapter {
    id = 'claude'
    async buildSpawnSpec(input) {
      staticSpawnExternalIds.push({ planMode: Boolean(input.planMode), externalSessionId: input.externalSessionId })
      return { command: 'fake', args: [], cwd: '/tmp' }
    }
    async createTransport() {
      return new SimpleTransport()
    }
    async dispatchPrompt(session, _input, runId) {
      session.emit({ type: 'turn_start', runId })
      queueMicrotask(() => {
        session.busy = false
        session.activeRunId = null
        session.emit({ type: 'turn_end', runId })
      })
    }
    async dispatchAbort() {}
    async dispatchInteractionReply() {}
    handleProtocolLine() {}
    async checkHealth() {
      return { engine: this.id, installed: true }
    }
    getCapabilities() {
      return { streaming: true, toolCalls: true, approvals: true, hotModelSwitch: false, attachments: false }
    }
    async listModels() {
      return []
    }
  }

  const stat = new StaticAdapter()
  await stat.sendMessage({ ...baseInput, sessionKey: 'stat-1', externalSessionId: 'ext-42', planMode: true }, () => {})
  await stat.sendMessage({ ...baseInput, sessionKey: 'stat-1', externalSessionId: 'ext-42', planMode: false }, () => {})
  assert.deepEqual(staticSpawnExternalIds, [
    { planMode: true, externalSessionId: 'ext-42' },
    { planMode: false, externalSessionId: 'ext-42' },
  ])
  stat.disposeAll()
})

test('AgyAdapter and GeminiAdapter send ACP session/set_mode(plan) and hot-switch back on exit', async () => {
  const agy = new AgyAdapter()
  const agyTransport = new FakeAcpTransport('agy-sess-1')
  agy.createTransport = async () => agyTransport
  agy.buildSpawnSpec = async (input) => {
    agy.pendingSessionConfigs.set(input.sessionKey, {
      permissionMode: input.toolPolicy?.mode ?? 'allow-read-ask-write',
    })
    return { command: 'agy', args: ['acp'], cwd: '/tmp' }
  }

  const input = {
    sessionKey: 'agy-plan',
    host: REMOTE_HOST,
    botId: 'b1',
    cwd: '/tmp',
    promptText: 'design plan',
    toolPolicy: { mode: 'allow-read-ask-write', allowTools: [], denyTools: [] },
  }
  await agy.sendMessage({ ...input, planMode: true }, () => {})
  await agy.sendMessage({ ...input, planMode: false }, () => {})

  const agyModeCalls = agyTransport.lines
    .filter((l) => l.method === 'session/set_mode')
    .map((l) => l.params.modeId)
  assert.deepEqual(agyModeCalls, ['plan', 'default'])
  agy.disposeAll()

  const gemini = new GeminiAdapter()
  const geminiTransport = new FakeAcpTransport('gem-sess-1')
  gemini.createTransport = async () => geminiTransport
  gemini.buildSpawnSpec = async (inArg) => {
    gemini.pendingConfigs.set(inArg.sessionKey, {
      permissionMode: inArg.toolPolicy?.mode ?? 'allow-all',
    })
    return { command: 'gemini', args: ['--acp'], cwd: '/tmp' }
  }

  await gemini.sendMessage(
    {
      ...input,
      sessionKey: 'gem-plan',
      toolPolicy: { mode: 'allow-all', allowTools: [], denyTools: [] },
      planMode: true,
    },
    () => {},
  )
  await gemini.sendMessage(
    {
      ...input,
      sessionKey: 'gem-plan',
      toolPolicy: { mode: 'allow-all', allowTools: [], denyTools: [] },
      planMode: false,
    },
    () => {},
  )

  const gemModeCalls = geminiTransport.lines
    .filter((l) => l.method === 'session/set_mode')
    .map((l) => l.params.modeId)
  assert.deepEqual(gemModeCalls, ['plan', 'yolo'])
  gemini.disposeAll()
})

test('ClaudeCodeAdapter enforces --permission-mode plan even under allow-all policy', async () => {
  const claude = new ClaudeCodeAdapter()
  const planSpec = await claude.buildSpawnSpec({
    sessionKey: 'c1',
    host: REMOTE_HOST,
    botId: 'b1',
    cwd: '/tmp',
    promptText: 'plan feature',
    toolPolicy: { mode: 'allow-all', allowTools: [], denyTools: [] },
    planMode: true,
  })
  const idx = planSpec.args.indexOf('--permission-mode')
  assert.ok(idx >= 0)
  assert.equal(planSpec.args[idx + 1], 'plan')
  assert.equal(planSpec.args.includes('--dangerously-skip-permissions'), false)

  const normalSpec = await claude.buildSpawnSpec({
    sessionKey: 'c2',
    host: REMOTE_HOST,
    botId: 'b1',
    cwd: '/tmp',
    promptText: 'execute feature',
    toolPolicy: { mode: 'allow-all', allowTools: [], denyTools: [] },
    planMode: false,
  })
  assert.equal(normalSpec.args.includes('--dangerously-skip-permissions'), true)
})

test('CodexAppServerAdapter switches sandboxPolicy to readOnly and wraps prompt in planMode', async () => {
  const codex = new CodexAppServerAdapter()
  const sentTurns = []
  codex.request = async (_session, method, params) => {
    if (method === 'turn/start') sentTurns.push(params)
    return { turn: { id: `turn-${sentTurns.length}` } }
  }

  const fakeSession = {
    sessionKey: 'cdx-1',
    activeRunId: 'run-1',
    busy: true,
    emit: () => {},
  }
  codex.states.set(fakeSession, {
    nextId: 1,
    pending: new Map(),
    started: new Set(),
    textItems: new Map(),
    approvals: new Map(),
    questions: new Map(),
    systemInjected: false,
    threadId: 'thread-1',
  })

  const baseInput = {
    sessionKey: 'cdx-1',
    host: REMOTE_HOST,
    botId: 'b1',
    cwd: '/tmp',
    promptText: 'refactor auth',
    toolPolicy: { mode: 'allow-all', allowTools: [], denyTools: [] },
  }

  await codex.dispatchPrompt(fakeSession, { ...baseInput, planMode: true }, 'run-1')
  await codex.dispatchPrompt(fakeSession, { ...baseInput, planMode: false }, 'run-2')

  assert.equal(sentTurns.length, 2)
  assert.deepEqual(sentTurns[0].sandboxPolicy, { type: 'readOnly', networkAccess: false })
  assert.equal(sentTurns[0].approvalPolicy, 'never')
  assert.match(sentTurns[0].input[0].text, /<plan_mode>/)
  assert.deepEqual(sentTurns[1].sandboxPolicy, { type: 'dangerFullAccess' })
  assert.doesNotMatch(sentTurns[1].input[0].text, /<plan_mode>/)
})

test('PiAdapter restricts tools to read-only while keeping session persistence in planMode', async () => {
  const pi = new PiAdapter()
  pi.ensureDefaultPackages = async () => {}

  const planSpec = await pi.buildSpawnSpec({
    sessionKey: 'pi-1',
    host: REMOTE_HOST,
    botId: 'b1',
    cwd: '/tmp',
    promptText: 'plan',
    planMode: true,
  })
  const toolsIdx = planSpec.args.indexOf('--tools')
  assert.ok(toolsIdx >= 0)
  assert.equal(planSpec.args[toolsIdx + 1], 'read,grep,find,ls')
  assert.equal(planSpec.args.includes('--no-session'), false)

  assert.match(wrapPromptForPlanMode('重构登录'), /<plan_mode>[\s\S]*重构登录/)
})
