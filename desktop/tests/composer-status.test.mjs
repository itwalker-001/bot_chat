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
} = loadTs('../src/shared/composer-status.ts')
const { GitWorktreeService } = loadTs('../src/main/runtime/git-worktree.ts')
const { AgyAdapter } = loadTs('../src/main/adapters/agy-adapter.ts')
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
    const remoteHost = { id: 'ssh-1', name: 'Remote', kind: 'remote', status: 'connected' }

    // Relay model must not invoke agy usage
    const relayRes = await adapter.getQuotaUsage(remoteHost, 'relay:relay-1:gemini-4-neon')
    assert.equal(relayRes.available, false)
    assert.equal(execCount, 0)

    // Official model fetches once and hits cache on second call
    const first = await adapter.getQuotaUsage(remoteHost, 'official:gemini-4-neon')
    assert.equal(first.available, true)
    assert.equal(first.buckets['gemini-5h']?.remainingFraction, 0.2417)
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
