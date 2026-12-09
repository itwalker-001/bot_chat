import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTs } from './helpers/load-ts.mjs'

const { ChatOrchestrator } = loadTs('../src/main/router/chat-orchestrator.ts', { baseUrl: import.meta.url })
const { parseAssistantMemoryProtocolSegments } = loadTs('../src/shared/memory-protocol.ts', { baseUrl: import.meta.url })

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

test('protocol tags inside inline code or fenced code blocks are never executed by backend', async () => {
  const reply = [
    '文档说明：使用 `<bot_chat_wiki_page scope="project" file="MEMORY.md">示例</bot_chat_wiki_page>` 即可。',
    '',
    '```xml',
    '<bot_chat_wiki_page scope="project" file="MEMORY.md"># Fake</bot_chat_wiki_page>',
    '<bot_chat_soul># Fake Soul</bot_chat_soul>',
    '```',
    '',
    '后续正文必须完整保留。',
  ].join('\n')
  const result = await finishMemoryReply({ allowedScope: 'project', reply })
  assert.equal(result.saved.length, 0)
  assert.equal(result.finalText, reply)
})

test('renderer parser skips inline code / fenced code and only shows partial spinner while streaming at line start', () => {
  // 1. Inline code mention of unclosed opening tag must never swallow following text
  const inlineText = '触发过程：提到了 `<bot_chat_wiki_page` 开标签，后面的正文必须全部保留。'
  for (const streaming of [false, true]) {
    const segs = parseAssistantMemoryProtocolSegments(inlineText, { streaming })
    assert.deepEqual(segs, [{ kind: 'markdown', content: inlineText }])
  }

  // 2. Complete tag inside fenced code block must stay plain markdown
  const fencedText = '示例：\n```xml\n<bot_chat_wiki_page scope="project" file="MEMORY.md"># Demo</bot_chat_wiki_page>\n```\n结束'
  assert.deepEqual(parseAssistantMemoryProtocolSegments(fencedText, { streaming: false }), [
    { kind: 'markdown', content: fencedText },
  ])

  // 3. Unclosed tag at line start renders active card ONLY while streaming
  const partialAtLineStart = '正在写入：\n<bot_chat_wiki_page scope="project" file="MEMORY.md">\n# 内容'
  const streamingSegs = parseAssistantMemoryProtocolSegments(partialAtLineStart, { streaming: true })
  assert.equal(streamingSegs.length, 2)
  assert.equal(streamingSegs[0].kind, 'markdown')
  assert.deepEqual(streamingSegs[1], {
    kind: 'memory_card',
    scope: 'project',
    file: 'MEMORY.md',
    complete: false,
    offset: '正在写入：\n'.length,
  })
  // Once finished (streaming: false), unclosed tag must NOT swallow remaining text
  const finishedSegs = parseAssistantMemoryProtocolSegments(partialAtLineStart, { streaming: false })
  assert.deepEqual(finishedSegs, [{ kind: 'markdown', content: partialAtLineStart }])

  // 4. Real complete tag outside code renders completed card
  const realTag = '完成前\n<bot_chat_wiki_page scope="bot" file="notes.md"># Note</bot_chat_wiki_page>\n完成后'
  const realSegs = parseAssistantMemoryProtocolSegments(realTag, { streaming: false })
  assert.equal(realSegs.length, 3)
  assert.equal(realSegs[0].kind, 'markdown')
  assert.equal(realSegs[1].kind, 'memory_card')
  assert.equal(realSegs[1].complete, true)
  assert.equal(realSegs[1].scope, 'bot')
  assert.equal(realSegs[1].file, 'notes.md')
  assert.equal(realSegs[2].kind, 'markdown')
})
