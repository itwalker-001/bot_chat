import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import zlib from 'node:zlib'
import {
  CNB_RELEASES_API_URL,
  GITHUB_RELEASE_OWNER,
  GITHUB_RELEASE_REPO,
  GITHUB_RELEASES_LATEST_WEB_URL,
  isNewerVersion,
  normalizeSemver,
  parseCnbRelease,
  parseExpandedAssetsHtml,
  parseGitHubRelease,
  sanitizeUpdateFilename,
  type AppUpdateInstallResult,
  type AppUpdateReleaseInfo,
  type AppUpdateState,
} from '../../shared/app-updater'

export type UpdaterFetch = (input: string, init?: RequestInit) => Promise<Response>

export interface AppUpdaterOptions {
  currentVersion: string
  platform?: string
  arch?: string
  updatesDir: string
  /** Absolute path to the installed resources/app.asar when running packaged; omit in dev mode. */
  asarPath?: string
  /** Native ABI fingerprint (Electron + native modules) used to gate incremental app.asar updates. */
  nativeCompat?: string
  fetchImpl: UpdaterFetch
  isOnline?: () => boolean
  getSkippedVersion: () => string | undefined
  setSkippedVersion: (version: string | undefined) => void
  onStateChange: (state: AppUpdateState) => void
  openPath: (filePath: string) => Promise<string>
  launchWindowsSilentInstaller?: (filePath: string, args: string[]) => Promise<void>
  applyAsarUpdate?: (stagedAsarPath: string, targetAsarPath: string) => Promise<AppUpdateInstallResult>
  showItemInFolder: (filePath: string) => void
  quitApp: () => void
  relaunchApp: () => void
  apiUrl?: string
  latestWebUrl?: string
  silentCheckTimeoutMs?: number
  checkTimeoutMs?: number
  downloadConnectTimeoutMs?: number
  downloadIdleTimeoutMs?: number
  downloadTimeoutMs?: number
}

const DEFAULT_SILENT_CHECK_TIMEOUT_MS = 8_000
const DEFAULT_MANUAL_CHECK_TIMEOUT_MS = 12_000
const DEFAULT_DOWNLOAD_CONNECT_TIMEOUT_MS = 15_000
const DEFAULT_DOWNLOAD_IDLE_TIMEOUT_MS = 30_000
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000
const PROGRESS_EMIT_INTERVAL_MS = 150

class UpdaterTimeoutError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UpdaterTimeoutError'
  }
}

async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof UpdaterTimeoutError) {
    return err.message
  }
  if (err instanceof Error) {
    if (err.name === 'AbortError') return '网络请求超时或已取消，请检查网络或代理设置'
    return err.message
  }
  return String(err)
}

async function findExecutableOnPath(bin: string): Promise<string | null> {
  const pathVar = process.env.PATH || ''
  for (const dir of pathVar.split(path.delimiter)) {
    if (!dir) continue
    const full = path.join(dir, bin)
    try {
      await fs.promises.access(full, fs.constants.X_OK)
      return full
    } catch {
      // continue
    }
  }
  return null
}

function quoteShellPath(filePath: string): string {
  return `"${filePath.replace(/(["\\$`])/g, '\\$1')}"`
}

function createAbortError(): Error {
  const err = new Error('请求已取消')
  err.name = 'AbortError'
  return err
}

/**
 * Races an async operation against an AbortSignal and a hard timer so that
 * even if the underlying network stack / proxy ignores abort(), the updater never hangs.
 */
function raceWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
  options?: { signal?: AbortSignal; onTimeout?: () => void },
): Promise<T> {
  const { signal, onTimeout } = options ?? {}
  if (signal?.aborted) {
    return Promise.reject(createAbortError())
  }
  if (timeoutMs <= 0) {
    onTimeout?.()
    return Promise.reject(new UpdaterTimeoutError(timeoutMessage))
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const onAbort = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(createAbortError())
    }
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      try {
        onTimeout?.()
      } catch {
        // ignore abort callback failures
      }
      reject(new UpdaterTimeoutError(timeoutMessage))
    }, timeoutMs)

    signal?.addEventListener('abort', onAbort, { once: true })

    promise.then(
      (value) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(value)
      },
      (err) => {
        if (settled) return
        settled = true
        cleanup()
        reject(err)
      },
    )
  })
}

async function safeUnlink(filePath: string): Promise<void> {
  try {
    await fs.promises.rm(filePath, { force: true })
  } catch {
    // ignore cleanup failures
  }
}

const WIN32_NSIS_SILENT_UPDATE_ARGS = ['--updated', '/S', '--force-run']

export function resolveInstalledAsarPath(appPath?: string): string | undefined {
  if (!appPath) return undefined
  const normalized = path.resolve(appPath)
  if (!normalized.toLowerCase().endsWith('.asar')) return undefined
  try {
    // Electron patches `fs` to treat `.asar` paths as virtual archives; use `original-fs` when available.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rawFs = require('original-fs') as typeof fs
    return rawFs.existsSync(normalized) ? normalized : undefined
  } catch {
    try {
      return fs.existsSync(normalized) ? normalized : undefined
    } catch {
      return undefined
    }
  }
}

export function computeLocalNativeCompat(): string | undefined {
  const electronVersion = process.versions.electron
  if (!electronVersion) return undefined
  const readPkgVersion = (name: string): string => {
    try {
      const pkgPath = require.resolve(`${name}/package.json`)
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: unknown }
      return typeof parsed.version === 'string' && parsed.version.trim() ? parsed.version.trim() : 'unknown'
    } catch {
      return 'unknown'
    }
  }
  return `el${electronVersion}-bs${readPkgVersion('better-sqlite3')}-np${readPkgVersion('node-pty')}`
}

