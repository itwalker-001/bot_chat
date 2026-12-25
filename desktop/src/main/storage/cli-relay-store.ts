import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  normalizeRelayBaseUrl,
  OFFICIAL_PROFILE_ID,
  resolveEffectiveModelRoute,
  type ClaudeAuthHeaderMode,
  type CliAdapterRelayConfig,
  type CliAdapterRelayDiagnostics,
  type CliAdapterRelayDraft,
  type CliRelayEngine,
  type CliRelayModelMeta,
  type CliRelayProfile,
} from '../../shared/cli-relay'
import type { HostConfig } from '../../shared/types'
import type { SshPool } from '../runtime/ssh-pool'
import type { SecretCipher } from './hosts-registry'

const FILE_NAME = 'cli-relays.json'
const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`

interface StoredCliRelayProfile {
  id: string
  name: string
  baseUrl: string
  enabled?: boolean
  encryptedSecret: string
  models: string[]
  modelMeta?: Record<string, CliRelayModelMeta>
  authHeaderMode?: ClaudeAuthHeaderMode
  defaultSonnetModel?: string
  defaultOpusModel?: string
  defaultHaikuModel?: string
}

interface StoredEngineRelayConfig {
  officialEnabled?: boolean
  activeProfileId: string
  coexistInModelPicker: boolean
  relays: StoredCliRelayProfile[]
}

interface StoredCliRelaysFile {
  version: 1
  hosts: Record<string, Partial<Record<CliRelayEngine, StoredEngineRelayConfig>>>
}

export interface ResolvedCliRelayProfile extends Omit<CliRelayProfile, 'hasSecret'> {
  enabled: boolean
  secret: string
}

export interface ResolvedCliAdapterRelayConfig {
  engine: CliRelayEngine
  officialEnabled: boolean
  activeProfileId: string
  coexistInModelPicker: boolean
  relays: ResolvedCliRelayProfile[]
}

const DEFAULT_CIPHER: SecretCipher = {
  encrypt: (plain) => `b64:${Buffer.from(plain, 'utf-8').toString('base64')}`,
  decrypt: (cipher) =>
    cipher.startsWith('b64:') ? Buffer.from(cipher.slice(4), 'base64').toString('utf-8') : cipher,
}

function emptyStore(): StoredCliRelaysFile {
  return { version: 1, hosts: {} }
}

function normalizeModelsList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

function normalizeModelMeta(raw: unknown, allowedModels: string[]): Record<string, CliRelayModelMeta> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const allowed = new Set(allowedModels)
  const out: Record<string, CliRelayModelMeta> = {}
  let count = 0
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const modelId = key.trim()
    if (!modelId || !allowed.has(modelId) || !value || typeof value !== 'object' || Array.isArray(value)) continue
    const entry = value as Record<string, unknown>
    const name = typeof entry.name === 'string' ? entry.name.trim() : ''
    const rawCw = entry.contextWindow
    const cw =
      typeof rawCw === 'number' && Number.isFinite(rawCw) && rawCw > 0 ? Math.round(rawCw) : undefined
    if (!name && !cw) continue
    out[modelId] = {
      ...(name ? { name } : {}),
      ...(cw ? { contextWindow: cw } : {}),
    }
    count++
  }
  return count > 0 ? out : undefined
}

function normalizeAuthHeaderMode(raw: unknown): ClaudeAuthHeaderMode {
  return raw === 'auth-token' ? 'auth-token' : 'api-key'
}

export function validateCliRelayDraft(engine: CliRelayEngine, draft: CliAdapterRelayDraft): void {
  if (!draft || typeof draft !== 'object') {
    throw new Error('中转站配置格式无效')
  }
  if (!Array.isArray(draft.relays) || draft.relays.length > 20) {
    throw new Error('单个适配器最多配置 20 个中转站')
  }

  const ids = new Set<string>()
  const names = new Set<string>()
  for (const relay of draft.relays) {
    const id = relay.id?.trim() ?? ''
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id) || id === OFFICIAL_PROFILE_ID || ids.has(id)) {
      throw new Error('中转站标识无效或重复')
    }
    ids.add(id)

    const name = relay.name?.trim() ?? ''
    if (!name || name.length > 80 || name === '官方' || names.has(name)) {
      throw new Error('中转站名称不能为空、不能为「官方」且不能重复')
    }
    names.add(name)

    const baseUrl = normalizeRelayBaseUrl(relay.baseUrl ?? '')
    let parsed: URL
    try {
      parsed = new URL(baseUrl)
    } catch {
      throw new Error(`「${name}」的 Base URL 无效`)
    }
    if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password || parsed.hash) {
      throw new Error(`「${name}」的 Base URL 仅支持无账号密码的 HTTP(S) 地址`)
    }

    if (typeof relay.secret !== 'string' || relay.secret.length > 8192) {
      throw new Error(`「${name}」的 API Key 无效`)
    }

    if (!Array.isArray(relay.models) || relay.models.length > 100) {
      throw new Error(`「${name}」的模型数量不能超过 100 个`)
    }
    for (const model of relay.models) {
      if (typeof model !== 'string' || model.trim().length > 200) {
        throw new Error(`「${name}」中存在无效的模型 ID`)
      }
    }

    if (relay.modelMeta !== undefined) {
      if (!relay.modelMeta || typeof relay.modelMeta !== 'object' || Array.isArray(relay.modelMeta)) {
        throw new Error(`「${name}」的模型元数据格式无效`)
      }
      for (const [modelId, meta] of Object.entries(relay.modelMeta)) {
        if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
          throw new Error(`「${name}」模型 ${modelId} 的元数据无效`)
        }
        if (meta.name !== undefined && (typeof meta.name !== 'string' || meta.name.trim().length > 120)) {
          throw new Error(`「${name}」模型 ${modelId} 的显示名过长或无效`)
        }
        if (meta.contextWindow !== undefined) {
          if (
            typeof meta.contextWindow !== 'number' ||
            !Number.isInteger(meta.contextWindow) ||
            meta.contextWindow <= 0 ||
            meta.contextWindow > 100_000_000
          ) {
            throw new Error(`「${name}」模型 ${modelId} 的上下文窗口必须为正整数`)
          }
        }
      }
    }

    if (engine === 'claude-code' && relay.authHeaderMode !== undefined) {
      if (relay.authHeaderMode !== 'api-key' && relay.authHeaderMode !== 'auth-token') {
        throw new Error(`「${name}」不支持的 Claude 鉴权方式`)
      }
    }
  }

  const enabledRelayCount = draft.relays.filter((r) => r.enabled !== false).length
  if (draft.officialEnabled === false && enabledRelayCount === 0) {
    throw new Error('至少需启用官方账号或启用一个中转站')
  }

  if (draft.activeProfileId && draft.activeProfileId !== OFFICIAL_PROFILE_ID && !ids.has(draft.activeProfileId)) {
    throw new Error('当前启用的配置方案不存在')
  }
}

export function parseGeminiRestModelIds(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as {
      models?: Array<{
        name?: string
        supportedGenerationMethods?: string[]
      }>
      data?: Array<{ id?: string }>
    }
    const out: string[] = []
    const seen = new Set<string>()
    for (const item of parsed.models ?? []) {
      const methods = item.supportedGenerationMethods
      if (Array.isArray(methods) && methods.length > 0 && !methods.includes('generateContent')) {
        continue
      }
      const id = (item.name ?? '').trim().replace(/^models\//, '')
      if (!id || seen.has(id)) continue
      seen.add(id)
      out.push(id)
    }
    if (out.length === 0 && Array.isArray(parsed.data)) {
      for (const item of parsed.data) {
        const id = (item.id ?? '').trim()
        if (!id || seen.has(id)) continue
        seen.add(id)
        out.push(id)
      }
    }
    return out
  } catch {
    return []
  }
}

function localAgyAdminSettingsPath(): string {
  if (process.platform === 'darwin') {
    return '/Library/Application Support/Antigravity/admin_settings.json'
  }
  if (process.platform === 'win32') {
    return path.join(process.env.ProgramData || 'C:\\ProgramData', 'Antigravity', 'admin_settings.json')
  }
  return '/etc/antigravity/admin_settings.json'
}

function hasEnabledAgyAdminGateway(raw: string): boolean {
  try {
    const parsed = JSON.parse(raw) as { gateway?: { enabled?: boolean; url?: string } }
    return Boolean(parsed?.gateway?.enabled && parsed?.gateway?.url)
  } catch {
    return false
  }
}

export class CliRelayStore {
  private dataDir: string
  private readonly cipher: SecretCipher
  private state: StoredCliRelaysFile = emptyStore()

  constructor(dataDir: string, cipher: SecretCipher = DEFAULT_CIPHER) {
    this.dataDir = dataDir
    this.cipher = cipher
    this.load()
  }

  private filePath(): string {
    return path.join(this.dataDir, FILE_NAME)
  }

  reload(nextDataDir: string): void {
    this.dataDir = nextDataDir
    this.load()
  }

  private load(): void {
    const file = this.filePath()
    if (!fs.existsSync(file)) {
      this.state = emptyStore()
      return
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as Partial<StoredCliRelaysFile>
      if (parsed && typeof parsed === 'object' && parsed.hosts && typeof parsed.hosts === 'object') {
        this.state = { version: 1, hosts: parsed.hosts }
        return
      }
    } catch {
      // ignore corrupted file and start cleanly
    }
    this.state = emptyStore()
  }

  private persist(): void {
    const file = this.filePath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.${crypto.randomUUID()}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2) + '\n', { mode: 0o600 })
    fs.renameSync(tmp, file)
  }

  private getStoredEngineConfig(hostId: string, engine: CliRelayEngine): StoredEngineRelayConfig {
    const raw = this.state.hosts[hostId]?.[engine]
    if (!raw) {
      return {
        officialEnabled: true,
        activeProfileId: OFFICIAL_PROFILE_ID,
        coexistInModelPicker: true,
        relays: [],
      }
    }
    const relays = Array.isArray(raw.relays) ? raw.relays : []
    const enabledRelays = relays.filter((r) => r.enabled !== false)
    const enabledIds = new Set(enabledRelays.map((r) => r.id))
    const officialEnabled = raw.officialEnabled !== false || enabledRelays.length === 0
    let activeProfileId =
      raw.activeProfileId && raw.activeProfileId !== OFFICIAL_PROFILE_ID && enabledIds.has(raw.activeProfileId)
        ? raw.activeProfileId
        : OFFICIAL_PROFILE_ID
    if (!officialEnabled && activeProfileId === OFFICIAL_PROFILE_ID && enabledRelays.length > 0) {
      activeProfileId = enabledRelays[0].id
    }
    return {
      officialEnabled,
      activeProfileId,
      coexistInModelPicker: raw.coexistInModelPicker !== false,
      relays,
    }
  }

  getPublicConfig(hostId: string, engine: CliRelayEngine): CliAdapterRelayConfig {
    const stored = this.getStoredEngineConfig(hostId, engine)
    return {
      engine,
      officialEnabled: stored.officialEnabled !== false,
      activeProfileId: stored.activeProfileId,
      coexistInModelPicker: stored.coexistInModelPicker,
      relays: stored.relays.map((r) => {
        const models = normalizeModelsList(r.models)
        const modelMeta = normalizeModelMeta(r.modelMeta, models)
        return {
          id: r.id,
          name: r.name,
          baseUrl: r.baseUrl,
          enabled: r.enabled !== false,
          hasSecret: Boolean(r.encryptedSecret),
          models,
          ...(modelMeta ? { modelMeta } : {}),
          ...(engine === 'claude-code'
            ? {
                authHeaderMode: normalizeAuthHeaderMode(r.authHeaderMode),
                ...(r.defaultSonnetModel ? { defaultSonnetModel: r.defaultSonnetModel } : {}),
                ...(r.defaultOpusModel ? { defaultOpusModel: r.defaultOpusModel } : {}),
                ...(r.defaultHaikuModel ? { defaultHaikuModel: r.defaultHaikuModel } : {}),
              }
            : {}),
        }
      }),
    }
  }

  getResolvedConfig(hostId: string, engine: CliRelayEngine): ResolvedCliAdapterRelayConfig {
    const stored = this.getStoredEngineConfig(hostId, engine)
    return {
      engine,
      officialEnabled: stored.officialEnabled !== false,
      activeProfileId: stored.activeProfileId,
      coexistInModelPicker: stored.coexistInModelPicker,
      relays: stored.relays.map((r) => {
        const models = normalizeModelsList(r.models)
        const modelMeta = normalizeModelMeta(r.modelMeta, models)
        return {
          id: r.id,
          name: r.name,
          baseUrl: r.baseUrl,
          enabled: r.enabled !== false,
          secret: r.encryptedSecret ? this.cipher.decrypt(r.encryptedSecret) : '',
          models,
          ...(modelMeta ? { modelMeta } : {}),
          ...(engine === 'claude-code'
            ? {
                authHeaderMode: normalizeAuthHeaderMode(r.authHeaderMode),
                ...(r.defaultSonnetModel ? { defaultSonnetModel: r.defaultSonnetModel } : {}),
                ...(r.defaultOpusModel ? { defaultOpusModel: r.defaultOpusModel } : {}),
                ...(r.defaultHaikuModel ? { defaultHaikuModel: r.defaultHaikuModel } : {}),
              }
            : {}),
        }
      }),
    }
  }

  resolveConfiguredContextWindow(hostId: string, engine: CliRelayEngine, model?: string): number | undefined {
    const cfg = this.getResolvedConfig(hostId, engine)
    const enabledRelays = cfg.relays.filter((r) => r.enabled)
    if (enabledRelays.length === 0) return undefined
    let route
    try {
      route = resolveEffectiveModelRoute(
        model,
        cfg.activeProfileId,
        enabledRelays.map((r) => r.id),
        cfg.officialEnabled,
        cfg.relays.filter((r) => !r.enabled).map((r) => r.id),
      )
    } catch {
      return undefined
    }
    if (route.mode !== 'relay' || !route.relayId || !route.rawModelId) return undefined
    const relay = enabledRelays.find((r) => r.id === route.relayId)
    const metaMap = relay?.modelMeta
    if (!metaMap) return undefined
    const direct = metaMap[route.rawModelId]?.contextWindow
    if (direct && direct > 0) return direct
    if (engine === 'agy') {
      const prefix = `${route.rawModelId}-`
      for (const [key, meta] of Object.entries(metaMap)) {
        if (key.startsWith(prefix) && meta.contextWindow && meta.contextWindow > 0) {
          return meta.contextWindow
        }
      }
    }
    return undefined
  }

  save(hostId: string, engine: CliRelayEngine, draft: CliAdapterRelayDraft): CliAdapterRelayConfig {
    validateCliRelayDraft(engine, draft)
    const prev = this.getStoredEngineConfig(hostId, engine)
    const prevById = new Map(prev.relays.map((r) => [r.id, r]))

    const nextRelays: StoredCliRelayProfile[] = draft.relays.map((item) => {
      const id = item.id.trim()
      const name = item.name.trim()
      const baseUrl = normalizeRelayBaseUrl(item.baseUrl)
      const previous = prevById.get(id)
      const trimmedSecret = item.secret.trim()
      const encryptedSecret = trimmedSecret
        ? this.cipher.encrypt(trimmedSecret)
        : (previous?.encryptedSecret ?? '')
      if (!encryptedSecret) {
        throw new Error(`请填写「${name}」的 API Key`)
      }
      const models = normalizeModelsList(item.models)
      const modelMeta = normalizeModelMeta(item.modelMeta, models)
      const next: StoredCliRelayProfile = {
        id,
        name,
        baseUrl,
        enabled: item.enabled !== false,
        encryptedSecret,
        models,
        ...(modelMeta ? { modelMeta } : {}),
      }
      if (engine === 'claude-code') {
        next.authHeaderMode = normalizeAuthHeaderMode(item.authHeaderMode)
        if (item.defaultSonnetModel?.trim()) next.defaultSonnetModel = item.defaultSonnetModel.trim()
        if (item.defaultOpusModel?.trim()) next.defaultOpusModel = item.defaultOpusModel.trim()
        if (item.defaultHaikuModel?.trim()) next.defaultHaikuModel = item.defaultHaikuModel.trim()
      }
      return next
    })

    const enabledRelays = nextRelays.filter((r) => r.enabled !== false)
    const enabledIds = new Set(enabledRelays.map((r) => r.id))
    const officialEnabled = draft.officialEnabled !== false || enabledRelays.length === 0
    let activeProfileId =
      draft.activeProfileId && draft.activeProfileId !== OFFICIAL_PROFILE_ID && enabledIds.has(draft.activeProfileId)
        ? draft.activeProfileId
        : OFFICIAL_PROFILE_ID
    if (!officialEnabled && activeProfileId === OFFICIAL_PROFILE_ID && enabledRelays.length > 0) {
      activeProfileId = enabledRelays[0].id
    }

    if (!this.state.hosts[hostId]) {
      this.state.hosts[hostId] = {}
    }
    this.state.hosts[hostId][engine] = {
      officialEnabled,
      activeProfileId,
      coexistInModelPicker: draft.coexistInModelPicker !== false,
      relays: nextRelays,
    }
    this.persist()
    return this.getPublicConfig(hostId, engine)
  }

  getClaudeRelayConfigDir(hostId: string, relayId: string): string {
    const safeHost = hostId.replace(/[^a-zA-Z0-9_-]/g, '_')
    const safeRelay = relayId.replace(/[^a-zA-Z0-9_-]/g, '_')
    const dir = path.join(this.dataDir, 'claude-relay-configs', safeHost, safeRelay)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    return dir
  }

  async inspectHostDiagnostics(
    host: HostConfig,
    engine: CliRelayEngine,
    sshPool?: SshPool,
  ): Promise<CliAdapterRelayDiagnostics> {
    const diag: CliAdapterRelayDiagnostics = {}
    try {
      if (engine === 'agy') {
        if (host.kind === 'remote') {
          if (!sshPool?.isConnected(host.id)) return diag
          const res = await sshPool.execCommand(
            host.id,
            'if [ -f /etc/antigravity/admin_settings.json ]; then cat /etc/antigravity/admin_settings.json; fi',
            5000,
          )
          if (res.code === 0 && res.stdout.trim() && hasEnabledAgyAdminGateway(res.stdout)) {
            diag.agyAdminSettingsConflict = true
            diag.agyAdminSettingsPath = '/etc/antigravity/admin_settings.json'
          }
        } else {
          const p = localAgyAdminSettingsPath()
          if (fs.existsSync(p) && hasEnabledAgyAdminGateway(fs.readFileSync(p, 'utf-8'))) {
            diag.agyAdminSettingsConflict = true
            diag.agyAdminSettingsPath = p
          }
        }
      } else if (engine === 'gemini') {
        if (host.kind === 'remote') {
          if (!sshPool?.isConnected(host.id)) return diag
          const res = await sshPool.execCommand(
            host.id,
            'if [ -f "$HOME/.gemini/.env" ] && grep -q "GOOGLE_GEMINI_BASE_URL" "$HOME/.gemini/.env" 2>/dev/null; then echo YES; fi',
            5000,
          )
          if (res.code === 0 && res.stdout.includes('YES')) {
            diag.geminiEnvDetected = true
          }
        } else {
          const envPath = path.join(os.homedir(), '.gemini', '.env')
          if (fs.existsSync(envPath) && /GOOGLE_GEMINI_BASE_URL\s*=/.test(fs.readFileSync(envPath, 'utf-8'))) {
            diag.geminiEnvDetected = true
          }
        }
      } else if (engine === 'claude-code') {
        if (host.kind === 'remote') {
          if (!sshPool?.isConnected(host.id)) return diag
          const res = await sshPool.execCommand(
            host.id,
            'if [ -f "$HOME/.claude/settings.json" ] && grep -q "ANTHROPIC_BASE_URL" "$HOME/.claude/settings.json" 2>/dev/null; then echo YES; fi',
            5000,
          )
          if (res.code === 0 && res.stdout.includes('YES')) {
            diag.claudeSettingsEnvDetected = true
          }
        } else {
          const settingsPath = path.join(os.homedir(), '.claude', 'settings.json')
          if (fs.existsSync(settingsPath) && /"ANTHROPIC_BASE_URL"\s*:/.test(fs.readFileSync(settingsPath, 'utf-8'))) {
            diag.claudeSettingsEnvDetected = true
          }
        }
      }
    } catch {
      // Best-effort diagnostics only
    }
    return diag
  }

  async fetchGeminiEndpointModels(input: {
    host: HostConfig
    engine: 'gemini' | 'agy'
    baseUrl: string
    secret?: string
    relayId?: string
    sshPool?: SshPool
  }): Promise<string[]> {
    const base = normalizeRelayBaseUrl(input.baseUrl)
    let parsed: URL
    try {
      parsed = new URL(base)
    } catch {
      throw new Error('Base URL 无效')
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error('Base URL 仅支持 HTTP(S)')
    }

    let apiKey = input.secret?.trim() ?? ''
    if (!apiKey && input.relayId) {
      const resolved = this.getResolvedConfig(input.host.id, input.engine)
      apiKey = resolved.relays.find((r) => r.id === input.relayId)?.secret ?? ''
    }

    if (input.host.kind === 'remote') {
      if (!input.sshPool?.isConnected(input.host.id)) {
        throw new Error('远程主机未连接')
      }
      const url = `${base}/v1beta/models`
      const cmd = apiKey
        ? `curl -fsS --max-time 8 -H ${quote(`x-goog-api-key: ${apiKey}`)} ${quote(url)}`
        : `curl -fsS --max-time 8 ${quote(url)}`
      const res = await input.sshPool.execCommand(input.host.id, `bash -lc ${quote(cmd)}`, 10_000)
      if (res.code !== 0) {
        throw new Error(res.stderr.trim() || '拉取远端模型列表失败')
      }
      return parseGeminiRestModelIds(res.stdout)
    }

    const res = await fetch(`${base}/v1beta/models`, {
      headers: apiKey ? { 'x-goog-api-key': apiKey } : undefined,
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) {
      throw new Error(`拉取模型列表失败 (HTTP ${res.status})`)
    }
    return parseGeminiRestModelIds(await res.text())
  }
}
