import fs from 'fs'
import os from 'os'
import path from 'path'
import { DEFAULT_PROXY_CONFIG, type ProxyConfig } from '../../shared/types'
import { expandTilde } from '../runtime/path-resolver'

export interface BootstrapConfig {
  dataDir: string
  version: number
  proxy?: ProxyConfig
}

const MIGRATE_FILES = ['hosts.json', 'cli-relays.json'] as const
const MIGRATE_DIRS = ['hosts', 'skills', 'claude-relay-configs', 'pi-backups', 'attachments', 'runtime', 'logs'] as const

function resolveDefaultDataDir(): string {
  const home = process.platform === 'win32' ? (process.env.USERPROFILE || os.homedir()) : os.homedir()
  return path.join(home, '.bot_chat')
}

export class BootstrapStorage {
  private readonly bootstrapPath: string
  private readonly defaultDataDir: string
  private currentDataDir: string
  private currentProxy: ProxyConfig = { ...DEFAULT_PROXY_CONFIG }

  constructor(userDataDir: string, defaultDataDir?: string) {
    fs.mkdirSync(userDataDir, { recursive: true })
    this.bootstrapPath = path.join(userDataDir, 'bootstrap.json')
    this.defaultDataDir = defaultDataDir ?? resolveDefaultDataDir()
    this.currentDataDir = this.loadOrInit()
  }

  private loadOrInit(): string {
    try {
      if (fs.existsSync(this.bootstrapPath)) {
        const raw = fs.readFileSync(this.bootstrapPath, 'utf-8')
        const parsed = JSON.parse(raw) as Partial<BootstrapConfig>
        if (parsed.proxy && typeof parsed.proxy === 'object') {
          this.currentProxy = {
            enabled: Boolean(parsed.proxy.enabled),
            url: typeof parsed.proxy.url === 'string' ? parsed.proxy.url : '',
            noProxy:
              typeof parsed.proxy.noProxy === 'string'
                ? parsed.proxy.noProxy
                : DEFAULT_PROXY_CONFIG.noProxy,
          }
        }
        if (parsed.dataDir && typeof parsed.dataDir === 'string') {
          const resolved = path.resolve(parsed.dataDir)
          fs.mkdirSync(resolved, { recursive: true })
          return resolved
        }
      }
    } catch {
      // Fall back to default dataDir if bootstrap.json is corrupted
    }
    const fallback = path.resolve(this.defaultDataDir)
    fs.mkdirSync(fallback, { recursive: true })
    this.writeBootstrap(fallback)
    return fallback
  }

  private writeBootstrap(dataDir: string, proxy: ProxyConfig = this.currentProxy): void {
    const tmp = `${this.bootstrapPath}.tmp`
    const payload: BootstrapConfig = { dataDir, version: 1, proxy }
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf-8')
    fs.renameSync(tmp, this.bootstrapPath)
  }

  getProxy(): ProxyConfig {
    return { ...this.currentProxy }
  }

  setProxy(next: ProxyConfig): ProxyConfig {
    this.currentProxy = {
      enabled: Boolean(next.enabled),
      url: next.url.trim(),
      noProxy: next.noProxy.trim() || DEFAULT_PROXY_CONFIG.noProxy,
    }
    this.writeBootstrap(this.currentDataDir, this.currentProxy)
    return this.getProxy()
  }

  getDataDir(): string {
    return this.currentDataDir
  }

  getDefaultDataDir(): string {
    return path.resolve(this.defaultDataDir)
  }

  ensureSubdirs(dataDir = this.currentDataDir): void {
    fs.mkdirSync(path.join(dataDir, 'hosts'), { recursive: true })
    fs.mkdirSync(path.join(dataDir, 'logs'), { recursive: true })
  }

  validateTargetDir(nextDirInput: string): { ok: true; resolved: string } | { ok: false; error: string } {
    const trimmed = nextDirInput.trim()
    if (!trimmed) return { ok: false, error: '目标目录不能为空' }
    const expanded = expandTilde(trimmed)
    const resolved = path.resolve(expanded)
    const current = path.resolve(this.currentDataDir)

    const normResolved = process.platform === 'win32' ? resolved.toLowerCase() : resolved
    const normCurrent = process.platform === 'win32' ? current.toLowerCase() : current

    if (normResolved === normCurrent) {
      return { ok: false, error: '目标目录与当前数据目录相同' }
    }
    const rel = path.relative(normCurrent, normResolved)
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      return { ok: false, error: '目标目录不能是当前数据目录的子目录' }
    }
    try {
      fs.mkdirSync(resolved, { recursive: true })
      const probe = path.join(resolved, `.bot-chat-probe-${Date.now()}`)
      fs.writeFileSync(probe, 'ok', 'utf-8')
      fs.unlinkSync(probe)
      return { ok: true, resolved }
    } catch (err) {
      return { ok: false, error: `目录不可写：${err instanceof Error ? err.message : String(err)}` }
    }
  }

  applyDataDirChange(
    nextDirInput: string,
    mode: 'move' | 'switch',
    beforeSwitch: () => void,
    afterSwitch: () => void,
  ): { ok: boolean; dataDir: string; error?: string } {
    const check = this.validateTargetDir(nextDirInput)
    if (!check.ok) {
      return { ok: false, dataDir: this.currentDataDir, error: check.error }
    }
    const prevDir = this.currentDataDir
    const nextDir = check.resolved

    try {
      beforeSwitch()
      this.ensureSubdirs(nextDir)

      if (mode === 'move') {
        for (const fileName of MIGRATE_FILES) {
          const src = path.join(prevDir, fileName)
          if (fs.existsSync(src)) {
            fs.copyFileSync(src, path.join(nextDir, fileName))
          }
        }
        for (const dirName of MIGRATE_DIRS) {
          const src = path.join(prevDir, dirName)
          if (fs.existsSync(src)) {
            fs.cpSync(src, path.join(nextDir, dirName), { recursive: true, force: true })
          }
        }
      }

      this.writeBootstrap(nextDir)
      this.currentDataDir = nextDir
      afterSwitch()
      return { ok: true, dataDir: this.currentDataDir }
    } catch (err) {
      afterSwitch()
      return {
        ok: false,
        dataDir: this.currentDataDir,
        error: `切换数据目录失败：${err instanceof Error ? err.message : String(err)}`,
      }
    }
  }
}
