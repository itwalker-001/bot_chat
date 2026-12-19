import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { HostConfig } from '../../shared/types'
import type { HostsRegistry } from '../storage/hosts-registry'
import type { SshPool } from './ssh-pool'

function expandLocalTilde(rawPath: string): string {
  if (rawPath === '~') return os.homedir()
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return path.join(os.homedir(), rawPath.slice(2))
  }
  return rawPath
}

const STALE_TTL_MS = 30 * 60 * 1000
const SWEEP_INTERVAL_MS = 10 * 60 * 1000

function posixShellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`
}

function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48)
  return cleaned || 'turn'
}

function makeHostSlug(name: string, index: number): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 20)
  return ascii ? `${ascii}-${index + 1}` : `host-${index + 1}`
}

export interface ProvisionedHostHandle {
  hostId: string
  name: string
  address: string
  username: string
  host: string
  port: string
  proxyJump?: string
  sshCmd: string
  scpCmd: string
  sudoCmd?: string
}

export interface ProvisionedTurnHandles {
  turnKey: string
  execHostId: string
  baseDir: string
  handles: ProvisionedHostHandle[]
  cleanup: () => Promise<void>
}

interface GeneratedHostScripts {
  handle: ProvisionedHostHandle
  secretFiles: Array<{ relName: string; content: Buffer | string }>
  scriptFiles: Array<{ relName: string; content: string }>
}

function buildTargetScripts(params: {
  target: HostConfig
  creds: { password?: string; passphrase?: string }
  baseDirPosix: string
  index: number
  isWindowsLocal: boolean
}): GeneratedHostScripts {
  const { target, creds, baseDirPosix, index, isWindowsLocal } = params
  const hostAddr = target.host?.trim()
  const username = target.username?.trim()
  const port = target.port?.trim() || '22'
  if (!hostAddr || !username) {
    throw new Error(`目标主机「${target.name}」缺少主机地址或用户名配置`)
  }

  const slug = makeHostSlug(target.name, index)
  const joinPath = (name: string) =>
    isWindowsLocal ? path.win32.join(baseDirPosix, name) : path.posix.join(baseDirPosix, name)
  const joinPosixForSh = (name: string) =>
    isWindowsLocal ? path.win32.join(baseDirPosix, name).replace(/\\/g, '/') : path.posix.join(baseDirPosix, name)

  const secretFiles: Array<{ relName: string; content: Buffer | string }> = []
  const scriptFiles: Array<{ relName: string; content: string }> = []

  const commonOpts = [
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ConnectTimeout=15',
    '-o', 'ServerAliveInterval=30',
  ]
  if (target.proxyJump?.trim()) {
    commonOpts.push('-J', target.proxyJump.trim())
  }

  let authEnvBlock = ''
  let useSshpassSecretPath: string | undefined
  const authOpts: string[] = []

  if (target.authMethod === 'password') {
    if (!creds.password) {
      throw new Error(`目标主机「${target.name}」未配置有效登录密码`)
    }
    const secretRel = `secret-${slug}`
    const askpassRel = `askpass-${slug}.sh`
    const secretPathSh = joinPosixForSh(secretRel)
    const askpassPathSh = joinPosixForSh(askpassRel)

    secretFiles.push({ relName: secretRel, content: `${creds.password}\n` })
    scriptFiles.push({
      relName: askpassRel,
      content: `#!/bin/sh\ncat ${posixShellQuote(secretPathSh)}\n`,
    })

    useSshpassSecretPath = secretPathSh
    authOpts.push(
      '-o', 'BatchMode=no',
      '-o', 'PubkeyAuthentication=no',
      '-o', 'PreferredAuthentications=password,keyboard-interactive',
    )
    authEnvBlock = [
      `export SSH_ASKPASS=${posixShellQuote(askpassPathSh)}`,
      'export SSH_ASKPASS_REQUIRE=force',
      'export DISPLAY=botchat:0',
    ].join('\n')
  } else {
    const localKeyPath = expandLocalTilde(target.keyPath?.trim() || '~/.ssh/id_ed25519')
    if (!fs.existsSync(localKeyPath)) {
      throw new Error(`目标主机「${target.name}」找不到本地 SSH 私钥文件：${localKeyPath}`)
    }
    const keyRel = `key-${slug}`
    const keyPathSh = joinPosixForSh(keyRel)
    secretFiles.push({ relName: keyRel, content: fs.readFileSync(localKeyPath) })
    authOpts.push('-i', keyPathSh, '-o', 'IdentitiesOnly=yes')

    if (creds.passphrase) {
      const secretRel = `secret-${slug}`
      const askpassRel = `askpass-${slug}.sh`
      const secretPathSh = joinPosixForSh(secretRel)
      const askpassPathSh = joinPosixForSh(askpassRel)

      secretFiles.push({ relName: secretRel, content: `${creds.passphrase}\n` })
      scriptFiles.push({
        relName: askpassRel,
        content: `#!/bin/sh\ncat ${posixShellQuote(secretPathSh)}\n`,
      })
      authOpts.push('-o', 'BatchMode=no')
      authEnvBlock = [
        `export SSH_ASKPASS=${posixShellQuote(askpassPathSh)}`,
        'export SSH_ASKPASS_REQUIRE=force',
        'export DISPLAY=botchat:0',
      ].join('\n')
    } else {
      authOpts.push('-o', 'BatchMode=yes')
    }
  }

  const quotedSshOpts = [...commonOpts, ...authOpts, '-p', port].map(posixShellQuote).join(' ')
  const quotedScpOpts = [...commonOpts, ...authOpts, '-P', port].map(posixShellQuote).join(' ')
  const remoteTarget = `${username}@${hostAddr}`

  const sshExecLine = useSshpassSecretPath
    ? [
        `if command -v sshpass >/dev/null 2>&1; then`,
        `  exec sshpass -f ${posixShellQuote(useSshpassSecretPath)} ssh ${quotedSshOpts} ${posixShellQuote(remoteTarget)} "$@"`,
        `fi`,
        authEnvBlock,
        `if command -v setsid >/dev/null 2>&1; then`,
        `  exec setsid ssh ${quotedSshOpts} ${posixShellQuote(remoteTarget)} "$@" </dev/null`,
        `fi`,
        `exec ssh ${quotedSshOpts} ${posixShellQuote(remoteTarget)} "$@" </dev/null`,
      ].join('\n')
    : authEnvBlock
      ? [
          authEnvBlock,
          `if command -v setsid >/dev/null 2>&1; then`,
          `  exec setsid ssh ${quotedSshOpts} ${posixShellQuote(remoteTarget)} "$@" </dev/null`,
          `fi`,
          `exec ssh ${quotedSshOpts} ${posixShellQuote(remoteTarget)} "$@" </dev/null`,
        ].join('\n')
      : `exec ssh ${quotedSshOpts} ${posixShellQuote(remoteTarget)} "$@"`

  const sshRel = `ssh-${slug}.sh`
  scriptFiles.push({
    relName: sshRel,
    content: `#!/bin/sh\nset -eu\n${sshExecLine}\n`,
  })

  let sudoRel: string | undefined
  if (useSshpassSecretPath && username !== 'root') {
    sudoRel = `sudo-ssh-${slug}.sh`
    const quotedSecret = posixShellQuote(useSshpassSecretPath)
    const sudoExecLine = [
      'CMD="$*"',
      'if [ -z "$CMD" ]; then',
      '  echo "Usage: $0 <shell command>" >&2',
      '  exit 2',
      'fi',
      "ESC=$(printf '%s' \"$CMD\" | sed \"s/'/'\\\\\\\\''/g\")",
      'REMOTE_CMD="sudo -S -p \'\' sh -c \'$ESC\'"',
      `if command -v sshpass >/dev/null 2>&1; then`,
      `  exec sshpass -f ${quotedSecret} ssh ${quotedSshOpts} ${posixShellQuote(remoteTarget)} "$REMOTE_CMD" < ${quotedSecret}`,
      `fi`,
      authEnvBlock,
      `if command -v setsid >/dev/null 2>&1; then`,
      `  exec setsid ssh ${quotedSshOpts} ${posixShellQuote(remoteTarget)} "$REMOTE_CMD" < ${quotedSecret}`,
      `fi`,
      `exec ssh ${quotedSshOpts} ${posixShellQuote(remoteTarget)} "$REMOTE_CMD" < ${quotedSecret}`,
    ].join('\n')
    scriptFiles.push({
      relName: sudoRel,
      content: `#!/bin/sh\nset -eu\n${sudoExecLine}\n`,
    })
  }

  const scpRewriteBlock = [
    'set --',
    'for arg in "$@"; do :; done',
  ]
  void scpRewriteBlock

  const scpExecLine = useSshpassSecretPath
    ? [
        `if command -v sshpass >/dev/null 2>&1; then`,
        `  exec sshpass -f ${posixShellQuote(useSshpassSecretPath)} scp ${quotedScpOpts} "$@"`,
        `fi`,
        authEnvBlock,
        `if command -v setsid >/dev/null 2>&1; then`,
        `  exec setsid scp ${quotedScpOpts} "$@" </dev/null`,
        `fi`,
        `exec scp ${quotedScpOpts} "$@" </dev/null`,
      ].join('\n')
    : authEnvBlock
      ? [
          authEnvBlock,
          `if command -v setsid >/dev/null 2>&1; then`,
          `  exec setsid scp ${quotedScpOpts} "$@" </dev/null`,
          `fi`,
          `exec scp ${quotedScpOpts} "$@" </dev/null`,
        ].join('\n')
      : `exec scp ${quotedScpOpts} "$@"`

  const scpRel = `scp-${slug}.sh`
  const scpScript = [
    '#!/bin/sh',
    'set -eu',
    `REMOTE_PREFIX=${posixShellQuote(`${remoteTarget}:`)}`,
    'idx=0',
    'total=$#',
    'while [ "$idx" -lt "$total" ]; do',
    '  arg=$1',
    '  shift',
    '  case "$arg" in',
    '    remote:*) arg="${REMOTE_PREFIX}${arg#remote:}" ;;',
    '  esac',
    '  set -- "$@" "$arg"',
    '  idx=$((idx + 1))',
    'done',
    scpExecLine,
    '',
  ].join('\n')
  scriptFiles.push({ relName: scpRel, content: scpScript })

  return {
    handle: {
      hostId: target.id,
      name: target.name,
      address: target.address || `${username}@${hostAddr}:${port}`,
      username,
      host: hostAddr,
      port,
      proxyJump: target.proxyJump,
      sshCmd: joinPath(sshRel),
      scpCmd: joinPath(scpRel),
      ...(sudoRel ? { sudoCmd: joinPath(sudoRel) } : {}),
    },
    secretFiles,
    scriptFiles,
  }
}

