import type { HostConfig } from '../../shared/types'

/** Desktop proxy settings never reach remote hosts automatically; each host opts in via proxyUrl. */
export const DEFAULT_REMOTE_NO_PROXY = 'localhost,127.0.0.1,::1'

const ALLOWED_PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks:', 'socks5:'])

function quote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * Validates a proxy URL typed by the user. Throws on malformed input so the host
 * editor can surface a clear message instead of silently breaking every remote CLI.
 */
export function normalizeProxyUrl(raw: string | undefined): string {
  const url = (raw ?? '').trim()
  if (!url) return ''
  if (/[\r\n\0]/.test(url)) {
    throw new Error('代理地址不能包含换行或控制字符')
  }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('代理地址格式无效，例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080')
  }
  if (!ALLOWED_PROXY_PROTOCOLS.has(parsed.protocol)) {
    throw new Error('代理地址仅支持 http / https / socks5 协议')
  }
  if (!parsed.hostname) {
    throw new Error('代理地址缺少主机名')
  }
  return url
}

/**
 * Proxy environment for a remote host's CLI processes. The address must be
 * reachable *from the remote machine* — a desktop-local 127.0.0.1 proxy will
 * not work unless it is reverse-forwarded over SSH.
 */
export function buildRemoteProxyEnv(host: HostConfig): Record<string, string> {
  if (host.kind !== 'remote') return {}
  let url = ''
  try {
    url = normalizeProxyUrl(host.proxyUrl)
  } catch {
    // Stored value is invalid (legacy/manual edit); fall back to direct connection.
    return {}
  }
  if (!url) return {}
  const noProxy = (host.proxyNoProxy ?? '').trim() || DEFAULT_REMOTE_NO_PROXY
  return {
    HTTP_PROXY: url,
    HTTPS_PROXY: url,
    ALL_PROXY: url,
    http_proxy: url,
    https_proxy: url,
    all_proxy: url,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
  }
}

/**
 * Minimal NO_PROXY matching for requests the app itself makes from inside the
 * remote shell (e.g. relay balance probes). Mirrors curl's common semantics:
 * exact host, subdomain of `example.com` / `*.example.com`, or `*`.
 */
export function isProxyBypassed(targetUrl: string, noProxy?: string): boolean {
  const list = (noProxy ?? '').trim() || DEFAULT_REMOTE_NO_PROXY
  let hostname = ''
  try {
    hostname = new URL(targetUrl).hostname.toLowerCase().replace(/^\[|\]$/g, '')
  } catch {
    return false
  }
  for (const raw of list.split(',')) {
    const entry = raw.trim().toLowerCase()
    if (!entry) continue
    if (entry === '*') return true
    const pattern = entry.replace(/^\*?\./, '').replace(/^\[|\]$/g, '')
    if (hostname === pattern || hostname.endsWith(`.${pattern}`)) return true
  }
  return false
}

/** Renders `export KEY='value'; ` fragments; empty strings are kept on purpose. */
export function renderRemoteEnvPrefix(env?: Record<string, string | undefined>): string {
  if (!env) return ''
  return Object.entries(env)
    .filter(([key, value]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && typeof value === 'string')
    .map(([key, value]) => `export ${key}=${quote(value as string)}; `)
    .join('')
}

/**
 * Single place that combines per-host proxy settings with adapter-specific env.
 * Adapter env wins on conflicts so a relay profile can deliberately override.
 */
export function buildRemoteEnvPrefix(host: HostConfig, extraEnv?: Record<string, string>): string {
  return renderRemoteEnvPrefix({ ...buildRemoteProxyEnv(host), ...(extraEnv ?? {}) })
}
