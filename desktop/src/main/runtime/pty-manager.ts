import fs from 'fs'
import os from 'os'
import * as pty from 'node-pty'
import type { ClientChannel } from 'ssh2'
import type { HostConfig } from '../../shared/types'
import { expandTilde, resolveLoginShellPath } from './path-resolver'
import { buildRemoteProxyEnvPrefix, quoteRemoteShell } from './remote-env'
import type { SshPool } from './ssh-pool'

interface ManagedPty {
  tabId: string
  hostId: string
  kind: 'local' | 'remote'
  localPty?: pty.IPty
  remoteStream?: ClientChannel
  buffer: string
  flushTimer: NodeJS.Timeout | null
}

const FLUSH_INTERVAL_MS = 16

/**
 * Unified on-demand PTY manager for local (node-pty) and remote SSH terminal tabs.
 * Batches high-frequency output at ~60fps (16ms) to keep the renderer smooth.
 */
export class PtyManager {
  private readonly sshPool: SshPool
  private readonly onData: (ev: { tabId: string; data: string }) => void
  private readonly onExit: (ev: { tabId: string; code: number | null }) => void
  private readonly ptys = new Map<string, ManagedPty>()

  constructor(deps: {
    sshPool: SshPool
    onData: (ev: { tabId: string; data: string }) => void
    onExit: (ev: { tabId: string; code: number | null }) => void
  }) {
    this.sshPool = deps.sshPool
    this.onData = deps.onData
    this.onExit = deps.onExit
  }

  private enqueueOutput(entry: ManagedPty, chunk: string): void {
    entry.buffer += chunk
    if (entry.flushTimer) return
    entry.flushTimer = setTimeout(() => {
      entry.flushTimer = null
      if (entry.buffer) {
        const data = entry.buffer
        entry.buffer = ''
        this.onData({ tabId: entry.tabId, data })
      }
    }, FLUSH_INTERVAL_MS)
  }

  async attach(input: {
    host: HostConfig
    tabId: string
    cwd: string
    cols: number
    rows: number
  }): Promise<{ connected: boolean; cwd: string; error?: string }> {
    const { host, tabId, cwd, cols, rows } = input
    const existing = this.ptys.get(tabId)
    if (existing) {
      this.resize(tabId, cols, rows)
      return { connected: true, cwd }
    }

    if (host.kind === 'remote') {
      try {
        const envPrefix = buildRemoteProxyEnvPrefix(host)
        const remoteDir = cwd.startsWith('~/') ? `"$HOME"/${quoteRemoteShell(cwd.slice(2))}` : quoteRemoteShell(cwd)
        const init = cwd && cwd !== '~' ? `cd -- ${remoteDir} 2>/dev/null; ` : ''
        // Use a PTY exec when configured rather than SSH env requests (which require AcceptEnv).
        const command = envPrefix
          ? `sh -c ${quoteRemoteShell(`${envPrefix}${init}exec "\${SHELL:-/bin/sh}" -il`)}`
          : undefined
        const stream = await this.sshPool.openShell(host.id, { cols, rows, command })
        const entry: ManagedPty = {
          tabId,
          hostId: host.id,
          kind: 'remote',
          remoteStream: stream,
          buffer: '',
          flushTimer: null,
        }
        this.ptys.set(tabId, entry)
        stream.setEncoding('utf-8')
        stream.on('data', (chunk: string) => this.enqueueOutput(entry, chunk))
        stream.stderr?.setEncoding('utf-8')
        stream.stderr?.on('data', (chunk: string) => this.enqueueOutput(entry, chunk))
        stream.on('close', (code: number | null) => {
          this.cleanupEntry(tabId)
          this.onExit({ tabId, code: code ?? 0 })
        })
        if (!command && cwd && cwd !== '~') {
          stream.write(`cd '${cwd.replace(/'/g, `'\\''`)}' 2>/dev/null; clear\n`)
        }
        return { connected: true, cwd }
      } catch (err) {
        return {
          connected: false,
          cwd,
          error: err instanceof Error ? err.message : String(err),
        }
      }
    }

    const resolvedCwd = expandTilde(cwd || '~')
    const safeCwd = fs.existsSync(resolvedCwd) ? resolvedCwd : os.homedir()
    const shell =
      process.platform === 'win32'
        ? process.env.COMSPEC || 'powershell.exe'
        : process.env.SHELL || '/bin/bash'

    try {
      const localPty = pty.spawn(shell, [], {
        name: 'xterm-256color',
        cols: Math.max(20, cols),
        rows: Math.max(5, rows),
        cwd: safeCwd,
        env: {
          ...process.env,
          PATH: resolveLoginShellPath(),
          TERM: 'xterm-256color',
        } as Record<string, string>,
      })
      const entry: ManagedPty = {
        tabId,
        hostId: host.id,
        kind: 'local',
        localPty,
        buffer: '',
        flushTimer: null,
      }
      this.ptys.set(tabId, entry)
      localPty.onData((chunk) => this.enqueueOutput(entry, chunk))
      localPty.onExit(({ exitCode }) => {
        this.cleanupEntry(tabId)
        this.onExit({ tabId, code: exitCode })
      })
      return { connected: true, cwd: safeCwd }
    } catch (err) {
      return {
        connected: false,
        cwd: safeCwd,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  write(tabId: string, data: string): void {
    const entry = this.ptys.get(tabId)
    if (!entry) return
    if (entry.kind === 'local') {
      entry.localPty?.write(data)
    } else {
      entry.remoteStream?.write(data)
    }
  }

  resize(tabId: string, cols: number, rows: number): void {
    const entry = this.ptys.get(tabId)
    if (!entry) return
    const safeCols = Math.max(20, Math.floor(cols))
    const safeRows = Math.max(5, Math.floor(rows))
    try {
      if (entry.kind === 'local') {
        entry.localPty?.resize(safeCols, safeRows)
      } else {
        entry.remoteStream?.setWindow(safeRows, safeCols, 0, 0)
      }
    } catch {
      // ignore resize race on exiting pty
    }
  }

  detach(tabId: string): void {
    const entry = this.ptys.get(tabId)
    if (!entry) return
    this.cleanupEntry(tabId)
    try {
      if (entry.kind === 'local') {
        entry.localPty?.kill()
      } else {
        entry.remoteStream?.end()
        entry.remoteStream?.close()
      }
    } catch {
      // ignore
    }
  }

  disposeHost(hostId: string): void {
    for (const [tabId, entry] of Array.from(this.ptys.entries())) {
      if (entry.hostId === hostId) {
        this.detach(tabId)
      }
    }
  }

  disposeAll(): void {
    for (const tabId of Array.from(this.ptys.keys())) {
      this.detach(tabId)
    }
  }

  private cleanupEntry(tabId: string): void {
    const entry = this.ptys.get(tabId)
    if (!entry) return
    if (entry.flushTimer) {
      clearTimeout(entry.flushTimer)
      entry.flushTimer = null
    }
    if (entry.buffer) {
      const rest = entry.buffer
      entry.buffer = ''
      this.onData({ tabId, data: rest })
    }
    this.ptys.delete(tabId)
  }
}
