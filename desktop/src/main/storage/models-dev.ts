import fs from 'node:fs/promises'
import path from 'node:path'
import type { PiModelLookupResult } from '../../shared/ipc'

const MODELS_DEV_URL = 'https://models.dev/api.json'
const CACHE_FILE_NAME = 'models-dev-cache.json'
const FETCH_TIMEOUT_MS = 10_000

const PREFERRED_PROVIDERS = new Set([
  'openai',
  'anthropic',
  'google',
  'deepseek',
  'xai',
  'mistral',
  'cohere',
  'alibaba',
  'qwen',
  'moonshotai',
  'zhipuai',
  'zai',
  'minimax',
])

interface ModelsDevRawModel {
  id?: string
  name?: string
  reasoning?: boolean
  canonical_model_id?: string
  modalities?: {
    input?: unknown
    output?: unknown
  }
  limit?: {
    context?: unknown
    output?: unknown
  }
}

interface ModelsDevRawProvider {
  id?: string
  name?: string
  models?: Record<string, ModelsDevRawModel>
}

interface IndexedModel {
  providerKey: string
  providerName: string
  id: string
  idLower: string
  canonicalLower: string
  normId: string
  name: string
  contextWindow: string
  maxTokens: string
  reasoning: boolean
  imageInput: boolean
  preferred: boolean
}

let cachedIndex: { cachePath?: string; fetchedAt: number; entries: IndexedModel[] } | null = null

export function resetModelsDevMemoryCache(): void {
  cachedIndex = null
}

async function readDiskCache(cachePath: string): Promise<{ fetchedAt: number; entries: IndexedModel[] } | null> {
  try {
    const raw = await fs.readFile(cachePath, 'utf-8')
    const parsed = JSON.parse(raw) as { fetchedAt?: unknown; entries?: unknown }
    if (
      parsed &&
      typeof parsed.fetchedAt === 'number' &&
      Array.isArray(parsed.entries) &&
      parsed.entries.length > 0
    ) {
      return { fetchedAt: parsed.fetchedAt, entries: parsed.entries as IndexedModel[] }
    }
  } catch {
    // Missing or corrupt cache file; caller will fetch from remote.
  }
  return null
}

async function writeDiskCache(cachePath: string, data: { fetchedAt: number; entries: IndexedModel[] }): Promise<void> {
  try {
    await fs.mkdir(path.dirname(cachePath), { recursive: true })
    const tmpPath = `${cachePath}.${process.pid}.${Date.now()}.tmp`
    await fs.writeFile(tmpPath, JSON.stringify(data), 'utf-8')
    await fs.rename(tmpPath, cachePath)
  } catch {
    // Disk write failure should not block returning the fetched index.
  }
}

async function fetchModelsDevIndex(cachePath?: string): Promise<{ fetchedAt: number; entries: IndexedModel[] }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(MODELS_DEV_URL, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) throw new Error(`models.dev 返回 HTTP ${res.status}`)
    const json: unknown = await res.json()
    const fresh = { fetchedAt: Date.now(), entries: indexModelsDevPayload(json) }
    cachedIndex = { cachePath, ...fresh }
    if (cachePath) {
      await writeDiskCache(cachePath, fresh)
    }
    return fresh
  } catch (err) {
    throw new Error(`获取 models.dev 模型信息失败：${err instanceof Error ? err.message : String(err)}`)
  } finally {
    clearTimeout(timer)
  }
}

export async function refreshModelsDevCache(cacheDir?: string): Promise<{ count: number; fetchedAt: number }> {
  const cachePath = cacheDir ? path.join(cacheDir, CACHE_FILE_NAME) : undefined
  const fresh = await fetchModelsDevIndex(cachePath)
  return { count: fresh.entries.length, fetchedAt: fresh.fetchedAt }
}

function normalizeToken(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[._:]/g, '-')
    .replace(/-+/g, '-')
}

function toPositiveString(value: unknown): string {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value.trim())) return value.trim()
  return ''
}

