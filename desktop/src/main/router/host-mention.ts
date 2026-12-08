import type { HostConfig } from '../../shared/types'

const HOST_MENTION_REGEX = /(?:^|[\s，,])@主机[:：]([^\s@，。,.!?！？;；:：]+)/gu

/**
 * Extracts explicit `@主机:名称` declarations from the current user's message text.
 */
export function extractMentionedHostNames(userText: string): string[] {
  const names: string[] = []
  const seen = new Set<string>()
  for (const match of userText.matchAll(HOST_MENTION_REGEX)) {
    const raw = match[1]?.trim()
    if (!raw) continue
    const key = raw.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    names.push(raw)
  }
  return names
}

export interface ResolvedTargetHosts {
  /** Remote hosts different from execHost that need temporary SSH/SCP handles. */
  remoteTargets: HostConfig[]
  /** Targets that point to the current execution host itself (no SSH handle needed). */
  selfTargets: HostConfig[]
  /** Targets that cannot be reached via SSH from the current remote execHost (e.g. desktop local host). */
  unreachableLocalTargets: HostConfig[]
}

/**
 * Resolves temporary authorized target hosts for the current turn from:
 * 1. Explicit UI host chips (`targetHostIds`), and
 * 2. Inline `@主机:名称` declarations in the current user message.
 */
export function resolveTargetHosts(input: {
  userText: string
  targetHostIds?: string[]
  execHost: HostConfig
  hosts: HostConfig[]
}): ResolvedTargetHosts {
  const byId = new Map<string, HostConfig>()
  const byNameExact = new Map<string, HostConfig>()
  const byNameLower = new Map<string, HostConfig>()

  for (const h of input.hosts) {
    byId.set(h.id, h)
    const trimmedName = h.name.trim()
    if (trimmedName) {
      if (!byNameExact.has(trimmedName)) byNameExact.set(trimmedName, h)
      const lower = trimmedName.toLowerCase()
      if (!byNameLower.has(lower)) byNameLower.set(lower, h)
    }
  }

  const ordered: HostConfig[] = []
  const addedIds = new Set<string>()
  const addHost = (host: HostConfig | undefined) => {
    if (!host || addedIds.has(host.id)) return
    addedIds.add(host.id)
    ordered.push(host)
  }

  for (const id of input.targetHostIds ?? []) {
    addHost(byId.get(id))
  }

  for (const name of extractMentionedHostNames(input.userText)) {
    const matched = byNameExact.get(name) ?? byNameLower.get(name.toLowerCase()) ?? byId.get(name)
    addHost(matched)
  }

  const remoteTargets: HostConfig[] = []
  const selfTargets: HostConfig[] = []
  const unreachableLocalTargets: HostConfig[] = []

  for (const target of ordered) {
    if (target.id === input.execHost.id) {
      selfTargets.push(target)
    } else if (target.kind === 'remote') {
      remoteTargets.push(target)
    } else {
      unreachableLocalTargets.push(target)
    }
  }

  return { remoteTargets, selfTargets, unreachableLocalTargets }
}
