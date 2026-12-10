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

export function createEmptyPiModel(): PiRelayModel {
  return { id: '', contextWindow: '', maxTokens: '', reasoning: false, imageInput: false }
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
