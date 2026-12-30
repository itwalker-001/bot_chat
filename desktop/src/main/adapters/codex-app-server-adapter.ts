import fs from 'fs'
import path from 'path'
import { encodeOfficialModelId, encodeRelayModelId, OFFICIAL_PROFILE_ID, resolveEffectiveModelRoute } from '../../shared/cli-relay'
import type { EngineQuotaSnapshot } from '../../shared/composer-status'
import type { AdapterCapabilities, ModelOption } from '../../shared/events'
import type { HostConfig } from '../../shared/types'
import type { SshPool } from '../runtime/ssh-pool'
import type { CliRelayStore } from '../storage/cli-relay-store'
import type { InteractionQuestion, ToolPermissionPolicy } from '../../shared/types'
import { expandTilde, resolveExecutable } from '../runtime/path-resolver'
import { CodexBaseAdapter } from './codex-base'
import {
  getAdapterClientVersion,
  needsRemoteHomeExpansion,
  resolveLocalSessionCwd,
  resolveSessionCwd,
  wrapPromptForPlanMode,
} from './adapter-utils'
import {
  SessionNotReadyError,
  type AdapterCompactInput,
  type AdapterCompactResult,
  type AdapterSendInput,
  type InteractionReply,
  type ManagedSession,
} from './base-adapter'
import type { SpawnSpec } from './transport'

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer?: NodeJS.Timeout }
type PendingCompact = {
  resolve: (result: AdapterCompactResult) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}
type Prompt = { id: string | number; runId: string; method: string; questions?: InteractionQuestion[]; availableDecisions?: string[] }
type State = {
  nextId: number
  threadId: string
  pending: Map<string, Pending>
  prompts: Map<string, Prompt>
  started: Set<string>
  textItems: Set<string>
  systemInjected: boolean
  policy: ToolPermissionPolicy | undefined
  turnId?: string
  pendingCompact?: PendingCompact
}

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const str = (value: unknown): string => typeof value === 'string' ? value : ''

/** Interactive Codex CLI protocol (`codex app-server` over JSONL JSON-RPC). */
export class CodexAppServerAdapter extends CodexBaseAdapter {
  private states = new WeakMap<ManagedSession, State>()

  constructor(sshPool?: SshPool, private readonly cliRelayStore?: CliRelayStore) {
    super(sshPool)
  }

  override getSessionRouteKey(hostId: string, model?: string): string {
    if (!this.cliRelayStore) return ''
    const cfg = this.cliRelayStore.getResolvedConfig(hostId, 'codex')
    try {
      return resolveEffectiveModelRoute(
        model, cfg.activeProfileId,
        cfg.relays.filter((r) => r.enabled).map((r) => r.id), cfg.officialEnabled,
        cfg.relays.filter((r) => !r.enabled).map((r) => r.id),
      ).routeKey
    } catch {
      return 'invalid'
    }
  }

  override async listModels(host: HostConfig): Promise<ModelOption[]> {
    const official = await super.listModels(host)
    if (!this.cliRelayStore) return official
    const cfg = this.cliRelayStore.getResolvedConfig(host.id, 'codex')
    const officialModels = cfg.officialEnabled && (cfg.coexistInModelPicker || cfg.activeProfileId === OFFICIAL_PROFILE_ID)
      ? official.map((m) => ({ ...m, id: encodeOfficialModelId(m.modelId), provider: '官方' })) : []
    const relayModels = (relay: (typeof cfg.relays)[number]): ModelOption[] =>
      relay.models.map((id) => {
        const meta = relay.modelMeta?.[id]
        return {
          id: encodeRelayModelId(relay.id, id),
          provider: relay.name,
          modelId: id,
          label: meta?.name || id,
          reasoning: true,
          supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
          ...(meta?.contextWindow ? { contextWindow: meta.contextWindow } : {}),
        }
      })
    const enabled = cfg.relays.filter((r) => r.enabled)
    if (!cfg.coexistInModelPicker) {
      const selected = enabled.find((r) => r.id === cfg.activeProfileId)
      return selected ? relayModels(selected) : officialModels
    }
    const active = enabled.find((r) => r.id === cfg.activeProfileId)
    return [...(active ? relayModels(active) : officialModels),
      ...(active ? officialModels : []),
      ...enabled.filter((r) => r.id !== active?.id).flatMap(relayModels)]
  }

