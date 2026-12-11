import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { loadTs } from './helpers/load-ts.mjs'

const { BaseAgentAdapter } = loadTs('../src/main/adapters/base-adapter.ts')
const { HostsRegistry } = loadTs('../src/main/storage/hosts-registry.ts')
const { normalizeRemoteAgentProxyUrl } = loadTs('../src/shared/network-proxy.ts')
const proxyA = 'http://192.0.2.10:10808'
const proxyB = 'https://proxy.example:8443'

const connection = {
  name: 'test', host: '192.0.2.11', port: '22', username: 'walker', authMethod: 'key',
}

test('remote HTTP(S) proxy accepts endpoints but not credentials, paths or SOCKS', () => {
  assert.deepEqual(normalizeRemoteAgentProxyUrl(`  ${proxyA}/ `), { ok: true, value: proxyA })
  assert.deepEqual(normalizeRemoteAgentProxyUrl(proxyB), { ok: true, value: proxyB })
  assert.deepEqual(normalizeRemoteAgentProxyUrl(''), { ok: true, value: '' })
  for (const invalid of [42, 'socks5://proxy.example:1080', 'http://u:p@proxy.example', 'http://proxy.example/path', 'http://proxy.example?param=x', 'http://proxy.example#hash']) {
    assert.equal(normalizeRemoteAgentProxyUrl(invalid).ok, false, String(invalid))
  }
})

test('explicit remote Agent proxy round-trips, preserves omitted values and can be cleared', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-agent-proxy-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const cipher = { encrypt: (value) => value, decrypt: (value) => value }
  let registry = new HostsRegistry(dir, cipher)
  const { host } = registry.upsert({ ...connection, agentProxyUrl: proxyA })
  const separate = registry.upsert({ ...connection, host: '192.0.2.12' }).host
  registry = new HostsRegistry(dir, cipher)
  assert.equal(registry.getHost(host.id).agentProxyUrl, proxyA)
  assert.equal(registry.getHost(separate.id).agentProxyUrl, undefined)
  assert.equal(registry.getLocalHost().agentProxyUrl, undefined)
  assert.equal(registry.upsert({ ...connection, id: host.id }).host.agentProxyUrl, proxyA)
  assert.throws(() => registry.upsert({ ...connection, id: host.id, agentProxyUrl: 'http://user:secret@proxy.example' }), /用户名或密码/)
  assert.equal(registry.getHost(host.id).agentProxyUrl, proxyA)
  registry.upsert({ ...connection, id: host.id, agentProxyUrl: '' })
  assert.equal(new HostsRegistry(dir, cipher).getHost(host.id).agentProxyUrl, undefined)
})

const keys = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']
const script = `printf '%s\\n' ${[...keys, 'NO_PROXY', 'RELAY'].map((k) => `"$${k}"`).join(' ')}`

class TestAdapter extends BaseAgentAdapter {
  getCapabilities() { return { hotModelSwitch: false } }
  async buildSpawnSpec(input) {
    return { command: '/bin/bash', args: ['-c', script], cwd: input.cwd, env: { RELAY: "it's intact" } }
  }
  async dispatchAbort() {}
  async dispatchPrompt(session, _input, runId) {
    session.busy = false
    session.activeRunId = null
    session.emit({ type: 'turn_end', runId })
  }
}

test('SSH Agent launch passes proxy exports, reuses unchanged sessions, and relaunches after edits or removal', async (t) => {
  const launches = []
  const inherited = { ...Object.fromEntries(keys.map((k) => [k, `inherited:${k}`])), NO_PROXY: 'localhost' }
  const fakeSsh = {
    async resolveRemotePath() { return '' },
    async execStream(hostId, command) {
      // Execute only the mock shell command locally; no SSH/network dependency.
      const values = execSync(command, { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', ...inherited } }).trimEnd().split('\n')
      const stream = new EventEmitter()
      stream.stderr = new EventEmitter()
      stream.setEncoding = stream.stderr.setEncoding = () => {}
      stream.signal = stream.end = () => {}
      stream.close = () => stream.emit('close', 0)
      launches.push({ hostId, values })
      return stream
    },
  }
  const adapter = new TestAdapter(fakeSsh)
  t.after(() => adapter.disposeAll())
  const events = []
  const run = (url) => adapter.sendMessage({
    sessionKey: 'remote:project:tab', host: { id: 'remote', kind: 'remote', agentProxyUrl: url },
    botId: 'bot', cwd: '/tmp', promptText: 'hello',
  }, (event) => events.push(event))
  await run(proxyA)
  await run(proxyA)
  await run(proxyB)
  await run(undefined)
  assert.deepEqual(launches.map(({ hostId }) => hostId), ['remote', 'remote', 'remote'])
  assert.deepEqual(launches.map(({ values }) => values), [
    [...keys.map(() => proxyA), 'localhost', "it's intact"],
    [...keys.map(() => proxyB), 'localhost', "it's intact"],
    [...keys.map((k) => inherited[k]), 'localhost', "it's intact"],
  ])
  assert.deepEqual(events.filter((e) => e.type === 'remote_agent_proxy_applied').map((e) => e.url), [proxyA, proxyA, proxyB])
})
