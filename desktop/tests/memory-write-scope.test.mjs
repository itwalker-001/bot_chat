import assert from 'node:assert/strict'
import test from 'node:test'
import { canWriteAssistantMemory, groupAssistantWriteScope } from '../src/main/router/memory-write-scope.ts'

test('group assistant writes project memory only in its project group', () => {
  const allowed = groupAssistantWriteScope('group', '@群助手 记住这条', 'project-1')
  assert.equal(allowed, 'project')
  assert.equal(canWriteAssistantMemory('ga-1', 'project', allowed), true)
  assert.equal(canWriteAssistantMemory('ga-1', 'bot', allowed), false)
  assert.equal(groupAssistantWriteScope('group', '记住这条'), undefined)
  assert.equal(canWriteAssistantMemory('ga-1', 'project'), false)
})

test('private chat defaults to bot memory and only an exact marker switches scope', () => {
  const defaultScope = groupAssistantWriteScope('direct', '记住我的习惯', 'project-1')
  assert.equal(defaultScope, 'bot')
  assert.equal(canWriteAssistantMemory('ga-1', 'project', defaultScope), false)
  assert.equal(groupAssistantWriteScope('direct', '@项目记忆，请记住这条', 'project-1'), 'project')
  assert.equal(groupAssistantWriteScope('direct', '@项目记忆库 请记住这条', 'project-1'), 'bot')
  assert.equal(groupAssistantWriteScope('direct', '@项目记忆，请记住这条'), undefined)
  assert.equal(canWriteAssistantMemory('ga-1', 'bot', 'project'), false)
  assert.equal(canWriteAssistantMemory('ga-1', 'project', 'project'), true)
})

test('other bots retain their existing scope behavior', () => {
  assert.equal(canWriteAssistantMemory('dev-1', 'bot'), true)
  assert.equal(canWriteAssistantMemory('dev-1', 'project'), true)
})
