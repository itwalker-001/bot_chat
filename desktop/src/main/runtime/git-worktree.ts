import { execFile } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type {
  GitBranchEntry,
  GitBranchInfo,
  GitBranchListResult,
  GitCheckoutResult,
} from '../../shared/composer-status'
import type {
  GitActionResult,
  GitCommitDetailRequest,
  GitCommitDetailResult,
  GitDiscardItem,
  GitFileDiffRequest,
  GitFileDiffResult,
  GitLogRequest,
  GitLogResult,
  GitStatusSummary,
} from '../../shared/git-changes'
import type { HostConfig } from '../../shared/types'
import { buildWorktreeName } from '../../shared/worktree-name'
import {
  discardGitFiles,
  getGitCommitDetail,
  getGitFileDiff,
  getGitLog,
  getGitStatusSummary,
  stageGitFiles,
  unstageGitFiles,
} from './git-changes'
import { expandTilde, resolveLoginShellPath } from './path-resolver'
import { remoteCd, requireLocalDirectory } from './working-directory'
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

function parseWorktreeList(porcelain: string): GitWorktreeEntry[] {
  const blocks = porcelain.trim().split(/\n\n+/).filter(Boolean)
  const entries: GitWorktreeEntry[] = []
  // Git lists the main worktree first, even when invoked from a linked worktree.
  for (const [index, block] of blocks.entries()) {
    if (block.split('\n').includes('bare')) continue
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
      isMain: index === 0,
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
      const cmd = `${remoteCd(cwd)}; git ${args.map(shellQuote).join(' ')}`
      return this.sshPool.execCommand(host.id, cmd, 15_000)
    }
    try {
      return execLocalGit(args, requireLocalDirectory(cwd))
    } catch (err) {
      return { code: 72, stdout: '', stderr: String(err) }
    }
  }

  private assertRemoteConnected(host: HostConfig): void {
    if (host.kind === 'remote' && (!this.sshPool || !this.sshPool.isConnected(host.id))) {
      throw new Error('SSH not connected')
    }
  }

  async getCurrentBranch(host: HostConfig, cwd: string): Promise<GitBranchInfo> {
    if (!cwd?.trim()) {
      return { isGitRepo: false }
    }
    this.assertRemoteConnected(host)
    const res = await this.runGit(host, cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])
    if (res.code === 72) {
      return { isGitRepo: false, directoryError: `工作目录不可用，请检查路径和访问权限：${cwd}` }
    }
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

  async listBranches(host: HostConfig, cwd: string): Promise<GitBranchListResult> {
    if (!cwd?.trim()) {
      return { ok: false, branches: [], error: '工作目录不能为空' }
    }
    const res = await this.runGit(host, cwd, [
      'for-each-ref',
      '--sort=-committerdate',
      '--format=%(HEAD)\t%(refname:short)\t%(refname)\t%(worktreepath)',
      'refs/heads',
      'refs/remotes',
    ])
    if (res.code !== 0) {
      return {
        ok: false,
        branches: [],
        error: res.stderr.trim() || '读取 Git 分支列表失败',
      }
    }

    const locals: GitBranchEntry[] = []
    const localNames = new Set<string>()
    const occupiedLocalBranches: string[] = []
    const remotes: GitBranchEntry[] = []
    let current: string | undefined

    for (const rawLine of res.stdout.split(/\r?\n/)) {
      if (!rawLine.trim()) continue
      const [headMark, shortName, fullRef, worktreePath] = rawLine.split('\t')
      if (!shortName || !fullRef) continue
      if (fullRef.startsWith('refs/heads/')) {
        const isCurrent = headMark === '*'
        if (isCurrent) current = shortName
        localNames.add(fullRef.slice('refs/heads/'.length))
        if (worktreePath && !isCurrent) {
          occupiedLocalBranches.push(fullRef.slice('refs/heads/'.length))
          continue
        }
        locals.push({ name: shortName, current: isCurrent, isRemote: false })
      } else if (fullRef.startsWith('refs/remotes/')) {
        if (shortName.endsWith('/HEAD') || !shortName.includes('/')) continue
        remotes.push({ name: shortName, current: false, isRemote: true })
      }
    }

    // Filter out remote branches that already have a matching local branch name
    const remoteOnly = remotes.filter((r) => {
      const slashIdx = r.name.indexOf('/')
      const stripped = slashIdx >= 0 ? r.name.slice(slashIdx + 1) : r.name
      return !localNames.has(stripped)
    })

    // Ensure current branch is at the top of locals
    locals.sort((a, b) => (a.current === b.current ? 0 : a.current ? -1 : 1))

    return {
      ok: true,
      current,
      branches: [...locals, ...remoteOnly],
      occupiedLocalBranches,
    }
  }

  async checkoutBranch(
    host: HostConfig,
    input: { cwd: string; branch: string; isRemote?: boolean; create?: boolean },
  ): Promise<GitCheckoutResult> {
    const branch = input.branch?.trim() ?? ''
    if (!input.cwd?.trim()) {
      return { ok: false, error: '工作目录不能为空' }
    }
    if (!branch) {
      return { ok: false, error: '分支名称不能为空' }
    }
    if (branch.startsWith('-')) {
      return { ok: false, error: '无效的分支名称' }
    }

    const args = input.create
      ? ['checkout', '-b', branch]
      : input.isRemote
        ? ['checkout', '--track', branch]
        : ['checkout', branch]

    const res = await this.runGit(host, input.cwd, args)
    if (res.code !== 0) {
      return {
        ok: false,
        error: res.stderr.trim() || res.stdout.trim() || '切换分支失败',
      }
    }
    const info = await this.getCurrentBranch(host, input.cwd).catch(() => ({ isGitRepo: false, branch: undefined }))
    return {
      ok: true,
      branch: info.branch ?? branch,
    }
  }

  async inspect(host: HostConfig, cwd: string): Promise<GitRepoInfo> {
    if (!cwd?.trim()) {
      return { isGitRepo: false, worktrees: [] }
    }
    this.assertRemoteConnected(host)
    const rootRes = await this.runGit(host, cwd, ['rev-parse', '--show-toplevel'])
    if (rootRes.code !== 0 || !rootRes.stdout.trim()) {
      this.assertRemoteConnected(host)
      return { isGitRepo: false, worktrees: [] }
    }
    const repoRoot = rootRes.stdout.trim()
    const branchRes = await this.runGit(host, repoRoot, ['symbolic-ref', '--quiet', 'HEAD'])
    const currentBranch = branchRes.code === 0 ? branchRes.stdout.trim().replace(/^refs\/heads\//, '') : 'HEAD'

    const listRes = await this.runGit(host, repoRoot, ['worktree', 'list', '--porcelain'])
    if (listRes.code !== 0) {
      this.assertRemoteConnected(host)
    }
    const worktrees = listRes.code === 0 ? parseWorktreeList(listRes.stdout) : []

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
    const info = await this.inspect(host, input.repoCwd)
    if (!info.isGitRepo || !info.repoRoot) {
      return { ok: false, error: '当前目录不是有效的 Git 仓库' }
    }

    const branchName = input.branchName?.trim() ?? ''
    if (!branchName) {
      return { ok: false, error: '请输入新分支名称' }
    }
    if (branchName.startsWith('-')) {
      return { ok: false, error: '无效的分支名称' }
    }

    const repoRoot = info.repoRoot
    const validBranch = await this.runGit(host, repoRoot, ['check-ref-format', '--branch', branchName])
    if (validBranch.code !== 0) {
      return { ok: false, error: '无效的分支名称' }
    }
    const existingBranch = await this.runGit(host, repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`])
    if (existingBranch.code === 0) {
      return { ok: false, error: `分支「${branchName}」已存在` }
    }

    const paths = host.kind === 'remote' ? path.posix : path
    const primaryRoot = info.worktrees.find((wt) => wt.isMain)?.path ?? repoRoot
    const name = buildWorktreeName(paths.basename(primaryRoot), branchName)
    if (!name) {
      return { ok: false, error: '无效的分支名称' }
    }
    const worktreesBase = paths.join(paths.dirname(primaryRoot), '.bot-chat-worktrees')
    const worktreePath = paths.join(worktreesBase, name)
    const start = await this.runGit(host, repoRoot, [
      'rev-parse', '--verify', '--end-of-options', `${input.baseRef?.trim() || 'HEAD'}^{commit}`,
    ])
    if (start.code !== 0) {
      return { ok: false, error: start.stderr.trim() || '未找到基准分支或提交' }
    }

    if (host.kind === 'local') {
      fs.mkdirSync(worktreesBase, { recursive: true })
    } else if (this.sshPool) {
      await this.sshPool.execCommand(host.id, `mkdir -p ${shellQuote(worktreesBase)}`, 8000)
    }

    const res = await this.runGit(host, repoRoot, ['worktree', 'add', '-b', branchName, '--', worktreePath, start.stdout.trim()])
    if (res.code !== 0) {
      return { ok: false, error: res.stderr.trim() || res.stdout.trim() || '创建 Git Worktree 失败' }
    }

    // Format local path nicely with ~ when inside homedir
    const displayPath =
      host.kind === 'local' && worktreePath.startsWith(os.homedir() + path.sep)
        ? `~${worktreePath.slice(os.homedir().length)}`
        : worktreePath

    return { ok: true, worktreePath: displayPath, branch: branchName }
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

  async getStatusSummary(host: HostConfig, cwd: string): Promise<GitStatusSummary> {
    return getGitStatusSummary(host, cwd, (h, dir, args) => this.runGit(h, dir, args))
  }

  async getFileDiff(host: HostConfig, input: GitFileDiffRequest): Promise<GitFileDiffResult> {
    return getGitFileDiff(host, input, (h, dir, args) => this.runGit(h, dir, args), this.sshPool)
  }

  async stageFiles(host: HostConfig, cwd: string, paths: string[]): Promise<GitActionResult> {
    return stageGitFiles(host, cwd, paths, (h, dir, args) => this.runGit(h, dir, args))
  }

  async unstageFiles(host: HostConfig, cwd: string, paths: string[]): Promise<GitActionResult> {
    return unstageGitFiles(host, cwd, paths, (h, dir, args) => this.runGit(h, dir, args))
  }

  async discardFiles(host: HostConfig, cwd: string, items: GitDiscardItem[]): Promise<GitActionResult> {
    return discardGitFiles(host, cwd, items, (h, dir, args) => this.runGit(h, dir, args))
  }

  async getLog(host: HostConfig, input: GitLogRequest): Promise<GitLogResult> {
    return getGitLog(host, input, (h, dir, args) => this.runGit(h, dir, args))
  }

  async getCommitDetail(host: HostConfig, input: GitCommitDetailRequest): Promise<GitCommitDetailResult> {
    return getGitCommitDetail(host, input, (h, dir, args) => this.runGit(h, dir, args))
  }
}
