import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { HostConfig } from '../../shared/types'
import type { PiExistingProvider, PiRelayApi, PiRelayConfig, PiRelayDraft, PiRelayEntry, PiRelayModel } from '../../shared/ipc'
import type { SshPool } from '../runtime/ssh-pool'

const APIs = new Set<PiRelayApi>(['openai-completions', 'openai-responses', 'anthropic-messages'])
const MAX_FILE = 1024 * 1024
const MANAGED_PROVIDER_ID = /^botchat-[a-f0-9-]{36}$/
const RELAY_NAME_FIELD = 'botChatRelayName'
const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`

function stableUuid(seed: string): string {
  const hex = crypto.createHash('sha256').update(`pi-provider:${seed}`).digest('hex').slice(0, 32)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

function normalizeModels(rawModels: unknown): PiRelayModel[] {
  if (!Array.isArray(rawModels)) return []
  return rawModels
    .filter((m): m is Record<string, unknown> => Boolean(m) && typeof m === 'object' && !Array.isArray(m))
    .map((model) => {
      const id = String(model.id ?? '')
      const rawName = typeof model.name === 'string' ? model.name.trim() : ''
      const rawApi = typeof model.api === 'string' ? model.api.trim() : ''
      const rawBaseUrl = typeof model.baseUrl === 'string' ? model.baseUrl.trim() : ''
      const compat =
        model.compat && typeof model.compat === 'object' && !Array.isArray(model.compat)
          ? (model.compat as Record<string, unknown>)
          : undefined
      const forceAdaptiveThinking = compat?.forceAdaptiveThinking === true
      const inputList = Array.isArray(model.input) ? model.input : []
      const imageInput = inputList.some((item) => typeof item === 'string' && item.toLowerCase() === 'image')
      return {
        id,
        ...(rawName && rawName !== id ? { name: rawName } : {}),
        ...(rawApi && APIs.has(rawApi as PiRelayApi) ? { api: rawApi as PiRelayApi } : {}),
        ...(rawBaseUrl ? { baseUrl: rawBaseUrl } : {}),
        ...(forceAdaptiveThinking ? { forceAdaptiveThinking: true } : {}),
        contextWindow: model.contextWindow ? String(model.contextWindow) : '',
        maxTokens: model.maxTokens ? String(model.maxTokens) : '',
        reasoning: model.reasoning === true,
        imageInput,
      }
    })
}

function normalizeApi(value: unknown): PiRelayApi {
  const str = typeof value === 'string' ? value.trim() : ''
  return APIs.has(str as PiRelayApi) ? (str as PiRelayApi) : 'openai-completions'
}

function parse(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {}
  const data: unknown = JSON.parse(raw)
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Pi 配置不是 JSON 对象')
  return data as Record<string, unknown>
}

function providersOf(data: Record<string, unknown>): Record<string, unknown> {
  const value = data.providers
  if (value === undefined) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Pi providers 格式错误')
  return value as Record<string, unknown>
}

function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, '')
}

function disallowsAnthropicTemperature(modelId: string): boolean {
  const trimmed = modelId.trim()
  if (!trimmed) return false
  const stripped = trimmed.includes('/') ? trimmed.slice(trimmed.lastIndexOf('/') + 1).trim() : trimmed
  const match = stripped.match(/^claude-[a-z]+-(\d+)(?:[-.](\d{1,2}))?(?:$|[-_.])/i)
  if (!match) return false
  const major = Number(match[1])
  const minor = match[2] !== undefined ? Number(match[2]) : 0
  return major >= 5 || (major === 4 && minor >= 7)
}

function relayIdentity(baseUrl: string, api: PiRelayApi): string {
  return `${api}|${normalizeBaseUrl(baseUrl)}`
}

function deriveRelayName(baseUrl: string, total: number): string {
  const url = normalizeBaseUrl(baseUrl)
  if (url.toLowerCase().includes('micuapi.ai')) return '米醋 Pi'
  if (total <= 1) return 'Pi 中转站'
  try {
    return new URL(url).hostname || 'Pi 中转站'
  } catch {
    return 'Pi 中转站'
  }
}

function validateHttpUrl(url: string, label: string): void {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`${label} 无效`)
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password || parsed.hash) {
    throw new Error(`${label} 仅支持无账号密码的 HTTP(S) 地址`)
  }
}

export function validateRelay(draft: PiRelayDraft): void {
  if (!draft || typeof draft !== 'object' || !Array.isArray(draft.relays)) throw new Error('Pi 中转站配置无效')
  if (draft.relays.length > 20) throw new Error('最多配置 20 个中转站')
  if (draft.removedProviderIds !== undefined && (
    !Array.isArray(draft.removedProviderIds) ||
    draft.removedProviderIds.length > 100 ||
    draft.removedProviderIds.some((id) => typeof id !== 'string' || !id.trim() || id !== id.trim() || id.length > 100) ||
    new Set(draft.removedProviderIds).size !== draft.removedProviderIds.length
  )) throw new Error('待删除的 Provider 标识无效或重复')
  const identities = new Set<string>()
  const keyIds = new Set<string>(), providerIds = new Set<string>()
  const removedIds = new Set(draft.removedProviderIds)
  for (const relay of draft.relays) {
    if (!relay || typeof relay !== 'object' || typeof relay.id !== 'string' || !relay.id.trim()) throw new Error('中转站标识无效')
    const name = relay.name?.trim()
    if (!name || relay.name.length > 100) throw new Error('请填写中转站名称（不超过 100 字）')
    const url = relay.baseUrl?.trim()
    validateHttpUrl(url, 'Base URL')
    if (!APIs.has(relay.api)) throw new Error('不支持的 Pi API 协议')
    const identity = relayIdentity(url, relay.api)
    if (identities.has(identity)) throw new Error(`中转站「${name}」与另一个中转站的 Base URL 和协议重复`)
    identities.add(identity)
    if (!Array.isArray(relay.keys) || !relay.keys.length || relay.keys.length > 20) throw new Error(`中转站「${name}」至少添加一把 Key（最多 20 把）`)
    const labels = new Set<string>()
    for (const key of relay.keys) {
      if (!/^[a-f0-9-]{36}$/.test(key.id) || keyIds.has(key.id)) throw new Error('Key 标识无效或重复')
      keyIds.add(key.id)
      const providerId = key.providerId ?? `botchat-${key.id}`
      if (!providerId.trim() || providerId !== providerId.trim() || providerId.length > 100 || providerIds.has(providerId) || removedIds.has(providerId)) {
        throw new Error('Provider 标识无效、重复或已标记删除')
      }
      providerIds.add(providerId)
      if (!key.label?.trim() || labels.has(key.label.trim()) || key.label.length > 100) throw new Error('同一中转站下 Key 名称不能为空或重复')
      labels.add(key.label.trim())
      if (typeof key.secret !== 'string' || key.secret.length > 8192) throw new Error('Key 密钥无效')
      if (!Array.isArray(key.models) || !key.models.length || key.models.length > 100) throw new Error('每把 Key 须有 1–100 个模型')
      const models = new Set<string>()
      for (const model of key.models) {
        const id = model.id?.trim()
        if (!id || id.length > 200 || models.has(id)) throw new Error('同一 Key 下模型 ID 不能为空或重复')
        models.add(id)
        if (model.api !== undefined && model.api !== '' && !APIs.has(model.api)) {
          throw new Error(`模型「${id}」的 API 协议不受支持`)
        }
        if (model.baseUrl !== undefined && model.baseUrl !== '') {
          if (typeof model.baseUrl !== 'string' || model.baseUrl.length > 2048) {
            throw new Error(`模型「${id}」的独立 Base URL 无效`)
          }
          const modelUrl = model.baseUrl.trim()
          if (modelUrl) validateHttpUrl(modelUrl, `模型「${id}」的独立 Base URL`)
        }
        for (const limit of [model.contextWindow, model.maxTokens]) {
          if (limit !== '' && (!/^[1-9]\d*$/.test(limit) || !Number.isSafeInteger(Number(limit)))) throw new Error('模型参数须为正整数')
        }
        if (model.contextWindow && model.maxTokens && Number(model.maxTokens) > Number(model.contextWindow)) throw new Error('最大输出不能超过上下文窗口')
      }
    }
  }
}

function groupManagedProviders(entries: [string, Record<string, unknown>][]): PiRelayEntry[] {
  const groups = new Map<string, { baseUrl: string; api: PiRelayApi; entries: [string, Record<string, unknown>][] }>()
  for (const [id, cfg] of entries) {
    const baseUrl = typeof cfg.baseUrl === 'string' ? cfg.baseUrl : ''
    const api = normalizeApi(cfg.api)
    const key = relayIdentity(baseUrl, api)
    const group = groups.get(key) ?? { baseUrl, api, entries: [] }
    group.entries.push([id, cfg])
    groups.set(key, group)
  }
  const ordered = Array.from(groups.entries())
  return ordered.map(([key, group]) => {
    const savedName = group.entries.map(([, cfg]) => cfg[RELAY_NAME_FIELD]).find((value) => typeof value === 'string' && value.trim())
    return {
      id: stableUuid(key),
      name: typeof savedName === 'string' ? savedName : deriveRelayName(group.baseUrl, ordered.length),
      baseUrl: group.baseUrl,
      api: group.api,
      keys: group.entries.map(([id, cfg]) => ({
        id: MANAGED_PROVIDER_ID.test(id) ? id.slice(8) : stableUuid(id),
        providerId: id,
        label: String(cfg.name ?? id),
        hasSecret: Boolean(cfg.apiKey),
        models: normalizeModels(cfg.models),
      })),
    }
  })
}

export function inspectRelay(raw: string): PiRelayConfig | null {
  const providers = providersOf(parse(raw))
  const managedEntries: [string, Record<string, unknown>][] = []
  const existingProviders: PiExistingProvider[] = []

  for (const [id, value] of Object.entries(providers)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const cfg = value as Record<string, unknown>
    if (MANAGED_PROVIDER_ID.test(id) || typeof cfg[RELAY_NAME_FIELD] === 'string') {
      managedEntries.push([id, cfg])
    } else {
      existingProviders.push({
        providerId: id,
        name: String(cfg.name ?? id),
        baseUrl: typeof cfg.baseUrl === 'string' ? cfg.baseUrl : '',
        api: typeof cfg.api === 'string' ? cfg.api : 'openai-completions',
        hasSecret: Boolean(cfg.apiKey),
        models: normalizeModels(cfg.models),
      })
    }
  }

  if (managedEntries.length > 0) {
    return {
      source: 'botchat',
      relays: groupManagedProviders(managedEntries),
      ...(existingProviders.length > 0 ? { existingProviders } : {}),
    }
  }

  const isEditable = (p: PiExistingProvider) => /^https?:\/\//i.test(p.baseUrl.trim()) && APIs.has(p.api as PiRelayApi) && p.models.length > 0
  const primary = existingProviders.find(isEditable)
  if (primary) {
    // Configs containing only model overrides or unsupported provider types stay untouched.
    const identity = relayIdentity(primary.baseUrl, normalizeApi(primary.api))
    const grouped = existingProviders.filter((p) => isEditable(p) && relayIdentity(p.baseUrl, normalizeApi(p.api)) === identity)
    const others = existingProviders.filter((p) => !grouped.includes(p))
    return {
      source: 'existing',
      relays: [
        {
          id: stableUuid(`${normalizeApi(primary.api)}|${normalizeBaseUrl(primary.baseUrl)}`),
          name: primary.name || primary.providerId,
          baseUrl: primary.baseUrl,
          api: normalizeApi(primary.api),
          keys: grouped.map((p) => ({
            id: stableUuid(p.providerId),
            providerId: p.providerId,
            label: p.name || p.providerId,
            hasSecret: p.hasSecret,
            models: p.models,
          })),
        },
      ],
      ...(others.length > 0 ? { existingProviders: others } : {}),
    }
  }

  return existingProviders.length > 0 ? { relays: [], existingProviders } : null
}

export function buildRelay(raw: string, draft: PiRelayDraft): string {
  validateRelay(draft)
  const existing = parse(raw)
  const old = providersOf(existing)
  const providers: Record<string, unknown> = { ...old }
  // Preserve providers added since the editor loaded unless explicitly removed.
  if (Array.isArray(draft.removedProviderIds)) {
    for (const pid of draft.removedProviderIds) {
      if (typeof pid === 'string' && pid.trim() && Object.prototype.hasOwnProperty.call(providers, pid.trim())) {
        delete providers[pid.trim()]
      }
    }
  }
  for (const relay of draft.relays) {
    for (const key of relay.keys) {
      const id = key.providerId ?? `botchat-${key.id}`
      const prevRaw = Object.hasOwn(old, id) ? old[id] : undefined
      const previous = prevRaw && typeof prevRaw === 'object' && !Array.isArray(prevRaw) ? (prevRaw as Record<string, unknown>) : undefined
      const secret = key.secret.trim() || (typeof previous?.apiKey === 'string' ? previous.apiKey : '')
      if (!secret) throw new Error(`请填写 ${key.label} 的密钥`)
      const prevModels = new Map<string, Record<string, unknown>>()
      if (Array.isArray(previous?.models)) {
        for (const item of previous.models) {
          if (item && typeof item === 'object' && !Array.isArray(item) && typeof (item as Record<string, unknown>).id === 'string') {
            prevModels.set((item as Record<string, unknown>).id as string, item as Record<string, unknown>)
          }
        }
      }
      const nextProvider: Record<string, unknown> = {
        ...(previous ?? {}),
        name: key.label.trim(),
        // Extra provider fields are ignored by Pi; this keeps relay names separate from key names.
        [RELAY_NAME_FIELD]: relay.name.trim(),
        baseUrl: relay.baseUrl.trim(),
        api: relay.api,
        apiKey: secret,
        models: key.models.map((m) => {
          const modelId = m.id.trim()
          const prevModel = prevModels.get(modelId)
          const resolvedName =
            (typeof m.name === 'string' && m.name.trim()) ||
            (typeof prevModel?.name === 'string' && prevModel.name.trim()) ||
            modelId
          const nextModel: Record<string, unknown> = {
            ...(prevModel ?? {}),
            id: modelId,
            name: resolvedName,
            reasoning: m.reasoning,
          }
          const modelApi = typeof m.api === 'string' ? m.api.trim() : ''
          if (modelApi && APIs.has(modelApi as PiRelayApi)) {
            nextModel.api = modelApi
          } else if (m.api === '' || (typeof prevModel?.api === 'string' && APIs.has(prevModel.api as PiRelayApi))) {
            delete nextModel.api
          }
          const effectiveApi: PiRelayApi =
            modelApi && APIs.has(modelApi as PiRelayApi) ? (modelApi as PiRelayApi) : relay.api
          const modelBaseUrl = typeof m.baseUrl === 'string' ? m.baseUrl.trim() : ''
          if (modelBaseUrl) {
            nextModel.baseUrl = modelBaseUrl
          } else {
            delete nextModel.baseUrl
          }
          const prevCompat =
            prevModel?.compat && typeof prevModel.compat === 'object' && !Array.isArray(prevModel.compat)
              ? { ...(prevModel.compat as Record<string, unknown>) }
              : undefined
          const nextCompat: Record<string, unknown> = prevCompat ? { ...prevCompat } : {}
          if (effectiveApi === 'anthropic-messages') {
            if (m.forceAdaptiveThinking === true) {
              nextCompat.forceAdaptiveThinking = true
              if (disallowsAnthropicTemperature(modelId) && nextCompat.supportsTemperature === undefined) {
                nextCompat.supportsTemperature = false
              }
            } else if (m.forceAdaptiveThinking === false || prevCompat?.forceAdaptiveThinking === true) {
              delete nextCompat.forceAdaptiveThinking
              if (
                prevCompat?.forceAdaptiveThinking === true &&
                disallowsAnthropicTemperature(modelId) &&
                nextCompat.supportsTemperature === false
              ) {
                delete nextCompat.supportsTemperature
              }
            }
          } else {
            delete nextCompat.forceAdaptiveThinking
            if (prevCompat?.forceAdaptiveThinking === true && nextCompat.supportsTemperature === false) {
              delete nextCompat.supportsTemperature
            }
          }
          if (Object.keys(nextCompat).length > 0) {
            nextModel.compat = nextCompat
          } else {
            delete nextModel.compat
          }
          if (m.imageInput === true || (m.imageInput === false && (!prevModel || Array.isArray(prevModel.input)))) {
            const prevInput = Array.isArray(prevModel?.input)
              ? prevModel.input.filter((item): item is string => typeof item === 'string')
              : ['text']
            const base = prevInput.filter((item) => item.toLowerCase() !== 'image')
            if (!base.some((item) => item.toLowerCase() === 'text')) base.unshift('text')
            nextModel.input = m.imageInput ? [...base, 'image'] : base
          }
          if (m.contextWindow) nextModel.contextWindow = Number(m.contextWindow)
          else delete nextModel.contextWindow
          if (m.maxTokens) nextModel.maxTokens = Number(m.maxTokens)
          else delete nextModel.maxTokens
          return nextModel
        }),
      }
      Object.defineProperty(providers, id, { value: nextProvider, enumerable: true, configurable: true, writable: true })
    }
  }
  return JSON.stringify({ ...existing, providers }, null, 2) + '\n'
}

/** Explicitly applied to the Pi config on the selected execution host. Backups contain secrets. */
export class PiRelayService {
  private readonly dataDir: () => string
  private readonly ssh: SshPool
  constructor(dataDir: () => string, ssh: SshPool) { this.dataDir = dataDir; this.ssh = ssh }

  private async location(host: HostConfig): Promise<string> {
    return host.kind === 'remote' ? path.posix.join(await this.ssh.resolveRemoteHome(host.id), '.pi/agent/models.json') : path.join(os.homedir(), '.pi', 'agent', 'models.json')
  }

  private async read(host: HostConfig, file: string): Promise<string> {
    if (host.kind === 'local') {
      if (!fs.existsSync(file)) return ''
      if (fs.statSync(file).size > MAX_FILE) throw new Error('原 Pi 配置超过 1MB，拒绝覆盖')
      return fs.readFileSync(file, 'utf8')
    }
    if (!this.ssh.isConnected(host.id)) throw new Error('请先连接远程主机')
    const res = await this.ssh.execCommand(host.id, `if test -f ${quote(file)}; then cat ${quote(file)}; else printf ''; fi`, 8000)
    if (res.code !== 0) throw new Error(`读取远端 Pi 配置失败：${res.stderr.slice(0, 180)}`)
    if (Buffer.byteLength(res.stdout) > MAX_FILE) throw new Error('原 Pi 配置超过 1MB，拒绝覆盖')
    return res.stdout
  }

  async get(host: HostConfig): Promise<PiRelayConfig | null> { return inspectRelay(await this.read(host, await this.location(host))) }

  async apply(host: HostConfig, draft: PiRelayDraft, confirmed: boolean): Promise<{ backupPath: string | null }> {
    if (confirmed !== true) throw new Error('须先确认覆盖 Pi 配置')
    validateRelay(draft)
    const file = await this.location(host)
    const before = await this.read(host, file)
    const next = buildRelay(before, draft)
    if (Buffer.byteLength(next) > MAX_FILE) throw new Error('新 Pi 配置超过 1MB')
    // Keep a private local copy of the exact old file before any writes; never return its content to renderer.
    let backupPath: string | null = null
    if (before) {
      const dir = path.join(this.dataDir(), 'pi-backups', host.id)
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      fs.chmodSync(dir, 0o700)
      backupPath = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomUUID()}.json`)
      fs.writeFileSync(backupPath, before, { mode: 0o600, flag: 'wx' })
    }
    const tmp = `${file}.${crypto.randomUUID()}.tmp`
    try {
      if (host.kind === 'local') {
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(tmp, next, { mode: 0o600, flag: 'wx' })
        fs.renameSync(tmp, file)
        if (fs.readFileSync(file, 'utf8') !== next) throw new Error('写入校验失败')
      } else {
        // Create the temporary file with restrictive permissions *before* SFTP writes any secret.
        const prep = await this.ssh.execCommand(host.id, `umask 077; mkdir -p ${quote(path.posix.dirname(file))} && : > ${quote(tmp)} && chmod 600 ${quote(tmp)}`, 8000)
        if (prep.code !== 0) throw new Error(`无法创建安全的远端临时文件：${prep.stderr.slice(0, 180)}`)
        await this.ssh.uploadFile(host.id, tmp, next)
        const res = await this.ssh.execCommand(host.id, `chmod 600 ${quote(tmp)} && mv ${quote(tmp)} ${quote(file)}`, 8000)
        if (res.code !== 0) throw new Error(`写入远端 Pi 配置失败：${res.stderr.slice(0, 180)}`)
        if (await this.read(host, file) !== next) throw new Error('远端写入校验失败')
      }
    } catch (err) {
      // Never claim success on failure; backup path is retained for manual recovery.
      throw new Error(`${err instanceof Error ? err.message : String(err)}${backupPath ? `；原文件备份：${backupPath}` : ''}`)
    }
    return { backupPath }
  }
}
