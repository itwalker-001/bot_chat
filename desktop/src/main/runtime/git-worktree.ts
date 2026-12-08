import { execFile } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { GitBranchInfo } from '../../shared/composer-status'
import type { HostConfig } from '../../shared/types'
import { expandTilde, resolveLoginShellPath } from './path-resolver'
import type { SshPool } from './ssh-pool'

export interface GitWorktreeEntry {
  path: string
  branch: string
  head: string
  isMain: boolean
  isManaged: boolean
}

export interface GitRepoInfo {
  isGitRepo: boolean
  repoRoot?: string
  currentBranch?: string
  worktrees: GitWorktreeEntry[]
  error?: string
}

function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`
}

function sanitizeBranchDir(branch: string): string {
  return branch
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || `wt-${Date.now()}`
}

function execLocalGit(args: string[], cwd: string, timeoutMs = 15_000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, PATH: resolveLoginShellPath() },
      },
      (err, stdout, stderr) => {
      if (err) {
        const code = typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1
        resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? err.message) })
        return
      }
      resolve({ code: 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })
}

function parseWorktreeList(porcelain: string, mainRoot: string): GitWorktreeEntry[] {
  const blocks = porcelain.trim().split(/\n\n+/).filter(Boolean)
  const entries: GitWorktreeEntry[] = []
  for (const block of blocks) {
    let wtPath = ''
    let head = ''
    let branch = ''
    for (const line of block.split('\n')) {
      if (line.startsWith('worktree ')) wtPath = line.slice('worktree '.length).trim()
      else if (line.startsWith('HEAD ')) head = line.slice('HEAD '.length).trim().slice(0, 8)
      else if (line.startsWith('branch ')) branch = line.slice('branch '.length).trim().replace(/^refs\/heads\//, '')
      else if (line === 'detached') branch = '(detached)'
    }
    if (!wtPath) continue
    entries.push({
      path: wtPath,
      branch: branch || '(detached)',
      head,
      isMain: path.resolve(wtPath) === path.resolve(mainRoot),
      isManaged: wtPath.includes('.bot-chat-worktrees'),
    })
  }
  return entries
}

export class GitWorktreeService {
  constructor(private readonly sshPool?: SshPool) {}

  private async runGit(
    host: HostConfig,
    cwd: string,
    args: string[],
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    if (host.kind === 'remote') {
      if (!this.sshPool || !this.sshPool.isConnected(host.id)) {
        return { code: 1, stdout: '', stderr: '远程主机未连接' }
      }
      const remoteDir = cwd === '~'
        ? '"$HOME"'
        : cwd.startsWith('~/')
          ? `"$HOME"/${shellQuote(cwd.slice(2))}`
          : shellQuote(cwd)
      const cmd = `cd ${remoteDir} && git ${args.map(shellQuote).join(' ')}`
      return this.sshPool.execCommand(host.id, cmd, 15_000)
    }
    const resolved = expandTilde(cwd)
    if (!fs.existsSync(resolved)) {
      return { code: 1, stdout: '', stderr: `目录不存在：${resolved}` }
    }
    return execLocalGit(args, resolved)
  }

  async getCurrentBranch(host: HostConfig, cwd: string): Promise<GitBranchInfo> {
    if (!cwd?.trim()) {
      return { isGitRepo: false }
    }
    const res = await this.runGit(host, cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])
    if (res.code !== 0) {
      return { isGitRepo: false }
    }
    const raw = res.stdout.trim()
    if (!raw) {
      return { isGitRepo: false }
    }
    if (raw === 'HEAD') {
      const shaRes = await this.runGit(host, cwd, ['rev-parse', '--short', 'HEAD'])
      const sha = shaRes.code === 0 ? shaRes.stdout.trim() : ''
      return { isGitRepo: true, branch: sha ? `HEAD@${sha}` : '(detached)' }
    }
    return { isGitRepo: true, branch: raw }
  }

  async inspect(host: HostConfig, cwd: string): Promise<GitRepoInfo> {
    if (!cwd?.trim()) {
      return { isGitRepo: false, worktrees: [] }
    }
    const rootRes = await this.runGit(host, cwd, ['rev-parse', '--show-toplevel'])
    if (rootRes.code !== 0 || !rootRes.stdout.trim()) {
      return { isGitRepo: false, worktrees: [] }
    }
    const repoRoot = rootRes.stdout.trim()
    const branchRes = await this.runGit(host, repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])
    const currentBranch = branchRes.code === 0 ? branchRes.stdout.trim() : ''

    const listRes = await this.runGit(host, repoRoot, ['worktree', 'list', '--porcelain'])
    const worktrees = listRes.code === 0 ? parseWorktreeList(listRes.stdout, repoRoot) : []

    return {
      isGitRepo: true,
      repoRoot,
      currentBranch,
      worktrees,
    }
  }

  async createWorktree(
    host: HostConfig,
    input: { repoCwd: string; branchName: string; baseRef?: string },
  ): Promise<{ ok: boolean; worktreePath?: string; branch?: string; error?: string }> {
    const branch = input.branchName.trim()
    if (!branch) {
      return { ok: false, error: '请输入分支名称' }
    }
    const info = await this.inspect(host, input.repoCwd)
    if (!info.isGitRepo || !info.repoRoot) {
      return { ok: false, error: '当前目录不是有效的 Git 仓库' }
    }

    const repoRoot = info.repoRoot
    const repoName = path.basename(repoRoot)
    const parentDir = path.dirname(repoRoot)
    const safeDirName = `${repoName}-${sanitizeBranchDir(branch)}`
    const worktreesBase =
      host.kind === 'remote'
        ? path.posix.join(parentDir, '.bot-chat-worktrees')
        : path.join(parentDir, '.bot-chat-worktrees')
    const worktreePath =
      host.kind === 'remote'
        ? path.posix.join(worktreesBase, safeDirName)
        : path.join(worktreesBase, safeDirName)

    if (host.kind === 'local') {
      fs.mkdirSync(worktreesBase, { recursive: true })
    } else if (this.sshPool) {
      await this.sshPool.execCommand(host.id, `mkdir -p ${shellQuote(worktreesBase)}`, 8000)
    }

    // Check if branch already exists
    const branchCheck = await this.runGit(host, repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])
    const args =
      branchCheck.code === 0
        ? ['worktree', 'add', worktreePath, branch]
        : ['worktree', 'add', '-b', branch, worktreePath, input.baseRef?.trim() || 'HEAD']

    const res = await this.runGit(host, repoRoot, args)
    if (res.code !== 0) {
      return { ok: false, error: res.stderr.trim() || res.stdout.trim() || '创建 Git Worktree 失败' }
    }

    // Format local path nicely with ~ when inside homedir
    const displayPath =
      host.kind === 'local' && worktreePath.startsWith(os.homedir() + path.sep)
        ? `~${worktreePath.slice(os.homedir().length)}`
        : worktreePath

    return { ok: true, worktreePath: displayPath, branch }
  }

  async removeWorktree(
    host: HostConfig,
    input: { repoCwd: string; worktreePath: string; force?: boolean },
  ): Promise<{ ok: boolean; error?: string }> {
    const resolvedTarget = host.kind === 'local' ? expandTilde(input.worktreePath) : input.worktreePath
    const args = ['worktree', 'remove']
    if (input.force) args.push('--force')
    args.push(resolvedTarget)

    const res = await this.runGit(host, input.repoCwd, args)
    if (res.code !== 0) {
      return { ok: false, error: res.stderr.trim() || res.stdout.trim() || '移除 Git Worktree 失败' }
    }
    await this.runGit(host, input.repoCwd, ['worktree', 'prune'])
    return { ok: true }
  }
}
