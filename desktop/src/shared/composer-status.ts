import { stripRoutedModelPrefix } from './cli-relay'

export interface QuotaBucketInfo {
  id: string
  name?: string
  window?: string
  description?: string
  remainingFraction?: number
  remainingAmount?: number
  resetTime?: string
  disabled?: boolean
}

export interface EngineQuotaSnapshot {
  available: boolean
  buckets: Record<string, QuotaBucketInfo>
  fetchedAt: number
  error?: string
}

export interface GitBranchInfo {
  isGitRepo: boolean
  branch?: string
}

export type QuotaTone = 'ok' | 'warn' | 'danger'

export function parseAgyUsageJson(stdout: string, nowMs = Date.now()): EngineQuotaSnapshot {
  const trimmed = stdout.trim()
  if (!trimmed) {
    return { available: false, buckets: {}, fetchedAt: nowMs }
  }

  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start < 0 || end <= start) {
    return { available: false, buckets: {}, fetchedAt: nowMs }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed.slice(start, end + 1))
  } catch {
    return { available: false, buckets: {}, fetchedAt: nowMs }
  }

  if (!parsed || typeof parsed !== 'object') {
    return { available: false, buckets: {}, fetchedAt: nowMs }
  }

  const root = parsed as Record<string, unknown>
  const command = root.command && typeof root.command === 'object' ? (root.command as Record<string, unknown>) : null
  const data = command?.data && typeof command.data === 'object' ? (command.data as Record<string, unknown>) : null
  const groups = Array.isArray(data?.groups) ? data.groups : []

  const buckets: Record<string, QuotaBucketInfo> = {}
  for (const group of groups) {
    if (!group || typeof group !== 'object') continue
    const rawBuckets = Array.isArray((group as Record<string, unknown>).buckets)
      ? ((group as Record<string, unknown>).buckets as unknown[])
      : []
    for (const raw of rawBuckets) {
      if (!raw || typeof raw !== 'object') continue
      const rec = raw as Record<string, unknown>
      const id = typeof rec.id === 'string' ? rec.id.trim() : ''
      if (!id) continue
      const resetRaw = typeof rec.reset_time === 'string' ? rec.reset_time.trim() : undefined
      const resetMs = resetRaw ? Date.parse(resetRaw) : NaN
      const validResetTime = Number.isFinite(resetMs) && resetMs > 0 ? resetRaw : undefined

      buckets[id] = {
        id,
        name: typeof rec.name === 'string' ? rec.name : undefined,
        window: typeof rec.window === 'string' ? rec.window : undefined,
        description: typeof rec.description === 'string' ? rec.description : undefined,
        remainingFraction:
          typeof rec.remaining_fraction === 'number' && Number.isFinite(rec.remaining_fraction)
            ? rec.remaining_fraction
            : undefined,
        remainingAmount:
          typeof rec.remaining_amount === 'number' && Number.isFinite(rec.remaining_amount)
            ? rec.remaining_amount
            : undefined,
        resetTime: validResetTime,
        disabled: rec.disabled === true,
      }
    }
  }

  return {
    available: Object.keys(buckets).length > 0,
    buckets,
    fetchedAt: nowMs,
  }
}

export function pickQuotaBuckets(
  buckets: Record<string, QuotaBucketInfo> | undefined,
  modelName?: string,
): { bucket5h?: QuotaBucketInfo; bucketWeekly?: QuotaBucketInfo } {
  if (!buckets || Object.keys(buckets).length === 0) {
    return {}
  }

  const lower = stripRoutedModelPrefix(modelName).toLowerCase()
  let prefix: 'gemini' | '3p'
  if (lower.includes('gemini')) {
    prefix = 'gemini'
  } else if (lower) {
    prefix = '3p'
  } else {
    prefix = Object.keys(buckets).some((k) => k.startsWith('gemini-')) ? 'gemini' : '3p'
  }

  let bucket5h: QuotaBucketInfo | undefined = buckets[`${prefix}-5h`]
  let bucketWeekly: QuotaBucketInfo | undefined = buckets[`${prefix}-weekly`]

  if (!bucket5h) {
    for (const [k, v] of Object.entries(buckets)) {
      if (k.endsWith('-5h') && !v.disabled) {
        bucket5h = v
        break
      }
    }
  }
  if (!bucketWeekly) {
    for (const [k, v] of Object.entries(buckets)) {
      if (k.endsWith('-weekly') && !v.disabled) {
        bucketWeekly = v
        break
      }
    }
  }

  if (bucket5h?.disabled) bucket5h = undefined
  if (bucketWeekly?.disabled) bucketWeekly = undefined

  return { bucket5h, bucketWeekly }
}

export function formatQuotaDuration(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return ''
  const total = Math.floor(seconds)
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  if (days > 0) return `${days}d${hours}h`
  if (hours > 0) return `${hours}h${minutes}m`
  if (minutes > 0) return `${minutes}m`
  return `${total}s`
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function formatQuotaResetTime(
  resetTime: string | undefined,
  includeDate: boolean,
  nowMs = Date.now(),
): { resetAt: string; countdown: string } {
  if (!resetTime) return { resetAt: '', countdown: '' }
  const targetMs = Date.parse(resetTime)
  if (!Number.isFinite(targetMs) || targetMs <= 0) {
    return { resetAt: '', countdown: '' }
  }
  const diffSeconds = Math.floor((targetMs - nowMs) / 1000)
  if (diffSeconds < 0) {
    return { resetAt: '', countdown: '' }
  }

  const dt = new Date(targetMs)
  const now = new Date(nowMs)
  const sameDay =
    dt.getFullYear() === now.getFullYear() &&
    dt.getMonth() === now.getMonth() &&
    dt.getDate() === now.getDate()

  const hm = `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`
  const resetAt = !includeDate && sameDay ? hm : `${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())} ${hm}`
  const countdown = formatQuotaDuration(diffSeconds)
  return { resetAt, countdown }
}

export function getQuotaRemainingPct(bucket: QuotaBucketInfo | undefined): number | null {
  if (!bucket || typeof bucket.remainingFraction !== 'number' || !Number.isFinite(bucket.remainingFraction)) {
    return null
  }
  return Math.max(0, Math.min(100, bucket.remainingFraction * 100))
}

export function formatQuotaPct(pct: number): string {
  return pct >= 10 || pct === 0 ? `${Math.round(pct)}%` : `${pct.toFixed(1)}%`
}

export function getQuotaTone(remainingPct: number): QuotaTone {
  if (remainingPct >= 50) return 'ok'
  if (remainingPct >= 20) return 'warn'
  return 'danger'
}
