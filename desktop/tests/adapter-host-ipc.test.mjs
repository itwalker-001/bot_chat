import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')
const { outputFiles } = buildSync({
  entryPoints: [fileURLToPath(new URL('../src/main/ipc/register.ts', import.meta.url))],
  bundle: true, packages: 'external', platform: 'node', format: 'cjs', write: false,
})
const handlers = new Map()
const mod = { exports: {} }
new Function('module', 'exports', 'require', outputFiles[0].text)(mod, mod.exports, (id) => id === 'electron'
  ? { ipcMain: { handle: (channel, handler) => handlers.set(channel, handler), on() {} } }
  : require(id))

test('adapter discovery IPC honors the captured host even when the saved active project has another host', async () => {
  const hosts = [{ id: 'local', kind: 'local' }, { id: 'host-a', kind: 'remote' }, { id: 'host-b', kind: 'remote' }]
  const calls = []
  mod.exports.registerIpcHandlers({
    bootstrap: {},
    hostsRegistry: { getLocalHost: () => hosts[0], getHost: (id) => hosts.find((host) => host.id === id) },
    hostStore: { async getProject() { return { id: 'p', hostId: 'host-a' } } },
    adapterRegistry: { get: () => ({
      async checkHealth(host) { calls.push(['health', host.id]); return { available: true } },
      async listModels(host) { calls.push(['models', host.id]); return [{ id: host.id }] },
    }) },
  })
  await handlers.get('chat:checkHealth')(null, 'pi', 'host-b')
  assert.deepEqual(await handlers.get('chat:listModels')(null, 'pi', 'host-b'), [{ id: 'host-b' }])
  await handlers.get('chat:checkHealth')(null, 'pi')
  await handlers.get('chat:listModels')(null, 'pi')
  assert.deepEqual(calls, [['health', 'host-b'], ['models', 'host-b'], ['health', 'host-a'], ['models', 'host-a']])
  await assert.rejects(handlers.get('chat:listModels')(null, 'pi', 'missing-host'), /主机不存在/)
})

test('terminal resolves persisted overrides before Bot defaults; cwd edits do not abort active sessions', async () => {
  const local = { id: 'local', kind: 'local' }
  const tab = { projectId: 'p' }
  const bot = { cwd: '/sub' }
  let disposed = 0
  mod.exports.registerIpcHandlers({
    bootstrap: {}, hostsRegistry: { getLocalHost: () => local },
    hostStore: {
      getDirectTab: async () => tab, getBot: async () => bot, getProject: async () => ({ rootPath: '/parent' }),
      updateBot: async (_, id, patch) => Object.assign(bot, patch),
    },
    adapterRegistry: { disposeBot: () => { disposed++ } },
    ptyManager: { attach: ({ cwd }) => cwd },
  })
  const attach = () => handlers.get('terminal:attach')(null, { tabId: 'cli', botId: 'bot', cwd: '/stale' })
  assert.equal(await attach(), '/sub')
  await handlers.get('workspace:updateBot')(null, 'bot', { cwd: '/other' })
  assert.equal(disposed, 0)
  assert.equal(await attach(), '/other')
  tab.cwd = '/fixed'
  assert.equal(await attach(), '/fixed')
  await handlers.get('workspace:updateBot')(null, 'bot', { cwd: '' })
  delete tab.cwd
  assert.equal(await attach(), '/parent')
})

test('git branch and quota IPC honor the explicit hostId over the saved active project host', async () => {
  const hosts = [{ id: 'local', kind: 'local' }, { id: 'host-a', kind: 'remote' }, { id: 'host-b', kind: 'remote' }]
  const calls = []
  mod.exports.registerIpcHandlers({
    bootstrap: {},
    hostsRegistry: { getLocalHost: () => hosts[0], getHost: (id) => hosts.find((host) => host.id === id) },
    hostStore: { async getProject() { return { id: 'p', hostId: 'host-a' } } },
    sshPool: { isConnected: () => true },
    gitWorktree: {
      async getCurrentBranch(host, cwd) {
        calls.push(['git', host.id, cwd])
        return { isGitRepo: true, branch: `${host.id}-main` }
      },
    },
    adapterRegistry: {
      get: () => ({
        async getQuotaUsage(host, model) {
          calls.push(['quota', host.id, model ?? ''])
          return { available: true, buckets: {}, fetchedAt: 1 }
        },
      }),
    },
  })

  assert.deepEqual(await handlers.get('git:currentBranch')(null, '/repo', 'host-b'), {
    isGitRepo: true,
    branch: 'host-b-main',
  })
  assert.deepEqual(await handlers.get('git:currentBranch')(null, '/repo'), {
    isGitRepo: true,
    branch: 'host-a-main',
  })
  await handlers.get('chat:getQuota')(null, { engine: 'agy', model: 'gemini', hostId: 'host-b' })
  await handlers.get('chat:getQuota')(null, { engine: 'agy', model: 'gemini' })
  assert.deepEqual(calls, [
    ['git', 'host-b', '/repo'],
    ['git', 'host-a', '/repo'],
    ['quota', 'host-b', 'gemini'],
    ['quota', 'host-a', 'gemini'],
  ])
})

test('piRelay:apply disposes existing Pi sessions on the target host so updated models.json takes effect immediately', async () => {
  const hosts = [{ id: 'host-a', kind: 'remote' }]
  const disposed = []
  let uploadedContent = ''
  mod.exports.registerIpcHandlers({
    bootstrap: { getDataDir: () => '/tmp/botchat-test-pi-relay-ipc' },
    hostsRegistry: { getLocalHost: () => ({ id: 'local', kind: 'local' }), getHost: (id) => hosts.find((h) => h.id === id) },
    sshPool: {
      isConnected: () => true,
      resolveRemoteHome: async () => '/home/tester',
      execCommand: async (_hostId, cmd) => {
        if (cmd.includes('test -f')) return { code: 0, stdout: uploadedContent, stderr: '' }
        return { code: 0, stdout: '', stderr: '' }
      },
      uploadFile: async (_hostId, _path, content) => {
        uploadedContent = String(content)
      },
    },
    adapterRegistry: {
      disposeHostEngine: async (hostId, engineId) => {
        disposed.push([hostId, engineId])
      },
    },
  })

  await handlers.get('piRelay:apply')(
    null,
    'host-a',
    {
      relays: [
        {
          id: 'relay-1',
          name: '米醋 Pi',
          baseUrl: 'https://www.micuapi.ai/v1',
          api: 'openai-completions',
          keys: [
            {
              id: '11111111-1111-1111-1111-111111111111',
              label: 'Key 1',
              secret: 'sk-test-secret',
              hasSecret: false,
              models: [
                {
                  id: 'claude-sonnet-5-6',
                  api: 'anthropic-messages',
                  baseUrl: 'https://www.micuapi.ai',
                  forceAdaptiveThinking: true,
                  contextWindow: '1000000',
                  maxTokens: '128000',
                  reasoning: true,
                  imageInput: true,
                },
              ],
            },
          ],
        },
      ],
      removedProviderIds: [],
    },
    true,
  )

  assert.deepEqual(disposed, [['host-a', 'pi']])
  const parsed = JSON.parse(uploadedContent)
  const model = parsed.providers['botchat-11111111-1111-1111-1111-111111111111'].models[0]
  assert.equal(model.api, 'anthropic-messages')
  assert.equal(model.baseUrl, 'https://www.micuapi.ai')
  assert.equal(model.compat.forceAdaptiveThinking, true)
  assert.equal(model.compat.supportsTemperature, false)
})
