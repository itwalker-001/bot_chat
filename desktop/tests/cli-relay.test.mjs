import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-cli-relay-bundle-'))

function loadTs(relPath) {
  const outName = relPath.replace(/[^a-zA-Z0-9]/g, '_') + '.cjs'
  const outFile = path.join(bundleDir, outName)
  buildSync({
    entryPoints: [path.resolve(__dirname, relPath)],
    outfile: outFile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    alias: { '@shared': path.resolve(__dirname, '../src/shared') },
    external: ['electron', 'better-sqlite3', 'ssh2', 'node-pty'],
  })
  return require(outFile)
}

const {
  encodeOfficialModelId,
  encodeRelayModelId,
  OFFICIAL_PROFILE_ID,
  parseRoutedModelId,
  resolveEffectiveModelRoute,
} = loadTs('../src/shared/cli-relay.ts')
const { CliRelayStore, parseGeminiRestModelIds } = loadTs('../src/main/storage/cli-relay-store.ts')
const { GeminiAdapter } = loadTs('../src/main/adapters/gemini-adapter.ts')
const { AgyAdapter } = loadTs('../src/main/adapters/agy-adapter.ts')
const { ClaudeCodeAdapter } = loadTs('../src/main/adapters/claude-adapter.ts')
const { CodexAppServerAdapter } = loadTs('../src/main/adapters/codex-app-server-adapter.ts')
const { decodeExternalSessionId, encodeExternalSessionId } = loadTs('../src/main/router/chat-orchestrator.ts')
const {
  appendCliRelayModels,
  buildCliRelayModelsPayload,
  parseCliRelayModelsText,
  preserveCliRelayModelMeta,
  syncCliRelayModelRows,
} = loadTs('../src/renderer/components/cliRelayMeta.ts')

