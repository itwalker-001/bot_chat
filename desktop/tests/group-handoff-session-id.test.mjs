import assert from 'node:assert/strict'
import test from 'node:test'
import { groupHandoffTabId } from '../src/shared/types.ts'

test('group handoff sessions are unique per group message and Bot', () => {
  const first = groupHandoffTabId('group-1', 'message-1', 'bot-1')
  assert.equal(first, groupHandoffTabId('group-1', 'message-1', 'bot-1'))
  assert.notEqual(first, groupHandoffTabId('group-1', 'message-2', 'bot-1'))
  assert.notEqual(first, groupHandoffTabId('group-1', 'message-1', 'bot-2'))
  assert.notEqual(first, groupHandoffTabId('group-2', 'message-1', 'bot-1'))
})
