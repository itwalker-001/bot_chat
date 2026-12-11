import { app, session } from 'electron'
import type { ProxyConfig } from '../../shared/types'
import { normalizeProxyUrl, redactProxyUrl, splitProxyCredentials, type ProxyCredentials } from '../../shared/network-proxy'

const PROXY_ENV_KEYS = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
] as const

let originalEnvSnapshot: Record<string, string | undefined> | null = null
let activeCredentials: ProxyCredentials | null = null
let loginHandlerInstalled = false
// Applications are serialized so two quick saves cannot interleave and leave a mixed state.
let applyTail: Promise<unknown> = Promise.resolve()

function ensureSnapshot(): void {
  if (originalEnvSnapshot) return
  originalEnvSnapshot = {}
  for (const key of PROXY_ENV_KEYS) {
    originalEnvSnapshot[key] = process.env[key]
  }
}

/** Answers proxy auth challenges with credentials that were split out of the proxy URL. */
function installProxyLoginHandler(): void {
  if (loginHandlerInstalled) return
  loginHandlerInstalled = true
  app.on('login', (event, _webContents, _details, authInfo, callback) => {
    const creds = activeCredentials
    if (!authInfo.isProxy || !creds) return
    if (authInfo.host.replace(/^\[|\]$/g, '').toLowerCase() !== creds.host || authInfo.port !== creds.port) return
    event.preventDefault()
    callback(creds.username, creds.password)
  })
}

/** Validates a proxy config; returns the error message, or null when it is acceptable. */
export function validateProxyConfig(config: ProxyConfig): string | null {
  const url = normalizeProxyUrl(config.url)
  if (!url.ok) return url.message
  if (config.enabled && !url.value) return '启用代理时必须填写代理地址'
  return null
}

function restoreOriginalEnv(): void {
  for (const key of PROXY_ENV_KEYS) {
    const orig = originalEnvSnapshot?.[key]
    if (orig === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = orig
    }
  }
}

async function applyNow(config: ProxyConfig): Promise<void> {
  ensureSnapshot()
  const normalized = normalizeProxyUrl(config.url)
  const url = normalized.ok ? normalized.value : ''
  const noProxy = config.noProxy.trim() || 'localhost,127.0.0.1,::1'

  if (config.enabled && url) {
    const { proxyRules, credentials } = splitProxyCredentials(url)
    // Apply the Chromium session first: if it throws, process.env is left untouched.
    await session.defaultSession.setProxy({
      mode: 'fixed_servers',
      proxyRules,
      proxyBypassRules: noProxy,
    })
    activeCredentials = credentials
    installProxyLoginHandler()
    // Child processes receive the full URL, including any credentials.
    process.env.HTTP_PROXY = url
    process.env.HTTPS_PROXY = url
    process.env.ALL_PROXY = url
    process.env.http_proxy = url
    process.env.https_proxy = url
    process.env.all_proxy = url
    process.env.NO_PROXY = noProxy
    process.env.no_proxy = noProxy
  } else {
    await session.defaultSession.setProxy({ mode: 'system' })
    activeCredentials = null
    restoreOriginalEnv()
  }
  // Pooled keep-alive connections would otherwise keep using the previous route.
  await session.defaultSession.closeAllConnections()
}

/**
 * Applies proxy settings to process.env (inherited by local CLI adapters and PTYs) and to
 * Electron's default session. Rejects when the session cannot be updated so callers can
 * report the failure instead of claiming success.
 */
export function applyProxyConfig(config: ProxyConfig): Promise<void> {
  const run = applyTail.then(() => applyNow(config))
  applyTail = run.catch(() => {})
  return run
}

export function describeProxyForLog(config: ProxyConfig): string {
  const url = normalizeProxyUrl(config.url)
  return config.enabled && url.ok && url.value ? redactProxyUrl(url.value) : 'disabled'
}
