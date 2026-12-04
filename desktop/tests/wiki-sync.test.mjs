import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire, Module } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const sourcePath = fileURLToPath(new URL('../src/main/runtime/ssh-pool.ts', import.meta.url))
const mod = new Module(sourcePath)
mod.filename = sourcePath
mod.paths = Module._nodeModulePaths(path.dirname(sourcePath))
const originalRequire = mod.require.bind(mod)
mod.require = (id) => id === './path-resolver' ? { expandTilde: (value) => value } : originalRequire(id)
mod._compile(ts.transpileModule(readFileSync(sourcePath, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText, sourcePath)
const { SshPool } = mod.exports

function fakePool(files) {
  const pool = Object.create(SshPool.prototype)
  pool.syncFingerprints = new Map()
  pool.wikiSyncs = new Map()
  pool.remotePaths = new Map()
  pool.remoteHomes = new Map()
  pool.execCommand = async (_host, cmd) => ({ code: 0, stdout: cmd.startsWith('cat ') ? JSON.stringify(['MEMORY.md', 'old.md']) : '', stderr: '' })
  pool.publishWikiPage = async (_host, target, body) => { files.set(target, body) }
  pool.openSftp = async () => ({
    unlink(target, cb) {
      if (!files.has(target)) return cb(Object.assign(new Error('missing'), { code: 2 }))
      files.delete(target)
      cb(null)
    },
    end() {},
  })
  return pool
}

test('a partially completed remote Wiki delete is safe to retry', async () => {
  const files = new Map([['/wiki/old.md', 'obsolete']])
  const pool = fakePool(files)
  pool.publishWikiPage = async (_host, target, body) => {
    if (target.endsWith('.wiki-pages.json') && !pool.failed) {
      pool.failed = true
      throw new Error('connection dropped')
    }
    files.set(target, body)
  }
  const pages = { 'MEMORY.md': '# Index' }
  await assert.rejects(pool.syncWikiPages('h', '/wiki', pages), /connection dropped/)
  assert.equal(files.has('/wiki/old.md'), false)
  await pool.syncWikiPages('h', '/wiki', pages)
  assert.equal(files.get('/wiki/.wiki-pages.json'), JSON.stringify(['MEMORY.md']))
  await pool.syncWikiPages('h', '/wiki', pages)
})
