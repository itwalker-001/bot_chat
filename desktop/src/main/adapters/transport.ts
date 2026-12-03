import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { resolveLoginShellPath, unwrapWindowsCmdShim } from '../runtime/path-resolver'

export interface SpawnSpec {
  command: string
  args: string[]
  cwd: string
  env?: Record<string, string>
}

export interface ProcessTransport {
  writeLine(line: string): void
  endStdin?(): void
  onLine(handler: (line: string) => void): () => void
  onStderr(handler: (chunk: string) => void): () => void
  onExit(handler: (code: number | null, signal: NodeJS.Signals | null) => void): () => void
  kill(signal?: NodeJS.Signals): void
  isAlive(): boolean
}

/**
 * Local subprocess transport with strict UTF-8 newline-delimited JSON (JSONL) line buffering.
 * Mirrors Orca's managed provider supervisor transport pattern.
 */
export class LocalProcessTransport implements ProcessTransport {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly lineHandlers = new Set<(line: string) => void>()
  private readonly stderrHandlers = new Set<(chunk: string) => void>()
  private readonly exitHandlers = new Set<(code: number | null, signal: NodeJS.Signals | null) => void>()
  private stdoutBuffer = ''
  private stderrTail = ''
  private exitCode: number | null = null
  private alive = true

  constructor(spec: SpawnSpec) {
    const resolved = unwrapWindowsCmdShim(spec.command, spec.args)
    this.child = spawn(resolved.command, resolved.args, {
      cwd: spec.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: resolved.shell,
      windowsHide: true,
      env: {
        ...process.env,
        PATH: resolveLoginShellPath(),
        ...spec.env,
      },
    })

    this.child.stdout.setEncoding('utf-8')
    this.child.stderr.setEncoding('utf-8')

    this.child.stdout.on('data', (chunk: string) => {
      this.stdoutBuffer += chunk
      let newlineIdx = this.stdoutBuffer.indexOf('\n')
      while (newlineIdx !== -1) {
        const line = this.stdoutBuffer.slice(0, newlineIdx).replace(/\r$/, '')
        this.stdoutBuffer = this.stdoutBuffer.slice(newlineIdx + 1)
        if (line.length > 0) {
          for (const handler of this.lineHandlers) {
            handler(line)
          }
        }
        newlineIdx = this.stdoutBuffer.indexOf('\n')
      }
    })

    this.child.stderr.on('data', (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-600)
      for (const handler of this.stderrHandlers) {
        handler(chunk)
      }
    })

    this.child.on('exit', (code, signal) => {
      this.alive = false
      this.exitCode = code
      if (this.stdoutBuffer.trim().length > 0) {
        const trailing = this.stdoutBuffer.trim()
        this.stdoutBuffer = ''
        for (const handler of this.lineHandlers) {
          handler(trailing)
        }
      }
      for (const handler of this.exitHandlers) {
        handler(code, signal)
      }
    })

    this.child.on('error', (err) => {
      this.alive = false
      for (const handler of this.stderrHandlers) {
        handler(`spawn error: ${err.message}\n`)
      }
      for (const handler of this.exitHandlers) {
        handler(-1, null)
      }
    })
  }

  writeLine(line: string): void {
    if (!this.alive || this.child.stdin.destroyed) {
      const detail = this.stderrTail.trim()
      throw new Error(
        detail
          ? `本地进程已提前退出 (code=${this.exitCode ?? '?'}): ${detail}`
          : `本地进程不可写或已提前退出 (code=${this.exitCode ?? '?'})`,
      )
    }
    this.child.stdin.write(`${line}\n`, 'utf-8')
  }

  endStdin(): void {
    if (!this.child.stdin.destroyed) {
      this.child.stdin.end()
    }
  }

  onLine(handler: (line: string) => void): () => void {
    this.lineHandlers.add(handler)
    return () => this.lineHandlers.delete(handler)
  }

  onStderr(handler: (chunk: string) => void): () => void {
    this.stderrHandlers.add(handler)
    return () => this.stderrHandlers.delete(handler)
  }

  onExit(handler: (code: number | null, signal: NodeJS.Signals | null) => void): () => void {
    this.exitHandlers.add(handler)
    return () => this.exitHandlers.delete(handler)
  }

  kill(signal: NodeJS.Signals = 'SIGTERM'): void {
    if (!this.alive) return
    try {
      this.child.kill(signal)
    } catch {
      // Process already exited
    }
  }

  isAlive(): boolean {
    return this.alive
  }
}