  override async getQuotaUsage(host: HostConfig, model?: string, force = false): Promise<EngineQuotaSnapshot> {
    return this.queryCliRelayBalance(this.cliRelayStore, 'codex', host, model, force)
  }

  override getCapabilities(): AdapterCapabilities {
    return { ...super.getCapabilities(), toolApproval: true }
  }

  protected override resolveConfiguredModelContextWindow(hostId: string, model?: string): number | undefined {
    return this.cliRelayStore?.resolveConfiguredContextWindow(hostId, 'codex', model)
  }

  protected override async buildSpawnSpec(input: AdapterSendInput): Promise<SpawnSpec> {
    if (input.toolPolicy?.denyTools.length) {
      throw new Error('Codex app-server 暂不支持按工具禁用（denyTools），请调整工具策略后重试')
    }
    const args = ['app-server']
    if (input.readOnlyQuestion) args.push('-c', 'mcp_servers={}')
    const env: Record<string, string> = {}
    if (this.cliRelayStore) {
      const cfg = this.cliRelayStore.getResolvedConfig(input.host.id, 'codex')
      const route = resolveEffectiveModelRoute(
        input.model, cfg.activeProfileId,
        cfg.relays.filter((r) => r.enabled).map((r) => r.id), cfg.officialEnabled,
        cfg.relays.filter((r) => !r.enabled).map((r) => r.id),
      )
      // Process-level overrides only; do not mutate host Codex config or authentication files.
      args.push('-c', `model_provider=${JSON.stringify(route.mode === 'official' ? 'openai' : 'botchat_relay')}`)
      if (route.mode === 'relay') {
        const relay = cfg.relays.find((r) => r.id === route.relayId)
        if (!relay?.secret) throw new Error('Codex 中转站不存在或未配置 API Key')
        args.push('-c', `model_providers.botchat_relay.name=${JSON.stringify(relay.name)}`)
        args.push('-c', `model_providers.botchat_relay.base_url=${JSON.stringify(relay.baseUrl)}`)
        args.push('-c', 'model_providers.botchat_relay.env_key="BOTCHAT_CODEX_RELAY_KEY"')
        args.push('-c', 'model_providers.botchat_relay.wire_api="responses"')
        env.BOTCHAT_CODEX_RELAY_KEY = relay.secret
      }
    }
    if (input.host.kind === 'remote') return { command: 'codex', args, cwd: input.cwd || '~', env }
    const bin = resolveExecutable('codex')
    if (!bin) throw new Error('未找到 codex 可执行文件，请先安装 OpenAI Codex CLI')
    const cwd = expandTilde(input.cwd || '~')
    return { command: bin, args, cwd, env }
  }

  private state(session: ManagedSession): State {
    const state = this.states.get(session)
    if (!state) throw new SessionNotReadyError('Codex app-server 会话已关闭')
    return state
  }

