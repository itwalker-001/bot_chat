import fs from 'fs'
import path from 'path'
import type {
  CodeExplorerEntry,
  CodeExplorerEntryKind,
  CodeExplorerListRequest,
  CodeExplorerListResult,
  CodeExplorerReadRequest,
  CodeExplorerReadResult,
} from '../../shared/code-explorer'
import type { HostConfig } from '../../shared/types'
import { expandTilde } from './path-resolver'
import type { SshPool } from './ssh-pool'

export const MAX_EXPLORER_TEXT_BYTES = 1024 * 1024 // 1 MB
export const MAX_EXPLORER_IMAGE_BYTES = 4 * 1024 * 1024 // 4 MB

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

export function isLikelyBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 8000)
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return true
  }
  return false
}

/**
 * Normalizes a POSIX relative subpath within a project root.
 * Returns `''` for root, or `null` if the path attempts traversal outside root.
 */
export function normalizeRelativeSubpath(relPath?: string): string | null {
  if (!relPath) return ''
  const raw = relPath.trim().replace(/\\/g, '/')
  if (!raw || raw === '.') return ''
  if (raw.startsWith('/') || /^[A-Za-z]:\//.test(raw) || raw.startsWith('~')) {
    return null
  }
  const parts = raw.split('/')
  const cleaned: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') return null
    cleaned.push(part)
  }
  return cleaned.join('/')
}

export function sortExplorerEntries(entries: CodeExplorerEntry[]): CodeExplorerEntry[] {
  return [...entries].sort((a, b) => {
    const aIsDir = a.kind === 'dir' ? 0 : 1
    const bIsDir = b.kind === 'dir' ? 0 : 1
    if (aIsDir !== bIsDir) return aIsDir - bIsDir
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })
  })
}

export function parseRemoteListOutput(stdout: string, relPath: string): CodeExplorerEntry[] {
  const entries: CodeExplorerEntry[] = []
  const lines = stdout.split(/\r?\n/)
  for (const line of lines) {
    if (!line) continue
    const tabIdx = line.indexOf('\t')
    if (tabIdx <= 0) continue
    const typeFlag = line.slice(0, tabIdx)
    const name = line.slice(tabIdx + 1)
    if (!name || name === '.' || name === '..' || name === '.git') continue
    const kind: CodeExplorerEntryKind =
      typeFlag === 'd' ? 'dir' : typeFlag === 'l' ? 'symlink' : 'file'
    const entryPath = relPath ? `${relPath}/${name}` : name
    entries.push({
      name,
      path: entryPath,
      kind,
      isHidden: name.startsWith('.'),
    })
  }
  return sortExplorerEntries(entries)
}

function isPathWithin(rootDir: string, target: string): boolean {
  const relative = path.relative(rootDir, target)
  if (!relative) return true
  if (relative === '..' || relative.startsWith(`..${path.sep}`)) return false
  return !path.isAbsolute(relative)
}

function resolveContainedLocalPath(rootDir: string, relPath: string): string | null {
  const resolvedRoot = path.resolve(expandTilde(rootDir))
  const target = relPath ? path.resolve(resolvedRoot, relPath) : resolvedRoot
  return isPathWithin(resolvedRoot, target) ? target : null
}

/**
 * Resolves `relPath` inside `rootDir` following symlinks, and rejects targets
 * whose real path escapes the (real) project root. Returns `null` on escape;
 * throws filesystem errors (e.g. ENOENT) so callers can surface them.
 */
async function resolveRealContainedLocalPath(
  rootDir: string,
  relPath: string,
): Promise<{ realRoot: string; target: string } | null> {
  const lexical = resolveContainedLocalPath(rootDir, relPath)
  if (!lexical) return null
  const realRoot = await fs.promises.realpath(path.resolve(expandTilde(rootDir)))
  const realTarget = await fs.promises.realpath(lexical)
  return isPathWithin(realRoot, realTarget) ? { realRoot, target: realTarget } : null
}

/**
 * Shell snippet that exits with code 4 when the real path of `targetExpr`
 * escapes the real path of `rootExpr` (symlink escape). Degrades to no-op when
 * neither `realpath` nor `readlink -f` is available on the remote host.
 */
