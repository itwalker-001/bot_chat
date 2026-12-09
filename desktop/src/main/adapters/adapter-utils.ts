import fs from 'fs'
import os from 'os'
import path from 'path'
import pkg from '../../../package.json'
import type { HostConfig } from '../../shared/types'
import { expandTilde } from '../runtime/path-resolver'
import type { SshPool } from '../runtime/ssh-pool'

const ADAPTER_CLIENT_VERSION = typeof pkg?.version === 'string' && pkg.version.trim() ? pkg.version.trim() : '0.0.0'

/**
 * Single source of truth for adapter protocol `clientInfo.version`.
 * Reads from `desktop/package.json` at bundle time so version bumps never
 * require hunting hardcoded strings across individual adapters.
 */
export function getAdapterClientVersion(): string {
  return ADAPTER_CLIENT_VERSION
}

export function needsRemoteHomeExpansion(host: HostConfig, rawCwd: string | undefined): boolean {
  const inputCwd = rawCwd || ''
  return host.kind === 'remote' && (!inputCwd || inputCwd === '~' || inputCwd.startsWith('~/'))
}

export function resolveLocalSessionCwd(rawCwd: string | undefined): string {
  const expanded = expandTilde(rawCwd || '~')
  return fs.existsSync(expanded) ? expanded : os.homedir()
}

/**
 * Resolves a session working directory for either local or remote SSH execution:
 * - Remote host: expands empty / `~` / `~/...` against the remote home directory
 * - Local host: expands `~` and falls back to `os.homedir()` if the directory does not exist
 */
export async function resolveSessionCwd(
  host: HostConfig,
  rawCwd: string | undefined,
  sshPool?: SshPool,
  options?: { requireConnected?: boolean },
): Promise<string> {
  const inputCwd = rawCwd || ''
  if (host.kind === 'remote') {
    if (!inputCwd || inputCwd === '~' || inputCwd.startsWith('~/')) {
      const canResolve = sshPool && (options?.requireConnected === false || sshPool.isConnected(host.id))
      if (canResolve) {
        try {
          const remoteHome = await sshPool.resolveRemoteHome(host.id)
          return !inputCwd || inputCwd === '~'
            ? remoteHome
            : path.posix.join(remoteHome, inputCwd.slice(2))
        } catch {
          // Keep original cwd if remote home probe fails
        }
      }
    }
    return inputCwd || '~'
  }

  return resolveLocalSessionCwd(inputCwd)
}
