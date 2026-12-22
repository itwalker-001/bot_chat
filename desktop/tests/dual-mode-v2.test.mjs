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
  UI_MODE_STORAGE_KEY,
  readInitialUiMode,
  persistUiMode,
  filterSimpleModeTabs,
  resolveSimpleModeTarget,
} = loadTs('../src/renderer/store/ui-mode.ts')

const {
  GENERAL_PROJECT_ID,
  PROJECT_ASSISTANT_NAME,
  PROJECT_ASSISTANT_ROLE,
  defaultTabId,
  directConvId,
  isProjectAssistantId,
  projectAssistantId,
} = loadTs('../src/shared/types.ts')

const projects = [
  {
    id: GENERAL_PROJECT_ID,
    name: 'Bot 库',
    kind: 'general',
    initials: '库',
    color: 'slate',
    botIds: [projectAssistantId(GENERAL_PROJECT_ID), 'bot-tpl'],
  },
  {
    id: 'proj-web',
    name: 'Web App',
    kind: 'project',
    initials: 'W',
    color: 'indigo',
    botIds: [projectAssistantId('proj-web'), 'bot-dev', 'bot-design'],
  },
]

test('projectAssistantId & isProjectAssistantId follow pa-${projectId} convention', () => {
  assert.equal(projectAssistantId('proj-web'), 'pa-proj-web')
  assert.equal(projectAssistantId(GENERAL_PROJECT_ID), 'pa-general')
  assert.equal(isProjectAssistantId('pa-proj-web'), true)
  assert.equal(isProjectAssistantId('pa-general'), true)
  assert.equal(isProjectAssistantId('ga-group-1'), false)
  assert.equal(isProjectAssistantId('bot-dev'), false)
  assert.equal(PROJECT_ASSISTANT_NAME, '项目助手')
  assert.equal(PROJECT_ASSISTANT_ROLE, '项目默认助手')
})

test('ui mode storage defaults to simple (Chat) and persists simple/bot transitions', () => {
  const mem = new Map()
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, v),
  }

  assert.equal(readInitialUiMode(storage), 'simple')
  persistUiMode('bot', storage)
  assert.equal(mem.get(UI_MODE_STORAGE_KEY), 'bot')
  assert.equal(readInitialUiMode(storage), 'bot')

  persistUiMode('simple', storage)
  assert.equal(mem.get(UI_MODE_STORAGE_KEY), 'simple')
  assert.equal(readInitialUiMode(storage), 'simple')

  mem.set(UI_MODE_STORAGE_KEY, 'invalid')
  assert.equal(readInitialUiMode(storage), 'simple')
})

test('filterSimpleModeTabs strictly isolates pa-${projectId} tabs (chat + terminal) from normal bots', () => {
  const paWeb = projectAssistantId('proj-web')
  const paGen = projectAssistantId(GENERAL_PROJECT_ID)
  const directTabs = [
    { id: 't-pa-chat', botId: paWeb, projectId: 'proj-web', title: '修复登录页', kind: 'chat', branch: 'feat/login' },
    { id: 't-pa-cli', botId: paWeb, projectId: 'proj-web', title: '终端 1', kind: 'terminal', cwd: '/srv/web' },
    { id: 't-dev-chat', botId: 'bot-dev', projectId: 'proj-web', title: '开发私聊', kind: 'chat' },
    { id: 't-design-chat', botId: 'bot-design', projectId: 'proj-web', title: '设计私聊', kind: 'chat' },
    { id: 't-gen-chat', botId: paGen, projectId: GENERAL_PROJECT_ID, title: '日常问答', kind: 'chat' },
  ]

  const webTabs = filterSimpleModeTabs({ directTabs, projectId: 'proj-web' })
  assert.deepEqual(
    webTabs.map((t) => t.id),
    ['t-pa-chat', 't-pa-cli'],
  )

  const byTitle = filterSimpleModeTabs({ directTabs, projectId: 'proj-web', query: '登录' })
  assert.deepEqual(
    byTitle.map((t) => t.id),
    ['t-pa-chat'],
  )

  const byBranch = filterSimpleModeTabs({ directTabs, projectId: 'proj-web', query: 'feat/login' })
  assert.deepEqual(
    byBranch.map((t) => t.id),
    ['t-pa-chat'],
  )

  const byCwd = filterSimpleModeTabs({ directTabs, projectId: 'proj-web', query: '/srv/web' })
  assert.deepEqual(
    byCwd.map((t) => t.id),
    ['t-pa-cli'],
  )

  const genTabs = filterSimpleModeTabs({ directTabs, projectId: GENERAL_PROJECT_ID })
  assert.deepEqual(
    genTabs.map((t) => t.id),
    ['t-gen-chat'],
  )
})

test('resolveSimpleModeTarget always targets pa-${projectId} direct conversation', () => {
  const paWeb = projectAssistantId('proj-web')
  const directTabs = [
    { id: 't-dev-1', botId: 'bot-dev', projectId: 'proj-web', title: '开发私聊', kind: 'chat' },
    { id: 't-pa-1', botId: paWeb, projectId: 'proj-web', title: '项目助手对话', kind: 'chat' },
  ]

  const target = resolveSimpleModeTarget({
    projects,
    activeProjectId: 'proj-web',
    directTabs,
  })
  assert.deepEqual(target, {
    projectId: 'proj-web',
    botId: paWeb,
    conversationId: directConvId('proj-web', paWeb),
    tabId: 't-pa-1',
  })

  // Falls back to defaultTabId when no tab exists yet
  const targetGeneral = resolveSimpleModeTarget({
    projects,
    activeProjectId: GENERAL_PROJECT_ID,
    directTabs,
  })
  const paGen = projectAssistantId(GENERAL_PROJECT_ID)
  assert.deepEqual(targetGeneral, {
    projectId: GENERAL_PROJECT_ID,
    botId: paGen,
    conversationId: directConvId(GENERAL_PROJECT_ID, paGen),
    tabId: defaultTabId(paGen, GENERAL_PROJECT_ID),
  })
})