export function buildRemoteContainmentGuard(rootExpr: string, targetExpr: string): string {
  return [
    '_bc_rp() { realpath "$1" 2>/dev/null || readlink -f "$1" 2>/dev/null; }',
    `_bc_root=$(_bc_rp ${rootExpr})`,
    'if [ -n "$_bc_root" ] && [ "$_bc_root" != "/" ]; then',
    `  _bc_t=$(_bc_rp ${targetExpr})`,
    '  case "$_bc_t" in "$_bc_root"|"$_bc_root"/*) ;; *) exit 4 ;; esac',
    'fi',
  ].join('\n')
}

const REMOTE_ESCAPE_EXIT_CODE = 4

export async function listProjectDirectory(
  host: HostConfig,
  req: CodeExplorerListRequest,
  sshPool?: SshPool,
): Promise<CodeExplorerListResult> {
  const cwd = req.cwd?.trim()
  if (!cwd) {
    return { ok: false, rootPath: '', relPath: '', entries: [], error: '工作目录为空' }
  }
  const relPath = normalizeRelativeSubpath(req.relPath)
  if (relPath === null) {
    return { ok: false, rootPath: cwd, relPath: req.relPath ?? '', entries: [], error: '非法路径' }
  }

  if (host.kind === 'remote') {
    if (!sshPool || !sshPool.isConnected(host.id)) {
      return { ok: false, rootPath: cwd, relPath, entries: [], error: '远程主机未连接' }
    }
    const targetExpr = relPath
      ? `${formatRemoteDir(cwd)}/${shellQuote(relPath)}`
      : formatRemoteDir(cwd)
    const cmd = [
      `[ -d ${targetExpr} ] || exit 2`,
      ...(relPath ? [buildRemoteContainmentGuard(formatRemoteDir(cwd), targetExpr)] : []),
      `cd ${targetExpr} 2>/dev/null || exit 2`,
      'for f in .* *; do',
      '  [ "$f" = "." ] || [ "$f" = ".." ] || [ "$f" = ".git" ] && continue',
      '  [ -e "$f" ] || [ -L "$f" ] || continue',
      '  if [ -d "$f" ]; then printf "d\\t%s\\n" "$f"',
      '  elif [ -L "$f" ]; then printf "l\\t%s\\n" "$f"',
      '  else printf "f\\t%s\\n" "$f"',
      '  fi',
      'done',
    ].join('\n')
    try {
      const res = await sshPool.execCommand(host.id, cmd, 15_000)
      if (res.code !== 0) {
        return {
          ok: false,
          rootPath: cwd,
          relPath,
          entries: [],
          error:
            res.code === REMOTE_ESCAPE_EXIT_CODE
              ? '路径超出工作目录范围'
              : res.stderr.trim() || '无法读取远程目录',
        }
      }
      return {
        ok: true,
        rootPath: cwd,
        relPath,
        entries: parseRemoteListOutput(res.stdout, relPath),
      }
    } catch (err) {
      return {
        ok: false,
        rootPath: cwd,
        relPath,
        entries: [],
        error: err instanceof Error ? err.message : '读取远程目录失败',
      }
    }
  }

  try {
    const resolved = await resolveRealContainedLocalPath(cwd, relPath)
    if (!resolved) {
      return { ok: false, rootPath: cwd, relPath, entries: [], error: '路径超出工作目录范围' }
    }
    const { realRoot, target: targetDir } = resolved
    const dirents = await fs.promises.readdir(targetDir, { withFileTypes: true })
    const entries: CodeExplorerEntry[] = []
    for (const dirent of dirents) {
      const name = dirent.name
      if (name === '.git') continue
      let kind: CodeExplorerEntryKind = 'file'
      if (dirent.isDirectory()) {
        kind = 'dir'
      } else if (dirent.isSymbolicLink()) {
        try {
          const linkPath = path.join(targetDir, name)
          const realLink = await fs.promises.realpath(linkPath)
          // Symlinks escaping the project root are listed but never expandable.
          if (!isPathWithin(realRoot, realLink)) {
            kind = 'symlink'
          } else {
            const stat = await fs.promises.stat(realLink)
            kind = stat.isDirectory() ? 'dir' : 'symlink'
          }
        } catch {
          kind = 'symlink'
        }
      }
      entries.push({
        name,
        path: relPath ? `${relPath}/${name}` : name,
        kind,
        isHidden: name.startsWith('.'),
      })
    }
    return {
      ok: true,
      rootPath: cwd,
      relPath,
      entries: sortExplorerEntries(entries),
    }
  } catch (err) {
    return {
      ok: false,
      rootPath: cwd,
      relPath,
      entries: [],
      error: err instanceof Error ? err.message : '读取目录失败',
    }
  }
}

