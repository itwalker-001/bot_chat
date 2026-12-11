/** Env prefixes for commands run on a remote SSH host. Never inherit the desktop proxy. */

export function quoteRemoteShell(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** Renders `export KEY='value'; ` fragments; empty strings are kept on purpose. */
export function renderRemoteEnvPrefix(env?: Record<string, string | undefined>): string {
  if (!env) return ''
  return Object.entries(env)
    .filter(([key, value]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && typeof value === 'string')
    .map(([key, value]) => `export ${key}=${quoteRemoteShell(value as string)}; `)
    .join('')
}

/** Adapter-specific env (e.g. a relay profile) exported before a remote command. */
export function buildRemoteEnvPrefix(extraEnv?: Record<string, string>): string {
  return renderRemoteEnvPrefix(extraEnv)
}

/** Override only the proxy values explicitly configured for this host. */
export function buildRemoteProxyEnvPrefix(
  host: { agentProxyUrl?: string; remoteNoProxy?: string },
  extraEnv?: Record<string, string>,
): string {
  const { agentProxyUrl: url, remoteNoProxy: noProxy } = host
  return renderRemoteEnvPrefix({
    ...extraEnv,
    ...(url && { HTTP_PROXY: url, HTTPS_PROXY: url, ALL_PROXY: url, http_proxy: url, https_proxy: url, all_proxy: url }),
    ...(noProxy && { NO_PROXY: noProxy, no_proxy: noProxy }),
  })
}
