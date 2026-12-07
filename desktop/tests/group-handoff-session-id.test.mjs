import assert from 'node:assert/strict'
import test from 'node:test'
import { groupHandoffTabId } from '../src/shared/types.ts'
import { matchGroupRouteCards } from '../src/shared/group-route-match.ts'
import { buildGroupToDirectHandoffPrompt } from '../src/main/router/group-handoff-prompt.ts'

test('group handoff sessions are unique per group message and Bot', () => {
  const first = groupHandoffTabId('group-1', 'message-1', 'bot-1')
  assert.equal(first, groupHandoffTabId('group-1', 'message-1', 'bot-1'))
  assert.notEqual(first, groupHandoffTabId('group-1', 'message-2', 'bot-1'))
  assert.notEqual(first, groupHandoffTabId('group-1', 'message-1', 'bot-2'))
  assert.notEqual(first, groupHandoffTabId('group-2', 'message-1', 'bot-1'))
})

test('group-to-direct handoff prompt includes prior items, artifacts, trigger, and group reply', () => {
  const prompt = buildGroupToDirectHandoffPrompt(
    {
      sourceGroupId: 'group-1',
      sourceGroupName: '研发群',
      scope: 'sinceLast',
      triggerText: '@开发 运行中保留动态波纹 框选跟着点选',
      triggerTime: '15:19',
      items: [
        { senderName: 'walker', time: '15:15', text: '把发光边框去掉' },
      ],
      artifacts: [
        {
          id: 'art-1',
          kind: 'file',
          title: 'theme.css',
          ref: 'desktop/src/renderer/styles/theme.css',
          summary: '样式文件',
          access: 'read-only',
          producerBotId: 'bot-dev',
        },
      ],
      replyMessageId: 'msg-reply-1',
      replyText: '已按要求移除流光边框，保留动态波纹图标。',
      replyTime: '15:19',
    },
    '开发',
    '再把间距调小一点',
  )

  assert.match(prompt, /\[群聊接续上下文 · 研发群\]/)
  assert.match(prompt, /## 上游产物引用/)
  assert.match(prompt, /theme\.css/)
  assert.match(prompt, /## 群聊前情记录/)
  assert.match(prompt, /把发光边框去掉/)
  assert.match(prompt, /## 群聊触发指令（15:19）/)
  assert.match(prompt, /## 你刚刚在群里的回复结果（15:19）/)
  assert.match(prompt, /已按要求移除流光边框，保留动态波纹图标。/)
  assert.match(prompt, /\[用户当前消息\]\n再把间距调小一点$/)
})

test('matchGroupRouteCards matches both exact sourceMessageId replies and legacy replies without sourceMessageId', () => {
  const visible = [
    {
      id: 'u-legacy',
      conversationId: 'g1',
      sender: 'me',
      text: '@开发 旧消息',
      time: '15:00',
      routes: [{ botId: 'bot-dev', name: '开发', engine: 'agy', model: 'm1' }],
    },
    {
      id: 'a-legacy',
      conversationId: 'g1',
      sender: 'bot-dev',
      text: '旧回复（无 sourceMessageId）',
      time: '15:01',
    },
    {
      id: 'u-new',
      conversationId: 'g1',
      sender: 'me',
      text: '@开发 新消息',
      time: '15:19',
      routes: [{ botId: 'bot-dev', name: '开发', engine: 'agy', model: 'm1' }],
    },
    {
      id: 'a-new-fail',
      conversationId: 'g1',
      sender: 'bot-dev',
      text: '第一次失败',
      time: '15:19',
      sourceMessageId: 'u-new',
    },
    {
      id: 'a-new-retry',
      conversationId: 'g1',
      sender: 'bot-dev',
      text: '重试成功',
      time: '15:20',
      sourceMessageId: 'u-new',
    },
  ]

  const { byReplyId, unmatchedBySourceId } = matchGroupRouteCards(visible)
  assert.equal(byReplyId.get('a-legacy')?.source.id, 'u-legacy')
  assert.equal(byReplyId.get('a-new-fail'), undefined)
  assert.equal(byReplyId.get('a-new-retry')?.source.id, 'u-new')
  assert.equal(unmatchedBySourceId.size, 0)
})
