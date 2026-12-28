import fs from 'fs'
import { Client, type ClientChannel, type ConnectConfig, type SFTPWrapper } from 'ssh2'
import type { UpsertHostInput } from '../../shared/ipc'
import { canReuseSshCredentials } from '../../shared/ssh-credentials'
import type { HostConfig, HostStatus } from '../../shared/types'
import { expandTilde } from './path-resolver'
import type { HostsRegistry } from '../storage/hosts-registry'
import {
  sftpDownloadFile,
  sftpPublishHistorySnapshot,
  sftpPublishWikiPage,
  sftpPullDirectory,
  sftpReadFile,
  sftpRealpath,
  sftpRemoveRemoteSubpath,
  sftpSyncDirectory,
  sftpSyncWikiPages,
  sftpUploadFile,
  type SshSftpContext,
} from './ssh-sftp'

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

  private sftpContext(): SshSftpContext {
    return {
      openSftp: (hostId) => this.openSftp(hostId),
      execCommand: (hostId, command, timeoutMs) => this.execCommand(hostId, command, timeoutMs),
      syncFingerprints: this.syncFingerprints,
      wikiSyncs: this.wikiSyncs,
      uploadFile: (hostId, remoteAbsPath, content) => this.uploadFile(hostId, remoteAbsPath, content),
      publishWikiPage: (hostId, remoteAbsPath, content) => this.publishWikiPage(hostId, remoteAbsPath, content),
    }
  }

  /** Resolve symlinks before serving resources from a preview directory. */
  async realpath(hostId: string, remotePath: string): Promise<string> {
    return sftpRealpath(this.sftpContext(), hostId, remotePath)
  }

  /** Read a bounded regular file through SFTP without executing its contents. */
  async readFile(hostId: string, remotePath: string, maxBytes: number): Promise<Buffer> {
    return sftpReadFile(this.sftpContext(), hostId, remotePath, maxBytes)
  }

  /** Stream a regular file from the remote host directly to a local destination path. */
  async downloadFile(hostId: string, remotePath: string, localDestPath: string): Promise<void> {
    return sftpDownloadFile(this.sftpContext(), hostId, remotePath, localDestPath)
  }

  /**
   * Uploads a single file to the remote host via SFTP (skipped if identical content was already synced).
   */
  async uploadFile(hostId: string, remoteAbsPath: string, content: Buffer | string): Promise<void> {
    return sftpUploadFile(this.sftpContext(), hostId, remoteAbsPath, content)
  }

  /** Content-addressed history snapshots are private and never exposed half-written. */
  async publishHistorySnapshot(hostId: string, target: string, content: string): Promise<void> {
    return sftpPublishHistorySnapshot(this.sftpContext(), hostId, target, content)
  }

  /** Publishes a Wiki page atomically so a reader never observes a partial upload. */
  async publishWikiPage(hostId: string, remoteAbsPath: string, content: string): Promise<void> {
    return sftpPublishWikiPage(this.sftpContext(), hostId, remoteAbsPath, content)
  }

  /** Mirrors only managed flat Wiki pages; skips SSH work until content changes. */
  async syncWikiPages(hostId: string, remoteDir: string, pages: Record<string, string>): Promise<void> {
    return sftpSyncWikiPages(this.sftpContext(), hostId, remoteDir, pages)
  }

  /**
   * Incrementally pushes local directory files to a remote directory via SFTP without wiping
   * remote-only files (such as skills installed directly by a remote Bot).
   */
  async syncDirectory(hostId: string, localDir: string, remoteAbsDir: string): Promise<void> {
    return sftpSyncDirectory(this.sftpContext(), hostId, localDir, remoteAbsDir)
  }

  /**
   * Incrementally pulls new or updated files from a remote directory back into a local directory
   * via SFTP so remote Bot-installed skills are persisted locally as a durable desktop copy.
   */
  async pullDirectory(hostId: string, remoteAbsDir: string, localDir: string): Promise<{ pulledCount: number }> {
    return sftpPullDirectory(this.sftpContext(), hostId, remoteAbsDir, localDir)
  }

  /**
   * Safely removes a single subpath inside a remote directory (e.g., when explicitly uninstalling a skill).
   */
  async removeRemoteSubpath(hostId: string, remoteRootDir: string, relSubpath: string): Promise<void> {
    return sftpRemoveRemoteSubpath(this.sftpContext(), hostId, remoteRootDir, relSubpath)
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
