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

test('creating a worktree creates a new branch from the requested baseRef and rejects invalid or duplicate names', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-branch-worktree-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const repo = path.join(root, 'repo')
  fs.mkdirSync(repo)
  git(repo, ['init', '-b', 'main'])
  git(repo, ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', 'commit', '--allow-empty', '-m', 'first'])
  git(repo, ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', 'commit', '--allow-empty', '-m', 'second'])
  const svc = new GitWorktreeService()
  const host = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }

  // 1. Default baseRef uses HEAD and checks out the newly created branch
  const current = await svc.createWorktree(host, { repoCwd: repo, branchName: 'feat/login-flow' })
  assert.equal(current.ok, true, current.error)
  assert.equal(current.branch, 'feat/login-flow')
  assert.equal(path.basename(current.worktreePath), 'repo-feat-login-flow')
  assert.equal(git(current.worktreePath, ['rev-parse', 'HEAD']), git(repo, ['rev-parse', 'HEAD']))
  assert.equal(git(current.worktreePath, ['branch', '--show-current']), 'feat/login-flow')
  assert.equal(git(repo, ['branch', '--show-current']), 'main')

  // 2. Explicit baseRef starts the new branch at that exact commit even when invoked from a linked worktree
  const older = await svc.createWorktree(host, { repoCwd: current.worktreePath, branchName: 'fix/proxy-test', baseRef: 'main~1' })
  assert.equal(older.ok, true, older.error)
  assert.equal(older.branch, 'fix/proxy-test')
  assert.equal(path.dirname(older.worktreePath), path.dirname(current.worktreePath))
  assert.equal(path.basename(older.worktreePath), 'repo-fix-proxy-test')
  assert.equal(git(older.worktreePath, ['rev-parse', 'HEAD']), git(repo, ['rev-parse', 'main~1']))
  assert.equal(git(older.worktreePath, ['branch', '--show-current']), 'fix/proxy-test')

  // 3. Can branch from main even when invoked from a linked worktree
  const linked = await svc.createWorktree(host, { repoCwd: older.worktreePath, branchName: 'review-main', baseRef: 'main' })
  assert.equal(linked.ok, true, linked.error)
  assert.equal(linked.branch, 'review-main')
  assert.equal(path.dirname(linked.worktreePath), path.dirname(current.worktreePath))
  assert.equal(path.basename(linked.worktreePath), 'repo-review-main')
  assert.equal(git(linked.worktreePath, ['rev-parse', 'HEAD']), git(repo, ['rev-parse', 'main']))
  assert.equal(git(linked.worktreePath, ['branch', '--show-current']), 'review-main')

  // 4. Rejects duplicate and invalid branch names
  const dup = await svc.createWorktree(host, { repoCwd: repo, branchName: 'feat/login-flow' })
  assert.equal(dup.ok, false)
  assert.match(dup.error ?? '', /已存在/)

  const invalid = await svc.createWorktree(host, { repoCwd: repo, branchName: '--force' })
  assert.equal(invalid.ok, false)

  const invalidRef = await svc.createWorktree(host, { repoCwd: repo, branchName: 'bad..branch' })
  assert.equal(invalidRef.ok, false)
})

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

    // A branch checked out elsewhere belongs in the Worktree menu, not the checkout list.
    const proxyDir = path.join(repoDir, 'linked-proxy')
    git(repoDir, ['worktree', 'add', '-b', 'proxy', proxyDir])
    git(repoDir, ['update-ref', 'refs/remotes/origin/proxy', 'HEAD'])
    const mainList = await svc.listBranches(localHost, repoDir)
    assert.equal(mainList.current, 'main')
    assert.deepEqual(mainList.occupiedLocalBranches, ['proxy'])
    assert.ok(!mainList.branches.some(({ name }) => name === 'proxy' || name === 'origin/proxy'))
    assert.ok(mainList.branches.some(({ name }) => name === 'feat/alpha'))
    const proxyList = await svc.listBranches(localHost, proxyDir)
    assert.equal(proxyList.current, 'proxy')
    assert.deepEqual(proxyList.occupiedLocalBranches, ['main'])
    assert.ok(proxyList.branches.some(({ name, current }) => name === 'proxy' && current))
    // The primary directory stays the primary entry, even when inspecting a linked worktree.
    const mainInfo = await svc.inspect(localHost, repoDir)
    const proxyInfo = await svc.inspect(localHost, proxyDir)
    assert.notEqual(mainInfo.repoRoot, proxyInfo.repoRoot)
    for (const { worktrees } of [mainInfo, proxyInfo]) {
      assert.deepEqual(worktrees.filter(({ isMain }) => isMain).map(({ path, branch }) => [path, branch]), [[mainInfo.repoRoot, 'main']])
      assert.deepEqual(worktrees.filter(({ isMain }) => !isMain).map(({ path, branch }) => [path, branch]), [[proxyInfo.repoRoot, 'proxy']])
    }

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
