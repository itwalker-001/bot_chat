import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-git-branch-bundle-'))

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

const { GitWorktreeService } = loadTs('../src/main/runtime/git-worktree.ts')

process.on('exit', () => {
  fs.rmSync(bundleDir, { recursive: true, force: true })
})

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf-8' }).trim()
}

test('GitWorktreeService lists, creates, and switches local branches safely', async () => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-git-branch-repo-'))
  try {
    git(repoDir, ['init', '-b', 'main'])
    git(repoDir, ['config', 'user.email', 'dev@example.com'])
    git(repoDir, ['config', 'user.name', 'Dev'])
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# hello\n', 'utf-8')
    git(repoDir, ['add', 'README.md'])
    git(repoDir, ['commit', '-m', 'init'])
    git(repoDir, ['branch', 'feat/alpha'])

    const svc = new GitWorktreeService()
    const localHost = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }

    // 1. List branches: current branch first
    const list1 = await svc.listBranches(localHost, repoDir)
    assert.equal(list1.ok, true)
    assert.equal(list1.current, 'main')
    assert.equal(list1.branches[0].name, 'main')
    assert.equal(list1.branches[0].current, true)
    assert.ok(list1.branches.some((b) => b.name === 'feat/alpha' && !b.isRemote))

    // 2. Switch to existing branch
    const sw = await svc.checkoutBranch(localHost, { cwd: repoDir, branch: 'feat/alpha' })
    assert.equal(sw.ok, true)
    assert.equal(sw.branch, 'feat/alpha')

    const cur = await svc.getCurrentBranch(localHost, repoDir)
    assert.equal(cur.isGitRepo, true)
    assert.equal(cur.branch, 'feat/alpha')

    // 3. Create and switch to a new branch
    const created = await svc.checkoutBranch(localHost, { cwd: repoDir, branch: 'feat/beta', create: true })
    assert.equal(created.ok, true)
    assert.equal(created.branch, 'feat/beta')

    // 4. Reject option-like branch names
    const bad = await svc.checkoutBranch(localHost, { cwd: repoDir, branch: '--force' })
    assert.equal(bad.ok, false)
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true })
  }
})