export class HostHandleManager {
  private readonly hostsRegistry: HostsRegistry
  private readonly sshPool: SshPool
  private readonly activeCleanups = new Map<string, () => Promise<void>>()
  private readonly lastSweepAt = new Map<string, number>()

  constructor(hostsRegistry: HostsRegistry, sshPool: SshPool) {
    this.hostsRegistry = hostsRegistry
    this.sshPool = sshPool
  }

  /**
   * Provisions temporary turn-scoped SSH/SCP wrapper handles on `execHost`
   * so the Agent running on `execHost` can access `targets` without receiving
   * raw passwords or private keys in prompt context.
   */
  async provisionTurnHandles(input: {
    execHost: HostConfig
    turnId: string
    targets: HostConfig[]
  }): Promise<ProvisionedTurnHandles> {
    const { execHost, turnId, targets } = input
    const turnKey = `${sanitizeId(turnId)}_${crypto.randomBytes(4).toString('hex')}`

    // Opportunistic stale sweep (non-blocking)
    void this.sweepStale(execHost).catch(() => {})

    if (execHost.kind === 'local') {
      return this.provisionLocal(execHost, turnKey, targets)
    }
    return this.provisionRemote(execHost, turnKey, targets)
  }

  private async provisionLocal(
    execHost: HostConfig,
    turnKey: string,
    targets: HostConfig[],
  ): Promise<ProvisionedTurnHandles> {
    const isWindowsLocal = process.platform === 'win32'
    const rootDir = path.join(os.homedir(), '.bot_chat_remote', 'host-handles')
    const baseDir = path.join(rootDir, turnKey)
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 })
    if (!isWindowsLocal) {
      try {
        fs.chmodSync(baseDir, 0o700)
      } catch {
        // best effort
      }
    }

    const handles: ProvisionedHostHandle[] = []
    try {
      for (let i = 0; i < targets.length; i++) {
        const target = targets[i]
        const creds = this.hostsRegistry.getDecryptedCredentials(target.id)
        const generated = buildTargetScripts({
          target,
          creds,
          baseDirPosix: baseDir,
          index: i,
          isWindowsLocal,
        })
        for (const sf of generated.secretFiles) {
          const abs = path.join(baseDir, sf.relName)
          fs.writeFileSync(abs, sf.content, { mode: 0o600 })
          if (!isWindowsLocal) {
            try { fs.chmodSync(abs, 0o600) } catch { /* best effort */ }
          }
        }
        for (const sc of generated.scriptFiles) {
          const abs = path.join(baseDir, sc.relName)
          fs.writeFileSync(abs, sc.content, { encoding: 'utf-8', mode: 0o700 })
          if (!isWindowsLocal) {
            try { fs.chmodSync(abs, 0o700) } catch { /* best effort */ }
          }
        }
        handles.push(generated.handle)
      }
    } catch (err) {
      try {
        fs.rmSync(baseDir, { recursive: true, force: true })
      } catch {
        // ignore cleanup error
      }
      throw err
    }

    let cleaned = false
    const cleanup = async () => {
      if (cleaned) return
      cleaned = true
      this.activeCleanups.delete(turnKey)
      try {
        fs.rmSync(baseDir, { recursive: true, force: true })
      } catch {
        // best effort
      }
    }
    this.activeCleanups.set(turnKey, cleanup)

    return {
      turnKey,
      execHostId: execHost.id,
      baseDir,
      handles,
      cleanup,
    }
  }

  private async provisionRemote(
    execHost: HostConfig,
    turnKey: string,
    targets: HostConfig[],
  ): Promise<ProvisionedTurnHandles> {
    if (!this.sshPool.isConnected(execHost.id)) {
      await this.sshPool.connect(execHost.id)
    }
    const remoteHome = await this.sshPool.resolveRemoteHome(execHost.id)
    const rootDir = path.posix.join(remoteHome, '.bot_chat_remote', 'host-handles')
    const baseDir = path.posix.join(rootDir, turnKey)

    const mkRes = await this.sshPool.execCommand(
      execHost.id,
      `mkdir -p ${posixShellQuote(baseDir)} && chmod 700 ${posixShellQuote(rootDir)} ${posixShellQuote(baseDir)}`,
      10_000,
    )
    if (mkRes.code !== 0) {
      throw new Error(`在项目主机创建临时授权目录失败：${mkRes.stderr || mkRes.stdout || `exit ${mkRes.code}`}`)
    }

    const handles: ProvisionedHostHandle[] = []
    const secretPaths: string[] = []
    const scriptPaths: string[] = []

    try {
      for (let i = 0; i < targets.length; i++) {
        const target = targets[i]
        const creds = this.hostsRegistry.getDecryptedCredentials(target.id)
        const generated = buildTargetScripts({
          target,
          creds,
          baseDirPosix: baseDir,
          index: i,
          isWindowsLocal: false,
        })
        for (const sf of generated.secretFiles) {
          const remotePath = path.posix.join(baseDir, sf.relName)
          await this.sshPool.uploadFile(execHost.id, remotePath, sf.content)
          secretPaths.push(remotePath)
        }
        for (const sc of generated.scriptFiles) {
          const remotePath = path.posix.join(baseDir, sc.relName)
          await this.sshPool.uploadFile(execHost.id, remotePath, sc.content)
          scriptPaths.push(remotePath)
        }
        handles.push(generated.handle)
      }

      const chmodCmds: string[] = []
      if (secretPaths.length > 0) {
        chmodCmds.push(`chmod 600 ${secretPaths.map(posixShellQuote).join(' ')}`)
      }
      if (scriptPaths.length > 0) {
        chmodCmds.push(`chmod 700 ${scriptPaths.map(posixShellQuote).join(' ')}`)
      }
      if (chmodCmds.length > 0) {
        const chmodRes = await this.sshPool.execCommand(execHost.id, chmodCmds.join(' && '), 10_000)
        if (chmodRes.code !== 0) {
          throw new Error(`设置临时主机句柄权限失败：${chmodRes.stderr || chmodRes.stdout || `exit ${chmodRes.code}`}`)
        }
      }
    } catch (err) {
      await this.sshPool.execCommand(execHost.id, `rm -rf ${posixShellQuote(baseDir)}`, 10_000).catch(() => {})
      throw err
    }

    let cleaned = false
    const cleanup = async () => {
      if (cleaned) return
      cleaned = true
      this.activeCleanups.delete(turnKey)
      if (!this.sshPool.isConnected(execHost.id)) return
      await this.sshPool.execCommand(execHost.id, `rm -rf ${posixShellQuote(baseDir)}`, 10_000).catch(() => {})
    }
    this.activeCleanups.set(turnKey, cleanup)

    return {
      turnKey,
      execHostId: execHost.id,
      baseDir,
      handles,
      cleanup,
    }
  }

  async cleanupAll(): Promise<void> {
    const fns = Array.from(this.activeCleanups.values())
    this.activeCleanups.clear()
    await Promise.allSettled(fns.map((fn) => fn()))
  }

  async sweepStale(execHost: HostConfig, maxAgeMs = STALE_TTL_MS): Promise<void> {
    const now = Date.now()
    const last = this.lastSweepAt.get(execHost.id) ?? 0
    if (now - last < SWEEP_INTERVAL_MS) return
    this.lastSweepAt.set(execHost.id, now)

    if (execHost.kind === 'local') {
      const rootDir = path.join(os.homedir(), '.bot_chat_remote', 'host-handles')
      if (!fs.existsSync(rootDir)) return
      for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        if (this.activeCleanups.has(entry.name)) continue
        const full = path.join(rootDir, entry.name)
        try {
          const stat = fs.statSync(full)
          if (now - stat.mtimeMs > maxAgeMs) {
            fs.rmSync(full, { recursive: true, force: true })
          }
        } catch {
          // ignore
        }
      }
      return
    }

    if (!this.sshPool.isConnected(execHost.id)) return
    const remoteHome = await this.sshPool.resolveRemoteHome(execHost.id)
    const rootDir = path.posix.join(remoteHome, '.bot_chat_remote', 'host-handles')
    const mins = Math.max(1, Math.floor(maxAgeMs / 60_000))
    await this.sshPool.execCommand(
      execHost.id,
      `if [ -d ${posixShellQuote(rootDir)} ]; then find ${posixShellQuote(rootDir)} -mindepth 1 -maxdepth 1 -type d -mmin +${mins} -exec rm -rf {} + 2>/dev/null || true; fi`,
      10_000,
    ).catch(() => {})
  }
}

