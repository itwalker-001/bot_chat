import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { buildRelay, inspectRelay, validateRelay } from '../src/main/storage/pi-relay.ts'
import { indexModelsDevPayload, matchModelsDevEntry } from '../src/main/storage/models-dev.ts'
import { applyPiMicuPreset, PI_MICU_PRESET } from '../src/shared/pi-relay-preset.ts'

const key = randomUUID()
const draft = () => ({ name: 'Relay', baseUrl: 'https://relay.example/v1', api: 'openai-completions', keys: [{ id: key, label: 'A', secret: 'secret-value', models: [{ id: 'gpt-test', contextWindow: '', maxTokens: '', reasoning: false }] }] })

test('relay edits preserve unrelated providers and top-level Pi settings', () => {
  const old = JSON.stringify({ providers: { old: { apiKey: 'retain-me', models: [{ id: 'old' }] }, [`botchat-${key}`]: { apiKey: 'prior' } }, modelOverrides: { old: {} } })
  const applied = JSON.parse(buildRelay(old, draft()))
  assert.deepEqual(applied.providers.old, { apiKey: 'retain-me', models: [{ id: 'old' }] })
  assert.deepEqual(applied.modelOverrides, { old: {} })
  assert.equal(applied.providers[`botchat-${key}`].apiKey, 'secret-value')
  assert.equal(applied.providers[`botchat-${key}`].models[0].id, 'gpt-test')
  assert.deepEqual(applied.providers[`botchat-${key}`].models[0].contextWindow, undefined)
  assert.deepEqual(inspectRelay(JSON.stringify(applied)).keys[0].hasSecret, true)
  assert.equal(JSON.stringify(inspectRelay(JSON.stringify(applied))).includes('secret-value'), false)
  const retained = JSON.parse(buildRelay(JSON.stringify(applied), { ...draft(), keys: [{ ...draft().keys[0], secret: '' }] }))
  assert.equal(retained.providers[`botchat-${key}`].apiKey, 'secret-value')
})

test('relay rejects invalid parameters and missing secrets before replacing providers', () => {
  const invalid = draft()
  invalid.keys[0].models[0].contextWindow = '12x'
  assert.throws(() => validateRelay(invalid), /正整数/)
  assert.throws(() => buildRelay('{}', { ...draft(), keys: [{ ...draft().keys[0], secret: '' }] }), /密钥/)
  assert.throws(() => buildRelay('{broken', draft()), /JSON/)
})

test('inspectRelay loads existing host providers and buildRelay updates them in place preserving extra fields', () => {
  const existingRaw = JSON.stringify({
    providers: {
      magpie: {
        name: 'magpie',
        api: 'openai-completions',
        apiKey: 'existing-host-secret',
        baseUrl: 'http://172.21.170.85:3425/v1',
        compat: { sendSessionAffinityHeaders: true },
        models: [
          {
            id: 'micu/claude-sonnet-5-5',
            name: 'Claude Sonnet 5.5',
            reasoning: true,
            input: ['text', 'image'],
            contextWindow: 1000000,
            maxTokens: 128000,
            cost: { input: 2, output: 10 },
          },
        ],
      },
      other: {
        name: 'Other Provider',
        api: 'anthropic-messages',
        apiKey: 'other-secret',
        baseUrl: 'https://other.example/v1',
        models: [{ id: 'claude-other', reasoning: false }],
      },
    },
  })

  const inspected = inspectRelay(existingRaw)
  assert.ok(inspected)
  assert.equal(inspected.source, 'existing')
  assert.equal(inspected.name, 'magpie')
  assert.equal(inspected.baseUrl, 'http://172.21.170.85:3425/v1')
  assert.equal(inspected.keys.length, 1)
  assert.equal(inspected.keys[0].providerId, 'magpie')
  assert.equal(inspected.keys[0].hasSecret, true)
  assert.equal(inspected.keys[0].models[0].id, 'micu/claude-sonnet-5-5')
  assert.equal(inspected.keys[0].models[0].contextWindow, '1000000')
  assert.equal(inspected.keys[0].models[0].reasoning, true)
  assert.equal(inspected.keys[0].models[0].imageInput, true)
  assert.equal(inspected.existingProviders?.length, 1)
  assert.equal(inspected.existingProviders?.[0].providerId, 'other')
  assert.equal(JSON.stringify(inspected).includes('existing-host-secret'), false)
  assert.equal(JSON.stringify(inspected).includes('other-secret'), false)

  const updatedRaw = buildRelay(existingRaw, {
    name: inspected.name,
    baseUrl: inspected.baseUrl,
    api: inspected.api,
    keys: [
      {
        id: inspected.keys[0].id,
        providerId: inspected.keys[0].providerId,
        label: inspected.keys[0].label,
        secret: '',
        models: [
          ...inspected.keys[0].models,
          { id: 'micu/gpt-6-sol', name: 'GPT-6 Sol', contextWindow: '1050000', maxTokens: '128000', reasoning: true, imageInput: true },
        ],
      },
    ],
  })

  const updated = JSON.parse(updatedRaw)
  assert.deepEqual(Object.keys(updated.providers).sort(), ['magpie', 'other'])
  assert.equal(updated.providers.magpie.apiKey, 'existing-host-secret')
  assert.deepEqual(updated.providers.magpie.compat, { sendSessionAffinityHeaders: true })
  assert.equal(updated.providers.magpie.models.length, 2)
  assert.equal(updated.providers.magpie.models[0].name, 'Claude Sonnet 5.5')
  assert.deepEqual(updated.providers.magpie.models[0].input, ['text', 'image'])
  assert.deepEqual(updated.providers.magpie.models[0].cost, { input: 2, output: 10 })
  assert.equal(updated.providers.magpie.models[1].id, 'micu/gpt-6-sol')
  assert.equal(updated.providers.magpie.models[1].name, 'GPT-6 Sol')
  assert.deepEqual(updated.providers.magpie.models[1].input, ['text', 'image'])
  assert.equal(updated.providers.other.apiKey, 'other-secret')
})

