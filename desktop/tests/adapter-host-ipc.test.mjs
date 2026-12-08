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
    hostStore: { async loadSnapshot() { return { activeProjectId: 'p', projects: [{ id: 'p', hostId: 'host-a' }] } } },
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
