import { execFile } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { promisify } from 'util'
import type { AdapterCapabilities, AdapterHealth, ModelOption } from '../../shared/events'
import type { EngineId, HostConfig, ThinkingLevel } from '../../shared/types'
import { expandTilde, resolveExecutable, resolveLoginShellPath, unwrapWindowsCmdShim } from '../runtime/path-resolver'
import { BaseAgentAdapter, shellQuote, type AdapterSendInput, type InteractionReply, type ManagedSession } from './base-adapter'
import type { SpawnSpec } from './transport'

const execFileAsync = promisify(execFile)

const STANDARD_EFFORTS: ThinkingLevel[] = ['low', 'medium', 'high', 'xhigh']

const FALLBACK_CLAUDE_MODELS: ModelOption[] = [
  { id: 'sonnet', provider: 'claude-code', modelId: 'sonnet', label: 'Claude Sonnet', reasoning: true, supportedEfforts: STANDARD_EFFORTS },
  { id: 'opus', provider: 'claude-code', modelId: 'opus', label: 'Claude Opus', reasoning: true, supportedEfforts: STANDARD_EFFORTS },
  { id: 'haiku', provider: 'claude-code', modelId: 'haiku', label: 'Claude Haiku', reasoning: true, supportedEfforts: ['low', 'medium', 'high'] },
]

interface ClaudeSettingsJson {
  model?: string
  modelPicker?: {
    options?: Array<{
      model?: string
      label?: string
      description?: string
    }>
  }
}

function parseClaudeSettingsModels(raw: string): ModelOption[] {
  try {
    const parsed = JSON.parse(raw) as ClaudeSettingsJson
    const options: ModelOption[] = []
    const seen = new Set<string>()
    for (const item of parsed.modelPicker?.options ?? []) {
      const id = item.model?.trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      // Keep display label clean (strip verbose gateway suffix if very long, keep primary name)
      const label = (item.label?.trim() || id).split(' · ')[0].trim() || id
      options.push({
        id,
        provider: 'claude-code',
        modelId: id,
        label,
        reasoning: true,
        supportedEfforts: STANDARD_EFFORTS,
      })
    }
    if (options.length > 0) return options
    if (parsed.model?.trim()) {
      const id = parsed.model.trim()
      return [
        {
          id,
          provider: 'claude-code',
          modelId: id,
          label: id,
          reasoning: true,
          supportedEfforts: STANDARD_EFFORTS,
        },
        ...FALLBACK_CLAUDE_MODELS.filter((m) => m.id !== id),
      ]
    }
  } catch {
    // Fall back to standard aliases
  }
  return FALLBACK_CLAUDE_MODELS
}

function summarizeToolInput(input: unknown): string {
  if (!input || typeof input !== 'object') return ''
  const rec = input as Record<string, unknown>
  for (const key of ['command', 'file_path', 'path', 'pattern', 'query', 'url', 'description']) {
    if (typeof rec[key] === 'string' && (rec[key] as string).trim()) {
      return (rec[key] as string).trim().slice(0, 140)
    }
  }
  try {
    return JSON.stringify(rec).slice(0, 120)
  } catch {
    return ''
  }
}

function extractToolResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part
        if (part && typeof part === 'object' && typeof (part as Record<string, unknown>).text === 'string') {
          return String((part as Record<string, unknown>).text)
        }
        return ''
      })
      .filter(Boolean)
      .join('\n')
  }
  try {
    return JSON.stringify(content)
  } catch {
    return ''
  }
}

/**
 * Claude Code CLI adapter following Orca's bidirectional stream-json architecture:
 * `claude -p --verbose --input-format stream-json --output-format stream-json --include-partial-messages`
 */
export class ClaudeCodeAdapter extends BaseAgentAdapter {
  readonly id: EngineId = 'claude-code'
  private streamedTextThisTurn = new Set<string>()
  private startedTools = new Map<string, Set<string>>()

  getCapabilities(): AdapterCapabilities {
    return {
      streaming: true,
      sessionResume: true,
      terminalAttach: true,
      customModelId: true,
      toolApproval: false,
      hotModelSwitch: false,
    }
  }

