// Per-host proxy fields were removed; legacy records must be cleaned on load and never exposed.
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

function writeLegacyFile(dir) {
  fs.writeFileSync(
    path.join(dir, 'hosts.json'),
    JSON.stringify({
      activeHostId: 'local',
      hosts: [
        { id: 'local', name: '本机', kind: 'local', status: 'connected' },
        {
          id: 'r1',
          name: 'r1',
          kind: 'remote',
          host: '10.0.0.9',
          port: '22',
          username: 'root',
          authMethod: 'password',
          proxyJump: 'jump@bastion',
          proxyUrl: 'http://10.0.0.5:7890',
          proxyNoProxy: 'localhost',
        },
        {
          id: 'r2',
          name: 'r2',
          kind: 'remote',
          host: '10.0.0.10',
          port: '22',
          username: 'root',
          authMethod: 'password',
          encryptedProxyUrl: 'enc:c2VjcmV0',
        },
      ],
    }),
  )
}

test('legacy per-host proxy fields are stripped from memory and from disk on load', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-hosts-legacy-'))
  writeLegacyFile(dir)
  const registry = new HostsRegistry(dir, cipher)
  for (const h of registry.list().hosts) {
    assert.equal('proxyUrl' in h, false)
    assert.equal('proxyNoProxy' in h, false)
  }
  const raw = fs.readFileSync(path.join(dir, 'hosts.json'), 'utf-8')
  assert.equal(/proxyUrl|proxyNoProxy|encryptedProxyUrl/.test(raw), false)
})

test('stripping legacy proxy fields keeps ProxyJump (an SSH-level setting)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-hosts-legacy-'))
  writeLegacyFile(dir)
  const registry = new HostsRegistry(dir, cipher)
  assert.equal(registry.getHost('r1').proxyJump, 'jump@bastion')
})

test('upsert ignores proxy fields from older callers', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-hosts-legacy-'))
  const registry = new HostsRegistry(dir, cipher)
  const { host } = registry.upsert({
    name: 'r',
    host: '10.0.0.9',
    port: '22',
    username: 'root',
    authMethod: 'password',
    password: 'x',
    proxyUrl: 'http://10.0.0.5:7890',
  })
  assert.equal('proxyUrl' in host, false)
  assert.equal(/proxyUrl/.test(fs.readFileSync(path.join(dir, 'hosts.json'), 'utf-8')), false)
})
