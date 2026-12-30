import { execFile } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { promisify } from 'util'
import {
  encodeOfficialModelId,
  encodeRelayModelId,
  OFFICIAL_PROFILE_ID,
  resolveEffectiveModelRoute,
} from '../../shared/cli-relay'
import type { EngineQuotaSnapshot } from '../../shared/composer-status'
import type { AdapterCapabilities, AdapterHealth, ModelOption } from '../../shared/events'
import type {
  EngineId,
  HostConfig,
  InteractionOption,
  InteractionQuestion,
  ThinkingLevel,
} from '../../shared/types'
import { expandTilde, resolveExecutable, resolveLoginShellPath, unwrapWindowsCmdShim } from '../runtime/path-resolver'
import type { SshPool } from '../runtime/ssh-pool'
import type { CliRelayStore, ResolvedCliRelayProfile } from '../storage/cli-relay-store'
import {
  BaseAgentAdapter,
  shellQuote,
  type AdapterCompactInput,
  type AdapterCompactResult,
  type AdapterSendInput,
  type InteractionReply,
  type ManagedSession,
} from './base-adapter'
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
  availableModels?: string[]
  env?: Record<string, string | undefined>
  modelPicker?: {
    options?: Array<{
      model?: string
      label?: string
      description?: string
    }>
  }
}

const CLAUDE_TOOL_DENY_MAP: Record<string, string[]> = {
  read: ['Read'],
  grep: ['Grep'],
  find: ['Glob'],
  ls: ['Glob'],
  edit: ['Edit'],
  write: ['Write', 'NotebookEdit'],
  bash: ['Bash'],
}

export function mapClaudeDisallowedTools(denyTools?: string[]): string[] {
  if (!denyTools?.length) return []
  const result: string[] = []
  const seen = new Set<string>()
  for (const raw of denyTools) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const mapped = CLAUDE_TOOL_DENY_MAP[trimmed.toLowerCase()] ?? [trimmed]
    for (const tool of mapped) {
      if (!seen.has(tool)) {
        seen.add(tool)
        result.push(tool)
      }
    }
  }
  return result
}

function effortsForClaudeModel(id: string): ThinkingLevel[] {
  return /haiku/i.test(id) ? ['low', 'medium', 'high'] : STANDARD_EFFORTS
}