  async checkHealth(host: HostConfig): Promise<AdapterHealth> {
    if (host.kind === 'remote') {
      if (!this.sshPool || !this.sshPool.isConnected(host.id)) {
        return { available: false, reason: '远程 SSH 主机未连接' }
      }
      try {
        const pathPrefix = await this.buildRemotePathPrefix(host.id)
        const res = await this.sshPool.execCommand(host.id, `bash -lc ${shellQuote(`${pathPrefix}command -v claude`)}`, 8000)
        const binPath = res.stdout.trim().split('\n').pop()?.trim() || ''
        if (res.code !== 0 || !binPath) {
          return { available: false, reason: res.stderr.trim() || '远端主机未安装 claude CLI' }
        }
        return { available: true, binaryPath: binPath, version: 'claude (remote)' }
      } catch (err) {
        return { available: false, reason: err instanceof Error ? err.message : String(err) }
      }
    }

    const bin = resolveExecutable('claude')
    if (!bin) {
      return { available: false, reason: '未在 PATH 中找到 claude 可执行文件' }
    }
    try {
      const cmd = unwrapWindowsCmdShim(bin, ['--version'])
      const { stdout } = await execFileAsync(cmd.command, cmd.args, {
        timeout: 5000,
        shell: cmd.shell,
        windowsHide: true,
        env: { ...process.env, PATH: resolveLoginShellPath() },
      })
      return { available: true, binaryPath: bin, version: stdout.trim() }
    } catch {
      return { available: true, binaryPath: bin, version: 'Claude Code CLI' }
    }
  }

  async listModels(host: HostConfig): Promise<ModelOption[]> {
    if (host.kind === 'remote') {
      if (!this.sshPool || !this.sshPool.isConnected(host.id)) return FALLBACK_CLAUDE_MODELS
      try {
        const res = await this.sshPool.execCommand(host.id, 'cat ~/.claude/settings.json 2>/dev/null', 6000)
        if (res.code === 0 && res.stdout.trim()) {
          return parseClaudeSettingsModels(res.stdout)
        }
      } catch {
        // fallback
      }
      return FALLBACK_CLAUDE_MODELS
    }

    const settingsPath = path.join(os.homedir(), '.claude', 'settings.json')
    if (fs.existsSync(settingsPath)) {
      try {
        return parseClaudeSettingsModels(fs.readFileSync(settingsPath, 'utf-8'))
      } catch {
        // fallback
      }
    }
    return FALLBACK_CLAUDE_MODELS
  }

  protected async buildSpawnSpec(input: AdapterSendInput): Promise<SpawnSpec> {
    const args: string[] = [
      '-p',
      '--verbose',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--include-partial-messages',
    ]

    if (input.model?.trim()) {
      args.push('--model', input.model.trim())
    }
    if (input.thinkingLevel) {
      args.push('--effort', input.thinkingLevel)
    }
    const safeSessionId = input.externalSessionId?.trim()
    if (safeSessionId && !/[\\/]/.test(safeSessionId) && !safeSessionId.endsWith('.jsonl')) {
      args.push('--resume', safeSessionId)
    }
    if (input.systemPrompt?.trim()) {
      args.push('--append-system-prompt', input.systemPrompt.trim())
    }

    const mode = input.toolPolicy?.mode ?? 'allow-read-ask-write'
    if (mode === 'allow-all') {
      args.push('--dangerously-skip-permissions')
    } else if (mode === 'allow-read-ask-write') {
      args.push('--permission-mode', 'acceptEdits')
    } else {
      args.push('--permission-mode', 'default')
    }

    if (input.host.kind === 'remote') {
      return { command: 'claude', args, cwd: input.cwd || '~' }
    }

    const bin = resolveExecutable('claude')
    if (!bin) {
      throw new Error('未找到 claude 可执行文件，请先安装 Claude Code CLI')
    }
    const resolvedCwd = expandTilde(input.cwd || '~')
    const cwd = fs.existsSync(resolvedCwd) ? resolvedCwd : os.homedir()
    return { command: bin, args, cwd }
  }

  protected override async dispatchSetModel(session: ManagedSession, _model: string): Promise<void> {
    await this.disposeSession(session.sessionKey)
  }

  protected async dispatchPrompt(session: ManagedSession, input: AdapterSendInput, runId: string): Promise<void> {
    this.streamedTextThisTurn.delete(session.sessionKey)
    this.startedTools.set(session.sessionKey, new Set())
    session.emit({ type: 'turn_start', runId })

    const imageAtts = (input.attachments ?? []).filter((a) => a.kind === 'image' && a.path && fs.existsSync(a.path))
    const content: unknown =
      imageAtts.length > 0
        ? [
            ...imageAtts.map((a) => ({
              type: 'image',
              source: {
                type: 'base64',
                media_type: a.mimeType || 'image/png',
                data: fs.readFileSync(a.path).toString('base64'),
              },
            })),
            { type: 'text', text: input.promptText || '请查看附件图片。' },
          ]
        : input.promptText

    session.transport.writeLine(
      JSON.stringify({
        type: 'user',
        message: {
          role: 'user',
          content,
        },
      }),
    )
  }

