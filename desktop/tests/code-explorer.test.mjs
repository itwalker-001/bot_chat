import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const esbuild = require(path.resolve(__dirname, '../node_modules/esbuild'))

async function loadTs(relPath) {
  const absPath = path.resolve(__dirname, relPath)
  const out = await esbuild.build({
    entryPoints: [absPath],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    external: ['electron', 'ssh2', 'better-sqlite3', 'node-pty'],
  })
  const mod = { exports: {} }
  const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', out.outputFiles[0].text)
  fn(require, mod, mod.exports, absPath, path.dirname(absPath))
  return mod.exports
}

const {
  normalizeRelativeSubpath,
  parseRemoteListOutput,
  listProjectDirectory,
  readProjectFile,
  MAX_EXPLORER_TEXT_BYTES,
} = await loadTs('../src/main/runtime/code-explorer.ts')

const LOCAL_HOST = {
  id: 'local',
  name: 'Local',
  kind: 'local',
  status: 'connected',
}

test('normalizeRelativeSubpath rejects traversal and absolute paths', () => {
  assert.equal(normalizeRelativeSubpath(undefined), '')
  assert.equal(normalizeRelativeSubpath(''), '')
  assert.equal(normalizeRelativeSubpath('.'), '')
  assert.equal(normalizeRelativeSubpath('src/renderer/App.tsx'), 'src/renderer/App.tsx')
  assert.equal(normalizeRelativeSubpath('./src//components/'), 'src/components')
  assert.equal(normalizeRelativeSubpath('..\\etc\\passwd'), null)
  assert.equal(normalizeRelativeSubpath('src/../../secret'), null)
  assert.equal(normalizeRelativeSubpath('/etc/passwd'), null)
  assert.equal(normalizeRelativeSubpath('~/foo'), null)
})

test('parseRemoteListOutput sorts dirs first and skips .git', () => {
  const raw = [
    'f\tREADME.md',
    'd\t.git',
    'd\tsrc',
    'f\t.env',
    'd\tdocs',
    'l\tlink.txt',
  ].join('\n')
  const entries = parseRemoteListOutput(raw, 'desktop')
  assert.deepEqual(
    entries.map((e) => `${e.kind}:${e.path}:${e.isHidden}`),
    [
      'dir:desktop/docs:false',
      'dir:desktop/src:false',
      'file:desktop/.env:true',
      'symlink:desktop/link.txt:false',
      'file:desktop/README.md:false',
    ],
  )
})

test('listProjectDirectory and readProjectFile handle text, empty, binary, image, and too-large', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-explorer-'))
  try {
    fs.mkdirSync(path.join(tmpDir, '.git'))
    fs.mkdirSync(path.join(tmpDir, 'src'))
    fs.writeFileSync(path.join(tmpDir, 'src', 'hello.ts'), 'export const x = 1\n', 'utf8')
    fs.writeFileSync(path.join(tmpDir, 'empty.txt'), '')
    fs.writeFileSync(path.join(tmpDir, 'bin.dat'), Buffer.from([0x89, 0x50, 0x00, 0x47]))
    fs.writeFileSync(path.join(tmpDir, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    fs.writeFileSync(path.join(tmpDir, 'huge.log'), Buffer.alloc(MAX_EXPLORER_TEXT_BYTES + 16, 0x61))

    const rootRes = await listProjectDirectory(LOCAL_HOST, { cwd: tmpDir })
    assert.equal(rootRes.ok, true)
    assert.equal(rootRes.entries.some((e) => e.name === '.git'), false)
    assert.equal(rootRes.entries[0].name, 'src')
    assert.equal(rootRes.entries[0].kind, 'dir')

    const textRes = await readProjectFile(LOCAL_HOST, { cwd: tmpDir, relPath: 'src/hello.ts' })
    assert.equal(textRes.ok, true)
    assert.equal(textRes.kind, 'text')
    assert.equal(textRes.content, 'export const x = 1\n')

    const emptyRes = await readProjectFile(LOCAL_HOST, { cwd: tmpDir, relPath: 'empty.txt' })
    assert.equal(emptyRes.ok, true)
    assert.equal(emptyRes.kind, 'empty')

    const binRes = await readProjectFile(LOCAL_HOST, { cwd: tmpDir, relPath: 'bin.dat' })
    assert.equal(binRes.ok, true)
    assert.equal(binRes.kind, 'binary')

    const imgRes = await readProjectFile(LOCAL_HOST, { cwd: tmpDir, relPath: 'logo.png' })
    assert.equal(imgRes.ok, true)
    assert.equal(imgRes.kind, 'image')
    assert.ok(imgRes.imageDataUrl?.startsWith('data:image/png;base64,'))

    const largeRes = await readProjectFile(LOCAL_HOST, { cwd: tmpDir, relPath: 'huge.log' })
    assert.equal(largeRes.ok, true)
    assert.equal(largeRes.kind, 'too-large')

    const escapeRes = await readProjectFile(LOCAL_HOST, { cwd: tmpDir, relPath: '../outside.txt' })
    assert.equal(escapeRes.ok, false)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
