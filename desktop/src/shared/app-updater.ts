export const GITHUB_RELEASE_OWNER = 'itwalker-001'
export const GITHUB_RELEASE_REPO = 'bot_chat'
export const GITHUB_PROJECT_URL = `https://github.com/${GITHUB_RELEASE_OWNER}/${GITHUB_RELEASE_REPO}`
export const GITHUB_RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_RELEASE_OWNER}/${GITHUB_RELEASE_REPO}/releases/latest`
export const GITHUB_RELEASES_LATEST_WEB_URL = `https://github.com/${GITHUB_RELEASE_OWNER}/${GITHUB_RELEASE_REPO}/releases/latest`
export const GITHUB_RELEASES_PAGE_URL = `https://github.com/${GITHUB_RELEASE_OWNER}/${GITHUB_RELEASE_REPO}/releases`

export const CNB_RELEASE_REPO = 'walker.you/bot-chat'
export const CNB_RELEASES_API_URL = `https://cnb.cool/${CNB_RELEASE_REPO}/-/releases/latest`
export const CNB_RELEASES_PAGE_URL = `https://cnb.cool/${CNB_RELEASE_REPO}/-/releases`

export type AppUpdateStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'error'

export type AppUpdateAssetKind = 'asar-gz' | 'win-exe' | 'linux-deb' | 'mac-dmg' | 'other'

export type AppUpdateMode = 'incremental' | 'full'

export interface AppUpdateAsset {
  name: string
  downloadUrl: string
  size: number
  sha256?: string
  kind: AppUpdateAssetKind
}

export interface AppUpdateReleaseInfo {
  tagName: string
  version: string
  title: string
  body: string
  publishedAt: string
  htmlUrl: string
  asset: AppUpdateAsset | null
  asarAsset?: AppUpdateAsset | null
  fullAsset?: AppUpdateAsset | null
  nativeCompat?: string
  updateMode?: AppUpdateMode
}

export interface ParseReleaseOptions {
  allowIncremental?: boolean
  localNativeCompat?: string
}

export interface AppUpdateState {
  status: AppUpdateStatus
  currentVersion: string
  platform: string
  arch: string
  lastCheckedAt?: number
  release?: AppUpdateReleaseInfo
  skippedVersion?: string
  downloadedPath?: string
  downloadedBytes?: number
  totalBytes?: number
  progressPct?: number
  verifiedSha256?: string
  error?: string
  notice?: string
}

export interface AppUpdateInstallResult {
  ok: boolean
  error?: string
  fallbackCommand?: string
}

export interface RawGitHubReleaseAsset {
  name?: unknown
  browser_download_url?: unknown
  path?: unknown
  size?: unknown
  digest?: unknown
  hash_algo?: unknown
  hash_value?: unknown
}

export interface RawGitHubRelease {
  tag_name?: unknown
  name?: unknown
  body?: unknown
  published_at?: unknown
  html_url?: unknown
  draft?: unknown
  prerelease?: unknown
  assets?: unknown
}

export function normalizeSemver(raw: string): string {
  return raw.trim().replace(/^v/i, '')
}

interface ParsedSemver {
  core: [number, number, number]
  prerelease: string[]
}

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = normalizeSemver(raw).split('+')[0]
  if (!cleaned) return null
  const dashIdx = cleaned.indexOf('-')
  const corePart = dashIdx >= 0 ? cleaned.slice(0, dashIdx) : cleaned
  const prePart = dashIdx >= 0 ? cleaned.slice(dashIdx + 1) : ''
  const parts = corePart.split('.')
  if (parts.length < 1 || parts.length > 3) return null
  const nums: number[] = []
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null
    nums.push(Number(p))
  }
  while (nums.length < 3) nums.push(0)
  return {
    core: [nums[0], nums[1], nums[2]],
    prerelease: prePart ? prePart.split('.').filter(Boolean) : [],
  }
}

export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) {
    const na = normalizeSemver(a)
    const nb = normalizeSemver(b)
    if (na === nb) return 0
    return na > nb ? 1 : -1
  }

  for (let i = 0; i < 3; i += 1) {
    if (pa.core[i] !== pb.core[i]) {
      return pa.core[i] > pb.core[i] ? 1 : -1
    }
  }

  const aHasPre = pa.prerelease.length > 0
  const bHasPre = pb.prerelease.length > 0
  if (!aHasPre && !bHasPre) return 0
  if (!aHasPre && bHasPre) return 1
  if (aHasPre && !bHasPre) return -1

  const len = Math.max(pa.prerelease.length, pb.prerelease.length)
  for (let i = 0; i < len; i += 1) {
    const ia = pa.prerelease[i]
    const ib = pb.prerelease[i]
    if (ia === undefined) return -1
    if (ib === undefined) return 1
    const aNum = /^\d+$/.test(ia)
    const bNum = /^\d+$/.test(ib)
    if (aNum && bNum) {
      const na = Number(ia)
      const nb = Number(ib)
      if (na !== nb) return na > nb ? 1 : -1
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1
    } else if (ia !== ib) {
      return ia > ib ? 1 : -1
    }
  }
  return 0
}