export function indexModelsDevPayload(payload: unknown): IndexedModel[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return []
  const entries: IndexedModel[] = []
  for (const [providerKey, rawProvider] of Object.entries(payload as Record<string, unknown>)) {
    if (!rawProvider || typeof rawProvider !== 'object' || Array.isArray(rawProvider)) continue
    const provider = rawProvider as ModelsDevRawProvider
    if (!provider.models || typeof provider.models !== 'object') continue
    const providerKeyLower = providerKey.toLowerCase()
    const providerName = typeof provider.name === 'string' && provider.name.trim() ? provider.name.trim() : providerKey
    const preferred = PREFERRED_PROVIDERS.has(providerKeyLower)
    for (const [modelKey, rawModel] of Object.entries(provider.models)) {
      if (!rawModel || typeof rawModel !== 'object') continue
      const id = typeof rawModel.id === 'string' && rawModel.id.trim() ? rawModel.id.trim() : modelKey
      const idLower = id.toLowerCase()
      const canonicalLower = typeof rawModel.canonical_model_id === 'string' ? rawModel.canonical_model_id.toLowerCase().trim() : ''
      const inputModalities = Array.isArray(rawModel.modalities?.input) ? rawModel.modalities.input : []
      const imageInput = inputModalities.some((item) => typeof item === 'string' && item.toLowerCase() === 'image')
      entries.push({
        providerKey: providerKeyLower,
        providerName,
        id,
        idLower,
        canonicalLower,
        normId: normalizeToken(id),
        name: typeof rawModel.name === 'string' && rawModel.name.trim() ? rawModel.name.trim() : id,
        contextWindow: toPositiveString(rawModel.limit?.context),
        maxTokens: toPositiveString(rawModel.limit?.output),
        reasoning: rawModel.reasoning === true,
        imageInput,
        preferred,
      })
    }
  }
  return entries
}

export function matchModelsDevEntry(entries: IndexedModel[], modelId: string): PiModelLookupResult | null {
  const query = modelId.trim().toLowerCase()
  if (!query) return null
  const stripped = query.includes('/') ? query.slice(query.lastIndexOf('/') + 1).trim() : query
  const normStripped = normalizeToken(stripped)

  let best: { score: number; entry: IndexedModel } | null = null

  for (const entry of entries) {
    let score = 0
    const fullKey = `${entry.providerKey}/${entry.idLower}`
    if (entry.canonicalLower && entry.canonicalLower === query) {
      score = 1000
    } else if (fullKey === query) {
      score = 950
    } else if (entry.idLower === query) {
      score = 900
    } else if (stripped && entry.idLower === stripped) {
      score = 850
    } else if (normStripped && entry.normId === normStripped) {
      score = 800
    } else if (normStripped.length >= 4 && entry.normId.includes(normStripped)) {
      score = 600 - Math.min(200, Math.abs(entry.normId.length - normStripped.length) * 4)
    } else if (entry.normId.length >= 4 && normStripped.includes(entry.normId)) {
      score = 500 - Math.min(200, Math.abs(entry.normId.length - normStripped.length) * 4)
    }

    if (score <= 0) continue
    if (entry.preferred) score += 25
    if (entry.contextWindow) score += 10
    if (entry.maxTokens) score += 5

    if (!best || score > best.score) {
      best = { score, entry }
    }
  }

  if (!best) return null
  return {
    matchedId: best.entry.id,
    provider: best.entry.providerName,
    providerKey: best.entry.providerKey,
    name: best.entry.name,
    contextWindow: best.entry.contextWindow,
    maxTokens: best.entry.maxTokens,
    reasoning: best.entry.reasoning,
    imageInput: best.entry.imageInput,
  }
}

export async function lookupModelFromModelsDev(
  modelId: string,
  opts?: { cacheDir?: string; forceRefresh?: boolean },
): Promise<PiModelLookupResult | null> {
  if (!modelId?.trim()) return null
  const cachePath = opts?.cacheDir ? path.join(opts.cacheDir, CACHE_FILE_NAME) : undefined
  if (opts?.forceRefresh) {
    const fresh = await fetchModelsDevIndex(cachePath)
    return matchModelsDevEntry(fresh.entries, modelId)
  }
  if (!cachedIndex || (cachePath && cachedIndex.cachePath !== cachePath)) {
    const fromDisk = cachePath ? await readDiskCache(cachePath) : null
    if (fromDisk) {
      cachedIndex = { cachePath, ...fromDisk }
    } else {
      await fetchModelsDevIndex(cachePath)
    }
  }
  return cachedIndex ? matchModelsDevEntry(cachedIndex.entries, modelId) : null
}
