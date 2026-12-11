/**
 * Env prefix for commands run on a remote SSH host.
 *
 * Proxy settings are intentionally absent: the desktop proxy applies to this machine only, and
 * remote CLIs use whatever network environment the remote host's own login shell provides.
 */

function quote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** Renders `export KEY='value'; ` fragments; empty strings are kept on purpose. */
export function renderRemoteEnvPrefix(env?: Record<string, string | undefined>): string {
  if (!env) return ''
  return Object.entries(env)
    .filter(([key, value]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && typeof value === 'string')
    .map(([key, value]) => `export ${key}=${quote(value as string)}; `)
    .join('')
}

/** Adapter-specific env (e.g. a relay profile) exported before a remote command. */
export function buildRemoteEnvPrefix(extraEnv?: Record<string, string>): string {
  return renderRemoteEnvPrefix(extraEnv)
}
