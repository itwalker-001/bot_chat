import {
  OFFICIAL_PROFILE_ID,
  type ClaudeAuthHeaderMode,
  type CliAdapterRelayConfig,
  type CliAdapterRelayDraft,
  type CliRelayEngine,
  type CliRelayModelMeta,
  type CliRelayProfileDraft,
} from '@shared/cli-relay'

export interface CliEngineMeta {
  name: string
  officialDesc: string
  isolationHint: string
  urlPlaceholder: string
  modelsPlaceholder: string
  modelIdPlaceholder: string
  modelsEmptyHint: string
  micuPreset: {
    name: string
    baseUrl: string
    models: string[]
    authHeaderMode?: ClaudeAuthHeaderMode
  }
}

export interface CliRelayModelRow {
  rowId: string
  id: string
  name: string
  contextWindow: string
}

export const CLI_RELAY_ENGINE_META: Record<CliRelayEngine, CliEngineMeta> = {
  'claude-code': {
    name: 'Claude Code',
    officialDesc: '使用宿主机 ~/.claude 官方 OAuth 登录态，Bot Chat 会自动屏蔽全局中转环境变量，保证官方模式纯净可用。',
    isolationHint:
      '中转站会话使用独立 CLAUDE_CONFIG_DIR 与 --settings 隔离运行，无需执行 claude auth logout，官方账号始终完整保留。遵循中转站规范，不会自动发送探活检测请求。',
    urlPlaceholder: 'https://www.micuapi.ai，不带 /v1',
    modelsPlaceholder: '每行一个模型 ID；留空则自动提供默认模型与 sonnet / opus / haiku 别名',
    modelIdPlaceholder: '例如 claude-sonnet-4-6',
    modelsEmptyHint: '留空将自动提供默认模型与 sonnet / opus / haiku 别名；也可点击下方「添加模型」手动配置。',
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
    modelIdPlaceholder: '例如 gemini-3.8-flash',
    modelsEmptyHint: '暂未添加模型，可点击下方「添加模型」或右上角「拉取 /v1beta/models」。',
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
    modelIdPlaceholder: '例如 gpt-5.2-codex',
    modelsEmptyHint: '暂未添加模型，请点击下方「添加模型」配置中转站支持的模型 ID。',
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
    modelIdPlaceholder: '例如 gemini-4-neon-high',
    modelsEmptyHint: '支持 -low/-medium/-high/-xhigh 档位后缀，可点击下方「添加模型」或右上角「拉取 /v1beta/models」。',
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

function cloneModelMeta(raw?: Record<string, CliRelayModelMeta>): Record<string, CliRelayModelMeta> | undefined {
  if (!raw) return undefined
  const out: Record<string, CliRelayModelMeta> = {}
  let count = 0
  for (const [key, value] of Object.entries(raw)) {
    if (!value) continue
    const entry: CliRelayModelMeta = {
      ...(value.name ? { name: value.name } : {}),
      ...(value.contextWindow ? { contextWindow: value.contextWindow } : {}),
    }
    if (entry.name || entry.contextWindow) {
      out[key] = entry
      count++
    }
  }
  return count > 0 ? out : undefined
}

export function toCliRelayDraft(config: CliAdapterRelayConfig): CliAdapterRelayDraft {
  return {
    officialEnabled: config.officialEnabled !== false,
    activeProfileId: config.activeProfileId || OFFICIAL_PROFILE_ID,
    coexistInModelPicker: config.coexistInModelPicker !== false,
    relays: config.relays.map((r) => {
      const modelMeta = cloneModelMeta(r.modelMeta)
      return {
        id: r.id,
        name: r.name,
        baseUrl: r.baseUrl,
        enabled: r.enabled !== false,
        secret: '',
        hasSecret: r.hasSecret,
        models: [...r.models],
        ...(modelMeta ? { modelMeta } : {}),
        ...(r.authHeaderMode ? { authHeaderMode: r.authHeaderMode } : {}),
        ...(r.defaultSonnetModel ? { defaultSonnetModel: r.defaultSonnetModel } : {}),
        ...(r.defaultOpusModel ? { defaultOpusModel: r.defaultOpusModel } : {}),
        ...(r.defaultHaikuModel ? { defaultHaikuModel: r.defaultHaikuModel } : {}),
      }
    }),
  }
}

export function createCliModelRow(
  id = '',
  meta?: CliRelayModelMeta,
  createRowId: () => string = () => makeCliRelayId('m'),
): CliRelayModelRow {
  return {
    rowId: createRowId(),
    id,
    name: meta?.name ?? '',
    contextWindow: meta?.contextWindow ? String(meta.contextWindow) : '',
  }
}

export function buildCliRelayModelsPayload(rows: CliRelayModelRow[]): {
  models: string[]
  modelMeta?: Record<string, CliRelayModelMeta>
} {
  const seen = new Set<string>()
  const models: string[] = []
  const metaOut: Record<string, CliRelayModelMeta> = {}
  let metaCount = 0

  for (const row of rows) {
    const id = row.id.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    models.push(id)
    const name = row.name.trim()
    const cwNum = row.contextWindow.trim() ? Number(row.contextWindow.trim()) : 0
    const contextWindow = Number.isInteger(cwNum) && cwNum > 0 ? cwNum : undefined
    if (name || contextWindow) {
      metaOut[id] = {
        ...(name ? { name } : {}),
        ...(contextWindow ? { contextWindow } : {}),
      }
      metaCount++
    }
  }

  return metaCount > 0 ? { models, modelMeta: metaOut } : { models }
}

export function preserveCliRelayModelMeta(
  models: string[],
  prevMeta?: Record<string, CliRelayModelMeta>,
): Record<string, CliRelayModelMeta> | undefined {
  if (!prevMeta) return undefined
  const out: Record<string, CliRelayModelMeta> = {}
  let count = 0
  for (const id of models) {
    const meta = prevMeta[id]
    if (!meta) continue
    const entry: CliRelayModelMeta = {
      ...(meta.name?.trim() ? { name: meta.name.trim() } : {}),
      ...(meta.contextWindow && meta.contextWindow > 0 ? { contextWindow: meta.contextWindow } : {}),
    }
    if (entry.name || entry.contextWindow) {
      out[id] = entry
      count++
    }
  }
  return count > 0 ? out : undefined
}

function isSameModelPayload(
  a: { models: string[]; modelMeta?: Record<string, CliRelayModelMeta> },
  b: { models: string[]; modelMeta?: Record<string, CliRelayModelMeta> },
): boolean {
  if (a.models.length !== b.models.length) return false
  for (let i = 0; i < a.models.length; i++) {
    const id = a.models[i]
    if (id !== b.models[i]) return false
    const ma = a.modelMeta?.[id]
    const mb = b.modelMeta?.[id]
    if ((ma?.name ?? '') !== (mb?.name ?? '')) return false
    if ((ma?.contextWindow ?? 0) !== (mb?.contextWindow ?? 0)) return false
  }
  return true
}

export function syncCliRelayModelRows(
  prevRows: CliRelayModelRow[],
  models: string[],
  modelMeta?: Record<string, CliRelayModelMeta>,
  createRowId: () => string = () => makeCliRelayId('m'),
): CliRelayModelRow[] {
  const currentPayload = buildCliRelayModelsPayload(prevRows)
  const targetPayload = { models, modelMeta: preserveCliRelayModelMeta(models, modelMeta) }
  if (isSameModelPayload(currentPayload, targetPayload)) {
    return prevRows
  }
  const existingRowIdByModel = new Map<string, string>()
  for (const row of prevRows) {
    const trimmed = row.id.trim()
    if (trimmed && !existingRowIdByModel.has(trimmed)) {
      existingRowIdByModel.set(trimmed, row.rowId)
    }
  }
  const nextRows = models.map((id) => {
    const meta = modelMeta?.[id]
    return {
      rowId: existingRowIdByModel.get(id) ?? createRowId(),
      id,
      name: meta?.name ?? '',
      contextWindow: meta?.contextWindow ? String(meta.contextWindow) : '',
    }
  })
  return nextRows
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

export function appendCliRelayModels(existing: string[], raw: string): string[] {
  const incoming = parseCliRelayModelsText(raw)
  if (incoming.length === 0) return existing
  const seen = new Set(existing)
  let changed = false
  const next = [...existing]
  for (const id of incoming) {
    if (seen.has(id)) continue
    seen.add(id)
    next.push(id)
    changed = true
  }
  return changed ? next : existing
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
