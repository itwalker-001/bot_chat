import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { loadTs } from './helpers/load-ts.mjs'

const { BaseAgentAdapter } = loadTs('../src/main/adapters/base-adapter.ts')
const { AgyAdapter } = loadTs('../src/main/adapters/agy-adapter.ts')
const { HostsRegistry } = loadTs('../src/main/storage/hosts-registry.ts')
const { PtyManager } = loadTs('../src/main/runtime/pty-manager.ts', { mocks: { 'node-pty': {} } })
const { normalizeRemoteAgentProxyUrl, normalizeRemoteNoProxy } = loadTs('../src/shared/network-proxy.ts')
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

test('remote NO_PROXY normalizes separators and validates input', () => {
  assert.deepEqual(normalizeRemoteNoProxy(' localhost, , [::1]:8080,*.example.com,10.0.0.0/8 '), {
    ok: true, value: 'localhost,[::1]:8080,*.example.com,10.0.0.0/8',
  })
  for (const invalid of [null, 'a b', 'localhost\nexample.com', 'a'.repeat(4097)]) {
    assert.equal(normalizeRemoteNoProxy(invalid).ok, false)
  }
})

test('explicit remote proxy and NO_PROXY round-trip, preserve omitted values and can be cleared', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-agent-proxy-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const cipher = { encrypt: (value) => value, decrypt: (value) => value }
  let registry = new HostsRegistry(dir, cipher)
  const { host } = registry.upsert({ ...connection, agentProxyUrl: proxyA, remoteNoProxy: ' localhost, .internal ' })
  const separate = registry.upsert({ ...connection, host: '192.0.2.12' }).host
  registry = new HostsRegistry(dir, cipher)
  assert.equal(registry.getHost(host.id).agentProxyUrl, proxyA)
  assert.equal(registry.getHost(separate.id).agentProxyUrl, undefined)
  assert.equal(registry.getLocalHost().agentProxyUrl, undefined)
  assert.equal(registry.getHost(host.id).remoteNoProxy, 'localhost,.internal')
  assert.equal(registry.getHost(separate.id).remoteNoProxy, undefined)
  assert.equal(registry.getLocalHost().remoteNoProxy, undefined)
  const updated = registry.upsert({ ...connection, id: host.id }).host
  assert.equal(updated.agentProxyUrl, proxyA)
  assert.equal(updated.remoteNoProxy, 'localhost,.internal')
  assert.throws(() => registry.upsert({ ...connection, id: host.id, agentProxyUrl: 'http://user:secret@proxy.example' }), /用户名或密码/)
  assert.equal(registry.getHost(host.id).agentProxyUrl, proxyA)
  assert.throws(() => registry.upsert({ ...connection, id: host.id, remoteNoProxy: 'a b' }), /NO_PROXY/)
  registry.upsert({ ...connection, id: host.id, agentProxyUrl: '', remoteNoProxy: '' })
  registry = new HostsRegistry(dir, cipher)
  assert.equal(registry.getHost(host.id).agentProxyUrl, undefined)
  assert.equal(registry.getHost(host.id).remoteNoProxy, undefined)
})

const keys = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']
const script = `printf '%s\\n' ${[...keys, 'NO_PROXY', 'no_proxy', 'RELAY'].map((k) => `"$${k}"`).join(' ')}`

test('Antigravity model discovery uses the execution host proxy', async (t) => {
  const commands = []
  const adapter = new AgyAdapter({
    isConnected: () => true,
    async resolveRemotePath() { return '' },
    async execCommand(hostId, command) {
      commands.push({ hostId, command })
      return { code: 0, stdout: 'gemini-4-neon-high\tGemini 4 Neon (High)\n' }
    },
  }, {
    getResolvedConfig: () => ({ officialEnabled: true, activeProfileId: 'official', relays: [] }),
  })
  t.after(() => adapter.disposeAll())
  const models = await adapter.listModels({
    id: 'remote', kind: 'remote', agentProxyUrl: proxyA, remoteNoProxy: 'localhost,.internal',
  })
  assert.deepEqual(models.map(({ id, supportedEfforts }) => [id, supportedEfforts]), [
    ['official:gemini-4-neon', ['high']],
  ])
  assert.equal(commands.length, 1)
  const [{ hostId, command }] = commands
  assert.equal(hostId, 'remote')
  assert.match(command, /models/)
  for (const key of keys) assert.ok(command.includes('export ' + key + '='))
  assert.ok(command.includes(proxyA))
  assert.match(command, /export NO_PROXY=.*localhost,\.internal/)
  assert.match(command, /export AGY_CLI_DISABLE_AUTO_UPDATE=.*true/)
})

