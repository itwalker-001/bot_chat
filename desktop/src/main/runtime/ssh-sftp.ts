import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { pipeline } from 'stream/promises'
import type { SFTPWrapper, Stats } from 'ssh2'

export interface SshSftpContext {
  openSftp(hostId: string): Promise<SFTPWrapper>
  execCommand(hostId: string, command: string, timeoutMs?: number): Promise<{ stdout: string; stderr: string; code: number }>
  syncFingerprints: Map<string, string>
  wikiSyncs: Map<string, Promise<void>>
  uploadFile?(hostId: string, remoteAbsPath: string, content: Buffer | string): Promise<void>
  publishWikiPage?(hostId: string, remoteAbsPath: string, content: string): Promise<void>
}

interface LocalSyncFile {
  relPosix: string
  absPath: string
  size: number
  mtimeMs: number
}

function posixShellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`
}

function collectLocalFiles(rootDir: string, currentDir = rootDir, out: LocalSyncFile[] = []): LocalSyncFile[] {
  if (!fs.existsSync(currentDir)) return out
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db' || entry.name === '.git') continue
    const absPath = path.join(currentDir, entry.name)
    if (entry.isDirectory()) {
      collectLocalFiles(rootDir, absPath, out)
    } else if (entry.isFile()) {
      try {
        const stat = fs.statSync(absPath)
        const relPosix = path.relative(rootDir, absPath).split(path.sep).join('/')
        out.push({ relPosix, absPath, size: stat.size, mtimeMs: Math.trunc(stat.mtimeMs) })
      } catch {
        // skip unreadable file
      }
    }
  }
  return out
}

function writeSftpBuffer(sftp: SFTPWrapper, remotePath: string, data: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = sftp.createWriteStream(remotePath)
    let settled = false
    const done = (err?: Error) => {
      if (settled) return
      settled = true
      if (err) reject(err)
      else resolve()
    }
    ws.once('error', (err: Error) => done(err))
    ws.once('close', () => done())
    ws.end(data)
  })
}

function readSftpBuffer(sftp: SFTPWrapper, remotePath: string, maxBytes?: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const rs = sftp.createReadStream(remotePath)
    const chunks: Buffer[] = []
    let total = 0
    let settled = false
    const timer = maxBytes === undefined ? undefined : setTimeout(() => {
      done(new Error('读取远程文件超时'))
      rs.destroy()
    }, 15_000)
    const done = (err?: Error) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (err) reject(err)
      else resolve(Buffer.concat(chunks))
    }
    rs.on('data', (chunk: Buffer | string) => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      total += buffer.length
      if (maxBytes !== undefined && total > maxBytes) {
        done(new Error(`文件超过 ${maxBytes / (1024 * 1024)} MB，暂不支持预览`))
        rs.destroy()
        return
      }
      chunks.push(buffer)
    })
    rs.once('error', (err: Error) => done(err))
    rs.once('end', () => done())
  })
}

function readdirSftp(
  sftp: SFTPWrapper,
  remoteDir: string,
): Promise<Array<{ filename: string; attrs: { mode?: number; size?: number; mtime?: number; isDirectory?: () => boolean; isFile?: () => boolean } }>> {
  return new Promise((resolve, reject) => {
    sftp.readdir(remoteDir, (err, list) => {
      if (err) reject(err)
      else resolve(list ?? [])
    })
  })
}

/** Resolve symlinks before serving resources from a preview directory. */
export async function sftpRealpath(ctx: SshSftpContext, hostId: string, remotePath: string): Promise<string> {
  const sftp = await ctx.openSftp(hostId)
  try {
    return await new Promise<string>((resolve, reject) => {
      sftp.realpath(remotePath, (err, resolved) => (err ? reject(err) : resolve(resolved)))
    })
  } finally {
    sftp.end()
  }
}

/** Read a bounded regular file through SFTP without executing its contents. */
export async function sftpReadFile(
  ctx: SshSftpContext,
  hostId: string,
  remotePath: string,
  maxBytes: number,
): Promise<Buffer> {
  const sftp = await ctx.openSftp(hostId)
  try {
    const stat = await new Promise<Stats>((resolve, reject) => {
      sftp.stat(remotePath, (err, attrs) => (err ? reject(err) : resolve(attrs)))
    })
    if (!stat.isFile()) throw new Error('目标不是普通文件')
    if (stat.size > maxBytes) throw new Error(`文件超过 ${maxBytes / (1024 * 1024)} MB，暂不支持预览`)
    return await readSftpBuffer(sftp, remotePath, maxBytes)
  } finally {
    sftp.end()
  }
}

/** Stream a regular remote file directly to a local destination path without size caps or buffering in RAM. */
export async function sftpDownloadFile(
  ctx: SshSftpContext,
  hostId: string,
  remotePath: string,
  localDestPath: string,
): Promise<void> {
  const sftp = await ctx.openSftp(hostId)
  const destDir = path.dirname(localDestPath)
  await fs.promises.mkdir(destDir, { recursive: true })
  const tmpPath = `${localDestPath}.${crypto.randomUUID()}.part`
  try {
    const stat = await new Promise<Stats>((resolve, reject) => {
      sftp.stat(remotePath, (err, attrs) => (err ? reject(err) : resolve(attrs)))
    })
    if (!stat.isFile()) throw new Error('目标不是普通文件')
    const rs = sftp.createReadStream(remotePath)
    const ws = fs.createWriteStream(tmpPath)
    await pipeline(rs, ws)
    await fs.promises.rename(tmpPath, localDestPath)
  } catch (err) {
    await fs.promises.unlink(tmpPath).catch(() => {})
    throw err
  } finally {
    sftp.end()
  }
}

/**
 * Uploads a single file to the remote host via SFTP (skipped if identical content was already synced).
 */
export async function sftpUploadFile(
  ctx: SshSftpContext,
  hostId: string,
  remoteAbsPath: string,
  content: Buffer | string,
): Promise<void> {
  const buf = typeof content === 'string' ? Buffer.from(content, 'utf-8') : content
  const hash = crypto.createHash('sha256').update(buf).digest('hex')
  const cacheKey = `${hostId}:file:${remoteAbsPath}`
  if (ctx.syncFingerprints.get(cacheKey) === hash) return

  const parentDir = path.posix.dirname(remoteAbsPath)
  await ctx.execCommand(hostId, `mkdir -p ${posixShellQuote(parentDir)}`, 6000)

  const sftp = await ctx.openSftp(hostId)
  try {
    await writeSftpBuffer(sftp, remoteAbsPath, buf)
    ctx.syncFingerprints.set(cacheKey, hash)
  } finally {
    try {
      sftp.end()
    } catch {
      // ignore
    }
  }
}

/** Content-addressed history snapshots are private and never exposed half-written. */
export async function sftpPublishHistorySnapshot(
  ctx: SshSftpContext,
  hostId: string,
  target: string,
  content: string,
): Promise<void> {
  const dir = posixShellQuote(path.posix.dirname(target))
  const file = posixShellQuote(target)
  const ready = await ctx.execCommand(
    hostId,
    `umask 077; mkdir -p ${dir} && chmod 700 ${dir} || exit 1; if test -f ${file}; then touch ${file} && printf 'cached'; fi`,
  )
  if (ready.code !== 0) throw new Error('无法准备远程历史目录')
  if (ready.stdout.trim() === 'cached') return
  const tmp = `${target}.${crypto.randomUUID()}.tmp`
  const quoted = posixShellQuote(tmp)
  const upload = ctx.uploadFile
    ? (remote: string, data: Buffer | string) => ctx.uploadFile!(hostId, remote, data)
    : (remote: string, data: Buffer | string) => sftpUploadFile(ctx, hostId, remote, data)
  try {
    await upload(tmp, content)
    const result = await ctx.execCommand(hostId, `chmod 400 ${quoted} && mv -f ${quoted} ${file}`)
    if (result.code !== 0) throw new Error('无法发布远程历史快照')
  } catch (error) {
    await ctx.execCommand(hostId, `rm -f ${quoted}`).catch(() => {})
    throw error
  }
  void ctx
    .execCommand(hostId, `find ${dir} -maxdepth 1 -type f -name '${'?'.repeat(64)}.md' -mtime +7 -delete`)
    .catch(() => {})
}

/** Publishes a Wiki page atomically so a reader never observes a partial upload. */
export async function sftpPublishWikiPage(
  ctx: SshSftpContext,
  hostId: string,
  remoteAbsPath: string,
  content: string,
): Promise<void> {
  const key = `${hostId}:wiki-page:${remoteAbsPath}`
  const hash = crypto.createHash('sha256').update(content).digest('hex')
  if (ctx.syncFingerprints.get(key) === hash) return
  const tmp = `${remoteAbsPath}.${crypto.randomUUID()}.tmp`
  if (ctx.uploadFile) {
    await ctx.uploadFile(hostId, tmp, content)
  } else {
    await sftpUploadFile(ctx, hostId, tmp, content)
  }
  const result = await ctx.execCommand(
    hostId,
    `mv -f ${posixShellQuote(tmp)} ${posixShellQuote(remoteAbsPath)}`,
    8000,
  )
  if (result.code !== 0) throw new Error(`Wiki page publish failed: ${result.stderr.slice(0, 200)}`)
  ctx.syncFingerprints.set(key, hash)
}

async function publishWikiPages(
  ctx: SshSftpContext,
  hostId: string,
  remoteDir: string,
  pages: Record<string, string>,
): Promise<void> {
  const publishPage = ctx.publishWikiPage
    ? (remoteAbsPath: string, body: string) => ctx.publishWikiPage!(hostId, remoteAbsPath, body)
    : (remoteAbsPath: string, body: string) => sftpPublishWikiPage(ctx, hostId, remoteAbsPath, body)
  const valid = (name: string) => /^(?:MEMORY|[a-z0-9][a-z0-9-]{0,79})\.md$/.test(name)
  const manifest = path.posix.join(remoteDir, '.wiki-pages.json')
  const previous = await ctx.execCommand(hostId, `cat ${posixShellQuote(manifest)}`, 6000)
  let oldNames: string[] = []
  if (previous.code === 0) {
    const parsed: unknown = JSON.parse(previous.stdout)
    if (!Array.isArray(parsed) || !parsed.every((name) => typeof name === 'string' && valid(name))) {
      throw new Error('Invalid remote Wiki manifest')
    }
    oldNames = parsed
  }
  const names = Object.keys(pages)
  if (!names.includes('MEMORY.md') || !names.every(valid)) throw new Error('Invalid Wiki page list')
  for (const name of names.filter((page) => page !== 'MEMORY.md')) {
    await publishPage(path.posix.join(remoteDir, name), pages[name])
  }
  await publishPage(path.posix.join(remoteDir, 'MEMORY.md'), pages['MEMORY.md'])
  const stale = oldNames.filter((name) => name !== 'MEMORY.md' && !names.includes(name))
  if (stale.length) {
    const sftp = await ctx.openSftp(hostId)
    try {
      for (const name of stale) {
        await new Promise<void>((resolve, reject) =>
          sftp.unlink(path.posix.join(remoteDir, name), (err) => {
            const code = (err as (Error & { code?: number | string }) | null)?.code
            if (!err || code === 2 || code === 'ENOENT') resolve()
            else reject(err)
          }),
        )
        ctx.syncFingerprints.delete(`${hostId}:wiki-page:${path.posix.join(remoteDir, name)}`)
      }
    } finally {
      sftp.end()
    }
  }
  await publishPage(manifest, JSON.stringify(names))
}

/** Mirrors only managed flat Wiki pages; skips SSH work until content changes. */
export async function sftpSyncWikiPages(
  ctx: SshSftpContext,
  hostId: string,
  remoteDir: string,
  pages: Record<string, string>,
): Promise<void> {
  const valid = (name: string) => /^(?:MEMORY|[a-z0-9][a-z0-9-]{0,79})\.md$/.test(name)
  const names = Object.keys(pages)
  if (!names.includes('MEMORY.md') || !names.every(valid)) throw new Error('Invalid Wiki page list')
  const cacheKey = `${hostId}:wiki:${remoteDir}`
  const fingerprint = crypto
    .createHash('sha256')
    .update(JSON.stringify(names.sort().map((name) => [name, pages[name]])))
    .digest('hex')
  const pending = ctx.wikiSyncs.get(cacheKey)
  if (pending) await pending
  if (ctx.syncFingerprints.get(cacheKey) === fingerprint) return

  const sync = publishWikiPages(ctx, hostId, remoteDir, pages).then(() => {
    ctx.syncFingerprints.set(cacheKey, fingerprint)
  })
  ctx.wikiSyncs.set(cacheKey, sync)
  try {
    await sync
  } finally {
    if (ctx.wikiSyncs.get(cacheKey) === sync) ctx.wikiSyncs.delete(cacheKey)
  }
}

/**
 * Incrementally pushes local directory files to a remote directory via SFTP without wiping
 * remote-only files (such as skills installed directly by a remote Bot).
 */
export async function sftpSyncDirectory(
  ctx: SshSftpContext,
  hostId: string,
  localDir: string,
  remoteAbsDir: string,
): Promise<void> {
  const files = collectLocalFiles(localDir).sort((a, b) => a.relPosix.localeCompare(b.relPosix))
  const fingerprint = files.map((f) => `${f.relPosix}:${f.size}:${f.mtimeMs}`).join('\n')
  const cacheKey = `${hostId}:dir:${remoteAbsDir}`
  if (ctx.syncFingerprints.get(cacheKey) === fingerprint) return

  const toUpload = files.filter((f) => {
    const remoteFile = path.posix.join(remoteAbsDir, f.relPosix)
    const fileCacheKey = `${hostId}:dirfile:${remoteFile}`
    return ctx.syncFingerprints.get(fileCacheKey) !== `${f.size}:${f.mtimeMs}`
  })

  const dirs = new Set<string>([remoteAbsDir])
  for (const f of toUpload) {
    const subDir = path.posix.dirname(path.posix.join(remoteAbsDir, f.relPosix))
    if (subDir && subDir !== '.') dirs.add(subDir)
  }
  const mkdirCmd = `mkdir -p ${Array.from(dirs).map(posixShellQuote).join(' ')}`
  await ctx.execCommand(hostId, mkdirCmd, 8000)

  if (toUpload.length > 0) {
    const sftp = await ctx.openSftp(hostId)
    try {
      for (const f of toUpload) {
        const remoteFile = path.posix.join(remoteAbsDir, f.relPosix)
        await writeSftpBuffer(sftp, remoteFile, fs.readFileSync(f.absPath))
        ctx.syncFingerprints.set(`${hostId}:dirfile:${remoteFile}`, `${f.size}:${f.mtimeMs}`)
      }
    } finally {
      try {
        sftp.end()
      } catch {
        // ignore
      }
    }
  }
  ctx.syncFingerprints.set(cacheKey, fingerprint)
}

/**
 * Incrementally pulls new or updated files from a remote directory back into a local directory
 * via SFTP so remote Bot-installed skills are persisted locally as a durable desktop copy.
 */
export async function sftpPullDirectory(
  ctx: SshSftpContext,
  hostId: string,
  remoteAbsDir: string,
  localDir: string,
): Promise<{ pulledCount: number }> {
  const MAX_FILE_BYTES = 5 * 1024 * 1024
  const MAX_FILES = 600
  const SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv'])
  const resolvedLocalRoot = path.resolve(localDir)
  fs.mkdirSync(resolvedLocalRoot, { recursive: true })

  const sftp = await ctx.openSftp(hostId)
  let pulledCount = 0
  let visitedFiles = 0

  const walk = async (remoteCurrent: string, relPrefix: string): Promise<void> => {
    if (visitedFiles >= MAX_FILES) return
    let entries
    try {
      entries = await readdirSftp(sftp, remoteCurrent)
    } catch {
      // Remote directory does not exist yet or is unreadable
      return
    }
    for (const entry of entries) {
      if (visitedFiles >= MAX_FILES) break
      const name = entry.filename
      if (!name || name === '.' || name === '..' || name === '.DS_Store' || name === 'Thumbs.db') continue
      if (name.includes('/') || name.includes('\\')) continue

      const remoteChild = path.posix.join(remoteCurrent, name)
      const relPosix = relPrefix ? `${relPrefix}/${name}` : name
      const localChild = path.resolve(resolvedLocalRoot, ...relPosix.split('/'))
      if (!localChild.startsWith(resolvedLocalRoot + path.sep)) continue

      const mode = entry.attrs?.mode ?? 0
      const isDir =
        typeof entry.attrs?.isDirectory === 'function'
          ? entry.attrs.isDirectory()
          : (mode & 0o170000) === 0o040000
      const isFile =
        typeof entry.attrs?.isFile === 'function'
          ? entry.attrs.isFile()
          : (mode & 0o170000) === 0o100000

      if (isDir) {
        if (SKIP_DIRS.has(name)) continue
        await walk(remoteChild, relPosix)
        continue
      }
      if (!isFile) continue

      visitedFiles += 1
      const remoteSize = entry.attrs?.size ?? 0
      if (remoteSize > MAX_FILE_BYTES) continue
      const remoteMtimeSec = entry.attrs?.mtime ?? 0

      let needsPull = true
      if (fs.existsSync(localChild)) {
        try {
          const localStat = fs.statSync(localChild)
          const localMtimeSec = Math.floor(localStat.mtimeMs / 1000)
          if (localStat.size === remoteSize && localMtimeSec >= remoteMtimeSec) {
            needsPull = false
          }
        } catch {
          needsPull = true
        }
      }

      if (needsPull) {
        const buf = await readSftpBuffer(sftp, remoteChild)
        fs.mkdirSync(path.dirname(localChild), { recursive: true })
        fs.writeFileSync(localChild, buf)
        if (remoteMtimeSec > 0) {
          const ts = new Date(remoteMtimeSec * 1000)
          try {
            fs.utimesSync(localChild, ts, ts)
          } catch {
            // ignore utimes errors
          }
        }
        try {
          const st = fs.statSync(localChild)
          ctx.syncFingerprints.set(`${hostId}:dirfile:${remoteChild}`, `${st.size}:${Math.trunc(st.mtimeMs)}`)
        } catch {
          // ignore
        }
        pulledCount += 1
      }
    }
  }

  try {
    await walk(remoteAbsDir, '')
  } finally {
    try {
      sftp.end()
    } catch {
      // ignore
    }
  }

  if (pulledCount > 0) {
    // Refresh directory fingerprint so subsequent syncDirectory does not re-upload pulled files
    const files = collectLocalFiles(resolvedLocalRoot).sort((a, b) => a.relPosix.localeCompare(b.relPosix))
    const fingerprint = files.map((f) => `${f.relPosix}:${f.size}:${f.mtimeMs}`).join('\n')
    ctx.syncFingerprints.set(`${hostId}:dir:${remoteAbsDir}`, fingerprint)
  }

  return { pulledCount }
}

/**
 * Safely removes a single subpath inside a remote directory (e.g., when explicitly uninstalling a skill).
 */
export async function sftpRemoveRemoteSubpath(
  ctx: SshSftpContext,
  hostId: string,
  remoteRootDir: string,
  relSubpath: string,
): Promise<void> {
  const normalizedRel = relSubpath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (!normalizedRel || normalizedRel === '.' || normalizedRel.split('/').includes('..')) {
    throw new Error(`非法的远端技能相对路径: ${relSubpath}`)
  }
  const target = path.posix.join(remoteRootDir, normalizedRel)
  if (!target.startsWith(remoteRootDir.replace(/\/+$/, '') + '/')) {
    throw new Error(`拒绝删除根目录之外的路径: ${target}`)
  }
  await ctx.execCommand(hostId, `rm -rf ${posixShellQuote(target)}`, 8000)

  const dirPrefix = `${hostId}:dirfile:${target}`
  for (const key of Array.from(ctx.syncFingerprints.keys())) {
    if (key === dirPrefix || key.startsWith(`${dirPrefix}/`)) {
      ctx.syncFingerprints.delete(key)
    }
  }
  ctx.syncFingerprints.delete(`${hostId}:dir:${remoteRootDir}`)
}
