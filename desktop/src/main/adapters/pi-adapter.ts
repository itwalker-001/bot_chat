import { execFile } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { promisify } from 'util'
import type { AdapterCapabilities, AdapterHealth, ModelOption } from '../../shared/events'
import type { EngineId, HostConfig } from '../../shared/types'
import { expandTilde, resolveExecutable, resolveLoginShellPath, unwrapWindowsCmdShim } from '../runtime/path-resolver'
import { BaseAgentAdapter, shellQuote, type AdapterSendInput, type InteractionReply, type ManagedSession } from './base-adapter'
import type { SpawnSpec } from './transport'

const execFileAsync = promisify(execFile)

interface PiModelsJson {
  providers?: Record<
    string,
    {
      name?: string
      models?: Array<{
        id?: string
        name?: string
        reasoning?: boolean
      }>
    }
  >
}

function parseProviderModel(modelSpec: string): { provider?: string; modelId: string } {
  const trimmed = modelSpec.trim()
  const idx = trimmed.indexOf(':')
  if (idx > 0) {
    return {
      provider: trimmed.slice(0, idx),
      modelId: trimmed.slice(idx + 1),
    }
  }
  return { modelId: trimmed }
}

function summarizeToolTarget(args: unknown): string {
  if (!args || typeof args !== 'object') return ''
  const record = args as Record<string, unknown>
  for (const key of ['command', 'path', 'file_path', 'filePath', 'pattern', 'query', 'url']) {
    if (typeof record[key] === 'string' && record[key]) {
      return String(record[key]).slice(0, 120)
    }
  }
  try {
    return JSON.stringify(record).slice(0, 100)
  } catch {
    return ''
  }
}

function extractTextResult(result: unknown): string {
  if (typeof result === 'string') return result
  if (!result || typeof result !== 'object') return ''
  const rec = result as Record<string, unknown>
  if (Array.isArray(rec.content)) {
    return rec.content
      .map((part) => (part && typeof part === 'object' && typeof (part as Record<string, unknown>).text === 'string' ? String((part as Record<string, unknown>).text) : ''))
      .filter(Boolean)
      .join('\n')
  }
  if (typeof rec.text === 'string') return rec.text
  if (typeof rec.output === 'string') return rec.output
  try {
    return JSON.stringify(result).slice(0, 400)
  } catch {
    return ''
  }
}

function parseModelsJsonText(raw: string): ModelOption[] {
  const parsed = JSON.parse(raw) as PiModelsJson
  const options: ModelOption[] = []
  const providers = parsed.providers ?? {}
  for (const [providerKey, providerCfg] of Object.entries(providers)) {
    const providerName = providerCfg.name || providerKey
    for (const m of providerCfg.models ?? []) {
      if (!m.id) continue
      options.push({
        id: `${providerKey}:${m.id}`,
        provider: providerName,
        modelId: m.id,
        label: m.name || m.id,
        reasoning: Boolean(m.reasoning),
      })
    }
  }
  return options
}

export class PiAdapter extends BaseAgentAdapter {
  readonly id: EngineId = 'pi'

  getCapabilities(): AdapterCapabilities {
    return {
      streaming: true,
      sessionResume: true,
      terminalAttach: true,
      customModelId: true,
      toolApproval: true,
      hotModelSwitch: true,
    }
  }

