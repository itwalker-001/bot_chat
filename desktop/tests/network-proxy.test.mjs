// Run via `npm test network-proxy`. Covers the shared local-proxy validation helpers and the
// bootstrap persistence of proxy URLs that carry credentials.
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

const { normalizeProxyUrl, splitProxyCredentials, redactProxyUrl, proxyUrlHasCredentials } = loadTs(
  '../src/shared/network-proxy.ts',
)
const { BootstrapStorage } = loadTs('../src/main/storage/bootstrap.ts')

const cipher = {
  encrypt: (plain) => `enc:${Buffer.from(plain, 'utf-8').toString('base64')}`,
  decrypt: (stored) => Buffer.from(stored.slice(4), 'base64').toString('utf-8'),
}

test('normalizeProxyUrl accepts supported schemes and trims input', () => {
  assert.deepEqual(normalizeProxyUrl('  http://127.0.0.1:7890 '), { ok: true, value: 'http://127.0.0.1:7890' })
  assert.deepEqual(normalizeProxyUrl('socks5://127.0.0.1:1080'), { ok: true, value: 'socks5://127.0.0.1:1080' })
  assert.deepEqual(normalizeProxyUrl('socks4://10.0.0.1:1080'), { ok: true, value: 'socks4://10.0.0.1:1080' })
  assert.deepEqual(normalizeProxyUrl(''), { ok: true, value: '' })
  assert.deepEqual(normalizeProxyUrl(undefined), { ok: true, value: '' })
})

test('normalizeProxyUrl rejects scheme-less, unsupported and malformed input', () => {
  for (const bad of ['127.0.0.1:7890', 'ftp://h:1', 'http://', 'http://a b:1', 'http://h:1\nX: y', 'not a url']) {
    assert.equal(normalizeProxyUrl(bad).ok, false, bad)
  }
  assert.equal(normalizeProxyUrl(`http://${'a'.repeat(3000)}`).ok, false)
})

test('credentials are split out of proxyRules and decoded', () => {
  const { proxyRules, credentials } = splitProxyCredentials('http://us%40er:p%3Ass@Proxy.example:8080')
  assert.equal(proxyRules, 'http://proxy.example:8080')
  assert.deepEqual(credentials, { host: 'proxy.example', port: 8080, username: 'us@er', password: 'p:ss' })
  assert.deepEqual(splitProxyCredentials('http://proxy.example').credentials, null)
  assert.equal(splitProxyCredentials('http://u:p@proxy.example').credentials.port, 80)
})

test('redactProxyUrl masks credentials', () => {
  assert.equal(redactProxyUrl('http://alice:secret@h:1'), 'http://***:***@h:1')
  assert.equal(redactProxyUrl('http://h:1'), 'http://h:1')
  assert.equal(proxyUrlHasCredentials('http://a:b@h:1'), true)
  assert.equal(proxyUrlHasCredentials('http://h:1'), false)
})

function tmpDirs() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-bootstrap-proxy-'))
  return { userData: path.join(root, 'userData'), data: path.join(root, 'data') }
}

test('proxy URLs with credentials are encrypted in bootstrap.json and round-trip', () => {
  const { userData, data } = tmpDirs()
  const b = new BootstrapStorage(userData, data, cipher)
  b.setProxy({ enabled: true, url: 'http://alice:secret@10.0.0.1:7890', noProxy: 'localhost' })
  const raw = fs.readFileSync(path.join(userData, 'bootstrap.json'), 'utf-8')
  assert.equal(raw.includes('secret'), false)
  const reloaded = new BootstrapStorage(userData, data, cipher).getProxy()
  assert.deepEqual(reloaded, { enabled: true, url: 'http://alice:secret@10.0.0.1:7890', noProxy: 'localhost' })
})

test('credential-free proxy URLs stay readable on disk', () => {
  const { userData, data } = tmpDirs()
  new BootstrapStorage(userData, data, cipher).setProxy({ enabled: true, url: 'http://10.0.0.1:7890', noProxy: 'localhost' })
  assert.equal(fs.readFileSync(path.join(userData, 'bootstrap.json'), 'utf-8').includes('http://10.0.0.1:7890'), true)
})

test('legacy plaintext credentials are re-written encrypted on load', () => {
  const { userData, data } = tmpDirs()
  fs.mkdirSync(userData, { recursive: true })
  fs.writeFileSync(
    path.join(userData, 'bootstrap.json'),
    JSON.stringify({
      dataDir: data,
      version: 1,
      proxy: { enabled: true, url: 'http://alice:secret@10.0.0.1:7890', noProxy: 'localhost' },
    }),
  )
  const b = new BootstrapStorage(userData, data, cipher)
  assert.equal(b.getProxy().url, 'http://alice:secret@10.0.0.1:7890')
  assert.equal(fs.readFileSync(path.join(userData, 'bootstrap.json'), 'utf-8').includes('secret'), false)
})
