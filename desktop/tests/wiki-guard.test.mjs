import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import { createRequire, Module } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const sourcePath = fileURLToPath(new URL('../src/main/storage/file-store.ts', import.meta.url))
const mod = new Module(sourcePath)
mod.filename = sourcePath
mod.paths = Module._nodeModulePaths(path.dirname(sourcePath))
mod._compile(ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText, sourcePath)
const { BotFileStore } = mod.exports

test('Pi guard permits Wiki reads and blocks direct writes to managed pages', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-guard-'))
  try {
    const source = fs.readFileSync(new BotFileStore(dir).ensurePiGuardExtension(), 'utf8')
    let onToolCall
    const env = {
      BOT_CHAT_WIKI_INDEX_PATHS: JSON.stringify(['/tmp/wiki/MEMORY.md']),
      BOT_CHAT_TOOL_POLICY: JSON.stringify({ mode: 'allow-all', allowTools: [], denyTools: [] }),
    }
    const context = { process: { env }, console }
    vm.runInNewContext(source.replace('export default function (pi)', 'globalThis.register = function (pi)'), context)
    context.register({ on(_name, callback) { onToolCall = callback } })
    assert.equal(await onToolCall({ toolName: 'read', input: { path: '/tmp/wiki/role.md' } }), undefined)
    assert.equal(await onToolCall({ toolName: 'bash', input: { command: 'cat /tmp/wiki/MEMORY.md' } }), undefined)
    assert.equal((await onToolCall({ toolName: 'write', input: { path: '/tmp/wiki/role.md' } })).block, true)
    assert.equal((await onToolCall({ toolName: 'bash', input: { command: 'printf x > /tmp/wiki/role.md' } })).block, true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
