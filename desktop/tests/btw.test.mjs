import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { loadTs } from './helpers/load-ts.mjs'

const { BotFileStore } = loadTs('../src/main/storage/file-store.ts')
const { LocalSqliteHostStore } = loadTs('../src/main/storage/host-store.ts')
const { ChatOrchestrator } = loadTs('../src/main/router/chat-orchestrator.ts')
const { ContextSnapshotService } = loadTs('../src/main/router/context-snapshot.ts')
const { AdapterRegistry } = loadTs('../src/main/adapters/registry.ts')
const host = { id: 'local', kind: 'local', status: 'connected' }
const scope = { storageHostId: 'local', execHost: host, projectId: 'p', botId: 'b', tabId: 'p:b:main' }
const history = Array.from({ length: 7 }, (_, i) => ({ id: `${i}`, sender: i % 2 ? 'me' : 'bot', time: '10:20', text: `历史#${i}` }))

function storage(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'botchat-btw-'))
  const fileStore = new BotFileStore(dir)
  const hostStore = new LocalSqliteHostStore(dir, fileStore)
  t.after(() => {
    hostStore.checkpointAndCloseAll()
    fileStore.closeAllWatchers()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return { fileStore, hostStore }
}

test('snapshot is lazy, complete, immutable, content-addressed and tab-scoped', async (t) => {
  const { fileStore } = storage(t)
  const service = new ContextSnapshotService(fileStore)
  const short = await service.prepare(scope, history.slice(1), '开发', '继续')
  assert.equal(short.historyPath, undefined)
  assert.equal(fs.existsSync(path.join(fileStore.getBotDir('local', 'b'), 'history')), false)
  const first = await service.prepare(scope, history, '开发', '继续')
  assert.ok(first.promptText.includes(first.historyPath))
  assert.doesNotMatch(first.promptText, /历史#0/)
  const content = fs.readFileSync(first.historyPath, 'utf8')
  for (const m of history) assert.ok(content.includes(m.text))
  if (process.platform !== 'win32') assert.equal(fs.statSync(first.historyPath).mode & 0o777, 0o400)
  const second = await service.prepare(scope, history, '开发', '为什么', { btw: true, partial: '未完成' })
  assert.equal(first.historyPath, second.historyPath)
  assert.match(second.promptText, /未完成/)
  assert.doesNotMatch(content, /未完成|为什么/)
  const edited = await service.prepare(scope, [{ ...history[0], text: '修订' }, ...history.slice(1)], '开发', '继续')
  assert.notEqual(edited.historyPath, first.historyPath)
  assert.equal(fs.readFileSync(first.historyPath, 'utf8'), content)
  const other = await service.prepare({ ...scope, tabId: 'other' }, history, '开发', '继续')
  assert.notEqual(first.historyPath, other.historyPath)
  await service.remove(scope)
  assert.equal(fs.existsSync(first.historyPath), false)
  assert.equal(fs.existsSync(other.historyPath), true)
})

test('remote snapshots coalesce concurrent uploads; failures leave six usable messages', async (t) => {
  const { fileStore } = storage(t)
  const remote = { ...scope, execHost: { id: 'remote', kind: 'remote' } }
  const uploaded = []
  const ssh = {
    resolveRemoteHome: async () => '/home/test',
    publishHistorySnapshot: async (...args) => { uploaded.push(args) },
  }
  const service = new ContextSnapshotService(fileStore, ssh)
  const [a, b] = await Promise.all(['问题一', '问题二'].map((q) => service.prepare(remote, history, '开发', q, { btw: true })))
  assert.equal(uploaded.length, 1)
  assert.equal(a.historyPath, b.historyPath)
  assert.match(a.historyPath, /^\/home\/test\/.bot_chat_remote\/bots\/b\/history\//)
  assert.match(uploaded[0][2], /历史#0/)
  ssh.publishHistorySnapshot = async () => { throw new Error('offline') }
  const fallback = await service.prepare(remote, history, '开发', '能继续吗？')
  assert.equal(fallback.historyPath, undefined)
  assert.match(fallback.promptText, /快照暂不可用/)
  for (const m of history.slice(1)) assert.ok(fallback.promptText.includes(m.text))
})

test('concurrent BTW requests never queue, overwrite the main session, persist, or stop each other', async (t) => {
  const { fileStore, hostStore } = storage(t)
  const { project } = await hostStore.createProject(host, { name: 'Project', rootPath: '/project', botIds: [] })
  const { bot, conversation, defaultTab } = await hostStore.createBot(host, {
    name: '开发', role: '开发', engine: 'pi', model: 'model-a', projectId: project.id,
  })
  const tabId = defaultTab.id
  const target = { conversationId: conversation.id, tabId, projectId: project.id }
  for (const m of history) await hostStore.sendMessage(host, { ...target, text: m.text })
  const events = [], calls = [], disposed = [], replies = []
  const adapter = {
    getSessionRouteKey: () => '',
    sendMessage: async (message, emit) => {
      calls.push({ message, emit })
      emit({ type: 'session_ready', externalSessionId: message.readOnlyQuestion ? 'ephemeral' : 'main.jsonl' })
      emit({ type: 'text_delta', delta: message.readOnlyQuestion ? '回答' : '正在分析' })
    },
    disposeSession: async (key) => { disposed.push(key) },
    replyInteraction: async (...args) => { replies.push(args) },
  }
  const orch = new ChatOrchestrator({ hostStore, fileStore, registry: { get: () => adapter, require: () => adapter },
    resolveHost: () => host, emitScoped: (e) => events.push(e) })
  const main = await orch.runDirectTurn({ host, ...target, botId: bot.id, userText: '主任务' })
  t.after(() => orch.btw.stopTab(tabId))
  const waitFor = async (n) => {
    for (let i = 0; i < 250 && calls.length < n; i++) await delay(5)
    assert.equal(calls.length, n)
  }
  await waitFor(1)
  const deltas = []
  const ask = (requestId) => orch.btw.ask(host, { tabId, question: `临时问题${requestId}`, requestId }, (d) => deltas.push(d))
  const first = ask('one')
  await waitFor(2)
  const second = ask('two')
  await waitFor(3)
  const [primary, one, two] = calls
  assert.equal(new Set(calls.map((c) => c.message.sessionKey)).size, 3)
  assert.equal(one.message.externalSessionId, undefined)
  assert.equal(one.message.readOnlyQuestion, true)
  assert.equal(one.message.model, 'model-a')
  assert.equal(one.message.cwd, '/project')
  assert.equal(one.message.historyPath, primary.message.historyPath)
  assert.match(one.message.promptText, /正在分析/)
  assert.doesNotMatch(two.message.promptText, /临时问题one/)
  assert.doesNotMatch(fs.readFileSync(one.message.historyPath, 'utf8'), /临时问题|正在分析/)
  one.emit({ type: 'interaction_request', requestId: 'approval' })
  assert.equal(replies[0][1].cancelled, true)
  orch.btw.stop('one')
  assert.equal((await first).stopped, true)
  one.emit({ type: 'text_delta', delta: 'late' })
  assert.equal(two.message.signal.aborted, false)
  two.emit({ type: 'text_delta', delta: '完成' })
  two.emit({ type: 'turn_end' })
  assert.equal((await second).text, '回答完成')
  assert.deepEqual(deltas, ['回答', '回答', '完成'])
  assert.deepEqual(disposed, [one.message.sessionKey, two.message.sessionKey])
  assert.ok(events.every((e) => e.sessionKey === main.sessionKey))
  assert.match((await hostStore.getDirectTab(host, tabId)).externalSessionId, /main.jsonl/)
  assert.equal(primary.message.signal.aborted, false)
  primary.emit({ type: 'turn_end' })
  const saved = await hostStore.getDirectTabMessages(host, conversation.id, tabId, tabId)
  assert.equal(saved.length, history.length + 1)
  assert.equal(saved.at(-1).text, '正在分析')
  const early = ask('early')
  orch.btw.stop('early')
  assert.equal((await early).stopped, true)
  await delay(10)
  assert.equal(calls.length, 3)
})

test('BTW spawn flags restrict tools even when the main bot is configured to allow all', async (t) => {
  const registry = new AdapterRegistry()
  t.after(() => registry.disposeAll())
  const spec = async (id) => (await registry.require(id).buildSpawnSpec({
    host: { kind: 'remote', id: 'remote' }, sessionKey: `btw:${id}`, cwd: '/work', botId: 'dev',
    readOnlyQuestion: true, toolPolicy: { mode: 'allow-all', allowTools: [], denyTools: [] },
  })).args
  const pi = await spec('pi')
  assert.ok(pi.includes('--no-session') && pi.includes('--no-mcp') && pi.includes('--no-extensions'))
  assert.equal(pi[pi.indexOf('--tools') + 1], 'read,grep,find,ls')
  const claude = await spec('claude-code')
  assert.ok(claude.includes('--no-session-persistence') && !claude.includes('--dangerously-skip-permissions'))
  assert.equal(claude[claude.indexOf('--tools') + 1], 'Read,Grep,Glob')
  assert.ok((await spec('codex')).includes('mcp_servers={}'))
  const agy = await spec('agy')
  assert.ok(agy.includes('--sandbox') && !agy.includes('--dangerously-skip-permissions'))
  const gemini = await spec('gemini')
  assert.equal(gemini[gemini.indexOf('--approval-mode') + 1], 'plan')
})
