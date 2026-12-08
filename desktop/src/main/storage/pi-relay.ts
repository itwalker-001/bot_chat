import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { HostConfig } from '../../shared/types'
import type { PiExistingProvider, PiRelayApi, PiRelayConfig, PiRelayDraft, PiRelayModel } from '../../shared/ipc'
import type { SshPool } from '../runtime/ssh-pool'

const APIs = new Set<PiRelayApi>(['openai-completions', 'openai-responses', 'anthropic-messages'])
const MAX_FILE = 1024 * 1024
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
      const inputList = Array.isArray(model.input) ? model.input : []
      const imageInput = inputList.some((item) => typeof item === 'string' && item.toLowerCase() === 'image')
      return {
        id,
        ...(rawName && rawName !== id ? { name: rawName } : {}),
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

export function validateRelay(draft: PiRelayDraft): void {
  if (!draft || typeof draft !== 'object' || !draft.name?.trim() || draft.name.length > 100) throw new Error('请填写中转站名称（不超过 100 字）')
  const url = draft.baseUrl?.trim()
  let parsed: URL
  try { parsed = new URL(url) } catch { throw new Error('Base URL 无效') }
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password || parsed.hash) throw new Error('Base URL 仅支持无账号密码的 HTTP(S) 地址')
  if (!APIs.has(draft.api)) throw new Error('不支持的 Pi API 协议')
  if (!Array.isArray(draft.keys) || !draft.keys.length || draft.keys.length > 20) throw new Error('至少添加一把 Key（最多 20 把）')
  if (draft.removedProviderIds !== undefined && (
    !Array.isArray(draft.removedProviderIds) ||
    draft.removedProviderIds.length > 100 ||
    draft.removedProviderIds.some((id) => typeof id !== 'string' || !id.trim() || id !== id.trim() || id.length > 100) ||
    new Set(draft.removedProviderIds).size !== draft.removedProviderIds.length
  )) throw new Error('待删除的 Provider 标识无效或重复')
  const keyIds = new Set<string>(), labels = new Set<string>(), providerIds = new Set<string>()
  for (const key of draft.keys) {
    if (!/^[a-f0-9-]{36}$/.test(key.id) || keyIds.has(key.id)) throw new Error('Key 标识无效或重复')
    keyIds.add(key.id)
    if (key.providerId !== undefined) {
      const pid = key.providerId.trim()
      if (!pid || pid.length > 100 || providerIds.has(pid)) throw new Error('原有 Provider 标识无效或重复')
      providerIds.add(pid)
    }
    if (!key.label?.trim() || labels.has(key.label.trim()) || key.label.length > 100) throw new Error('Key 名称不能为空或重复')
    labels.add(key.label.trim())
    if (typeof key.secret !== 'string' || key.secret.length > 8192) throw new Error('Key 密钥无效')
    if (!Array.isArray(key.models) || !key.models.length || key.models.length > 100) throw new Error('每把 Key 须有 1–100 个模型')
    const models = new Set<string>()
    for (const model of key.models) {
      const id = model.id?.trim()
      if (!id || id.length > 200 || models.has(id)) throw new Error('同一 Key 下模型 ID 不能为空或重复')
      models.add(id)
      for (const limit of [model.contextWindow, model.maxTokens]) {
        if (limit !== '' && (!/^[1-9]\d*$/.test(limit) || !Number.isSafeInteger(Number(limit)))) throw new Error('模型参数须为正整数')
      }
      if (model.contextWindow && model.maxTokens && Number(model.maxTokens) > Number(model.contextWindow)) throw new Error('最大输出不能超过上下文窗口')
    }
  }
}

export function inspectRelay(raw: string): PiRelayConfig | null {
  const providers = providersOf(parse(raw))
  const managedEntries: [string, Record<string, unknown>][] = []
  const existingProviders: PiExistingProvider[] = []

  for (const [id, value] of Object.entries(providers)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const cfg = value as Record<string, unknown>
    if (/^botchat-[a-f0-9-]{36}$/.test(id)) {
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
    const keys = managedEntries.map(([id, cfg]) => ({
      id: id.slice(8),
      label: String(cfg.name ?? id),
      hasSecret: Boolean(cfg.apiKey),
      models: normalizeModels(cfg.models),
    }))
    const first = managedEntries[0][1]
    const firstBaseUrl = String(first.baseUrl ?? '')
    const defaultName = firstBaseUrl.toLowerCase().includes('micuapi.ai') ? '米醋 Pi' : 'Pi 中转站'
    return {
      source: 'botchat',
      name: defaultName,
      baseUrl: firstBaseUrl,
      api: normalizeApi(first.api),
      keys,
      ...(existingProviders.length > 0 ? { existingProviders } : {}),
    }
  }

  if (existingProviders.length > 0) {
    // Load the primary existing provider (and any sibling providers sharing the same baseUrl & api) into the editor.
    const primary = existingProviders[0]
    const grouped = existingProviders.filter(
      (p) => p.baseUrl === primary.baseUrl && normalizeApi(p.api) === normalizeApi(primary.api),
    )
    const others = existingProviders.filter((p) => !grouped.includes(p))
    return {
      source: 'existing',
      name: primary.name || primary.providerId,
      baseUrl: primary.baseUrl,
      api: normalizeApi(primary.api),
      keys: grouped.map((p) => ({
        id: stableUuid(p.providerId),
        providerId: p.providerId,
        label: p.name || p.providerId,
        hasSecret: p.hasSecret,
        models: p.models.length > 0 ? p.models : [{ id: '', contextWindow: '', maxTokens: '', reasoning: false }],
      })),
      ...(others.length > 0 ? { existingProviders: others } : {}),
    }
  }

  return null
}

export function buildRelay(raw: string, draft: PiRelayDraft): string {
  validateRelay(draft)
  const existing = parse(raw)
  const old = providersOf(existing)
  const providers: Record<string, unknown> = { ...old }
  for (const id of Object.keys(providers)) if (/^botchat-[a-f0-9-]{36}$/.test(id)) delete providers[id]
  if (Array.isArray(draft.removedProviderIds)) {
    for (const pid of draft.removedProviderIds) {
      if (typeof pid === 'string' && pid.trim() && Object.prototype.hasOwnProperty.call(providers, pid.trim())) {
        delete providers[pid.trim()]
      }
    }
  }
  for (const key of draft.keys) {
    const id = key.providerId?.trim() || `botchat-${key.id}`
    const prevRaw = old[id]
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
      baseUrl: draft.baseUrl.trim(),
      api: draft.api,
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
        if (typeof m.imageInput === 'boolean') {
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
    providers[id] = nextProvider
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
