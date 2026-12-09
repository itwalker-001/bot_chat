import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTs } from './helpers/load-ts.mjs'

const { SshPool } = loadTs('../src/main/runtime/ssh-pool.ts', { baseUrl: import.meta.url })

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