process.on('exit', () => {
  fs.rmSync(bundleDir, { recursive: true, force: true })
})

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-cli-relay-test-'))
  try {
    return fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

const remoteHost = { id: 'ssh-1', name: 'Remote', kind: 'remote', status: 'connected' }

test('CliRelayStore encrypts secrets, preserves official default, and falls back to official on relay delete', () => {
  withTempDir((dir) => {
    const cipher = {
      encrypt: (plain) => `enc:${Buffer.from(plain).toString('base64')}`,
      decrypt: (cipherText) => Buffer.from(cipherText.slice(4), 'base64').toString('utf-8'),
    }
    const store = new CliRelayStore(dir, cipher)

    const initial = store.getPublicConfig('ssh-1', 'gemini')
    assert.equal(initial.activeProfileId, OFFICIAL_PROFILE_ID)
    assert.equal(initial.coexistInModelPicker, true)
    assert.deepEqual(initial.relays, [])

    const saved = store.save('ssh-1', 'gemini', {
      activeProfileId: 'micu-1',
      coexistInModelPicker: true,
      relays: [
        {
          id: 'micu-1',
          name: '米醋',
          baseUrl: 'https://www.micuapi.ai/',
          secret: 'sk-super-secret',
          models: ['gemini-3.8-flash', 'gemini-3.8-flash'],
        },
      ],
    })
    assert.equal(saved.activeProfileId, 'micu-1')
    assert.equal(saved.relays[0].baseUrl, 'https://www.micuapi.ai')
    assert.equal(saved.relays[0].hasSecret, true)
    assert.equal(JSON.stringify(saved).includes('sk-super-secret'), false)
    assert.deepEqual(saved.relays[0].models, ['gemini-3.8-flash'])

    const diskRaw = fs.readFileSync(path.join(dir, 'cli-relays.json'), 'utf-8')
    assert.equal(diskRaw.includes('sk-super-secret'), false)

    store.save('ssh-1', 'gemini', {
      activeProfileId: 'micu-1',
      coexistInModelPicker: true,
      relays: [
        {
          id: 'micu-1',
          name: '米醋',
          baseUrl: 'https://www.micuapi.ai',
          secret: '',
          hasSecret: true,
          models: ['gemini-3.8-flash', 'gemini-2.5-pro'],
        },
      ],
    })
    const resolved = store.getResolvedConfig('ssh-1', 'gemini')
    assert.equal(resolved.relays[0].secret, 'sk-super-secret')

    const afterDelete = store.save('ssh-1', 'gemini', {
      activeProfileId: OFFICIAL_PROFILE_ID,
      coexistInModelPicker: true,
      relays: [],
    })
    assert.equal(afterDelete.activeProfileId, OFFICIAL_PROFILE_ID)

    assert.throws(
      () =>
        store.save('ssh-1', 'gemini', {
          activeProfileId: OFFICIAL_PROFILE_ID,
          coexistInModelPicker: true,
          relays: [{ id: 'bad', name: '官方', baseUrl: 'https://www.micuapi.ai', secret: 'sk-1', models: [] }],
        }),
      /官方/,
    )
  })
})

test('routing helpers handle official, relay, legacy bare inheritance, and deleted relays', () => {
  assert.deepEqual(parseRoutedModelId('official:gemini-4-neon'), { route: 'official', rawModelId: 'gemini-4-neon' })
  assert.deepEqual(parseRoutedModelId('relay:micu:gemini-3.8-flash'), {
    route: 'relay',
    relayId: 'micu',
    rawModelId: 'gemini-3.8-flash',
  })
  assert.deepEqual(parseRoutedModelId('gemini-2.5-pro'), { route: 'inherit', rawModelId: 'gemini-2.5-pro' })

  assert.deepEqual(resolveEffectiveModelRoute('official:auto', 'micu', ['micu']), {
    mode: 'official',
    routeKey: 'official',
    rawModelId: 'auto',
  })

  assert.deepEqual(resolveEffectiveModelRoute('relay:micu:gemini-3.8-flash', 'official', ['micu']), {
    mode: 'relay',
    relayId: 'micu',
    routeKey: 'relay-micu',
    rawModelId: 'gemini-3.8-flash',
  })

  assert.deepEqual(resolveEffectiveModelRoute('auto', 'micu', ['micu']), {
    mode: 'relay',
    relayId: 'micu',
    routeKey: 'relay-micu',
    rawModelId: 'auto',
  })

  assert.throws(() => resolveEffectiveModelRoute('relay:deleted:foo', 'official', ['micu']), /不存在/)
})

test('GeminiAdapter isolates official and custom relay processes and merges model catalog', async () => {
  await withTempDir(async (dir) => {
    const store = new CliRelayStore(dir)
    store.save('ssh-1', 'gemini', {
      activeProfileId: 'micu',
      coexistInModelPicker: true,
      relays: [
        {
          id: 'micu',
          name: '米醋',
          baseUrl: 'https://www.micuapi.ai',
          secret: 'sk-gemini-micu',
          models: ['gemini-3.8-flash'],
        },
      ],
    })

    const fakeSsh = {
      isConnected: () => true,
      resolveRemotePath: async () => '/usr/bin',
      execCommand: async (_id, cmd) => {
        if (cmd.includes('--list-models')) {
          assert.equal(cmd.includes('GEMINI_CLI_AUTH_OVERRIDE'), true)
          return { code: 0, stdout: 'auto (Auto)\ngemini-2.5-pro (Gemini 2.5 Pro)\n', stderr: '' }
        }
        return { code: 0, stdout: '', stderr: '' }
      },
    }

    class TestGemini extends GeminiAdapter {
      spec(input) {
        return this.buildSpawnSpec(input)
      }
    }
    const adapter = new TestGemini(fakeSsh, store)
    try {
      const models = await adapter.listModels(remoteHost)
      assert.equal(models[0].id, encodeRelayModelId('micu', 'gemini-3.8-flash'))
      assert.equal(models[0].provider, '米醋')
      assert.equal(models.some((m) => m.id === encodeOfficialModelId('auto') && m.provider === '官方'), true)

      const officialSpec = await adapter.spec({
        host: remoteHost,
        botId: 'b1',
        sessionKey: 's1',
        cwd: '/work',
        model: 'official:gemini-2.5-pro',
        promptText: 'hi',
      })
      assert.equal(officialSpec.env.GEMINI_CLI_AUTH_OVERRIDE, 'oauth-personal')
      assert.equal(officialSpec.env.GOOGLE_GEMINI_BASE_URL, '')
      assert.equal(officialSpec.env.GEMINI_API_KEY, '')
      assert.equal(officialSpec.args.includes('gemini-2.5-pro'), true)

      const relaySpec = await adapter.spec({
        host: remoteHost,
        botId: 'b1',
        sessionKey: 's2',
        cwd: '/work',
        model: 'relay:micu:gemini-3.8-flash',
        promptText: 'hi',
      })
      assert.equal(relaySpec.env.GEMINI_CLI_AUTH_OVERRIDE, 'gemini-api-key')
      assert.equal(relaySpec.env.GOOGLE_GEMINI_BASE_URL, 'https://www.micuapi.ai')
      assert.equal(relaySpec.env.GEMINI_API_KEY, 'sk-gemini-micu')
      assert.equal(relaySpec.args.includes('gemini-3.8-flash'), true)

      store.save('ssh-1', 'gemini', {
        activeProfileId: 'micu',
        coexistInModelPicker: false,
        relays: [
          {
            id: 'micu',
            name: '米醋',
            baseUrl: 'https://www.micuapi.ai',
            secret: '',
            hasSecret: true,
            models: ['gemini-3.8-flash'],
          },
        ],
      })
      const relayOnly = await adapter.listModels(remoteHost)
      assert.deepEqual(
        relayOnly.map((m) => m.id),
        [encodeRelayModelId('micu', 'gemini-3.8-flash')],
      )
    } finally {
      await adapter.disposeAll()
    }
  })
})

test('AgyAdapter isolates official vs relay via --settings, groups efforts, and injects customModelsConfig', async () => {
  await withTempDir(async (dir) => {
    const store = new CliRelayStore(dir)
    store.save('ssh-1', 'agy', {
      activeProfileId: OFFICIAL_PROFILE_ID,
      coexistInModelPicker: true,
      relays: [
        {
          id: 'micu',
          name: '米醋',
          baseUrl: 'https://www.micuapi.ai',
          secret: 'sk-agy-micu',
          models: [
            'gemini-4-neon-low',
            'gemini-4-neon-medium',
            'gemini-4-neon-high',
            'gemini-4-neon-xhigh',
            'my-custom-model',
          ],
        },
      ],
    })

    const fakeSsh = {
      isConnected: () => true,
      resolveRemotePath: async () => '/usr/bin',
      execCommand: async () => ({
        code: 0,
        stdout: 'gemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-neon-medium\tGemini 4 Neon (Medium)\n',
        stderr: '',
      }),
    }

    class TestAgy extends AgyAdapter {
      spec(input) {
        return this.buildSpawnSpec(input)
      }
      pendingConfig(sessionKey) {
        return this.pendingSessionConfigs?.get(sessionKey)
      }
    }
    const adapter = new TestAgy(fakeSsh, store)
    try {
      const models = await adapter.listModels(remoteHost)
      assert.equal(models[0].id, encodeOfficialModelId('gemini-4-neon'))
      assert.equal(models[0].provider, '官方')
      const relayNeon = models.find((m) => m.id === encodeRelayModelId('micu', 'gemini-4-neon'))
      assert.ok(relayNeon)
      assert.deepEqual(relayNeon.supportedEfforts, ['low', 'medium', 'high', 'xhigh'])

      const officialSpec = await adapter.spec({
        host: remoteHost,
        botId: 'b1',
        sessionKey: 's1',
        cwd: '/work',
        model: encodeOfficialModelId('gemini-4-neon'),
        thinkingLevel: 'high',
        promptText: 'hi',
      })
      const offSettingsIdx = officialSpec.args.indexOf('--settings')
      assert.equal(officialSpec.args[offSettingsIdx + 1], '{"modelProvider":""}')
      assert.equal(officialSpec.env.GOOGLE_GEMINI_BASE_URL, '')
      assert.equal(officialSpec.env.GEMINI_API_KEY, '')

      const relaySpec = await adapter.spec({
        host: remoteHost,
        botId: 'b1',
        sessionKey: 's2',
        cwd: '/work',
        model: encodeRelayModelId('micu', 'gemini-4-neon'),
        thinkingLevel: 'xhigh',
        promptText: 'hi',
      })
      const relaySettings = JSON.parse(relaySpec.args[relaySpec.args.indexOf('--settings') + 1])
      assert.equal(relaySettings.modelProvider, 'gemini')
      assert.equal(relaySettings.customModelsConfig, undefined)
      const resolvedModel =
        relaySpec.args.includes('--model')
          ? relaySpec.args[relaySpec.args.indexOf('--model') + 1]
          : adapter.pendingConfig('s2')?.concreteModel
      assert.equal(resolvedModel, 'gemini-4-neon-xhigh')
      assert.equal(relaySpec.env.GOOGLE_GEMINI_BASE_URL, 'https://www.micuapi.ai')
      assert.equal(relaySpec.env.GEMINI_API_KEY, 'sk-agy-micu')

      const customSpec = await adapter.spec({
        host: remoteHost,
        botId: 'b1',
        sessionKey: 's3',
        cwd: '/work',
        model: encodeRelayModelId('micu', 'my-custom-model'),
        promptText: 'hi',
      })
      const customSettings = JSON.parse(customSpec.args[customSpec.args.indexOf('--settings') + 1])
      assert.equal(
        customSettings.customModelsConfig.customModels['my-custom-model'].modelName,
        'gemini-api://https://www.micuapi.ai/models/my-custom-model',
      )
    } finally {
      await adapter.disposeAll()
    }
  })
})

test('ClaudeCodeAdapter isolates official OAuth vs relay CLAUDE_CONFIG_DIR and supports auth header modes', async () => {
  await withTempDir(async (dir) => {
    const store = new CliRelayStore(dir)
    store.save('ssh-1', 'claude-code', {
      activeProfileId: 'micu-vip1',
      coexistInModelPicker: true,
      relays: [
        {
          id: 'micu-vip1',
          name: '米醋 Claude',
          baseUrl: 'https://www.micuapi.ai',
          secret: 'sk-cc-1',
          models: [],
          authHeaderMode: 'api-key',
        },
        {
          id: 'micu-vip2',
          name: '米醋 VIP2',
          baseUrl: 'https://www.micuapi.ai',
          secret: 'sk-cc-2',
          models: ['gpt-5.4'],
          authHeaderMode: 'auth-token',
          defaultHaikuModel: 'gpt-5.4-mini',
        },
      ],
    })

    const createdDirs = []
    const fakeSsh = {
      isConnected: () => true,
      resolveRemoteHome: async () => '/home/remote',
      resolveRemotePath: async () => '/usr/bin',
      execCommand: async (_id, cmd) => {
        if (cmd.includes('mkdir -p')) createdDirs.push(cmd)
        return { code: 0, stdout: '', stderr: '' }
      },
    }

    class TestClaude extends ClaudeCodeAdapter {
      spec(input) {
        return this.buildSpawnSpec(input)
      }
    }
    const adapter = new TestClaude(fakeSsh, store)
    try {
      const models = await adapter.listModels(remoteHost)
      assert.equal(models[0].id, encodeRelayModelId('micu-vip1', 'default'))
      assert.equal(models.some((m) => m.id === encodeOfficialModelId('sonnet') && m.provider === '官方'), true)
      assert.equal(models.some((m) => m.id === encodeRelayModelId('micu-vip2', 'gpt-5.4') && m.provider === '米醋 VIP2'), true)

      const officialSpec = await adapter.spec({
        host: remoteHost,
        botId: 'b1',
        sessionKey: 's1',
        cwd: '/work',
        model: encodeOfficialModelId('sonnet'),
        promptText: 'hi',
      })
      assert.equal(officialSpec.env.CLAUDE_CONFIG_DIR, undefined)
      assert.equal(officialSpec.env.ANTHROPIC_BASE_URL, '')
      assert.equal(officialSpec.env.ANTHROPIC_API_KEY, '')
      assert.equal(officialSpec.args.includes('--settings'), true)
      assert.equal(officialSpec.args.includes('sonnet'), true)

      const vip1Spec = await adapter.spec({
        host: remoteHost,
        botId: 'b1',
        sessionKey: 's2',
        cwd: '/work',
        model: encodeRelayModelId('micu-vip1', 'default'),
        promptText: 'hi',
      })
      assert.equal(vip1Spec.args.includes('--model'), false)
      assert.equal(vip1Spec.env.ANTHROPIC_BASE_URL, 'https://www.micuapi.ai')
      assert.equal(vip1Spec.env.ANTHROPIC_API_KEY, 'sk-cc-1')
      assert.equal(vip1Spec.env.ANTHROPIC_AUTH_TOKEN, '')
      assert.equal(vip1Spec.env.CLAUDE_CONFIG_DIR, '/home/remote/.bot_chat_remote/claude-relay/micu-vip1')
      assert.equal(createdDirs.length, 1)

      const vip2Spec = await adapter.spec({
        host: remoteHost,
        botId: 'b1',
        sessionKey: 's3',
        cwd: '/work',
        model: encodeRelayModelId('micu-vip2', 'gpt-5.4'),
        promptText: 'hi',
      })
      assert.equal(vip2Spec.args[vip2Spec.args.indexOf('--model') + 1], 'gpt-5.4')
      assert.equal(vip2Spec.env.ANTHROPIC_AUTH_TOKEN, 'sk-cc-2')
      assert.equal(vip2Spec.env.ANTHROPIC_API_KEY, '')
      assert.equal(vip2Spec.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'gpt-5.4-mini')
    } finally {
      await adapter.disposeAll()
    }
  })
})

test('external session IDs stay isolated across official and relay routes while keeping legacy official compat', () => {
  const host = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }
  const officialEncoded = encodeExternalSessionId('gemini', 'local', 'uuid-1', 'official')
  const relayEncoded = encodeExternalSessionId('gemini', 'local', 'uuid-2', 'relay-micu')

  assert.equal(decodeExternalSessionId(officialEncoded, 'gemini', host, 'official'), 'uuid-1')
  assert.equal(decodeExternalSessionId(officialEncoded, 'gemini', host, 'relay-micu'), undefined)
  assert.equal(decodeExternalSessionId(relayEncoded, 'gemini', host, 'relay-micu'), 'uuid-2')
  assert.equal(decodeExternalSessionId(relayEncoded, 'gemini', host, 'official'), undefined)

  assert.equal(decodeExternalSessionId('gemini@local::legacy-uuid', 'gemini', host, 'official'), 'legacy-uuid')
  assert.equal(decodeExternalSessionId('gemini@local::legacy-uuid', 'gemini', host, 'relay-micu'), undefined)
})