  private request(session: ManagedSession, method: string, params: Record<string, unknown>, timeout = 30_000): Promise<unknown> {
    const state = this.state(session)
    const id = state.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        state.pending.delete(String(id))
        reject(new Error(`Codex app-server ${method} 超时`))
      }, timeout)
      state.pending.set(String(id), { resolve, reject, timer })
      try {
        session.transport.writeLine(JSON.stringify({ id, method, params }))
      } catch (err) {
        clearTimeout(timer)
        state.pending.delete(String(id))
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  private cancelPendingPrompts(session: ManagedSession, state: State, sendWireCancel: boolean): void {
    if (state.prompts.size === 0) return
    for (const [requestId, prompt] of state.prompts) {
      if (sendWireCancel && session.transport?.isAlive()) {
        try {
          if (prompt.method === 'item/tool/requestUserInput') {
            session.transport.writeLine(JSON.stringify({ id: prompt.id, error: { code: -32001, message: 'User cancelled' } }))
          } else {
            const decision =
              !prompt.availableDecisions?.length || prompt.availableDecisions.includes('cancel')
                ? 'cancel'
                : prompt.availableDecisions.includes('decline')
                  ? 'decline'
                  : undefined
            if (decision) {
              session.transport.writeLine(JSON.stringify({ id: prompt.id, result: { decision } }))
            } else {
              session.transport.writeLine(JSON.stringify({ id: prompt.id, error: { code: -32001, message: 'User cancelled' } }))
            }
          }
        } catch {
          // Ignore write errors during cancellation
        }
      }
      session.emit({ type: 'interaction_cancelled', runId: prompt.runId, requestId })
    }
    state.prompts.clear()
  }

  private closeState(session: ManagedSession, reason = 'Codex app-server 已退出'): void {
    const state = this.states.get(session)
    if (!state) return
    this.states.delete(session)
    this.cancelPendingPrompts(session, state, false)
    for (const pending of state.pending.values()) {
      if (pending.timer) clearTimeout(pending.timer)
      pending.reject(new Error(reason))
    }
    state.pending.clear()
    if (state.pendingCompact) {
      clearTimeout(state.pendingCompact.timer)
      const pc = state.pendingCompact
      state.pendingCompact = undefined
      pc.reject(new Error(reason))
    }
  }

  protected override isSessionReady(session: ManagedSession): boolean {
    return Boolean(this.states.get(session)?.threadId)
  }

  protected override onSessionDisposed(session: ManagedSession, reason: string): void {
    this.closeState(session, reason || 'Codex app-server 已退出')
  }

  protected override async onSessionStarted(session: ManagedSession, input: AdapterSendInput): Promise<void> {
    const state: State = {
      nextId: 1,
      threadId: '',
      pending: new Map(),
      prompts: new Map(),
      started: new Set(),
      textItems: new Set(),
      systemInjected: false,
      policy: input.toolPolicy,
    }
    this.states.set(session, state)
    session.transport.onExit(() => this.closeState(session, 'Codex app-server 已退出'))
    const effectiveModel = this.resolveRawModel(input)
    try {
      await this.request(session, 'initialize', {
        clientInfo: { name: 'bot_chat', title: 'BotChat', version: getAdapterClientVersion() },
        capabilities: { experimentalApi: true },
      }, 15_000)
      session.transport.writeLine(JSON.stringify({ method: 'initialized' }))
      const cwd = needsRemoteHomeExpansion(input.host, input.cwd)
        ? await resolveSessionCwd(input.host, input.cwd, this.sshPool, { requireConnected: false })
        : input.host.kind === 'local'
          ? resolveLocalSessionCwd(input.cwd)
          : input.cwd || '~'
      const unrestricted = !input.readOnlyQuestion && input.toolPolicy?.mode === 'allow-all'
      const settings = {
        cwd,
        approvalPolicy: unrestricted || input.readOnlyQuestion ? 'never' : 'on-request',
        approvalsReviewer: unrestricted || input.readOnlyQuestion ? undefined : 'user',
        sandbox: unrestricted ? 'danger-full-access' : 'read-only',
        ...(input.readOnlyQuestion ? { ephemeral: true } : {}),
      }
      const rawExternalId = input.externalSessionId?.trim()
      const resumeThreadId =
        rawExternalId && !/[\\/]/.test(rawExternalId) && !rawExternalId.endsWith('.jsonl')
          ? rawExternalId
          : undefined
      let result: Record<string, unknown>
      if (resumeThreadId) {
        // A missing saved thread must not silently attach this chat to a different thread.
        try {
          result = record(await this.request(session, 'thread/resume', {
            threadId: resumeThreadId, ...settings,
          }, 30_000))
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err)
          throw new Error(`Codex 会话恢复失败 (${detail})，请新建会话后重试`)
        }
      } else {
        result = record(await this.request(session, 'thread/start', {
          ...settings, threadSource: 'user', ...(effectiveModel ? { model: effectiveModel } : {}),
          ...(input.systemPrompt?.trim() ? { developerInstructions: input.systemPrompt.trim() } : {}),
        }, 30_000))
      }
      const threadId = str(record(result.thread).id) || str(result.threadId)
      if (!threadId || (resumeThreadId && threadId !== resumeThreadId)) {
        throw new Error('Codex app-server 返回的 threadId 无效或与当前会话不符')
      }
      state.threadId = threadId
      state.systemInjected = Boolean(input.systemPrompt?.trim()) && !resumeThreadId
      session.externalSessionId = threadId
      session.emit({ type: 'session_ready', externalSessionId: threadId })
    } catch (err) {
      this.closeState(session, 'Codex 会话初始化失败')
      session.transport.kill('SIGTERM')
      throw err
    }
  }

  private resolveRawModel(input: AdapterSendInput): string {
    if (!this.cliRelayStore) return input.model?.trim() ?? ''
    const cfg = this.cliRelayStore.getResolvedConfig(input.host.id, 'codex')
    return resolveEffectiveModelRoute(
      input.model, cfg.activeProfileId,
      cfg.relays.filter((r) => r.enabled).map((r) => r.id), cfg.officialEnabled,
      cfg.relays.filter((r) => !r.enabled).map((r) => r.id),
    ).rawModelId
  }

  protected override supportsDynamicPlanMode(): boolean {
    return true
  }

  protected override async dispatchPrompt(session: ManagedSession, input: AdapterSendInput, runId: string): Promise<void> {
    const state = this.state(session)
    if (!state.threadId) {
      throw new SessionNotReadyError('Codex 会话尚未就绪')
    }
    const effectiveModel = this.resolveRawModel(input)
    state.started.clear()
    state.textItems.clear()
    const rawPrompt = input.planMode ? wrapPromptForPlanMode(input.promptText) : input.promptText
    const text = !state.systemInjected && input.systemPrompt?.trim()
      ? `<system_context>\n${input.systemPrompt.trim()}\n</system_context>\n\n${rawPrompt}` : rawPrompt
    state.systemInjected = true
    const blocks: Array<Record<string, unknown>> = [{ type: 'text', text }]
    for (const att of input.attachments ?? []) {
      if (att.kind !== 'image') continue
      if (input.host.kind === 'local' && att.path && fs.existsSync(att.path)) {
        blocks.push({ type: 'localImage', path: att.path })
      } else if (input.host.kind === 'remote' && att.remotePath) {
        blocks.push({ type: 'localImage', path: att.remotePath })
      }
    }
    session.emit({ type: 'turn_start', runId })
    const readOnlyTurn = Boolean(input.readOnlyQuestion || input.planMode)
    const unrestricted = !readOnlyTurn && input.toolPolicy?.mode === 'allow-all'
    try {
      const response = record(await this.request(session, 'turn/start', {
        threadId: state.threadId, input: blocks,
        ...(effectiveModel ? { model: effectiveModel } : {}),
        ...(input.thinkingLevel ? { effort: input.thinkingLevel } : {}),
        approvalPolicy: unrestricted || readOnlyTurn ? 'never' : 'on-request',
        ...(!unrestricted && !readOnlyTurn ? { approvalsReviewer: 'user' } : {}),
        sandboxPolicy: unrestricted ? { type: 'dangerFullAccess' } : { type: 'readOnly', networkAccess: false },
      }, 30_000))
      if (session.activeRunId === runId) state.turnId = str(record(response.turn).id) || str(response.turnId)
    } catch (err) {
      if (session.activeRunId !== runId) return
      session.emit({ type: 'error', runId, message: err instanceof Error ? err.message : String(err) })
      session.busy = false
      session.activeRunId = null
      session.emit({ type: 'turn_end', runId, failed: true })
    }
  }

  protected override supportsManualCompact(): boolean {
    return true
  }

  protected override async dispatchCompact(
    session: ManagedSession,
    _input: AdapterCompactInput,
  ): Promise<AdapterCompactResult> {
    const state = this.state(session)
    if (!state.threadId) {
      throw new SessionNotReadyError('Codex 会话尚未就绪，无法压缩上下文')
    }
    const compactDone = new Promise<AdapterCompactResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (state.pendingCompact) {
          state.pendingCompact = undefined
          reject(new Error('Codex 上下文压缩超时'))
        }
      }, 120_000)
      state.pendingCompact = { resolve, reject, timer }
    })
    try {
      await this.request(session, 'thread/compact/start', { threadId: state.threadId }, 30_000)
    } catch (err) {
      if (state.pendingCompact) {
        clearTimeout(state.pendingCompact.timer)
        state.pendingCompact = undefined
      }
      throw err
    }
    return compactDone
  }

  protected override async dispatchAbort(session: ManagedSession): Promise<void> {
    const state = this.states.get(session)
    if (state) {
      this.cancelPendingPrompts(session, state, true)
    }
    if (state?.threadId && state.turnId) {
      try { await this.request(session, 'turn/interrupt', { threadId: state.threadId, turnId: state.turnId }, 5000) }
      catch { session.transport.kill('SIGINT') }
    } else session.transport.kill('SIGINT')
  }

  protected override async dispatchInteractionReply(session: ManagedSession, reply: InteractionReply): Promise<void> {
    const state = this.state(session)
    const prompt = state.prompts.get(reply.requestId)
    if (!prompt) return
    let result: Record<string, unknown>
    if (prompt.method === 'item/tool/requestUserInput') {
      if (reply.cancelled) {
        state.prompts.delete(reply.requestId)
        session.transport.writeLine(JSON.stringify({ id: prompt.id, error: { code: -32001, message: 'User cancelled' } }))
        return
      }
      const answers: Record<string, { answers: string[] }> = {}
      for (const q of prompt.questions ?? []) {
        const answer = reply.answers?.find((a) => a.questionId === q.id)
        if (!answer) throw new Error(`缺少问题 ${q.id} 的答案`)
        const choices = answer.optionIds.map((id) => q.options.find((o) => o.id === id)?.label ?? id)
        if (answer.other?.trim()) choices.push(answer.other.trim())
        if (choices.length === 0) throw new Error(`问题 ${q.id} 的答案不能为空`)
        answers[q.id] = { answers: choices }
      }
      result = { answers }
    } else {
      const offered = ['accept', 'acceptForSession', 'decline', 'cancel']
      const decision = reply.cancelled ? 'cancel' : reply.optionId ?? (reply.confirmed ? 'accept' : 'decline')
      if (!offered.includes(decision) || (prompt.availableDecisions?.length && !prompt.availableDecisions.includes(decision))) {
        throw new Error('无效的 Codex 审批决定')
      }
      result = { decision }
    }
    state.prompts.delete(reply.requestId)
    session.transport.writeLine(JSON.stringify({ id: prompt.id, result }))
  }

  protected override handleProtocolLine(session: ManagedSession, line: string): void {
    let msg: Record<string, unknown>
    try { msg = record(JSON.parse(line)) } catch { return }
    const state = this.states.get(session)
    if (!state) return
    if (msg.id !== undefined && !msg.method) {
      const pending = state.pending.get(String(msg.id))
      if (!pending) return
      state.pending.delete(String(msg.id))
      if (pending.timer) clearTimeout(pending.timer)
      if (msg.error) pending.reject(new Error(str(record(msg.error).message) || 'Codex 请求失败'))
      else pending.resolve(msg.result)
      return
    }
    const method = str(msg.method)
    const params = record(msg.params)
    const threadId = str(params.threadId)
    if (method === 'serverRequest/resolved') {
      if (threadId && threadId !== state.threadId) return
      const resolvedId = params.requestId
      if (resolvedId !== undefined && resolvedId !== null) {
        const key = `codex-${String(resolvedId)}`
        const prompt = state.prompts.get(key)
        if (prompt) {
          state.prompts.delete(key)
          session.emit({ type: 'interaction_cancelled', runId: prompt.runId, requestId: key })
        }
      }
      return
    }
    const runId = session.activeRunId
    if (!runId) {
      if (msg.id !== undefined) session.transport.writeLine(JSON.stringify({ id: msg.id, error: { code: -32001, message: 'No active turn' } }))
      return
    }
    if (threadId && threadId !== state.threadId) {
      if (msg.id !== undefined) session.transport.writeLine(JSON.stringify({ id: msg.id, error: { code: -32001, message: 'Wrong thread' } }))
      return
    }
    if (msg.id !== undefined) {
      if (method === 'item/tool/requestUserInput') {
        const questions: InteractionQuestion[] = (Array.isArray(params.questions) ? params.questions : []).map((value) => {
          const q = record(value)
          return { id: str(q.id), header: str(q.header), question: str(q.question),
            options: (Array.isArray(q.options) ? q.options : []).map((option) => {
              const opt = record(option)
              return { id: str(opt.label), label: str(opt.label), description: str(opt.description) || undefined }
            }), allowFreeText: q.isOther === true || !Array.isArray(q.options) || q.options.length === 0,
            multiSelect: false }
        }).filter((q) => q.id && q.question)
        if (!questions.length) {
          session.transport.writeLine(JSON.stringify({ id: msg.id, error: { code: -32602, message: 'Invalid questions' } }))
          return
        }
        const requestId = `codex-${String(msg.id)}`
        state.prompts.set(requestId, { id: msg.id as string | number, runId, method, questions })
        session.emit({ type: 'interaction_request', runId, requestId, kind: 'question', title: 'Codex 需要你选择方案', questions })
        return
      }
      if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
        const requestId = `codex-${String(msg.id)}`
        const available = Array.isArray(params.availableDecisions)
          ? params.availableDecisions.filter((decision): decision is string => typeof decision === 'string') : undefined
        state.prompts.set(requestId, { id: msg.id as string | number, runId, method, availableDecisions: available })
        const options = [
          { id: 'decline', label: '拒绝', intent: 'reject_once' as const },
          { id: 'cancel', label: '停止', intent: 'cancel' as const },
          { id: 'acceptForSession', label: '本会话允许', intent: 'allow_session' as const },
          { id: 'accept', label: '允许本次', intent: 'allow_once' as const },
        ]
        session.emit({ type: 'interaction_request', runId, requestId, kind: 'approval',
          title: method.includes('commandExecution') ? 'Codex 请求执行命令' : 'Codex 请求修改文件',
          detail: str(params.reason), command: str(params.command) || undefined, cwd: str(params.cwd) || undefined,
          options: available?.length ? options.filter((option) => available.includes(option.id)) : options })
        return
      }
      session.transport.writeLine(JSON.stringify({ id: msg.id, error: { code: -32601, message: `Unsupported request: ${method}` } }))
      return
    }
    if (method === 'turn/started') {
      state.turnId = str(record(params.turn).id)
    } else if (method === 'thread/tokenUsage/updated') {
      const tokenUsage = record(params.tokenUsage)
      const last = record(tokenUsage.last)
      const total = record(tokenUsage.total)
      const contextWindow = typeof tokenUsage.modelContextWindow === 'number' ? tokenUsage.modelContextWindow : undefined
      this.reportContextUsageFromRecord(session, Object.keys(last).length ? last : total, contextWindow)
    } else if (method === 'thread/compacted') {
      if (state.pendingCompact) {
        clearTimeout(state.pendingCompact.timer)
        const pc = state.pendingCompact
        state.pendingCompact = undefined
        pc.resolve({ ok: true, message: '上下文压缩完成' })
      } else {
        session.emit({ type: 'status_notice', runId, text: 'Codex 已自动压缩上下文' })
      }
    } else if (method === 'turn/completed') {
      const status = str(record(params.turn).status)
      if (state.pendingCompact) {
        clearTimeout(state.pendingCompact.timer)
        const pc = state.pendingCompact
        state.pendingCompact = undefined
        state.turnId = undefined
        if (status === 'failed' || status === 'interrupted') {
          pc.resolve({ ok: false, message: status === 'interrupted' ? '上下文压缩已中断' : '上下文压缩失败' })
        } else {
          pc.resolve({ ok: true, message: '上下文压缩完成' })
        }
        return
      }
      for (const [id, prompt] of state.prompts) {
        if (prompt.runId === runId) {
          state.prompts.delete(id)
          session.emit({ type: 'interaction_cancelled', runId, requestId: id })
        }
      }
      session.busy = false
      session.activeRunId = null
      state.turnId = undefined
      session.emit({ type: 'turn_end', runId, failed: status === 'failed', aborted: status === 'interrupted' })
    } else if (method === 'item/agentMessage/delta' || method === 'item/reasoning/summaryTextDelta') {
      const delta = str(params.delta)
      if (delta) {
        state.textItems.add(str(params.itemId))
        session.emit(method.includes('reasoning') ? { type: 'thinking_delta', runId, delta } : { type: 'text_delta', runId, delta })
      }
    } else if (method === 'item/started' || method === 'item/completed' || method === 'item/updated') {
      const item = record(params.item)
      const kind = str(item.type)
      const itemId = str(item.id)
      if (kind === 'agentMessage' || kind === 'reasoning') {
        if (method === 'item/completed' && !state.textItems.has(itemId)) {
          const text = str(item.text) || str(item.summary)
          if (text) {
            if (kind !== 'reasoning') state.textItems.add(itemId)
            session.emit(kind === 'reasoning' ? { type: 'thinking_delta', runId, delta: text } : { type: 'text_delta', runId, delta: text })
          }
        }
        return
      }
      if (!itemId || !kind) return
      const toolId = `codex-${itemId}`
      if (!state.started.has(itemId)) {
        state.started.add(itemId)
        session.emit({ type: 'tool_start', runId, toolId, name: kind, target: str(item.command) || str(item.server) || str(item.title) || kind })
      }
      if (method === 'item/completed') {
        const status = str(item.status)
        session.emit({ type: 'tool_end', runId, toolId, output: str(item.aggregatedOutput).slice(0, 800), ok: status !== 'failed' && status !== 'declined' })
      }
    } else if (method === 'error') {
      const errField = params.error
      const errMessage = (typeof errField === 'string' ? errField : str(record(errField).message)) || str(params.message)
      if (params.willRetry === true) {
        session.emit({ type: 'status_notice', runId, text: errMessage ? `请求异常，准备自动重试：${errMessage}` : '请求异常，准备自动重试…' })
      } else if (state.pendingCompact) {
        clearTimeout(state.pendingCompact.timer)
        const pc = state.pendingCompact
        state.pendingCompact = undefined
        pc.resolve({ ok: false, message: errMessage || 'Codex 上下文压缩失败' })
      } else {
        session.emit({ type: 'error', runId, message: errMessage || 'Codex 执行失败' })
      }
    }
  }
}
