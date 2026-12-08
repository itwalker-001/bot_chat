import type { PiExistingProvider, PiRelayApi, PiRelayDraft, PiRelayModel } from './ipc'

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
  configSource: PiRelayConfigSource
  otherProviders: PiExistingProvider[]
  createId: () => string
}

export interface ApplyPiMicuPresetResult {
  draft: PiRelayDraft
  configSource: PiRelayConfigSource
  otherProviders: PiExistingProvider[]
  notice: { tone: 'success' | 'warning'; text: string }
}

function createEmptyPiModel(): PiRelayModel {
  return { id: '', contextWindow: '', maxTokens: '', reasoning: false, imageInput: false }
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
  const { draft, configSource, otherProviders, createId } = input

  // When the editor currently holds auto-loaded non-BotChat host providers (e.g. magpie),
  // move them to otherProviders instead of overwriting their baseUrl/api in place.
  if (configSource === 'existing') {
    const preservedMap = new Map<string, PiExistingProvider>()
    for (const provider of otherProviders) {
      preservedMap.set(provider.providerId, provider)
    }
    for (const key of draft.keys) {
      const pid = key.providerId?.trim()
      if (!pid || preservedMap.has(pid)) continue
      preservedMap.set(pid, {
        providerId: pid,
        name: key.label.trim() || pid,
        baseUrl: draft.baseUrl,
        api: draft.api,
        hasSecret: Boolean(key.hasSecret),
        models: key.models,
      })
    }
    return {
      configSource: 'botchat',
      otherProviders: Array.from(preservedMap.values()),
      draft: {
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
        removedProviderIds: draft.removedProviderIds ?? [],
      },
      notice: {
        tone: 'success',
        text: '已载入「米醋 Pi」预设，主机原有 Provider 已保留在下方列表（保存时不会覆盖）。请填入 API Key 与模型 ID 后预览并应用。',
      },
    }
  }

  // Already configured for Micu with at least one key: append an additional Micu key.
  if (isMicuBaseUrl(draft.baseUrl) && draft.keys.length > 0) {
    const nextLabel = makeUniqueKeyLabel(
      PI_MICU_PRESET.keyLabel,
      draft.keys.map((k) => k.label),
    )
    return {
      configSource: 'botchat',
      otherProviders,
      draft: {
        ...draft,
        name: draft.name.trim() || PI_MICU_PRESET.name,
        keys: [
          ...draft.keys,
          {
            id: createId(),
            label: nextLabel,
            secret: '',
            hasSecret: false,
            models: [createEmptyPiModel()],
          },
        ],
      },
      notice: {
        tone: 'success',
        text: `已新增一把「${nextLabel}」Key，请填入 API Key 与模型 ID 后预览并应用。`,
      },
    }
  }

  const nextKeys =
    draft.keys.length > 0
      ? draft.keys
      : [
          {
            id: createId(),
            label: PI_MICU_PRESET.keyLabel,
            secret: '',
            hasSecret: false,
            models: [createEmptyPiModel()],
          },
        ]

  return {
    configSource: 'botchat',
    otherProviders,
    draft: {
      ...draft,
      name: PI_MICU_PRESET.name,
      baseUrl: PI_MICU_PRESET.baseUrl,
      api: PI_MICU_PRESET.api,
      keys: nextKeys,
    },
    notice: {
      tone: 'success',
      text:
        draft.keys.length > 0
          ? '已填入「米醋 Pi」预设连接参数，请核对 Key 与模型后预览并应用。'
          : '已载入「米醋 Pi」预设，请填入 API Key 与模型 ID 后预览并应用。',
    },
  }
}