test('deleting an existing sibling Provider removes only the selected provider and preserves other settings', () => {
  const raw = JSON.stringify({
    providers: {
      magpie: { apiKey: 'magpie-secret', baseUrl: 'http://gateway/v1', models: [{ id: 'old' }] },
      retained: { apiKey: 'retained-secret', models: [{ id: 'retained' }] },
    },
    modelOverrides: { retained: { marker: true } },
  })
  const toSave = { ...draft(), removedProviderIds: ['magpie'] }
  const applied = JSON.parse(buildRelay(raw, toSave))
  assert.equal(Object.hasOwn(applied.providers, 'magpie'), false)
  assert.equal(applied.providers.retained.apiKey, 'retained-secret')
  assert.deepEqual(applied.modelOverrides, { retained: { marker: true } })
  assert.equal(applied.providers[`botchat-${key}`].apiKey, 'secret-value')
  assert.equal(Object.hasOwn(JSON.parse(buildRelay(raw, draft())).providers, 'magpie'), true)
  assert.throws(() => validateRelay({ ...toSave, removedProviderIds: ['magpie', 'magpie'] }), /标识无效或重复/)
})

test('models.dev lookup matches prefixed model IDs and extracts specs and capabilities', () => {
  const entries = indexModelsDevPayload({
    openai: {
      name: 'OpenAI',
      models: {
        'gpt-6-sol': {
          id: 'gpt-6-sol',
          name: 'GPT-6 Sol',
          canonical_model_id: 'openai/gpt-6-sol',
          reasoning: true,
          modalities: { input: ['text', 'image', 'pdf'], output: ['text'] },
          limit: { context: 1050000, output: 128000 },
        },
      },
    },
    deepseek: {
      name: 'DeepSeek',
      models: {
        'deepseek-chat': {
          id: 'deepseek-chat',
          name: 'DeepSeek Chat',
          reasoning: false,
          modalities: { input: ['text'], output: ['text'] },
          limit: { context: 128000, output: 8192 },
        },
      },
    },
  })

  const match1 = matchModelsDevEntry(entries, 'micu/gpt-6-sol')
  assert.ok(match1)
  assert.equal(match1.name, 'GPT-6 Sol')
  assert.equal(match1.contextWindow, '1050000')
  assert.equal(match1.maxTokens, '128000')
  assert.equal(match1.reasoning, true)
  assert.equal(match1.imageInput, true)

  const match2 = matchModelsDevEntry(entries, 'deepseek-chat')
  assert.ok(match2)
  assert.equal(match2.reasoning, false)
  assert.equal(match2.imageInput, false)
  assert.equal(match2.contextWindow, '128000')
  assert.equal(match2.maxTokens, '8192')
})

