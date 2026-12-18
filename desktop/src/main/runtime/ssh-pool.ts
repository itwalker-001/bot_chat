import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { Client, type ClientChannel, type ConnectConfig, type SFTPWrapper } from 'ssh2'
import type { UpsertHostInput } from '../../shared/ipc'
import { canReuseSshCredentials } from '../../shared/ssh-credentials'
import type { HostConfig, HostStatus } from '../../shared/types'
import { expandTilde } from './path-resolver'
import type { HostsRegistry } from '../storage/hosts-registry'

function posixShellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`
}

interface LocalSyncFile {
  relPosix: string
  absPath: string
  size: number
  mtimeMs: number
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

interface ActiveSshEntry {
  client: Client
  jumpClient?: Client
}

function parseProxyJump(spec: string): { username: string; host: string; port: number } {
  const trimmed = spec.trim()
  let username = 'root'
  let rest = trimmed
  const atIdx = trimmed.indexOf('@')
  if (atIdx > 0) {
    username = trimmed.slice(0, atIdx)
    rest = trimmed.slice(atIdx + 1)
  }
  const colonIdx = rest.lastIndexOf(':')
  if (colonIdx > 0 && /^\d+$/.test(rest.slice(colonIdx + 1))) {
    return { username, host: rest.slice(0, colonIdx), port: Number(rest.slice(colonIdx + 1)) }
  }
  return { username, host: rest, port: 22 }
}

type ConnectionSettings = Pick<HostConfig, 'host' | 'port' | 'username' | 'authMethod' | 'keyPath' | 'proxyJump' | 'keepAliveSec'>
type Credentials = { password?: string; passphrase?: string }

function buildAuthConfig(host: ConnectionSettings, creds: Credentials): Partial<ConnectConfig> {
  if (host.authMethod === 'password') {
    return {
      password: creds.password,
      tryKeyboard: creds.password !== undefined,
    }
  }
  const keyPath = expandTilde(host.keyPath || '~/.ssh/id_ed25519')
  if (!fs.existsSync(keyPath)) {
    throw new Error(`找不到 SSH 私钥文件：${keyPath}`)
  }
  return {
    privateKey: fs.readFileSync(keyPath),
    ...(creds.passphrase ? { passphrase: creds.passphrase } : {}),
  }
}

function attachKeyboardInteractive(client: Client, password?: string): void {
  if (password === undefined) return
  let answered = false
  client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
    if (!prompts.length || answered) {
      finish([])
      return
    }
    answered = true
    finish(prompts.map(() => password))
  })
}

const MAX_CONCURRENT_EXEC_PER_HOST = 4
const CHANNEL_OPEN_RETRY_DELAYS_MS = [150, 400]
const CHANNEL_OPEN_FAILURE_RE = /channel open failure/i
const DEFAULT_RECONNECT_DELAYS_MS = [5_000, 10_000, 20_000, 30_000, 60_000]

function isNonRetryableSshError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const rec = err as { level?: unknown; message?: unknown }
  if (rec.level === 'client-authentication') return true
  const msg = typeof rec.message === 'string' ? rec.message : ''
  return /All configured authentication methods failed|找不到 SSH 私钥文件|SSH 端口应为|远程主机地址不能为空/i.test(msg)
}

export interface SshPoolOptions {
  reconnectDelaysMs?: number[]
}

class ChannelOpenFailureError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ChannelOpenFailureError'
  }
}

interface ExecWaiter {
  grant: () => void
  cancel: () => void
}

interface HostExecSemaphore {
  active: number
  waiters: ExecWaiter[]
}

export class SshPool {
  private readonly hostsRegistry: HostsRegistry
  private readonly onStatus: (hostId: string, status: HostStatus, reason?: string) => void
  private readonly reconnectDelaysMs: number[]
  private readonly connections = new Map<string, ActiveSshEntry>()
  private readonly connecting = new Map<string, Promise<Client>>()
  private readonly reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly reconnectAttempts = new Map<string, number>()
  private readonly manuallyDisconnected = new Set<string>()
  private readonly execSemaphores = new Map<string, HostExecSemaphore>()
  private readonly remotePaths = new Map<string, string>()
  private readonly remoteHomes = new Map<string, string>()
  private readonly syncFingerprints = new Map<string, string>()
  private readonly wikiSyncs = new Map<string, Promise<void>>()

  private clearHostCaches(hostId: string): void {
    this.remotePaths.delete(hostId)
    this.remoteHomes.delete(hostId)
    const prefix = `${hostId}:`
    for (const key of Array.from(this.syncFingerprints.keys())) {
      if (key.startsWith(prefix)) this.syncFingerprints.delete(key)
    }
  }

  constructor(
    hostsRegistry: HostsRegistry,
    onStatus: (hostId: string, status: HostStatus, reason?: string) => void,
    options?: SshPoolOptions,
  ) {
    this.hostsRegistry = hostsRegistry
    this.onStatus = onStatus
    this.reconnectDelaysMs = options?.reconnectDelaysMs?.length
      ? options.reconnectDelaysMs
      : DEFAULT_RECONNECT_DELAYS_MS
  }

  isConnected(hostId: string): boolean {
    return this.connections.has(hostId)
  }

  hasAutoReconnect(hostId: string): boolean {
    return this.reconnectTimers.has(hostId)
  }

  cancelAutoReconnect(hostId: string): void {
    const timer = this.reconnectTimers.get(hostId)
    if (timer) {
      clearTimeout(timer)
      this.reconnectTimers.delete(hostId)
    }
    this.reconnectAttempts.delete(hostId)
  }

  private scheduleAutoReconnect(hostId: string): void {
    if (this.manuallyDisconnected.has(hostId)) return
    if (this.connections.has(hostId) || this.connecting.has(hostId)) return
    if (this.reconnectTimers.has(hostId)) return
    const host = this.hostsRegistry.getHost(hostId)
    if (!host || host.kind !== 'remote') return

    const attempt = this.reconnectAttempts.get(hostId) ?? 0
    const delayMs = this.reconnectDelaysMs[Math.min(attempt, this.reconnectDelaysMs.length - 1)]
    this.reconnectAttempts.set(hostId, attempt + 1)

    const timer = setTimeout(() => {
      this.reconnectTimers.delete(hostId)
      if (this.manuallyDisconnected.has(hostId) || this.connections.has(hostId)) return
      const latestHost = this.hostsRegistry.getHost(hostId)
      if (!latestHost || latestHost.kind !== 'remote') {
        this.reconnectAttempts.delete(hostId)
        return
      }
      const promise = this.establish(latestHost, { silent: true })
      this.connecting.set(hostId, promise)
      promise
        .then(() => {
          if (this.connecting.get(hostId) === promise) this.connecting.delete(hostId)
          this.reconnectAttempts.delete(hostId)
        })
        .catch((err) => {
          if (this.connecting.get(hostId) === promise) this.connecting.delete(hostId)
          if (isNonRetryableSshError(err)) {
            this.reconnectAttempts.delete(hostId)
            const msg = err instanceof Error ? err.message : String(err)
            this.hostsRegistry.setStatus(hostId, 'disconnected')
            this.onStatus(hostId, 'disconnected', msg)
            return
          }
          this.scheduleAutoReconnect(hostId)
        })
    }, delayMs)
    timer.unref?.()
    this.reconnectTimers.set(hostId, timer)
  }

  async connect(hostId: string): Promise<Client> {
    this.manuallyDisconnected.delete(hostId)
    this.cancelAutoReconnect(hostId)

    const existing = this.connections.get(hostId)
    if (existing) return existing.client

    const pending = this.connecting.get(hostId)
    if (pending) return pending

    const host = this.hostsRegistry.getHost(hostId)
    if (!host || host.kind !== 'remote') {
      throw new Error(`无效的远程 SSH 主机：${hostId}`)
    }

    const promise = this.establish(host, { silent: false })
    this.connecting.set(hostId, promise)
    try {
      return await promise
    } finally {
      if (this.connecting.get(hostId) === promise) {
        this.connecting.delete(hostId)
      }
    }
  }

  /** Authenticate the draft on a separate transport, never touching live sessions. */
  async testConnection(input: UpsertHostInput): Promise<void> {
    if (!input.username.trim()) throw new Error('用户名不能为空')
    const isPassword = input.authMethod === 'password'
    if (!isPassword && !input.keyPath?.trim()) throw new Error('请选择 SSH 私钥文件')
    let secret = (isPassword ? input.password : input.passphrase)?.trim()
    if (!secret && input.id && canReuseSshCredentials(this.hostsRegistry.getHost(input.id), input)) {
      const saved = this.hostsRegistry.getDecryptedCredentials(input.id)
      secret = isPassword ? saved.password : saved.passphrase
    }
    if (isPassword && !secret) throw new Error('请重新输入登录密码')
    const { client, jumpClient } = await this.openConnection(
      { ...input, username: input.username.trim(), keyPath: input.keyPath?.trim() },
      isPassword ? { password: secret } : { passphrase: secret },
    )
    try {
      client.end()
    } finally {
      jumpClient?.end()
    }
  }

  private async openConnection(host: ConnectionSettings, creds: Credentials): Promise<ActiveSshEntry> {
    const keepaliveSec = Math.max(5, Number(host.keepAliveSec || '30') || 30)
    const port = host.port?.trim() || '22'
    const targetPort = Number(port)
    if (!/^\d+$/.test(port) || targetPort < 1 || targetPort > 65535) throw new Error('SSH 端口应为 1–65535 的整数')
    const targetHost = host.host?.trim()
    if (!targetHost) throw new Error('远程主机地址不能为空')

    const client = new Client()
    let jumpClient: Client | undefined
    let sock: ClientChannel | undefined

    try {
      const authCfg = buildAuthConfig(host, creds)
      const kbdPassword = host.authMethod === 'password' ? creds.password : undefined

      if (host.proxyJump?.trim()) {
        const jump = parseProxyJump(host.proxyJump)
        jumpClient = new Client()
        attachKeyboardInteractive(jumpClient, kbdPassword)
        await new Promise<void>((resolve, reject) => {
          jumpClient!
            .once('ready', () => resolve())
            .once('close', () => reject(new Error('跳板机连接已关闭')))
            .on('error', (err) => reject(new Error(`跳板机连接失败：${err.message}`)))
            .connect({
              host: jump.host,
              port: jump.port,
              username: jump.username,
              ...authCfg,
              readyTimeout: 15_000,
              keepaliveInterval: keepaliveSec * 1000,
              keepaliveCountMax: 3,
            })
        })
        sock = await new Promise<ClientChannel>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('ProxyJump 转发超时')), 15_000)
          jumpClient!.forwardOut('127.0.0.1', 0, targetHost, targetPort, (err, stream) => {
            clearTimeout(timer)
            if (err) reject(new Error(`ProxyJump 转发失败：${err.message}`))
            else resolve(stream)
          })
        })
      }

      attachKeyboardInteractive(client, kbdPassword)
      await new Promise<void>((resolve, reject) => {
        client
          .once('ready', () => resolve())
          .once('close', () => reject(new Error('SSH 认证完成前连接已关闭')))
          .on('error', reject)
          .connect({
            ...(sock ? { sock } : { host: targetHost, port: targetPort }),
            username: host.username || 'root',
            ...authCfg,
            readyTimeout: 15_000,
            keepaliveInterval: keepaliveSec * 1000,
            keepaliveCountMax: 3,
          })
      })

      return { client, jumpClient }
    } catch (err) {
      client.end()
      jumpClient?.end()
      throw err
    }
  }

  private async establish(host: HostConfig, opts: { silent?: boolean } = {}): Promise<Client> {
    if (!opts.silent) {
      this.hostsRegistry.setStatus(host.id, 'connecting')
      this.onStatus(host.id, 'connecting')
    }
    try {
      const creds = this.hostsRegistry.getDecryptedCredentials(host.id)
      const { client, jumpClient } = await this.openConnection(host, creds)
      if (this.manuallyDisconnected.has(host.id)) {
        try { client.end() } catch { /* ignore */ }
        try { jumpClient?.end() } catch { /* ignore */ }
        throw new Error('SSH 连接已手动断开')
      }

      const handleDrop = (reason?: string) => {
        if (this.connections.get(host.id)?.client !== client) return
        this.connections.delete(host.id)
        this.clearHostCaches(host.id)
        try { jumpClient?.end() } catch { /* ignore */ }
        this.hostsRegistry.setStatus(host.id, 'disconnected')
        this.onStatus(host.id, 'disconnected', reason)
        if (!this.manuallyDisconnected.has(host.id)) {
          this.scheduleAutoReconnect(host.id)
        }
      }

      client.on('close', () => handleDrop())
      client.on('error', (err) => handleDrop(err.message))

      this.connections.set(host.id, { client, jumpClient })
      this.reconnectAttempts.delete(host.id)
      this.hostsRegistry.setStatus(host.id, 'connected')
      this.onStatus(host.id, 'connected')
      return client
    } catch (err) {
      if (!opts.silent) {
        const msg = err instanceof Error ? err.message : String(err)
        this.hostsRegistry.setStatus(host.id, 'disconnected')
        this.onStatus(host.id, 'disconnected', msg)
      }
      throw err
    }
  }

  disconnect(hostId: string): void {
    this.manuallyDisconnected.add(hostId)
    this.cancelAutoReconnect(hostId)
    const entry = this.connections.get(hostId)
    this.connections.delete(hostId)
    this.clearHostCaches(hostId)
    if (entry) {
      try {
        entry.client.end()
      } catch {
        // ignore
      }
      try {
        entry.jumpClient?.end()
      } catch {
        // ignore
      }
    }
    this.hostsRegistry.setStatus(hostId, 'disconnected')
    this.onStatus(hostId, 'disconnected')
  }

  disconnectAll(): void {
    for (const hostId of Array.from(this.reconnectTimers.keys())) {
      this.manuallyDisconnected.add(hostId)
      this.cancelAutoReconnect(hostId)
    }
    for (const hostId of Array.from(this.connections.keys())) {
      this.disconnect(hostId)
    }
  }

  /**
   * Dynamically resolves the remote user's actual interactive login shell PATH
   * (honoring nvm default version, fnm, mise, conda, custom ~/.bashrc exports) without hardcoding paths.
   */
  async resolveRemotePath(hostId: string): Promise<string> {
    const cached = this.remotePaths.get(hostId)
    if (cached) return cached
    const probeCmd = `bash -lic 'printf "__BOTCHAT_PATH__%s__END__" "$PATH"' 2>/dev/null`
    try {
      const res = await this.execCommand(hostId, probeCmd, 4000)
      const match = res.stdout.match(/__BOTCHAT_PATH__(.+?)__END__/)
      if (match?.[1]) {
        const resolved = match[1].trim()
        this.remotePaths.set(hostId, resolved)
        return resolved
      }
    } catch {
      // Fall back to default login PATH
    }
    return ''
  }

  /**
   * Dynamically resolves the remote user's `$HOME` directory and caches it for the session.
   */
  async resolveRemoteHome(hostId: string): Promise<string> {
    const cached = this.remoteHomes.get(hostId)
    if (cached) return cached
    const res = await this.execCommand(hostId, `printf '__BOTCHAT_HOME__%s__END__' "$HOME"`, 4000)
    const match = res.stdout.match(/__BOTCHAT_HOME__(.+?)__END__/)
    const home = match?.[1]?.trim()
    if (!home) {
      throw new Error('无法解析远端用户主目录 ($HOME)')
    }
    this.remoteHomes.set(hostId, home)
    return home
  }

  private async openSftp(hostId: string): Promise<SFTPWrapper> {
    const client = await this.connect(hostId)
    return new Promise((resolve, reject) => {
      client.sftp((err, sftp) => {
        if (err) reject(err)
        else resolve(sftp)
      })
    })
  }

  private writeSftpBuffer(sftp: SFTPWrapper, remotePath: string, data: Buffer): Promise<void> {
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

  private readSftpBuffer(sftp: SFTPWrapper, remotePath: string, maxBytes?: number): Promise<Buffer> {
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

  /** Resolve symlinks before serving resources from a preview directory. */
  async realpath(hostId: string, remotePath: string): Promise<string> {
    const sftp = await this.openSftp(hostId)
    try {
      return await new Promise<string>((resolve, reject) => {
        sftp.realpath(remotePath, (err, resolved) => err ? reject(err) : resolve(resolved))
      })
    } finally { sftp.end() }
  }

  /** Read a bounded regular file through SFTP without executing its contents. */
  async readFile(hostId: string, remotePath: string, maxBytes: number): Promise<Buffer> {
    const sftp = await this.openSftp(hostId)
    try {
      const stat = await new Promise<import('ssh2').Stats>((resolve, reject) => {
        sftp.stat(remotePath, (err, attrs) => err ? reject(err) : resolve(attrs))
      })
      if (!stat.isFile()) throw new Error('目标不是普通文件')
      if (stat.size > maxBytes) throw new Error(`文件超过 ${maxBytes / (1024 * 1024)} MB，暂不支持预览`)
      return await this.readSftpBuffer(sftp, remotePath, maxBytes)
    } finally {
      sftp.end()
    }
  }

  private readdirSftp(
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

  /**
   * Uploads a single file to the remote host via SFTP (skipped if identical content was already synced).
   */
  async uploadFile(hostId: string, remoteAbsPath: string, content: Buffer | string): Promise<void> {
    const buf = typeof content === 'string' ? Buffer.from(content, 'utf-8') : content
    const hash = crypto.createHash('sha256').update(buf).digest('hex')
    const cacheKey = `${hostId}:file:${remoteAbsPath}`
    if (this.syncFingerprints.get(cacheKey) === hash) return

    const parentDir = path.posix.dirname(remoteAbsPath)
    await this.execCommand(hostId, `mkdir -p ${posixShellQuote(parentDir)}`, 6000)

    const sftp = await this.openSftp(hostId)
    try {
      await this.writeSftpBuffer(sftp, remoteAbsPath, buf)
      this.syncFingerprints.set(cacheKey, hash)
    } finally {
      try {
        sftp.end()
      } catch {
        // ignore
      }
    }
  }

  /** Content-addressed history snapshots are private and never exposed half-written. */
  async publishHistorySnapshot(hostId: string, target: string, content: string): Promise<void> {
    const dir = posixShellQuote(path.posix.dirname(target))
    const file = posixShellQuote(target)
    const ready = await this.execCommand(hostId,
      `umask 077; mkdir -p ${dir} && chmod 700 ${dir} || exit 1; if test -f ${file}; then touch ${file} && printf 'cached'; fi`)
    if (ready.code !== 0) throw new Error('无法准备远程历史目录')
    if (ready.stdout.trim() === 'cached') return
    const tmp = `${target}.${crypto.randomUUID()}.tmp`
    const quoted = posixShellQuote(tmp)
    try {
      await this.uploadFile(hostId, tmp, content)
      const result = await this.execCommand(hostId, `chmod 400 ${quoted} && mv -f ${quoted} ${file}`)
      if (result.code !== 0) throw new Error('无法发布远程历史快照')
    } catch (error) {
      await this.execCommand(hostId, `rm -f ${quoted}`).catch(() => {})
      throw error
    }
    void this.execCommand(hostId, `find ${dir} -maxdepth 1 -type f -name '${'?'.repeat(64)}.md' -mtime +7 -delete`).catch(() => {})
  }

  /** Publishes a Wiki page atomically so a reader never observes a partial upload. */
  async publishWikiPage(hostId: string, remoteAbsPath: string, content: string): Promise<void> {
    const key = `${hostId}:wiki-page:${remoteAbsPath}`
    const hash = crypto.createHash('sha256').update(content).digest('hex')
    if (this.syncFingerprints.get(key) === hash) return
    const tmp = `${remoteAbsPath}.${crypto.randomUUID()}.tmp`
    await this.uploadFile(hostId, tmp, content)
    const result = await this.execCommand(hostId, `mv -f ${posixShellQuote(tmp)} ${posixShellQuote(remoteAbsPath)}`, 8000)
    if (result.code !== 0) throw new Error(`Wiki page publish failed: ${result.stderr.slice(0, 200)}`)
    this.syncFingerprints.set(key, hash)
  }

  /** Mirrors only managed flat Wiki pages; skips SSH work until content changes. */
  async syncWikiPages(hostId: string, remoteDir: string, pages: Record<string, string>): Promise<void> {
    const valid = (name: string) => /^(?:MEMORY|[a-z0-9][a-z0-9-]{0,79})\.md$/.test(name)
    const names = Object.keys(pages)
    if (!names.includes('MEMORY.md') || !names.every(valid)) throw new Error('Invalid Wiki page list')
    const cacheKey = `${hostId}:wiki:${remoteDir}`
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify(names.sort().map((name) => [name, pages[name]]))).digest('hex')
    const pending = this.wikiSyncs.get(cacheKey)
    if (pending) await pending
    if (this.syncFingerprints.get(cacheKey) === fingerprint) return

    const sync = this.publishWikiPages(hostId, remoteDir, pages).then(() => {
      this.syncFingerprints.set(cacheKey, fingerprint)
    })
    this.wikiSyncs.set(cacheKey, sync)
    try {
      await sync
    } finally {
      if (this.wikiSyncs.get(cacheKey) === sync) this.wikiSyncs.delete(cacheKey)
    }
  }

  private async publishWikiPages(hostId: string, remoteDir: string, pages: Record<string, string>): Promise<void> {
    const valid = (name: string) => /^(?:MEMORY|[a-z0-9][a-z0-9-]{0,79})\.md$/.test(name)
    const manifest = path.posix.join(remoteDir, '.wiki-pages.json')
    const previous = await this.execCommand(hostId, `cat ${posixShellQuote(manifest)}`, 6000)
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
      await this.publishWikiPage(hostId, path.posix.join(remoteDir, name), pages[name])
    }
    await this.publishWikiPage(hostId, path.posix.join(remoteDir, 'MEMORY.md'), pages['MEMORY.md'])
    const stale = oldNames.filter((name) => name !== 'MEMORY.md' && !names.includes(name))
    if (stale.length) {
      const sftp = await this.openSftp(hostId)
      try {
        for (const name of stale) {
          await new Promise<void>((resolve, reject) => sftp.unlink(path.posix.join(remoteDir, name), (err) => {
            const code = (err as Error & { code?: number | string } | null)?.code
            if (!err || code === 2 || code === 'ENOENT') resolve()
            else reject(err)
          }))
          this.syncFingerprints.delete(`${hostId}:wiki-page:${path.posix.join(remoteDir, name)}`)
        }
      } finally {
        sftp.end()
      }
    }
    await this.publishWikiPage(hostId, manifest, JSON.stringify(names))
  }

  /**
   * Incrementally pushes local directory files to a remote directory via SFTP without wiping
   * remote-only files (such as skills installed directly by a remote Bot).
   */
  async syncDirectory(hostId: string, localDir: string, remoteAbsDir: string): Promise<void> {
    const files = collectLocalFiles(localDir).sort((a, b) => a.relPosix.localeCompare(b.relPosix))
    const fingerprint = files.map((f) => `${f.relPosix}:${f.size}:${f.mtimeMs}`).join('\n')
    const cacheKey = `${hostId}:dir:${remoteAbsDir}`
    if (this.syncFingerprints.get(cacheKey) === fingerprint) return

    const toUpload = files.filter((f) => {
      const remoteFile = path.posix.join(remoteAbsDir, f.relPosix)
      const fileCacheKey = `${hostId}:dirfile:${remoteFile}`
      return this.syncFingerprints.get(fileCacheKey) !== `${f.size}:${f.mtimeMs}`
    })

    const dirs = new Set<string>([remoteAbsDir])
    for (const f of toUpload) {
      const subDir = path.posix.dirname(path.posix.join(remoteAbsDir, f.relPosix))
      if (subDir && subDir !== '.') dirs.add(subDir)
    }
    const mkdirCmd = `mkdir -p ${Array.from(dirs).map(posixShellQuote).join(' ')}`
    await this.execCommand(hostId, mkdirCmd, 8000)

    if (toUpload.length > 0) {
      const sftp = await this.openSftp(hostId)
      try {
        for (const f of toUpload) {
          const remoteFile = path.posix.join(remoteAbsDir, f.relPosix)
          await this.writeSftpBuffer(sftp, remoteFile, fs.readFileSync(f.absPath))
          this.syncFingerprints.set(`${hostId}:dirfile:${remoteFile}`, `${f.size}:${f.mtimeMs}`)
        }
      } finally {
        try {
          sftp.end()
        } catch {
          // ignore
        }
      }
    }
    this.syncFingerprints.set(cacheKey, fingerprint)
  }

  /**
   * Incrementally pulls new or updated files from a remote directory back into a local directory
   * via SFTP so remote Bot-installed skills are persisted locally as a durable desktop copy.
   */
  async pullDirectory(hostId: string, remoteAbsDir: string, localDir: string): Promise<{ pulledCount: number }> {
    const MAX_FILE_BYTES = 5 * 1024 * 1024
    const MAX_FILES = 600
    const SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv'])
    const resolvedLocalRoot = path.resolve(localDir)
    fs.mkdirSync(resolvedLocalRoot, { recursive: true })

    const sftp = await this.openSftp(hostId)
    let pulledCount = 0
    let visitedFiles = 0

    const walk = async (remoteCurrent: string, relPrefix: string): Promise<void> => {
      if (visitedFiles >= MAX_FILES) return
      let entries
      try {
        entries = await this.readdirSftp(sftp, remoteCurrent)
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
          const buf = await this.readSftpBuffer(sftp, remoteChild)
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
            this.syncFingerprints.set(`${hostId}:dirfile:${remoteChild}`, `${st.size}:${Math.trunc(st.mtimeMs)}`)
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
      this.syncFingerprints.set(`${hostId}:dir:${remoteAbsDir}`, fingerprint)
    }

    return { pulledCount }
  }

  /**
   * Safely removes a single subpath inside a remote directory (e.g., when explicitly uninstalling a skill).
   */
  async removeRemoteSubpath(hostId: string, remoteRootDir: string, relSubpath: string): Promise<void> {
    const normalizedRel = relSubpath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!normalizedRel || normalizedRel === '.' || normalizedRel.split('/').includes('..')) {
      throw new Error(`非法的远端技能相对路径: ${relSubpath}`)
    }
    const target = path.posix.join(remoteRootDir, normalizedRel)
    if (!target.startsWith(remoteRootDir.replace(/\/+$/, '') + '/')) {
      throw new Error(`拒绝删除根目录之外的路径: ${target}`)
    }
    await this.execCommand(hostId, `rm -rf ${posixShellQuote(target)}`, 8000)

    const dirPrefix = `${hostId}:dirfile:${target}`
    for (const key of Array.from(this.syncFingerprints.keys())) {
      if (key === dirPrefix || key.startsWith(`${dirPrefix}/`)) {
        this.syncFingerprints.delete(key)
      }
    }
    this.syncFingerprints.delete(`${hostId}:dir:${remoteRootDir}`)
  }

  private async withExecSlot<T>(
    hostId: string,
    deadline: number,
    command: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    let sem = this.execSemaphores.get(hostId)
    if (!sem) {
      sem = { active: 0, waiters: [] }
      this.execSemaphores.set(hostId, sem)
    }
    if (sem.active < MAX_CONCURRENT_EXEC_PER_HOST) {
      sem.active += 1
    } else {
      const waitBudget = deadline - Date.now()
      if (waitBudget <= 0) {
        if (sem.active === 0 && sem.waiters.length === 0) this.execSemaphores.delete(hostId)
        throw new Error(`SSH 命令超时: ${command.slice(0, 60)}`)
      }
      await new Promise<void>((resolve, reject) => {
        let settled = false
        const waiter: ExecWaiter = {
          grant: () => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            resolve()
          },
          cancel: () => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            const idx = sem!.waiters.indexOf(waiter)
            if (idx >= 0) sem!.waiters.splice(idx, 1)
            if (sem!.active === 0 && sem!.waiters.length === 0) this.execSemaphores.delete(hostId)
            reject(new Error(`SSH 命令超时: ${command.slice(0, 60)}`))
          },
        }
        const timer = setTimeout(() => waiter.cancel(), waitBudget)
        sem!.waiters.push(waiter)
      })
    }
    try {
      return await fn()
    } finally {
      const next = sem.waiters.shift()
      if (next) {
        next.grant()
      } else {
        sem.active -= 1
        if (sem.active === 0) this.execSemaphores.delete(hostId)
      }
    }
  }

  private execOnce(
    client: Client,
    command: string,
    timeoutMs: number,
  ): Promise<{ stdout: string; stderr: string; code: number }> {
    return new Promise((resolve, reject) => {
      let settled = false
      let activeStream: ClientChannel | undefined
      const cleanup = () => {
        clearTimeout(timer)
        client.removeListener?.('close', onClientClose)
      }
      const finishError = (err: Error) => {
        if (settled) return
        settled = true
        cleanup()
        reject(err)
      }
      const onClientClose = () => {
        try {
          activeStream?.close()
          activeStream?.destroy()
        } catch {
          // ignore
        }
        finishError(new Error('SSH connection closed'))
      }
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        cleanup()
        try {
          activeStream?.close()
          activeStream?.destroy()
        } catch {
          // ignore cleanup errors on timed-out channels
        }
        reject(new Error(`SSH 命令超时: ${command.slice(0, 60)}`))
      }, Math.max(1, timeoutMs))

      client.once?.('close', onClientClose)

      try {
        client.exec(command, (err, stream) => {
          if (err) {
            const msg = err instanceof Error ? err.message : String(err)
            finishError(CHANNEL_OPEN_FAILURE_RE.test(msg) ? new ChannelOpenFailureError(msg) : err)
            return
          }
          if (settled) {
            try {
              stream.close()
              stream.destroy()
            } catch {
              // ignore
            }
            return
          }
          activeStream = stream
          let stdout = ''
          let stderr = ''
          stream.setEncoding('utf-8')
          stream.on('data', (chunk: string) => {
            stdout += chunk
          })
          stream.stderr.setEncoding('utf-8')
          stream.stderr.on('data', (chunk: string) => {
            stderr += chunk
          })
          stream.on('error', (streamErr: Error) => {
            finishError(streamErr)
          })
          stream.on('close', (code: number | null) => {
            if (settled) return
            settled = true
            cleanup()
            resolve({ stdout, stderr, code: code ?? 0 })
          })
        })
      } catch (syncErr) {
        finishError(syncErr instanceof Error ? syncErr : new Error(String(syncErr)))
      }
    })
  }

  async execCommand(hostId: string, command: string, timeoutMs = 10_000): Promise<{ stdout: string; stderr: string; code: number }> {
    const deadline = Date.now() + timeoutMs
    for (let attempt = 0; ; attempt++) {
      try {
        // Connect before acquiring an exec slot so slow handshakes never starve active channels.
        const client = await this.connect(hostId)
        return await this.withExecSlot(hostId, deadline, command, () => {
          const remaining = deadline - Date.now()
          if (remaining <= 0) throw new Error(`SSH 命令超时: ${command.slice(0, 60)}`)
          return this.execOnce(client, command, remaining)
        })
      } catch (err) {
        // Only retry when client.exec failed to open a channel before the remote command started.
        if (err instanceof ChannelOpenFailureError && attempt < CHANNEL_OPEN_RETRY_DELAYS_MS.length) {
          const delay = CHANNEL_OPEN_RETRY_DELAYS_MS[attempt] + Math.random() * 80
          if (Date.now() + delay < deadline) {
            console.warn('SSH channel open failed, retrying', hostId, attempt + 1, err.message)
            await new Promise((resolve) => setTimeout(resolve, delay))
            continue
          }
        }
        throw err
      }
    }
  }

  async execStream(hostId: string, command: string): Promise<ClientChannel> {
    const client = await this.connect(hostId)
    return new Promise((resolve, reject) => {
      client.exec(command, (err, stream) => {
        if (err) reject(err)
        else resolve(stream)
      })
    })
  }

  async openShell(hostId: string, opts: { cols: number; rows: number; command?: string }): Promise<ClientChannel> {
    const client = await this.connect(hostId)
    const pty = { term: 'xterm-256color', cols: opts.cols, rows: opts.rows }
    return new Promise((resolve, reject) => {
      const onOpen = (err: Error | undefined, stream: ClientChannel) => {
        if (err) reject(err)
        else resolve(stream)
      }
      if (opts.command) client.exec(opts.command, { pty }, onOpen)
      else client.shell(pty, onOpen)
    })
  }
}
