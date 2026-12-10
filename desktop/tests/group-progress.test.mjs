import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTs } from './helpers/load-ts.mjs'

const { selectGroupDirectProgress } = loadTs('../src/main/router/group-progress.ts')
const { formatGroupHandoffPrompt } = loadTs('../src/main/router/prompt-assembly.ts')

const tabById = new Map([
  ['tab-private', { title: 'AI 聊天' }],
  ['tab-this-group', { title: '群接续 · BotChat', handoffGroupId: 'group-1' }],
  ['tab-other-group', { title: '群接续 · 另一个群', handoffGroupId: 'group-2' }],
])

function select(messages, overrides = {}) {
  return selectGroupDirectProgress({
    messages,
    botId: 'bot-dev',
    botName: '开发',
    groupId: 'group-1',
    tabById,
    limit: 4,
    ...overrides,
  })
}

test('private user messages never enter the group handoff', () => {
  const { items, skippedUserAuthored } = select([
    { sender: 'me', text: '一起做了吧', time: '14:04', tabId: 'tab-private' },
    { sender: 'bot-dev', text: '已替换两枚图标', time: '14:05', tabId: 'tab-private' },
    { sender: 'bot-other', text: '别的 Bot 的私聊内容', time: '14:06', tabId: 'tab-private' },
  ])

  assert.deepEqual(items.map((i) => i.text), ['已替换两枚图标'])
  assert.equal(skippedUserAuthored, 2)
  assert.ok(!JSON.stringify(items).includes('一起做了吧'))
})

test('tabs handed off from another group are excluded', () => {
  const { items, skippedForeignGroup } = select([
    { sender: 'bot-dev', text: '另一个群的接续内容', time: '14:01', tabId: 'tab-other-group' },
    { sender: 'bot-dev', text: '本群接续内容', time: '14:02', tabId: 'tab-this-group' },
    { sender: 'bot-dev', text: '私聊内容', time: '14:03', tabId: 'tab-private' },
  ])

  assert.deepEqual(items.map((i) => i.text), ['本群接续内容', '私聊内容'])
  assert.equal(skippedForeignGroup, 1)
})

test('progress text is compacted, truncated and keeps the latest window in order', () => {
  const long = `第一段   说明\n\n${'很长的过程描述'.repeat(80)}`
  const { items } = select([
    { sender: 'bot-dev', text: '最早的一条', time: '10:00' },
    { sender: 'bot-dev', text: '第二条', time: '10:01' },
    { sender: 'bot-dev', text: '   ', time: '10:02' },
    { sender: 'bot-dev', text: '第三条', time: '10:03' },
    { sender: 'bot-dev', text: long, time: '10:04' },
    { sender: 'bot-dev', text: '最新一条', time: '10:05' },
  ], { limit: 3 })

  assert.equal(items.length, 3)
  assert.deepEqual(items.map((i) => i.time), ['10:03', '10:04', '10:05'])
  assert.ok(items[1].text.length <= 320)
  assert.ok(!items[1].text.includes('\n'))
  assert.ok(!items[1].text.includes('  '))
  assert.equal(items[2].text, '最新一条')
})

test('degenerate limits never leak a full window', () => {
  const messages = [
    { sender: 'bot-dev', text: '一条进展', time: '10:00' },
    { sender: 'me', text: '私聊发言', time: '10:01' },
  ]

  assert.deepEqual(select(messages, { limit: 0 }).items, [])
  assert.deepEqual(select(messages, { limit: -3 }).items, [])
  assert.deepEqual(select(messages, { limit: 10 }).items.map((i) => i.text), ['一条进展'])
  assert.equal(select(messages, { maxChars: -1 }).items[0].text, '一条进展')
  assert.equal(select(messages, { maxChars: 2 }).items[0].text, '一条')
})

test('group handoff prompt forbids quoting private progress verbatim', () => {
  const prompt = formatGroupHandoffPrompt(
    'BotChat 项目群',
    { botId: 'bot-dev', name: '开发', engine: 'claude', model: 'sonnet' },
    '@开发 仅做图标的',
    [
      { senderName: '开发', time: '13:57', tabTitle: 'AI 聊天', text: '我先确认 registry 里的两个适配器' },
    ],
  )

  assert.match(prompt, /## 你刚刚在私聊中的最新进展/)
  assert.match(prompt, /我先确认 registry 里的两个适配器/)
  assert.match(prompt, /不得逐字引用或复述私聊/)
  assert.match(prompt, /## 当前触发指令\n@开发 仅做图标的$/)
})
