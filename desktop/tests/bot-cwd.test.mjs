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

const { resolveBotWorkingDir } = loadTs('../src/shared/bot-cwd.ts')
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
