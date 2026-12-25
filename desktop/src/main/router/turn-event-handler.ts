import { classifyAdapterError } from '../../shared/adapter-diagnostics'
import type { AgentEvent, ScopedAgentEvent } from '../../shared/events'
import { buildApprovalCardFromEvent } from '../../shared/interactions'
import type {
  ApprovalCard,
  HostConfig,
  SessionContextUsage,
  ToolCallItem,
} from '../../shared/types'
import type { BotFileStore } from '../storage/file-store'
import type { HostStore } from '../storage/host-store'
import { encodeExternalSessionId } from './external-session'
import { applyBotMemoryProtocolTags } from './memory-protocol'
import type { MemoryWriteScope } from './memory-write-scope'

export interface ActiveRunTracker {
  host: HostConfig
  sessionKey: string
  messageId: string
  text: string
  tools: ToolCallItem[]
  failed?: boolean
  sessionReady?: boolean
  injectedHandoffScope?: string
  approval?: ApprovalCard
  cleanupHostHandles?: () => Promise<void>
  abortController: AbortController
  stopAdapter?: () => Promise<void>
  forceEndTurn?: () => void
  /** turn_end 已处理；之后到达的游离事件（如 CLI 后台重试）一律丢弃 */
  ended?: boolean
}

export interface PendingApprovalRecord {
  sessionKey: string
  engineId: string
  requestId: string
  card: ApprovalCard
}

export interface TurnEventHandlerContext {
  storageHost: HostConfig
  execHost: HostConfig
  projectId?: string
  conversationId: string
  tabId?: string
  botId: string
  assistantWriteScope?: MemoryWriteScope
  engineId: string
  routeKey?: string
  cwd: string
  sessionKey: string
  assistantMessageId: string
  tracker: ActiveRunTracker
  hostStore: HostStore
  fileStore: BotFileStore
  emitScoped: (ev: ScopedAgentEvent) => void
  onContextUsage: (sessionKey: string, usage: SessionContextUsage) => void
  onBotDocSynced?: (ev: { hostId: string; botId: string; kind: 'soul' | 'memory'; content: string }) => void
  onProjectMemorySynced?: (ev: { hostId: string; projectId: string; content: string }) => void
  pullRemoteBotSkills?: (execHostId: string, storageHostId: string, botId: string) => Promise<void>
  activeRuns: Map<string, ActiveRunTracker>
  pendingApprovals: Map<string, PendingApprovalRecord>
  directHandoffInjected: Map<string, string>
}

