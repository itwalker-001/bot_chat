import { useEffect, useRef, useState } from 'react'
import { GitBranch } from 'lucide-react'
import {
  formatQuotaPct,
  formatQuotaResetTime,
  getQuotaRemainingPct,
  getQuotaTone,
  pickQuotaBuckets,
  type QuotaBucketInfo,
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

function QuotaSegment({
  label,
  bucket,
  includeDate,
  compact,
  nowMs,
}: {
  label: string
  bucket: QuotaBucketInfo
  includeDate: boolean
  compact: boolean
  nowMs: number
}) {
  const pct = getQuotaRemainingPct(bucket)
  const tone = pct !== null ? getQuotaTone(pct) : 'ok'
  const { resetAt, countdown } = formatQuotaResetTime(bucket.resetTime, includeDate, nowMs)
  const resetText =
    resetAt && countdown
      ? `${resetAt}(${countdown})`
      : resetAt || countdown

  const tooltipParts = [
    bucket.name || (label === '5h' ? '5 小时额度' : '周额度'),
    pct !== null ? `剩余 ${formatQuotaPct(pct)}` : bucket.remainingAmount !== undefined ? `剩余 ${bucket.remainingAmount}` : '',
    resetText ? `重置 ${resetText}` : '',
    bucket.description || '',
  ].filter(Boolean)

  return (
    <span className="composer-quota-seg" title={tooltipParts.join(' · ')}>
      <span className="composer-quota-label">{label}</span>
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
      ) : bucket.remainingAmount !== undefined ? (
        <span className="composer-quota-pct">{bucket.remainingAmount}</span>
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
      void refreshGitBranch(trimmedCwd)
    }
    if (engine === 'agy') {
      void refreshQuota('agy', modelKey || undefined, tickChanged)
    }
  }, [execHostId, hostReady, trimmedCwd, engine, modelKey, statusRefreshTick, refreshGitBranch, refreshQuota])

  const { bucket5h, bucketWeekly } =
    engine === 'agy' && quotaSnapshot?.available
      ? pickQuotaBuckets(quotaSnapshot.buckets, modelKey)
      : {}

  const hasResetTimer = Boolean(bucket5h?.resetTime || bucketWeekly?.resetTime)

  useEffect(() => {
    if (!hasResetTimer) return
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [hasResetTimer])

  const branchName = branchInfo?.isGitRepo ? branchInfo.branch : undefined
  const hasQuota = Boolean(bucket5h || bucketWeekly)

  if (!branchName && !hasQuota) {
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
      {hasQuota && (
        <div className="composer-status-quota">
          {bucket5h && (
            <QuotaSegment
              label="5h"
              bucket={bucket5h}
              includeDate={false}
              compact={compact}
              nowMs={nowMs}
            />
          )}
          {bucket5h && bucketWeekly && <span className="composer-status-sep" aria-hidden="true">|</span>}
          {bucketWeekly && (
            <QuotaSegment
              label="周"
              bucket={bucketWeekly}
              includeDate={true}
              compact={compact}
              nowMs={nowMs}
            />
          )}
        </div>
      )}
    </div>
  )
}