  async checkHealth(host: HostConfig): Promise<AdapterHealth> {
    if (host.kind === 'remote') {
      if (!this.sshPool || !this.sshPool.isConnected(host.id)) {
        return { available: false, reason: '远程 SSH 主机未连接' }
      }
      try {
        const pathPrefix = await this.buildRemotePathPrefix(host.id)
        const res = await this.sshPool.execCommand(host.id, `bash -lc ${shellQuote(`${pathPrefix}command -v pi`)}`, 8000)
        const binPath = res.stdout.trim().split('\n').pop()?.trim() || ''
        if (res.code !== 0 || !binPath) {
          return { available: false, reason: res.stderr.trim() || '远端主机未安装 pi' }
        }
        return { available: true, binaryPath: binPath, version: 'pi (remote)' }
      } catch (err) {
        return { available: false, reason: err instanceof Error ? err.message : String(err) }
      }
    }
    const bin = resolveExecutable('pi')
    if (!bin) {
      return { available: false, reason: '未检测到 pi 可执行文件，请确认已安装并加入 PATH' }
    }
    try {
      const cmd = unwrapWindowsCmdShim(bin, ['--version'])
      const { stdout } = await execFileAsync(cmd.command, cmd.args, {
        timeout: 5000,
        shell: cmd.shell,
        windowsHide: true,
        env: { ...process.env, PATH: resolveLoginShellPath() },
      })
      return { available: true, version: stdout.trim() || 'Pi CLI', binaryPath: bin }
    } catch {
      return { available: true, version: 'Pi CLI', binaryPath: bin }
    }
  }

  async listModels(host: HostConfig): Promise<ModelOption[]> {
    if (host.kind === 'remote') {
      if (!this.sshPool || !this.sshPool.isConnected(host.id)) {
        return []
      }
      try {
        const res = await this.sshPool.execCommand(host.id, `cat ~/.pi/agent/models.json`, 6000)
        if (res.code !== 0 || !res.stdout.trim()) return []
        return parseModelsJsonText(res.stdout)
      } catch {
        return []
      }
    }
    const modelsJsonPath = path.join(os.homedir(), '.pi', 'agent', 'models.json')
    if (!fs.existsSync(modelsJsonPath)) {
      return []
    }
    try {
      return parseModelsJsonText(fs.readFileSync(modelsJsonPath, 'utf-8'))
    } catch {
      return []
    }
  }

  protected async buildSpawnSpec(input: AdapterSendInput): Promise<SpawnSpec> {
    const args: string[] = ['--mode', 'rpc']
    const policy = input.toolPolicy ?? {
      mode: 'allow-read-ask-write' as const,
      allowTools: ['read', 'grep', 'find', 'ls'],
      denyTools: [],
    }
    const env: Record<string, string> = {
      BOT_CHAT_TOOL_POLICY: JSON.stringify(policy),
      BOT_CHAT_WIKI_INDEX_PATHS: JSON.stringify(input.wikiIndexPaths ?? []),
    }

    if (policy.denyTools.length > 0) {
      args.push('--exclude-tools', policy.denyTools.join(','))
    }
    if (input.thinkingLevel) {
      args.push('--thinking', input.thinkingLevel)
    }

    if (input.host.kind === 'remote') {
      if (this.sshPool) {
        try {
          const remoteHome = await this.sshPool.resolveRemoteHome(input.host.id)
          const remoteRoot = path.posix.join(remoteHome, '.bot_chat_remote')

          if (input.skillsDir) {
            fs.mkdirSync(input.skillsDir, { recursive: true })
            const remoteSkillsDir = path.posix.join(remoteRoot, 'bots', input.botId, 'skills')
            await this.sshPool.syncDirectory(input.host.id, input.skillsDir, remoteSkillsDir)
            args.push('--no-skills', '--skill', remoteSkillsDir)
            env.BOT_CHAT_SKILLS_DIR = remoteSkillsDir
          }

          if (input.guardExtensionPath && fs.existsSync(input.guardExtensionPath)) {
            const remoteGuardPath = path.posix.join(remoteRoot, 'runtime', 'bot-chat-guard.mjs')
            await this.sshPool.uploadFile(
              input.host.id,
              remoteGuardPath,
              fs.readFileSync(input.guardExtensionPath),
            )
            args.push('--extension', remoteGuardPath)
          }
        } catch {
          // Non-fatal: continue starting remote Pi even if SFTP sync fails
        }
      }
      if (input.externalSessionId) {
        args.push('--session', input.externalSessionId)
      }
      if (input.systemPrompt?.trim()) {
        args.push('--append-system-prompt', input.systemPrompt.trim())
      }
      return { command: 'pi', args, cwd: input.cwd || '~', env }
    }

    const bin = resolveExecutable('pi')
    if (!bin) {
      throw new Error('未找到 pi 可执行文件，请先安装 pi-coding-agent')
    }
    const resolvedCwd = expandTilde(input.cwd || '~')
    const cwd = fs.existsSync(resolvedCwd) ? resolvedCwd : os.homedir()

    if (input.externalSessionId && fs.existsSync(input.externalSessionId)) {
      args.push('--session', input.externalSessionId)
    } else if (input.sessionDir) {
      fs.mkdirSync(input.sessionDir, { recursive: true })
      args.push('--session-dir', input.sessionDir)
    }

    if (input.skillsDir) {
      fs.mkdirSync(input.skillsDir, { recursive: true })
      args.push('--no-skills', '--skill', input.skillsDir)
      env.BOT_CHAT_SKILLS_DIR = input.skillsDir
    }

    if (input.guardExtensionPath && fs.existsSync(input.guardExtensionPath)) {
      args.push('--extension', input.guardExtensionPath)
    }

    if (input.systemPrompt?.trim()) {
      args.push('--append-system-prompt', input.systemPrompt.trim())
    }

    return { command: bin, args, cwd, env }
  }

