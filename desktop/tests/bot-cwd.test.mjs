// Run with Electron's Node runtime for better-sqlite3 compatibility:
// ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron --test tests/bot-cwd.test.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')

function loadTs(relativePath) {
  const { outputFiles } = buildSync({
    entryPoints: [fileURLToPath(new URL(relativePath, import.meta.url))],
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'cjs',
    write: false,
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', outputFiles[0].text)(mod, mod.exports, require)
  return mod.exports
}

const { resolveBotWorkingDir, tabDirectory } = loadTs('../src/shared/bot-cwd.ts')
const { newDirectTab } = loadTs('../src/shared/new-direct-tab.ts')
const { GitWorktreeService } = loadTs('../src/main/runtime/git-worktree.ts')
const { buildBotRuntimeSystemPrompt } = loadTs('../src/main/router/bot-runtime-prompt.ts')
const { LocalSqliteHostStore } = loadTs('../src/main/storage/host-store.ts')
const { BotFileStore } = loadTs('../src/main/storage/file-store.ts')

test('resolveBotWorkingDir uses Bot cwd when configured, else falls back to project rootPath and ~', () => {
  assert.deepEqual(
    resolveBotWorkingDir({ botCwd: '  /srv/bot-dir  ', projectRootPath: '/srv/project' }),
    { cwd: '/srv/bot-dir', hasBoundRoot: true, source: 'bot' },
  )

  assert.deepEqual(
    resolveBotWorkingDir({ botCwd: '   ', projectRootPath: '/srv/project' }),
    { cwd: '/srv/project', hasBoundRoot: true, source: 'project' },
  )

  assert.deepEqual(
    resolveBotWorkingDir({ botCwd: undefined, projectRootPath: '/srv/project' }),
    { cwd: '/srv/project', hasBoundRoot: true, source: 'project' },
  )

  assert.deepEqual(
    resolveBotWorkingDir({ botCwd: '', projectRootPath: '' }),
    { cwd: '~', hasBoundRoot: false, source: 'fallback' },
  )

  assert.deepEqual(
    resolveBotWorkingDir({ tabCwd: '/srv/worktree', botCwd: '/srv/bot-dir', projectRootPath: '/srv/project' }),
    { cwd: '/srv/worktree', hasBoundRoot: true, source: 'tab' },
  )
})

test('ordinary chat and CLI ignore source overrides; explicit directories survive restore until reset', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-tabs-'))
  const files = new BotFileStore(dir)
  const store = new LocalSqliteHostStore(dir, files)
  t.after(() => {
    store.checkpointAndCloseAll()
    files.closeAllWatchers()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const host = { id: 'local', kind: 'local' }
  const { project } = await store.createProject(host, { name: 'parent', rootPath: '/parent', botIds: [] })
  const { bot, defaultTab } = await store.createBot(host, { name: 'dev', role: 'dev', projectId: project.id, cwd: '/parent/repo' })
  const source = { ...defaultTab, cwd: '/parent', branch: 'old', engine: 'agy', model: 'm', thinkingLevel: 'high' }
  await store.upsertTab(host, source)
  for (const kind of ['chat', 'terminal']) {
    const fresh = newDirectTab(bot.id, project.id, kind, bot, source)
    await store.upsertTab(host, fresh)
    const saved = await store.getDirectTab(host, fresh.id)
    assert.equal(saved.cwd, undefined)
    assert.equal(saved.branch, undefined)
    assert.equal(resolveBotWorkingDir({ tabCwd: saved.cwd, botCwd: bot.cwd, projectRootPath: project.rootPath }).cwd, '/parent/repo')
    if (kind === 'chat') assert.deepEqual([saved.engine, saved.model, saved.thinkingLevel], ['agy', 'm', 'high'])
    const fixed = newDirectTab(bot.id, project.id, kind, bot, source, { cwd: '/worktree', branch: 'feature' })
    await store.upsertTab(host, fixed)
    await store.updateTabSessionId(host, fixed.id, 'agy@local::test', '/worktree')
    await store.closeTab(host, bot.id, fixed.id)
    const { tab } = await store.restoreSession(host, bot.id, fixed.id)
    assert.deepEqual([tab.cwd, tab.branch, tab.sessionCwd], ['/worktree', 'feature', '/worktree'])
    await store.upsertTab(host, { ...tab, ...tabDirectory() })
    const reset = await store.getDirectTab(host, tab.id)
    assert.deepEqual([reset.cwd, reset.branch, reset.sessionCwd], [undefined, undefined, '/worktree'])
  }
  assert.equal((await store.getDirectTab(host, source.id)).cwd, '/parent')
})

test('v14 migration records effective session directories without pinning following tabs', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-v14-'))
  const files = new BotFileStore(dir)
  const store = new LocalSqliteHostStore(dir, files)
  const host = { id: 'local', kind: 'local', name: 'Local', status: 'connected' }
  t.after(() => {
    store.checkpointAndCloseAll()
    files.closeAllWatchers()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const { project } = await store.createProject(host, { name: 'project', rootPath: '/parent', botIds: [] })
  const { bot, defaultTab } = await store.createBot(host, { name: 'dev', role: 'dev', cwd: '/repo', projectId: project.id })
  const fixed = newDirectTab(bot.id, project.id, 'chat', bot, defaultTab, { cwd: '/fixed', branch: 'feature' })
  await store.upsertTab(host, fixed)
  await store.updateTabSessionId(host, defaultTab.id, 'pi@local::first')
  await store.updateTabSessionId(host, fixed.id, 'pi@local::second')
  store.closeHost(host.id)
  const Database = require('better-sqlite3')
  const db = new Database(path.join(files.getHostDir(host.id), 'bot-chat.sqlite'))
  db.exec('ALTER TABLE direct_tabs DROP COLUMN session_cwd; DELETE FROM schema_migrations WHERE version = 15;')
  db.close()
  const snapshot = await store.loadSnapshot(host)
  const following = snapshot.directTabs.find((tab) => tab.id === defaultTab.id)
  const pinned = snapshot.directTabs.find((tab) => tab.id === fixed.id)
  assert.deepEqual([following.sessionCwd, following.cwd, following.externalSessionId], ['/repo', undefined, 'pi@local::first'])
  assert.deepEqual([pinned.sessionCwd, pinned.cwd, pinned.branch], ['/fixed', '/fixed', 'feature'])
})

test('directory status distinguishes missing directories from ordinary non-Git folders', async () => {
  const git = new GitWorktreeService()
  const host = { id: 'local', kind: 'local' }
  assert.equal((await git.getCurrentBranch(host, os.tmpdir())).directoryError, undefined)
  assert.match((await git.getCurrentBranch(host, path.join(os.tmpdir(), `missing-${Date.now()}`))).directoryError, /工作目录不可用/)
})

test('buildBotRuntimeSystemPrompt labels Bot cwd vs project cwd accurately', () => {
  const host = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }
  const bot = { id: 'bot-1', name: '前端', role: 'UI', color: 'blue', initials: '前' }

  const botPrompt = buildBotRuntimeSystemPrompt({
    bot,
    host,
    cwd: '/srv/frontend',
    hasProjectRoot: true,
    cwdSource: 'bot',
    scene: 'direct',
    projectName: 'Demo',
    soul: '',
  })
  assert.match(botPrompt, /Bot 工作目录：`\/srv\/frontend`/)
  assert.match(botPrompt, /文件路径与链接规范：.*`\/srv\/frontend`/)
  assert.match(botPrompt, /优先在工作目录 `\/srv\/frontend` 完成/)

  const projectPrompt = buildBotRuntimeSystemPrompt({
    bot,
    host,
    cwd: '/srv/demo',
    hasProjectRoot: true,
    cwdSource: 'project',
    scene: 'direct',
    projectName: 'Demo',
    soul: '',
  })
  assert.match(projectPrompt, /项目工作目录：`\/srv\/demo`/)
})

test('Bot cwd persists on create, update, and clear to fall back to project rootPath', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-cwd-'))
  const files = new BotFileStore(dir)
  const store = new LocalSqliteHostStore(dir, files)
  const host = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }
  try {
    const { project } = await store.createProject(host, {
      name: '示例项目',
      rootPath: '/srv/demo-project',
      botIds: [],
    })

    const createdWithoutCwd = await store.createBot(host, {
      projectId: project.id,
      name: '默认目录Bot',
      role: '开发',
    })
    assert.equal(createdWithoutCwd.bot.cwd, undefined)

    const createdWithCwd = await store.createBot(host, {
      projectId: project.id,
      name: '独立目录Bot',
      role: '文档',
      cwd: '  /srv/demo-project/docs  ',
    })
    assert.equal(createdWithCwd.bot.cwd, '/srv/demo-project/docs')

    await store.updateBot(host, createdWithoutCwd.bot.id, { cwd: '/srv/custom-dir' })
    await store.updateBot(host, createdWithCwd.bot.id, { cwd: '' })
    store.closeHost(host.id)

    const snapshot = await store.loadSnapshot(host)
    assert.equal(snapshot.people[createdWithoutCwd.bot.id].cwd, '/srv/custom-dir')
    assert.equal(snapshot.people[createdWithCwd.bot.id].cwd, undefined)
  } finally {
    store.checkpointAndCloseAll()
    files.closeAllWatchers()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
