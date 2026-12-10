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
const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-git-changes-bundle-'))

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

test('GitWorktreeService statusSummary, fileDiff, stage, unstage, and discard', async () => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-git-changes-repo-'))
  const nonRepoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-non-git-'))
  try {
    git(repoDir, ['init', '-b', 'main'])
    git(repoDir, ['config', 'user.email', 'dev@example.com'])
    git(repoDir, ['config', 'user.name', 'Dev'])
    fs.writeFileSync(path.join(repoDir, 'app.ts'), 'const a = 1\nconst b = 2\n', 'utf-8')
    git(repoDir, ['add', 'app.ts'])
    git(repoDir, ['commit', '-m', 'init'])

    const svc = new GitWorktreeService()
    const localHost = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }

    // 1. Non-git directory
    const nonGit = await svc.getStatusSummary(localHost, nonRepoDir)
    assert.equal(nonGit.isGitRepo, false)
    assert.equal(nonGit.entries.length, 0)

    // 2. Clean repo empty state
    const clean = await svc.getStatusSummary(localHost, repoDir)
    assert.equal(clean.isGitRepo, true)
    assert.equal(clean.branch, 'main')
    assert.equal(clean.entries.length, 0)

    // 3. Modify tracked file + create untracked text & binary files
    fs.writeFileSync(path.join(repoDir, 'app.ts'), 'const a = 1\nconst b = 3\nconst c = 4\n', 'utf-8')
    fs.writeFileSync(path.join(repoDir, 'new.txt'), 'hello\nworld\n', 'utf-8')
    fs.writeFileSync(path.join(repoDir, 'blob.bin'), Buffer.from([0x00, 0x01, 0x02, 0x03]))

    const dirty = await svc.getStatusSummary(localHost, repoDir)
    assert.equal(dirty.entries.length, 3)
    const modEntry = dirty.entries.find((e) => e.path === 'app.ts')
    assert.ok(modEntry)
    assert.equal(modEntry.area, 'unstaged')
    assert.equal(modEntry.status, 'modified')
    assert.equal(modEntry.added, 2)
    assert.equal(modEntry.removed, 1)

    // 4. Read text diff & binary diff
    const textDiff = await svc.getFileDiff(localHost, {
      cwd: repoDir,
      path: 'app.ts',
      area: 'unstaged',
      status: 'modified',
    })
    assert.equal(textDiff.ok, true)
    assert.equal(textDiff.kind, 'text')
    assert.equal(textDiff.oldContent, 'const a = 1\nconst b = 2\n')
    assert.equal(textDiff.newContent, 'const a = 1\nconst b = 3\nconst c = 4\n')

    const binDiff = await svc.getFileDiff(localHost, {
      cwd: repoDir,
      path: 'blob.bin',
      area: 'untracked',
      status: 'untracked',
    })
    assert.equal(binDiff.ok, true)
    assert.equal(binDiff.kind, 'binary')

    // 5. Stage -> Unstage -> Discard
    const stageRes = await svc.stageFiles(localHost, repoDir, ['app.ts'])
    assert.equal(stageRes.ok, true)
    const afterStage = await svc.getStatusSummary(localHost, repoDir)
    assert.ok(afterStage.entries.some((e) => e.path === 'app.ts' && e.area === 'staged'))

    const unstageRes = await svc.unstageFiles(localHost, repoDir, ['app.ts'])
    assert.equal(unstageRes.ok, true)
    const afterUnstage = await svc.getStatusSummary(localHost, repoDir)
    assert.ok(afterUnstage.entries.some((e) => e.path === 'app.ts' && e.area === 'unstaged'))

    const discardRes = await svc.discardFiles(localHost, repoDir, [
      { path: 'app.ts', area: 'unstaged', status: 'modified' },
      { path: 'new.txt', area: 'untracked', status: 'untracked' },
      { path: 'blob.bin', area: 'untracked', status: 'untracked' },
    ])
    assert.equal(discardRes.ok, true)

    const afterDiscard = await svc.getStatusSummary(localHost, repoDir)
    assert.equal(afterDiscard.entries.length, 0)

    // 6. Non-git directory file preview (relative & absolute paths)
    const svgContent = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="10"/></svg>\n'
    const nonGitSvg = path.join(nonRepoDir, 'skills-library-logo-wand.svg')
    fs.writeFileSync(nonGitSvg, svgContent, 'utf-8')

    const nonGitRelDiff = await svc.getFileDiff(localHost, {
      cwd: nonRepoDir,
      path: 'skills-library-logo-wand.svg',
      area: 'untracked',
      status: 'untracked',
    })
    assert.equal(nonGitRelDiff.ok, true)
    assert.equal(nonGitRelDiff.isGitRepo, false)
    assert.equal(nonGitRelDiff.kind, 'text')
    assert.equal(nonGitRelDiff.oldContent, undefined)
    assert.equal(nonGitRelDiff.newContent, svgContent)

    const nonGitAbsDiff = await svc.getFileDiff(localHost, {
      cwd: nonRepoDir,
      path: nonGitSvg,
      area: 'untracked',
      status: 'untracked',
    })
    assert.equal(nonGitAbsDiff.ok, true)
    assert.equal(nonGitAbsDiff.isGitRepo, false)
    assert.equal(nonGitAbsDiff.kind, 'text')
    assert.equal(nonGitAbsDiff.newContent, svgContent)

    // 7. Missing file in non-git directory returns friendly error (not git repo fatal)
    const missingNonGit = await svc.getFileDiff(localHost, {
      cwd: nonRepoDir,
      path: 'does-not-exist.svg',
      area: 'untracked',
      status: 'untracked',
    })
    assert.equal(missingNonGit.ok, false)
    assert.doesNotMatch(missingNonGit.error || '', /not a git repository/i)

    // 8. File outside git repo opened from inside git repo cwd
    const outsideRepoDiff = await svc.getFileDiff(localHost, {
      cwd: repoDir,
      path: nonGitSvg,
      area: 'untracked',
      status: 'untracked',
    })
    assert.equal(outsideRepoDiff.ok, true)
    assert.equal(outsideRepoDiff.isGitRepo, false)
    assert.equal(outsideRepoDiff.kind, 'text')
    assert.equal(outsideRepoDiff.newContent, svgContent)

    // 9. Absolute path inside git repo still resolves git HEAD diff
    fs.writeFileSync(path.join(repoDir, 'app.ts'), 'const a = 1\nconst b = 9\n', 'utf-8')
    const absInRepoDiff = await svc.getFileDiff(localHost, {
      cwd: repoDir,
      path: path.join(repoDir, 'app.ts'),
      area: 'unstaged',
      status: 'modified',
    })
    assert.equal(absInRepoDiff.ok, true)
    assert.equal(absInRepoDiff.isGitRepo, true)
    assert.equal(absInRepoDiff.kind, 'text')
    assert.equal(absInRepoDiff.oldContent, 'const a = 1\nconst b = 2\n')
    assert.equal(absInRepoDiff.newContent, 'const a = 1\nconst b = 9\n')
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true })
    fs.rmSync(nonRepoDir, { recursive: true, force: true })
  }
})