test('applyPiMicuPreset preserves existing host providers and creates a separate Bot Chat Micu provider', () => {
  const existingRaw = JSON.stringify({
    providers: {
      magpie: {
        name: 'magpie',
        api: 'openai-completions',
        apiKey: 'magpie-secret',
        baseUrl: 'http://172.21.170.85:3425/v1',
        models: [{ id: 'micu/gpt-6-sol', reasoning: true }],
      },
    },
  })

  const inspected = inspectRelay(existingRaw)
  assert.ok(inspected)
  assert.equal(inspected.source, 'existing')

  const micuKeyId = randomUUID()
  const presetResult = applyPiMicuPreset({
    draft: {
      name: inspected.name,
      baseUrl: inspected.baseUrl,
      api: inspected.api,
      keys: inspected.keys.map((k) => ({ ...k, secret: '' })),
      removedProviderIds: [],
    },
    configSource: 'existing',
    otherProviders: inspected.existingProviders ?? [],
    createId: () => micuKeyId,
  })

  assert.equal(presetResult.configSource, 'botchat')
  assert.equal(presetResult.draft.name, PI_MICU_PRESET.name)
  assert.equal(presetResult.draft.baseUrl, 'https://www.micuapi.ai/v1')
  assert.equal(presetResult.draft.api, 'openai-completions')
  assert.equal(presetResult.draft.keys.length, 1)
  assert.equal(presetResult.draft.keys[0].id, micuKeyId)
  assert.equal(presetResult.draft.keys[0].providerId, undefined)
  assert.deepEqual(presetResult.draft.removedProviderIds, [])
  assert.equal(presetResult.otherProviders.length, 1)
  assert.equal(presetResult.otherProviders[0].providerId, 'magpie')
  const presetWithPendingRemoval = applyPiMicuPreset({
    draft: { ...inspected, keys: inspected.keys.map((k) => ({ ...k, secret: '' })), removedProviderIds: ['other'] },
    configSource: 'existing',
    otherProviders: [],
    createId: randomUUID,
  })
  assert.deepEqual(presetWithPendingRemoval.draft.removedProviderIds, ['other'])

  const draftToSave = {
    ...presetResult.draft,
    keys: [
      {
        ...presetResult.draft.keys[0],
        secret: 'sk-micu-live',
        models: [{ id: 'gpt-6-sol', contextWindow: '', maxTokens: '', reasoning: true, imageInput: false }],
      },
    ],
  }
  const appliedRaw = buildRelay(existingRaw, draftToSave)
  const applied = JSON.parse(appliedRaw)
  assert.equal(applied.providers.magpie.baseUrl, 'http://172.21.170.85:3425/v1')
  assert.equal(applied.providers.magpie.apiKey, 'magpie-secret')
  assert.equal(applied.providers[`botchat-${micuKeyId}`].baseUrl, 'https://www.micuapi.ai/v1')
  assert.equal(applied.providers[`botchat-${micuKeyId}`].apiKey, 'sk-micu-live')

  const reloaded = inspectRelay(appliedRaw)
  assert.ok(reloaded)
  assert.equal(reloaded.source, 'botchat')
  assert.equal(reloaded.name, '米醋 Pi')
  assert.equal(reloaded.baseUrl, 'https://www.micuapi.ai/v1')
  assert.equal(reloaded.existingProviders?.length, 1)
  assert.equal(reloaded.existingProviders?.[0].providerId, 'magpie')

  const removedRaw = buildRelay(existingRaw, { ...draftToSave, removedProviderIds: ['magpie'] })
  const removed = JSON.parse(removedRaw)
  assert.equal(Object.hasOwn(removed.providers, 'magpie'), false)
  assert.ok(removed.providers[`botchat-${micuKeyId}`])
  assert.equal(inspectRelay(removedRaw).existingProviders?.length ?? 0, 0)
})

test('applyPiMicuPreset fills empty config and appends a uniquely named key when already on Micu', () => {
  const firstId = randomUUID()
  const secondId = randomUUID()
  const first = applyPiMicuPreset({
    draft: { name: 'Pi 中转站', baseUrl: '', api: 'openai-completions', keys: [], removedProviderIds: [] },
    configSource: 'empty',
    otherProviders: [],
    createId: () => firstId,
  })
  assert.equal(first.draft.baseUrl, 'https://www.micuapi.ai/v1')
  assert.equal(first.draft.keys.length, 1)
  assert.equal(first.draft.keys[0].label, '米醋 Pi')

  const second = applyPiMicuPreset({
    draft: first.draft,
    configSource: first.configSource,
    otherProviders: first.otherProviders,
    createId: () => secondId,
  })
  assert.equal(second.draft.keys.length, 2)
  assert.equal(second.draft.keys[1].id, secondId)
  assert.equal(second.draft.keys[1].label, '米醋 Pi 2')
})
