import { buildContextSessionScope, formatTokenCount } from '../../shared/context-usage'
import type { AgentEvent } from '../../shared/events'
import {
  DEFAULT_AUTO_COMPACT_CONFIG,
  type AutoCompactConfig,
  type HostConfig,
  type SessionContextUsage,
  type ThinkingLevel,
  type ToolPermissionPolicy,
} from '../../shared/types'
import type { BaseAgentAdapter } from '../adapters/base-adapter'
import type { HostStore } from '../storage/host-store'
import { encodeExternalSessionId } from './external-session'

export interface AutoCompactTurnParams {
  adapter: BaseAgentAdapter
  storageHost: HostConfig
  execHost: HostConfig
  tabId?: string
  botId: string
  engineId: string
  routeKey?: string
  model?: string
  thinkingLevel?: ThinkingLevel
  cwd: string
  systemPrompt: string
  wikiIndexPaths?: string[]
  externalSessionId?: string
  sessionDir: string
  skillsDir?: string
  toolPolicy?: ToolPermissionPolicy
  guardExtensionPath?: string
  sessionKey: string
  assistantMessageId: string
  signal: AbortSignal
  onEvent: (event: AgentEvent) => void
}

export class AutoCompactCoordinator {
  private readonly lastContextUsage = new Map<string, SessionContextUsage>()
  private readonly lastAutoCompacted = new Map<
    string,
    { scope: string; tokensAtCompact: number; tokensAfter?: number }
  >()

  constructor(
    private readonly hostStore: HostStore,
    private readonly getAutoCompactConfig?: () => AutoCompactConfig,
  ) {}

  recordContextUsage(sessionKey: string, usage: SessionContextUsage): void {
    this.lastContextUsage.set(sessionKey, usage)
  }

  async maybeCompactBeforeSend(params: AutoCompactTurnParams): Promise<void> {
    const {
      adapter,
      storageHost,
      execHost,
      tabId,
      botId,
      engineId,
      routeKey,
      model,
      thinkingLevel,
      cwd,
      systemPrompt,
      wikiIndexPaths,
      externalSessionId,
      sessionDir,
      skillsDir,
      toolPolicy,
      guardExtensionPath,
      sessionKey,
      assistantMessageId,
      signal,
      onEvent,
    } = params

    const autoCompactCfg = this.getAutoCompactConfig?.() ?? DEFAULT_AUTO_COMPACT_CONFIG
    if (!autoCompactCfg.enabled || typeof adapter.canCompact !== 'function' || !adapter.canCompact()) return

    const currentScope = buildContextSessionScope({
      engine: engineId,
      routeKey: routeKey ?? '',
      hostId: execHost.id,
      cwd,
    })
    const usage =
      (typeof adapter.getSessionContextUsage === 'function'
        ? adapter.getSessionContextUsage(sessionKey)
        : undefined) ?? this.lastContextUsage.get(sessionKey)
    const hasCompactableSession =
      (typeof adapter.hasAliveSession === 'function' && adapter.hasAliveSession(sessionKey)) ||
      Boolean(externalSessionId)
    if (
      !hasCompactableSession ||
      !usage ||
      usage.sessionScope !== currentScope ||
      typeof usage.contextWindow !== 'number' ||
      usage.contextWindow <= 0 ||
      usage.contextTokens <= 0
    ) {
      return
    }

    const pct = (usage.contextTokens / usage.contextWindow) * 100
    const prevCompact = this.lastAutoCompacted.get(sessionKey)
    const alreadyCompactedAtOrAbove =
      prevCompact &&
      prevCompact.scope === currentScope &&
      usage.contextTokens <= (prevCompact.tokensAfter ?? prevCompact.tokensAtCompact)
    if (pct < autoCompactCfg.thresholdPct || alreadyCompactedAtOrAbove) return

    onEvent({
      type: 'status_notice',
      runId: assistantMessageId,
      text: `上下文已达 ${Math.round(pct)}%（阈值 ${autoCompactCfg.thresholdPct}%），正在发送前自动压缩上下文…`,
    })

    try {
      const compactRes = await adapter.compactSession(
        {
          sessionKey,
          host: execHost,
          botId,
          cwd,
          model,
          routeKey,
          thinkingLevel,
          systemPrompt,
          wikiIndexPaths,
          externalSessionId,
          sessionDir,
          skillsDir,
          toolPolicy,
          guardExtensionPath,
          signal,
        },
        (compactEvent) => {
          if (compactEvent.type === 'context_usage') {
            this.lastContextUsage.set(sessionKey, compactEvent.usage)
            onEvent(compactEvent)
          } else if (compactEvent.type === 'session_ready' && compactEvent.externalSessionId) {
            const encoded = encodeExternalSessionId(engineId, execHost.id, compactEvent.externalSessionId, routeKey)
            if (tabId && encoded) {
              void this.hostStore.updateTabSessionId(storageHost, tabId, encoded, cwd).catch(() => {})
            }
          }
        },
      )
      if (signal.aborted) return
      const latestAfter =
        compactRes.tokensAfter ??
        adapter.getSessionContextUsage(sessionKey)?.contextTokens ??
        this.lastContextUsage.get(sessionKey)?.contextTokens
      this.lastAutoCompacted.set(sessionKey, {
        scope: currentScope,
        tokensAtCompact: usage.contextTokens,
        tokensAfter: compactRes.ok ? latestAfter : usage.contextTokens,
      })
      if (compactRes.ok) {
        const beforeTok = compactRes.tokensBefore ?? usage.contextTokens
        const summaryText =
          beforeTok && latestAfter && latestAfter < beforeTok
            ? `自动压缩完成（${formatTokenCount(beforeTok)} → ${formatTokenCount(latestAfter)} tokens），正在继续发送…`
            : '自动压缩完成，正在继续发送…'
        onEvent({ type: 'status_notice', runId: assistantMessageId, text: summaryText })
      } else {
        onEvent({
          type: 'status_notice',
          runId: assistantMessageId,
          text: `自动压缩未完成（${compactRes.message}），将继续发送当前消息`,
        })
      }
    } catch (compactErr) {
      if (signal.aborted) return
      this.lastAutoCompacted.set(sessionKey, {
        scope: currentScope,
        tokensAtCompact: usage.contextTokens,
        tokensAfter: usage.contextTokens,
      })
      const reason = compactErr instanceof Error ? compactErr.message : String(compactErr)
      onEvent({
        type: 'status_notice',
        runId: assistantMessageId,
        text: `自动压缩异常（${reason}），将继续发送当前消息`,
      })
    }
  }
}
