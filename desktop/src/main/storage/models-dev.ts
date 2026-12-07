import type { PiModelLookupResult } from '../../shared/ipc'

const MODELS_DEV_URL = 'https://models.dev/api.json'
const CACHE_TTL_MS = 30 * 60 * 1000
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

let cachedIndex: { fetchedAt: number; entries: IndexedModel[] } | null = null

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
    name: best.entry.name,
    contextWindow: best.entry.contextWindow,
    maxTokens: best.entry.maxTokens,
    reasoning: best.entry.reasoning,
    imageInput: best.entry.imageInput,
  }
}

export async function lookupModelFromModelsDev(modelId: string): Promise<PiModelLookupResult | null> {
  if (!modelId?.trim()) return null
  const now = Date.now()
  if (!cachedIndex || now - cachedIndex.fetchedAt > CACHE_TTL_MS) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
    try {
      const res = await fetch(MODELS_DEV_URL, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      })
      if (!res.ok) throw new Error(`models.dev 返回 HTTP ${res.status}`)
      const json: unknown = await res.json()
      cachedIndex = { fetchedAt: now, entries: indexModelsDevPayload(json) }
    } catch (err) {
      if (cachedIndex) {
        return matchModelsDevEntry(cachedIndex.entries, modelId)
      }
      throw new Error(`获取 models.dev 模型信息失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      clearTimeout(timer)
    }
  }
  return matchModelsDevEntry(cachedIndex.entries, modelId)
}
