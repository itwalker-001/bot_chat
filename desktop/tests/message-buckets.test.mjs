import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTs } from './helpers/load-ts.mjs'

const {
  appendMessagesToBuckets,
  applyStreamBatchToBuckets,
  buildMessageBucketState,
  hasMessageInBuckets,
  mergeRestoredMessagesToBucket,
  prependOlderMessagesToBucket,
  removeArtifactFromBuckets,
  removeBotFromBuckets,
  removeGroupBucket,
  removeMessagesFromBuckets,
  removeTabBucket,
  updateMessageInBuckets,
} = loadTs('../src/renderer/store/message-buckets.ts', { baseUrl: import.meta.url })

const { defaultTabId, messageBucketKey } = loadTs('../src/shared/types.ts', { baseUrl: import.meta.url })

test('buildMessageBucketState buckets group, direct tab, and legacy null-tab direct messages', () => {
  const conversations = [
    { id: 'grp-1', projectId: 'p1', kind: 'group', name: '群1', subtitle: '', members: ['me', 'bot-a'] },
    { id: 'p1::bot-a', projectId: 'p1', kind: 'direct', name: 'Bot A', subtitle: '', members: ['me', 'bot-a'] },
  ]
  const defTid = defaultTabId('bot-a', 'p1')
  const messages = [
    { id: 'm1', conversationId: 'grp-1', sender: 'me', text: 'hello group', time: '10:00' },
    { id: 'm2', conversationId: 'p1::bot-a', sender: 'me', text: 'legacy direct', time: '10:01' },
    { id: 'm3', conversationId: 'p1::bot-a', tabId: defTid, sender: 'bot-a', text: 'reply in default', time: '10:02' },
    { id: 'm4', conversationId: 'p1::bot-a', tabId: 'tab-2', sender: 'me', text: 'second tab', time: '10:03' },
  ]

  const state = buildMessageBucketState(messages, conversations)
  assert.equal(state.messagesByBucket['grp-1'].length, 1)
  assert.deepEqual(
    state.messagesByBucket[messageBucketKey('p1::bot-a', defTid)].map((m) => m.id),
    ['m2', 'm3'],
  )
  assert.deepEqual(
    state.messagesByBucket[messageBucketKey('p1::bot-a', 'tab-2')].map((m) => m.id),
    ['m4'],
  )
  assert.equal(state.messageBucketById.m2, messageBucketKey('p1::bot-a', defTid))
  assert.equal(state.lastMessageSummaryByConv['grp-1'].preview?.id, 'm1')
  assert.equal(state.lastMessageSummaryByConv['p1::bot-a'].preview?.id, 'm4')
})

test('applyStreamBatchToBuckets updates only the targeted bucket and preserves sibling references', () => {
  const conversations = [
    { id: 'grp-1', projectId: 'p1', kind: 'group', name: '群1', subtitle: '', members: ['me', 'bot-a'] },
    { id: 'p1::bot-a', projectId: 'p1', kind: 'direct', name: 'Bot A', subtitle: '', members: ['me', 'bot-a'] },
  ]
  const initial = buildMessageBucketState(
    [
      { id: 'g1', conversationId: 'grp-1', sender: 'bot-a', text: 'group msg', time: '10:00' },
      {
        id: 'd1',
        conversationId: 'p1::bot-a',
        tabId: 'tab-1',
        sender: 'bot-a',
        text: 'Hel',
        time: '10:01',
        streaming: true,
        tools: [{ id: 'tool-1', name: 'read', target: 'a.ts', status: 'running', output: '' }],
      },
      { id: 'd2', conversationId: 'p1::bot-a', tabId: 'tab-2', sender: 'me', text: 'other pane', time: '10:02' },
    ],
    conversations,
  )

  const { next, changed } = applyStreamBatchToBuckets(
    initial,
    [{ messageId: 'd1', delta: 'lo!' }],
    [{ messageId: 'd1', toolId: 'tool-1', output: 'ok' }],
  )

  assert.equal(changed, true)
  // Targeted bucket updated
  assert.notEqual(next.messagesByBucket['tab:tab-1'], initial.messagesByBucket['tab:tab-1'])
  assert.equal(next.messagesByBucket['tab:tab-1'][0].text, 'Hello!')
  assert.equal(next.messagesByBucket['tab:tab-1'][0].tools[0].output, 'ok')
  // Unrelated buckets keep identical array references
  assert.strictEqual(next.messagesByBucket['grp-1'], initial.messagesByBucket['grp-1'])
  assert.strictEqual(next.messagesByBucket['tab:tab-2'], initial.messagesByBucket['tab:tab-2'])
  // Sidebar summary reference untouched during streaming deltas
  assert.strictEqual(next.lastMessageSummaryByConv, initial.lastMessageSummaryByConv)
})

