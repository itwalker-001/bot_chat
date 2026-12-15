import * as pty from 'node-pty'
import type { ClientChannel } from 'ssh2'
import type { HostConfig } from '../../shared/types'
import { resolveLoginShellPath } from './path-resolver'
import { remoteCd, requireLocalDirectory, requireRemoteDirectory } from './working-directory'
import { buildRemoteProxyEnvPrefix, quoteRemoteShell } from './remote-env'
import type { SshPool } from './ssh-pool'

interface ManagedPty {
  cwd: string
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
      return { connected: true, cwd: existing.cwd }
    }

    if (host.kind === 'remote') {
      try {
        const envPrefix = buildRemoteProxyEnvPrefix(host)
        await requireRemoteDirectory(this.sshPool, host.id, cwd)
        // Change directories before launching the shell, never by typing into a live PTY.
        const command = `sh -c ${quoteRemoteShell(`${envPrefix}${remoteCd(cwd)}; exec "\${SHELL:-/bin/sh}" -il`)}`
        const stream = await this.sshPool.openShell(host.id, { cols, rows, command })
        const entry: ManagedPty = {
          tabId,
          hostId: host.id,
          kind: 'remote',
          cwd,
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
          if (this.ptys.get(tabId) !== entry) return
          this.cleanupEntry(tabId)
          this.onExit({ tabId, code: code ?? 0 })
        })
        return { connected: true, cwd }
      } catch (err) {
        return {
          connected: false,
          cwd,
          error: err instanceof Error ? err.message : String(err),
        }
      }
    }

    const shell =
      process.platform === 'win32'
        ? process.env.COMSPEC || 'powershell.exe'
        : process.env.SHELL || '/bin/bash'

    try {
      const localPty = pty.spawn(shell, [], {
        name: 'xterm-256color',
        cols: Math.max(20, cols),
        rows: Math.max(5, rows),
        cwd: requireLocalDirectory(cwd),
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
        cwd,
        localPty,
        buffer: '',
        flushTimer: null,
      }
      this.ptys.set(tabId, entry)
      localPty.onData((chunk) => this.enqueueOutput(entry, chunk))
      localPty.onExit(({ exitCode }) => {
        if (this.ptys.get(tabId) !== entry) return
        this.cleanupEntry(tabId)
        this.onExit({ tabId, code: exitCode })
      })
      return { connected: true, cwd }
    } catch (err) {
      return {
        connected: false,
        cwd,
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
