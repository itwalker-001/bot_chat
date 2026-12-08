import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')

function loadTs(relativePath) {
  const { outputFiles } = buildSync({
    entryPoints: [fileURLToPath(new URL(relativePath, import.meta.url))],
    bundle: true,
    alias: { '@shared': fileURLToPath(new URL('../src/shared', import.meta.url)) },
    platform: 'node',
    format: 'cjs',
    write: false,
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', outputFiles[0].text)(mod, mod.exports, require)
  return mod.exports
}

const {
  resolveProjectSelection,
  isConversationValidInProject,
  loadSelectedConversations,
  saveSelectedConversations,
} = loadTs('../src/renderer/store/project-selection.ts')
const { DEFAULT_PROJECT_ID, GENERAL_PROJECT_ID, directConvId, directPaneKey } = loadTs('../src/shared/types.ts')

const people = {
  me: { id: 'me', name: 'Me', role: 'User', initials: 'M', color: 'slate' },
  'bot-dev': { id: 'bot-dev', name: '开发', role: 'Dev', initials: '开', color: 'indigo' },
  'bot-qa': { id: 'bot-qa', name: '测试', role: 'QA', initials: '测', color: 'emerald' },
  'bot-tpl': { id: 'bot-tpl', name: '模板', role: 'Tpl', initials: '模', color: 'amber', isTemplate: true },
  'ga-grp-a': { id: 'ga-grp-a', name: '群助手', role: 'Assistant', initials: '助', color: 'violet' },
}

const projectA = {
  id: 'proj-a',
  name: 'Project A',
  kind: 'project',
  initials: 'A',
  color: 'indigo',
  botIds: ['bot-dev', 'bot-qa'],
}

const projectGeneral = {
  id: GENERAL_PROJECT_ID,
  name: 'Bot 库',
  kind: 'general',
  initials: 'B',
  color: 'slate',
  botIds: ['bot-tpl'],
}

const conversations = [
  { id: 'grp-a', projectId: 'proj-a', kind: 'group', name: '项目A群', subtitle: '', members: ['me', 'bot-dev', 'bot-qa'] },
  {
    id: directConvId('proj-a', 'bot-dev'),
    projectId: 'proj-a',
    kind: 'direct',
    name: '开发',
    subtitle: 'Dev',
    members: ['me', 'bot-dev'],
  },
]

test('restores remembered direct bot conversation instead of resetting to group', () => {
  const remembered = directConvId('proj-a', 'bot-qa')
  const res = resolveProjectSelection({
    project: projectA,
    people,
    conversations,
    rememberedConversationId: remembered,
  })
  assert.equal(res.selectedConversationId, remembered)
  assert.equal(res.activeBotId, 'bot-qa')
  assert.equal(res.paneUpdate, undefined)
})

test('preserves remembered conversation even when another bot is streaming', () => {
  const res = resolveProjectSelection({
    project: projectA,
    people,
    conversations,
    rememberedConversationId: 'grp-a',
    activeStreams: {
      's1': {
        messageId: 'm1',
        conversationId: directConvId('proj-a', 'bot-dev'),
        tabId: 'tab-2',
        botId: 'bot-dev',
      },
    },
    directTabs: [
      { id: 'tab-2', botId: 'bot-dev', projectId: 'proj-a', title: 'Tab 2', kind: 'chat' },
    ],
  })
  assert.equal(res.selectedConversationId, 'grp-a')
  assert.equal(res.activeBotId, 'bot-dev')
  assert.equal(res.paneUpdate, undefined)
})

test('focuses running bot and tab when project has no remembered conversation', () => {
  const devConvId = directConvId('proj-a', 'bot-dev')
  const paneKey = directPaneKey('proj-a', 'bot-dev')
  const res = resolveProjectSelection({
    project: projectA,
    people,
    conversations,
    activeStreams: {
      s1: { messageId: 'm1', conversationId: devConvId, tabId: 'tab-2', botId: 'bot-dev' },
    },
    directTabs: [
      { id: 'tab-1', botId: 'bot-dev', projectId: 'proj-a', title: '主聊天', kind: 'chat' },
      { id: 'tab-2', botId: 'bot-dev', projectId: 'proj-a', title: '任务2', kind: 'chat' },
    ],
    paneState: {
      [paneKey]: { activeTabId: 'tab-1', splitTabId: null },
    },
  })
  assert.equal(res.selectedConversationId, devConvId)
  assert.equal(res.activeBotId, 'bot-dev')
  assert.deepEqual(res.paneUpdate, {
    paneKey,
    pane: { activeTabId: 'tab-2', splitTabId: null },
  })
})

test('falls back to group when remembered conversation is no longer valid in project', () => {
  const stale = directConvId('proj-a', 'bot-removed')
  assert.equal(isConversationValidInProject(projectA, stale, people, conversations), false)
  const res = resolveProjectSelection({
    project: projectA,
    people,
    conversations,
    rememberedConversationId: stale,
  })
  assert.equal(res.selectedConversationId, 'grp-a')
  assert.equal(res.activeBotId, 'bot-dev')
})

test('restores group assistant direct chat and general project template bots', () => {
  const gaConv = directConvId('proj-a', 'ga-grp-a')
  const resGa = resolveProjectSelection({
    project: projectA,
    people,
    conversations,
    rememberedConversationId: gaConv,
  })
  assert.equal(resGa.selectedConversationId, gaConv)
  assert.equal(resGa.activeBotId, 'ga-grp-a')

  const tplConv = directConvId(GENERAL_PROJECT_ID, 'bot-tpl')
  const resTpl = resolveProjectSelection({
    project: projectGeneral,
    people,
    conversations,
    rememberedConversationId: tplConv,
  })
  assert.equal(resTpl.selectedConversationId, tplConv)
  assert.equal(resTpl.activeBotId, 'bot-tpl')
})

test('persists and isolates remembered conversations per host in localStorage', () => {
  const storage = new Map()
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
    clear: () => storage.clear(),
  }
  try {
    saveSelectedConversations('local', { [DEFAULT_PROJECT_ID]: 'bot-dev', 'proj-a': 'proj-a::bot-qa' })
    saveSelectedConversations('remote-1', { [DEFAULT_PROJECT_ID]: 'bot-qa' })
    assert.deepEqual(loadSelectedConversations('local'), {
      [DEFAULT_PROJECT_ID]: 'bot-dev',
      'proj-a': 'proj-a::bot-qa',
    })
    assert.deepEqual(loadSelectedConversations('remote-1'), {
      [DEFAULT_PROJECT_ID]: 'bot-qa',
    })
    assert.deepEqual(loadSelectedConversations('unknown-host'), {})
  } finally {
    delete globalThis.localStorage
  }
})
