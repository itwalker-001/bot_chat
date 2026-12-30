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
  return expandTilde(rawCwd || '~')
}

/**
 * Resolves a session working directory for either local or remote SSH execution:
 * - Remote host: expands empty / `~` / `~/...` against the remote home directory
 * - Local host: expands `~`; the transport validates the directory before spawning.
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

/**
 * Wraps a user prompt with an explicit read-only planning directive for engines
 * that do not expose a native protocol-level plan mode (e.g. Codex / Pi).
 */
export function wrapPromptForPlanMode(promptText: string): string {
  const body = promptText.trim()
  const directive = [
    '<plan_mode>',
    '当前处于【计划模式（只读分析与规划）】：',
    '1. 仅允许只读调研代码、检索资料与分析依赖，严禁修改任何文件、创建/删除文件或执行有副作用的写命令。',
    '2. 请结合真实代码上下文，给出清晰、结构化的实现方案（目标、涉及文件、关键改动点、边界/风险与验证计划），并在存在歧义时先向用户确认。',
    '3. 等待用户确认或切出计划模式后再开始动手修改。',
    '</plan_mode>',
  ].join('\n')
  return body ? `${directive}\n\n${body}` : directive
}