async function verifyAsarFileHeader(asarFilePath: string): Promise<boolean> {
  let handle: fs.promises.FileHandle | null = null
  try {
    const stat = await fs.promises.stat(asarFilePath)
    if (!stat.isFile() || stat.size < 1024) return false
    handle = await fs.promises.open(asarFilePath, 'r')
    const buf = Buffer.alloc(16)
    const { bytesRead } = await handle.read(buf, 0, 16, 0)
    if (bytesRead < 16) return false
    // Electron ASAR Chromium Pickle header: first uint32LE is 4, second uint32LE is header pickle size.
    const sizePicklePayload = buf.readUInt32LE(0)
    const headerPickleSize = buf.readUInt32LE(4)
    return sizePicklePayload === 4 && headerPickleSize > 8 && headerPickleSize < stat.size
  } catch {
    return false
  } finally {
    await handle?.close().catch(() => {})
  }
}

async function extractGzipAsar(gzPath: string, outPath: string): Promise<void> {
  const tmpOut = `${outPath}.tmp`
  await safeUnlink(tmpOut)
  try {
    await pipeline(fs.createReadStream(gzPath), zlib.createGunzip(), fs.createWriteStream(tmpOut))
    const valid = await verifyAsarFileHeader(tmpOut)
    if (!valid) {
      throw new Error('解压后的 app.asar 文件格式校验失败')
    }
    await fs.promises.rename(tmpOut, outPath)
  } catch (err) {
    await safeUnlink(tmpOut)
    throw err
  }
}

function escapeCmdValue(value: string): string {
  return value.replace(/%/g, '%%')
}

function escapePosixSingleQuoted(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

async function isDirectoryWritable(dirPath: string): Promise<boolean> {
  // On Windows, `fs.access(dir, W_OK)` ignores NTFS ACLs (returns true for Program Files).
  // Probe with an actual temp file write/unlink so both Windows ACLs and POSIX permissions are accurate.
  const probePath = path.join(dirPath, `.bot-chat-write-probe-${process.pid}-${Date.now()}.tmp`)
  try {
    await fs.promises.writeFile(probePath, '')
    await fs.promises.unlink(probePath).catch(() => {})
    return true
  } catch {
    return false
  }
}

function spawnDetachedWindowsInstaller(filePath: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(filePath, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
    let settled = false
    child.once('error', (err) => {
      if (settled) return
      settled = true
      reject(err)
    })
    child.once('spawn', () => {
      if (settled) return
      settled = true
      child.unref()
      resolve()
    })
  })
}

export class AppUpdaterService {
  private readonly opts: AppUpdaterOptions
  private readonly platform: string
  private readonly arch: string
  private state: AppUpdateState
  private checkingPromise: Promise<AppUpdateState> | null = null
  private checkAbort: AbortController | null = null
  private checkIsManual = false
  private downloadAbort: AbortController | null = null
  private downloadCancelledByUser = false
  private startupTimer: NodeJS.Timeout | null = null
  private disposed = false

  constructor(opts: AppUpdaterOptions) {
    this.opts = opts
    this.platform = opts.platform ?? process.platform
    this.arch = opts.arch ?? process.arch
    const skipped = opts.getSkippedVersion()
    this.state = {
      status: 'idle',
      currentVersion: normalizeSemver(opts.currentVersion),
      platform: this.platform,
      arch: this.arch,
      ...(skipped ? { skippedVersion: skipped } : {}),
    }
  }

  getState(): AppUpdateState {
    return { ...this.state }
  }

  private setState(patch: Partial<AppUpdateState>): AppUpdateState {
    this.state = { ...this.state, ...patch }
    const snapshot = this.getState()
    if (!this.disposed) {
      try {
        this.opts.onStateChange(snapshot)
      } catch {
        // Never allow a renderer / listener error to disrupt the updater or main process.
      }
    }
    return snapshot
  }

