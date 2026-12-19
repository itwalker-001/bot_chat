import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTs } from './helpers/load-ts.mjs'

const { BaseAgentAdapter } = loadTs('../src/main/adapters/base-adapter.ts')
const { summarizeContextUsage, inferModelContextWindow } = loadTs('../src/shared/context-usage.ts')

class DummyTransport {
  alive = true
  isAlive() { return this.alive }
  onLine() { return () => {} }
  onStderr() { return () => {} }
  onExit() { return () => {} }
  writeLine() {}
  kill() { this.alive = false }
}

class ExactUsageAdapter extends BaseAgentAdapter {
  id = 'claude-code'
  getCapabilities() { return { streaming: true, sessionResume: true, terminalAttach: false, customModelId: true, toolApproval: true, hotModelSwitch: false } }
  async checkHealth() { return { available: true } }
  async listModels() { return [] }
  async buildSpawnSpec() { return { command: 'claude', args: [], cwd: process.cwd() } }
  async createTransport() { return new DummyTransport() }
  async onSessionStarted() {}
  async dispatchPrompt(session, _input, runId) {
    this.reportContextUsageFromRecord(session, {
      input_tokens: 12000,
      cache_read_input_tokens: 140000,
      cache_creation_input_tokens: 8000,
      output_tokens: 1500,
    }, 200000)
    session.busy = false
    session.activeRunId = null
    session.emit({ type: 'turn_end', runId, finalText: 'done' })
  }
  async dispatchAbort() {}
  handleMessage() {}
  async probeRemote(host, args) {
    return this.runCliCommand(host, 'demo-cli', args, { env: { EXTRA: '1' } })
  }
}

class EstimatedUsageAdapter extends BaseAgentAdapter {
  id = 'agy'
  getCapabilities() { return { streaming: true, sessionResume: true, terminalAttach: false, customModelId: false, toolApproval: false, hotModelSwitch: false } }
  async checkHealth() { return { available: true } }
  async listModels() { return [] }
  async buildSpawnSpec() { return { command: 'agy', args: [], cwd: process.cwd() } }
  async createTransport() { return new DummyTransport() }
  async onSessionStarted() {}
  async dispatchPrompt(session, _input, runId) {
    session.emit({ type: 'text_delta', runId, delta: '这是一段回复内容，用于验证基类自动估算兜底。' })
    session.busy = false
    session.activeRunId = null
    session.emit({ type: 'turn_end', runId })
  }
  async dispatchAbort() {}
  handleMessage() {}
}

test('BaseAgentAdapter reports exact context usage and skips fallback estimation', async (t) => {
  const adapter = new ExactUsageAdapter()
  t.after(() => adapter.disposeAll())
  const events = []
  await adapter.sendMessage(
    {
      sessionKey: 's1',
      host: { id: 'local', kind: 'local', name: 'local' },
      botId: 'b1',
      cwd: process.cwd(),
      model: 'claude-sonnet-4',
      promptText: 'hello world',
    },
    (ev) => events.push(ev),
  )
  const usageEvents = events.filter((e) => e.type === 'context_usage')
  assert.equal(usageEvents.length, 1)
  assert.equal(usageEvents[0].usage.source, 'exact')
  assert.equal(usageEvents[0].usage.contextTokens, 160000)
  assert.equal(usageEvents[0].usage.contextWindow, 200000)
  assert.equal(usageEvents[0].usage.cacheReadTokens, 140000)

  const summary = summarizeContextUsage(usageEvents[0].usage)
  assert.equal(summary.tone, 'warn')
  assert.equal(summary.label, '160k (80%)')
  assert.match(summary.tooltip, /160k \/ 200k tokens/)
})

test('BaseAgentAdapter falls back to estimated context usage when adapter does not report exact usage', async (t) => {
  const adapter = new EstimatedUsageAdapter()
  t.after(() => adapter.disposeAll())
  const events = []
  await adapter.sendMessage(
    {
      sessionKey: 's2',
      host: { id: 'local', kind: 'local', name: 'local' },
      botId: 'b1',
      cwd: process.cwd(),
      model: 'official:gemini-4-neon',
      promptText: '请帮我排查这个问题并给出修复方案',
    },
    (ev) => events.push(ev),
  )
  const usageEvents = events.filter((e) => e.type === 'context_usage')
  assert.equal(usageEvents.length, 1)
  assert.equal(usageEvents[0].usage.source, 'estimated')
  assert.ok(usageEvents[0].usage.contextTokens > 0)
  assert.equal(usageEvents[0].usage.contextWindow, inferModelContextWindow('agy', 'official:gemini-4-neon'))
})

test('BaseAgentAdapter.runCliCommand injects remote host proxy and NO_PROXY exports', async (t) => {
  const executed = []
  const adapter = new ExactUsageAdapter({
    isConnected: () => true,
    async resolveRemotePath() { return '/usr/local/bin:/usr/bin' },
    async execCommand(hostId, command) {
      executed.push({ hostId, command })
      return { code: 0, stdout: 'ok\n', stderr: '' }
    },
  })
  t.after(() => adapter.disposeAll())

  const res = await adapter.probeRemote(
    { id: 'remote-1', kind: 'remote', agentProxyUrl: 'http://127.0.0.1:7890', remoteNoProxy: 'localhost,.corp' },
    ['--version'],
  )
  assert.equal(res.ok, true)
  assert.equal(res.stdout, 'ok\n')
  assert.equal(executed.length, 1)
  assert.match(executed[0].command, /export HTTP_PROXY=.*7890/)
  assert.match(executed[0].command, /export NO_PROXY=.*localhost,\.corp/)
  assert.match(executed[0].command, /export EXTRA=.*1/)
  assert.match(executed[0].command, /demo-cli.*--version/)
})
