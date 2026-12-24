import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildRelay, inspectRelay, validateRelay } from '../src/main/storage/pi-relay.ts'
import {
  indexModelsDevPayload,
  lookupModelFromModelsDev,
  matchModelsDevEntry,
  refreshModelsDevCache,
  resetModelsDevMemoryCache,
} from '../src/main/storage/models-dev.ts'
import { applyPiMicuPreset, createBlankPiRelay, PI_MICU_PRESET } from '../src/shared/pi-relay-preset.ts'

const model = (id) => ({ id, contextWindow: '', maxTokens: '', reasoning: false, imageInput: false })
const relay = (name = 'Relay', baseUrl = 'https://relay.example/v1', api = 'openai-completions') => ({
  id: randomUUID(), name, baseUrl, api,
  keys: [{ id: randomUUID(), label: 'A', secret: 'secret-value', models: [model('gpt-test')] }],
})
const toDraft = (config) => ({
  relays: config.relays.map((entry) => ({ ...entry, keys: entry.keys.map((key) => ({ ...key, secret: '' })) })),
})
const providerId = (entry) => `botchat-${entry.keys[0].id}`
const localProvider = {
  name: 'Local gateway',
  baseUrl: 'http://gateway.example/v1',
  api: 'openai-completions',
  apiKey: 'local-secret',
  compat: { sendSessionAffinityHeaders: true },
  models: [{ id: 'claude-test', input: ['text', 'image'], contextWindow: 200000, cost: { input: 2, output: 10 } }],
}

test('multiple Pi relays preserve their names, keys, endpoints and protocols after saving and reloading', () => {
  const primary = relay('Custom primary')
  primary.keys.push({ id: randomUUID(), label: 'B', secret: 'secondary-key', models: [model('gpt-test')] })
  const secondary = relay('Custom secondary', 'https://anthropic.example/v1', 'anthropic-messages')
  const unrelated = { apiKey: 'retain-me', modelOverrides: { old: { reasoning: false } } }
  const old = JSON.stringify({ providers: { old: unrelated }, modelOverrides: { old: {} } })
  const applied = buildRelay(old, { relays: [primary, secondary] })
  const stored = JSON.parse(applied)
  assert.deepEqual(stored.providers.old, unrelated)
  assert.deepEqual(stored.modelOverrides, { old: {} })
  assert.equal(stored.providers[providerId(primary)].models[0].contextWindow, undefined)
  const config = inspectRelay(applied)
  assert.equal(config.source, 'botchat')
  assert.deepEqual(config.relays.map(({ name, baseUrl, api, keys }) => ({ name, baseUrl, api, labels: keys.map((key) => key.label) })), [
    { name: primary.name, baseUrl: primary.baseUrl, api: primary.api, labels: ['A', 'B'] },
    { name: secondary.name, baseUrl: secondary.baseUrl, api: secondary.api, labels: ['A'] },
  ])
  assert.equal(config.relays[0].keys[0].hasSecret, true)
  assert.doesNotMatch(JSON.stringify(config), /secret-value|secondary-key|retain-me/)
  assert.deepEqual(JSON.parse(buildRelay(applied, toDraft(config))), stored)
})

test('legacy Bot Chat providers are grouped by connection and can be removed individually', () => {
  const oldId = `botchat-${randomUUID()}`
  const siblingId = `botchat-${randomUUID()}`
  const raw = JSON.stringify({ providers: {
    [oldId]: localProvider,
    [siblingId]: { ...localProvider, name: 'Sibling', baseUrl: `${localProvider.baseUrl}/` },
  } })
  const draft = toDraft(inspectRelay(raw))
  assert.equal(draft.relays.length, 1)
  assert.equal(draft.relays[0].keys.length, 2)
  draft.relays[0].keys.shift()
  draft.removedProviderIds = [oldId]
  const applied = buildRelay(raw, draft)
  assert.deepEqual(Object.keys(JSON.parse(applied).providers), [siblingId])
  assert.deepEqual(JSON.parse(buildRelay(applied, { relays: [], removedProviderIds: [siblingId] })).providers, {})
})

test('Micu preset does not replace an existing Pi provider; edits preserve its original ID and extra fields', () => {
  const untouched = { apiKey: 'untouched-secret', api: 'google-generative-ai', modelOverrides: { old: {} } }
  const raw = JSON.stringify({ providers: { untouched, local: localProvider } })
  const inspected = inspectRelay(raw)
  assert.equal(inspected.source, 'existing')
  assert.equal(inspected.relays[0].keys[0].providerId, 'local')
  assert.equal(inspected.existingProviders[0].providerId, 'untouched')
  const { draft } = applyPiMicuPreset({ draft: toDraft(inspected), createId: randomUUID })
  assert.equal(draft.relays[0].baseUrl, localProvider.baseUrl)
  const micu = draft.relays[1]
  assert.equal(micu.baseUrl, PI_MICU_PRESET.baseUrl)
  Object.assign(micu.keys[0], { secret: 'micu-placeholder', models: [model('gpt-test')] })
  draft.relays[0].keys[0].models.push(model('new-model'))
  const applied = buildRelay(raw, draft)
  const { providers } = JSON.parse(applied)
  assert.deepEqual(providers.untouched, untouched)
  assert.equal(providers.local.apiKey, localProvider.apiKey)
  assert.deepEqual(providers.local.compat, localProvider.compat)
  assert.deepEqual(providers.local.models[0].cost, localProvider.models[0].cost)
  assert.deepEqual(providers.local.models[0].input, ['text', 'image'])
  assert.equal(providers.local.models[1].id, 'new-model')
  assert.equal(providers[providerId(micu)].apiKey, 'micu-placeholder')
  const reloaded = inspectRelay(applied)
  assert.deepEqual(reloaded.relays.map((entry) => entry.name), ['Local gateway', PI_MICU_PRESET.name])
  assert.doesNotMatch(JSON.stringify(reloaded), /local-secret|micu-placeholder|untouched-secret/)
})

