export type CliRelayEngine = 'claude-code' | 'gemini' | 'agy' | 'codex'

export type ClaudeAuthHeaderMode = 'api-key' | 'auth-token'

export const CLI_RELAY_ENGINES: CliRelayEngine[] = ['claude-code', 'gemini', 'agy', 'codex']

export const OFFICIAL_PROFILE_ID = 'official'
export const OFFICIAL_MODEL_PREFIX = 'official:'
export const RELAY_MODEL_PREFIX = 'relay:'

export interface CliRelayModelMeta {
  name?: string
  contextWindow?: number
}

export interface CliRelayProfile {
  id: string
  name: string
  baseUrl: string
  enabled?: boolean
  hasSecret: boolean
  models: string[]
  modelMeta?: Record<string, CliRelayModelMeta>
  authHeaderMode?: ClaudeAuthHeaderMode
  defaultSonnetModel?: string
  defaultOpusModel?: string
  defaultHaikuModel?: string
}

export interface CliRelayProfileDraft extends Omit<CliRelayProfile, 'hasSecret'> {
  secret: string
  hasSecret?: boolean
}

export interface CliAdapterRelayDiagnostics {
  agyAdminSettingsConflict?: boolean
  agyAdminSettingsPath?: string
  geminiEnvDetected?: boolean
  claudeSettingsEnvDetected?: boolean
}

export interface CliAdapterRelayConfig {
  engine: CliRelayEngine
  officialEnabled: boolean
  activeProfileId: string
  coexistInModelPicker: boolean
  relays: CliRelayProfile[]
  diagnostics?: CliAdapterRelayDiagnostics
}

export interface CliAdapterRelayDraft {
  officialEnabled: boolean
  activeProfileId: string
  coexistInModelPicker: boolean
  relays: CliRelayProfileDraft[]
}

export interface ParsedRoutedModel {
  route: 'inherit' | 'official' | 'relay'
  relayId?: string
  rawModelId: string
}

export interface ResolvedModelRoute {
  mode: 'official' | 'relay'
  relayId?: string
  routeKey: string
  rawModelId: string
}

export function isCliRelayEngine(engine: string): engine is CliRelayEngine {
  return engine === 'claude-code' || engine === 'gemini' || engine === 'agy' || engine === 'codex'
}

export function encodeOfficialModelId(rawModelId: string): string {
  const trimmed = rawModelId.trim()
  return trimmed ? `${OFFICIAL_MODEL_PREFIX}${trimmed}` : ''
}

export function encodeRelayModelId(relayId: string, rawModelId: string): string {
  const rid = relayId.trim()
  const mid = rawModelId.trim()
  if (!rid || !mid) return mid
  return `${RELAY_MODEL_PREFIX}${rid}:${mid}`
}

export function parseRoutedModelId(model?: string): ParsedRoutedModel {
  const trimmed = model?.trim() ?? ''
  if (!trimmed) {
    return { route: 'inherit', rawModelId: '' }
  }
  if (trimmed.startsWith(OFFICIAL_MODEL_PREFIX)) {
    return {
      route: 'official',
      rawModelId: trimmed.slice(OFFICIAL_MODEL_PREFIX.length).trim(),
    }
  }
  if (trimmed.startsWith(RELAY_MODEL_PREFIX)) {
    const rest = trimmed.slice(RELAY_MODEL_PREFIX.length)
    const sep = rest.indexOf(':')
    if (sep > 0) {
      return {
        route: 'relay',
        relayId: rest.slice(0, sep).trim(),
        rawModelId: rest.slice(sep + 1).trim(),
      }
    }
  }
  return { route: 'inherit', rawModelId: trimmed }
}

export function stripRoutedModelPrefix(model?: string): string {
  return parseRoutedModelId(model).rawModelId
}

export function resolveEffectiveModelRoute(
  model: string | undefined,
  activeProfileId: string,
  relayIds: string[],
  officialEnabled = true,
  disabledRelayIds: string[] = [],
): ResolvedModelRoute {
  const parsed = parseRoutedModelId(model)
  const validRelaySet = new Set(relayIds)
  const disabledRelaySet = new Set(disabledRelayIds)

  if (parsed.route === 'official') {
    if (!officialEnabled) {
      throw new Error('当前适配器已停用「官方账号」，请在适配器设置中启用官方账号或改选已配置的中转站模型。')
    }
    return {
      mode: 'official',
      routeKey: OFFICIAL_PROFILE_ID,
      rawModelId: parsed.rawModelId,
    }
  }

  if (parsed.route === 'relay') {
    if (parsed.relayId && disabledRelaySet.has(parsed.relayId)) {
      throw new Error('所选中转站已停用，请在适配器设置中重新启用或改选其他模型。')
    }
    if (!parsed.relayId || !validRelaySet.has(parsed.relayId)) {
      throw new Error('所选中转站配置不存在或已被删除，请在模型选择器中重新选择模型。')
    }
    return {
      mode: 'relay',
      relayId: parsed.relayId,
      routeKey: `relay-${parsed.relayId}`,
      rawModelId: parsed.rawModelId,
    }
  }

  // Legacy / bare model ID inherits the currently active profile configured in Adapter Settings
  if (activeProfileId && activeProfileId !== OFFICIAL_PROFILE_ID && validRelaySet.has(activeProfileId)) {
    return {
      mode: 'relay',
      relayId: activeProfileId,
      routeKey: `relay-${activeProfileId}`,
      rawModelId: parsed.rawModelId,
    }
  }

  if (!officialEnabled) {
    if (relayIds.length > 0) {
      return {
        mode: 'relay',
        relayId: relayIds[0],
        routeKey: `relay-${relayIds[0]}`,
        rawModelId: parsed.rawModelId,
      }
    }
    throw new Error('当前适配器已停用「官方账号」且未启用任何中转站，请在适配器设置中调整。')
  }

  return {
    mode: 'official',
    routeKey: OFFICIAL_PROFILE_ID,
    rawModelId: parsed.rawModelId,
  }
}

export function normalizeRelayBaseUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, '')
}