export function isNewerVersion(latest: string, current: string): boolean {
  if (!latest.trim() || !current.trim()) return false
  return compareSemver(latest, current) > 0
}

export function parseSha256Digest(digest: unknown): string | undefined {
  if (typeof digest !== 'string') return undefined
  const trimmed = digest.trim().toLowerCase()
  const match = trimmed.match(/^(?:sha256:)?([0-9a-f]{64})$/)
  return match ? match[1] : undefined
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function extractSha256FromReleaseBody(body: string, assetName: string): string | undefined {
  if (!body || !assetName) return undefined
  // GitHub replaces spaces in uploaded asset filenames with dots (e.g. "Bot Chat" -> "Bot.Chat").
  const flexibleName = escapeRegExp(assetName).replace(/\\\.| /g, '[. ]')
  const patterns = [
    new RegExp(`${flexibleName}[\`'"]?\\s*[:：\\-]\\s*[\`'"]?([0-9a-fA-F]{64})[\`'"]?`),
    new RegExp(`([0-9a-fA-F]{64})\\s+\\*?${flexibleName}`),
  ]
  for (const re of patterns) {
    const m = body.match(re)
    if (m?.[1]) return m[1].toLowerCase()
  }
  return undefined
}

export function extractNativeCompatFromReleaseBody(body: string): string | undefined {
  if (!body) return undefined
  const match = body.match(/(?:<!--\s*native-compat\s*:\s*|native-compat\s*[:：]\s*[`'"]?)([a-zA-Z0-9._-]+)(?:[`'"]?|\s*-->)/i)
  return match?.[1]?.trim() || undefined
}

function classifyAssetKind(name: string): AppUpdateAssetKind {
  const lower = name.toLowerCase()
  if (lower.endsWith('.asar.gz')) return 'asar-gz'
  if (lower.endsWith('.exe')) return 'win-exe'
  if (lower.endsWith('.deb')) return 'linux-deb'
  if (lower.endsWith('.dmg')) return 'mac-dmg'
  return 'other'
}

function normalizeReleaseAssets(
  rawAssets: RawGitHubReleaseAsset[],
  releaseBody = '',
): AppUpdateAsset[] {
  const normalized: AppUpdateAsset[] = []
  for (const item of rawAssets) {
    if (!item || typeof item.name !== 'string') continue
    const name = item.name.trim()
    const rawUrl =
      typeof item.browser_download_url === 'string' && item.browser_download_url.trim()
        ? item.browser_download_url.trim()
        : typeof item.path === 'string' && item.path.trim().startsWith('/')
          ? `https://cnb.cool${item.path.trim()}`
          : ''
    const downloadUrl = rawUrl
    if (!name || !downloadUrl.startsWith('https://')) continue
    if (name.toLowerCase().endsWith('.blockmap')) continue
    const cnbSha256 =
      typeof item.hash_algo === 'string' && item.hash_algo.trim().toLowerCase() === 'sha256'
        ? parseSha256Digest(item.hash_value)
        : undefined
    const sha256 =
      parseSha256Digest(item.digest) ?? cnbSha256 ?? extractSha256FromReleaseBody(releaseBody, name)
    normalized.push({
      name,
      downloadUrl,
      size: typeof item.size === 'number' && Number.isFinite(item.size) && item.size >= 0 ? item.size : 0,
      sha256,
      kind: classifyAssetKind(name),
    })
  }
  return normalized
}

export function selectAsarAsset(
  rawAssets: RawGitHubReleaseAsset[],
  releaseBody = '',
): AppUpdateAsset | null {
  const normalized = normalizeReleaseAssets(rawAssets, releaseBody)
  return normalized.find((a) => a.kind === 'asar-gz') ?? null
}

export function selectPlatformAsset(
  rawAssets: RawGitHubReleaseAsset[],
  platform: string,
  arch: string,
  releaseBody = '',
): AppUpdateAsset | null {
  const normalized = normalizeReleaseAssets(rawAssets, releaseBody)

  const archTokens =
    arch === 'arm64'
      ? ['arm64', 'aarch64']
      : arch === 'ia32'
        ? ['ia32', 'i386', 'x86']
        : ['x64', 'amd64', 'x86_64']

  const matchesArch = (name: string): boolean => {
    const lower = name.toLowerCase()
    return archTokens.some((tok) => lower.includes(tok))
  }

  const pickByKind = (kind: AppUpdateAssetKind): AppUpdateAsset | null => {
    const candidates = normalized.filter((a) => a.kind === kind)
    if (candidates.length === 0) return null
    return candidates.find((a) => matchesArch(a.name)) ?? candidates[0]
  }

  if (platform === 'win32') return pickByKind('win-exe')
  if (platform === 'linux') return pickByKind('linux-deb')
  if (platform === 'darwin') return pickByKind('mac-dmg')
  return null
}

function parseReleaseWithDefaultPage(
  raw: unknown,
  platform: string,
  arch: string,
  defaultReleasesPageUrl: string,
  opts?: ParseReleaseOptions,
): AppUpdateReleaseInfo | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as RawGitHubRelease
  if (obj.draft === true) return null
  const tagName = typeof obj.tag_name === 'string' ? obj.tag_name.trim() : ''
  if (!tagName) return null
  const version = normalizeSemver(tagName)
  const title = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : tagName
  const body = typeof obj.body === 'string' ? obj.body : ''
  const publishedAt = typeof obj.published_at === 'string' ? obj.published_at : ''
  const htmlUrl =
    typeof obj.html_url === 'string' && obj.html_url.startsWith('https://')
      ? obj.html_url
      : `${defaultReleasesPageUrl}/tag/${encodeURIComponent(tagName)}`
  const rawAssets = Array.isArray(obj.assets) ? (obj.assets as RawGitHubReleaseAsset[]) : []
  const fullAsset = selectPlatformAsset(rawAssets, platform, arch, body)
  const asarAsset = selectAsarAsset(rawAssets, body)
  const nativeCompat = extractNativeCompatFromReleaseBody(body)

  const canUseIncremental =
    Boolean(opts?.allowIncremental) &&
    Boolean(asarAsset) &&
    (!nativeCompat || !opts?.localNativeCompat || nativeCompat === opts.localNativeCompat)

  const asset = canUseIncremental ? asarAsset : fullAsset
  const updateMode: AppUpdateMode | undefined = canUseIncremental
    ? 'incremental'
    : fullAsset
      ? 'full'
      : undefined

  return {
    tagName,
    version,
    title,
    body,
    publishedAt,
    htmlUrl,
    asset,
    asarAsset,
    fullAsset,
    ...(nativeCompat ? { nativeCompat } : {}),
    ...(updateMode ? { updateMode } : {}),
  }
}

export function parseCnbRelease(
  raw: unknown,
  platform: string,
  arch: string,
  opts?: ParseReleaseOptions,
): AppUpdateReleaseInfo | null {
  return parseReleaseWithDefaultPage(raw, platform, arch, CNB_RELEASES_PAGE_URL, opts)
}

export function parseGitHubRelease(
  raw: unknown,
  platform: string,
  arch: string,
  opts?: ParseReleaseOptions,
): AppUpdateReleaseInfo | null {
  return parseReleaseWithDefaultPage(raw, platform, arch, GITHUB_RELEASES_PAGE_URL, opts)
}

export function parseExpandedAssetsHtml(
  html: string,
  tagName: string,
  platform: string,
  arch: string,
): AppUpdateReleaseInfo {
  const version = normalizeSemver(tagName)
  const hrefRegex = new RegExp(
    `href="(\\/${escapeRegExp(GITHUB_RELEASE_OWNER)}\\/${escapeRegExp(GITHUB_RELEASE_REPO)}\\/releases\\/download\\/[^"]+)"`,
    'g',
  )
  const seen = new Set<string>()
  const rawAssets: RawGitHubReleaseAsset[] = []
  let match: RegExpExecArray | null
  while ((match = hrefRegex.exec(html)) !== null) {
    const relPath = match[1]
    if (seen.has(relPath)) continue
    seen.add(relPath)
    const rawName = decodeURIComponent(relPath.split('/').pop() ?? '')
    if (!rawName) continue
    rawAssets.push({
      name: rawName,
      browser_download_url: `https://github.com${relPath}`,
      size: 0,
    })
  }
  const asset = selectPlatformAsset(rawAssets, platform, arch)
  return {
    tagName,
    version,
    title: tagName,
    body: '',
    publishedAt: '',
    htmlUrl: `${GITHUB_RELEASES_PAGE_URL}/tag/${encodeURIComponent(tagName)}`,
    asset,
  }
}

export function sanitizeUpdateFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'bot-chat-update'
  const safe = base.replace(/[^a-zA-Z0-9._-]/g, '_')
  return safe || 'bot-chat-update'
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let idx = 0
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024
    idx += 1
  }
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`
}
