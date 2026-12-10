import { execFile } from 'child_process'
import fs from 'fs'
import path from 'path'
import type {
  GitActionResult,
  GitChangeArea,
  GitChangeEntry,
  GitChangeStatus,
  GitDiscardItem,
  GitFileDiffRequest,
  GitFileDiffResult,
  GitStatusSummary,
} from '../../shared/git-changes'
import type { HostConfig } from '../../shared/types'
import { expandTilde, resolveLoginShellPath } from './path-resolver'
import type { SshPool } from './ssh-pool'

const MAX_TEXT_DIFF_BYTES = 512 * 1024
const MAX_IMAGE_DIFF_BYTES = 4 * 1024 * 1024

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
}

function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`
}

function formatRemoteDir(cwd: string): string {
  if (cwd === '~') return '"$HOME"'
  if (cwd.startsWith('~/')) return `"$HOME"/${shellQuote(cwd.slice(2))}`
  return shellQuote(cwd)
}

function getImageMimeType(filePath: string): string | undefined {
  const ext = path.extname(filePath).toLowerCase()
  return IMAGE_MIME_BY_EXT[ext]
}

function isLikelyBinary(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 8000)
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return true
  }
  return false
}

function mapPorcelainCode(code: string): GitChangeStatus {
  switch (code) {
    case 'A':
      return 'added'
    case 'D':
      return 'deleted'
    case 'R':
    case 'C':
      return 'renamed'
    case 'U':
      return 'conflicted'
    case '?':
      return 'untracked'
    default:
      return 'modified'
  }
}

export function parsePorcelainStatusZ(raw: string): GitChangeEntry[] {
  if (!raw) return []
  const tokens = raw.split('\0')
  const entries: GitChangeEntry[] = []

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (!token || token.length < 4) continue
    const x = token[0]
    const y = token[1]
    const filePath = token.slice(3)
    if (!filePath) continue

    let oldPath: string | undefined
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      oldPath = tokens[i + 1] || undefined
      i += 1
    }

    if (x === '?' && y === '?') {
      entries.push({
        path: filePath,
        area: 'untracked',
        status: 'untracked',
      })
      continue
    }

    if (x === '!' && y === '!') {
      continue
    }

    const isConflict =
      x === 'U' ||
      y === 'U' ||
      (x === 'A' && y === 'A') ||
      (x === 'D' && y === 'D')

    if (isConflict) {
      entries.push({
        path: filePath,
        oldPath,
        area: 'unstaged',
        status: 'conflicted',
      })
      continue
    }

    if (x !== ' ') {
      entries.push({
        path: filePath,
        oldPath,
        area: 'staged',
        status: mapPorcelainCode(x),
      })
    }

    if (y !== ' ') {
      entries.push({
        path: filePath,
        area: 'unstaged',
        status: mapPorcelainCode(y),
      })
    }
  }

  return entries
}

export function parseNumstatZ(raw: string): Map<string, { added?: number; removed?: number; binary: boolean }> {
  const stats = new Map<string, { added?: number; removed?: number; binary: boolean }>()
  if (!raw) return stats
  const tokens = raw.split('\0')
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (!token) continue
    const tab1 = token.indexOf('\t')
    if (tab1 < 0) continue
    const tab2 = token.indexOf('\t', tab1 + 1)
    if (tab2 < 0) continue

    const addedStr = token.slice(0, tab1)
    const removedStr = token.slice(tab1 + 1, tab2)
    let filePath = token.slice(tab2 + 1)

    // For rename/copy entries in `git diff --numstat -z`, path is empty and followed by oldPath\0newPath
    if (!filePath) {
      const nextNewPath = tokens[i + 2]
      if (nextNewPath) {
        filePath = nextNewPath
        i += 2
      } else {
        continue
      }
    }

    const binary = addedStr === '-' || removedStr === '-'
    stats.set(filePath, {
      binary,
      added: binary ? undefined : Number.parseInt(addedStr, 10) || 0,
      removed: binary ? undefined : Number.parseInt(removedStr, 10) || 0,
    })
  }
  return stats
}

function execLocalGitBuffer(
  args: string[],
  cwd: string,
  timeoutMs = 15_000,
): Promise<{ code: number; stdout: Buffer; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        encoding: 'buffer',
        windowsHide: true,
        env: { ...process.env, PATH: resolveLoginShellPath() },
      },
      (err, stdout, stderr) => {
        const outBuf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? '')
        const errStr = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr ?? '')
        if (err) {
          const code = typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1
          resolve({ code, stdout: outBuf, stderr: errStr || err.message })
          return
        }
        resolve({ code: 0, stdout: outBuf, stderr: errStr })
      },
    )
  })
}

export type RunGitFn = (
  host: HostConfig,
  cwd: string,
  args: string[],
) => Promise<{ code: number; stdout: string; stderr: string }>

async function readGitObjectBuffer(
  host: HostConfig,
  repoRoot: string,
  spec: string,
  sshPool?: SshPool,
): Promise<{ ok: boolean; buffer?: Buffer; tooLarge?: boolean; sizeBytes?: number }> {
  if (host.kind === 'remote') {
    if (!sshPool || !sshPool.isConnected(host.id)) return { ok: false }
    const remoteDir = formatRemoteDir(repoRoot)
    const sizeRes = await sshPool.execCommand(
      host.id,
      `cd ${remoteDir} && git cat-file -s ${shellQuote(spec)} 2>/dev/null`,
      10_000,
    )
    if (sizeRes.code !== 0) return { ok: false }
    const sizeBytes = Number.parseInt(sizeRes.stdout.trim(), 10)
    if (Number.isFinite(sizeBytes) && sizeBytes > MAX_IMAGE_DIFF_BYTES) {
      return { ok: true, tooLarge: true, sizeBytes }
    }
    const res = await sshPool.execCommand(
      host.id,
      `cd ${remoteDir} && git show ${shellQuote(spec)} | base64 -w 0`,
      20_000,
    )
    if (res.code !== 0) return { ok: false }
    return { ok: true, buffer: Buffer.from(res.stdout.trim(), 'base64'), sizeBytes }
  }

  const resolvedRoot = expandTilde(repoRoot)
  const sizeRes = await execLocalGitBuffer(['cat-file', '-s', spec], resolvedRoot)
  if (sizeRes.code !== 0) return { ok: false }
  const sizeBytes = Number.parseInt(sizeRes.stdout.toString('utf8').trim(), 10)
  if (Number.isFinite(sizeBytes) && sizeBytes > MAX_IMAGE_DIFF_BYTES) {
    return { ok: true, tooLarge: true, sizeBytes }
  }
  const res = await execLocalGitBuffer(['show', spec], resolvedRoot)
  if (res.code !== 0) return { ok: false }
  return { ok: true, buffer: res.stdout, sizeBytes }
}

function isAbsoluteOrTildePath(filePath: string): boolean {
  const trimmed = filePath.trim()
  return (
    trimmed.startsWith('~') ||
    path.isAbsolute(trimmed) ||
    /^[A-Za-z]:[\\/]/.test(trimmed)
  )
}

function resolveLocalFilePath(baseDir: string, targetPath: string): string {
  const trimmed = targetPath.trim()
  if (trimmed.startsWith('~')) {
    return expandTilde(trimmed)
  }
  if (path.isAbsolute(trimmed) || /^[A-Za-z]:[\\/]/.test(trimmed)) {
    return trimmed
  }
  return path.resolve(expandTilde(baseDir), trimmed)
}

function normalizeForCompare(p: string): string {
  const normalized = p.replace(/\\/g, '/').replace(/\/+$/, '')
  return /^[A-Za-z]:\//.test(normalized) ? normalized.toLowerCase() : normalized
}

/**
 * Resolves a target path against a git repo root.
 * Returns a POSIX repo-relative path if inside the repo, or `null` if outside.
 */
function toRepoRelativePath(repoRoot: string, targetPath: string): string | null {
  const trimmed = targetPath.trim()
  if (!trimmed) return null
  if (!isAbsoluteOrTildePath(trimmed)) {
    return trimmed.replace(/\\/g, '/').replace(/^\.\//, '')
  }
  const resolvedTarget = trimmed.startsWith('~') ? expandTilde(trimmed) : trimmed
  const resolvedRoot = repoRoot.startsWith('~') ? expandTilde(repoRoot) : repoRoot
  const normRoot = normalizeForCompare(resolvedRoot)
  const normTarget = normalizeForCompare(resolvedTarget)
  if (normTarget === normRoot) return null
  if (!normTarget.startsWith(`${normRoot}/`)) return null
  const rawTarget = resolvedTarget.replace(/\\/g, '/')
  const rawRoot = resolvedRoot.replace(/\\/g, '/').replace(/\/+$/, '')
  return rawTarget.slice(rawRoot.length + 1)
}

function formatRemoteTarget(targetPath: string): string {
  const trimmed = targetPath.trim()
  if (trimmed === '~' || trimmed.startsWith('~/')) {
    return formatRemoteDir(trimmed)
  }
  return shellQuote(trimmed)
}

async function readWorkingFileBuffer(
  host: HostConfig,
  baseDir: string,
  targetPath: string,
  sshPool?: SshPool,
): Promise<{ ok: boolean; buffer?: Buffer; tooLarge?: boolean; sizeBytes?: number }> {
  if (host.kind === 'remote') {
    if (!sshPool || !sshPool.isConnected(host.id)) return { ok: false }
    const remoteDir = formatRemoteDir(baseDir)
    const remoteFile = formatRemoteTarget(targetPath)
    const sizeRes = await sshPool.execCommand(
      host.id,
      `cd ${remoteDir} && [ -f ${remoteFile} ] && wc -c < ${remoteFile}`,
      10_000,
    )
    if (sizeRes.code !== 0) return { ok: false }
    const sizeBytes = Number.parseInt(sizeRes.stdout.trim(), 10)
    if (Number.isFinite(sizeBytes) && sizeBytes > MAX_IMAGE_DIFF_BYTES) {
      return { ok: true, tooLarge: true, sizeBytes }
    }
    const res = await sshPool.execCommand(
      host.id,
      `cd ${remoteDir} && base64 -w 0 ${remoteFile}`,
      20_000,
    )
    if (res.code !== 0) return { ok: false }
    return { ok: true, buffer: Buffer.from(res.stdout.trim(), 'base64'), sizeBytes }
  }

  const fullPath = resolveLocalFilePath(baseDir, targetPath)
  try {
    const stat = await fs.promises.stat(fullPath)
    if (!stat.isFile()) return { ok: false }
    if (stat.size > MAX_IMAGE_DIFF_BYTES) {
      return { ok: true, tooLarge: true, sizeBytes: stat.size }
    }
    const buffer = await fs.promises.readFile(fullPath)
    return { ok: true, buffer, sizeBytes: stat.size }
  } catch {
    return { ok: false }
  }
}

export async function getGitStatusSummary(
  host: HostConfig,
  cwd: string,
  runGit: RunGitFn,
): Promise<GitStatusSummary> {
  if (!cwd?.trim()) {
    return { isGitRepo: false, entries: [] }
  }

  const rootRes = await runGit(host, cwd, ['rev-parse', '--show-toplevel'])
  if (rootRes.code !== 0 || !rootRes.stdout.trim()) {
    return {
      isGitRepo: false,
      entries: [],
      error: rootRes.stderr.includes('远程主机未连接') ? rootRes.stderr.trim() : undefined,
    }
  }
  const repoRoot = rootRes.stdout.trim()

  const [branchRes, statusRes, unstagedNumstatRes, stagedNumstatRes] = await Promise.all([
    runGit(host, repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']),
    runGit(host, repoRoot, ['status', '--porcelain=v1', '-z', '-uall']),
    runGit(host, repoRoot, ['diff', '--numstat', '-z']),
    runGit(host, repoRoot, ['diff', '--cached', '--numstat', '-z']),
  ])

  if (statusRes.code !== 0) {
    return {
      isGitRepo: true,
      repoRoot,
      entries: [],
      error: statusRes.stderr.trim() || '读取 Git 状态失败',
    }
  }

  const branchRaw = branchRes.code === 0 ? branchRes.stdout.trim() : ''
  const entries = parsePorcelainStatusZ(statusRes.stdout)
  const unstagedStats = unstagedNumstatRes.code === 0 ? parseNumstatZ(unstagedNumstatRes.stdout) : new Map()
  const stagedStats = stagedNumstatRes.code === 0 ? parseNumstatZ(stagedNumstatRes.stdout) : new Map()

  for (const entry of entries) {
    const statMap = entry.area === 'staged' ? stagedStats : unstagedStats
    const st = statMap.get(entry.path)
    if (st) {
      entry.added = st.added
      entry.removed = st.removed
      entry.binary = st.binary
    }
  }

  return {
    isGitRepo: true,
    repoRoot,
    branch: branchRaw || undefined,
    entries,
  }
}

export async function getGitFileDiff(
  host: HostConfig,
  input: GitFileDiffRequest,
  runGit: RunGitFn,
  sshPool?: SshPool,
): Promise<GitFileDiffResult> {
  const status: GitChangeStatus = input.status ?? (input.area === 'untracked' ? 'untracked' : 'modified')
  const fail = (error: string): GitFileDiffResult => ({
    ok: false,
    path: input.path,
    oldPath: input.oldPath,
    area: input.area,
    status,
    kind: 'empty',
    error,
  })

  if (!input.cwd?.trim() || !input.path?.trim()) {
    return fail('缺少目录或文件路径')
  }

  const rootRes = await runGit(host, input.cwd, ['rev-parse', '--show-toplevel'])
  const hasGitRepo = rootRes.code === 0 && Boolean(rootRes.stdout.trim())
  const repoRoot = hasGitRepo ? rootRes.stdout.trim() : ''
  const repoRelPath = hasGitRepo ? toRepoRelativePath(repoRoot, input.path) : null
  const repoOldRelPath = hasGitRepo ? toRepoRelativePath(repoRoot, input.oldPath || input.path) : null
  const isGitTrackedContext = hasGitRepo && repoRelPath !== null

  let oldRes: { ok: boolean; buffer?: Buffer; tooLarge?: boolean; sizeBytes?: number } = { ok: false }
  let newRes: { ok: boolean; buffer?: Buffer; tooLarge?: boolean; sizeBytes?: number } = { ok: false }

  if (!isGitTrackedContext) {
    if (status !== 'deleted') {
      newRes = await readWorkingFileBuffer(host, input.cwd, input.path, sshPool)
      if (!newRes.ok) {
        return fail('文件不存在或无法读取')
      }
    }
  } else if (input.area === 'staged') {
    if (status !== 'added' && repoOldRelPath) {
      oldRes = await readGitObjectBuffer(host, repoRoot, `HEAD:${repoOldRelPath}`, sshPool)
    }
    if (status !== 'deleted') {
      newRes = await readGitObjectBuffer(host, repoRoot, `:${repoRelPath}`, sshPool)
    }
  } else if (input.area === 'untracked') {
    newRes = await readWorkingFileBuffer(host, repoRoot, repoRelPath, sshPool)
  } else {
    // unstaged
    if (repoOldRelPath) {
      oldRes = await readGitObjectBuffer(host, repoRoot, `:${repoOldRelPath}`, sshPool)
      if (!oldRes.ok && status !== 'added') {
        oldRes = await readGitObjectBuffer(host, repoRoot, `HEAD:${repoOldRelPath}`, sshPool)
      }
    }
    if (status !== 'deleted') {
      newRes = await readWorkingFileBuffer(host, repoRoot, repoRelPath, sshPool)
    }
  }

  const imageMime = getImageMimeType(input.path)
  if (oldRes.tooLarge || newRes.tooLarge) {
    return {
      ok: true,
      isGitRepo: isGitTrackedContext,
      path: input.path,
      oldPath: input.oldPath,
      area: input.area,
      status,
      kind: 'too-large',
      sizeBytes: Math.max(oldRes.sizeBytes ?? 0, newRes.sizeBytes ?? 0),
    }
  }

  if (imageMime && imageMime !== 'image/svg+xml') {
    return {
      ok: true,
      isGitRepo: isGitTrackedContext,
      path: input.path,
      oldPath: input.oldPath,
      area: input.area,
      status,
      kind: 'image',
      mimeType: imageMime,
      oldImageDataUrl: oldRes.buffer ? `data:${imageMime};base64,${oldRes.buffer.toString('base64')}` : undefined,
      newImageDataUrl: newRes.buffer ? `data:${imageMime};base64,${newRes.buffer.toString('base64')}` : undefined,
      sizeBytes: Math.max(oldRes.buffer?.length ?? 0, newRes.buffer?.length ?? 0),
    }
  }

  const maxLen = Math.max(oldRes.buffer?.length ?? 0, newRes.buffer?.length ?? 0)
  if (maxLen > MAX_TEXT_DIFF_BYTES) {
    return {
      ok: true,
      isGitRepo: isGitTrackedContext,
      path: input.path,
      oldPath: input.oldPath,
      area: input.area,
      status,
      kind: 'too-large',
      sizeBytes: maxLen,
    }
  }

  if ((oldRes.buffer && isLikelyBinary(oldRes.buffer)) || (newRes.buffer && isLikelyBinary(newRes.buffer))) {
    return {
      ok: true,
      isGitRepo: isGitTrackedContext,
      path: input.path,
      oldPath: input.oldPath,
      area: input.area,
      status,
      kind: 'binary',
      sizeBytes: maxLen,
    }
  }

  const oldContent = oldRes.buffer ? oldRes.buffer.toString('utf8') : undefined
  const newContent = newRes.buffer ? newRes.buffer.toString('utf8') : undefined

  if (oldContent === undefined && newContent === undefined) {
    return {
      ok: true,
      isGitRepo: isGitTrackedContext,
      path: input.path,
      oldPath: input.oldPath,
      area: input.area,
      status,
      kind: 'empty',
    }
  }

  let added: number | undefined
  let removed: number | undefined
  if ((input.area === 'untracked' || !isGitTrackedContext) && oldContent === undefined && newContent !== undefined) {
    added = newContent.length === 0 ? 0 : newContent.split('\n').length
    removed = 0
  }

  return {
    ok: true,
    isGitRepo: isGitTrackedContext,
    path: input.path,
    oldPath: input.oldPath,
    area: input.area,
    status,
    kind: 'text',
    oldContent,
    newContent,
    added,
    removed,
  }
}

export async function stageGitFiles(
  host: HostConfig,
  cwd: string,
  paths: string[],
  runGit: RunGitFn,
): Promise<GitActionResult> {
  const args = paths.length > 0 ? ['add', '--', ...paths] : ['add', '-A']
  const res = await runGit(host, cwd, args)
  return res.code === 0 ? { ok: true } : { ok: false, error: res.stderr.trim() || '暂存失败' }
}

export async function unstageGitFiles(
  host: HostConfig,
  cwd: string,
  paths: string[],
  runGit: RunGitFn,
): Promise<GitActionResult> {
  const headRes = await runGit(host, cwd, ['rev-parse', '--verify', 'HEAD'])
  const hasHead = headRes.code === 0
  const args = hasHead
    ? paths.length > 0
      ? ['reset', 'HEAD', '--', ...paths]
      : ['reset', 'HEAD']
    : paths.length > 0
      ? ['rm', '--cached', '--', ...paths]
      : ['rm', '--cached', '-r', '.']
  const res = await runGit(host, cwd, args)
  return res.code === 0 ? { ok: true } : { ok: false, error: res.stderr.trim() || '取消暂存失败' }
}

export async function discardGitFiles(
  host: HostConfig,
  cwd: string,
  items: GitDiscardItem[],
  runGit: RunGitFn,
): Promise<GitActionResult> {
  if (!items.length) return { ok: true }

  const untrackedPaths = items.filter((i) => i.area === 'untracked').map((i) => i.path)
  const stagedAddedPaths = items
    .filter((i) => i.area === 'staged' && i.status === 'added')
    .map((i) => i.path)
  const trackedPaths = items
    .filter((i) => i.area !== 'untracked' && !(i.area === 'staged' && i.status === 'added'))
    .map((i) => i.path)

  if (untrackedPaths.length > 0) {
    const res = await runGit(host, cwd, ['clean', '-f', '--', ...untrackedPaths])
    if (res.code !== 0) {
      return { ok: false, error: res.stderr.trim() || '删除未跟踪文件失败' }
    }
  }

  if (stagedAddedPaths.length > 0) {
    const unstageRes = await unstageGitFiles(host, cwd, stagedAddedPaths, runGit)
    if (!unstageRes.ok) return unstageRes
    const cleanRes = await runGit(host, cwd, ['clean', '-f', '--', ...stagedAddedPaths])
    if (cleanRes.code !== 0) {
      return { ok: false, error: cleanRes.stderr.trim() || '清理新增文件失败' }
    }
  }

  if (trackedPaths.length > 0) {
    const res = await runGit(host, cwd, ['checkout', '--', ...trackedPaths])
    if (res.code !== 0) {
      return { ok: false, error: res.stderr.trim() || '放弃改动失败' }
    }
  }

  return { ok: true }
}
