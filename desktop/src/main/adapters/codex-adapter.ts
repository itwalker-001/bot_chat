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

const ALLOWED_EFFORTS: ThinkingLevel[] = ['low', 'medium', 'high', 'xhigh']

const FALLBACK_CODEX_MODELS: ModelOption[] = [
  { id: 'gpt-5.2-codex', provider: 'codex', modelId: 'gpt-5.2-codex', label: 'GPT-5.2 Codex', reasoning: true, supportedEfforts: ALLOWED_EFFORTS },
  { id: 'gpt-5.1-codex', provider: 'codex', modelId: 'gpt-5.1-codex', label: 'GPT-5.1 Codex', reasoning: true, supportedEfforts: ALLOWED_EFFORTS },
  { id: 'o3', provider: 'codex', modelId: 'o3', label: 'o3', reasoning: true, supportedEfforts: ['low', 'medium', 'high'] },
]

interface CodexCatalogJson {
  models?: Array<{
    slug?: string
    display_name?: string
    supported_reasoning_levels?: Array<{ effort?: string }>
  }>
}

function parseCodexCatalog(raw: string): ModelOption[] {
  try {
    const parsed = JSON.parse(raw) as CodexCatalogJson
    const out: ModelOption[] = []
    for (const m of parsed.models ?? []) {
      const slug = m.slug?.trim()
      if (!slug) continue
      const label = (m.display_name?.trim() || slug).split(' · ')[0].trim() || slug
      const efforts = (m.supported_reasoning_levels ?? [])
        .map((r) => r.effort)
        .filter((e): e is ThinkingLevel => ALLOWED_EFFORTS.includes(e as ThinkingLevel))
      out.push({
        id: slug,
        provider: 'codex',
        modelId: slug,
        label,
        reasoning: efforts.length > 0,
        supportedEfforts: efforts.length > 0 ? efforts : undefined,
      })
    }
    return out
  } catch {
    return []
  }
}

function parseTomlStringValue(toml: string, key: string): string | undefined {
  const re = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]+)"`, 'm')
  const match = toml.match(re)
  return match?.[1]?.trim()
}

/**
 * OpenAI Codex CLI adapter using structured JSONL (`codex exec --json` / `codex exec resume --json`),
 * supporting both local and remote SSH execution, session resumption via thread_id, and reasoning effort.
 */