test('Antigravity quota lookup uses the execution host proxy', async (t) => {
  const commands = []
  const adapter = new AgyAdapter({
    isConnected: () => true,
    async resolveRemotePath() { return '' },
    async execCommand(hostId, command) {
      commands.push({ hostId, command })
      return {
        code: 0,
        stdout: JSON.stringify({
          command: {
            name: 'usage',
            data: {
              groups: [{
                name: 'Gemini Models',
                buckets: [
                  { id: 'gemini-5h', name: 'Five Hour Limit Remaining', remaining_fraction: 0.88 },
                  { id: 'gemini-weekly', name: 'Weekly Limit Remaining', remaining_fraction: 0.91 },
                ],
              }],
            },
          },
        }),
      }
    },
  }, {
    getResolvedConfig: () => ({ officialEnabled: true, activeProfileId: 'official', relays: [] }),
  })
  t.after(() => adapter.disposeAll())
  const snap = await adapter.getQuotaUsage(
    { id: 'remote', kind: 'remote', agentProxyUrl: proxyA, remoteNoProxy: 'localhost,.internal' },
    'official:gemini-4-neon',
    true,
  )
  assert.equal(snap.available, true)
  assert.deepEqual(snap.segments?.map((s) => s.label), ['5h', '7d'])
  assert.equal(commands.length, 1)
  const [{ hostId, command }] = commands
  assert.equal(hostId, 'remote')
  assert.match(command, /usage/)
  for (const key of keys) assert.ok(command.includes('export ' + key + '='))
  assert.ok(command.includes(proxyA))
  assert.match(command, /export NO_PROXY=.*localhost,\.internal/)
  assert.match(command, /export AGY_CLI_DISABLE_AUTO_UPDATE=.*true/)
})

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
  const inherited = { ...Object.fromEntries(keys.map((k) => [k, `inherited:${k}`])), NO_PROXY: 'localhost', no_proxy: 'localhost' }
  const fakeSsh = {
    async resolveRemotePath() { return '' },
    async execCommand() { return { code: 0 } },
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
  const run = (url, remoteNoProxy) => adapter.sendMessage({
    sessionKey: 'remote:project:tab', host: { id: 'remote', kind: 'remote', agentProxyUrl: url, remoteNoProxy },
    botId: 'bot', cwd: '/tmp', promptText: 'hello',
  }, (event) => events.push(event))
  await run(proxyA)
  await run(proxyA)
  await run(proxyA, '.internal')
  await run(proxyB, '.internal')
  await run(undefined, '.internal')
  await run(undefined)
  assert.deepEqual(launches.map(({ hostId }) => hostId), Array(5).fill('remote'))
  assert.deepEqual(launches.map(({ values }) => values), [
    [...keys.map(() => proxyA), 'localhost', 'localhost', "it's intact"],
    [...keys.map(() => proxyA), '.internal', '.internal', "it's intact"],
    [...keys.map(() => proxyB), '.internal', '.internal', "it's intact"],
    [...keys.map((k) => inherited[k]), '.internal', '.internal', "it's intact"],
    [...keys.map((k) => inherited[k]), 'localhost', 'localhost', "it's intact"],
  ])
  assert.deepEqual(events.filter((e) => e.type === 'remote_agent_proxy_applied').map((e) => e.url), [proxyA, proxyA, proxyA, proxyB])
})

test('an invalid configured directory prevents launching an Agent or terminal, not a home fallback', async (t) => {
  const cwd = path.join(os.tmpdir(), 'missing-' + Date.now(), 'no-such-directory')
  const pool = {
    async resolveRemotePath() { return '' },
    async execCommand(_, command) {
      assert.match(command, /cd --/)
      assert.match(command, /exit 72/)
      return { code: 72 }
    },
  }
  const adapter = new TestAdapter(pool)
  const terminal = new PtyManager({ sshPool: pool, onData() {}, onExit() {} })
  t.after(() => { terminal.disposeAll(); adapter.disposeAll() })
  for (const kind of ['local', 'remote']) {
    const host = { id: kind, kind }
    await assert.rejects(adapter.sendMessage({ sessionKey: kind, host, botId: 'bot', cwd, promptText: 'hello' }, () => {}), /工作目录不可用/)
    const result = await terminal.attach({ tabId: kind, host, cwd, cols: 80, rows: 24 })
    assert.equal(result.connected, false)
    assert.match(result.error, /工作目录不可用/)
  }
})

test('remote terminal starts the interactive login shell with scoped proxy exports and cwd', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-terminal-proxy-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const cwd = "remote dir's name"
  fs.mkdirSync(path.join(home, cwd))
  const shell = path.join(home, 'mock-shell')
  fs.writeFileSync(shell, `#!/bin/sh\nprintf '%s\\n' "$1" "$PWD"\n${script}\n`, { mode: 0o700 })
  const opened = []
  const writes = []
  const manager = new PtyManager({
    sshPool: { async execCommand() { return { code: 0 } }, async openShell(id, options) {
      opened.push({ id, ...options })
      const stream = new EventEmitter()
      stream.setEncoding = stream.close = stream.end = () => {}
      stream.write = (text) => writes.push(text)
      return stream
    } },
    onData() {}, onExit() {},
  })
  t.after(() => manager.disposeAll())
  const attach = (tabId, config = {}) => manager.attach({
    tabId, host: { id: 'remote', kind: 'remote', ...config }, cwd: `~/${cwd}`, cols: 100, rows: 40,
  })
  assert.equal((await attach('configured', { agentProxyUrl: proxyA, remoteNoProxy: '.internal,::1' })).connected, true)
  const { command, ...pty } = opened[0]
  assert.deepEqual(pty, { id: 'remote', cols: 100, rows: 40 })
  const values = execSync(command, { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: home, SHELL: shell, NO_PROXY: 'inherited' } }).split('\n')
  assert.deepEqual(values.slice(0, 10), ['-il', fs.realpathSync(path.join(home, cwd)), ...keys.map(() => proxyA), '.internal,::1', '.internal,::1'])
  assert.equal(writes.length, 0)
  assert.equal((await attach('unconfigured')).connected, true)
  const plain = execSync(opened[1].command, { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: home, SHELL: shell } })
  assert.deepEqual(plain.split('\n').slice(0, 2), ['-il', fs.realpathSync(path.join(home, cwd))])
  assert.equal(writes.length, 0)
  const reattached = await manager.attach({ tabId: 'unconfigured', host: { id: 'remote', kind: 'remote' }, cwd: '/other', cols: 80, rows: 24 })
  assert.equal(reattached.cwd, `~/${cwd}`)
  assert.equal(opened.length, 2)
})
