// Run via `npm test remote-env` (Electron Node runtime through scripts/run-tests.mjs).
import assert from 'node:assert/strict'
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

const {
  DEFAULT_REMOTE_NO_PROXY,
  buildRemoteEnvPrefix,
  buildRemoteProxyEnv,
  isProxyBypassed,
  normalizeProxyUrl,
  renderRemoteEnvPrefix,
} = loadTs('../src/main/runtime/remote-env.ts')

const localHost = { id: 'local', name: '本机', kind: 'local', status: 'connected' }
const remoteHost = (extra = {}) =>
  ({ id: 'remote-1', name: '远程', kind: 'remote', status: 'connected', ...extra })

test('local hosts never get a remote proxy env', () => {
  assert.deepEqual(buildRemoteProxyEnv({ ...localHost, proxyUrl: 'http://10.0.0.5:7890' }), {})
})

test('remote host without proxyUrl stays on direct connection', () => {
  assert.deepEqual(buildRemoteProxyEnv(remoteHost()), {})
  assert.deepEqual(buildRemoteProxyEnv(remoteHost({ proxyUrl: '   ' })), {})
})

test('remote proxy env exports upper/lowercase variants and default NO_PROXY', () => {
  const env = buildRemoteProxyEnv(remoteHost({ proxyUrl: ' http://10.0.0.5:7890 ' }))
  assert.deepEqual(env, {
    HTTP_PROXY: 'http://10.0.0.5:7890',
    HTTPS_PROXY: 'http://10.0.0.5:7890',
    ALL_PROXY: 'http://10.0.0.5:7890',
    http_proxy: 'http://10.0.0.5:7890',
    https_proxy: 'http://10.0.0.5:7890',
    all_proxy: 'http://10.0.0.5:7890',
    NO_PROXY: DEFAULT_REMOTE_NO_PROXY,
    no_proxy: DEFAULT_REMOTE_NO_PROXY,
  })
})

test('remote proxy env honors a custom NO_PROXY list', () => {
  const env = buildRemoteProxyEnv(
    remoteHost({ proxyUrl: 'socks5://127.0.0.1:1080', proxyNoProxy: 'localhost,relay.internal' }),
  )
  assert.equal(env.NO_PROXY, 'localhost,relay.internal')
  assert.equal(env.no_proxy, 'localhost,relay.internal')
})

test('invalid stored proxy URLs fall back to direct connection instead of throwing', () => {
  assert.deepEqual(buildRemoteProxyEnv(remoteHost({ proxyUrl: 'ftp://10.0.0.5:21' })), {})
  assert.deepEqual(buildRemoteProxyEnv(remoteHost({ proxyUrl: 'not a url' })), {})
  assert.deepEqual(buildRemoteProxyEnv(remoteHost({ proxyUrl: 'http://10.0.0.5:7890\nrm -rf /' })), {})
})

test('normalizeProxyUrl validates schemes and trims input', () => {
  assert.equal(normalizeProxyUrl(undefined), '')
  assert.equal(normalizeProxyUrl('  '), '')
  assert.equal(normalizeProxyUrl(' http://10.0.0.5:7890 '), 'http://10.0.0.5:7890')
  assert.equal(normalizeProxyUrl('https://proxy.internal:8443'), 'https://proxy.internal:8443')
  assert.equal(normalizeProxyUrl('socks5://127.0.0.1:1080'), 'socks5://127.0.0.1:1080')
  assert.throws(() => normalizeProxyUrl('ftp://10.0.0.5:21'), /仅支持/)
  assert.throws(() => normalizeProxyUrl('http://'), /格式无效|缺少主机名/)
  assert.throws(() => normalizeProxyUrl('http://a\nb:1'), /控制字符/)
})

test('env prefix shell-quotes values, including embedded single quotes', () => {
  assert.equal(renderRemoteEnvPrefix({ TOKEN: `a'b` }), `export TOKEN='a'\\''b'; `)
  assert.equal(renderRemoteEnvPrefix({ PATH_EXTRA: '/usr/local/bin:/opt/bin' }), `export PATH_EXTRA='/usr/local/bin:/opt/bin'; `)
})

test('env prefix keeps empty-string values so inherited keys can be cleared', () => {
  assert.equal(renderRemoteEnvPrefix({ ANTHROPIC_API_KEY: '' }), `export ANTHROPIC_API_KEY=''; `)
})

test('env prefix drops invalid variable names and undefined values', () => {
  assert.equal(renderRemoteEnvPrefix({ 'BAD KEY': 'x', GOOD: 'y', MISSING: undefined }), `export GOOD='y'; `)
  assert.equal(renderRemoteEnvPrefix(undefined), '')
})

test('adapter env is merged on top of proxy env', () => {
  const prefix = buildRemoteEnvPrefix(remoteHost({ proxyUrl: 'http://10.0.0.5:7890' }), {
    HTTPS_PROXY: 'http://override.internal:8080',
    ANTHROPIC_BASE_URL: 'https://relay.internal',
  })
  assert.match(prefix, /export HTTPS_PROXY='http:\/\/override\.internal:8080'; /)
  assert.match(prefix, /export HTTP_PROXY='http:\/\/10\.0\.0\.5:7890'; /)
  assert.match(prefix, /export ANTHROPIC_BASE_URL='https:\/\/relay\.internal'; /)
})

test('host without proxy only renders adapter env', () => {
  assert.equal(
    buildRemoteEnvPrefix(remoteHost(), { GEMINI_API_KEY: 'k' }),
    `export GEMINI_API_KEY='k'; `,
  )
})

test('isProxyBypassed matches localhost defaults, exact hosts and subdomains', () => {
  assert.equal(isProxyBypassed('http://localhost:8080/x'), true)
  assert.equal(isProxyBypassed('http://127.0.0.1:8080/x'), true)
  assert.equal(isProxyBypassed('http://[::1]:8080/x'), true)
  assert.equal(isProxyBypassed('https://relay.internal/v1', 'localhost,relay.internal'), true)
  assert.equal(isProxyBypassed('https://api.relay.internal/v1', '.relay.internal'), true)
  assert.equal(isProxyBypassed('https://api.relay.internal/v1', '*.relay.internal'), true)
  assert.equal(isProxyBypassed('https://api.openai.com/v1', 'localhost,relay.internal'), false)
  assert.equal(isProxyBypassed('https://anything.example', '*'), true)
  assert.equal(isProxyBypassed('not a url', 'localhost'), false)
})

test('isProxyBypassed honors NO_PROXY entries that carry a port', () => {
  assert.equal(isProxyBypassed('http://127.0.0.1:8080/x', '127.0.0.1:8080'), true)
  assert.equal(isProxyBypassed('http://127.0.0.1:9090/x', '127.0.0.1:8080'), false)
  assert.equal(isProxyBypassed('http://intranet:8080/x', '*.intranet:8080'), true)
  assert.equal(isProxyBypassed('http://[::1]:8080/x', '[::1]:8080'), true)
  assert.equal(isProxyBypassed('http://[::1]:9090/x', '[::1]:8080'), false)
  // Entries may spell out the protocol default port explicitly.
  assert.equal(isProxyBypassed('http://relay.internal/x', 'relay.internal:80'), true)
  assert.equal(isProxyBypassed('https://relay.internal/x', 'relay.internal:443'), true)
  assert.equal(isProxyBypassed('https://relay.internal/x', 'relay.internal:80'), false)
})
