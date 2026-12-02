import { session } from 'electron'
import type { ProxyConfig } from '../../shared/types'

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

function ensureSnapshot(): void {
  if (originalEnvSnapshot) return
  originalEnvSnapshot = {}
  for (const key of PROXY_ENV_KEYS) {
    originalEnvSnapshot[key] = process.env[key]
  }
}

/**
 * Applies proxy settings to both process.env (inherited by all local CLI adapters & PTY terminals)
 * and Electron's default Chromium session.
 */
export async function applyProxyConfig(config: ProxyConfig): Promise<void> {
  ensureSnapshot()
  const url = config.url.trim()
  const noProxy = config.noProxy.trim() || 'localhost,127.0.0.1,::1'

  if (config.enabled && url) {
    process.env.HTTP_PROXY = url
    process.env.HTTPS_PROXY = url
    process.env.ALL_PROXY = url
    process.env.http_proxy = url
    process.env.https_proxy = url
    process.env.all_proxy = url
    process.env.NO_PROXY = noProxy
    process.env.no_proxy = noProxy

    try {
      await session.defaultSession.setProxy({
        mode: 'fixed_servers',
        proxyRules: url,
        proxyBypassRules: noProxy,
      })
    } catch {
      // Session may not be ready before app.whenReady(); ignore and rely on startup call after ready
    }
    return
  }

  // Restore original OS environment when proxy is disabled
  for (const key of PROXY_ENV_KEYS) {
    const orig = originalEnvSnapshot?.[key]
    if (orig === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = orig
    }
  }

  try {
    await session.defaultSession.setProxy({ mode: 'system' })
  } catch {
    // Ignore if session not ready
  }
}