test('disabling official hides official models, blocks official routes, and requires at least one relay', async () => {
  await withTempDir(async (dir) => {
    const store = new CliRelayStore(dir)
    assert.throws(
      () =>
        store.save('ssh-1', 'claude-code', {
          officialEnabled: false,
          activeProfileId: OFFICIAL_PROFILE_ID,
          coexistInModelPicker: true,
          relays: [],
        }),
      /至少需启用官方账号/,
    )

    const saved = store.save('ssh-1', 'claude-code', {
      officialEnabled: false,
      activeProfileId: OFFICIAL_PROFILE_ID,
      coexistInModelPicker: true,
      relays: [
        {
          id: 'micu-cc',
          name: '米醋 Claude',
          baseUrl: 'https://www.micuapi.ai',
          secret: 'sk-cc-only',
          models: ['claude-sonnet-5-5'],
          authHeaderMode: 'api-key',
        },
      ],
    })
    assert.equal(saved.officialEnabled, false)
    assert.equal(saved.activeProfileId, 'micu-cc')

    assert.throws(
      () => resolveEffectiveModelRoute('official:sonnet', 'micu-cc', ['micu-cc'], false),
      /已停用「官方账号」/,
    )

    const fakeSsh = {
      isConnected: () => true,
      resolveRemoteHome: async () => '/home/remote',
      resolveRemotePath: async () => '/usr/bin',
      execCommand: async () => ({ code: 0, stdout: '', stderr: '' }),
    }
    const adapter = new ClaudeCodeAdapter(fakeSsh, store)
    try {
      const models = await adapter.listModels(remoteHost)
      assert.deepEqual(
        models.map((m) => m.id),
        [encodeRelayModelId('micu-cc', 'claude-sonnet-5-5')],
      )
      assert.equal(models.some((m) => m.provider === '官方'), false)

      // Disabling a relay preserves its config/secret, falls back to official, hides it from listModels, and blocks routing to it
      const disabledRelaySaved = store.save('ssh-1', 'claude-code', {
        officialEnabled: true,
        activeProfileId: 'micu-cc',
        coexistInModelPicker: true,
        relays: [
          {
            id: 'micu-cc',
            name: '米醋 Claude',
            baseUrl: 'https://www.micuapi.ai',
            enabled: false,
            secret: '',
            hasSecret: true,
            models: ['claude-sonnet-5-5'],
            authHeaderMode: 'api-key',
          },
        ],
      })
      assert.equal(disabledRelaySaved.relays[0].enabled, false)
      assert.equal(disabledRelaySaved.relays[0].hasSecret, true)
      assert.equal(disabledRelaySaved.activeProfileId, OFFICIAL_PROFILE_ID)
      assert.throws(
        () => resolveEffectiveModelRoute('relay:micu-cc:claude-sonnet-5-5', 'official', [], true, ['micu-cc']),
        /已停用/,
      )
      const afterDisableModels = await adapter.listModels(remoteHost)
      assert.equal(afterDisableModels.some((m) => m.id.startsWith('relay:micu-cc:')), false)
      assert.equal(afterDisableModels.some((m) => m.provider === '官方'), true)
    } finally {
      await adapter.disposeAll()
    }
  })
})

