import { Fragment, memo, useEffect, useMemo, useRef, useState } from 'react'
import { Folder } from 'lucide-react'
import {
  formatQuotaPct,
  formatQuotaResetTime,
  resolveStatuslineSegments,
  type StatuslineSegment,
} from '@shared/composer-status'
import {
  buildContextSessionScope,
  estimateTextTokens,
  inferModelContextWindow,
  isSameNormalizedCwd,
  summarizeContextUsage,
} from '@shared/context-usage'
import type { EngineId, Message } from '@shared/types'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import { Tooltip } from './Tooltip'
import {
  directoryName,
  GitBranchSwitcher,
  GitWorkspacePopover,
  type DirectoryActions,
} from './GitStatusPopovers'

interface ComposerStatusBarProps {
  tabId?: string
  messages?: Message[]
  directory?: DirectoryActions
  groupDirectoryLabel?: string
  execHostId: string
  hostReady: boolean
  cwd: string
  engine?: EngineId
  model?: string
  compact?: boolean
  compactingContext?: boolean
  onCompactContext?: () => void
  onBranchChanged?: (branch: string) => void | Promise<void>
  onSelectWorktree?: (worktreePath: string, branch: string) => void | Promise<void>
}

function MiniRingPie({
  pct,
  tone,
  minVisiblePct = 0,
}: {
  pct: number
  tone: 'ok' | 'warn' | 'danger'
  minVisiblePct?: number
}) {
  const clamped = Math.max(0, Math.min(100, pct))
  const visualPct = clamped > 0 ? Math.max(minVisiblePct, clamped) : 0
  const radius = 5.2
  const circumference = 2 * Math.PI * radius
  const dashOffset = circumference * (1 - visualPct / 100)
  const palette =
    tone === 'danger'
      ? { stroke: '#dc2626', bg: 'rgba(220, 38, 38, 0.11)' }
      : tone === 'warn'
        ? { stroke: '#d97706', bg: 'rgba(217, 119, 6, 0.11)' }
        : { stroke: '#16a34a', bg: 'rgba(22, 163, 74, 0.09)' }
  return (
    <svg className="composer-ctx-pie" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <circle
        cx="7"
        cy="7"
        r={radius}
        fill={palette.bg}
        stroke="var(--border, #d4d7de)"
        strokeWidth="1.6"
      />
      {visualPct > 0 && (
        <circle
          className={`composer-ctx-pie-fill tone-${tone}`}
          cx="7"
          cy="7"
          r={radius}
          fill="none"
          stroke={palette.stroke}
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          transform="rotate(-90 7 7)"
        />
      )}
    </svg>
  )
}