  protected override async onSessionStarted(session: ManagedSession, input: AdapterSendInput): Promise<void> {
    if (input.model?.trim()) {
      await this.dispatchSetModel(session, input.model)
    }
    try {
      const state = (await this.sendRpcRequest(session, { type: 'get_state' }, 8000)) as
        | { sessionFile?: string; sessionId?: string }
        | undefined
      const sessionHandle = state?.sessionFile || state?.sessionId
      if (sessionHandle) {
        session.externalSessionId = sessionHandle
        session.emit({ type: 'session_ready', externalSessionId: sessionHandle })
      }
    } catch {
      // Non-fatal: session can still run without session_ready metadata
    }
  }

  protected override async dispatchSetModel(session: ManagedSession, model: string): Promise<void> {
    const trimmed = model.trim()
    if (!trimmed) return
    const { provider, modelId } = parseProviderModel(trimmed)
    const payload: Record<string, unknown> = { type: 'set_model', modelId }
    if (provider) payload.provider = provider
    try {
      await this.sendRpcRequest(session, payload, 10_000)
    } catch (err) {
      // Older Pi versions may accept a bare model ID via the `model` field.
      if (!provider) {
        try {
          await this.sendRpcRequest(session, { type: 'set_model', model: modelId }, 10_000)
          return
        } catch {
          // Report the original failure below rather than silently using a different model.
        }
      }
      const reason = err instanceof Error ? err.message : String(err)
      throw new Error(`Pi 无法选中模型「${trimmed}」：${reason}`)
    }
  }

