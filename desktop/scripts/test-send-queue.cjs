// Run with: node scripts/test-send-queue.cjs
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { buildSync } = require('esbuild')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-queue-'))
const tick = () => new Promise((resolve) => setImmediate(resolve))

async function main() {
  buildSync({
    entryPoints: [path.join(__dirname, '../src/renderer/store/useWorkspaceStore.ts')],
    bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, 'store.cjs'),
    alias: { '@shared': path.resolve(__dirname, '../src/shared') },
  })
  const { useWorkspaceStore: store } = require(path.join(tmp, 'store.cjs'))
  let onEvent
  let fail = false
  let earlyEnd = false
  let count = 0
  const calls = []
  const streams = new Map()
  const snapshot = {
    projects: [{ id: 'p', botIds: ['bot'] }], activeProjectId: 'p', people: { bot: { id: 'bot' } },
    conversations: [{ id: 'c', kind: 'direct' }], messages: [], soul: {}, memory: {},
    directTabs: [{ id: 't1', botId: 'bot' }, { id: 't2', botId: 'bot' }], paneState: {},
  }
  global.window = { desktopApi: {
    storage: { getInfo: async () => ({}) }, proxy: { get: async () => ({}) },
    hosts: { list: async () => ({ hosts: [] }), onStatusChange: () => () => {} },
    chat: { checkHealth: async () => ({ available: false }),
      onAgentEvent: (cb) => { onEvent = cb; return () => {} }, abort: async () => {} },
    workspace: {
      load: async () => snapshot, onBotDocChanged: () => () => {}, onProjectMemoryChanged: () => () => {},
      sendMessage: async (input) => {
        calls.push(input)
        if (fail) throw new Error('network failed')
        const id = `a${++count}`
        const sessionKey = `local:p:${input.tabId}`
        const event = { hostId: 'local', conversationId: input.conversationId, tabId: input.tabId,
          botId: 'bot', messageId: id, sessionKey }
        streams.set(input.tabId, event)
        if (earlyEnd) {
          onEvent({ ...event, event: { type: 'text_delta', delta: 'early response' } })
          onEvent({ ...event, event: { type: 'turn_end', runId: id } })
        }
        return { userMessage: { id: `u${count}`, ...input, sender: 'me' },
          assistantMessages: [{ id, conversationId: input.conversationId, tabId: input.tabId, sender: 'bot', text: '' }],
          sessionKeys: { bot: sessionKey } }
      },
    },
  } }
  await store.getState().init()
  const enqueue = (text, tabId = 't1') => store.getState().enqueueMessage({ conversationId: 'c', projectId: 'p', tabId, text })
  const end = (tabId) => onEvent({ ...streams.get(tabId), event: { type: 'turn_end', runId: 'r' } })

  enqueue('first'); enqueue('second'); enqueue('third')
  await tick()
  assert.deepEqual(calls.map((c) => c.text), ['first'], 'busy target must queue subsequent sends')
  assert.equal(store.getState().sendQueue.length, 2)
  enqueue('parallel', 't2')
  await tick()
  assert.equal(calls.at(-1).text, 'parallel', 'split tabs must not block each other')
  await store.getState().abortStream('local:p:t1')
  assert.equal(calls.length, 2, 'abort request must wait for turn_end')
  end('t1'); await tick()
  assert.equal(calls.at(-1).text, 'second')
  const third = store.getState().sendQueue.find((q) => q.input.text === 'third')
  store.getState().cancelQueuedMessage(third.id)
  end('t1'); end('t2'); await tick()
  assert.equal(calls.length, 3, 'cancelled messages must never dispatch')

  fail = true
  enqueue('retry'); enqueue('after retry'); await tick()
  assert.equal(store.getState().sendQueue[0].status, 'error')
  assert.equal(calls.at(-1).text, 'retry', 'failed head must pause its queue')
  fail = false
  store.getState().retryQueuedMessage(store.getState().sendQueue[0].id)
  await tick(); end('t1'); await tick()
  assert.equal(calls.at(-1).text, 'after retry')
  end('t1'); await tick()

  earlyEnd = true
  enqueue('fast'); enqueue('also fast'); await tick(); await tick()
  assert.equal(store.getState().sendQueue.length, 0, 'early turn_end must not leave queue stuck')
  assert.equal(Object.keys(store.getState().activeStreams).length, 0)
  assert.equal(store.getState().messages.at(-1).text, 'early response')
  console.log('PASS: FIFO, parallel tabs, stop acknowledgement, cancellation, failure/retry, early IPC events')
}
main().catch((err) => { console.error(err); process.exitCode = 1 }).finally(() => fs.rmSync(tmp, { recursive: true, force: true }))
