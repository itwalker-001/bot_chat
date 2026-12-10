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
  encryptedProxyUrl?: string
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

function proxyUrlHasCredentials(url: string): boolean {
  return /^[a-z0-9+.-]+:\/\/[^/@\s]+@/i.test(url)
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

  private toPublicHost(record: StoredHostRecord): HostConfig {
    const {
      encryptedPassword: _p,
      encryptedPassphrase: _k,
      encryptedProxyUrl,
      proxyUrl,
      ...publicHost
    } = record
    let resolvedProxyUrl = proxyUrl
    if (encryptedProxyUrl) {
      try {
        resolvedProxyUrl = this.cipher.decrypt(encryptedProxyUrl)
      } catch {
        resolvedProxyUrl = undefined
      }
    }
    return resolvedProxyUrl ? { ...publicHost, proxyUrl: resolvedProxyUrl } : publicHost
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

  private proxyFields(raw?: string): Pick<StoredHostRecord, 'proxyUrl' | 'encryptedProxyUrl'> {
    const url = raw?.trim() || ''
    if (!url) return { proxyUrl: undefined, encryptedProxyUrl: undefined }
    // Proxy credentials are encrypted at rest like SSH passwords.
    if (proxyUrlHasCredentials(url)) {
      return { proxyUrl: undefined, encryptedProxyUrl: this.cipher.encrypt(url) }
    }
    return { proxyUrl: url, encryptedProxyUrl: undefined }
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
          ...this.proxyFields(input.proxyUrl),
          proxyNoProxy: input.proxyNoProxy?.trim() || undefined,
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
      ...this.proxyFields(input.proxyUrl),
      proxyNoProxy: input.proxyNoProxy?.trim() || undefined,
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