export function parseClaudeSettingsModels(raw: string): ModelOption[] {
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
        supportedEfforts: effortsForClaudeModel(id),
      })
    }
    if (options.length > 0) return options

    const configuredIds: string[] = []
    const pushConfigured = (value: unknown): void => {
      if (typeof value !== 'string') return
      const id = value.trim()
      if (!id || seen.has(id)) return
      seen.add(id)
      configuredIds.push(id)
    }

    pushConfigured(parsed.model)
    for (const item of parsed.availableModels ?? []) {
      pushConfigured(item)
    }
    const env = parsed.env
    if (env && typeof env === 'object') {
      pushConfigured(env.ANTHROPIC_MODEL)
      pushConfigured(env.ANTHROPIC_DEFAULT_OPUS_MODEL)
      pushConfigured(env.ANTHROPIC_DEFAULT_SONNET_MODEL)
      pushConfigured(env.ANTHROPIC_DEFAULT_HAIKU_MODEL)
    }

    if (configuredIds.length > 0) {
      return [
        ...configuredIds.map((id) => ({
          id,
          provider: 'claude-code',
          modelId: id,
          label: id,
          reasoning: true,
          supportedEfforts: effortsForClaudeModel(id),
        })),
        ...FALLBACK_CLAUDE_MODELS.filter((m) => !seen.has(m.id)),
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

const OFFICIAL_CLAUDE_ENV: Record<string, string> = {
  ANTHROPIC_BASE_URL: '',
  ANTHROPIC_API_KEY: '',
  ANTHROPIC_AUTH_TOKEN: '',
}

const OFFICIAL_CLAUDE_SETTINGS_JSON = JSON.stringify({
  env: OFFICIAL_CLAUDE_ENV,
})

function buildRelayClaudeModels(relay: ResolvedCliRelayProfile): ModelOption[] {
  if (relay.models.length > 0) {
    return relay.models.map((mid) => {
      const meta = relay.modelMeta?.[mid]
      return {
        id: encodeRelayModelId(relay.id, mid),
        provider: relay.name,
        modelId: mid,
        label: meta?.name || mid,
        reasoning: true,
        supportedEfforts: effortsForClaudeModel(mid),
        ...(meta?.contextWindow ? { contextWindow: meta.contextWindow } : {}),
      }
    })
  }
  return [
    {
      id: encodeRelayModelId(relay.id, 'default'),
      provider: relay.name,
      modelId: 'default',
      label: '默认模型 (中转站默认)',
      reasoning: true,
      supportedEfforts: STANDARD_EFFORTS,
    },
    ...FALLBACK_CLAUDE_MODELS.map((m) => ({
      ...m,
      id: encodeRelayModelId(relay.id, m.modelId),
      provider: relay.name,
    })),
  ]
}

interface PendingClaudeQuestionEntry {
  id: string
  key: string
  multiSelect: boolean
  optionLabels: string[]
}

interface PendingClaudeControlRequest {
  requestId: string
  toolName: string
  toolUseId?: string
  input: Record<string, unknown>
  suggestions: Array<Record<string, unknown>>
  kind: 'approval' | 'question'
  isPlan: boolean
  questionEntries: PendingClaudeQuestionEntry[]
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function parseAskUserQuestions(input: Record<string, unknown>): {
  questions: InteractionQuestion[]
  entries: PendingClaudeQuestionEntry[]
} {
  const rawQuestions = Array.isArray(input.questions) ? input.questions : []
  const questions: InteractionQuestion[] = []
  const entries: PendingClaudeQuestionEntry[] = []

  for (let i = 0; i < rawQuestions.length; i += 1) {
    const raw = rawQuestions[i]
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const rec = raw as Record<string, unknown>
    const qId = `q${entries.length + 1}`
    const questionText = asNonEmptyString(rec.question) ?? asNonEmptyString(rec.header) ?? `问题 ${entries.length + 1}`
    const key = asNonEmptyString(rec.question) ?? asNonEmptyString(rec.header) ?? `question-${entries.length + 1}`
    const header = asNonEmptyString(rec.header)
    const multiSelect = rec.multiSelect === true
    const rawOpts = Array.isArray(rec.options) ? rec.options : []
    const options: InteractionOption[] = []
    const optionLabels: string[] = []
    for (let j = 0; j < rawOpts.length; j += 1) {
      const opt = rawOpts[j]
      if (!opt || typeof opt !== 'object' || Array.isArray(opt)) continue
      const oRec = opt as Record<string, unknown>
      const label = asNonEmptyString(oRec.label)
      if (!label) continue
      optionLabels.push(label)
      options.push({
        id: `choice-${optionLabels.length}`,
        label,
        description: asNonEmptyString(oRec.description),
      })
    }
    questions.push({
      id: qId,
      header,
      question: questionText,
      multiSelect,
      options,
      allowFreeText: true,
    })
    entries.push({ id: qId, key, multiSelect, optionLabels })
  }

  return { questions, entries }
}

function formatClaudeApprovalCommand(toolName: string, input: Record<string, unknown>): string {
  if (toolName === 'ExitPlanMode' && typeof input.plan === 'string' && input.plan.trim()) {
    return input.plan.trim().slice(0, 4000)
  }
  const summary = summarizeToolInput(input)
  if (summary) return summary
  try {
    return JSON.stringify(input, null, 2).slice(0, 1200)
  } catch {
    return toolName
  }
}

/**
 * Claude Code CLI adapter following Orca's bidirectional stream-json architecture:
 * `claude -p --verbose --input-format stream-json --output-format stream-json --include-partial-messages --permission-prompt-tool=stdio`
 */
export class ClaudeCodeAdapter extends BaseAgentAdapter {
  readonly id: EngineId = 'claude-code'
  private replyThisTurn = new WeakMap<ManagedSession, { runId: string; text: string; sawProgress: boolean }>()
  private authFailureThisTurn = new WeakMap<ManagedSession, string>()
  private startedTools = new Map<string, Set<string>>()
  private pendingControls = new Map<string, Map<string, PendingClaudeControlRequest>>()
  private readonly cliRelayStore?: CliRelayStore
  private pendingCompacts = new Map<
    string,
    {
      resolve: (result: AdapterCompactResult) => void
      reject: (error: Error) => void
      timer: NodeJS.Timeout
      tokensBefore?: number
    }
  >()

  constructor(sshPool?: SshPool, cliRelayStore?: CliRelayStore) {
    super(sshPool)
    this.cliRelayStore = cliRelayStore
  }

  override getSessionRouteKey(hostId: string, model?: string): string {
    if (!this.cliRelayStore) return ''
    const cfg = this.cliRelayStore.getResolvedConfig(hostId, 'claude-code')
    const enabledRelayIds = cfg.relays.filter((r) => r.enabled).map((r) => r.id)
    const disabledRelayIds = cfg.relays.filter((r) => !r.enabled).map((r) => r.id)
    try {
      return resolveEffectiveModelRoute(
        model,
        cfg.activeProfileId,
        enabledRelayIds,
        cfg.officialEnabled,
        disabledRelayIds,
      ).routeKey
    } catch {
      return 'invalid'
    }
  }

  override async getQuotaUsage(host: HostConfig, model?: string, force = false): Promise<EngineQuotaSnapshot> {
    const relaySnapshot = await this.queryCliRelayBalance(this.cliRelayStore, 'claude-code', host, model, force)
    if (relaySnapshot.available) return relaySnapshot
    // If a relay profile was explicitly targeted, do not fall back to global ~/.claude/settings.json
    if (this.resolveCliRelayProfile(this.cliRelayStore, 'claude-code', host.id, model)) {
      return relaySnapshot
    }
    // Fallback: inspect ~/.claude/settings.json env (MICUCODELINE-compatible native relay setup)
    const settingsRelay = await this.readSettingsRelayCredentials(host)
    if (!settingsRelay) {
      return { available: false, buckets: {}, fetchedAt: Date.now() }
    }
    return this.relayBalanceClient.queryBalance(
      {
        ...settingsRelay,
        cacheScope: host.id,
        hostFetch: host.kind === 'remote' ? (this.buildRelayFallbackFetch(host) ?? null) : undefined,
      },
      force,
    )
  }

  private async readSettingsRelayCredentials(
    host: HostConfig,
  ): Promise<{ baseUrl: string; secret: string; relayName?: string } | null> {
    try {
      let raw = ''
      if (host.kind === 'remote') {
        if (!this.sshPool || !this.sshPool.isConnected(host.id)) return null
        const res = await this.sshPool.execCommand(host.id, 'cat ~/.claude/settings.json 2>/dev/null', 5000)
        if (res.code !== 0 || !res.stdout.trim()) return null
        raw = res.stdout
      } else {
        const settingsPath = path.join(os.homedir(), '.claude', 'settings.json')
        if (!fs.existsSync(settingsPath)) return null
        raw = fs.readFileSync(settingsPath, 'utf-8')
      }
      const parsed = JSON.parse(raw) as ClaudeSettingsJson
      const env = parsed.env ?? {}
      const baseUrl = (env.ANTHROPIC_BASE_URL ?? '').trim()
      const secret = (env.ANTHROPIC_AUTH_TOKEN ?? env.ANTHROPIC_API_KEY ?? '').trim()
      if (!baseUrl || !secret) return null
      const hostname = new URL(baseUrl).hostname.toLowerCase()
      if (hostname === 'api.anthropic.com' || hostname.endsWith('.anthropic.com')) return null
      return { baseUrl, secret, relayName: hostname }
    } catch {
      return null
    }
  }

  getCapabilities(): AdapterCapabilities {
    return {
      streaming: true,
      sessionResume: true,
      terminalAttach: true,
      customModelId: true,
      toolApproval: true,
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

  private async readOfficialModels(host: HostConfig): Promise<ModelOption[]> {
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

  async listModels(host: HostConfig): Promise<ModelOption[]> {
    if (!this.cliRelayStore) {
      return this.readOfficialModels(host)
    }

    const cfg = this.cliRelayStore.getResolvedConfig(host.id, 'claude-code')
    const enabledRelays = cfg.relays.filter((r) => r.enabled)
    const includeOfficial =
      cfg.officialEnabled && (cfg.coexistInModelPicker || cfg.activeProfileId === OFFICIAL_PROFILE_ID)
    const officialRaw = includeOfficial ? await this.readOfficialModels(host) : []
    const officialModels: ModelOption[] = officialRaw.map((m) => ({
      ...m,
      id: encodeOfficialModelId(m.modelId),
      provider: '官方',
    }))

    if (!cfg.coexistInModelPicker) {
      if (cfg.activeProfileId === OFFICIAL_PROFILE_ID) {
        return officialModels
      }
      const activeRelay = enabledRelays.find((r) => r.id === cfg.activeProfileId)
      return activeRelay ? buildRelayClaudeModels(activeRelay) : officialModels
    }

    const out: ModelOption[] = []
    if (cfg.activeProfileId === OFFICIAL_PROFILE_ID) {
      out.push(...officialModels)
      for (const relay of enabledRelays) {
        out.push(...buildRelayClaudeModels(relay))
      }
    } else {
      const activeRelay = enabledRelays.find((r) => r.id === cfg.activeProfileId)
      if (activeRelay) out.push(...buildRelayClaudeModels(activeRelay))
      out.push(...officialModels)
      for (const relay of enabledRelays) {
        if (relay.id !== cfg.activeProfileId) {
          out.push(...buildRelayClaudeModels(relay))
        }
      }
    }
    return out
  }

  protected override resolveConfiguredModelContextWindow(hostId: string, model?: string): number | undefined {
    return this.cliRelayStore?.resolveConfiguredContextWindow(hostId, 'claude-code', model)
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
      '--permission-prompt-tool=stdio',
    ]

    const env: Record<string, string> = {}
    let effectiveModel = input.model?.trim() ?? ''
    let relayForRemoteConfig: ResolvedCliRelayProfile | undefined

    if (this.cliRelayStore) {
      const cfg = this.cliRelayStore.getResolvedConfig(input.host.id, 'claude-code')
      const enabledRelayIds = cfg.relays.filter((r) => r.enabled).map((r) => r.id)
      const disabledRelayIds = cfg.relays.filter((r) => !r.enabled).map((r) => r.id)
      const route = resolveEffectiveModelRoute(
        input.model,
        cfg.activeProfileId,
        enabledRelayIds,
        cfg.officialEnabled,
        disabledRelayIds,
      )
      effectiveModel = route.rawModelId

      if (route.mode === 'relay') {
        const relay = cfg.relays.find((r) => r.id === route.relayId)
        if (!relay) {
          throw new Error('所选 Claude Code 中转站配置不存在，请在适配器设置中检查。')
        }
        if (!relay.secret) {
          throw new Error(`Claude Code 中转站「${relay.name}」未配置 API Key。`)
        }
        const relayEnv: Record<string, string> = {
          ANTHROPIC_BASE_URL: relay.baseUrl,
          ...(relay.authHeaderMode === 'auth-token'
            ? { ANTHROPIC_AUTH_TOKEN: relay.secret, ANTHROPIC_API_KEY: '' }
            : { ANTHROPIC_API_KEY: relay.secret, ANTHROPIC_AUTH_TOKEN: '' }),
        }
        if (relay.defaultSonnetModel) relayEnv.ANTHROPIC_DEFAULT_SONNET_MODEL = relay.defaultSonnetModel
        if (relay.defaultOpusModel) relayEnv.ANTHROPIC_DEFAULT_OPUS_MODEL = relay.defaultOpusModel
        if (relay.defaultHaikuModel) relayEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL = relay.defaultHaikuModel

        args.push('--settings', JSON.stringify({ env: relayEnv }))
        Object.assign(env, relayEnv)
        if (input.host.kind === 'remote') {
          relayForRemoteConfig = relay
        } else {
          env.CLAUDE_CONFIG_DIR = this.cliRelayStore.getClaudeRelayConfigDir(input.host.id, relay.id)
        }
      } else {
        args.push('--settings', OFFICIAL_CLAUDE_SETTINGS_JSON)
        Object.assign(env, OFFICIAL_CLAUDE_ENV)
      }
    }

    if (effectiveModel && effectiveModel !== 'default') {
      args.push('--model', effectiveModel)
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
    if (input.historyPath) args.push('--add-dir', path.dirname(input.historyPath))
    if (input.readOnlyQuestion) {
      args.push('--tools', 'Read,Grep,Glob', '--strict-mcp-config', '--no-session-persistence', '--permission-mode', 'dontAsk')
    } else if (input.planMode) {
      args.push('--permission-mode', 'plan')
    } else if (mode === 'allow-all') {
      args.push('--dangerously-skip-permissions')
    } else {
      // acceptEdits auto-approves writes; both interactive modes must retain approvals.
      args.push('--permission-mode', 'default')
    }

    const disallowedTools = mapClaudeDisallowedTools(input.toolPolicy?.denyTools)
    if (disallowedTools.length > 0) {
      args.push('--disallowedTools', disallowedTools.join(','))
    }

    if (input.host.kind === 'remote') {
      if (this.sshPool) {
        let remoteHome: string | undefined
        if (relayForRemoteConfig) {
          remoteHome = await this.sshPool.resolveRemoteHome(input.host.id)
          const safeRelayId = relayForRemoteConfig.id.replace(/[^a-zA-Z0-9_-]/g, '_')
          const remoteConfigDir = `${remoteHome}/.bot_chat_remote/claude-relay/${safeRelayId}`
          await this.sshPool.execCommand(
            input.host.id,
            `umask 077; mkdir -p ${shellQuote(remoteConfigDir)} && chmod 700 ${shellQuote(remoteConfigDir)}`,
            5000,
          )
          env.CLAUDE_CONFIG_DIR = remoteConfigDir
        }
        if (input.skillsDir) {
          try {
            fs.mkdirSync(input.skillsDir, { recursive: true })
            remoteHome = remoteHome ?? (await this.sshPool.resolveRemoteHome(input.host.id))
            const remoteSkillsDir = `${remoteHome}/.bot_chat_remote/bots/${input.botId}/skills`
            await this.sshPool.syncDirectory(input.host.id, input.skillsDir, remoteSkillsDir)
            args.push('--add-dir', remoteSkillsDir)
            env.BOT_CHAT_SKILLS_DIR = remoteSkillsDir
          } catch {
            // Non-fatal: continue starting remote Claude Code even if SFTP sync fails
          }
        }
      }
      return {
        command: 'claude',
        args,
        cwd: input.cwd || '~',
        env: Object.keys(env).length > 0 ? env : undefined,
      }
    }

    const bin = resolveExecutable('claude')
    if (!bin) {
      throw new Error('未找到 claude 可执行文件，请先安装 Claude Code CLI')
    }
    if (input.skillsDir) {
      fs.mkdirSync(input.skillsDir, { recursive: true })
      args.push('--add-dir', input.skillsDir)
      env.BOT_CHAT_SKILLS_DIR = input.skillsDir
    }
    const cwd = expandTilde(input.cwd || '~')
    return {
      command: bin,
      args,
      cwd,
      env: Object.keys(env).length > 0 ? env : undefined,
    }
  }

  protected override onSessionDisposed(session: ManagedSession, _reason: string): void {
    this.replyThisTurn.delete(session)
    this.authFailureThisTurn.delete(session)
    const active = this.sessions.get(session.sessionKey)
    if (!active || active === session) {
      this.cancelPendingControls(session)
      this.startedTools.delete(session.sessionKey)
    }
  }

  protected override async dispatchSetModel(session: ManagedSession, _model: string): Promise<void> {
    await this.disposeSession(session.sessionKey)
  }

  protected async dispatchPrompt(session: ManagedSession, input: AdapterSendInput, runId: string): Promise<void> {
    this.replyThisTurn.delete(session)
    this.authFailureThisTurn.delete(session)
    this.startedTools.set(session.sessionKey, new Set())

    if (input.host.kind === 'remote' && this.sshPool && input.skillsDir) {
      try {
        fs.mkdirSync(input.skillsDir, { recursive: true })
        const remoteHome = await this.sshPool.resolveRemoteHome(input.host.id)
        const remoteSkillsDir = `${remoteHome}/.bot_chat_remote/bots/${input.botId}/skills`
        await this.sshPool.syncDirectory(input.host.id, input.skillsDir, remoteSkillsDir)
      } catch {
        // Non-fatal
      }
    }

    input.signal?.throwIfAborted()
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
    session.emit({ type: 'turn_start', runId })
  }

  private writeControlSuccess(session: ManagedSession, requestId: string, response: Record<string, unknown>): void {
    session.transport?.writeLine(
      JSON.stringify({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: requestId,
          response,
        },
      }),
    )
  }

  private writeControlError(session: ManagedSession, requestId: string, error: string): void {
    session.transport?.writeLine(
      JSON.stringify({
        type: 'control_response',
        response: {
          subtype: 'error',
          request_id: requestId,
          error,
        },
      }),
    )
  }

  private cancelPendingControls(session: ManagedSession): void {
    const map = this.pendingControls.get(session.sessionKey)
    if (!map || map.size === 0) return
    const runId = session.activeRunId ?? 'unknown'
    for (const pending of map.values()) {
      try {
        if (session.transport?.isAlive()) {
          this.writeControlSuccess(session, pending.requestId, {
            behavior: 'deny',
            message:
              pending.kind === 'question'
                ? 'The user dismissed these questions without answering. End your turn and wait for them.'
                : 'User denied this action.',
            ...(pending.toolUseId ? { toolUseID: pending.toolUseId } : {}),
          })
        }
      } catch {
        // Ignore write errors during cancellation
      }
      session.emit({ type: 'interaction_cancelled', runId, requestId: pending.requestId })
    }
    map.clear()
    this.pendingControls.delete(session.sessionKey)
  }

  protected override supportsManualCompact(): boolean {
    return true
  }

  protected override async dispatchCompact(
    session: ManagedSession,
    input: AdapterCompactInput,
  ): Promise<AdapterCompactResult> {
    const cmdText = input.customInstructions?.trim()
      ? `/compact ${input.customInstructions.trim()}`
      : '/compact'
    return new Promise<AdapterCompactResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCompacts.delete(session.sessionKey)
        reject(new Error('Claude Code 上下文压缩超时'))
      }, 120_000)
      const unsubscribeExit = session.transport.onExit(() => {
        const pending = this.pendingCompacts.get(session.sessionKey)
        if (!pending) return
        clearTimeout(pending.timer)
        this.pendingCompacts.delete(session.sessionKey)
        pending.reject(new Error('Claude Code 进程已退出'))
      })
      const finishResolve = (res: AdapterCompactResult) => {
        unsubscribeExit()
        resolve(res)
      }
      const finishReject = (err: Error) => {
        unsubscribeExit()
        reject(err)
      }
      this.pendingCompacts.set(session.sessionKey, {
        resolve: finishResolve,
        reject: finishReject,
        timer,
      })
      try {
        session.transport.writeLine(
          JSON.stringify({
            type: 'user',
            message: {
              role: 'user',
              content: cmdText,
            },
          }),
        )
      } catch (err) {
        clearTimeout(timer)
        this.pendingCompacts.delete(session.sessionKey)
        finishReject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  protected async dispatchAbort(session: ManagedSession): Promise<void> {
    this.cancelPendingControls(session)
    session.transport.kill('SIGINT')
    const termTimer = setTimeout(() => {
      if (session.transport.isAlive()) {
        session.transport.kill('SIGTERM')
      }
    }, 1500)
    termTimer.unref()
    this.replyThisTurn.delete(session)
    this.startedTools.delete(session.sessionKey)
  }

  protected async dispatchInteractionReply(session: ManagedSession, reply: InteractionReply): Promise<void> {
    const map = this.pendingControls.get(session.sessionKey)
    const pending = map?.get(reply.requestId)
    if (!pending) return
    map!.delete(reply.requestId)

    const toolUseIdField = pending.toolUseId ? { toolUseID: pending.toolUseId } : {}

    if (pending.kind === 'question') {
      if (reply.cancelled || !reply.answers?.length) {
        this.writeControlSuccess(session, pending.requestId, {
          behavior: 'deny',
          message: 'The user dismissed these questions without answering. End your turn and wait for them.',
          ...toolUseIdField,
        })
        return
      }
      const answersObj: Record<string, string | string[]> = {}
      for (const entry of pending.questionEntries) {
        const answer = reply.answers.find((a) => a.questionId === entry.id)
        if (!answer) continue
        const labels = answer.optionIds
          .map((oid) => {
            const match = /^choice-(\d+)$/.exec(oid)
            if (match) {
              const idx = Number(match[1]) - 1
              return entry.optionLabels[idx] ?? oid
            }
            return oid
          })
          .filter(Boolean)
        const other = answer.other?.trim()
        if (entry.multiSelect) {
          const combined = [...labels, ...(other ? [other] : [])]
          if (combined.length > 0) answersObj[entry.key] = combined
        } else {
          const single = other || labels[0]
          if (single) answersObj[entry.key] = single
        }
      }
      if (Object.keys(answersObj).length === 0) {
        this.writeControlSuccess(session, pending.requestId, {
          behavior: 'deny',
          message: 'The user dismissed these questions without answering. End your turn and wait for them.',
          ...toolUseIdField,
        })
        return
      }
      this.writeControlSuccess(session, pending.requestId, {
        behavior: 'allow',
        updatedInput: { ...pending.input, answers: answersObj },
        ...toolUseIdField,
      })
      return
    }

    if (reply.cancelled || reply.optionId === 'cancel') {
      this.writeControlSuccess(session, pending.requestId, {
        behavior: 'deny',
        message: pending.isPlan
          ? 'The user dismissed this plan without approving it. End your turn and wait for them to say what to change.'
          : 'User denied this action.',
        ...toolUseIdField,
      })
      return
    }

    const decision = reply.optionId ?? (reply.confirmed ? 'allow' : 'deny')
    if (decision === 'allow' || decision === 'allowForSession') {
      const allowPayload: Record<string, unknown> = {
        behavior: 'allow',
        updatedInput: pending.input,
        ...toolUseIdField,
      }
      if (decision === 'allowForSession' && !pending.isPlan && pending.suggestions.length > 0) {
        allowPayload.updatedPermissions = pending.suggestions.map((s) => ({
          ...s,
          destination: 'session',
        }))
      }
      this.writeControlSuccess(session, pending.requestId, allowPayload)
      return
    }

    this.writeControlSuccess(session, pending.requestId, {
      behavior: 'deny',
      message: pending.isPlan
        ? 'The user asked you to keep planning. Revise the plan and call ExitPlanMode again.'
        : 'User denied this action.',
      ...toolUseIdField,
    })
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
    const pendingCompact = this.pendingCompacts.get(session.sessionKey)
    if (pendingCompact) {
      if (type === 'system' && msg.subtype === 'compact_boundary') {
        const meta = msg.compact_metadata as Record<string, unknown> | undefined
        const preTokens = typeof meta?.pre_tokens === 'number' && Number.isFinite(meta.pre_tokens) ? Math.round(meta.pre_tokens) : undefined
        if (preTokens && preTokens > 0) pendingCompact.tokensBefore = preTokens
        return
      }
      if (type !== 'result') {
        return
      }
    } else if (type === 'system' && msg.subtype === 'compact_boundary') {
      session.emit({ type: 'status_notice', runId, text: 'Claude Code 已自动压缩上下文' })
      return
    }

    if (type === 'control_request' && typeof msg.request_id === 'string' && msg.request && typeof msg.request === 'object') {
      const requestId = msg.request_id
      const req = msg.request as Record<string, unknown>
      const subtype = String(req.subtype ?? '')

      if (subtype === 'can_use_tool') {
        const toolName = asNonEmptyString(req.tool_name) ?? 'tool'
        const input =
          req.input && typeof req.input === 'object' && !Array.isArray(req.input)
            ? (req.input as Record<string, unknown>)
            : {}
        const toolUseId = asNonEmptyString(req.tool_use_id)
        const suggestions = Array.isArray(req.permission_suggestions)
          ? req.permission_suggestions.filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object' && !Array.isArray(s)))
          : []
        const isPlan = toolName === 'ExitPlanMode'

        let map = this.pendingControls.get(session.sessionKey)
        if (!map) {
          map = new Map()
          this.pendingControls.set(session.sessionKey, map)
        }

        if (toolName === 'AskUserQuestion') {
          const { questions, entries } = parseAskUserQuestions(input)
          if (questions.length > 0) {
            map.set(requestId, {
              requestId,
              toolName,
              toolUseId,
              input,
              suggestions,
              kind: 'question',
              isPlan: false,
              questionEntries: entries,
            })
            session.emit({
              type: 'interaction_request',
              runId,
              requestId,
              kind: 'question',
              title: asNonEmptyString(req.title) ?? '需要你的选择',
              description: asNonEmptyString(req.description),
              cwd: session.cwd,
              risk: 'medium',
              questions,
            })
            return
          }
        }

        map.set(requestId, {
          requestId,
          toolName,
          toolUseId,
          input,
          suggestions,
          kind: 'approval',
          isPlan,
          questionEntries: [],
        })

        const descParts = [
          asNonEmptyString(req.description),
          asNonEmptyString(req.decision_reason),
          asNonEmptyString(req.blocked_path) ? `受限路径：${asNonEmptyString(req.blocked_path)}` : undefined,
        ].filter(Boolean)

        const options: InteractionOption[] = [
          { id: 'deny', label: isPlan ? '继续修改计划' : '拒绝', intent: 'reject_once' },
          ...(!isPlan && suggestions.length > 0
            ? [{ id: 'allowForSession', label: '本会话允许', intent: 'allow_session' as const }]
            : []),
          { id: 'allow', label: isPlan ? '批准计划' : '允许本次', intent: 'allow_once' },
        ]

        session.emit({
          type: 'interaction_request',
          runId,
          requestId,
          kind: 'approval',
          title: asNonEmptyString(req.title) ?? asNonEmptyString(req.display_name) ?? (isPlan ? '审核实施计划' : toolName),
          description: descParts.length ? descParts.join('\n') : undefined,
          command: formatClaudeApprovalCommand(toolName, input),
          cwd: session.cwd,
          risk: isPlan ? 'medium' : 'high',
          options,
        })
        return
      }

      if (subtype === 'elicitation') {
        this.writeControlSuccess(session, requestId, { action: 'decline' })
        return
      }

      this.writeControlError(session, requestId, `Unsupported control request subtype: ${subtype}`)
      return
    }

    if (type === 'control_cancel_request' && typeof msg.request_id === 'string') {
      const map = this.pendingControls.get(session.sessionKey)
      if (map?.delete(msg.request_id)) {
        session.emit({ type: 'interaction_cancelled', runId, requestId: msg.request_id })
      }
      return
    }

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
        // Text deltas have no stop reason; they may be narration before a tool call.
        if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking.length > 0) {
          session.emit({ type: 'thinking_delta', runId, delta: delta.thinking })
        }
      }
      return
    }

    if (type === 'assistant' && msg.message && typeof msg.message === 'object') {
      const messageObj = msg.message as Record<string, unknown>
      if (messageObj.usage) this.reportContextUsageFromRecord(session, messageObj.usage)
      const isApiError = Boolean(msg.is_api_error_message) || Boolean(msg.error)
      if (msg.error === 'authentication_failed') this.authFailureThisTurn.set(session, runId)
      const message = msg.message as Record<string, unknown>
      const content = Array.isArray(message.content) ? message.content : []
      if (!isApiError) {
        const text = content
          .filter((block) => block?.type === 'text' && typeof block.text === 'string')
          .map((block) => block.text as string)
          .join('')
        const usesTool = message.stop_reason === 'tool_use' || content.some((block) => block?.type === 'tool_use')
        let reply = this.replyThisTurn.get(session)
        if (!reply || reply.runId !== runId) {
          reply = { runId, text: '', sawProgress: false }
          this.replyThisTurn.set(session, reply)
        }
        if (usesTool) {
          // Claude can emit one assistant envelope per block. Stop reason classifies
          // a text-only envelope even when its tool block arrives separately.
          reply.sawProgress ||= Boolean(text.trim() || reply.text.trim())
          reply.text = ''
        } else if (text.trim()) {
          reply.text += text
        }
      }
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
      let resultContextWindow: number | undefined
      if (msg.modelUsage && typeof msg.modelUsage === 'object') {
        for (const entry of Object.values(msg.modelUsage as Record<string, unknown>)) {
          const cw = entry && typeof entry === 'object' ? (entry as Record<string, unknown>).contextWindow : undefined
          if (typeof cw === 'number' && Number.isFinite(cw) && cw > 0) {
            resultContextWindow = cw
            break
          }
        }
      }
      if (pendingCompact) {
        clearTimeout(pendingCompact.timer)
        this.pendingCompacts.delete(session.sessionKey)
        const subtype = String(msg.subtype ?? '')
        const failed = Boolean(msg.is_error) || subtype.startsWith('error')
        const resultText = typeof msg.result === 'string' ? msg.result.trim() : ''
        if (failed) {
          pendingCompact.resolve({
            ok: false,
            message: resultText || `Claude Code 上下文压缩失败 (${subtype || 'error'})`,
          })
        } else {
          const tokensBefore = pendingCompact.tokensBefore ?? session.lastContextTokens
          const usageRec = msg.usage && typeof msg.usage === 'object' ? (msg.usage as Record<string, unknown>) : undefined
          const outTok = typeof usageRec?.output_tokens === 'number' && Number.isFinite(usageRec.output_tokens)
            ? Math.round(usageRec.output_tokens)
            : undefined
          const tokensAfter = outTok !== undefined ? Math.max(2_000, outTok + 2_000) : undefined
          pendingCompact.resolve({
            ok: true,
            message: tokensBefore
              ? `上下文压缩完成（压缩前约 ${Math.round(tokensBefore / 1000)}k tokens）`
              : '上下文压缩完成',
            tokensBefore,
            tokensAfter,
            tokensAfterSource: 'estimated',
          })
        }
        return
      }
      if (session.exactContextReportedRunId !== runId && msg.usage) {
        this.reportContextUsageFromRecord(session, msg.usage, resultContextWindow)
      } else if (resultContextWindow && session.lastContextTokens) {
        this.reportContextUsage(session, {
          contextTokens: session.lastContextTokens,
          contextWindow: resultContextWindow,
          source: 'exact',
        })
      }
      const subtype = String(msg.subtype ?? '')
      const failed = Boolean(msg.is_error) || subtype.startsWith('error')
      const resultText = typeof msg.result === 'string' ? msg.result : ''
      const authFailed = this.authFailureThisTurn.get(session) === runId ||
        (failed && /not logged in|please run \/login/i.test(resultText))
      if (authFailed) {
        const message = session.routeKey?.startsWith('relay-')
          ? 'Claude Code 中转线路认证失败。请在执行主机对应的中转设置中检查 API Key、认证头类型和中转地址，然后重试。'
          : 'Claude Code 官方线路认证失败。请在 Bot 执行主机上用同一系统账号运行 `claude auth status` 检查，必要时运行 `claude auth login`，然后重试。'
        session.emit({ type: 'error', runId, code: 'auth_expired', message })
      } else if (failed) {
        const errorsArr = Array.isArray(msg.errors)
          ? msg.errors.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).filter(Boolean)
          : []
        const errMsg =
          (typeof msg.result === 'string' && msg.result.trim()) ||
          errorsArr.join('\n') ||
          session.stderrTail.join('').trim().slice(-300) ||
          `Claude Code 执行失败 (${subtype || 'error'})`
        session.emit({ type: 'error', runId, message: errMsg })
      } else {
        const state = this.replyThisTurn.get(session)
        const reply = state?.runId === runId ? state : undefined
        // Without a confirmed reply, the result can simply repeat tool narration.
        const text = reply?.text || (reply?.sawProgress ? '' : resultText)
        if (text.trim()) session.emit({ type: 'text_delta', runId, delta: text })
      }
      this.cancelPendingControls(session)
      this.replyThisTurn.delete(session)
      this.authFailureThisTurn.delete(session)
      this.startedTools.delete(session.sessionKey)
      session.busy = false
      session.activeRunId = null
      session.emit({ type: 'turn_end', runId })
    }
  }
}