test('pagination, restore, update, and removal keep bucket index consistent', () => {
  const conversations = [
    { id: 'grp-1', projectId: 'p1', kind: 'group', name: '群1', subtitle: '', members: ['me', 'bot-a'] },
  ]
  let state = buildMessageBucketState(
    [
      {
        id: 'm2',
        conversationId: 'grp-1',
        sender: 'bot-a',
        text: 'latest',
        time: '10:05',
        artifacts: [{ id: 'art-1', kind: 'file', title: 'a', ref: 'a.md', summary: '', access: 'read-only', producerBotId: 'bot-a' }],
      },
    ],
    conversations,
  )

  const prep = prependOlderMessagesToBucket(state, 'grp-1', [
    { id: 'm1', conversationId: 'grp-1', sender: 'me', text: 'older', time: '10:00' },
    { id: 'm2', conversationId: 'grp-1', sender: 'bot-a', text: 'dup', time: '10:05' },
  ])
  assert.equal(prep.addedCount, 1)
  state = prep.next
  assert.deepEqual(state.messagesByBucket['grp-1'].map((m) => m.id), ['m1', 'm2'])
  assert.equal(hasMessageInBuckets(state, 'm1'), true)

  state = updateMessageInBuckets(state, 'm2', (m) => ({ ...m, text: 'finalized', streaming: false }), {
    refreshSummary: true,
  })
  assert.equal(state.lastMessageSummaryByConv['grp-1'].preview?.text, 'finalized')

  state = removeArtifactFromBuckets(state, 'art-1')
  assert.deepEqual(state.messagesByBucket['grp-1'][1].artifacts, [])

  state = appendMessagesToBuckets(
    state,
    [{ id: 't1', conversationId: 'p1::bot-a', tabId: 'tab-9', sender: 'me', text: 'hi', time: '10:06' }],
    conversations,
  )
  state = mergeRestoredMessagesToBucket(state, 'tab:tab-9', [
    { id: 't1', conversationId: 'p1::bot-a', tabId: 'tab-9', sender: 'me', text: 'hi', time: '10:06' },
    { id: 't2', conversationId: 'p1::bot-a', tabId: 'tab-9', sender: 'bot-a', text: 'restored', time: '10:07' },
  ])
  assert.deepEqual(state.messagesByBucket['tab:tab-9'].map((m) => m.id), ['t1', 't2'])

  state = removeTabBucket(state, 'tab-9')
  assert.equal(state.messagesByBucket['tab:tab-9'], undefined)
  assert.equal(hasMessageInBuckets(state, 't1'), false)

  state = removeBotFromBuckets(state, 'bot-a', () => false)
  assert.deepEqual(state.messagesByBucket['grp-1'].map((m) => m.id), ['m1'])

  state = removeGroupBucket(state, 'grp-1')
  assert.equal(state.messagesByBucket['grp-1'], undefined)
  assert.equal(state.lastMessageSummaryByConv['grp-1'], undefined)
})

test('removeMessagesFromBuckets cleanly removes optimistic placeholders before appending real messages', () => {
  const conversations = [
    { id: 'p1::bot-a', projectId: 'p1', kind: 'direct', name: 'Bot A', subtitle: '', members: ['me', 'bot-a'] },
  ]
  let state = buildMessageBucketState(
    [{ id: 'm0', conversationId: 'p1::bot-a', tabId: 'tab-1', sender: 'me', text: 'earlier', time: '09:59' }],
    conversations,
  )
  state = appendMessagesToBuckets(
    state,
    [
      { id: 'opt-u1', conversationId: 'p1::bot-a', tabId: 'tab-1', sender: 'me', text: 'photo + text', time: '10:00' },
      { id: 'opt-b1', conversationId: 'p1::bot-a', tabId: 'tab-1', sender: 'bot-a', text: '', time: '10:00', streaming: true },
    ],
    conversations,
  )
  assert.deepEqual(state.messagesByBucket['tab:tab-1'].map((m) => m.id), ['m0', 'opt-u1', 'opt-b1'])

  // Replace with persisted messages
  state = appendMessagesToBuckets(
    removeMessagesFromBuckets(state, ['opt-u1', 'opt-b1']),
    [
      { id: 'real-u1', conversationId: 'p1::bot-a', tabId: 'tab-1', sender: 'me', text: 'photo + text', time: '10:00' },
      { id: 'real-b1', conversationId: 'p1::bot-a', tabId: 'tab-1', sender: 'bot-a', text: '', time: '10:00', streaming: true },
    ],
    conversations,
  )
  assert.deepEqual(state.messagesByBucket['tab:tab-1'].map((m) => m.id), ['m0', 'real-u1', 'real-b1'])
  assert.equal(hasMessageInBuckets(state, 'opt-u1'), false)
  assert.equal(hasMessageInBuckets(state, 'opt-b1'), false)
  assert.equal(hasMessageInBuckets(state, 'real-u1'), true)
})
