import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { loadTs } from './helpers/load-ts.mjs'

const { ChatOrchestrator } = loadTs('../src/main/router/chat-orchestrator.ts')
const { BotFileStore } = loadTs('../src/main/storage/file-store.ts')
const { LocalSqliteHostStore } = loadTs('../src/main/storage/host-store.ts')

test('group routing does not import private messages, including the Bot’s own reply', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-group-isolation-'))
  const fileStore = new BotFileStore(dir)
  const store = new LocalSqliteHostStore(dir, fileStore)
  const host = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }

  try {
    const { project } = await store.createProject(host, { name: 'Isolation', hostId: host.id, botIds: [] })
    const { bot, conversation, defaultTab } = await store.createBot(host, {
      name: '开发', role: '开发', color: 'blue', engine: 'claude-code', model: 'test', projectId: project.id,
    })
    const { group } = await store.createGroup(host, { projectId: project.id, name: '研发群', members: [bot.id] })
    await store.sendMessage(host, {
      conversationId: conversation.id, tabId: defaultTab.id, projectId: project.id, text: 'PRIVATE_USER_SENTINEL',
    })
    await store.insertAssistantMessage(host, {
      conversationId: conversation.id, tabId: defaultTab.id, sender: bot.id, text: 'PRIVATE_BOT_SENTINEL',
    })

    let sent
    const adapter = { sendMessage: async (input) => { sent = input } }
    const orchestrator = new ChatOrchestrator({
      hostStore: store,
      fileStore,
      registry: { require: () => adapter },
      emitScoped: () => {},
      resolveHost: () => host,
    })
    await orchestrator.runGroupRoutes({
      host, groupId: group.id, groupName: group.name, triggerText: '@开发 检查群内任务',
      routes: [{
        botId: bot.id, name: bot.name, engine: 'claude-code', model: 'test',
        contextItems: [{ senderName: 'walker', time: '14:00', text: 'GROUP_SENTINEL' }],
      }],
    })
    assert.ok(sent, 'expected a group prompt to reach the adapter')
    assert.match(sent.promptText, /GROUP_SENTINEL/)
    assert.match(sent.promptText, /@开发 检查群内任务/)
    assert.doesNotMatch(sent.promptText, /PRIVATE_(USER|BOT)_SENTINEL/)
  } finally {
    store.checkpointAndCloseAll()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
