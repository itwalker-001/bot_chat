/**
 * Validation and credential handling for the desktop-wide (local only) network proxy.
 * Shared by the main process and the settings UI so both reject the same inputs.
 */

const PROXY_URL_MAX_LENGTH = 2048
const PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks:', 'socks4:', 'socks5:'])
const DEFAULT_PROXY_PORTS: Record<string, number> = {
  'http:': 80,
  'https:': 443,
  'socks:': 1080,
  'socks4:': 1080,
  'socks5:': 1080,
}

export type ProxyUrlResult = { ok: true; value: string } | { ok: false; message: string }

export interface ProxyCredentials {
  host: string
  port: number
  username: string
  password: string
}

/** Returns a normalized proxy URL ('' when blank) or a user-facing error message. */
export function normalizeProxyUrl(raw: unknown): ProxyUrlResult {
  if (typeof raw !== 'string') return { ok: true, value: '' }
  const url = raw.trim()
  if (!url) return { ok: true, value: '' }
  if (url.length > PROXY_URL_MAX_LENGTH) return { ok: false, message: '代理地址过长' }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\s]/.test(url)) return { ok: false, message: '代理地址不能包含空白或控制字符' }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { ok: false, message: '代理地址格式无效，例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080' }
  }
  if (!PROXY_PROTOCOLS.has(parsed.protocol)) {
    return { ok: false, message: '代理地址仅支持 http / https / socks / socks4 / socks5 协议' }
  }
  if (!parsed.hostname) return { ok: false, message: '代理地址缺少主机名' }
  const auth =
    parsed.username || parsed.password
      ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ''}@`
      : ''
  return { ok: true, value: `${parsed.protocol}//${auth}${parsed.host}` }
}

/** Remote proxy endpoints are exported over SSH; do not accept credentials in them. */
export function normalizeRemoteAgentProxyUrl(raw: unknown): ProxyUrlResult {
  const invalid = { ok: false, message: '远程代理地址格式无效，例如 http://proxy.example:8080' } as const
  if (typeof raw !== 'string') return invalid
  if (!raw.trim()) return { ok: true, value: '' }
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    return invalid
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, message: '远程代理地址仅支持 HTTP 或 HTTPS' }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, message: '远程代理暂不支持在地址中填写用户名或密码' }
  }
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
    return { ok: false, message: '远程代理地址只能包含协议、主机和端口' }
  }
  return normalizeProxyUrl(raw)
}

/** Preserve client-specific tokens (ports, IPv6, wildcard, CIDR), normalizing separators only. */
export function normalizeRemoteNoProxy(raw: unknown): ProxyUrlResult {
  if (typeof raw !== 'string' || raw.length > 4096 || /[\u0000-\u001f\u007f]/.test(raw)) {
    return { ok: false, message: '远程 NO_PROXY 过长或包含无效字符' }
  }
  const value = raw.split(',').map((part) => part.trim()).filter(Boolean).join(',')
  if (/\s/.test(value)) return { ok: false, message: '远程 NO_PROXY 请使用逗号分隔，条目内不可包含空格' }
  return { ok: true, value }
}

export function proxyUrlHasCredentials(url: string): boolean {
  try {
    const parsed = new URL(url)
    return Boolean(parsed.username || parsed.password)
  } catch {
    return false
  }
}

function decodeCredential(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * Chromium's proxyRules cannot carry user:password, so split them out; the credentials are
 * answered through the app `login` event instead.
 */
export function splitProxyCredentials(proxyUrl: string): {
  proxyRules: string
  credentials: ProxyCredentials | null
} {
  const url = new URL(proxyUrl)
  const credentials: ProxyCredentials | null =
    url.username || url.password
      ? {
          host: url.hostname.replace(/^\[|\]$/g, '').toLowerCase(),
          port: url.port ? Number(url.port) : (DEFAULT_PROXY_PORTS[url.protocol] ?? 0),
          username: decodeCredential(url.username),
          password: decodeCredential(url.password),
        }
      : null
  url.username = ''
  url.password = ''
  return { proxyRules: `${url.protocol}//${url.host}`, credentials }
}

/** Masks credentials for logs and error messages. */
export function redactProxyUrl(proxyUrl: string): string {
  try {
    const url = new URL(proxyUrl)
    if (url.username || url.password) {
      url.username = '***'
      url.password = url.password ? '***' : ''
    }
    return `${url.protocol}//${url.username ? `${url.username}${url.password ? `:${url.password}` : ''}@` : ''}${url.host}`
  } catch {
    return '[invalid proxy url]'
  }
}
