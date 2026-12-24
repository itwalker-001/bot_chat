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

test('local explorer blocks symlink escapes outside project root', async () => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-explorer-link-'))
  const rootDir = path.join(baseDir, 'project')
  const outsideDir = path.join(baseDir, 'outside')
  try {
    fs.mkdirSync(path.join(rootDir, 'src'), { recursive: true })
    fs.mkdirSync(outsideDir)
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'top-secret\n', 'utf8')
    fs.writeFileSync(path.join(rootDir, 'src', 'inner.ts'), 'export {}\n', 'utf8')
    fs.symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(rootDir, 'link-out.txt'))
    fs.symlinkSync(outsideDir, path.join(rootDir, 'dir-out'))
    fs.symlinkSync(path.join(rootDir, 'src', 'inner.ts'), path.join(rootDir, 'link-in.ts'))
    fs.symlinkSync(path.join(rootDir, 'src'), path.join(rootDir, 'dir-in'))

    const rootRes = await listProjectDirectory(LOCAL_HOST, { cwd: rootDir })
    assert.equal(rootRes.ok, true)
    const kinds = Object.fromEntries(rootRes.entries.map((e) => [e.name, e.kind]))
    assert.equal(kinds['dir-out'], 'symlink')
    assert.equal(kinds['dir-in'], 'dir')
    assert.equal(kinds['link-out.txt'], 'symlink')

    const outFile = await readProjectFile(LOCAL_HOST, { cwd: rootDir, relPath: 'link-out.txt' })
    assert.equal(outFile.ok, false)
    assert.match(outFile.error, /超出/)

    const outDir = await listProjectDirectory(LOCAL_HOST, { cwd: rootDir, relPath: 'dir-out' })
    assert.equal(outDir.ok, false)
    const outNested = await readProjectFile(LOCAL_HOST, { cwd: rootDir, relPath: 'dir-out/secret.txt' })
    assert.equal(outNested.ok, false)

    const inFile = await readProjectFile(LOCAL_HOST, { cwd: rootDir, relPath: 'link-in.ts' })
    assert.equal(inFile.ok, true)
    assert.equal(inFile.content, 'export {}\n')
    const inDir = await listProjectDirectory(LOCAL_HOST, { cwd: rootDir, relPath: 'dir-in' })
    assert.equal(inDir.ok, true)
    assert.deepEqual(inDir.entries.map((e) => e.name), ['inner.ts'])
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true })
  }
})

test('remote explorer commands block symlink escapes (executed via local sh)', async () => {
  const { spawnSync } = await import('node:child_process')
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-explorer-remote-'))
  const rootDir = path.join(baseDir, 'project')
  const outsideDir = path.join(baseDir, 'outside')
  const fakePool = {
    isConnected: () => true,
    execCommand: async (_id, cmd) => {
      const res = spawnSync('sh', ['-c', cmd], { encoding: 'utf8' })
      return { code: res.status ?? 1, stdout: res.stdout, stderr: res.stderr }
    },
  }
  const REMOTE_HOST = { id: 'r1', name: 'Remote', kind: 'remote', status: 'connected' }
  try {
    fs.mkdirSync(path.join(rootDir, 'src'), { recursive: true })
    fs.mkdirSync(outsideDir)
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'top-secret\n', 'utf8')
    fs.writeFileSync(path.join(rootDir, 'src', 'inner.ts'), 'export {}\n', 'utf8')
    fs.symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(rootDir, 'link-out.txt'))
    fs.symlinkSync(outsideDir, path.join(rootDir, 'dir-out'))

    const inFile = await readProjectFile(REMOTE_HOST, { cwd: rootDir, relPath: 'src/inner.ts' }, fakePool)
    assert.equal(inFile.ok, true)
    assert.equal(inFile.content, 'export {}\n')

    const outFile = await readProjectFile(REMOTE_HOST, { cwd: rootDir, relPath: 'link-out.txt' }, fakePool)
    assert.equal(outFile.ok, false)
    assert.match(outFile.error, /超出/)

    const missing = await readProjectFile(REMOTE_HOST, { cwd: rootDir, relPath: 'nope.txt' }, fakePool)
    assert.equal(missing.ok, false)
    assert.match(missing.error, /不存在/)

    const inDir = await listProjectDirectory(REMOTE_HOST, { cwd: rootDir, relPath: 'src' }, fakePool)
    assert.equal(inDir.ok, true)
    assert.deepEqual(inDir.entries.map((e) => e.name), ['inner.ts'])

    const outDir = await listProjectDirectory(REMOTE_HOST, { cwd: rootDir, relPath: 'dir-out' }, fakePool)
    assert.equal(outDir.ok, false)
    assert.match(outDir.error, /超出/)
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true })
  }
})