function StatusSegmentView({
  segment,
  nowMs,
}: {
  segment: StatuslineSegment
  nowMs: number
}) {
  if (segment.kind === 'metric') {
    const tone = segment.tone ?? 'neutral'
    return (
      <Tooltip content={segment.tooltip || `${segment.label} ${segment.value}`}><span className="composer-quota-seg" >
        <span className="composer-quota-label">{segment.label}</span>
        <span className={`composer-quota-pct tone-${tone}`}>{segment.value}</span>
      </span></Tooltip>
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

  const showQuotaPct = pct !== null && tone !== 'ok'

  return (
    <Tooltip content={tooltip}><span className="composer-quota-seg" >
      <span className="composer-quota-label">{segment.label}</span>
      {pct !== null ? (
        <>
          <MiniRingPie pct={pct} tone={tone} minVisiblePct={pct > 0 ? 4 : 0} />
          {showQuotaPct && (
            <span className={`composer-quota-pct tone-${tone}`}>{formatQuotaPct(pct)}</span>
          )}
        </>
      ) : segment.remainingAmount !== undefined ? (
        <span className="composer-quota-pct">{segment.remainingAmount}</span>
      ) : (
        <span className="composer-quota-muted">N/A</span>
      )}
    </span></Tooltip>
  )
}

export const ComposerStatusBar = memo(function ComposerStatusBar({
  tabId,
  messages,
  directory,
  groupDirectoryLabel,
  execHostId,
  hostReady,
  cwd,
  engine,
  model,
  compact = false,
  compactingContext = false,
  onCompactContext,
  onBranchChanged,
  onSelectWorktree,
}: ComposerStatusBarProps) {
  const trimmedCwd = cwd.trim()
  const modelKey = model?.trim() ?? ''
  const branchKey = trimmedCwd ? `${execHostId}:${trimmedCwd}` : ''
  const quotaKey = engine ? `${execHostId}:${engine}:${modelKey}` : ''

  const branchInfo = useWorkspaceStore((s) => (branchKey ? s.gitBranchByKey[branchKey] : undefined))
  const quotaSnapshot = useWorkspaceStore((s) => (quotaKey ? s.quotaByKey[quotaKey] : undefined))
  const rawContextUsage = useWorkspaceStore((s) => (tabId ? s.contextUsageByTab[tabId] : undefined))
  const engineModels = useWorkspaceStore((s) => (engine ? s.modelsByEngine[engine] : undefined))
  const statusRefreshTick = useWorkspaceStore((s) => s.statusRefreshTick)
  const autoCompact = useWorkspaceStore((s) => s.autoCompact)
  const refreshGitBranch = useWorkspaceStore((s) => s.refreshGitBranch)
  const refreshQuota = useWorkspaceStore((s) => s.refreshQuota)

  const prevTickRef = useRef(statusRefreshTick)
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    if (hostReady && trimmedCwd) void refreshGitBranch(trimmedCwd, execHostId)
  }, [execHostId, hostReady, trimmedCwd, statusRefreshTick, refreshGitBranch])

  useEffect(() => {
    const tickChanged = prevTickRef.current !== statusRefreshTick
    prevTickRef.current = statusRefreshTick
    if (hostReady && engine) void refreshQuota(engine, modelKey || undefined, tickChanged, execHostId)
  }, [execHostId, hostReady, engine, modelKey, statusRefreshTick, refreshQuota])

  const segments = resolveStatuslineSegments(quotaSnapshot, modelKey)
  const hasResetTimer = segments.some((seg) => seg.kind === 'quota' && Boolean(seg.resetTime))

  useEffect(() => {
    if (!hasResetTimer) return
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [hasResetTimer])

  const contextSummary = useMemo(() => {
    if (rawContextUsage && engine) {
      try {
        const [uEngine, _uRoute, uHostId, uCwd] = JSON.parse(rawContextUsage.sessionScope) as [string, string, string, string]
        if (uEngine === engine && uHostId === execHostId && isSameNormalizedCwd(uCwd, trimmedCwd)) {
          const live = summarizeContextUsage(rawContextUsage)
          if (live) return live
        }
      } catch {
        // fall through to history estimate
      }
    }
    if (!engine || !messages?.length) return null
    let totalTokens = 0
    for (const m of messages) {
      if (m.text) totalTokens += estimateTextTokens(m.text)
      if (m.tools?.length) {
        for (const t of m.tools) {
          if (t.target) totalTokens += estimateTextTokens(t.target)
          if (t.output) totalTokens += estimateTextTokens(t.output)
        }
      }
    }
    if (totalTokens <= 0) return null
    const configuredWindow = engineModels?.find(
      (m) => m.id === modelKey || m.modelId === modelKey,
    )?.contextWindow
    return summarizeContextUsage({
      sessionScope: buildContextSessionScope({ engine, hostId: execHostId, cwd: trimmedCwd }),
      contextTokens: totalTokens,
      contextWindow: configuredWindow ?? inferModelContextWindow(engine, modelKey || undefined),
      source: 'estimated',
      updatedAt: 0,
    })
  }, [rawContextUsage, engine, execHostId, trimmedCwd, messages, modelKey, engineModels])

  const branchName = hostReady && branchInfo?.isGitRepo ? branchInfo.branch : undefined
  const hasSegments = segments.length > 0 || Boolean(contextSummary)

  const showGroupDirectory = Boolean(groupDirectoryLabel && trimmedCwd)
  if (!directory && !showGroupDirectory && !branchName && !hasSegments) {
    return null
  }

  return (
    <div className={`composer-status-bar ${compact ? 'is-compact' : ''}`} aria-label="会话状态信息">
      {(directory || showGroupDirectory || branchName) && (
        <div className="composer-status-left">
          {showGroupDirectory && (
            <Tooltip content={branchInfo?.directoryError || branchInfo?.refreshError || `${groupDirectoryLabel}：${trimmedCwd}`}>
              <span className="composer-status-branch composer-status-workspace">
                <Folder size={11} /> <span>{branchInfo?.directoryError ? '⚠ 目录不可用' : directoryName(trimmedCwd)}</span>
              </span>
            </Tooltip>
          )}
          {/* Both menus reset on directory changes, but their sibling keys must stay distinct. */}
          {directory && onSelectWorktree && (
            <GitWorkspacePopover
              key={`worktree:${branchKey}`}
              directory={directory}
              directoryError={branchInfo?.directoryError}
              refreshError={branchInfo?.refreshError}
              cwd={trimmedCwd}
              execHostId={execHostId}
              hostReady={hostReady}
              onSelectWorktree={onSelectWorktree}
            />
          )}
          {branchName && <GitBranchSwitcher
            key={`branch:${branchKey}`}
            branchName={branchName}
            cwd={trimmedCwd}
            execHostId={execHostId}
            hostReady={hostReady}
            onBranchChanged={onBranchChanged}
          />}
        </div>
      )}
      {hasSegments && (
        <div className="composer-status-quota">
          {contextSummary && (
            <Tooltip
              content={[
                contextSummary.tooltip,
                autoCompact.enabled
                  ? `自动压缩：已开启（≥${autoCompact.thresholdPct}% 发送前触发）`
                  : '自动压缩：已关闭',
                onCompactContext
                  ? compactingContext
                    ? '正在压缩上下文…'
                    : '点击可手动压缩上下文'
                  : null,
              ]
                .filter(Boolean)
                .join('\n\n')}
            >
              {onCompactContext ? (
                <button
                  type="button"
                  className={`composer-quota-seg composer-ctx-seg is-clickable ${compactingContext ? 'is-compacting' : ''}`}
                  aria-label={`上下文占用 ${contextSummary.label}，点击手动压缩上下文`}
                  disabled={compactingContext}
                  onClick={onCompactContext}
                >
                  <span className="composer-quota-label">{compactingContext ? '压缩中…' : 'Ctx'}</span>
                  <MiniRingPie
                    pct={contextSummary.pct !== null ? contextSummary.pct : 18}
                    tone={contextSummary.tone}
                    minVisiblePct={8}
                  />
                  {!compactingContext && contextSummary.tone !== 'ok' && (
                    <span className={`composer-quota-pct tone-${contextSummary.tone}`}>{contextSummary.shortLabel}</span>
                  )}
                </button>
              ) : (
                <span className="composer-quota-seg composer-ctx-seg" aria-label={`上下文占用 ${contextSummary.label}`}>
                  <span className="composer-quota-label">Ctx</span>
                  <MiniRingPie
                    pct={contextSummary.pct !== null ? contextSummary.pct : 18}
                    tone={contextSummary.tone}
                    minVisiblePct={8}
                  />
                  {contextSummary.tone !== 'ok' && (
                    <span className={`composer-quota-pct tone-${contextSummary.tone}`}>{contextSummary.shortLabel}</span>
                  )}
                </span>
              )}
            </Tooltip>
          )}
          {contextSummary && segments.length > 0 && (
            <span className="composer-status-sep" aria-hidden="true" />
          )}
          {segments.map((seg, idx) => (
            <Fragment key={seg.id}>
              {idx > 0 && <span className="composer-status-sep" aria-hidden="true" />}
              <StatusSegmentView segment={seg} nowMs={nowMs} />
            </Fragment>
          ))}
        </div>
      )}
    </div>
  )
})
