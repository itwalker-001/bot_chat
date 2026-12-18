import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { normalizeRemoteAgentProxyUrl, normalizeRemoteNoProxy } from '../../shared/network-proxy'
import { canReuseSshCredentials } from '../../shared/ssh-credentials'
import type { HostConfig, HostStatus } from '../../shared/types'
import type { HostProfilePatch, UpsertHostInput } from '../../shared/ipc'

export interface SecretCipher {
  encrypt(plain: string): string
  decrypt(cipher: string): string
}

interface StoredHostRecord extends HostConfig {
  encryptedPassword?: string
  encryptedPassphrase?: string
}

/** Pre-0.8 records may still carry per-host proxy fields; they are dropped on load. */
interface LegacyProxyFields {
  proxyUrl?: unknown
  proxyNoProxy?: unknown
  encryptedProxyUrl?: unknown
}

interface HostsRegistryFile {
  activeHostId: string
  hosts: StoredHostRecord[]
}

const DEFAULT_HOSTS: StoredHostRecord[] = [
  {
    id: 'local',
    name: '本机',
    kind: 'local',
    status: 'connected',
    profileName: '我',
    profileInitials: '我',
    profileAvatarSeed: '',
  },
]

export class HostsRegistry {
  private dataDir: string
  private readonly cipher: SecretCipher
  private state: HostsRegistryFile

  constructor(dataDir: string, cipher: SecretCipher) {
    this.dataDir = dataDir
    this.cipher = cipher
    this.state = this.load()
  }

  private toPublicHost(record: StoredHostRecord): HostConfig {
    const { encryptedPassword: _p, encryptedPassphrase: _k, ...publicHost } = record
    return publicHost
  }

  private get filePath(): string {
    return path.join(this.dataDir, 'hosts.json')
  }

  reload(nextDataDir: string): void {
    this.dataDir = nextDataDir
    this.state = this.load()
  }

