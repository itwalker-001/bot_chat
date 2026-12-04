import assert from 'node:assert/strict'
import test from 'node:test'
import { canWriteAssistantMemory, memoryWriteScope } from '../src/main/router/memory-write-scope.ts'

test('only explicit, unambiguous markers in the current user message authorize writes', () => {
  assert.equal(memoryWriteScope('@个人记忆 记住我的习惯'), 'bot')
  assert.equal(memoryWriteScope('@项目记忆，请记住这条', 'project-1'), 'project')
  assert.equal(memoryWriteScope('@项目记忆库 请记住这条', 'project-1'), undefined)
  assert.equal(memoryWriteScope('这个诊断存入记忆', 'project-1'), undefined)
  assert.equal(memoryWriteScope('@项目记忆，请记住这条'), undefined)
  assert.equal(memoryWriteScope('@个人记忆 和 @项目记忆', 'project-1'), undefined)
  assert.equal(memoryWriteScope('@群助手 记住这条', 'project-1'), undefined)
})

test('model-declared scope cannot override user authorization for any Bot', () => {
  for (const botId of ['ga-1', 'dev-1']) {
    assert.equal(canWriteAssistantMemory(botId, 'project'), false)
    assert.equal(canWriteAssistantMemory(botId, 'bot'), false)
    assert.equal(canWriteAssistantMemory(botId, 'project', 'bot'), false)
    assert.equal(canWriteAssistantMemory(botId, 'bot', 'project'), false)
    assert.equal(canWriteAssistantMemory(botId, 'project', 'project'), true)
    assert.equal(canWriteAssistantMemory(botId, 'bot', 'bot'), true)
  }
})