export async function readProjectFile(
  host: HostConfig,
  req: CodeExplorerReadRequest,
  sshPool?: SshPool,
): Promise<CodeExplorerReadResult> {
  const cwd = req.cwd?.trim()
  const relPath = normalizeRelativeSubpath(req.relPath)
  const fileName = relPath ? path.posix.basename(relPath) : ''
  if (!cwd || !relPath) {
    return {
      ok: false,
      relPath: req.relPath ?? '',
      fileName,
      kind: 'empty',
      error: '无效的文件路径',
    }
  }

  const imageMime = getImageMimeType(fileName)
  const maxBytes = imageMime ? MAX_EXPLORER_IMAGE_BYTES : MAX_EXPLORER_TEXT_BYTES

  let buffer: Buffer
  let sizeBytes: number

  if (host.kind === 'remote') {
    if (!sshPool || !sshPool.isConnected(host.id)) {
      return { ok: false, relPath, fileName, kind: 'empty', error: '远程主机未连接' }
    }
    const targetExpr = `${formatRemoteDir(cwd)}/${shellQuote(relPath)}`
    try {
      const statRes = await sshPool.execCommand(
        host.id,
        [
          `[ -f ${targetExpr} ] || exit 2`,
          buildRemoteContainmentGuard(formatRemoteDir(cwd), targetExpr),
          `wc -c < ${targetExpr}`,
        ].join('\n'),
        10_000,
      )
      if (statRes.code !== 0) {
        return {
          ok: false,
          relPath,
          fileName,
          kind: 'empty',
          error:
            statRes.code === REMOTE_ESCAPE_EXIT_CODE
              ? '路径超出工作目录范围'
              : '文件不存在或无法读取',
        }
      }
      sizeBytes = Number.parseInt(statRes.stdout.trim(), 10)
      if (!Number.isFinite(sizeBytes)) sizeBytes = 0
      if (sizeBytes === 0) {
        return { ok: true, relPath, fileName, kind: 'empty', sizeBytes: 0, content: '' }
      }
      if (sizeBytes > maxBytes) {
        return { ok: true, relPath, fileName, kind: 'too-large', sizeBytes }
      }
      const readRes = await sshPool.execCommand(
        host.id,
        `base64 < ${targetExpr} | tr -d '\\n'`,
        20_000,
      )
      if (readRes.code !== 0) {
        return {
          ok: false,
          relPath,
          fileName,
          kind: 'empty',
          error: readRes.stderr.trim() || '读取远程文件失败',
        }
      }
      buffer = Buffer.from(readRes.stdout.trim(), 'base64')
    } catch (err) {
      return {
        ok: false,
        relPath,
        fileName,
        kind: 'empty',
        error: err instanceof Error ? err.message : '读取远程文件失败',
      }
    }
  } else {
    if (!resolveContainedLocalPath(cwd, relPath)) {
      return { ok: false, relPath, fileName, kind: 'empty', error: '路径超出工作目录范围' }
    }
    try {
      const resolved = await resolveRealContainedLocalPath(cwd, relPath)
      if (!resolved) {
        return { ok: false, relPath, fileName, kind: 'empty', error: '路径超出工作目录范围' }
      }
      const targetPath = resolved.target
      const stat = await fs.promises.stat(targetPath)
      if (!stat.isFile()) {
        return { ok: false, relPath, fileName, kind: 'empty', error: '目标不是普通文件' }
      }
      sizeBytes = stat.size
      if (sizeBytes === 0) {
        return { ok: true, relPath, fileName, kind: 'empty', sizeBytes: 0, content: '' }
      }
      if (sizeBytes > maxBytes) {
        return { ok: true, relPath, fileName, kind: 'too-large', sizeBytes }
      }
      buffer = await fs.promises.readFile(targetPath)
    } catch (err) {
      return {
        ok: false,
        relPath,
        fileName,
        kind: 'empty',
        error: err instanceof Error ? err.message : '读取文件失败',
      }
    }
  }

  if (imageMime) {
    return {
      ok: true,
      relPath,
      fileName,
      kind: 'image',
      sizeBytes,
      imageDataUrl: `data:${imageMime};base64,${buffer.toString('base64')}`,
    }
  }

  if (isLikelyBinaryBuffer(buffer)) {
    return {
      ok: true,
      relPath,
      fileName,
      kind: 'binary',
      sizeBytes,
    }
  }

  return {
    ok: true,
    relPath,
    fileName,
    kind: 'text',
    sizeBytes,
    content: buffer.toString('utf8'),
  }
}
