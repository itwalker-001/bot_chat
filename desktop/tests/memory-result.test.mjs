import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire, Module } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { canWriteAssistantMemory } from '../src/main/router/memory-write-scope.ts'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const sourcePath = fileURLToPath(new URL('../src/main/router/chat-orchestrator.ts', import.meta.url))
const mod = new Module(sourcePath)
mod.filename = sourcePath
mod.paths = Module._nodeModulePaths(path.dirname(sourcePath))
const originalRequire = mod.require.bind(mod)
mod.require = (id) => {
  if (id === '../../shared/types') return {}
  if (id === '../../shared/interactions') return {}
  if (id === './bot-runtime-prompt') return {}
  if (id === './memory-write-scope') return { canWriteAssistantMemory }
  if (id === './group-route-model') return { resolveGroupRouteModel: () => ({}) }
  return originalRequire(id)
}
mod._compile(ts.transpileModule(readFileSync(sourcePath, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText, sourcePath)
const { ChatOrchestrator } = mod.exports

async function finishMemoryReply({ allowedScope = 'project', failWrite = false, botId = 'ga-1', reply = '<bot_chat_wiki_page scope="project" file="MEMORY.md"># Updated index</bot_chat_wiki_page>' } = {}) {
  const events = []
  const saved = []
  const messages = []
  let finish
  const completed = new Promise((resolve) => { finish = resolve })
  const host = { id: 'local', kind: 'local' }
  const orchestrator = new ChatOrchestrator({
    hostStore: { updateAssistantMessage: async (_host, _id, message) => { messages.push(message) } },
    fileStore: {
      writeMemoryPage: (...args) => {
        if (failWrite) throw new Error('disk full')
        saved.push(args)
      },
      writeLegacyMemory: (...args) => { saved.push(args) },
      readProjectMemory: () => '',
      readDoc: () => '',
    },
    registry: { require: () => ({ sendMessage: async (_input, emit) => {
      emit({ type: 'text_delta', runId: 'run', delta: reply })
      emit({ type: 'turn_end', runId: 'run' })
    } }) },
    emitScoped: (event) => {
      events.push(event)
      if (event.event.type === 'turn_end') finish()
    },
    resolveHost: () => host,
  })
  orchestrator.launchTurn({
    storageHost: host, execHost: host, projectId: 'project-1', conversationId: 'direct',
    botId, assistantWriteScope: allowedScope, engineId: 'pi', model: 'test',
    cwd: '/tmp', promptText: 'update', sessionKey: 'session', assistantMessage: { id: 'message' },
  })
  await completed
  return { saved, finalText: events.at(-1).event.finalText, storedText: messages.at(-1).text }
}

test('turn_end delivers the saved Wiki result to the renderer', async () => {
  const result = await finishMemoryReply()
  assert.deepEqual(result.saved, [['local', 'project', 'project-1', 'MEMORY.md', '# Updated index']])
  assert.match(result.finalText, /✅ 已更新记忆页面 MEMORY.md/)
  assert.equal(result.finalText, result.storedText)
  assert.doesNotMatch(result.finalText, /<bot_chat_wiki_page/)
})

test('scope rejection is delivered without a success claim or write', async () => {
  const result = await finishMemoryReply({ allowedScope: 'bot' })
  assert.equal(result.saved.length, 0)
  assert.match(result.finalText, /本轮不允许写入该记忆范围/)
  assert.doesNotMatch(result.finalText, /✅/)
  assert.equal(result.finalText, result.storedText)
})

test('no user marker means even a normal Bot cannot save a model-declared project update', async () => {
  const result = await finishMemoryReply({ allowedScope: null, botId: 'dev-1' })
  assert.equal(result.saved.length, 0)
  assert.match(result.finalText, /本轮不允许写入该记忆范围/)
  assert.doesNotMatch(result.finalText, /✅/)
})

test('legacy memory tags are also rejected without an explicit target marker', async () => {
  for (const [reply, scope] of [
    ['<bot_chat_project_memory># Project</bot_chat_project_memory>', 'project'],
    ['<bot_chat_memory># Bot</bot_chat_memory>', 'bot'],
  ]) {
    const result = await finishMemoryReply({ allowedScope: null, botId: 'dev-1', reply })
    assert.equal(result.saved.length, 0, `${scope} memory was not authorized`)
    assert.match(result.finalText, /本轮不允许写入/)
    assert.doesNotMatch(result.finalText, /✅/)
  }
})

test('disk write failures are delivered as failures', async () => {
  const result = await finishMemoryReply({ failWrite: true })
  assert.match(result.finalText, /记忆页面保存失败：MEMORY.md/)
  assert.doesNotMatch(result.finalText, /✅/)
  assert.equal(result.finalText, result.storedText)
})
