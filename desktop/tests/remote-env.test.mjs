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

const { buildRemoteEnvPrefix, renderRemoteEnvPrefix } = loadTs('../src/main/runtime/remote-env.ts')

test('env prefix shell-quotes values, including embedded single quotes', () => {
  assert.equal(renderRemoteEnvPrefix({ A: "it's" }), `export A='it'\\''s'; `)
})

test('env prefix keeps empty-string values so inherited keys can be cleared', () => {
  assert.equal(renderRemoteEnvPrefix({ NO_PROXY: '' }), `export NO_PROXY=''; `)
})

test('env prefix drops invalid variable names and undefined values', () => {
  assert.equal(renderRemoteEnvPrefix({ 'BAD-NAME': 'x', OK: 'y', MISSING: undefined }), `export OK='y'; `)
})

test('remote env prefix never injects proxy variables on its own', () => {
  assert.equal(buildRemoteEnvPrefix(), '')
  assert.equal(buildRemoteEnvPrefix({ FOO: 'bar' }), `export FOO='bar'; `)
})