export function createTurnEventHandler(ctx: TurnEventHandlerContext): (event: AgentEvent) => void {
  const {
    storageHost,
    execHost,
    projectId,
    conversationId,
    tabId,
    botId,
    assistantWriteScope,
    engineId,
    routeKey,
    cwd,
    sessionKey,
    assistantMessageId,
    tracker,
    hostStore,
    fileStore,
    emitScoped,
    onContextUsage,
    onBotDocSynced,
    onProjectMemorySynced,
    pullRemoteBotSkills,
    activeRuns,
    pendingApprovals,
    directHandoffInjected,
  } = ctx
  const { signal } = tracker.abortController

  return (event: AgentEvent) => {
    if (tracker.ended) return
    if (signal.aborted && event.type !== 'turn_end' && event.type !== 'interaction_cancelled') return
    if (event.type === 'turn_end') tracker.ended = true
    let emittedEvent = event
    switch (event.type) {
      case 'session_ready': {
        const encodedSessionId = encodeExternalSessionId(engineId, execHost.id, event.externalSessionId, routeKey)
        if (tabId && encodedSessionId) {
          tracker.sessionReady = true
          void hostStore.updateTabSessionId(storageHost, tabId, encodedSessionId, cwd)
        }
        if (encodedSessionId) {
          emittedEvent = { ...event, externalSessionId: encodedSessionId }
        }
        break
      }
      case 'context_usage': {
        onContextUsage(sessionKey, event.usage)
        break
      }
      case 'text_delta':
        tracker.text += event.delta
        break
      case 'tool_start':
        tracker.tools.push({
          id: event.toolId,
          name: event.name,
          target: event.target,
          status: 'running',
          output: '',
        })
        break
      case 'tool_update': {
        const item = tracker.tools.find((t) => t.id === event.toolId)
        if (item) item.output = event.output
        break
      }
      case 'tool_end': {
        const item = tracker.tools.find((t) => t.id === event.toolId)
        if (item) {
          item.status = event.ok === false ? 'error' : 'done'
          item.output = event.output
        }
        break
      }
      case 'interaction_request': {
        const card = buildApprovalCardFromEvent(event, cwd)
        tracker.approval = card
        pendingApprovals.set(assistantMessageId, {
          sessionKey,
          engineId,
          requestId: event.requestId,
          card,
        })
        void hostStore.updateAssistantMessage(storageHost, assistantMessageId, {
          text: tracker.text,
          tools: tracker.tools,
          approval: card,
        })
        break
      }
      case 'interaction_cancelled': {
        const pending = pendingApprovals.get(assistantMessageId)
        if (pending && pending.requestId === event.requestId) {
          pendingApprovals.delete(assistantMessageId)
        }
        if (tracker.approval && tracker.approval.id === event.requestId && tracker.approval.status === 'pending') {
          tracker.approval = { ...tracker.approval, status: 'cancelled' }
          void hostStore.updateAssistantMessage(storageHost, assistantMessageId, {
            text: tracker.text,
            tools: tracker.tools,
            approval: tracker.approval,
          })
        }
        break
      }
      case 'status_notice': {
        // 重试、截断等提示归入执行过程，不写进回复正文
        const noticeText = event.text.trim()
        if (!noticeText) break
        const lastNotice = tracker.tools[tracker.tools.length - 1]
        if (lastNotice?.status === 'notice' && lastNotice.target === noticeText) break
        const toolId = `notice-${tracker.tools.length + 1}-${Date.now()}`
        const target = noticeText.split('\n')[0].slice(0, 120)
        tracker.tools.push({ id: toolId, name: '提示', target, status: 'notice', output: noticeText })
        emitScoped({
          hostId: storageHost.id,
          conversationId,
          tabId,
          botId,
          messageId: assistantMessageId,
          sessionKey,
          event: { type: 'tool_start', runId: event.runId ?? '', toolId, name: '提示', target },
        })
        emittedEvent = {
          type: 'tool_end',
          runId: event.runId ?? '',
          toolId,
          output: noticeText,
          ok: true,
          status: 'notice',
        }
        break
      }
      case 'error': {
        const classified = classifyAdapterError(event.message, event.code)
        const errorLabel = event.label ?? classified.label
        const errorHint = event.hint ?? classified.hint
        const suggestedAction = event.suggestedAction ?? classified.suggestedAction
        // 仅「取消 / 终止」类错误写入回复正文，其余错误记录为步骤，避免污染回复内容
        if (
          classified.code !== 'cancelled' &&
          !/取消|终止|中断|退出|cancel|abort|terminat|interrupt/i.test(event.message)
        ) {
          const toolId = `error-${tracker.tools.length + 1}-${Date.now()}`
          const firstLine = event.message.split('\n')[0].slice(0, 110)
          const target = `[${errorLabel}] ${firstLine}`
          tracker.tools.push({
            id: toolId,
            name: '错误',
            target,
            status: 'error',
            output: event.message,
            errorCode: classified.code,
            errorHint,
            suggestedAction,
          })
          emitScoped({
            hostId: storageHost.id,
            conversationId,
            tabId,
            botId,
            messageId: assistantMessageId,
            sessionKey,
            event: { type: 'tool_start', runId: event.runId ?? '', toolId, name: '错误', target },
          })
          emittedEvent = {
            type: 'tool_end',
            runId: event.runId ?? '',
            toolId,
            output: event.message,
            ok: false,
            errorCode: classified.code,
            errorHint,
            suggestedAction,
          }
          break
        }
        tracker.failed = true
        const formatted = `⚠️ [${errorLabel}] ${event.message}`
        if (!tracker.text.trim()) {
          tracker.text = formatted
        } else if (!tracker.text.includes(event.message)) {
          tracker.text += `\n\n${formatted}`
        }
        emittedEvent = {
          ...event,
          code: classified.code,
          label: errorLabel,
          hint: errorHint,
          retryable: event.retryable ?? classified.retryable,
          suggestedAction,
        }
        break
      }
      case 'turn_end': {
        const isAborted = Boolean(signal.aborted || event.aborted)
        if (isAborted) event.aborted = true
        if (isAborted || !tracker.text.trim()) tracker.failed = true
        const finalText = applyBotMemoryProtocolTags(tracker.text, {
          storageHostId: storageHost.id,
          projectId,
          botId,
          assistantWriteScope,
          fileStore,
          onBotDocSynced,
          onProjectMemorySynced,
        })
        pendingApprovals.delete(assistantMessageId)
        if (tracker.approval && tracker.approval.status === 'pending') {
          tracker.approval = { ...tracker.approval, status: 'cancelled' }
        }
        event.failed = Boolean(tracker.failed)
        event.finalText =
          finalText.trim() ||
          (isAborted
            ? '已取消本次回复'
            : '⚠️ 模型未返回文本输出（请检查该 Bot 的模型配置、API 凭据或网络代理设置）')
        void hostStore.updateAssistantMessage(storageHost, assistantMessageId, {
          text: event.finalText,
          failed: Boolean(tracker.failed),
          tools: tracker.tools.length ? tracker.tools : undefined,
          approval: tracker.approval,
        })
        if (execHost.kind === 'remote' && pullRemoteBotSkills) {
          void pullRemoteBotSkills(execHost.id, storageHost.id, botId).catch(() => {
            // Non-fatal: skills will still be pulled when opening/refreshing the Skills dialog
          })
        }
        if (tracker.cleanupHostHandles) {
          const cleanup = tracker.cleanupHostHandles
          tracker.cleanupHostHandles = undefined
          void cleanup().catch(() => {})
        }
        if (
          tabId &&
          tracker.failed &&
          !tracker.sessionReady &&
          tracker.injectedHandoffScope &&
          directHandoffInjected.get(tabId) === tracker.injectedHandoffScope
        ) {
          directHandoffInjected.delete(tabId)
        }
        if (activeRuns.get(sessionKey) === tracker) activeRuns.delete(sessionKey)
        break
      }
      default:
        break
    }

    emitScoped({
      hostId: storageHost.id,
      conversationId,
      tabId,
      botId,
      messageId: assistantMessageId,
      sessionKey,
      event: emittedEvent,
    })
  }
}
