import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')

function loadTsModule(relPath) {
  const entry = fileURLToPath(new URL(relPath, import.meta.url))
  const { outputFiles } = buildSync({
    entryPoints: [entry],
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'cjs',
    write: false,
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', outputFiles[0].text)(mod, mod.exports, require)
  return mod.exports
}

const {
  CNB_RELEASES_API_URL,
  GITHUB_RELEASES_API_URL,
  compareSemver,
  extractSha256FromReleaseBody,
  isNewerVersion,
  parseCnbRelease,
  parseExpandedAssetsHtml,
  parseGitHubRelease,
  sanitizeUpdateFilename,
} = loadTsModule('../src/shared/app-updater.ts')
const { AppUpdaterService } = loadTsModule('../src/main/runtime/app-updater.ts')

function makeSha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-updater-test-'))
}

test('compareSemver & isNewerVersion handle numeric, v-prefix, and prerelease versions', () => {
  assert.equal(compareSemver('0.10.6', 'v0.10.6'), 0)
  assert.equal(compareSemver('0.10.10', '0.10.6'), 1)
  assert.equal(compareSemver('0.10.6', '0.10.10'), -1)
  assert.equal(compareSemver('1.0.0', '0.99.99'), 1)
  assert.equal(compareSemver('0.10.7-beta.1', '0.10.7'), -1)
  assert.equal(compareSemver('0.10.7-beta.2', '0.10.7-beta.1'), 1)
  assert.equal(isNewerVersion('v0.10.7', '0.10.6'), true)
  assert.equal(isNewerVersion('v0.10.6', '0.10.6'), false)
  assert.equal(isNewerVersion('v0.10.5', '0.10.6'), false)
})

test('parseCnbRelease selects platform asset, parses hash_value sha256, and defaults htmlUrl to CNB', () => {
  const exeSha = 'c'.repeat(64)
  const debSha = 'd'.repeat(64)
  const raw = {
    tag_name: 'v0.11.4',
    name: 'v0.11.4',
    body: '# Bot Chat v0.11.4',
    published_at: '2026-12-29T09:42:49Z',
    draft: false,
    assets: [
      {
        name: 'Bot.Chat-Setup-0.11.4-x64.exe',
        browser_download_url:
          'https://cnb.cool/walker.you/bot-chat/-/releases/download/v0.11.4/Bot.Chat-Setup-0.11.4-x64.exe',
        size: 112035853,
        hash_algo: 'sha256',
        hash_value: exeSha,
      },
      {
        name: 'bot-chat-desktop_0.11.4_amd64.deb',
        path: '/walker.you/bot-chat/-/releases/download/v0.11.4/bot-chat-desktop_0.11.4_amd64.deb',
        size: 107138680,
        hash_algo: 'sha256',
        hash_value: debSha,
      },
    ],
  }

  const winRelease = parseCnbRelease(raw, 'win32', 'x64')
  assert.equal(winRelease.version, '0.11.4')
  assert.equal(winRelease.htmlUrl, 'https://cnb.cool/walker.you/bot-chat/-/releases/tag/v0.11.4')
  assert.equal(winRelease.asset.name, 'Bot.Chat-Setup-0.11.4-x64.exe')
  assert.equal(winRelease.asset.sha256, exeSha)

  const linuxRelease = parseCnbRelease(raw, 'linux', 'x64')
  assert.equal(
    linuxRelease.asset.downloadUrl,
    'https://cnb.cool/walker.you/bot-chat/-/releases/download/v0.11.4/bot-chat-desktop_0.11.4_amd64.deb',
  )
  assert.equal(linuxRelease.asset.sha256, debSha)
})

test('parseGitHubRelease selects matching platform asset and extracts sha256 from digest or body', () => {
  const exeSha = 'a'.repeat(64)
  const debSha = 'b'.repeat(64)
  const raw = {
    tag_name: 'v0.10.7',
    name: 'v0.10.7',
    body: `- \`bot-chat-desktop_0.10.7_amd64.deb\`: \`${debSha}\``,
    published_at: '2026-12-25T08:00:00Z',
    html_url: 'https://github.com/itwalker-001/bot_chat/releases/tag/v0.10.7',
    draft: false,
    assets: [
      {
        name: 'Bot.Chat-Setup-0.10.7-x64.exe.blockmap',
        browser_download_url: 'https://github.com/itwalker-001/bot_chat/releases/download/v0.10.7/Bot.Chat-Setup-0.10.7-x64.exe.blockmap',
        size: 1000,
      },
      {
        name: 'Bot.Chat-Setup-0.10.7-x64.exe',
        browser_download_url: 'https://github.com/itwalker-001/bot_chat/releases/download/v0.10.7/Bot.Chat-Setup-0.10.7-x64.exe',
        size: 104000000,
        digest: `sha256:${exeSha}`,
      },
      {
        name: 'bot-chat-desktop_0.10.7_amd64.deb',
        browser_download_url: 'https://github.com/itwalker-001/bot_chat/releases/download/v0.10.7/bot-chat-desktop_0.10.7_amd64.deb',
        size: 99000000,
      },
    ],
  }

  const winRelease = parseGitHubRelease(raw, 'win32', 'x64')
  assert.equal(winRelease.version, '0.10.7')
  assert.equal(winRelease.asset.name, 'Bot.Chat-Setup-0.10.7-x64.exe')
  assert.equal(winRelease.asset.kind, 'win-exe')
  assert.equal(winRelease.asset.sha256, exeSha)

  const linuxRelease = parseGitHubRelease(raw, 'linux', 'x64')
  assert.equal(linuxRelease.asset.name, 'bot-chat-desktop_0.10.7_amd64.deb')
  assert.equal(linuxRelease.asset.kind, 'linux-deb')
  assert.equal(linuxRelease.asset.sha256, debSha)
  assert.equal(
    extractSha256FromReleaseBody('`Bot Chat-Setup-0.10.7-x64.exe`: `' + exeSha + '`', 'Bot.Chat-Setup-0.10.7-x64.exe'),
    exeSha,
  )
  assert.equal(sanitizeUpdateFilename('../evil/Bot Chat-0.10.7.exe'), 'Bot_Chat-0.10.7.exe')
})

test('parseExpandedAssetsHtml extracts download URLs when API is rate-limited', () => {
  const html = `
    <a href="/itwalker-001/bot_chat/releases/download/v0.10.7/Bot.Chat-Setup-0.10.7-x64.exe">win</a>
    <a href="/itwalker-001/bot_chat/releases/download/v0.10.7/bot-chat-desktop_0.10.7_amd64.deb">deb</a>
  `
  const win = parseExpandedAssetsHtml(html, 'v0.10.7', 'win32', 'x64')
  assert.equal(win.asset.name, 'Bot.Chat-Setup-0.10.7-x64.exe')
  assert.equal(
    win.asset.downloadUrl,
    'https://github.com/itwalker-001/bot_chat/releases/download/v0.10.7/Bot.Chat-Setup-0.10.7-x64.exe',
  )
  const linux = parseExpandedAssetsHtml(html, 'v0.10.7', 'linux', 'x64')
  assert.equal(linux.asset.name, 'bot-chat-desktop_0.10.7_amd64.deb')
})

test('AppUpdaterService: silent startup failure stays quiet, manual check surfaces error', async () => {
  const dir = makeTempDir()
  try {
    const events = []
    const updater = new AppUpdaterService({
      currentVersion: '0.10.6',
      platform: 'linux',
      arch: 'x64',
      updatesDir: dir,
      fetchImpl: async () => {
        throw new Error('network unreachable')
      },
      getSkippedVersion: () => undefined,
      setSkippedVersion: () => {},
      onStateChange: (s) => events.push(s.status),
      openPath: async () => '',
      showItemInFolder: () => {},
      quitApp: () => {},
      relaunchApp: () => {},
    })

    const silentState = await updater.checkForUpdates({ manual: false })
    assert.equal(silentState.status, 'idle')
    assert.equal(events.length, 0)

    const manualState = await updater.checkForUpdates({ manual: true })
    assert.equal(manualState.status, 'error')
    assert.match(manualState.error, /network unreachable/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('AppUpdaterService: falls back on HTTP 403 API rate limit', async () => {
  const dir = makeTempDir()
  try {
    const updater = new AppUpdaterService({
      currentVersion: '0.10.6',
      platform: 'linux',
      arch: 'x64',
      updatesDir: dir,
      apiUrl: GITHUB_RELEASES_API_URL,
      fetchImpl: async (url) => {
        if (url.includes('api.github.com')) {
          return new Response('rate limited', { status: 403 })
        }
        if (url.endsWith('/releases/latest')) {
          return {
            ok: true,
            status: 200,
            url: 'https://github.com/itwalker-001/bot_chat/releases/tag/v0.10.7',
            text: async () => '',
          }
        }
        if (url.includes('/releases/expanded_assets/v0.10.7')) {
          return new Response(
            '<a href="/itwalker-001/bot_chat/releases/download/v0.10.7/bot-chat-desktop_0.10.7_amd64.deb">deb</a>',
            { status: 200 },
          )
        }
        throw new Error(`unexpected url: ${url}`)
      },
      getSkippedVersion: () => undefined,
      setSkippedVersion: () => {},
      onStateChange: () => {},
      openPath: async () => '',
      showItemInFolder: () => {},
      quitApp: () => {},
      relaunchApp: () => {},
    })

    const state = await updater.checkForUpdates({ manual: true })
    assert.equal(state.status, 'available')
    assert.equal(state.release.version, '0.10.7')
    assert.equal(state.release.asset.name, 'bot-chat-desktop_0.10.7_amd64.deb')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('AppUpdaterService: downloads, verifies sha256, rejects tampered payload, and launches win32 installer', async () => {
  const dir = makeTempDir()
  try {
    const payload = Buffer.from('fake-windows-installer-binary-content-v0.10.7')
    const expectedSha = makeSha256(payload)
    let serveTampered = true
    let skipped = undefined
    let silentLaunchCall = null
    let openedPath = ''
    let quitCalled = false

    const updater = new AppUpdaterService({
      currentVersion: '0.10.6',
      platform: 'win32',
      arch: 'x64',
      updatesDir: dir,
      fetchImpl: async (url) => {
        if (url === CNB_RELEASES_API_URL) {
          return new Response(
            JSON.stringify({
              tag_name: 'v0.10.7',
              name: 'v0.10.7',
              body: '## v0.10.7\n- Auto update test',
              published_at: '2026-12-25T10:00:00Z',
              assets: [
                {
                  name: 'Bot.Chat-Setup-0.10.7-x64.exe',
                  browser_download_url:
                    'https://cnb.cool/walker.you/bot-chat/-/releases/download/v0.10.7/Bot.Chat-Setup-0.10.7-x64.exe',
                  size: payload.byteLength,
                  hash_algo: 'sha256',
                  hash_value: expectedSha,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const bytes = serveTampered ? Buffer.from('corrupted-bytes') : payload
        return new Response(bytes, {
          status: 200,
          headers: { 'Content-Length': String(bytes.byteLength) },
        })
      },
      getSkippedVersion: () => skipped,
      setSkippedVersion: (v) => {
        skipped = v
      },
      onStateChange: () => {},
      openPath: async (p) => {
        openedPath = p
        return ''
      },
      launchWindowsSilentInstaller: async (p, args) => {
        silentLaunchCall = { path: p, args }
      },
      showItemInFolder: () => {},
      quitApp: () => {
        quitCalled = true
      },
      relaunchApp: () => {},
    })

    const checked = await updater.checkForUpdates({ manual: true })
    assert.equal(checked.status, 'available')

    // Skip & unskip persistence
    updater.skipVersion('v0.10.7')
    assert.equal(skipped, '0.10.7')
    assert.equal(updater.getState().skippedVersion, '0.10.7')
    updater.skipVersion(undefined)
    assert.equal(skipped, undefined)

    // Tampered download is rejected and cleaned up
    const failedDownload = await updater.downloadUpdate()
    assert.equal(failedDownload.status, 'error')
    assert.match(failedDownload.error, /SHA-256/)
    assert.equal(fs.readdirSync(dir).length, 0)

    // Valid download passes SHA-256 verification
    serveTampered = false
    const downloaded = await updater.downloadUpdate()
    assert.equal(downloaded.status, 'downloaded')
    assert.equal(downloaded.verifiedSha256, expectedSha)
    assert.ok(downloaded.downloadedPath && fs.existsSync(downloaded.downloadedPath))

    // Re-check recognizes already-downloaded verified installer
    const rechecked = await updater.checkForUpdates({ manual: true })
    assert.equal(rechecked.status, 'downloaded')
    assert.equal(rechecked.downloadedPath, downloaded.downloadedPath)

    // Install on win32 launches NSIS silently with auto-restart flags and schedules quit
    const installRes = await updater.installDownloaded()
    assert.equal(installRes.ok, true)
    assert.deepEqual(silentLaunchCall, {
      path: downloaded.downloadedPath,
      args: ['--updated', '/S', '--force-run'],
    })
    assert.equal(openedPath, '')
    await new Promise((r) => setTimeout(r, 500))
    assert.equal(quitCalled, true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('AppUpdaterService: win32 falls back to openPath if silent installer spawn fails', async () => {
  const dir = makeTempDir()
  try {
    const payload = Buffer.from('fake-windows-installer-fallback-v0.10.8')
    const expectedSha = makeSha256(payload)
    let openedPath = ''
    let quitCalled = false

    const updater = new AppUpdaterService({
      currentVersion: '0.10.7',
      platform: 'win32',
      arch: 'x64',
      updatesDir: dir,
      fetchImpl: async (url) => {
        if (url === CNB_RELEASES_API_URL) {
          return new Response(
            JSON.stringify({
              tag_name: 'v0.10.8',
              name: 'v0.10.8',
              body: '',
              published_at: '2026-12-26T10:00:00Z',
              assets: [
                {
                  name: 'Bot.Chat-Setup-0.10.8-x64.exe',
                  browser_download_url:
                    'https://cnb.cool/walker.you/bot-chat/-/releases/download/v0.10.8/Bot.Chat-Setup-0.10.8-x64.exe',
                  size: payload.byteLength,
                  hash_algo: 'sha256',
                  hash_value: expectedSha,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return new Response(payload, {
          status: 200,
          headers: { 'Content-Length': String(payload.byteLength) },
        })
      },
      getSkippedVersion: () => undefined,
      setSkippedVersion: () => {},
      onStateChange: () => {},
      launchWindowsSilentInstaller: async () => {
        throw new Error('EACCES')
      },
      openPath: async (p) => {
        openedPath = p
        return ''
      },
      showItemInFolder: () => {},
      quitApp: () => {
        quitCalled = true
      },
      relaunchApp: () => {},
    })

    await updater.checkForUpdates({ manual: true })
    const downloaded = await updater.downloadUpdate()
    assert.equal(downloaded.status, 'downloaded')

    const installRes = await updater.installDownloaded()
    assert.equal(installRes.ok, true)
    assert.equal(openedPath, downloaded.downloadedPath)
    await new Promise((r) => setTimeout(r, 700))
    assert.equal(quitCalled, true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('AppUpdaterService: offline short-circuit & hard timeout prevent blocking on bad networks', async () => {
  const dir = makeTempDir()
  try {
    let fetchCount = 0
    const updater = new AppUpdaterService({
      currentVersion: '0.10.6',
      platform: 'linux',
      arch: 'x64',
      updatesDir: dir,
      isOnline: () => false,
      silentCheckTimeoutMs: 60,
      checkTimeoutMs: 80,
      fetchImpl: async () => {
        fetchCount += 1
        // Intentionally never resolves and ignores AbortSignal to simulate a blackholed socket/proxy
        return new Promise(() => {})
      },
      getSkippedVersion: () => undefined,
      setSkippedVersion: () => {},
      onStateChange: () => {},
      openPath: async () => '',
      showItemInFolder: () => {},
      quitApp: () => {},
      relaunchApp: () => {},
    })

    // Offline silent startup check skips network completely
    const offlineState = await updater.checkForUpdates({ manual: false })
    assert.equal(offlineState.status, 'idle')
    assert.equal(fetchCount, 0)

    // Manual check still attempts network and fails fast via hard timeout even if AbortSignal is ignored
    const started = Date.now()
    const timedOut = await updater.checkForUpdates({ manual: true })
    const elapsed = Date.now() - started
    assert.equal(fetchCount, 1)
    assert.equal(timedOut.status, 'error')
    assert.match(timedOut.error, /超时/)
    assert.ok(elapsed < 1000, `expected fast timeout, got ${elapsed}ms`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('AppUpdaterService: download connect timeout, mid-stream stall timeout, and dispose abort', async () => {
  const dir = makeTempDir()
  try {
    let mode = 'hang-connect'
    const updater = new AppUpdaterService({
      currentVersion: '0.10.6',
      platform: 'linux',
      arch: 'x64',
      updatesDir: dir,
      downloadConnectTimeoutMs: 70,
      downloadIdleTimeoutMs: 70,
      downloadTimeoutMs: 5_000,
      fetchImpl: async (url, init) => {
        if (url === CNB_RELEASES_API_URL) {
          return new Response(
            JSON.stringify({
              tag_name: 'v0.10.7',
              name: 'v0.10.7',
              body: '',
              published_at: '2026-12-25T10:00:00Z',
              assets: [
                {
                  name: 'bot-chat-desktop_0.10.7_amd64.deb',
                  browser_download_url:
                    'https://cnb.cool/walker.you/bot-chat/-/releases/download/v0.10.7/bot-chat-desktop_0.10.7_amd64.deb',
                  size: 1024,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        if (mode === 'hang-connect') {
          return new Promise(() => {})
        }
        if (mode === 'stall-stream') {
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([1, 2, 3, 4]))
              // Never enqueues again and never closes -> simulates mid-download stall
            },
          })
          return new Response(stream, { status: 200, headers: { 'Content-Length': '1024' } })
        }
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted')
            err.name = 'AbortError'
            reject(err)
          })
        })
      },
      getSkippedVersion: () => undefined,
      setSkippedVersion: () => {},
      onStateChange: () => {},
      openPath: async () => '',
      showItemInFolder: () => {},
      quitApp: () => {},
      relaunchApp: () => {},
    })

    const checked = await updater.checkForUpdates({ manual: true })
    assert.equal(checked.status, 'available')

    // 1. Connect timeout fails fast (< 1s instead of 5s total timeout)
    const t0 = Date.now()
    const connectFailed = await updater.downloadUpdate()
    assert.equal(connectFailed.status, 'error')
    assert.match(connectFailed.error, /超时/)
    assert.ok(Date.now() - t0 < 1000)

    // 2. Mid-stream stall fails fast and removes partial file
    mode = 'stall-stream'
    const t1 = Date.now()
    const stallFailed = await updater.downloadUpdate()
    assert.equal(stallFailed.status, 'error')
    assert.match(stallFailed.error, /无响应|超时/)
    assert.ok(Date.now() - t1 < 1000)
    assert.equal(fs.readdirSync(dir).length, 0)

    // 3. dispose() immediately aborts in-flight download
    mode = 'wait-abort'
    const pendingDownload = updater.downloadUpdate()
    await new Promise((r) => setTimeout(r, 20))
    updater.dispose()
    await pendingDownload
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('AppUpdaterService: prefers incremental app.asar.gz when nativeCompat matches and falls back on mismatch or corruption', async () => {
  const zlib = await import('node:zlib')
  const dir = makeTempDir()
  try {
    // Build a valid minimal ASAR-like binary (Chromium Pickle header: uint32(4), uint32(32), ...) >= 1024 bytes
    const validAsar = Buffer.alloc(2048, 0x20)
    validAsar.writeUInt32LE(4, 0)
    validAsar.writeUInt32LE(32, 4)
    const validAsarGz = zlib.gzipSync(validAsar)
    const validAsarGzSha = makeSha256(validAsarGz)

    const corruptAsarGz = zlib.gzipSync(Buffer.from('not-an-asar-archive'))
    const corruptAsarGzSha = makeSha256(corruptAsarGz)

    const fakeTargetAsar = path.join(dir, 'resources', 'app.asar')
    fs.mkdirSync(path.dirname(fakeTargetAsar), { recursive: true })

    const makeReleaseJson = (asarGzBytes, asarSha, compat) => ({
      tag_name: 'v0.11.9',
      name: 'v0.11.9',
      body: `Native-Compat: ${compat}\nbot-chat-app-0.11.9.asar.gz: ${asarSha}`,
      published_at: '2026-12-30T10:00:00Z',
      assets: [
        {
          name: 'Bot.Chat-Setup-0.11.9-x64.exe',
          path: '/walker.you/bot-chat/-/releases/download/v0.11.9/Bot.Chat-Setup-0.11.9-x64.exe',
          size: 100_000_000,
        },
        {
          name: 'bot-chat-app-0.11.9.asar.gz',
          path: '/walker.you/bot-chat/-/releases/download/v0.11.9/bot-chat-app-0.11.9.asar.gz',
          size: asarGzBytes.byteLength,
          hash_algo: 'sha256',
          hash_value: asarSha,
        },
      ],
    })

    // Case 1: Native-Compat mismatch -> falls back to full win-exe installer
    const mismatchUpdater = new AppUpdaterService({
      currentVersion: '0.11.8',
      platform: 'win32',
      arch: 'x64',
      updatesDir: path.join(dir, 'u1'),
      asarPath: fakeTargetAsar,
      nativeCompat: 'el35.0.0-bs11.8.1-np1.1.0',
      fetchImpl: async () =>
        new Response(JSON.stringify(makeReleaseJson(validAsarGz, validAsarGzSha, 'el36.0.0-bs11.8.1-np1.1.0')), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      getSkippedVersion: () => undefined,
      setSkippedVersion: () => {},
      onStateChange: () => {},
      openPath: async () => '',
      showItemInFolder: () => {},
      quitApp: () => {},
      relaunchApp: () => {},
    })
    const mismatchState = await mismatchUpdater.checkForUpdates({ manual: true })
    assert.equal(mismatchState.release?.updateMode, 'full')
    assert.equal(mismatchState.release?.asset?.kind, 'win-exe')

    // Case 2: Native-Compat matches -> selects asar-gz, downloads, extracts, validates header, applies update
    let appliedPaths = null
    const okUpdater = new AppUpdaterService({
      currentVersion: '0.11.8',
      platform: 'win32',
      arch: 'x64',
      updatesDir: path.join(dir, 'u2'),
      asarPath: fakeTargetAsar,
      nativeCompat: 'el35.0.0-bs11.8.1-np1.1.0',
      fetchImpl: async (url) => {
        if (url === CNB_RELEASES_API_URL) {
          return new Response(
            JSON.stringify(makeReleaseJson(validAsarGz, validAsarGzSha, 'el35.0.0-bs11.8.1-np1.1.0')),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return new Response(validAsarGz, {
          status: 200,
          headers: { 'Content-Length': String(validAsarGz.byteLength) },
        })
      },
      applyAsarUpdate: async (staged, target) => {
        appliedPaths = { staged, target, size: fs.statSync(staged).size }
        return { ok: true }
      },
      getSkippedVersion: () => undefined,
      setSkippedVersion: () => {},
      onStateChange: () => {},
      openPath: async () => '',
      showItemInFolder: () => {},
      quitApp: () => {},
      relaunchApp: () => {},
    })
    const okChecked = await okUpdater.checkForUpdates({ manual: true })
    assert.equal(okChecked.release?.updateMode, 'incremental')
    assert.equal(okChecked.release?.asset?.kind, 'asar-gz')
    const okDownloaded = await okUpdater.downloadUpdate()
    assert.equal(okDownloaded.status, 'downloaded')
    const okInstall = await okUpdater.installDownloaded()
    assert.equal(okInstall.ok, true)
    assert.equal(appliedPaths?.target, fakeTargetAsar)
    assert.equal(appliedPaths?.size, validAsar.byteLength)

    // Case 3: Corrupted asar.gz fails header check and automatically falls back to full installer
    const corruptUpdater = new AppUpdaterService({
      currentVersion: '0.11.8',
      platform: 'win32',
      arch: 'x64',
      updatesDir: path.join(dir, 'u3'),
      asarPath: fakeTargetAsar,
      nativeCompat: 'el35.0.0-bs11.8.1-np1.1.0',
      fetchImpl: async (url) => {
        if (url === CNB_RELEASES_API_URL) {
          return new Response(
            JSON.stringify(makeReleaseJson(corruptAsarGz, corruptAsarGzSha, 'el35.0.0-bs11.8.1-np1.1.0')),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return new Response(corruptAsarGz, {
          status: 200,
          headers: { 'Content-Length': String(corruptAsarGz.byteLength) },
        })
      },
      getSkippedVersion: () => undefined,
      setSkippedVersion: () => {},
      onStateChange: () => {},
      openPath: async () => '',
      showItemInFolder: () => {},
      quitApp: () => {},
      relaunchApp: () => {},
    })
    await corruptUpdater.checkForUpdates({ manual: true })
    await corruptUpdater.downloadUpdate()
    const corruptInstall = await corruptUpdater.installDownloaded()
    assert.equal(corruptInstall.ok, false)
    assert.equal(corruptUpdater.getState().release?.updateMode, 'full')
    assert.equal(corruptUpdater.getState().release?.asset?.kind, 'win-exe')

    // Case 4: Windows incremental apply generates native cmd batch script with logging and restart
    let launchedCmd = null
    let quitCalled = false
    const winCmdUpdatesDir = path.join(dir, 'u4')
    const winCmdUpdater = new AppUpdaterService({
      currentVersion: '0.11.8',
      platform: 'win32',
      arch: 'x64',
      updatesDir: winCmdUpdatesDir,
      asarPath: fakeTargetAsar,
      nativeCompat: 'el35.0.0-bs11.8.1-np1.1.0',
      fetchImpl: async (url) => {
        if (url === CNB_RELEASES_API_URL) {
          return new Response(
            JSON.stringify(makeReleaseJson(validAsarGz, validAsarGzSha, 'el35.0.0-bs11.8.1-np1.1.0')),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return new Response(validAsarGz, {
          status: 200,
          headers: { 'Content-Length': String(validAsarGz.byteLength) },
        })
      },
      launchWindowsSilentInstaller: async (file, args) => {
        launchedCmd = { file, args }
      },
      getSkippedVersion: () => undefined,
      setSkippedVersion: () => {},
      onStateChange: () => {},
      openPath: async () => '',
      showItemInFolder: () => {},
      quitApp: () => {
        quitCalled = true
      },
      relaunchApp: () => {},
    })
    await winCmdUpdater.checkForUpdates({ manual: true })
    await winCmdUpdater.downloadUpdate()
    const winCmdInstall = await winCmdUpdater.installDownloaded()
    assert.equal(winCmdInstall.ok, true)
    assert.ok(launchedCmd)
    assert.match(launchedCmd.file.toLowerCase(), /cmd\.exe$/)
    assert.deepEqual(launchedCmd.args.slice(0, 3), ['/d', '/c', 'call'])
    const cmdScriptPath = launchedCmd.args[3]
    assert.equal(path.basename(cmdScriptPath), 'apply-asar-update.cmd')
    const cmdScriptBody = fs.readFileSync(cmdScriptPath, 'utf8')
    assert.match(cmdScriptBody, /copy \/y \/b "%STAGED%" "%TEMP_NEW%"/)
    assert.match(cmdScriptBody, /move \/y "%TEMP_NEW%" "%TARGET%"/)
    assert.match(cmdScriptBody, /start "" \/D "%EXE_DIR%" "%EXE%"/)
    await new Promise((r) => setTimeout(r, 450))
    assert.equal(quitCalled, true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
