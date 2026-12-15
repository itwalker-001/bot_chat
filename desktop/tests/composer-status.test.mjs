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
const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-composer-status-'))

function loadTs(relPath) {
  const outName = relPath.replace(/[^a-zA-Z0-9]/g, '_') + '.cjs'
  const outFile = path.join(bundleDir, outName)
  buildSync({
    entryPoints: [path.resolve(__dirname, relPath)],
    outfile: outFile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron', 'better-sqlite3', 'ssh2', 'node-pty'],
  })
  return require(outFile)
}

const {
  parseAgyUsageJson,
  pickQuotaBuckets,
  formatQuotaDuration,
  formatQuotaResetTime,
  formatQuotaPct,
  getQuotaTone,
  resolveStatuslineSegments,
} = loadTs('../src/shared/composer-status.ts')
const { GitWorktreeService } = loadTs('../src/main/runtime/git-worktree.ts')
const {
  RelayBalanceClient,
  normalizeRelayRootUrl,
} = loadTs('../src/main/runtime/relay-balance.ts')
const { AgyAdapter } = loadTs('../src/main/adapters/agy-adapter.ts')
const { ClaudeCodeAdapter } = loadTs('../src/main/adapters/claude-adapter.ts')
const { CodexAppServerAdapter } = loadTs('../src/main/adapters/codex-app-server-adapter.ts')
const { GeminiAdapter } = loadTs('../src/main/adapters/gemini-adapter.ts')
const { PiAdapter } = loadTs('../src/main/adapters/pi-adapter.ts')
const { CliRelayStore } = loadTs('../src/main/storage/cli-relay-store.ts')

process.on('exit', () => {
  fs.rmSync(bundleDir, { recursive: true, force: true })
})

const SAMPLE_AGY_USAGE = JSON.stringify({
  status: 'SUCCESS',
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            {
              id: 'gemini-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 0.8104,
              reset_time: '2026-12-14T01:31:17Z',
            },
            {
              id: 'gemini-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 0.2417,
              reset_time: '2026-12-07T06:31:17Z',
            },
          ],
        },
        {
          name: 'Claude and GPT models',
          buckets: [
            {
              id: '3p-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 1,
              reset_time: '1970-01-01T00:00:00Z',
            },
            {
              id: '3p-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 1,
              reset_time: '1970-01-01T00:00:00Z',
            },
          ],
        },
      ],
    },
  },
})

test('parseAgyUsageJson parses buckets and drops epoch reset_time', () => {
  const snap = parseAgyUsageJson(SAMPLE_AGY_USAGE, 1000)
  assert.equal(snap.available, true)
  assert.equal(snap.fetchedAt, 1000)
  assert.equal(snap.buckets['gemini-5h']?.remainingFraction, 0.2417)
  assert.equal(snap.buckets['gemini-5h']?.resetTime, '2026-12-07T06:31:17Z')
  assert.equal(snap.buckets['3p-5h']?.remainingFraction, 1)
  assert.equal(snap.buckets['3p-5h']?.resetTime, undefined)
})

test('parseAgyUsageJson handles empty or invalid stdout gracefully', () => {
  assert.equal(parseAgyUsageJson('').available, false)
  assert.equal(parseAgyUsageJson('not json at all').available, false)
  assert.equal(parseAgyUsageJson('spinner\n' + SAMPLE_AGY_USAGE).available, true)
})

test('pickQuotaBuckets matches gemini vs 3p models and strips routed prefix', () => {
  const { buckets } = parseAgyUsageJson(SAMPLE_AGY_USAGE)

  const gem = pickQuotaBuckets(buckets, 'official:gemini-4-neon')
  assert.equal(gem.bucket5h?.id, 'gemini-5h')
  assert.equal(gem.bucketWeekly?.id, 'gemini-weekly')

  const claude = pickQuotaBuckets(buckets, 'official:claude-opus-5.5')
  assert.equal(claude.bucket5h?.id, '3p-5h')
  assert.equal(claude.bucketWeekly?.id, '3p-weekly')

  const empty = pickQuotaBuckets(buckets, '')
  assert.equal(empty.bucket5h?.id, 'gemini-5h')
})

