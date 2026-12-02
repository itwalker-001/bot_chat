import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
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
    profileName: '我（本机）',
    profileInitials: '本',
    profileAvatarSeed: '',
  },
  {
    id: 'remote-dev',
    name: '远端开发机',
    kind: 'remote',
    address: 'root@172.16.10.137:22',
    host: '172.16.10.137',
    port: '22',
    username: 'root',
    authMethod: 'key',
    keyPath: '~/.ssh/id_ed25519',
    status: 'disconnected',
    profileName: '远端开发机',
    profileInitials: '远',
    profileAvatarSeed: 'beam:sky',
  },
]

function sanitizeHost(record: StoredHostRecord): HostConfig {
  const { encryptedPassword: _p, encryptedPassphrase: _k, ...publicHost } = record
  return publicHost
}

export class HostsRegistry {
  private dataDir: string
  private readonly cipher: SecretCipher
  private state: HostsRegistryFile

  constructor(dataDir: string, cipher: SecretCipher) {
    this.dataDir = dataDir
    this.cipher = cipher
    this.state = this.load()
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
          const hosts = parsed.hosts.map((h) => ({
            ...h,
            status: h.kind === 'local' ? ('connected' as HostStatus) : ('disconnected' as HostStatus),
          }))
          const activeHostId =
            parsed.activeHostId && hosts.some((h) => h.id === parsed.activeHostId)
              ? parsed.activeHostId
              : hosts[0].id
          return { activeHostId, hosts }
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
      hosts: this.state.hosts.map(sanitizeHost),
      activeHostId: this.state.activeHostId,
    }
  }

  getLocalHost(): HostConfig {
    const found = this.state.hosts.find((h) => h.id === 'local') ?? this.state.hosts[0]
    return sanitizeHost(found)
  }

  getActiveHost(): HostConfig {
    // Unified single local database: workspace data always lives on 'local'; remote hosts only provide project directories/execution
    return this.getLocalHost()
  }

  getHost(hostId: string): HostConfig | undefined {
    const found = this.state.hosts.find((h) => h.id === hostId)
    return found ? sanitizeHost(found) : undefined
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
    return sanitizeHost(target)
  }

  setStatus(hostId: string, status: HostStatus): HostConfig | undefined {
    const target = this.state.hosts.find((h) => h.id === hostId)
    if (!target) return undefined
    target.status = target.kind === 'local' ? 'connected' : status
    return sanitizeHost(target)
  }

  upsert(input: UpsertHostInput): { host: HostConfig; created: boolean } {
    const port = input.port.trim() || '22'
    const hostAddr = input.host.trim()
    const username = input.username.trim()
    const name = input.name.trim() || hostAddr
    const address = `${username}@${hostAddr}:${port}`

    if (input.id) {
      const idx = this.state.hosts.findIndex((h) => h.id === input.id)
      if (idx >= 0) {
        const prev = this.state.hosts[idx]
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
              ? Boolean(input.passphrase?.trim()) || Boolean(prev.hasPassphrase)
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
                : prev.encryptedPassphrase
              : undefined,
          proxyJump: input.proxyJump?.trim() || undefined,
          keepAliveSec: input.keepAliveSec?.trim() || undefined,
        }
        this.state.hosts[idx] = updated
        this.persist()
        return { host: sanitizeHost(updated), created: false }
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
      keepAliveSec: input.keepAliveSec?.trim() || undefined,
      status: 'disconnected',
      profileName: name,
      profileInitials: Array.from(name)[0] ?? '远',
      profileAvatarSeed: 'beam:nova',
    }
    this.state.hosts.push(created)
    this.persist()
    return { host: sanitizeHost(created), created: true }
  }

  updateProfile(hostId: string, patch: HostProfilePatch): HostConfig {
    const target = this.state.hosts.find((h) => h.id === hostId)
    if (!target) throw new Error(`Host not found: ${hostId}`)
    Object.assign(target, patch)
    this.persist()
    return sanitizeHost(target)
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
