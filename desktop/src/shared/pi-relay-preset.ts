import type { PiRelayApi, PiRelayDraft, PiRelayEntryDraft, PiRelayModel } from './ipc'

export interface PiRelayPresetDefinition {
  name: string
  baseUrl: string
  api: PiRelayApi
  keyLabel: string
}

export const PI_MICU_PRESET: PiRelayPresetDefinition = {
  name: '米醋 Pi',
  baseUrl: 'https://www.micuapi.ai/v1',
  api: 'openai-completions',
  keyLabel: '米醋 Pi',
}

export type PiRelayConfigSource = 'botchat' | 'existing' | 'empty'

export interface ApplyPiMicuPresetInput {
  draft: PiRelayDraft
  createId: () => string
}

export interface ApplyPiMicuPresetResult {
  draft: PiRelayDraft
  notice: { tone: 'success' | 'warning'; text: string }
}

export const PI_RELAY_API_LABELS: Record<PiRelayApi, string> = {
  'openai-completions': 'OpenAI Completions',
  'openai-responses': 'OpenAI Responses',
  'anthropic-messages': 'Anthropic Messages',
}

export function createEmptyPiModel(): PiRelayModel {
  return {
    id: '',
    api: '',
    baseUrl: '',
    forceAdaptiveThinking: false,
    contextWindow: '',
    maxTokens: '',
    reasoning: false,
    imageInput: false,
  }
}

export function hasV1Suffix(baseUrl: string): boolean {
  return /\/v1\/?$/i.test(baseUrl.trim())
}

export function stripV1Suffix(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  return trimmed.replace(/\/v1$/i, '')
}

export function isClaudeModelId(modelId: string): boolean {
  const trimmed = modelId.trim()
  if (!trimmed) return false
  const stripped = trimmed.includes('/') ? trimmed.slice(trimmed.lastIndexOf('/') + 1).trim() : trimmed
  return /^claude([-_.\s]|$)/i.test(stripped)
}

export function parseClaudeVersion(modelId: string): { major: number; minor: number } | null {
  const trimmed = modelId.trim()
  if (!trimmed) return null
  const stripped = trimmed.includes('/') ? trimmed.slice(trimmed.lastIndexOf('/') + 1).trim() : trimmed
  const match = stripped.match(/^claude-[a-z]+-(\d+)(?:[-.](\d{1,2}))?(?:$|[-_.])/i)
  if (!match) return null
  const major = Number(match[1])
  const minor = match[2] !== undefined ? Number(match[2]) : 0
  if (!Number.isFinite(major) || !Number.isFinite(minor)) return null
  return { major, minor }
}

export function needsAnthropicAdaptiveThinking(modelId: string): boolean {
  const ver = parseClaudeVersion(modelId)
  if (!ver) return false
  return ver.major >= 5 || (ver.major === 4 && ver.minor >= 6)
}

export function disallowsAnthropicTemperature(modelId: string): boolean {
  const ver = parseClaudeVersion(modelId)
  if (!ver) return false
  return ver.major >= 5 || (ver.major === 4 && ver.minor >= 7)
}

export function resolveModelApiOverridePatch(
  currentModel: PiRelayModel,
  nextApi: PiRelayApi | '',
  relayBaseUrl: string,
  relayApi?: PiRelayApi,
): Partial<PiRelayModel> {
  const patch: Partial<PiRelayModel> = { api: nextApi }
  const currentBase = currentModel.baseUrl?.trim() ?? ''
  const relayHasV1 = hasV1Suffix(relayBaseUrl)
  const strippedRelayBase = relayHasV1 ? stripV1Suffix(relayBaseUrl) : ''
  const effectiveNextApi = nextApi || relayApi
  if (nextApi === 'anthropic-messages') {
    if (!currentBase && strippedRelayBase) {
      patch.baseUrl = strippedRelayBase
    }
    if (needsAnthropicAdaptiveThinking(currentModel.id)) {
      patch.forceAdaptiveThinking = true
    }
  } else {
    if (strippedRelayBase && currentBase.replace(/\/+$/, '') === strippedRelayBase) {
      patch.baseUrl = ''
    }
    if (effectiveNextApi !== 'anthropic-messages' && currentModel.forceAdaptiveThinking) {
      patch.forceAdaptiveThinking = false
    }
  }
  return patch
}

export function createBlankPiRelay(createId: () => string, name = 'Pi 中转站'): PiRelayEntryDraft {
  return {
    id: createId(),
    name,
    baseUrl: '',
    api: 'openai-completions',
    keys: [],
  }
}

function isMicuBaseUrl(baseUrl: string): boolean {
  const trimmed = baseUrl.trim()
  if (!trimmed) return false
  try {
    const hostname = new URL(trimmed).hostname.toLowerCase()
    return hostname === 'micuapi.ai' || hostname.endsWith('.micuapi.ai')
  } catch {
    return trimmed.toLowerCase().includes('micuapi.ai')
  }
}

function makeUniqueKeyLabel(baseLabel: string, existingLabels: string[]): string {
  const used = new Set(existingLabels.map((item) => item.trim()).filter(Boolean))
  if (!used.has(baseLabel)) return baseLabel
  let suffix = 2
  while (used.has(`${baseLabel} ${suffix}`)) suffix += 1
  return `${baseLabel} ${suffix}`
}

export function applyPiMicuPreset(input: ApplyPiMicuPresetInput): ApplyPiMicuPresetResult {
  const { draft, createId } = input
  const relays = draft.relays ?? []

  // Already have a Micu relay: append an additional key to it instead of adding a second relay.
  const micuRelay = relays.find((relay) => isMicuBaseUrl(relay.baseUrl))
  if (micuRelay) {
    const nextLabel = makeUniqueKeyLabel(
      PI_MICU_PRESET.keyLabel,
      micuRelay.keys.map((k) => k.label),
    )
    return {
      draft: {
        ...draft,
        relays: relays.map((relay) =>
          relay.id === micuRelay.id
            ? {
                ...relay,
                keys: [
                  ...relay.keys,
                  {
                    id: createId(),
                    label: nextLabel,
                    secret: '',
                    hasSecret: false,
                    models: [createEmptyPiModel()],
                  },
                ],
              }
            : relay,
        ),
      },
      notice: {
        tone: 'success',
        text: `已在「${micuRelay.name.trim() || PI_MICU_PRESET.name}」新增一把「${nextLabel}」Key，请填入 API Key 与模型 ID 后预览并应用。`,
      },
    }
  }

  return {
    draft: {
      ...draft,
      relays: [
        ...relays,
        {
          id: createId(),
          name: PI_MICU_PRESET.name,
          baseUrl: PI_MICU_PRESET.baseUrl,
          api: PI_MICU_PRESET.api,
          keys: [
            {
              id: createId(),
              label: PI_MICU_PRESET.keyLabel,
              secret: '',
              hasSecret: false,
              models: [createEmptyPiModel()],
            },
          ],
        },
      ],
    },
    notice: {
      tone: 'success',
      text: '已添加「米醋 Pi」中转站，请填入 API Key 与模型 ID 后预览并应用。',
    },
  }
}
