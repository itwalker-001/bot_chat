import type { HostConfig } from '../../shared/types'

export function encodeExternalSessionId(
  engineId: string,
  hostId: string,
  rawId: string,
  routeKey?: string,
): string {
  const trimmed = rawId.trim()
  if (!trimmed) return ''
  const scopedEngine = routeKey?.trim() ? `${engineId}:${routeKey.trim()}` : engineId
  return `${scopedEngine}@${hostId}::${trimmed}`
}

export function decodeExternalSessionId(
  stored: string | undefined,
  engineId: string,
  host: HostConfig,
  routeKey?: string,
): string | undefined {
  const trimmed = stored?.trim()
  if (!trimmed) return undefined
  const scopedMatch = trimmed.match(/^([a-z0-9_-]+)(?::([a-z0-9_.-]+))?@([^:]+)::([\s\S]+)$/i)
  if (scopedMatch) {
    const [, savedEngine, savedRouteKey, savedHostId, rawId] = scopedMatch
    if (savedEngine !== engineId || savedHostId !== host.id) {
      return undefined
    }
    const expectedRoute = routeKey?.trim() || 'official'
    const actualRoute = savedRouteKey?.trim() || 'official'
    if (routeKey?.trim() && actualRoute !== expectedRoute) {
      return undefined
    }
    return rawId.trim() || undefined
  }
  // Legacy untagged session IDs from older versions: only reuse for default/official route
  if (routeKey?.trim() && routeKey.trim() !== 'official') {
    return undefined
  }
  const looksLikePath = /[\\/]/.test(trimmed) || trimmed.endsWith('.jsonl')
  if (engineId === 'pi') {
    if (!trimmed.endsWith('.jsonl')) return undefined
    if (host.kind === 'remote' && !trimmed.startsWith('/')) return undefined
    return trimmed
  }
  if (looksLikePath) return undefined
  return trimmed
}
