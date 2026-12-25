import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-git-log-bundle-'))

function loadTs(relPath) {
  const outName = relPath.replace(/[^a-zA-Z0-9]/g, '_') + '.cjs'
  const outFile = path.join(bundleDir, outName)
  buildSync({
    entryPoints: [path.resolve(__dirname, relPath)],
    outfile: outFile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron', 'better-sqlite3', 'ssh2', 'node-pty'],
  })
  return require(outFile)
}

process.on('exit', () => {
  fs.rmSync(bundleDir, { recursive: true, force: true })
})

const { parseCommitNameStatusNumstat, parseGitLogOutput } = loadTs('../src/main/runtime/git-changes.ts')
const { GitWorktreeService } = loadTs('../src/main/runtime/git-worktree.ts')

const execFileAsync = promisify(execFile)

async function runLocalGit(cwd, args) {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout.trim()
}

// 1. Unit test pure parser: parseGitLogOutput
const sampleLog =
  [
    [
      'aaa1111',
      'aaa1111000000000000000000000000000000000',
      'bbb2222 ccc3333',
      'HEAD',
      'HEAD -> main, tag: v1.0.0',
      'Merge feat/a',
      '2026-12-22T10:00:00Z',
      '2026-12-22T09:50:00Z',
      'Alice',
      'alice@example.com',
    ].join('\x1f'),
    [
      'bbb2222',
      'bbb2222000000000000000000000000000000000',
      '',
      'refs/heads/feat/a',
      'feat/a',
      'Initial commit',
      '2026-12-21T10:00:00Z',
      '2026-12-21T10:00:00Z',
      'Bob',
      'bob@example.com',
    ].join('\x1f'),
  ].join('\x1e') + '\x1e'

const parsed = parseGitLogOutput(sampleLog, 'main')
assert.equal(parsed.length, 2)
assert.equal(parsed[0].hash, 'aaa1111')
assert.deepEqual(parsed[0].parents, ['bbb2222', 'ccc3333'])
assert.equal(parsed[0].branch, 'main')
assert.deepEqual(parsed[0].refs, ['HEAD -> main', 'tag: v1.0.0'])
assert.equal(parsed[1].branch, 'feat/a')
assert.deepEqual(parsed[1].parents, [])

// 2. Unit test pure parser: parseCommitNameStatusNumstat
const files = parseCommitNameStatusNumstat(
  'A\tsrc/new.ts\nM\tsrc/app.ts\nR100\tsrc/old.ts\tsrc/renamed.ts\nD\tsrc/gone.ts\n',
  '12\t0\tsrc/new.ts\n5\t3\tsrc/app.ts\n0\t0\tsrc/old.ts\tsrc/renamed.ts\n0\t8\tsrc/gone.ts\n',
)
assert.equal(files.length, 4)
assert.deepEqual(files[0], { path: 'src/new.ts', status: 'added', added: 12, removed: 0 })
assert.deepEqual(files[1], { path: 'src/app.ts', status: 'modified', added: 5, removed: 3 })
assert.deepEqual(files[2], { path: 'src/renamed.ts', oldPath: 'src/old.ts', status: 'renamed', added: 0, removed: 0 })
assert.deepEqual(files[3], { path: 'src/gone.ts', status: 'deleted', added: 0, removed: 8 })

// 3. Integration test via GitWorktreeService against a real temporary local git repo
const tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'botchat-git-log-'))
try {
  await runLocalGit(tmpDir, ['init', '-b', 'main'])
  await runLocalGit(tmpDir, ['config', 'user.name', 'Test User'])
  await runLocalGit(tmpDir, ['config', 'user.email', 'test@example.com'])

  await fsPromises.writeFile(path.join(tmpDir, 'README.md'), '# hello\n', 'utf-8')
  await runLocalGit(tmpDir, ['add', 'README.md'])
  await runLocalGit(tmpDir, ['commit', '-m', 'init readme'])

  await runLocalGit(tmpDir, ['checkout', '-b', 'feat/demo'])
  await fsPromises.writeFile(path.join(tmpDir, 'demo.txt'), 'line 1\nline 2\n', 'utf-8')
  await runLocalGit(tmpDir, ['add', 'demo.txt'])
  await runLocalGit(tmpDir, ['commit', '-m', 'add demo file'])

  await runLocalGit(tmpDir, ['checkout', 'main'])
  await fsPromises.writeFile(path.join(tmpDir, 'main.txt'), 'main line\n', 'utf-8')
  await runLocalGit(tmpDir, ['add', 'main.txt'])
  await runLocalGit(tmpDir, ['commit', '-m', 'update main'])

  const localHost = { id: 'local', kind: 'local', name: 'Local', status: 'connected' }
  const service = new GitWorktreeService()
  const logAll = await service.getLog(localHost, { cwd: tmpDir, scope: 'all', limit: 50 })
  assert.equal(logAll.ok, true)
  assert.equal(logAll.currentBranch, 'main')
  assert.equal(logAll.entries.length, 3)
  assert.equal(logAll.hasMore, false)
  assert.ok(logAll.entries.some((e) => e.branch === 'feat/demo' && e.message === 'add demo file'))

  const logCurrent = await service.getLog(localHost, { cwd: tmpDir, scope: 'current', limit: 50 })
  assert.equal(logCurrent.ok, true)
  assert.equal(logCurrent.entries.length, 2)
  assert.ok(logCurrent.entries.every((e) => e.branch === 'main'))

  const tip = logAll.entries[0]
  const detail = await service.getCommitDetail(localHost, { cwd: tmpDir, hash: tip.fullHash })
  assert.equal(detail.ok, true)
  assert.equal(detail.message, tip.message)
  assert.equal(detail.files.length, 1)
  assert.equal(detail.files[0].status, 'added')
} finally {
  await fsPromises.rm(tmpDir, { recursive: true, force: true })
}

console.log('git-log-graph tests passed')
