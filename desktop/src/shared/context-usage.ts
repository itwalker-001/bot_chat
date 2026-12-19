import { stripRoutedModelPrefix } from './cli-relay'
import type { EngineId, SessionContextUsage } from './types'

export type ContextUsageTone = 'ok' | 'warn' | 'danger'

export function buildContextSessionScope(input: {
  engine: EngineId
  routeKey?: string
  hostId: string
  cwd: string
}): string {
  return JSON.stringify([input.engine, input.routeKey ?? '', input.hostId, input.cwd.trim()])
}

/**
 * Rough token estimate when a CLI or relay does not report exact usage:
 * CJK characters ~1.4 chars/token, ASCII/other ~4 chars/token.
 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0
  let cjk = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      cjk++
    }
  }
  const other = text.length - cjk
  return Math.max(1, Math.ceil(cjk / 1.4 + other / 4))
}

/**
 * Best-effort default context window sizes for well-known model families
 * when the CLI does not explicitly report `contextWindow`.
 */
export function inferModelContextWindow(engine: EngineId, model?: string): number | undefined {
  const lower = stripRoutedModelPrefix(model).toLowerCase()
  if (lower.includes('gemini')) return 1_000_000
  if (lower.includes('claude')) {
    if (lower.includes('[1m]') || lower.includes('1m')) return 1_000_000
    return 200_000
  }
  if (lower.includes('gpt-5') || lower.includes('codex')) return 400_000
  if (lower.includes('gpt-4.1')) return 1_000_000
  if (lower.includes('gpt-4o') || lower.includes('o3') || lower.includes('o4')) return 200_000
  if (lower.includes('deepseek') || lower.includes('qwen') || lower.includes('glm')) return 128_000
  if (engine === 'gemini' || engine === 'agy') return 1_000_000
  if (engine === 'claude-code') return 200_000
  if (engine === 'codex') return 400_000
  return undefined
}

export function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0'
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens >= 10_000_000 ? 0 : 1)}M`
  if (tokens >= 10_000) return `${Math.round(tokens / 1000)}k`
  if (tokens >= 1_000) return `${(tokens / 1000).toFixed(1)}k`
  return String(Math.round(tokens))
}

export function getContextUsageTone(pct: number): ContextUsageTone {
  if (pct >= 85) return 'danger'
  if (pct >= 70) return 'warn'
  return 'ok'
}

export interface ContextUsageSummary {
  pct: number | null
  tone: ContextUsageTone
  label: string
  shortLabel: string
  tooltip: string
}

export function summarizeContextUsage(usage: SessionContextUsage | undefined): ContextUsageSummary | null {
  if (!usage || !Number.isFinite(usage.contextTokens) || usage.contextTokens <= 0) return null
  const windowSize =
    typeof usage.contextWindow === 'number' && Number.isFinite(usage.contextWindow) && usage.contextWindow > 0
      ? usage.contextWindow
      : undefined
  const pct = windowSize ? Math.min(100, Math.max(0, (usage.contextTokens / windowSize) * 100)) : null
  const tone: ContextUsageTone = pct !== null ? getContextUsageTone(pct) : 'ok'
  const usedStr = formatTokenCount(usage.contextTokens)
  const pctStr =
    pct !== null
      ? pct >= 10
        ? `${Math.round(pct)}%`
        : pct >= 1
          ? `${pct.toFixed(1)}%`
          : '<1%'
      : ''
  const prefix = usage.source === 'estimated' ? '~' : ''
  const label = pct !== null ? `${prefix}${usedStr} (${pctStr})` : `${prefix}${usedStr}`
  const shortLabel = pct !== null ? pctStr : `${prefix}${usedStr}`

  const lines: string[] = []
  const sourceTag = usage.source === 'estimated' ? '（估算）' : ''
  if (windowSize && pct !== null) {
    lines.push(`当前会话上下文${sourceTag}：${usedStr} / ${formatTokenCount(windowSize)} tokens（${pctStr}）`)
  } else {
    lines.push(`当前会话上下文${sourceTag}：${usedStr} tokens`)
  }
  const detailParts: string[] = []
  if (usage.inputTokens) detailParts.push(`输入 ${formatTokenCount(usage.inputTokens)}`)
  if (usage.cacheReadTokens) detailParts.push(`缓存命中 ${formatTokenCount(usage.cacheReadTokens)}`)
  if (usage.outputTokens) detailParts.push(`输出 ${formatTokenCount(usage.outputTokens)}`)
  if (detailParts.length) lines.push(detailParts.join(' · '))
  if (pct !== null && pct >= 85) {
    lines.push('上下文已接近上限，继续对话可能触发压缩或变慢，建议新建聊天。')
  } else if (pct !== null && pct >= 70) {
    lines.push('上下文已较长，建议适时新建聊天以保持回复质量。')
  }

  return {
    pct,
    tone,
    label,
    shortLabel,
    tooltip: lines.join('\n'),
  }
}

export function isSameNormalizedCwd(a: string, b: string): boolean {
  const norm = (s: string) => s.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  const na = norm(a)
  const nb = norm(b)
  if (!na || !nb || na === nb) return true
  if (na.startsWith('~/') && nb.endsWith(na.slice(1))) return true
  if (nb.startsWith('~/') && na.endsWith(nb.slice(1))) return true
  return false
}
