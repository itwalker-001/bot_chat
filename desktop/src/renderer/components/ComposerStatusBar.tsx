import { Fragment, useEffect, useRef, useState } from 'react'
import { GitBranch } from 'lucide-react'
import {
  formatQuotaPct,
  formatQuotaResetTime,
  resolveStatuslineSegments,
  type StatuslineSegment,
} from '@shared/composer-status'
import type { EngineId } from '@shared/types'
import { useWorkspaceStore } from '../store/useWorkspaceStore'

interface ComposerStatusBarProps {
  execHostId: string
  hostReady: boolean
  cwd: string
  engine?: EngineId
  model?: string
  compact?: boolean
}

function StatusSegmentView({
  segment,
  compact,
  nowMs,
}: {
  segment: StatuslineSegment
  compact: boolean
  nowMs: number
}) {
  if (segment.kind === 'metric') {
    const tone = segment.tone ?? 'neutral'
    return (
      <span className="composer-quota-seg" title={segment.tooltip || `${segment.label} ${segment.value}`}>
        <span className="composer-quota-label">{segment.label}</span>
        <span className={`composer-quota-pct tone-${tone}`}>{segment.value}</span>
      </span>
    )
  }

  const pct = segment.remainingPct !== undefined ? segment.remainingPct : null
  const tone = segment.tone ?? 'ok'
  const { resetAt, countdown } = formatQuotaResetTime(segment.resetTime, Boolean(segment.includeDate), nowMs)
  const resetText =
    resetAt && countdown
      ? `${resetAt}(${countdown})`
      : resetAt || countdown

  const tooltip = [segment.tooltip, resetText ? `重置 ${resetText}` : ''].filter(Boolean).join(' · ')

  return (
    <span className="composer-quota-seg" title={tooltip}>
      <span className="composer-quota-label">{segment.label}</span>
      {pct !== null ? (
        <>
          <span className="composer-quota-bar" aria-hidden="true">
            <span
              className={`composer-quota-fill tone-${tone}`}
              style={{ width: `${Math.max(0, Math.min(100, pct))}%` }}
            />
          </span>
          <span className={`composer-quota-pct tone-${tone}`}>{formatQuotaPct(pct)}</span>
        </>
      ) : segment.remainingAmount !== undefined ? (
        <span className="composer-quota-pct">{segment.remainingAmount}</span>
      ) : (
        <span className="composer-quota-muted">N/A</span>
      )}
      {!compact && resetText && <span className="composer-quota-reset">{resetText}</span>}
    </span>
  )
}

export function ComposerStatusBar({
  execHostId,
  hostReady,
  cwd,
  engine,
  model,
  compact = false,
}: ComposerStatusBarProps) {
  const trimmedCwd = cwd.trim()
  const modelKey = model?.trim() ?? ''
  const branchKey = trimmedCwd ? `${execHostId}:${trimmedCwd}` : ''
  const quotaKey = engine ? `${execHostId}:${engine}:${modelKey}` : ''

  const branchInfo = useWorkspaceStore((s) => (branchKey ? s.gitBranchByKey[branchKey] : undefined))
  const quotaSnapshot = useWorkspaceStore((s) => (quotaKey ? s.quotaByKey[quotaKey] : undefined))
  const statusRefreshTick = useWorkspaceStore((s) => s.statusRefreshTick)
  const refreshGitBranch = useWorkspaceStore((s) => s.refreshGitBranch)
  const refreshQuota = useWorkspaceStore((s) => s.refreshQuota)

  const prevTickRef = useRef(statusRefreshTick)
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    const tickChanged = prevTickRef.current !== statusRefreshTick
    prevTickRef.current = statusRefreshTick
    if (!hostReady) return
    if (trimmedCwd) {
      void refreshGitBranch(trimmedCwd, execHostId)
    }
    if (engine) {
      void refreshQuota(engine, modelKey || undefined, tickChanged, execHostId)
    }
  }, [execHostId, hostReady, trimmedCwd, engine, modelKey, statusRefreshTick, refreshGitBranch, refreshQuota])

  const segments = resolveStatuslineSegments(quotaSnapshot, modelKey)
  const hasResetTimer = segments.some((seg) => seg.kind === 'quota' && Boolean(seg.resetTime))

  useEffect(() => {
    if (!hasResetTimer) return
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [hasResetTimer])

  const branchName = branchInfo?.isGitRepo ? branchInfo.branch : undefined
  const hasSegments = segments.length > 0

  if (!branchName && !hasSegments) {
    return null
  }

  return (
    <div className={`composer-status-bar ${compact ? 'is-compact' : ''}`} aria-label="会话状态信息">
      {branchName && (
        <span className="composer-status-branch" title={`Git 分支：${branchName}`}>
          <GitBranch size={11} />
          <span>{branchName}</span>
        </span>
      )}
      {hasSegments && (
        <div className="composer-status-quota">
          {segments.map((seg, idx) => (
            <Fragment key={seg.id}>
              {idx > 0 && <span className="composer-status-sep" aria-hidden="true">|</span>}
              <StatusSegmentView segment={seg} compact={compact} nowMs={nowMs} />
            </Fragment>
          ))}
        </div>
      )}
    </div>
  )
}