test('deletion is explicit and preserves other providers, including providers added since loading', () => {
  const lateId = `botchat-${randomUUID()}`
  const raw = JSON.stringify({ providers: { local: localProvider, [lateId]: localProvider } })
  const next = JSON.parse(buildRelay(raw, { relays: [], removedProviderIds: ['local'] }))
  assert.deepEqual(next.providers, { [lateId]: localProvider })
  assert.throws(() => validateRelay({ relays: [], removedProviderIds: ['local', 'local'] }), /标识无效或重复/)
  const existing = { ...relay(), keys: [{ ...relay().keys[0], providerId: 'local' }] }
  assert.throws(() => validateRelay({ relays: [existing], removedProviderIds: ['local'] }), /标记删除/)
})

test('invalid Pi relay inputs and missing keys are rejected before writing', () => {
  const entry = relay()
  entry.keys[0].models[0].contextWindow = '12x'
  assert.throws(() => validateRelay({ relays: [entry] }), /正整数/)
  const missingSecret = relay()
  missingSecret.keys[0].secret = ''
  assert.throws(() => buildRelay('{}', { relays: [missingSecret] }), /密钥/)
  assert.throws(() => buildRelay('{broken', { relays: [relay()] }), /JSON/)
  assert.throws(() => validateRelay({ relays: [relay(), relay('Duplicate', 'https://relay.example/v1/')] }), /重复/)
  assert.doesNotThrow(() => validateRelay({ relays: [relay(), relay('Responses', 'https://relay.example/v1', 'openai-responses')] }))
})

test('reusing the Micu preset appends a uniquely named key without changing the other relays', () => {
  const blank = createBlankPiRelay(randomUUID)
  const first = applyPiMicuPreset({ draft: { relays: [blank], removedProviderIds: ['legacy'] }, createId: randomUUID })
  const second = applyPiMicuPreset({ draft: first.draft, createId: randomUUID })
  assert.equal(second.draft.relays.length, 2)
  assert.equal(second.draft.relays[0], blank)
  assert.deepEqual(second.draft.relays[1].keys.map((key) => key.label), ['米醋 Pi', '米醋 Pi 2'])
  assert.deepEqual(second.draft.removedProviderIds, ['legacy'])
  assert.notEqual(second.draft.relays[1].keys[0].id, second.draft.relays[1].keys[1].id)
})

test('models.dev lookup matches prefixed model IDs and extracts specs and capabilities', () => {
  const entries = indexModelsDevPayload({
    openai: { name: 'OpenAI', models: {
      'gpt-test': {
        id: 'gpt-test', name: 'GPT Test', canonical_model_id: 'openai/gpt-test', reasoning: true,
        modalities: { input: ['text', 'image', 'pdf'], output: ['text'] }, limit: { context: 1050000, output: 128000 },
      },
    } },
    deepseek: { name: 'DeepSeek', models: {
      'deepseek-chat': {
        id: 'deepseek-chat', name: 'DeepSeek Chat', reasoning: false,
        modalities: { input: ['text'], output: ['text'] }, limit: { context: 128000, output: 8192 },
      },
    } },
  })
  const match1 = matchModelsDevEntry(entries, 'micu/gpt-test')
  assert.ok(match1)
  assert.equal(match1.name, 'GPT Test')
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

test('models.dev persists cache to disk and only refetches on force refresh', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-models-dev-'))
  const origFetch = globalThis.fetch
  let fetchCount = 0
  let version = 1
  globalThis.fetch = async () => {
    fetchCount += 1
    return new Response(
      JSON.stringify({
        openai: {
          name: 'OpenAI',
          models: {
            'gpt-cache-test': {
              id: 'gpt-cache-test',
              name: `GPT Cache v${version}`,
              limit: { context: 128000, output: 16384 },
            },
          },
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }
  try {
    resetModelsDevMemoryCache()
    const first = await lookupModelFromModelsDev('gpt-cache-test', { cacheDir: dir })
    assert.equal(first?.name, 'GPT Cache v1')
    assert.equal(fetchCount, 1)

    // Simulate app restart: clear in-memory cache; disk cache should satisfy lookup with 0 network calls.
    resetModelsDevMemoryCache()
    version = 2
    const fromDisk = await lookupModelFromModelsDev('gpt-cache-test', { cacheDir: dir })
    assert.equal(fromDisk?.name, 'GPT Cache v1')
    assert.equal(fetchCount, 1)

    // Explicit force refresh fetches new payload and updates disk cache.
    const refreshed = await refreshModelsDevCache(dir)
    assert.equal(refreshed.count, 1)
    assert.equal(fetchCount, 2)

    resetModelsDevMemoryCache()
    const afterRefresh = await lookupModelFromModelsDev('gpt-cache-test', { cacheDir: dir })
    assert.equal(afterRefresh?.name, 'GPT Cache v2')
    assert.equal(fetchCount, 2)
  } finally {
    globalThis.fetch = origFetch
    resetModelsDevMemoryCache()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