  protected async dispatchAbort(session: ManagedSession): Promise<void> {
    session.transport.kill('SIGINT')
    this.streamedTextThisTurn.delete(session.sessionKey)
    this.startedTools.delete(session.sessionKey)
  }

  protected async dispatchInteractionReply(_session: ManagedSession, _reply: InteractionReply): Promise<void> {
    // Claude Code stream-json permissions are controlled via --permission-mode / --dangerously-skip-permissions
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

    if (type === 'system' && msg.subtype === 'init') {
      const sid = typeof msg.session_id === 'string' ? msg.session_id : ''
      if (sid) {
        session.externalSessionId = sid
        session.emit({ type: 'session_ready', externalSessionId: sid })
      }
      return
    }

    if (type === 'stream_event' && msg.event && typeof msg.event === 'object') {
      const ev = msg.event as Record<string, unknown>
      if (ev.type === 'content_block_delta' && ev.delta && typeof ev.delta === 'object') {
        const delta = ev.delta as Record<string, unknown>
        if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0) {
          this.streamedTextThisTurn.add(session.sessionKey)
          session.emit({ type: 'text_delta', runId, delta: delta.text })
        } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking.length > 0) {
          session.emit({ type: 'thinking_delta', runId, delta: delta.thinking })
        }
      }
      return
    }

    if (type === 'assistant' && msg.message && typeof msg.message === 'object') {
      const message = msg.message as Record<string, unknown>
      const content = Array.isArray(message.content) ? message.content : []
      let seen = this.startedTools.get(session.sessionKey)
      if (!seen) {
        seen = new Set()
        this.startedTools.set(session.sessionKey, seen)
      }
      for (const block of content) {
        if (!block || typeof block !== 'object') continue
        const b = block as Record<string, unknown>
        if (b.type === 'tool_use') {
          const toolId = String(b.id ?? `claude-tool-${seen.size}`)
          if (!seen.has(toolId)) {
            seen.add(toolId)
            session.emit({
              type: 'tool_start',
              runId,
              toolId,
              name: String(b.name ?? 'tool'),
              target: summarizeToolInput(b.input),
            })
          }
        } else if (b.type === 'text' && typeof b.text === 'string' && b.text.length > 0) {
          // Fallback only if partial stream_event deltas were not emitted
          if (!this.streamedTextThisTurn.has(session.sessionKey)) {
            session.emit({ type: 'text_delta', runId, delta: b.text })
          }
        }
      }
      return
    }

    if (type === 'user' && msg.message && typeof msg.message === 'object') {
      const message = msg.message as Record<string, unknown>
      const content = Array.isArray(message.content) ? message.content : []
      for (const block of content) {
        if (!block || typeof block !== 'object') continue
        const b = block as Record<string, unknown>
        if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
          session.emit({
            type: 'tool_end',
            runId,
            toolId: b.tool_use_id,
            output: extractToolResultText(b.content).slice(0, 800),
            ok: !Boolean(b.is_error),
          })
        }
      }
      return
    }

    if (type === 'result') {
      const sid = typeof msg.session_id === 'string' ? msg.session_id : ''
      if (sid && !session.externalSessionId) {
        session.externalSessionId = sid
        session.emit({ type: 'session_ready', externalSessionId: sid })
      }
      const subtype = String(msg.subtype ?? '')
      if (msg.is_error || subtype.startsWith('error')) {
        const errorsArr = Array.isArray(msg.errors)
          ? msg.errors.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).filter(Boolean)
          : []
        const errMsg =
          (typeof msg.result === 'string' && msg.result.trim()) ||
          errorsArr.join('\n') ||
          session.stderrTail.join('').trim().slice(-300) ||
          `Claude Code 执行失败 (${subtype || 'error'})`
        session.emit({ type: 'error', runId, message: errMsg })
      }
      this.streamedTextThisTurn.delete(session.sessionKey)
      session.busy = false
      session.activeRunId = null
      session.emit({ type: 'turn_end', runId })
    }
  }
}