  private async waitForPiIdle(session: ManagedSession, timeoutMs = 15_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline && session.transport.isAlive()) {
      await new Promise((resolve) => setTimeout(resolve, 150))
      if (!session.transport.isAlive()) return false
      try {
        const state = (await this.sendRpcRequest(session, { type: 'get_state' }, 3000)) as
          | { isStreaming?: boolean; isCompacting?: boolean }
          | undefined
        if (state && !state.isStreaming && !state.isCompacting) {
          return true
        }
      } catch {
        // Ignore transient get_state failures while waiting for settle
      }
    }
    return false
  }

  protected async dispatchPrompt(session: ManagedSession, input: AdapterSendInput, _runId: string): Promise<void> {
    if (input.host.kind === 'remote' && this.sshPool && input.skillsDir) {
      try {
        const remoteHome = await this.sshPool.resolveRemoteHome(input.host.id)
        const remoteSkillsDir = path.posix.join(remoteHome, '.bot_chat_remote', 'bots', input.botId, 'skills')
        await this.sshPool.syncDirectory(input.host.id, input.skillsDir, remoteSkillsDir)
      } catch {
        // Non-fatal: continue sending prompt
      }
    }
    const payload: Record<string, unknown> = {
      type: 'prompt',
      message: input.promptText || '请查看附件内容。',
    }
    const imageAtts = (input.attachments ?? []).filter((a) => a.kind === 'image' && a.path && fs.existsSync(a.path))
    if (imageAtts.length > 0) {
      payload.images = imageAtts.map((a) => ({
        type: 'image',
        data: fs.readFileSync(a.path).toString('base64'),
        mimeType: a.mimeType || 'image/png',
      }))
    }
    if (input.streamingBehavior) {
      payload.streamingBehavior = input.streamingBehavior
    }
    try {
      await this.sendRpcRequest(session, payload, 15_000)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (!input.streamingBehavior && /already processing|streamingBehavior/i.test(msg)) {
        // Give a brief window in case the previous turn is just finishing; otherwise queue as followUp
        const idle = await this.waitForPiIdle(session, 1500)
        if (idle) {
          await this.sendRpcRequest(session, payload, 15_000)
          return
        }
        session.emit({ type: 'status_notice', runId: _runId, text: '上一轮仍在处理中，已加入后续队列…' })
        await this.sendRpcRequest(session, { ...payload, streamingBehavior: 'followUp' }, 15_000)
        return
      }
      if (!input.streamingBehavior && /compaction is in progress/i.test(msg)) {
        session.emit({ type: 'status_notice', runId: _runId, text: '正在等待上下文压缩完成…' })
        const idle = await this.waitForPiIdle(session, 15_000)
        if (idle) {
          await this.sendRpcRequest(session, payload, 15_000)
          return
        }
      }
      throw err
    }
  }

  protected async dispatchAbort(session: ManagedSession): Promise<void> {
    await this.sendRpcRequest(session, { type: 'abort' }, 5000).catch(() => {})
  }

  protected async dispatchInteractionReply(session: ManagedSession, reply: InteractionReply): Promise<void> {
    const payload: Record<string, unknown> = {
      type: 'extension_ui_response',
      id: reply.requestId,
    }
    if (reply.cancelled) {
      payload.cancelled = true
    } else if (reply.confirmed !== undefined) {
      payload.confirmed = reply.confirmed
    } else if (reply.value !== undefined) {
      payload.value = reply.value
    }
    session.transport.writeLine(JSON.stringify(payload))
  }

  protected handleProtocolLine(session: ManagedSession, line: string): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line) as Record<string, unknown>
    } catch {
      return
    }

    const type = String(msg.type ?? '')
    const runId = session.activeRunId ?? 'unknown'

    if (type === 'response' && typeof msg.id === 'string') {
      this.resolveRpcResponse(
        session,
        msg.id,
        msg.success !== false,
        msg.data,
        typeof msg.error === 'string' ? msg.error : undefined,
      )
      return
    }

    switch (type) {
      case 'agent_start': {
        session.busy = true
        session.emit({ type: 'turn_start', runId })
        break
      }

      case 'message_update': {
        const ame = msg.assistantMessageEvent as Record<string, unknown> | undefined
        if (ame) {
          const sub = String(ame.type ?? '')
          if (sub === 'text_delta' && typeof ame.delta === 'string') {
            session.emit({ type: 'text_delta', runId, delta: ame.delta })
          } else if (sub === 'thinking_delta' && typeof ame.delta === 'string') {
            session.emit({ type: 'thinking_delta', runId, delta: ame.delta })
          } else if (sub === 'error') {
            const errObj = ame.error as Record<string, unknown> | undefined
            const errMsg =
              (typeof errObj?.errorMessage === 'string' && errObj.errorMessage) ||
              (typeof ame.message === 'string' && ame.message) ||
              (typeof ame.reason === 'string' && `模型调用失败 (${ame.reason})`) ||
              '模型调用失败'
            session.emit({ type: 'error', runId, message: errMsg })
          }
        } else if (typeof msg.delta === 'string') {
          session.emit({ type: 'text_delta', runId, delta: msg.delta })
        }
        break
      }

      case 'message_end': {
        const m = msg.message as Record<string, unknown> | undefined
        if (m && m.role === 'assistant' && (m.stopReason === 'error' || m.stopReason === 'aborted')) {
          const errMsg =
            (typeof m.errorMessage === 'string' && m.errorMessage.trim()) ||
            (m.stopReason === 'aborted' ? '本轮已中断' : '模型调用失败')
          session.emit({ type: 'error', runId, message: errMsg })
        }
        break
      }

      case 'tool_execution_start': {
        const toolId = String(msg.toolCallId ?? msg.id ?? `tool-${Date.now()}`)
        const name = String(msg.toolName ?? msg.tool ?? 'tool')
        const target = summarizeToolTarget(msg.args ?? msg.arguments)
        session.emit({ type: 'tool_start', runId, toolId, name, target })
        break
      }

      case 'tool_execution_update': {
        const toolId = String(msg.toolCallId ?? msg.id ?? '')
        if (toolId) {
          const output = extractTextResult(msg.partialResult ?? msg.output)
          if (output) session.emit({ type: 'tool_update', runId, toolId, output })
        }
        break
      }

      case 'tool_execution_end': {
        const toolId = String(msg.toolCallId ?? msg.id ?? '')
        if (toolId) {
          const output = extractTextResult(msg.result ?? msg.output)
          const ok = !msg.isError
          session.emit({ type: 'tool_end', runId, toolId, output: output.slice(0, 800), ok })
        }
        break
      }

      case 'extension_ui_request': {
        const requestId = String(msg.id ?? '')
        const method = String(msg.method ?? 'confirm')
        if (!requestId) break
        if (method === 'confirm' || method === 'select' || method === 'input') {
          session.emit({
            type: 'interaction_request',
            runId,
            requestId,
            kind: method,
            title: String(msg.title ?? '需要确认'),
            detail: typeof msg.message === 'string' ? msg.message : undefined,
            options: Array.isArray(msg.options) ? msg.options.map(String) : undefined,
          })
        }
        break
      }

      case 'auto_compaction_start': {
        session.emit({ type: 'status_notice', runId, text: '正在压缩上下文…' })
        break
      }

      case 'auto_retry_start': {
        session.emit({ type: 'status_notice', runId, text: '请求异常，正在自动重试…' })
        break
      }

      case 'auto_retry_end': {
        if (msg.success === false && typeof msg.finalError === 'string' && msg.finalError.trim()) {
          session.emit({ type: 'error', runId, message: `重试失败：${msg.finalError.trim()}` })
        }
        break
      }

      case 'error': {
        const errMsg =
          (typeof msg.error === 'string' && msg.error.trim()) ||
          (typeof msg.message === 'string' && msg.message.trim()) ||
          'Pi CLI 执行异常'
        session.emit({ type: 'error', runId, message: errMsg })
        break
      }

      case 'agent_end': {
        if (msg.willRetry === true) {
          session.emit({ type: 'status_notice', runId, text: '请求异常，准备自动重试…' })
          break
        }
        const messages = Array.isArray(msg.messages) ? (msg.messages as Array<Record<string, unknown>>) : []
        const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant')
        if (lastAssistant && (lastAssistant.stopReason === 'error' || lastAssistant.stopReason === 'aborted')) {
          const errMsg =
            (typeof lastAssistant.errorMessage === 'string' && lastAssistant.errorMessage.trim()) ||
            (lastAssistant.stopReason === 'aborted' ? '本轮已中断' : '模型调用失败')
          session.emit({ type: 'error', runId, message: errMsg })
        }
        session.busy = false
        session.activeRunId = null
        session.emit({ type: 'turn_end', runId })
        break
      }

      default:
        break
    }
  }
}
