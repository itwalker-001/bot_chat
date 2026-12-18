import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import ssh2 from 'ssh2'
import { loadTs } from './helpers/load-ts.mjs'

const { SshPool } = loadTs('../src/main/runtime/ssh-pool.ts')
const { HostsRegistry } = loadTs('../src/main/storage/hosts-registry.ts')

function makeRegistry(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-test-ssh-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const registry = new HostsRegistry(dir, { encrypt: s => s, decrypt: s => s })
  return { dir, registry }
}

const draft = { name: 'example', host: '127.0.0.1', port: '22', username: 'test', authMethod: 'password' }

test('SSH test authenticates a separate connection without saving or disturbing a live session', { timeout: 10000 }, async t => {
  const { dir, registry } = makeRegistry(t)
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const server = new ssh2.Server({ hostKeys: [privateKey.export({ type: 'pkcs1', format: 'pem' })] })
  let accepted = 0
  const clients = new Set()
  server.on('connection', client => {
    clients.add(client)
    client.on('close', () => clients.delete(client))
    client.on('authentication', ctx => {
      if (ctx.method !== 'password' || ctx.username !== 'test' || ctx.password !== 'fixture') return ctx.reject()
      accepted++
      ctx.accept()
    })
  })
  const statuses = []
  const pool = new SshPool(registry, (_, status) => statuses.push(status))
  t.after(() => {
    pool.disconnectAll()
    for (const client of clients) client.end()
    server.close()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const input = { ...draft, port: String(server.address().port), password: 'fixture' }
  await pool.testConnection(input)
  assert.equal(registry.list().hosts.length, 1)
  const { host } = registry.upsert(input)
  const live = await pool.connect(host.id)
  const before = fs.readFileSync(path.join(dir, 'hosts.json'), 'utf8')
  const edit = { ...input, id: host.id, password: undefined }
  await pool.testConnection(edit)
  await assert.rejects(pool.testConnection({ ...edit, password: 'invalid' }), /authentication methods failed/)
  assert.equal(accepted, 3)
  assert.equal(await pool.connect(host.id), live)
  assert.deepEqual(statuses, ['connecting', 'connected'])
  assert.equal(fs.readFileSync(path.join(dir, 'hosts.json'), 'utf8'), before)
})

test('saved password is scoped to the original SSH target and jump host', async t => {
  const { registry } = makeRegistry(t)
  const { host } = registry.upsert({ ...draft, password: 'fixture' })
  const pool = new SshPool(registry, assert.fail)
  for (const change of [{ port: '2222' }, { host: 'other' }, { username: 'other' }, { proxyJump: 'jump' }]) {
    const edit = { ...draft, id: host.id, ...change }
    await assert.rejects(pool.testConnection(edit), /密码/)
    assert.throws(() => registry.upsert(edit), /密码/)
  }
  await assert.rejects(pool.testConnection({ ...draft, password: 'fixture', port: 'oops' }), /端口/)
})

test('key authentication through ProxyJump closes both temporary clients even on failure', async t => {
  const { dir, registry } = makeRegistry(t)
  const keyPath = path.join(dir, 'mock-key')
  fs.writeFileSync(keyPath, 'mock')
  const input = { ...draft, authMethod: 'key', keyPath, proxyJump: 'user@jump:2222' }
  const { host } = registry.upsert({ ...input, passphrase: 'fixture' })
  const calls = []
  let closed = 0
  class Client extends EventEmitter {
    connect(config) {
      calls.push(config)
      if (config.sock && config.passphrase !== 'fixture') this.emit('error', new Error('invalid passphrase'))
      else this.emit('ready')
    }
    forwardOut(_src, _port, target, port, cb) { cb(null, { target, port }) }
    end() { closed++ }
  }
  const { SshPool: Pool } = loadTs('../src/main/runtime/ssh-pool.ts', { mocks: { ssh2: { Client } } })
  const pool = new Pool(registry, assert.fail)
  await pool.testConnection({ ...input, id: host.id })
  assert.equal(calls[0].host, 'jump')
  assert.equal(calls[0].port, 2222)
  assert.equal(calls[0].username, 'user')
  assert.deepEqual(calls[1].sock, { target: draft.host, port: 22 })
  assert.equal(calls[1].passphrase, 'fixture')
  assert.equal(closed, 2)
  await assert.rejects(pool.testConnection({ ...input, passphrase: 'invalid' }), /invalid passphrase/)
  assert.equal(closed, 4)
})

test('password auth falls back to keyboard-interactive for servers like ESXi', { timeout: 10000 }, async t => {
  const { registry } = makeRegistry(t)
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const server = new ssh2.Server({ hostKeys: [privateKey.export({ type: 'pkcs1', format: 'pem' })] })
  let accepted = 0
  let promptCalls = 0
  const clients = new Set()
  server.on('connection', client => {
    clients.add(client)
    client.on('close', () => clients.delete(client))
    client.on('authentication', ctx => {
      if (ctx.method !== 'keyboard-interactive') {
        return ctx.reject(['publickey', 'keyboard-interactive'])
      }
      if (ctx.username !== 'test') return ctx.reject(['publickey', 'keyboard-interactive'])
      ctx.prompt('Password: ', answers => {
        promptCalls++
        if (answers[0] === 'fixture') {
          accepted++
          ctx.accept()
        } else {
          ctx.reject(['publickey', 'keyboard-interactive'])
        }
      })
    })
  })
  const pool = new SshPool(registry, () => {})
  t.after(() => {
    pool.disconnectAll()
    for (const client of clients) client.end()
    server.close()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const input = { ...draft, port: String(server.address().port), password: 'fixture' }
  await pool.testConnection(input)
  const { host } = registry.upsert(input)
  await pool.connect(host.id)
  assert.equal(accepted, 2)
  await assert.rejects(
    pool.testConnection({ ...input, id: host.id, password: 'wrong' }),
    /authentication methods failed/,
  )
  assert.equal(promptCalls, 3)
})

test('SshPool auto-reconnects after unexpected drop when host comes back online', { timeout: 5000 }, async t => {
  const { registry } = makeRegistry(t)
  const { host } = registry.upsert({ ...draft, password: 'fixture' })
  const statuses = []
  let attempts = 0
  let firstClient
  class MockClient extends EventEmitter {
    connect() {
      attempts++
      queueMicrotask(() => {
        if (attempts === 1) {
          firstClient = this
          this.emit('ready')
        } else if (attempts <= 3) {
          this.emit('error', new Error('connect ECONNREFUSED 127.0.0.1:22'))
        } else {
          this.emit('ready')
        }
      })
    }
    end() {}
  }
  const { SshPool: Pool } = loadTs('../src/main/runtime/ssh-pool.ts', { mocks: { ssh2: { Client: MockClient } } })
  let resolveReconnected
  let keepAlive
  const reconnected = new Promise((resolve, reject) => {
    resolveReconnected = resolve
    keepAlive = setTimeout(() => reject(new Error('timed out waiting for reconnect')), 2000)
  })
  t.after(() => clearTimeout(keepAlive))
  const pool = new Pool(registry, (_id, status) => {
    statuses.push(status)
    if (status === 'connected' && attempts >= 4) {
      clearTimeout(keepAlive)
      resolveReconnected()
    }
  }, { reconnectDelaysMs: [15, 15, 15] })
  t.after(() => pool.disconnectAll())

  await pool.connect(host.id)
  assert.equal(pool.isConnected(host.id), true)

  // Simulate host reboot/shutdown dropping the active socket
  firstClient.emit('close')
  assert.equal(pool.isConnected(host.id), false)
  assert.equal(pool.hasAutoReconnect(host.id), true)

  await reconnected
  assert.equal(pool.isConnected(host.id), true)
  assert.equal(attempts, 4)
  assert.deepEqual(statuses, ['connecting', 'connected', 'disconnected', 'connected'])
})

test('SshPool stops auto-reconnect on manual disconnect or auth failure', { timeout: 5000 }, async t => {
  const { registry } = makeRegistry(t)
  const { host } = registry.upsert({ ...draft, password: 'fixture' })
  let attempts = 0
  let activeClient
  class MockClient extends EventEmitter {
    connect() {
      attempts++
      queueMicrotask(() => {
        if (attempts === 1) {
          activeClient = this
          this.emit('ready')
        } else {
          const err = new Error('All configured authentication methods failed')
          err.level = 'client-authentication'
          this.emit('error', err)
        }
      })
    }
    end() {}
  }
  const { SshPool: Pool } = loadTs('../src/main/runtime/ssh-pool.ts', { mocks: { ssh2: { Client: MockClient } } })
  const pool = new Pool(registry, () => {}, { reconnectDelaysMs: [15, 15] })
  t.after(() => pool.disconnectAll())

  await pool.connect(host.id)
  activeClient.emit('close')
  await new Promise(r => setTimeout(r, 80))
  // Auth failure must stop retrying immediately after a single attempt
  assert.equal(attempts, 2)
  assert.equal(pool.hasAutoReconnect(host.id), false)

  // Manual disconnect must never schedule reconnect
  attempts = 0
  await pool.connect(host.id)
  pool.disconnect(host.id)
  activeClient.emit('close')
  await new Promise(r => setTimeout(r, 50))
  assert.equal(attempts, 1)
  assert.equal(pool.hasAutoReconnect(host.id), false)
})