test('duration, pct, reset time, and tone helpers match statusline thresholds', () => {
  assert.equal(formatQuotaDuration(54 * 60), '54m')
  assert.equal(formatQuotaDuration(90 * 60), '1h30m')
  assert.equal(formatQuotaDuration(6 * 86400 + 19 * 3600), '6d19h')

  assert.equal(formatQuotaPct(81.04), '81%')
  assert.equal(formatQuotaPct(9.5), '9.5%')
  assert.equal(formatQuotaPct(0), '0%')

  assert.equal(getQuotaTone(50), 'ok')
  assert.equal(getQuotaTone(24), 'warn')
  assert.equal(getQuotaTone(19.9), 'danger')

  const nowMs = Date.parse('2026-12-07T05:37:17Z')
  const { resetAt, countdown } = formatQuotaResetTime('2026-12-07T06:31:17Z', false, nowMs)
  assert.ok(resetAt.length >= 5)
  assert.equal(countdown, '54m')

  const past = formatQuotaResetTime('2026-12-07T05:00:00Z', false, nowMs)
  assert.equal(past.resetAt, '')
  assert.equal(past.countdown, '')
})

test('GitWorktreeService.getCurrentBranch returns branch for git repo and false for non-git dir', async () => {
  const svc = new GitWorktreeService()
  const localHost = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }

  const repoRes = await svc.getCurrentBranch(localHost, path.resolve(__dirname, '../..'))
  assert.equal(repoRes.isGitRepo, true)
  assert.ok(typeof repoRes.branch === 'string' && repoRes.branch.length > 0)

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-non-git-'))
  try {
    const nonGitRes = await svc.getCurrentBranch(localHost, tmpDir)
    assert.equal(nonGitRes.isGitRepo, false)
    assert.equal(nonGitRes.branch, undefined)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('AgyAdapter.getQuotaUsage caches official usage and skips relay models', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-agy-quota-'))
  try {
    const relayStore = new CliRelayStore(tmpDir, {
      encrypt: (v) => v,
      decrypt: (v) => v,
    })
    relayStore.save('ssh-1', 'agy', {
      officialEnabled: true,
      activeProfileId: 'official',
      coexistInModelPicker: true,
      relays: [
        {
          id: 'relay-1',
          name: 'Relay',
          baseUrl: 'https://example.invalid',
          enabled: true,
          secret: 'sk-test',
          models: ['gemini-4-neon'],
        },
      ],
    })

    let execCount = 0
    const mockSsh = {
      isConnected: () => true,
      resolveRemotePath: async () => '/usr/local/bin:/usr/bin',
      execCommand: async () => {
        execCount++
        return { code: 0, stdout: SAMPLE_AGY_USAGE, stderr: '' }
      },
    }

    const adapter = new AgyAdapter(mockSsh, relayStore)
    adapter.setRelayBalanceClient(
      new RelayBalanceClient(async () => ({ ok: false, status: 404, json: async () => ({}), text: async () => '' })),
    )
    const remoteHost = { id: 'ssh-1', name: 'Remote', kind: 'remote', status: 'connected' }

    // Relay model must not invoke agy usage
    const relayRes = await adapter.getQuotaUsage(remoteHost, 'relay:relay-1:gemini-4-neon')
    assert.equal(relayRes.available, false)
    assert.equal(execCount, 0)

    // Official model fetches once and hits cache on second call
    const first = await adapter.getQuotaUsage(remoteHost, 'official:gemini-4-neon')
    assert.equal(first.available, true)
    assert.equal(first.buckets['gemini-5h']?.remainingFraction, 0.2417)
    assert.equal(first.segments?.length, 2)
    assert.equal(first.segments?.[0]?.kind, 'quota')
    assert.equal(execCount, 1)

    const second = await adapter.getQuotaUsage(remoteHost, 'official:gemini-4-neon')
    assert.equal(second.available, true)
    assert.equal(execCount, 1)

    // Forced refresh bypasses cache
    const forced = await adapter.getQuotaUsage(remoteHost, 'official:gemini-4-neon', true)
    assert.equal(forced.available, true)
    assert.equal(execCount, 2)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('GitWorktreeService.getCurrentBranch expands remote tilde paths', async () => {
  const cmds = []
  const svc = new GitWorktreeService({
    isConnected: () => true,
    execCommand: async (_hostId, cmd) => {
      cmds.push(cmd)
      return { code: 0, stdout: 'main\n', stderr: '' }
    },
  })
  const remoteHost = { id: 'ssh-1', name: 'Remote', kind: 'remote', status: 'connected' }
  const res = await svc.getCurrentBranch(remoteHost, '~/bot-chat')
  assert.deepEqual(res, { isGitRepo: true, branch: 'main' })
  assert.match(cmds[0], /cd -- "\$HOME"\/'bot-chat' \|\| exit 72; git /)
})

test('RelayBalanceClient normalizes URLs, supports /api/user/self and Micu billing fallback', async () => {
  assert.equal(normalizeRelayRootUrl('https://www.micuapi.ai/v1/'), 'https://www.micuapi.ai')
  assert.equal(normalizeRelayRootUrl('https://relay.example.com/v1beta'), 'https://relay.example.com')

  // 1. /api/user/self path
  let hits = 0
  const selfClient = new RelayBalanceClient(async (url) => {
    hits++
    assert.equal(url, 'https://newapi.example.com/api/user/self')
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: { quota: 12_500_000, used_quota: 2_500_000, group: 'vip' } }),
      text: async () => '',
    }
  })
  const selfSnap = await selfClient.queryBalance({ baseUrl: 'https://newapi.example.com/v1', secret: 'sk-1', relayName: 'NewAPI' })
  assert.equal(selfSnap.available, true)
  assert.equal(selfSnap.relayBalance?.source, 'user-self')
  assert.equal(selfSnap.relayBalance?.balanceUsd, 25)
  assert.equal(selfSnap.relayBalance?.usedUsd, 5)
  assert.equal(selfSnap.relayBalance?.groupName, 'vip')
  assert.deepEqual(
    resolveStatuslineSegments(selfSnap).map((s) => (s.kind === 'metric' ? `${s.label}:${s.value}` : s.label)),
    ['已用:$5.00', '余额:$25.00'],
  )
  // Cache hit
  await selfClient.queryBalance({ baseUrl: 'https://newapi.example.com/v1', secret: 'sk-1', relayName: 'NewAPI' })
  assert.equal(hits, 1)

  // 2. Fallback to billing endpoints (Micu style)
  const requestedUrls = []
  const billingClient = new RelayBalanceClient(async (url) => {
    requestedUrls.push(url)
    if (url.endsWith('/api/user/self')) {
      return { ok: false, status: 401, json: async () => ({}), text: async () => '' }
    }
    if (url.endsWith('/v1/dashboard/billing/subscription')) {
      return { ok: true, status: 200, json: async () => ({ hard_limit_usd: 100 }), text: async () => '' }
    }
    if (url.endsWith('/v1/dashboard/billing/usage')) {
      return { ok: true, status: 200, json: async () => ({ total_usage: 1234 }), text: async () => '' }
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' }
  })
  const billingSnap = await billingClient.queryBalance({ baseUrl: 'https://www.micuapi.ai/v1', secret: 'sk-micu', relayName: 'Micu' })
  assert.equal(billingSnap.available, true)
  assert.equal(billingSnap.relayBalance?.source, 'billing')
  assert.equal(billingSnap.relayBalance?.usedUsd, 12.34)
  assert.equal(billingSnap.relayBalance?.balanceUsd, 87.66)
  assert.deepEqual(
    resolveStatuslineSegments(billingSnap).map((s) => (s.kind === 'metric' ? `${s.label}:${s.value}` : s.label)),
    ['已用:$12.34', '余额:$87.66'],
  )
  assert.ok(requestedUrls.includes('https://www.micuapi.ai/v1/dashboard/billing/subscription'))
  assert.ok(requestedUrls.includes('https://www.micuapi.ai/v1/dashboard/billing/usage'))
})

test('remote relay balance never reads a matching desktop service', async () => {
  let desktopHits = 0
  let remoteHits = 0
  const balanceResponse = (quota) => ({
    ok: true,
    status: 200,
    json: async () => ({ success: true, data: { quota, used_quota: 0 } }),
    text: async () => '',
  })
  const client = new RelayBalanceClient(async () => {
    desktopHits++
    return balanceResponse(500_000)
  })
  const input = { baseUrl: 'http://127.0.0.1:3425/v1', secret: 'same-key', cacheScope: 'remote-host' }
  const remote = await client.queryBalance({
    ...input,
    hostFetch: async () => {
      remoteHits++
      return balanceResponse(1_000_000)
    },
  })
  assert.equal(remote.relayBalance?.balanceUsd, 2)
  assert.equal(remoteHits, 1)
  assert.equal(desktopHits, 0)

  const unavailable = await client.queryBalance({ ...input, hostFetch: null })
  assert.equal(unavailable.available, false)
  assert.equal(desktopHits, 0)
})

test('all five adapters expose unified statusline segments via getQuotaUsage', async () => {
  const { EventEmitter } = await import('node:events')
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-all-adapters-statusline-'))
  try {
    const relayStore = new CliRelayStore(tmpDir, { encrypt: (v) => v, decrypt: (v) => v })
    for (const engine of ['agy', 'claude-code', 'codex', 'gemini']) {
      relayStore.save('ssh-1', engine, {
        officialEnabled: true,
        activeProfileId: 'micu',
        coexistInModelPicker: true,
        relays: [
          {
            id: 'micu',
            name: 'Micu',
            baseUrl: 'https://www.micuapi.ai/v1',
            enabled: true,
            secret: 'sk-micu',
            models: ['test-model'],
          },
        ],
      })
    }

    const mockBalanceClient = new RelayBalanceClient(async (url) => {
      if (url.endsWith('/api/user/self')) return { ok: false, status: 401, json: async () => ({}), text: async () => '' }
      if (url.endsWith('/v1/dashboard/billing/subscription')) return { ok: true, status: 200, json: async () => ({ hard_limit_usd: 50 }), text: async () => '' }
      if (url.endsWith('/v1/dashboard/billing/usage')) return { ok: true, status: 200, json: async () => ({ total_usage: 500 }), text: async () => '' }
      return { ok: false, status: 404, json: async () => ({}), text: async () => '' }
    })

    const mockSsh = {
      isConnected: () => true,
      execStream: async () => {
        const stream = new EventEmitter()
        stream.setEncoding = () => {}
        stream.close = () => {}
        stream.end = (payload) => {
          queueMicrotask(() => {
            const body = payload.includes('/api/user/self')
              ? '{}\n401'
              : payload.includes('/subscription')
                ? '{"hard_limit_usd":50}\n200'
                : '{"total_usage":500}\n200'
            stream.emit('data', body)
            stream.emit('close', 0)
          })
        }
        return stream
      },
      execCommand: async (_hostId, cmd) => {
        if (cmd.includes('models.json')) {
          return {
            code: 0,
            stdout: JSON.stringify({
              providers: {
                micu: { name: 'Micu', baseUrl: 'https://www.micuapi.ai/v1', apiKey: 'sk-micu', models: [{ id: 'gpt-5' }] },
                official: { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-oa', models: [{ id: 'gpt-4o' }] },
              },
            }),
            stderr: '',
          }
        }
        return { code: 1, stdout: '', stderr: '' }
      },
    }

    const host = { id: 'ssh-1', name: 'Remote', kind: 'remote', status: 'connected' }
    const adapters = [
      { adapter: new AgyAdapter(mockSsh, relayStore), model: 'relay:micu:test-model' },
      { adapter: new ClaudeCodeAdapter(mockSsh, relayStore), model: 'relay:micu:test-model' },
      { adapter: new CodexAppServerAdapter(mockSsh, relayStore), model: 'relay:micu:test-model' },
      { adapter: new GeminiAdapter(mockSsh, relayStore), model: 'relay:micu:test-model' },
      { adapter: new PiAdapter(mockSsh), model: 'micu:gpt-5' },
    ]

    for (const { adapter, model } of adapters) {
      adapter.setRelayBalanceClient(mockBalanceClient)
      const snap = await adapter.getQuotaUsage(host, model, true)
      assert.equal(snap.available, true, `${adapter.id} should report available relay balance`)
      assert.deepEqual(
        resolveStatuslineSegments(snap).map((s) => (s.kind === 'metric' ? `${s.label}:${s.value}` : s.label)),
        ['已用:$5.00', '余额:$45.00'],
        `${adapter.id} should emit unified metric segments`,
      )
    }

    // Pi official host should be skipped
    const pi = new PiAdapter(mockSsh)
    pi.setRelayBalanceClient(mockBalanceClient)
    const piOfficial = await pi.getQuotaUsage(host, 'official:gpt-4o', true)
    assert.equal(piOfficial.available, false)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('PiAdapter queries remote SSH curl and skips empty-model providers when model is omitted', async () => {
  const { EventEmitter } = await import('node:events')
  let desktopHits = 0
  const desktopClient = new RelayBalanceClient(async () => {
    desktopHits++
    return { ok: true, status: 200, json: async () => ({ success: true, data: { quota: 500_000, used_quota: 0 } }), text: async () => '' }
  })

  const sshCommands = []
  const sshStdinPayloads = []
  const mockSsh = {
    isConnected: () => true,
    execCommand: async (_hostId, cmd) => {
      if (cmd.includes('models.json')) {
        return {
          code: 0,
          stdout: JSON.stringify({
            providers: {
              magpie: { name: 'magpie', baseUrl: 'http://172.21.170.85:3425/v1', apiKey: 'sk-magpie', models: [] },
              'botchat-micu': {
                name: 'GPT',
                baseUrl: 'https://www.micuapi.ai/v1',
                apiKey: 'sk-micu-secret',
                models: [{ id: 'gpt-6-sol', name: 'GPT-6 Sol' }],
              },
            },
          }),
          stderr: '',
        }
      }
      return { code: 1, stdout: '', stderr: '' }
    },
    execStream: async (_hostId, cmd) => {
      sshCommands.push(cmd)
      const stream = new EventEmitter()
      stream.setEncoding = () => {}
      stream.close = () => {}
      stream.end = (payload) => {
        sshStdinPayloads.push(payload)
        queueMicrotask(() => {
          if (payload.includes('/api/user/self')) {
            stream.emit('data', '{"success":false,"message":"Unauthorized"}\n200')
          } else if (payload.includes('/v1/dashboard/billing/subscription')) {
            stream.emit('data', '{"hard_limit_usd":120}\n200')
          } else if (payload.includes('/v1/dashboard/billing/usage')) {
            stream.emit('data', '{"total_usage":2500}\n200')
          } else {
            stream.emit('data', '{}\n404')
          }
          stream.emit('close', 0)
        })
      }
      return stream
    },
  }

  const host = { id: 'ssh-62', name: '172.21.170.62', kind: 'remote', status: 'connected' }
  const pi = new PiAdapter(mockSsh)
  pi.setRelayBalanceClient(desktopClient)

  // Omitting model should skip magpie (models: []) and pick botchat-micu.
  const snap = await pi.getQuotaUsage(host, undefined, true)
  assert.equal(snap.available, true)
  assert.equal(snap.relayBalance?.source, 'billing')
  assert.equal(snap.relayBalance?.usedUsd, 25)
  assert.equal(snap.relayBalance?.balanceUsd, 95)
  assert.equal(snap.relayBalance?.relayName, 'GPT')
  assert.equal(desktopHits, 0)
  // Secret must never appear in the remote shell command string
  assert.ok(sshCommands.length >= 2)
  assert.equal(sshCommands.length, sshStdinPayloads.length)
  assert.ok(sshCommands.every((c) => !c.includes('sk-micu-secret')))
  assert.ok(sshStdinPayloads.some((p) => p.includes('https://www.micuapi.ai/v1/dashboard/billing/subscription')))
})
