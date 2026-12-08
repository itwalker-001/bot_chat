import crypto from 'crypto'
import {
  buildRelayBalanceSegments,
  type EngineQuotaSnapshot,
  type RelayBalanceInfo,
} from '../../shared/composer-status'

const DEFAULT_QUOTA_PER_UNIT = 500_000
const UNLIMITED_THRESHOLD = 100_000_000
const DEFAULT_TIMEOUT_MS = 5_000
const SUCCESS_CACHE_TTL_MS = 60_000
const FAILURE_CACHE_TTL_MS = 30_000

export type RelayFetchLike = (
  input: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>

interface CachedEntry {
  snapshot: EngineQuotaSnapshot
  expiresAt: number
}

interface UserSelfPayload {
  success?: boolean
  message?: string
  data?: {
    quota?: number
    used_quota?: number
    group?: string
  }
}

interface SubscriptionPayload {
  hard_limit_usd?: number
  soft_limit_usd?: number
  system_hard_limit_usd?: number
}

interface UsagePayload {
  total_usage?: number
}

/**
 * Strips trailing OpenAI/Anthropic/Gemini API path suffixes (/v1, /v1beta, /api, etc.)
 * so balance endpoints (/api/user/self, /v1/dashboard/billing/*) resolve against the relay root.
 */
export function normalizeRelayRootUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim()
  if (!trimmed) return ''
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return ''
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return ''
  }
  let pathname = parsed.pathname.replace(/\/+$/, '')
  pathname = pathname.replace(/\/(v1beta|v1alpha|v1|api|openai|anthropic|gemini)$/i, '')
  pathname = pathname.replace(/\/+$/, '')
  return `${parsed.origin}${pathname}`
}

export function parseRelayUserSelfJson(
  raw: unknown,
  relayName?: string,
  quotaPerUnit = DEFAULT_QUOTA_PER_UNIT,
): RelayBalanceInfo | null {
  if (!raw || typeof raw !== 'object') return null
  const payload = raw as UserSelfPayload
  if (payload.success !== true || !payload.data || typeof payload.data !== 'object') {
    return null
  }
  const quota = Number(payload.data.quota)
  const usedQuota = Number(payload.data.used_quota ?? 0)
  if (!Number.isFinite(quota) || !Number.isFinite(usedQuota)) {
    return null
  }
  const balanceUsd = quota / quotaPerUnit
  const usedUsd = usedQuota / quotaPerUnit
  const totalUsd = (quota + usedQuota) / quotaPerUnit
  const groupName = typeof payload.data.group === 'string' && payload.data.group.trim()
    ? payload.data.group.trim()
    : undefined

  return {
    balanceUsd,
    usedUsd,
    totalUsd,
    isUnlimited: false,
    ...(groupName ? { groupName } : {}),
    ...(relayName ? { relayName } : {}),
    source: 'user-self',
  }
}

export function parseRelayBillingJson(
  subscriptionRaw: unknown,
  usageRaw: unknown,
  relayName?: string,
): RelayBalanceInfo | null {
  if (!subscriptionRaw || typeof subscriptionRaw !== 'object' || !usageRaw || typeof usageRaw !== 'object') {
    return null
  }
  const sub = subscriptionRaw as SubscriptionPayload
  const usage = usageRaw as UsagePayload
  const totalUsd = Number(sub.hard_limit_usd)
  const totalUsageCents = Number(usage.total_usage)
  if (!Number.isFinite(totalUsd) || !Number.isFinite(totalUsageCents)) {
    return null
  }
  const usedUsd = totalUsageCents / 100
  const isUnlimited = totalUsd >= UNLIMITED_THRESHOLD
  const balanceUsd = isUnlimited ? 0 : Math.max(0, totalUsd - usedUsd)

  return {
    balanceUsd,
    usedUsd,
    totalUsd,
    isUnlimited,
    ...(relayName ? { relayName } : {}),
    source: 'billing',
  }
}

export class RelayBalanceClient {
  private readonly cache = new Map<string, CachedEntry>()
  private readonly inFlight = new Map<string, Promise<EngineQuotaSnapshot>>()
  private readonly fetchImpl: RelayFetchLike

  constructor(fetchImpl?: RelayFetchLike) {
    this.fetchImpl = fetchImpl ?? ((url, init) => fetch(url, init))
  }

  private async fetchJson(url: string, secret: string): Promise<unknown | null> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS)
    try {
      const res = await this.fetchImpl(url, {
        headers: {
          Authorization: `Bearer ${secret}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      })
      if (!res.ok) return null
      return await res.json()
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  async queryBalance(
    input: { baseUrl: string; secret: string; relayName?: string },
    force = false,
  ): Promise<EngineQuotaSnapshot> {
    const rootUrl = normalizeRelayRootUrl(input.baseUrl)
    const secret = input.secret.trim()
    const now = Date.now()
    if (!rootUrl || !secret) {
      return { available: false, buckets: {}, fetchedAt: now }
    }

    const secretHash = crypto.createHash('sha256').update(secret).digest('hex').slice(0, 16)
    const key = `${rootUrl}|${secretHash}`

    const cached = this.cache.get(key)
    if (!force && cached && now < cached.expiresAt) {
      return cached.snapshot
    }

    const pending = this.inFlight.get(key)
    if (pending) {
      return pending
    }

    const task = this.fetchBalanceSnapshot(rootUrl, secret, input.relayName)
      .then((snapshot) => {
        const ttl = snapshot.available ? SUCCESS_CACHE_TTL_MS : FAILURE_CACHE_TTL_MS
        this.cache.set(key, { snapshot, expiresAt: Date.now() + ttl })
        return snapshot
      })
      .finally(() => {
        this.inFlight.delete(key)
      })

    this.inFlight.set(key, task)
    return task
  }

  private async fetchBalanceSnapshot(
    rootUrl: string,
    secret: string,
    relayName?: string,
  ): Promise<EngineQuotaSnapshot> {
    const fetchedAt = Date.now()

    // 1. Prefer /api/user/self (New-API direct API-key balance endpoint)
    const userSelfRaw = await this.fetchJson(`${rootUrl}/api/user/self`, secret)
    const userSelf = parseRelayUserSelfJson(userSelfRaw, relayName)
    if (userSelf) {
      return {
        available: true,
        buckets: {},
        relayBalance: userSelf,
        segments: buildRelayBalanceSegments(userSelf),
        fetchedAt,
      }
    }

    // 2. Fallback to standard OpenAI/One-API billing endpoints (e.g. Micu)
    const [subRaw, usageRaw] = await Promise.all([
      this.fetchJson(`${rootUrl}/v1/dashboard/billing/subscription`, secret),
      this.fetchJson(`${rootUrl}/v1/dashboard/billing/usage`, secret),
    ])
    const billing = parseRelayBillingJson(subRaw, usageRaw, relayName)
    if (billing) {
      return {
        available: true,
        buckets: {},
        relayBalance: billing,
        segments: buildRelayBalanceSegments(billing),
        fetchedAt,
      }
    }

    return { available: false, buckets: {}, fetchedAt }
  }
}

export const sharedRelayBalanceClient = new RelayBalanceClient()