  scheduleStartupCheck(delayMs = 5_000): void {
    if (this.disposed) return
    this.cancelStartupCheck()
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null
      if (this.disposed) return
      void this.checkForUpdates({ manual: false }).catch(() => {
        // Startup check must never surface unhandled rejections.
      })
    }, delayMs)
    this.startupTimer.unref?.()
  }

  cancelStartupCheck(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer)
      this.startupTimer = null
    }
  }

  dispose(): void {
    this.disposed = true
    this.cancelStartupCheck()
    if (this.checkAbort) {
      this.checkAbort.abort()
      this.checkAbort = null
    }
    if (this.downloadAbort) {
      this.downloadCancelledByUser = true
      this.downloadAbort.abort()
      this.downloadAbort = null
    }
  }

  private async fetchWithDeadline<T>(
    url: string,
    init: RequestInit,
    deadlineAt: number,
    controller: AbortController,
    timeoutMessage: string,
    consume: (res: Response) => Promise<T>,
  ): Promise<T> {
    const remaining = Math.max(0, deadlineAt - Date.now())
    const task = (async () => {
      const res = await this.opts.fetchImpl(url, { ...init, signal: controller.signal })
      return consume(res)
    })()
    return raceWithTimeout(task, remaining, timeoutMessage, {
      signal: controller.signal,
      onTimeout: () => controller.abort(),
    })
  }

  private async fetchLatestRelease(
    timeoutMs: number,
    controller: AbortController,
  ): Promise<AppUpdateReleaseInfo | null> {
    const apiUrl = this.opts.apiUrl ?? CNB_RELEASES_API_URL
    const isGitHubApi = /api\.github\.com/i.test(apiUrl)
    const deadlineAt = Date.now() + timeoutMs
    const providerName = isGitHubApi ? 'GitHub' : 'CNB'
    const timeoutMessage = `连接 ${providerName} 检查更新超时，请检查网络或代理设置`
    const headers: Record<string, string> = {
      Accept: isGitHubApi ? 'application/vnd.github+json' : 'application/vnd.cnb.api+json',
      'User-Agent': `BotChat/${this.state.currentVersion}`,
    }

    const apiResult = await this.fetchWithDeadline(
      apiUrl,
      { method: 'GET', headers },
      deadlineAt,
      controller,
      timeoutMessage,
      async (res) => {
        if (res.ok) {
          const json: unknown = await res.json()
          const parseOpts = {
            allowIncremental: Boolean(this.opts.asarPath),
            localNativeCompat: this.opts.nativeCompat,
          }
          const release = isGitHubApi
            ? parseGitHubRelease(json, this.platform, this.arch, parseOpts)
            : parseCnbRelease(json, this.platform, this.arch, parseOpts)
          return { kind: 'ok' as const, release }
        }
        return { kind: 'http_error' as const, status: res.status }
      },
    )

    if (apiResult.kind === 'ok') {
      return apiResult.release
    }

    if (apiResult.status === 404) {
      return null
    }

    // Shared proxy IPs frequently hit GitHub's 60 req/hr unauthenticated API limit (403).
    // Fall back to the web redirect + expanded_assets endpoint within the same deadline budget.
    if (isGitHubApi && (apiResult.status === 403 || apiResult.status === 429)) {
      return this.fetchLatestReleaseViaWebFallback(deadlineAt, controller, timeoutMessage)
    }

    throw new Error(`${providerName} Release 检查失败 (HTTP ${apiResult.status})`)
  }

  private async fetchLatestReleaseViaWebFallback(
    deadlineAt: number,
    controller: AbortController,
    timeoutMessage: string,
  ): Promise<AppUpdateReleaseInfo | null> {
    const webUrl = this.opts.latestWebUrl ?? GITHUB_RELEASES_LATEST_WEB_URL
    const headers: Record<string, string> = {
      'User-Agent': `BotChat/${this.state.currentVersion}`,
    }
    const tagName = await this.fetchWithDeadline(
      webUrl,
      { method: 'GET', redirect: 'follow', headers },
      deadlineAt,
      controller,
      timeoutMessage,
      async (latestRes) => {
        if (!latestRes.ok) {
          throw new Error(`GitHub Release 检查失败 (HTTP ${latestRes.status})`)
        }
        const finalUrl = latestRes.url || ''
        const tagMatch = finalUrl.match(/\/releases\/tag\/([^/?#]+)/)
        return tagMatch?.[1] ? decodeURIComponent(tagMatch[1]) : null
      },
    )
    if (!tagName) return null

    const assetsUrl = `https://github.com/${GITHUB_RELEASE_OWNER}/${GITHUB_RELEASE_REPO}/releases/expanded_assets/${encodeURIComponent(tagName)}`
    const html = await this.fetchWithDeadline(
      assetsUrl,
      { method: 'GET', headers },
      deadlineAt,
      controller,
      timeoutMessage,
      async (assetsRes) => (assetsRes.ok ? await assetsRes.text() : ''),
    )
    return parseExpandedAssetsHtml(html, tagName, this.platform, this.arch)
  }

  async checkForUpdates(opts?: { manual?: boolean }): Promise<AppUpdateState> {
    const manual = Boolean(opts?.manual)

    if (this.disposed) {
      return this.getState()
    }

    // Do not interrupt an in-progress download or installation.
    if (this.state.status === 'downloading' || this.state.status === 'installing') {
      return this.getState()
    }

    // Short-circuit silent startup checks when OS reports offline to avoid pointless network waits.
    if (!manual && this.opts.isOnline) {
      try {
        if (!this.opts.isOnline()) {
          return this.getState()
        }
      } catch {
        // ignore isOnline probe errors
      }
    }

    if (this.checkingPromise) {
      if (manual && !this.checkIsManual) {
        this.checkIsManual = true
        this.setState({ status: 'checking', error: undefined, notice: undefined })
      }
      return this.checkingPromise
    }

    const prevState = this.getState()
    this.checkIsManual = manual
    const controller = new AbortController()
    this.checkAbort = controller
    const timeoutMs = manual
      ? (this.opts.checkTimeoutMs ?? DEFAULT_MANUAL_CHECK_TIMEOUT_MS)
      : (this.opts.silentCheckTimeoutMs ?? this.opts.checkTimeoutMs ?? DEFAULT_SILENT_CHECK_TIMEOUT_MS)

    const run = (async (): Promise<AppUpdateState> => {
      if (manual) {
        this.setState({ status: 'checking', error: undefined, notice: undefined })
      }
      try {
        const release = await this.fetchLatestRelease(timeoutMs, controller)
        if (this.disposed) return this.getState()

        const now = Date.now()
        if (!release || !isNewerVersion(release.version, this.state.currentVersion)) {
          return this.setState({
            status: 'up-to-date',
            lastCheckedAt: now,
            release: release ?? undefined,
            downloadedPath: undefined,
            downloadedBytes: undefined,
            totalBytes: undefined,
            progressPct: undefined,
            verifiedSha256: undefined,
            error: undefined,
            notice: undefined,
          })
        }

        // Preserve already-downloaded & verified installer if checking the same release again.
        const existing = await this.findVerifiedLocalInstaller(release)
        if (existing) {
          return this.setState({
            status: 'downloaded',
            lastCheckedAt: now,
            release,
            downloadedPath: existing.filePath,
            downloadedBytes: existing.size,
            totalBytes: release.asset?.size || existing.size,
            progressPct: 100,
            verifiedSha256: release.asset?.sha256,
            error: undefined,
            notice: undefined,
          })
        }

        return this.setState({
          status: 'available',
          lastCheckedAt: now,
          release,
          downloadedPath: undefined,
          downloadedBytes: undefined,
          totalBytes: release.asset?.size,
          progressPct: undefined,
          verifiedSha256: undefined,
          error: undefined,
          notice: undefined,
        })
      } catch (err) {
        if (this.disposed || !this.checkIsManual) {
          // Silent startup checks stay quiet when offline/unreachable/timed out.
          return prevState
        }
        return this.setState({
          status: 'error',
          lastCheckedAt: Date.now(),
          error: `检查更新失败：${formatErrorMessage(err)}`,
        })
      } finally {
        if (this.checkAbort === controller) {
          this.checkAbort = null
        }
        this.checkIsManual = false
        this.checkingPromise = null
      }
    })()

    this.checkingPromise = run
    return run
  }

  private async findVerifiedLocalInstaller(
    release: AppUpdateReleaseInfo,
  ): Promise<{ filePath: string; size: number } | null> {
    if (!release.asset) return null
    const filePath = path.join(this.opts.updatesDir, sanitizeUpdateFilename(release.asset.name))
    try {
      const stat = await fs.promises.stat(filePath)
      if (!stat.isFile() || stat.size <= 0) return null
      if (release.asset.sha256) {
        const actual = await computeFileSha256(filePath)
        return actual === release.asset.sha256 ? { filePath, size: stat.size } : null
      }
      if (release.asset.size > 0 && stat.size === release.asset.size) {
        return { filePath, size: stat.size }
      }
      return null
    } catch {
      return null
    }
  }

  async downloadUpdate(): Promise<AppUpdateState> {
    if (this.disposed) return this.getState()
    if (this.state.status === 'downloading') return this.getState()
    const release = this.state.release
    const asset = release?.asset
    if (!release || !asset) {
      return this.setState({
        status: 'error',
        error: '当前版本没有匹配本机平台的安装包，请前往 GitHub Release 页面手动下载。',
      })
    }

    // Reuse previously downloaded & verified file if present.
    const existing = await this.findVerifiedLocalInstaller(release)
    if (existing) {
      return this.setState({
        status: 'downloaded',
        downloadedPath: existing.filePath,
        downloadedBytes: existing.size,
        totalBytes: asset.size || existing.size,
        progressPct: 100,
        verifiedSha256: asset.sha256,
        error: undefined,
        notice: undefined,
      })
    }

    await fs.promises.mkdir(this.opts.updatesDir, { recursive: true })
    const safeName = sanitizeUpdateFilename(asset.name)
    const targetPath = path.join(this.opts.updatesDir, safeName)
    const partPath = `${targetPath}.part-${process.pid}-${Date.now()}`

    const abort = new AbortController()
    this.downloadAbort = abort
    this.downloadCancelledByUser = false
    const totalTimeoutMs = this.opts.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS
    const connectTimeoutMs = Math.min(
      this.opts.downloadConnectTimeoutMs ?? DEFAULT_DOWNLOAD_CONNECT_TIMEOUT_MS,
      totalTimeoutMs,
    )
    const idleTimeoutMs = Math.min(
      this.opts.downloadIdleTimeoutMs ?? DEFAULT_DOWNLOAD_IDLE_TIMEOUT_MS,
      totalTimeoutMs,
    )
    const deadlineAt = Date.now() + totalTimeoutMs
    let timedOutReason: string | null = null
    const totalTimer = setTimeout(() => {
      timedOutReason = '下载总耗时超时，请检查网络或代理设置后重试'
      abort.abort()
    }, totalTimeoutMs)
    totalTimer.unref?.()

    this.setState({
      status: 'downloading',
      downloadedPath: undefined,
      downloadedBytes: 0,
      totalBytes: asset.size || undefined,
      progressPct: 0,
      verifiedSha256: undefined,
      error: undefined,
      notice: undefined,
    })

    let writeStream: fs.WriteStream | null = null
    let streamWriteError: Error | null = null
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
    try {
      const res = await raceWithTimeout(
        this.opts.fetchImpl(asset.downloadUrl, {
          method: 'GET',
          redirect: 'follow',
          headers: { 'User-Agent': `BotChat/${this.state.currentVersion}` },
          signal: abort.signal,
        }),
        connectTimeoutMs,
        '连接下载服务器超时，请检查网络或代理设置后重试',
        { signal: abort.signal, onTimeout: () => abort.abort() },
      )
      if (!res.ok || !res.body) {
        throw new Error(`下载安装包失败 (HTTP ${res.status})`)
      }

      const contentLength = Number(res.headers.get('content-length') || '0')
      const totalBytes =
        Number.isFinite(contentLength) && contentLength > 0
          ? contentLength
          : asset.size > 0
            ? asset.size
            : undefined

      const hash = crypto.createHash('sha256')
      writeStream = fs.createWriteStream(partPath)
      writeStream.on('error', (err) => {
        streamWriteError = err
        abort.abort()
      })

      reader = res.body.getReader()
      let downloadedBytes = 0
      let lastEmit = 0

      while (true) {
        if (streamWriteError) throw streamWriteError
        const remainingTotal = Math.max(0, deadlineAt - Date.now())
        const stepTimeout = Math.min(idleTimeoutMs, remainingTotal)
        const timeoutMsg =
          remainingTotal <= idleTimeoutMs
            ? '下载总耗时超时，请检查网络或代理设置后重试'
            : '下载连接中断或长时间无响应，请检查网络后重试'

        const { done, value } = await raceWithTimeout(reader.read(), stepTimeout, timeoutMsg, {
          signal: abort.signal,
          onTimeout: () => {
            timedOutReason = timeoutMsg
            abort.abort()
            void reader?.cancel().catch(() => {})
          },
        })
        if (done) break
        if (!value || value.byteLength === 0) continue
        if (streamWriteError) throw streamWriteError

        hash.update(value)
        downloadedBytes += value.byteLength
        if (!writeStream.write(value)) {
          await new Promise<void>((resolve, reject) => {
            const onDrain = () => {
              cleanup()
              resolve()
            }
            const onErr = (err: Error) => {
              cleanup()
              reject(err)
            }
            const cleanup = () => {
              writeStream?.off('drain', onDrain)
              writeStream?.off('error', onErr)
            }
            writeStream!.once('drain', onDrain)
            writeStream!.once('error', onErr)
          })
        }
        const now = Date.now()
        if (now - lastEmit >= PROGRESS_EMIT_INTERVAL_MS) {
          lastEmit = now
          const progressPct = totalBytes
            ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100))
            : undefined
          this.setState({
            status: 'downloading',
            downloadedBytes,
            totalBytes,
            progressPct,
          })
        }
      }

      if (streamWriteError) throw streamWriteError
      await new Promise<void>((resolve, reject) => {
        writeStream!.end((err?: Error | null) => (err ? reject(err) : resolve()))
      })
      writeStream = null

      const actualSha256 = hash.digest('hex')
      if (asset.sha256 && actualSha256 !== asset.sha256) {
        await safeUnlink(partPath)
        throw new Error('安装包 SHA-256 校验不通过，文件可能已损坏，请重试下载。')
      }

      await fs.promises.rename(partPath, targetPath)
      void this.cleanupOldInstallers(safeName)

      return this.setState({
        status: 'downloaded',
        downloadedPath: targetPath,
        downloadedBytes,
        totalBytes: totalBytes ?? downloadedBytes,
        progressPct: 100,
        verifiedSha256: actualSha256,
        error: undefined,
        notice: undefined,
      })
    } catch (err) {
      if (reader) {
        try {
          await reader.cancel()
        } catch {
          // ignore reader cancel failures
        }
      }
      if (writeStream) {
        try {
          writeStream.destroy()
        } catch {
          // ignore
        }
      }
      await safeUnlink(partPath)
      if (this.disposed) {
        return this.getState()
      }
      if (this.downloadCancelledByUser) {
        return this.setState({
          status: 'available',
          downloadedBytes: undefined,
          progressPct: undefined,
          error: undefined,
          notice: undefined,
        })
      }
      const message = timedOutReason || formatErrorMessage(streamWriteError ?? err)
      return this.setState({
        status: 'error',
        downloadedBytes: undefined,
        progressPct: undefined,
        error: `下载失败：${message}`,
      })
    } finally {
      clearTimeout(totalTimer)
      if (this.downloadAbort === abort) {
        this.downloadAbort = null
      }
      this.downloadCancelledByUser = false
    }
  }

  private async cleanupOldInstallers(keepFileName: string): Promise<void> {
    try {
      const entries = await fs.promises.readdir(this.opts.updatesDir)
      for (const entry of entries) {
        if (entry === keepFileName) continue
        const full = path.join(this.opts.updatesDir, entry)
        try {
          const stat = await fs.promises.stat(full)
          if (stat.isFile()) {
            await safeUnlink(full)
          }
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
  }

  cancelDownload(): AppUpdateState {
    if (this.downloadAbort) {
      this.downloadCancelledByUser = true
      const abort = this.downloadAbort
      this.downloadAbort = null
      abort.abort()
    }
    if (this.state.status === 'downloading') {
      return this.setState({
        status: this.state.release ? 'available' : 'idle',
        downloadedBytes: undefined,
        progressPct: undefined,
        error: undefined,
      })
    }
    return this.getState()
  }

  skipVersion(version?: string): AppUpdateState {
    const normalized = version ? normalizeSemver(version) : undefined
    this.opts.setSkippedVersion(normalized)
    return this.setState({ skippedVersion: normalized })
  }

  async openDownloadedFolder(): Promise<void> {
    const target = this.state.downloadedPath
    if (!target) return
    try {
      await fs.promises.access(target)
      this.opts.showItemInFolder(target)
    } catch {
      // ignore missing file
    }
  }

  async installDownloaded(): Promise<AppUpdateInstallResult> {
    const filePath = this.state.downloadedPath
    let exists = false
    if (filePath) {
      try {
        await fs.promises.access(filePath)
        exists = true
      } catch {
        exists = false
      }
    }
    if (!filePath || !exists) {
      const error = '未找到已下载的安装包，请重新下载。'
      this.setState({ status: this.state.release ? 'available' : 'error', downloadedPath: undefined, error })
      return { ok: false, error }
    }

    // Re-verify SHA-256 right before launching installer if expected digest is known.
    const expectedSha256 = this.state.release?.asset?.sha256
    if (expectedSha256) {
      const actual = await computeFileSha256(filePath)
      if (actual !== expectedSha256) {
        await safeUnlink(filePath)
        const error = '安装包完整性校验失败，已清理损坏文件，请重新下载。'
        this.setState({ status: 'error', downloadedPath: undefined, error })
        return { ok: false, error }
      }
    }

    this.setState({ status: 'installing', error: undefined, notice: undefined })

    if (this.state.release?.asset?.kind === 'asar-gz') {
      return this.installIncrementalAsar(filePath)
    }

    if (this.platform === 'win32') {
      const launchSilent = this.opts.launchWindowsSilentInstaller ?? spawnDetachedWindowsInstaller
      try {
        await launchSilent(filePath, [...WIN32_NSIS_SILENT_UPDATE_ARGS])
        this.setState({
          status: 'installing',
          notice: '正在静默安装更新，完成后将自动重启 Bot Chat…',
          error: undefined,
        })
        setTimeout(() => this.opts.quitApp(), 400)
        return { ok: true }
      } catch {
        // Fallback to interactive installer if silent spawn is blocked by OS policy or AV.
        const openErr = await this.opts.openPath(filePath)
        if (openErr) {
          const error = `启动安装程序失败：${openErr}`
          this.setState({ status: 'downloaded', error })
          return { ok: false, error }
        }
        setTimeout(() => this.opts.quitApp(), 600)
        return { ok: true }
      }
    }

    if (this.platform === 'linux') {
      const fallbackCommand = `sudo apt install -y ${quoteShellPath(filePath)}`
      const [pkexecBin, aptGetBin, dpkgBin] = await Promise.all([
        findExecutableOnPath('pkexec'),
        findExecutableOnPath('apt-get'),
        findExecutableOnPath('dpkg'),
      ])

      if (!pkexecBin || (!aptGetBin && !dpkgBin)) {
        const notice = '当前系统未检测到 pkexec 图形提权工具，请在终端执行下方命令完成安装。'
        this.setState({ status: 'downloaded', notice, error: undefined })
        return { ok: false, error: notice, fallbackCommand }
      }

      const args = aptGetBin
        ? [aptGetBin, 'install', '-y', filePath]
        : [dpkgBin!, '-i', filePath]

      return new Promise<AppUpdateInstallResult>((resolve) => {
        const child = spawn(pkexecBin, args, { stdio: ['ignore', 'pipe', 'pipe'] })
        let stderr = ''
        child.stderr?.on('data', (chunk) => {
          stderr += String(chunk)
          if (stderr.length > 2000) stderr = stderr.slice(-2000)
        })
        child.on('error', (err) => {
          const error = `调用提权安装失败：${err.message}`
          this.setState({ status: 'downloaded', error, notice: fallbackCommand })
          resolve({ ok: false, error, fallbackCommand })
        })
        child.on('close', (code) => {
          if (code === 0) {
            this.setState({
              status: 'downloaded',
              notice: '更新已安装完成，正在重启 Bot Chat…',
              error: undefined,
            })
            setTimeout(() => {
              this.opts.relaunchApp()
              this.opts.quitApp()
            }, 600)
            resolve({ ok: true })
            return
          }
          if (code === 126 || code === 127) {
            const notice = '已取消管理员授权，可随时重新点击安装或复制终端命令手动安装。'
            this.setState({ status: 'downloaded', notice, error: undefined })
            resolve({ ok: false, error: notice, fallbackCommand })
            return
          }
          const detail = stderr.trim().split('\n').slice(-2).join(' ')
          const error = `安装失败 (退出码 ${code ?? 'unknown'})${detail ? `：${detail}` : ''}`
          this.setState({ status: 'downloaded', error, notice: fallbackCommand })
          resolve({ ok: false, error, fallbackCommand })
        })
      })
    }

    // macOS / other platforms: open downloaded installer directly
    const openErr = await this.opts.openPath(filePath)
    if (openErr) {
      const error = `打开安装包失败：${openErr}`
      this.setState({ status: 'downloaded', error })
      return { ok: false, error }
    }
    this.setState({ status: 'downloaded', notice: '已打开安装包，请按系统提示完成更新。' })
    return { ok: true }
  }

  private fallbackToFullInstaller(reason: string): AppUpdateInstallResult {
    const release = this.state.release
    if (release?.fullAsset) {
      const nextRelease: AppUpdateReleaseInfo = {
        ...release,
        asset: release.fullAsset,
        updateMode: 'full',
      }
      const notice = `${reason}，已自动切换为完整安装包，请点击重新下载。`
      this.setState({
        status: 'available',
        release: nextRelease,
        downloadedPath: undefined,
        downloadedBytes: undefined,
        totalBytes: release.fullAsset.size,
        progressPct: undefined,
        verifiedSha256: undefined,
        error: undefined,
        notice,
      })
      return { ok: false, error: notice }
    }
    this.setState({ status: 'downloaded', error: reason })
    return { ok: false, error: reason }
  }

  private async installIncrementalAsar(gzFilePath: string): Promise<AppUpdateInstallResult> {
    const targetAsarPath = this.opts.asarPath
    if (!targetAsarPath) {
      return this.fallbackToFullInstaller('当前运行环境不支持增量更新')
    }

    // Use `.stage` suffix so Electron's patched `fs` never treats the staged file as a virtual ASAR archive.
    const stagedAsarPath = path.join(this.opts.updatesDir, 'app-pending.asar.stage')
    try {
      await extractGzipAsar(gzFilePath, stagedAsarPath)
    } catch (err) {
      await safeUnlink(gzFilePath)
      return this.fallbackToFullInstaller(`增量更新包解压或校验失败：${formatErrorMessage(err)}`)
    }

    if (this.opts.applyAsarUpdate) {
      const result = await this.opts.applyAsarUpdate(stagedAsarPath, targetAsarPath)
      if (!result.ok) {
        await safeUnlink(stagedAsarPath)
        return this.fallbackToFullInstaller(result.error || '增量替换失败')
      }
      this.setState({
        status: 'installing',
        notice: '增量更新已就绪，正在重启 Bot Chat…',
        error: undefined,
      })
      return result
    }

    if (this.platform === 'win32') {
      return this.applyWindowsAsarUpdate(stagedAsarPath, targetAsarPath)
    }

    if (this.platform === 'linux') {
      return this.applyLinuxAsarUpdate(stagedAsarPath, targetAsarPath)
    }

    await safeUnlink(stagedAsarPath)
    return this.fallbackToFullInstaller('当前平台暂不支持自动替换 app.asar')
  }

  private async applyWindowsAsarUpdate(
    stagedAsarPath: string,
    targetAsarPath: string,
  ): Promise<AppUpdateInstallResult> {
    const resourcesDir = path.dirname(targetAsarPath)
    const writable = await isDirectoryWritable(resourcesDir)
    const elevateExe = path.join(resourcesDir, 'elevate.exe')
    const canElevate = !writable && fs.existsSync(elevateExe)
    if (!writable && !canElevate) {
      await safeUnlink(stagedAsarPath)
      return this.fallbackToFullInstaller('安装目录无写权限且缺少提权组件')
    }

    const backupAsarPath = `${targetAsarPath}.bak`
    const tempNewAsarPath = `${targetAsarPath}.new`
    const scriptPath = path.join(this.opts.updatesDir, 'apply-asar-update.cmd')
    const logPath = path.join(this.opts.updatesDir, 'asar-update.log')
    const execPath = process.execPath
    const execDir = path.dirname(execPath)
    const pid = process.pid

    // Use native cmd.exe batch script instead of `powershell.exe -ExecutionPolicy Bypass -WindowStyle Hidden`,
    // which is frequently blocked by Windows Defender / endpoint AV policies.
    const restartLines = writable
      ? [
          `echo [%DATE% %TIME%] Restarting app directly... >> "%LOG%"`,
          `start "" /D "%EXE_DIR%" "%EXE%"`,
        ]
      : [
          `echo [%DATE% %TIME%] Restarting app via explorer (non-elevated)... >> "%LOG%"`,
          `explorer.exe "%EXE%"`,
        ]

    const cmdScript = [
      `@echo off`,
      `chcp 65001 >nul 2>&1`,
      `setlocal EnableExtensions EnableDelayedExpansion`,
      `set "PID=${pid}"`,
      `set "STAGED=${escapeCmdValue(stagedAsarPath)}"`,
      `set "TARGET=${escapeCmdValue(targetAsarPath)}"`,
      `set "TEMP_NEW=${escapeCmdValue(tempNewAsarPath)}"`,
      `set "BACKUP=${escapeCmdValue(backupAsarPath)}"`,
      `set "EXE=${escapeCmdValue(execPath)}"`,
      `set "EXE_DIR=${escapeCmdValue(execDir)}"`,
      `set "LOG=${escapeCmdValue(logPath)}"`,
      `echo [%DATE% %TIME%] Starting incremental ASAR update (PID=%PID%) > "%LOG%"`,
      `echo [%DATE% %TIME%] STAGED=%STAGED% >> "%LOG%"`,
      `echo [%DATE% %TIME%] TARGET=%TARGET% >> "%LOG%"`,
      `set /a WAITED=0`,
      `:wait_loop`,
      `tasklist /FI "PID eq %PID%" /NH 2>nul | find "%PID%" >nul`,
      `if errorlevel 1 goto wait_done`,
      `if !WAITED! GEQ 25 goto wait_done`,
      `set /a WAITED+=1`,
      `ping -n 2 127.0.0.1 >nul`,
      `goto wait_loop`,
      `:wait_done`,
      `echo [%DATE% %TIME%] Main process exited after !WAITED!s, waiting for handles... >> "%LOG%"`,
      `ping -n 2 127.0.0.1 >nul`,
      `set "REPLACED=0"`,
      `for /L %%i in (1,1,20) do (`,
      `  if "!REPLACED!"=="0" (`,
      `    if exist "%TEMP_NEW%" del /f /q "%TEMP_NEW%" >nul 2>&1`,
      `    copy /y /b "%STAGED%" "%TEMP_NEW%" >> "%LOG%" 2>&1`,
      `    if not errorlevel 1 (`,
      `      if exist "%BACKUP%" del /f /q "%BACKUP%" >nul 2>&1`,
      `      set "BACKED_UP=0"`,
      `      if exist "%TARGET%" (`,
      `        move /y "%TARGET%" "%BACKUP%" >> "%LOG%" 2>&1`,
      `        if not errorlevel 1 set "BACKED_UP=1"`,
      `      )`,
      `      if not exist "%TARGET%" (`,
      `        move /y "%TEMP_NEW%" "%TARGET%" >> "%LOG%" 2>&1`,
      `        if not errorlevel 1 (`,
      `          set "REPLACED=1"`,
      `          echo [%DATE% %TIME%] Replaced app.asar on attempt %%i >> "%LOG%"`,
      `        ) else (`,
      `          echo [%DATE% %TIME%] Move new->target failed on attempt %%i, rolling back >> "%LOG%"`,
      `          if "!BACKED_UP!"=="1" if exist "%BACKUP%" move /y "%BACKUP%" "%TARGET%" >> "%LOG%" 2>&1`,
      `        )`,
      `      ) else (`,
      `        echo [%DATE% %TIME%] Target still locked on attempt %%i >> "%LOG%"`,
      `      )`,
      `    ) else (`,
      `      echo [%DATE% %TIME%] Copy staged->temp failed on attempt %%i >> "%LOG%"`,
      `    )`,
      `    if "!REPLACED!"=="0" (`,
      `      if exist "%TEMP_NEW%" del /f /q "%TEMP_NEW%" >nul 2>&1`,
      `      ping -n 2 127.0.0.1 >nul`,
      `    )`,
      `  )`,
      `)`,
      `if "!REPLACED!"=="1" (`,
      `  if exist "%BACKUP%" del /f /q "%BACKUP%" >nul 2>&1`,
      `  if exist "%STAGED%" del /f /q "%STAGED%" >nul 2>&1`,
      `) else (`,
      `  echo [%DATE% %TIME%] ERROR: Failed to replace app.asar after 20 attempts >> "%LOG%"`,
      `)`,
      ...restartLines,
      `exit /b 0`,
      '',
    ].join('\r\n')

    try {
      await fs.promises.writeFile(scriptPath, cmdScript, 'utf8')
      const cmdExe =
        process.env.ComSpec ||
        path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe')
      const cmdArgs = ['/d', '/c', 'call', scriptPath]
      const launch = this.opts.launchWindowsSilentInstaller ?? spawnDetachedWindowsInstaller
      if (writable) {
        await launch(cmdExe, cmdArgs)
      } else {
        await launch(elevateExe, [cmdExe, ...cmdArgs])
      }
      this.setState({
        status: 'installing',
        notice: '正在应用增量更新，完成后将自动重启 Bot Chat…',
        error: undefined,
      })
      setTimeout(() => this.opts.quitApp(), 350)
      return { ok: true }
    } catch (err) {
      await safeUnlink(stagedAsarPath)
      return this.fallbackToFullInstaller(`启动增量更新替换失败：${formatErrorMessage(err)}`)
    }
  }

  private async applyLinuxAsarUpdate(
    stagedAsarPath: string,
    targetAsarPath: string,
  ): Promise<AppUpdateInstallResult> {
    const resourcesDir = path.dirname(targetAsarPath)
    const writable = await isDirectoryWritable(resourcesDir)
    const backupAsarPath = `${targetAsarPath}.bak`

    if (writable) {
      const scriptPath = path.join(this.opts.updatesDir, 'apply-asar-update.sh')
      const shScript = [
        '#!/bin/sh',
        `PID=${process.pid}`,
        'i=0',
        'while kill -0 "$PID" 2>/dev/null && [ "$i" -lt 80 ]; do',
        '  sleep 0.15',
        '  i=$((i + 1))',
        'done',
        `TARGET=${escapePosixSingleQuoted(targetAsarPath)}`,
        `STAGED=${escapePosixSingleQuoted(stagedAsarPath)}`,
        `BACKUP=${escapePosixSingleQuoted(backupAsarPath)}`,
        `rm -f "$BACKUP"`,
        `if [ -f "$TARGET" ]; then mv -f "$TARGET" "$BACKUP"; fi`,
        `if mv -f "$STAGED" "$TARGET"; then`,
        `  rm -f "$BACKUP"`,
        `else`,
        `  if [ -f "$BACKUP" ]; then mv -f "$BACKUP" "$TARGET"; fi`,
        `fi`,
        `nohup ${escapePosixSingleQuoted(process.execPath)} >/dev/null 2>&1 &`,
        `rm -f ${escapePosixSingleQuoted(scriptPath)}`,
        '',
      ].join('\n')
      try {
        await fs.promises.writeFile(scriptPath, shScript, { mode: 0o700 })
        const child = spawn('/bin/sh', [scriptPath], { detached: true, stdio: 'ignore' })
        child.unref()
        this.setState({
          status: 'installing',
          notice: '正在应用增量更新，完成后将自动重启 Bot Chat…',
          error: undefined,
        })
        setTimeout(() => this.opts.quitApp(), 350)
        return { ok: true }
      } catch (err) {
        await safeUnlink(stagedAsarPath)
        return this.fallbackToFullInstaller(`启动增量替换失败：${formatErrorMessage(err)}`)
      }
    }

    const pkexecBin = await findExecutableOnPath('pkexec')
    if (!pkexecBin) {
      await safeUnlink(stagedAsarPath)
      return this.fallbackToFullInstaller('系统目录需要管理员权限且未检测到 pkexec')
    }

    const replaceCmd = [
      `cp -f ${escapePosixSingleQuoted(stagedAsarPath)} ${escapePosixSingleQuoted(`${targetAsarPath}.new`)}`,
      `mv -f ${escapePosixSingleQuoted(`${targetAsarPath}.new`)} ${escapePosixSingleQuoted(targetAsarPath)}`,
      `chmod 644 ${escapePosixSingleQuoted(targetAsarPath)}`,
    ].join(' && ')

    return new Promise<AppUpdateInstallResult>((resolve) => {
      const child = spawn(pkexecBin, ['/bin/sh', '-c', replaceCmd], { stdio: ['ignore', 'pipe', 'pipe'] })
      let stderr = ''
      child.stderr?.on('data', (chunk) => {
        stderr += String(chunk)
        if (stderr.length > 1000) stderr = stderr.slice(-1000)
      })
      child.on('error', (err) => {
        void safeUnlink(stagedAsarPath)
        resolve(this.fallbackToFullInstaller(`提权替换失败：${err.message}`))
      })
      child.on('close', (code) => {
        void safeUnlink(stagedAsarPath)
        if (code === 0) {
          this.setState({
            status: 'installing',
            notice: '增量更新已安装完成，正在重启 Bot Chat…',
            error: undefined,
          })
          setTimeout(() => {
            this.opts.relaunchApp()
            this.opts.quitApp()
          }, 500)
          resolve({ ok: true })
          return
        }
        if (code === 126 || code === 127) {
          const notice = '已取消管理员授权，可随时重新点击更新。'
          this.setState({ status: 'downloaded', notice, error: undefined })
          resolve({ ok: false, error: notice })
          return
        }
        resolve(this.fallbackToFullInstaller(`增量替换失败 (退出码 ${code ?? 'unknown'})${stderr.trim() ? `：${stderr.trim()}` : ''}`))
      })
    })
  }
}