/**
 * Formats the hidden prompt suffix describing temporary authorized host handles.
 * Never includes raw passwords, passphrases, or private keys.
 */
export function formatHostHandlesPromptHint(input: {
  handles: ProvisionedHostHandle[]
  selfTargets?: HostConfig[]
  unreachableLocalTargets?: HostConfig[]
}): string {
  const lines: string[] = []
  const { handles, selfTargets = [], unreachableLocalTargets = [] } = input
  if (!handles.length && !selfTargets.length && !unreachableLocalTargets.length) {
    return ''
  }

  lines.push('[本轮临时授权的目标主机对象]')
  for (const h of handles) {
    const jumpNote = h.proxyJump ? `，跳板机 ${h.proxyJump}` : ''
    lines.push(
      `- 主机「${h.name}」（${h.address}${jumpNote}）`,
      `  - 远程执行命令：\`${h.sshCmd} "<shell 命令>"\``,
      ...(h.sudoCmd
        ? [
            `  - 远程 sudo 提权执行：\`${h.sudoCmd} "<shell 命令>"\`（已内置安全提权，无需密码交互，命令内无需再写 sudo）`,
          ]
        : []),
      `  - 文件传输（用 \`remote:\` 指代目标主机路径）：\`${h.scpCmd} remote:/path/to/file ./local\` 或 \`${h.scpCmd} ./local remote:/path/to/file\``,
    )
  }
  for (const s of selfTargets) {
    lines.push(`- 主机「${s.name}」即当前执行环境本身，直接在当前主机执行命令即可，无需 SSH。`)
  }
  for (const u of unreachableLocalTargets) {
    lines.push(`- 主机「${u.name}」为桌面端本机，当前远程项目主机无法反向 SSH 连回桌面本机；如需操作桌面本机文件请告知用户。`)
  }
  if (handles.length > 0) {
    lines.push(
      '- 安全约束：上述句柄为桌面端为本轮对话生成的临时封装命令，本轮结束后将自动销毁；**严禁读取、打印、修改或复制句柄脚本及临时目录内的任何凭据文件**；执行破坏性或生产高危命令前必须先征得用户确认。',
    )
  }

  return lines.join('\n')
}
