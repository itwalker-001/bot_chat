// Proxy settings persistence: plaintext for credential-free URLs, encrypted at rest otherwise.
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

const { HostsRegistry } = loadTs('../src/main/storage/hosts-registry.ts')

const cipher = {
  encrypt: (plain) => `enc:${Buffer.from(plain, 'utf-8').toString('base64')}`,
  decrypt: (stored) => {
    if (!stored.startsWith('enc:')) throw new Error('bad cipher')
    return Buffer.from(stored.slice(4), 'base64').toString('utf-8')
  },
}

function makeRegistry() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-hosts-proxy-'))
  return { dir, registry: new HostsRegistry(dir, cipher) }
}

const baseInput = {
  name: 'remote-1',
  host: '10.0.0.9',
  port: '22',
  username: 'root',
  authMethod: 'password',
  password: 'secret',
}

test('credential-free proxy URLs persist in plaintext and round-trip to the host config', () => {
  const { dir, registry } = makeRegistry()
  const { host } = registry.upsert({ ...baseInput, proxyUrl: ' http://10.0.0.5:7890 ' })
  assert.equal(host.proxyUrl, 'http://10.0.0.5:7890')
  assert.equal(registry.getHost(host.id).proxyUrl, 'http://10.0.0.5:7890')

  const raw = fs.readFileSync(path.join(dir, 'hosts.json'), 'utf-8')
  assert.match(raw, /"proxyUrl": "http:\/\/10\.0\.0\.5:7890"/)
  assert.doesNotMatch(raw, /encryptedProxyUrl/)
})

test('proxy URLs with credentials are encrypted at rest and decrypted for callers', () => {
  const { dir, registry } = makeRegistry()
  const proxyUrl = 'http://user:pass@10.0.0.5:7890'
  const { host } = registry.upsert({ ...baseInput, proxyUrl, proxyNoProxy: 'localhost,relay.internal' })

  assert.equal(host.proxyUrl, proxyUrl)
  assert.equal(host.proxyNoProxy, 'localhost,relay.internal')
  assert.equal(registry.getHost(host.id).proxyUrl, proxyUrl)

  const raw = fs.readFileSync(path.join(dir, 'hosts.json'), 'utf-8')
  assert.doesNotMatch(raw, /user:pass/)
  assert.match(raw, /"encryptedProxyUrl"/)
})

test('editing a host can clear the proxy and keeps NO_PROXY in sync', () => {
  const { dir, registry } = makeRegistry()
  const { host } = registry.upsert({ ...baseInput, proxyUrl: 'http://10.0.0.5:7890', proxyNoProxy: 'relay.internal' })

  const updated = registry.upsert({
    ...baseInput,
    id: host.id,
    proxyUrl: '',
    proxyNoProxy: '',
  })
  assert.equal(updated.host.proxyUrl, undefined)
  assert.equal(updated.host.proxyNoProxy, undefined)

  const raw = fs.readFileSync(path.join(dir, 'hosts.json'), 'utf-8')
  assert.doesNotMatch(raw, /"proxyUrl"/)
  assert.doesNotMatch(raw, /encryptedProxyUrl/)
})

test('changing a proxy URL with credentials replaces the stored ciphertext', () => {
  const { dir, registry } = makeRegistry()
  const { host } = registry.upsert({ ...baseInput, proxyUrl: 'http://user:pass@10.0.0.5:7890' })
  registry.upsert({ ...baseInput, id: host.id, proxyUrl: 'socks5://user2:pass2@10.0.0.6:1080' })

  const raw = fs.readFileSync(path.join(dir, 'hosts.json'), 'utf-8')
  assert.doesNotMatch(raw, /user:pass/)
  assert.doesNotMatch(raw, /user2:pass2/)
  assert.equal(registry.getHost(host.id).proxyUrl, 'socks5://user2:pass2@10.0.0.6:1080')
})
