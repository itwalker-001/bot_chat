import type { HostConfig } from './types'

type SshTarget = Pick<HostConfig, 'host' | 'port' | 'username' | 'authMethod' | 'proxyJump' | 'keyPath'>

/** Never silently send an existing password to a different target or jump host. */
export function canReuseSshCredentials(saved: HostConfig | null | undefined, draft: SshTarget): boolean {
  return saved?.kind === 'remote' &&
    saved.authMethod === draft.authMethod &&
    saved.host?.trim() === draft.host?.trim() &&
    (saved.port?.trim() || '22') === (draft.port?.trim() || '22') &&
    saved.username?.trim() === draft.username?.trim() &&
    (saved.proxyJump?.trim() || '') === (draft.proxyJump?.trim() || '') &&
    (draft.authMethod !== 'key' || saved.keyPath?.trim() === draft.keyPath?.trim())
}