test('parseGeminiRestModelIds parses Gemini /v1beta/models responses', () => {
  assert.deepEqual(
    parseGeminiRestModelIds(
      JSON.stringify({
        models: [
          { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/embedding-001', supportedGenerationMethods: ['embedContent'] },
        ],
      }),
    ),
    ['gemini-3.8-flash'],
  )
})

test('parseCliRelayModelsText and appendCliRelayModels split, trim, and deduplicate model IDs', () => {
  assert.deepEqual(parseCliRelayModelsText(' gpt-5.2-codex, gpt-5.1-codex \n\ngpt-5.2-codex\r\n claude-sonnet-4-6 '), [
    'gpt-5.2-codex',
    'gpt-5.1-codex',
    'claude-sonnet-4-6',
  ])

  const initial = ['gpt-5.2-codex']
  assert.equal(appendCliRelayModels(initial, '  gpt-5.2-codex , '), initial)
  assert.deepEqual(appendCliRelayModels(initial, 'gpt-5.1-codex\ngpt-5.2-codex, gpt-5.3-codex'), [
    'gpt-5.2-codex',
    'gpt-5.1-codex',
    'gpt-5.3-codex',
  ])
})

test('CliRelayStore persists modelMeta, validates contextWindow, and adapters apply custom labels and context windows', async () => {
  await withTempDir(async (dir) => {
    const store = new CliRelayStore(dir)
    const saved = store.save('ssh-1', 'codex', {
      officialEnabled: true,
      activeProfileId: 'micu-codex',
      coexistInModelPicker: true,
      relays: [
        {
          id: 'micu-codex',
          name: '米醋 Codex',
          baseUrl: 'https://www.micuapi.ai/v1',
          secret: 'sk-codex-1',
          models: ['vip-codex', 'gpt-5.2-codex'],
          modelMeta: {
            'vip-codex': { name: 'VIP Codex 1M', contextWindow: 1000000 },
            'stale-model': { name: 'Should Drop', contextWindow: 128000 },
          },
        },
      ],
    })
    assert.deepEqual(saved.relays[0].modelMeta, {
      'vip-codex': { name: 'VIP Codex 1M', contextWindow: 1000000 },
    })
    assert.equal(
      store.resolveConfiguredContextWindow('ssh-1', 'codex', encodeRelayModelId('micu-codex', 'vip-codex')),
      1000000,
    )
    assert.equal(
      store.resolveConfiguredContextWindow('ssh-1', 'codex', encodeRelayModelId('micu-codex', 'gpt-5.2-codex')),
      undefined,
    )

    assert.throws(
      () =>
        store.save('ssh-1', 'codex', {
          officialEnabled: true,
          activeProfileId: 'micu-codex',
          coexistInModelPicker: true,
          relays: [
            {
              id: 'micu-codex',
              name: '米醋 Codex',
              baseUrl: 'https://www.micuapi.ai/v1',
              secret: '',
              hasSecret: true,
              models: ['vip-codex'],
              modelMeta: { 'vip-codex': { contextWindow: -1 } },
            },
          ],
        }),
      /正整数/,
    )

    const fakeSsh = {
      isConnected: () => false,
      resolveRemotePath: async () => '/usr/bin',
      execCommand: async () => ({ code: 1, stdout: '', stderr: '' }),
    }
    const codexAdapter = new CodexAppServerAdapter(fakeSsh, store)
    try {
      const models = await codexAdapter.listModels(remoteHost)
      const vip = models.find((m) => m.id === encodeRelayModelId('micu-codex', 'vip-codex'))
      assert.ok(vip)
      assert.equal(vip.label, 'VIP Codex 1M')
      assert.equal(vip.contextWindow, 1000000)
    } finally {
      await codexAdapter.disposeAll()
    }

    store.save('ssh-1', 'agy', {
      officialEnabled: true,
      activeProfileId: 'micu-agy',
      coexistInModelPicker: false,
      relays: [
        {
          id: 'micu-agy',
          name: '米醋 Agy',
          baseUrl: 'https://www.micuapi.ai',
          secret: 'sk-agy-1',
          models: ['gemini-4-neon-high', 'gemini-4-neon-medium'],
          modelMeta: {
            'gemini-4-neon-high': { name: 'Neon Pro', contextWindow: 2000000 },
          },
        },
      ],
    })
    assert.equal(
      store.resolveConfiguredContextWindow('ssh-1', 'agy', encodeRelayModelId('micu-agy', 'gemini-4-neon')),
      2000000,
    )
    const agyAdapter = new AgyAdapter(fakeSsh, store)
    try {
      const models = await agyAdapter.listModels(remoteHost)
      assert.equal(models[0].label, 'Neon Pro')
      assert.equal(models[0].contextWindow, 2000000)
    } finally {
      await agyAdapter.disposeAll()
    }
  })
})

test('cliRelayMeta row helpers preserve row identities, metadata, and blank draft rows', () => {
  const rows = [
    { rowId: 'r1', id: 'gpt-5.2-codex', name: 'GPT-5.2 Codex', contextWindow: '400000' },
    { rowId: 'r2', id: '  ', name: '', contextWindow: '' },
    { rowId: 'r3', id: 'gpt-5.2-codex', name: 'Duplicate', contextWindow: '100000' },
  ]
  const payload = buildCliRelayModelsPayload(rows)
  assert.deepEqual(payload, {
    models: ['gpt-5.2-codex'],
    modelMeta: { 'gpt-5.2-codex': { name: 'GPT-5.2 Codex', contextWindow: 400000 } },
  })
  // When payload is unchanged, sync keeps existing rows (including blank draft row r2)
  assert.equal(syncCliRelayModelRows(rows, payload.models, payload.modelMeta), rows)

  // Bulk edit preserves metadata for surviving models and drops removed ones
  assert.deepEqual(preserveCliRelayModelMeta(['gpt-5.2-codex', 'o3'], payload.modelMeta), {
    'gpt-5.2-codex': { name: 'GPT-5.2 Codex', contextWindow: 400000 },
  })
  const synced = syncCliRelayModelRows(rows, ['gpt-5.2-codex', 'o3'], payload.modelMeta, () => 'new-row')
  assert.equal(synced[0].rowId, 'r1')
  assert.equal(synced[1].rowId, 'new-row')
  assert.equal(synced[1].id, 'o3')
})