export class CodexAdapter extends BaseAgentAdapter {
  readonly id: EngineId = 'codex'
  private itemTextLength = new Map<string, Map<string, number>>()
  private startedItems = new Map<string, Set<string>>()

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
        const res = await this.sshPool.execCommand(host.id, `bash -lc ${shellQuote(`${pathPrefix}command -v codex`)}`, 8000)
        const binPath = res.stdout.trim().split('\n').pop()?.trim() || ''
        if (res.code !== 0 || !binPath) {
          return { available: false, reason: res.stderr.trim() || '远端主机未安装 codex CLI' }
        }
        return { available: true, binaryPath: binPath, version: 'codex (remote)' }
      } catch (err) {
        return { available: false, reason: err instanceof Error ? err.message : String(err) }
      }
    }

    const bin = resolveExecutable('codex')
    if (!bin) {
      return { available: false, reason: '未在 PATH 中找到 codex 可执行文件' }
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
      return { available: true, binaryPath: bin, version: 'Codex CLI' }
    }
  }

  async listModels(host: HostConfig): Promise<ModelOption[]> {
    if (host.kind === 'remote') {
      if (!this.sshPool || !this.sshPool.isConnected(host.id)) return FALLBACK_CODEX_MODELS
      try {
        const cfgRes = await this.sshPool.execCommand(host.id, 'cat ~/.codex/config.toml 2>/dev/null', 6000)
        if (cfgRes.code === 0 && cfgRes.stdout.trim()) {
          const catalogPath = parseTomlStringValue(cfgRes.stdout, 'model_catalog_json')
          if (catalogPath) {
            const catRes = await this.sshPool.execCommand(host.id, `cat "${catalogPath}" 2>/dev/null`, 6000)
            if (catRes.code === 0 && catRes.stdout.trim()) {
              const models = parseCodexCatalog(catRes.stdout)
              if (models.length > 0) return models
            }
          }
          const configuredModel = parseTomlStringValue(cfgRes.stdout, 'model')
          if (configuredModel) {
            return [
              { id: configuredModel, provider: 'codex', modelId: configuredModel, label: configuredModel, reasoning: true, supportedEfforts: ALLOWED_EFFORTS },
              ...FALLBACK_CODEX_MODELS.filter((m) => m.id !== configuredModel),
            ]
          }
        }
      } catch {
        // fallback
      }
      return FALLBACK_CODEX_MODELS
    }

    const configPath = path.join(os.homedir(), '.codex', 'config.toml')
    if (fs.existsSync(configPath)) {
      try {
        const toml = fs.readFileSync(configPath, 'utf-8')
        const catalogPath = parseTomlStringValue(toml, 'model_catalog_json')
        if (catalogPath) {
          const expanded = expandTilde(catalogPath)
          if (fs.existsSync(expanded)) {
            const models = parseCodexCatalog(fs.readFileSync(expanded, 'utf-8'))
            if (models.length > 0) return models
          }
        }
        const configuredModel = parseTomlStringValue(toml, 'model')
        if (configuredModel) {
          return [
            { id: configuredModel, provider: 'codex', modelId: configuredModel, label: configuredModel, reasoning: true, supportedEfforts: ALLOWED_EFFORTS },
            ...FALLBACK_CODEX_MODELS.filter((m) => m.id !== configuredModel),
          ]
        }
      } catch {
        // fallback
      }
    }
    return FALLBACK_CODEX_MODELS
  }

  protected async buildSpawnSpec(input: AdapterSendInput): Promise<SpawnSpec> {
    const rawSessionId = input.externalSessionId?.trim()
    const safeSessionId =
      rawSessionId && !/[\\/]/.test(rawSessionId) && !rawSessionId.endsWith('.jsonl') ? rawSessionId : ''
    const isResume = Boolean(safeSessionId)
    const args: string[] = isResume
      ? ['exec', 'resume', '--json', '--skip-git-repo-check']
      : ['exec', '--json', '--skip-git-repo-check']

    if (input.model?.trim()) {
      args.push('-m', input.model.trim())
    }
    if (input.thinkingLevel) {
      args.push('-c', `model_reasoning_effort="${input.thinkingLevel}"`)
    }

    const mode = input.toolPolicy?.mode ?? 'allow-read-ask-write'
    if (mode === 'allow-all') {
      args.push('--dangerously-bypass-approvals-and-sandbox')
    } else if (!isResume) {
      if (mode === 'allow-read-ask-write') {
        args.push('--sandbox', 'workspace-write')
      } else {
        args.push('--sandbox', 'read-only')
      }
    }

    if (input.attachments?.length) {
      for (const att of input.attachments) {
        if (att.kind !== 'image') continue
        if (input.host.kind === 'local' && att.path && fs.existsSync(att.path)) {
          args.push('-i', att.path)
        } else if (input.host.kind === 'remote' && att.remotePath) {
          args.push('-i', att.remotePath)
        }
      }
    }

    if (isResume) {
      args.push(safeSessionId, '-')
    } else {
      args.push('-')
    }

    if (input.host.kind === 'remote') {
      return { command: 'codex', args, cwd: input.cwd || '~' }
    }

    const bin = resolveExecutable('codex')
    if (!bin) {
      throw new Error('未找到 codex 可执行文件，请先安装 OpenAI Codex CLI')
    }
    const resolvedCwd = expandTilde(input.cwd || '~')
    const cwd = fs.existsSync(resolvedCwd) ? resolvedCwd : os.homedir()
    return { command: bin, args, cwd }
  }

  protected override async dispatchSetModel(session: ManagedSession, _model: string): Promise<void> {
    await this.disposeSession(session.sessionKey)
  }

  protected async dispatchPrompt(session: ManagedSession, input: AdapterSendInput, runId: string): Promise<void> {
    this.itemTextLength.set(session.sessionKey, new Map())
    this.startedItems.set(session.sessionKey, new Set())

    const isFirstTurn = !input.externalSessionId?.trim()
    const payload =
      isFirstTurn && input.systemPrompt?.trim()
        ? `<system_context>\n${input.systemPrompt.trim()}\n</system_context>\n\n${input.promptText}`
        : input.promptText

    session.emit({ type: 'turn_start', runId })
    session.transport.writeLine(payload)
    session.transport.endStdin?.()
  }

  protected async dispatchAbort(session: ManagedSession): Promise<void> {
    session.transport.kill('SIGINT')
    this.itemTextLength.delete(session.sessionKey)
    this.startedItems.delete(session.sessionKey)
  }

  protected async dispatchInteractionReply(_session: ManagedSession, _reply: InteractionReply): Promise<void> {
    // Codex exec handles approvals via --sandbox / --dangerously-bypass-approvals-and-sandbox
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

    if (type === 'thread.started') {
      const tid = typeof msg.thread_id === 'string' ? msg.thread_id : ''
      if (tid) {
        session.externalSessionId = tid
        session.emit({ type: 'session_ready', externalSessionId: tid })
      }
      return
    }

    if (
      (type === 'item.started' || type === 'item.updated' || type === 'item.completed') &&
      msg.item &&
      typeof msg.item === 'object'
    ) {
      const item = msg.item as Record<string, unknown>
      const itemId = String(item.id ?? 'item')
      const itemType = String(item.type ?? '')

      let lenMap = this.itemTextLength.get(session.sessionKey)
      if (!lenMap) {
        lenMap = new Map()
        this.itemTextLength.set(session.sessionKey, lenMap)
      }

      if (itemType === 'agent_message') {
        const text = typeof item.text === 'string' ? item.text : ''
        const prev = lenMap.get(itemId) ?? 0
        if (text.length > prev) {
          lenMap.set(itemId, text.length)
          session.emit({ type: 'text_delta', runId, delta: text.slice(prev) })
        }
        return
      }

      if (itemType === 'reasoning') {
        const text = typeof item.text === 'string' ? item.text : ''
        const prev = lenMap.get(itemId) ?? 0
        if (text.length > prev) {
          lenMap.set(itemId, text.length)
          session.emit({ type: 'thinking_delta', runId, delta: text.slice(prev) })
        }
        return
      }

      // Tool execution items: command_execution, mcp_tool_call, file_change, web_search
      let seen = this.startedItems.get(session.sessionKey)
      if (!seen) {
        seen = new Set()
        this.startedItems.set(session.sessionKey, seen)
      }
      const toolId = `codex-${itemId}`
      const toolName =
        itemType === 'command_execution'
          ? 'bash'
          : itemType === 'file_change'
            ? 'edit'
            : itemType === 'mcp_tool_call'
              ? String(item.tool ?? 'mcp')
              : itemType || 'tool'
      const target =
        typeof item.command === 'string'
          ? item.command.slice(0, 140)
          : typeof item.query === 'string'
            ? item.query.slice(0, 140)
            : Array.isArray(item.changes)
              ? (item.changes as Array<Record<string, unknown>>)
                  .map((c) => String(c.path ?? ''))
                  .filter(Boolean)
                  .join(', ')
                  .slice(0, 140)
              : toolName

      if (!seen.has(itemId)) {
        seen.add(itemId)
        session.emit({ type: 'tool_start', runId, toolId, name: toolName, target })
      }
      if (type === 'item.completed') {
        const output =
          typeof item.aggregated_output === 'string'
            ? item.aggregated_output
            : typeof item.result === 'string'
              ? item.result
              : ''
        const ok = item.status !== 'failed' && (typeof item.exit_code !== 'number' || item.exit_code === 0)
        session.emit({ type: 'tool_end', runId, toolId, output: output.slice(0, 800), ok })
      }
      return
    }

    if (type === 'turn.failed' || type === 'error') {
      const errObj = msg.error as Record<string, unknown> | string | undefined
      const errMsg =
        typeof errObj === 'string'
          ? errObj
          : typeof errObj?.message === 'string'
            ? errObj.message
            : typeof msg.message === 'string'
              ? msg.message
              : 'Codex 执行失败'
      session.emit({ type: 'error', runId, message: errMsg })
      if (type === 'turn.failed') {
        session.busy = false
        session.activeRunId = null
        session.emit({ type: 'turn_end', runId })
        this.sessions.delete(session.sessionKey)
      }
      return
    }

    if (type === 'turn.completed') {
      session.busy = false
      session.activeRunId = null
      session.emit({ type: 'turn_end', runId })
      // codex exec exits after each turn; remove from pool so next turn spawns `codex exec resume <thread_id>`
      this.sessions.delete(session.sessionKey)
    }
  }
}