  private load(): HostsRegistryFile {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf-8')
        const parsed = JSON.parse(raw) as Partial<HostsRegistryFile>
        if (Array.isArray(parsed.hosts) && parsed.hosts.length > 0) {
          let strippedLegacyProxy = false
          const hosts = parsed.hosts.map((h) => {
            const { proxyUrl, proxyNoProxy, encryptedProxyUrl, agentProxyUrl, remoteNoProxy, ...rest } = h as StoredHostRecord & LegacyProxyFields
            const agentProxy = h.kind === 'remote' && typeof agentProxyUrl === 'string'
              ? normalizeRemoteAgentProxyUrl(agentProxyUrl)
              : undefined
            const noProxy = h.kind === 'remote' ? normalizeRemoteNoProxy(remoteNoProxy) : undefined
            if (proxyUrl !== undefined || proxyNoProxy !== undefined || encryptedProxyUrl !== undefined) {
              strippedLegacyProxy = true
            }
            return {
              ...rest,
              agentProxyUrl: agentProxy?.ok ? agentProxy.value || undefined : undefined,
              remoteNoProxy: noProxy?.ok ? noProxy.value || undefined : undefined,
              status: h.kind === 'local' ? ('connected' as HostStatus) : ('disconnected' as HostStatus),
            }
          })
          const activeHostId =
            parsed.activeHostId && hosts.some((h) => h.id === parsed.activeHostId)
              ? parsed.activeHostId
              : hosts[0].id
          const loaded = { activeHostId, hosts }
          if (strippedLegacyProxy) this.persist(loaded)
          return loaded
        }
      }
    } catch {
      // Fallback to default hosts
    }
    const initial: HostsRegistryFile = {
      activeHostId: 'local',
      hosts: DEFAULT_HOSTS.map((h) => ({ ...h })),
    }
    this.persist(initial)
    return initial
  }

  private persist(data = this.state): void {
    fs.mkdirSync(this.dataDir, { recursive: true })
    const tmp = `${this.filePath}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8')
    fs.renameSync(tmp, this.filePath)
  }

  list(): { hosts: HostConfig[]; activeHostId: string } {
    return {
      hosts: this.state.hosts.map((h) => this.toPublicHost(h)),
      activeHostId: this.state.activeHostId,
    }
  }

  getLocalHost(): HostConfig {
    const found = this.state.hosts.find((h) => h.id === 'local') ?? this.state.hosts[0]
    return this.toPublicHost(found)
  }

  getActiveHost(): HostConfig {
    // Unified single local database: workspace data always lives on 'local'; remote hosts only provide project directories/execution
    return this.getLocalHost()
  }

  getHost(hostId: string): HostConfig | undefined {
    const found = this.state.hosts.find((h) => h.id === hostId)
    return found ? this.toPublicHost(found) : undefined
  }

  getDecryptedCredentials(hostId: string): { password?: string; passphrase?: string } {
    const found = this.state.hosts.find((h) => h.id === hostId)
    if (!found) return {}
    return {
      password: found.encryptedPassword ? this.cipher.decrypt(found.encryptedPassword) : undefined,
      passphrase: found.encryptedPassphrase ? this.cipher.decrypt(found.encryptedPassphrase) : undefined,
    }
  }

  setActiveHost(hostId: string): HostConfig {
    const target = this.state.hosts.find((h) => h.id === hostId)
    if (!target) {
      throw new Error(`Host not found: ${hostId}`)
    }
    this.state.activeHostId = target.id
    this.persist()
    return this.toPublicHost(target)
  }

  setStatus(hostId: string, status: HostStatus): HostConfig | undefined {
    const target = this.state.hosts.find((h) => h.id === hostId)
    if (!target) return undefined
    target.status = target.kind === 'local' ? 'connected' : status
    return this.toPublicHost(target)
  }

  upsert(input: UpsertHostInput): { host: HostConfig; created: boolean } {
    const agentProxy = normalizeRemoteAgentProxyUrl(input.agentProxyUrl ?? '')
    if (!agentProxy.ok) throw new Error(agentProxy.message)
    const noProxy = normalizeRemoteNoProxy(input.remoteNoProxy === undefined ? '' : input.remoteNoProxy)
    if (!noProxy.ok) throw new Error(noProxy.message)
    const port = input.port.trim() || '22'
    const hostAddr = input.host.trim()
    const username = input.username.trim()
    const name = input.name.trim() || hostAddr
    const address = `${username}@${hostAddr}:${port}`

    if (input.id) {
      const idx = this.state.hosts.findIndex((h) => h.id === input.id)
      if (idx >= 0) {
        const prev = this.state.hosts[idx]
        const reuse = canReuseSshCredentials(prev, input)
        if (!reuse && input.authMethod === 'password' && !input.password?.trim()) {
          throw new Error('连接信息已变更，请重新输入密码')
        }
        const updated: StoredHostRecord = {
          ...prev,
          name,
          address,
          host: hostAddr,
          port,
          username,
          authMethod: input.authMethod,
          keyPath: input.authMethod === 'key' ? input.keyPath?.trim() : undefined,
          hasPassphrase:
            input.authMethod === 'key'
              ? Boolean(input.passphrase?.trim()) || (reuse && Boolean(prev.hasPassphrase))
              : false,
          encryptedPassword:
            input.authMethod === 'password'
              ? input.password?.trim()
                ? this.cipher.encrypt(input.password.trim())
                : prev.encryptedPassword
              : undefined,
          encryptedPassphrase:
            input.authMethod === 'key'
              ? input.passphrase?.trim()
                ? this.cipher.encrypt(input.passphrase.trim())
                : reuse ? prev.encryptedPassphrase : undefined
              : undefined,
          proxyJump: input.proxyJump?.trim() || undefined,
          agentProxyUrl: prev.kind === 'remote'
            ? input.agentProxyUrl === undefined ? prev.agentProxyUrl : agentProxy.value || undefined
            : undefined,
          remoteNoProxy: prev.kind === 'remote'
            ? input.remoteNoProxy === undefined ? prev.remoteNoProxy : noProxy.value || undefined
            : undefined,
          keepAliveSec: input.keepAliveSec?.trim() || undefined,
        }
        this.state.hosts[idx] = updated
        this.persist()
        return { host: this.toPublicHost(updated), created: false }
      }
    }

    const id = crypto.randomUUID()
    const created: StoredHostRecord = {
      id,
      name,
      kind: 'remote',
      address,
      host: hostAddr,
      port,
      username,
      authMethod: input.authMethod,
      keyPath: input.authMethod === 'key' ? input.keyPath?.trim() : undefined,
      hasPassphrase: input.authMethod === 'key' && Boolean(input.passphrase?.trim()),
      encryptedPassword:
        input.authMethod === 'password' && input.password?.trim()
          ? this.cipher.encrypt(input.password.trim())
          : undefined,
      encryptedPassphrase:
        input.authMethod === 'key' && input.passphrase?.trim()
          ? this.cipher.encrypt(input.passphrase.trim())
          : undefined,
      proxyJump: input.proxyJump?.trim() || undefined,
      agentProxyUrl: agentProxy.value || undefined,
      remoteNoProxy: noProxy.value || undefined,
      keepAliveSec: input.keepAliveSec?.trim() || undefined,
      status: 'disconnected',
      profileName: name,
      profileInitials: Array.from(name)[0] ?? '远',
      profileAvatarSeed: 'beam:nova',
    }
    this.state.hosts.push(created)
    this.persist()
    return { host: this.toPublicHost(created), created: true }
  }

  updateProfile(hostId: string, patch: HostProfilePatch): HostConfig {
    const target = this.state.hosts.find((h) => h.id === hostId)
    if (!target) throw new Error(`Host not found: ${hostId}`)
    Object.assign(target, patch)
    this.persist()
    return this.toPublicHost(target)
  }

  remove(hostId: string): { nextActiveHostId: string } {
    if (hostId === 'local') throw new Error('不能移除本机主机')
    this.state.hosts = this.state.hosts.filter((h) => h.id !== hostId)
    if (this.state.activeHostId === hostId) {
      this.state.activeHostId = this.state.hosts.find((h) => h.id === 'local')?.id ?? this.state.hosts[0].id
    }
    this.persist()
    return { nextActiveHostId: this.state.activeHostId }
  }
}
