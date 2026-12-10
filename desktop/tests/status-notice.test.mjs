import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')

function loadTs(relPath) {
  const { outputFiles } = buildSync({
    entryPoints: [fileURLToPath(new URL(relPath, import.meta.url))],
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

const { describeAbnormalAcpStopReason } = loadTs('../src/main/adapters/acp-helpers.ts')
const { AgyAdapter } = loadTs('../src/main/adapters/agy-adapter.ts')
const { GeminiAdapter } = loadTs('../src/main/adapters/gemini-adapter.ts')
const { BotFileStore } = loadTs('../src/main/storage/file-store.ts')
const { LocalSqliteHostStore } = loadTs('../src/main/storage/host-store.ts')
const { ChatOrchestrator } = loadTs('../src/main/router/chat-orchestrator.ts')

function makeMockSession(sessionKey = 'local:dev', cwd = '/workspace') {
  const written = []
  const events = []
  const session = {
    sessionKey,
    hostId: 'local',
    botId: 'dev',
    cwd,
    policySignature: '',
    activeRunId: 'run-1',
    busy: true,
    lastUsedAt: Date.now(),
    pendingRequests: new Map(),
    stderrTail: [],
    transport: {
      isAlive: () => true,
      writeLine: (line) => written.push(JSON.parse(line)),
      kill: () => {},
      onLine: () => {},
      onStderr: () => {},
      onExit: () => {},
    },
    emit: (ev) => events.push(ev),
  }
  return { session, written, events }
}

function makeAcpState(sessionId = 'sess-1') {
  return {
    sessionId,
    supportsSystemPromptAppend: false,
    systemInjected: true,
    nextRpcId: 100,
    pendingClientRpc: new Map(),
  }
}

class TestAgyAdapter extends AgyAdapter {
  feed(session, obj) {
    this.handleProtocolLine(session, JSON.stringify(obj))
  }
  prompt(session, input, runId) {
    return this.dispatchPrompt(session, input, runId)
  }
}

class TestGeminiAdapter extends GeminiAdapter {
  feed(session, obj) {
    this.handleProtocolLine(session, JSON.stringify(obj))
  }
  prompt(session, input, runId) {
    return this.dispatchPrompt(session, input, runId)
  }
}

/** 驱动一次 ACP 轮次，并按给定的 stopReason 结束，返回本轮发出的事件。 */
async function runAcpTurn(adapter, stopReason) {
  const { session, written, events } = makeMockSession()
  adapter.acpStates.set(session.sessionKey, makeAcpState())
  await adapter.prompt(session, { promptText: 'hi' }, 'run-1')
  const promptReq = written.find((m) => m.method === 'session/prompt')
  assert.ok(promptReq, 'expected session/prompt request')
  adapter.feed(session, { jsonrpc: '2.0', id: promptReq.id, result: { stopReason } })
  await new Promise((r) => setImmediate(r))
  return { events, session }
}

test('describeAbnormalAcpStopReason treats normal endings as silent', () => {
  assert.equal(describeAbnormalAcpStopReason(''), undefined)
  assert.equal(describeAbnormalAcpStopReason('end_turn'), undefined)
  // cancelled 由 turn_end 的 aborted 表达，不再重复提示
  assert.equal(describeAbnormalAcpStopReason('cancelled'), undefined)
  assert.equal(describeAbnormalAcpStopReason(undefined), undefined)
  assert.equal(describeAbnormalAcpStopReason(null), undefined)
})

test('describeAbnormalAcpStopReason explains truncation and unknown reasons', () => {
  assert.match(describeAbnormalAcpStopReason('max_tokens'), /截断/)
  assert.match(describeAbnormalAcpStopReason('max_tokens'), /stopReason: max_tokens/)
  assert.match(describeAbnormalAcpStopReason('refusal'), /拒绝/)
  assert.match(describeAbnormalAcpStopReason('max_turn_requests'), /工具调用次数/)
  // 未登记的新取值也要提示，并带出原始值
  assert.match(describeAbnormalAcpStopReason('some_new_reason'), /非正常原因/)
  assert.match(describeAbnormalAcpStopReason('some_new_reason'), /some_new_reason/)
})

test('Agy ACP turn emits a status notice when the reply is truncated', async () => {
  const adapter = new TestAgyAdapter()
  try {
    const { events } = await runAcpTurn(adapter, 'max_tokens')
    const notice = events.find((e) => e.type === 'status_notice')
    assert.ok(notice, 'expected status_notice for max_tokens')
    assert.match(notice.text, /截断/)
    const turnEnd = events.find((e) => e.type === 'turn_end')
    assert.equal(turnEnd?.aborted, false)
  } finally {
    await adapter.disposeAll()
  }
})

test('Agy ACP turn stays silent on a normal finish', async () => {
  const adapter = new TestAgyAdapter()
  try {
    const { events } = await runAcpTurn(adapter, 'end_turn')
    assert.equal(events.some((e) => e.type === 'status_notice'), false)
    assert.equal(events.find((e) => e.type === 'turn_end')?.aborted, false)
  } finally {
    await adapter.disposeAll()
  }
})

test('Gemini ACP turn emits a status notice when the reply is truncated', async () => {
  const adapter = new TestGeminiAdapter()
  try {
    const { events } = await runAcpTurn(adapter, 'max_tokens')
    assert.ok(events.some((e) => e.type === 'status_notice' && /截断/.test(e.text)))
  } finally {
    await adapter.disposeAll()
  }
})

test('status_notice becomes an execution step instead of reply text', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-status-notice-'))
  const fileStore = new BotFileStore(dir)
  const store = new LocalSqliteHostStore(dir, fileStore)
  const host = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }
  const NOTICE = '回复达到模型输出上限，内容可能被截断（stopReason: max_tokens）'

  try {
    const proj = await store.createProject(host, { name: 'NoticeProj', hostId: 'local', botIds: [] })
    const botRes = await store.createBot(host, {
      name: '开发',
      role: '开发维护项目代码',
      color: 'blue',
      engine: 'pi',
      model: 'test-model',
      projectId: proj.project.id,
    })

    const adapter = {
      id: 'pi',
      getSessionRouteKey: () => 'official',
      sendMessage: async (_input, onEvent) => {
        onEvent({ type: 'status_notice', runId: 'r1', text: NOTICE })
        onEvent({ type: 'text_delta', runId: 'r1', delta: '这是正常回复内容' })
        onEvent({ type: 'turn_end', runId: 'r1' })
      },
    }
    const emitted = []
    const orchestrator = new ChatOrchestrator({
      hostStore: store,
      fileStore,
      registry: { get: () => adapter, require: () => adapter },
      emitScoped: (ev) => emitted.push(ev),
      resolveHost: () => host,
    })

    const convId = botRes.conversation.id
    const tabId = botRes.defaultTab.id
    const userMsg = await store.sendMessage(host, {
      conversationId: convId,
      projectId: proj.project.id,
      tabId,
      text: '跑一下',
    })
    await orchestrator.runDirectTurn({
      host,
      conversationId: convId,
      projectId: proj.project.id,
      botId: botRes.bot.id,
      tabId,
      userMessageId: userMsg.id,
      userText: userMsg.text,
    })

    const deadline = Date.now() + 3000
    while (!emitted.some(({ event }) => event.type === 'turn_end' && event.runId === 'r1')) {
      assert.ok(Date.now() < deadline, 'Timed out waiting for turn_end')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }

    // 提示以「执行步骤」的形式发到渲染层，并带上 notice 状态
    const noticeEnd = emitted.find(({ event }) => event.type === 'tool_end' && event.status === 'notice')
    assert.ok(noticeEnd, 'expected a tool_end event carrying status=notice')
    assert.equal(noticeEnd.event.output, NOTICE)

    const history = await store.getDirectTabMessages(host, convId, tabId, tabId)
    const reply = history.find((m) => m.sender === botRes.bot.id)
    assert.ok(reply, 'expected an assistant reply')

    // 关键要求：提示不进回复正文，只出现在执行过程里
    assert.equal(reply.text.includes('截断'), false)
    assert.equal(reply.text.includes('stopReason'), false)
    assert.match(reply.text, /这是正常回复内容/)
    const noticeStep = (reply.tools ?? []).find((t) => t.status === 'notice')
    assert.ok(noticeStep, 'expected a notice step persisted on the message')
    assert.equal(noticeStep.name, '提示')
    assert.match(noticeStep.output, /截断/)
  } finally {
    store.checkpointAndCloseAll()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
