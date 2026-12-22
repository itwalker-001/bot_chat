import {
  OFFICIAL_PROFILE_ID,
  type ClaudeAuthHeaderMode,
  type CliAdapterRelayConfig,
  type CliAdapterRelayDraft,
  type CliRelayEngine,
  type CliRelayProfileDraft,
} from '@shared/cli-relay'

export interface CliEngineMeta {
  name: string
  officialDesc: string
  isolationHint: string
  urlPlaceholder: string
  modelsPlaceholder: string
  micuPreset: {
    name: string
    baseUrl: string
    models: string[]
    authHeaderMode?: ClaudeAuthHeaderMode
  }
}

export const CLI_RELAY_ENGINE_META: Record<CliRelayEngine, CliEngineMeta> = {
  'claude-code': {
    name: 'Claude Code',
    officialDesc: '使用宿主机 ~/.claude 官方 OAuth 登录态，Bot Chat 会自动屏蔽全局中转环境变量，保证官方模式纯净可用。',
    isolationHint:
      '中转站会话使用独立 CLAUDE_CONFIG_DIR 与 --settings 隔离运行，无需执行 claude auth logout，官方账号始终完整保留。遵循中转站规范，不会自动发送探活检测请求。',
    urlPlaceholder: 'https://www.micuapi.ai，不带 /v1',
    modelsPlaceholder: '每行一个模型 ID；留空则自动提供默认模型与 sonnet / opus / haiku 别名',
    micuPreset: {
      name: '米醋 Claude',
      baseUrl: 'https://www.micuapi.ai',
      models: [],
      authHeaderMode: 'api-key',
    },
  },
  gemini: {
    name: 'Gemini CLI',
    officialDesc: '使用宿主机 Google 账号 OAuth 登录态，启动时通过 GEMINI_CLI_AUTH_OVERRIDE=oauth-personal 隔离 ~/.gemini/.env。',
    isolationHint:
      '中转站会话按进程注入 GEMINI_CLI_AUTH_OVERRIDE=gemini-api-key、GOOGLE_GEMINI_BASE_URL 与 GEMINI_API_KEY，不改写 ~/.gemini/.env 与 settings.json，官方与中转可同时运行。',
    urlPlaceholder: 'https://www.micuapi.ai，不带 /v1',
    modelsPlaceholder: '每行一个模型 ID，例如：\ngemini-3.8-flash\ngemini-2.5-pro',
    micuPreset: {
      name: '米醋 Gemini',
      baseUrl: 'https://www.micuapi.ai',
      models: ['gemini-3.8-flash'],
    },
  },
  codex: {
    name: 'Codex',
    officialDesc: '使用宿主机 Codex 官方登录态；官方模式在会话启动时选用内置 OpenAI 提供方，不改写宿主机配置。',
    isolationHint:
      '中转站通过 codex app-server 的进程级配置覆盖设置独立的 OpenAI Responses 提供方及 API Key，不改写 ~/.codex/config.toml；官方账号保持可用。中转站需支持 Responses API。',
    urlPlaceholder: 'https://example.com/v1，支持 /responses',
    modelsPlaceholder: '每行一个模型 ID，例如：\ngpt-5.2-codex\ngpt-5.1-codex',
    micuPreset: {
      name: '米醋 Codex',
      baseUrl: 'https://www.micuapi.ai/v1',
      models: [],
    },
  },
  agy: {
    name: 'Antigravity',
    officialDesc: '使用宿主机 Antigravity 官方登录态，启动时通过 --settings {"modelProvider":""} 显式走官方通道。',
    isolationHint:
      '中转站会话按进程注入 --settings {"modelProvider":"gemini"} 与 GOOGLE_GEMINI_BASE_URL / GEMINI_API_KEY，无需 sudo，不写 /etc/antigravity/admin_settings.json，官方账号完整保留。',
    urlPlaceholder: 'https://www.micuapi.ai，不带 /v1',
    modelsPlaceholder:
      '每行一个模型 ID，支持 -low/-medium/-high/-xhigh 档位后缀，例如：\ngemini-4-neon-low\ngemini-4-neon-medium\ngemini-4-neon-high\ngemini-4-neon-xhigh',
    micuPreset: {
      name: '米醋 Antigravity',
      baseUrl: 'https://www.micuapi.ai',
      models: [
        'gemini-4-neon-low',
        'gemini-4-neon-medium',
        'gemini-4-neon-high',
        'gemini-4-neon-xhigh',
        'gemini-4-hydrogen-low',
        'gemini-4-hydrogen-medium',
        'gemini-4-hydrogen-high',
        'gemini-4-hydrogen-xhigh',
        'gemini-4-carbon-low',
        'gemini-4-carbon-medium',
        'gemini-4-carbon-high',
      ],
    },
  },
}

export function makeCliRelayId(prefix = 'relay'): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`
}

export function createEmptyCliRelay(engine: CliRelayEngine, index: number): CliRelayProfileDraft {
  return {
    id: makeCliRelayId('relay'),
    name: `中转站 ${index + 1}`,
    baseUrl: '',
    enabled: true,
    secret: '',
    hasSecret: false,
    models: [],
    ...(engine === 'claude-code' ? { authHeaderMode: 'api-key' as const } : {}),
  }
}

export function toCliRelayDraft(config: CliAdapterRelayConfig): CliAdapterRelayDraft {
  return {
    officialEnabled: config.officialEnabled !== false,
    activeProfileId: config.activeProfileId || OFFICIAL_PROFILE_ID,
    coexistInModelPicker: config.coexistInModelPicker !== false,
    relays: config.relays.map((r) => ({
      id: r.id,
      name: r.name,
      baseUrl: r.baseUrl,
      enabled: r.enabled !== false,
      secret: '',
      hasSecret: r.hasSecret,
      models: [...r.models],
      ...(r.authHeaderMode ? { authHeaderMode: r.authHeaderMode } : {}),
      ...(r.defaultSonnetModel ? { defaultSonnetModel: r.defaultSonnetModel } : {}),
      ...(r.defaultOpusModel ? { defaultOpusModel: r.defaultOpusModel } : {}),
      ...(r.defaultHaikuModel ? { defaultHaikuModel: r.defaultHaikuModel } : {}),
    })),
  }
}

export function parseCliRelayModelsText(raw: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of raw.split(/[\r\n,]+/)) {
    const trimmed = part.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

export function validateCliRelayDraft(draft: CliAdapterRelayDraft): string {
  const enabledRelays = draft.relays.filter((r) => r.enabled !== false)
  if (!draft.officialEnabled && enabledRelays.length === 0) {
    return '至少需启用官方账号或启用一个中转站'
  }
  const names = new Set<string>()
  for (const relay of draft.relays) {
    const name = relay.name.trim()
    if (!name) return '中转站名称不能为空'
    if (name === '官方') return '中转站名称不能为「官方」'
    if (names.has(name)) return `中转站名称「${name}」重复`
    names.add(name)
    const url = relay.baseUrl.trim()
    if (!/^https?:\/\/[^\s/]+(?:\/[^\s]*)?$/i.test(url)) {
      return `「${name}」请输入有效的 HTTP(S) Base URL`
    }
    if (!relay.hasSecret && !relay.secret.trim()) {
      return `请填写「${name}」的 API Key`
    }
  }
  return ''
}
