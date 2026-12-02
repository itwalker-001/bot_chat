import fs from 'fs'
import { Client, type ClientChannel, type ConnectConfig } from 'ssh2'
import type { HostConfig, HostStatus } from '../../shared/types'
import { expandTilde } from './path-resolver'
import type { HostsRegistry } from '../storage/hosts-registry'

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

function buildAuthConfig(host: HostConfig, creds: { password?: string; passphrase?: string }): Partial<ConnectConfig> {
  if (host.authMethod === 'password') {
    return { password: creds.password }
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

export class SshPool {
  private readonly hostsRegistry: HostsRegistry
  private readonly onStatus: (hostId: string, status: HostStatus, reason?: string) => void
  private readonly connections = new Map<string, ActiveSshEntry>()
  private readonly connecting = new Map<string, Promise<Client>>()

  constructor(
    hostsRegistry: HostsRegistry,
    onStatus: (hostId: string, status: HostStatus, reason?: string) => void,
  ) {
    this.hostsRegistry = hostsRegistry
    this.onStatus = onStatus
  }

  isConnected(hostId: string): boolean {
    return this.connections.has(hostId)
  }

  async connect(hostId: string): Promise<Client> {
    const existing = this.connections.get(hostId)
    if (existing) return existing.client

    const pending = this.connecting.get(hostId)
    if (pending) return pending

    const host = this.hostsRegistry.getHost(hostId)
    if (!host || host.kind !== 'remote') {
      throw new Error(`无效的远程 SSH 主机：${hostId}`)
    }

    const promise = this.establish(host)
    this.connecting.set(hostId, promise)
    try {
      return await promise
    } finally {
      this.connecting.delete(hostId)
    }
  }

  private async establish(host: HostConfig): Promise<Client> {
    this.hostsRegistry.setStatus(host.id, 'connecting')
    this.onStatus(host.id, 'connecting')

    const creds = this.hostsRegistry.getDecryptedCredentials(host.id)
    const keepaliveSec = Math.max(5, Number(host.keepAliveSec || '30') || 30)
    const targetPort = Number(host.port || '22') || 22
    const targetHost = host.host?.trim()
    if (!targetHost) {
      this.hostsRegistry.setStatus(host.id, 'disconnected')
      this.onStatus(host.id, 'disconnected', '主机地址为空')
      throw new Error('远程主机地址不能为空')
    }

    let jumpClient: Client | undefined
    let sock: ClientChannel | undefined

    try {
      const authCfg = buildAuthConfig(host, creds)

      if (host.proxyJump?.trim()) {
        const jump = parseProxyJump(host.proxyJump)
        jumpClient = new Client()
        await new Promise<void>((resolve, reject) => {
          jumpClient!
            .once('ready', () => resolve())
            .once('error', (err) => reject(new Error(`跳板机连接失败：${err.message}`)))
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
          jumpClient!.forwardOut('127.0.0.1', 0, targetHost, targetPort, (err, stream) => {
            if (err) reject(new Error(`ProxyJump 转发失败：${err.message}`))
            else resolve(stream)
          })
        })
      }

      const client = new Client()
      await new Promise<void>((resolve, reject) => {
        client
          .once('ready', () => resolve())
          .once('error', (err) => reject(err))
          .connect({
            ...(sock ? { sock } : { host: targetHost, port: targetPort }),
            username: host.username || 'root',
            ...authCfg,
            readyTimeout: 15_000,
            keepaliveInterval: keepaliveSec * 1000,
            keepaliveCountMax: 3,
          })
      })

      client.on('close', () => {
        if (this.connections.get(host.id)?.client === client) {
          this.connections.delete(host.id)
          jumpClient?.end()
          this.hostsRegistry.setStatus(host.id, 'disconnected')
          this.onStatus(host.id, 'disconnected')
        }
      })

      client.on('error', (err) => {
        if (this.connections.get(host.id)?.client === client) {
          this.connections.delete(host.id)
          jumpClient?.end()
          this.hostsRegistry.setStatus(host.id, 'disconnected')
          this.onStatus(host.id, 'disconnected', err.message)
        }
      })

      this.connections.set(host.id, { client, jumpClient })
      this.hostsRegistry.setStatus(host.id, 'connected')
      this.onStatus(host.id, 'connected')
      return client
    } catch (err) {
      jumpClient?.end()
      const msg = err instanceof Error ? err.message : String(err)
      this.hostsRegistry.setStatus(host.id, 'disconnected')
      this.onStatus(host.id, 'disconnected', msg)
      throw err
    }
  }

  disconnect(hostId: string): void {
    const entry = this.connections.get(hostId)
    this.connections.delete(hostId)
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
    for (const hostId of Array.from(this.connections.keys())) {
      this.disconnect(hostId)
    }
  }

  async execCommand(hostId: string, command: string, timeoutMs = 10_000): Promise<{ stdout: string; stderr: string; code: number }> {
    const client = await this.connect(hostId)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`SSH 命令超时: ${command.slice(0, 60)}`)), timeoutMs)
      client.exec(command, (err, stream) => {
        if (err) {
          clearTimeout(timer)
          reject(err)
          return
        }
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
        stream.on('close', (code: number | null) => {
          clearTimeout(timer)
          resolve({ stdout, stderr, code: code ?? 0 })
        })
      })
    })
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

  async openShell(hostId: string, opts: { cols: number; rows: number }): Promise<ClientChannel> {
    const client = await this.connect(hostId)
    return new Promise((resolve, reject) => {
      client.shell(
        {
          term: 'xterm-256color',
          cols: opts.cols,
          rows: opts.rows,
        },
        (err, stream) => {
          if (err) reject(err)
          else resolve(stream)
        },
      )
    })
  }
}
