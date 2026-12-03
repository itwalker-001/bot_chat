import type { ClientChannel } from 'ssh2'
import type { ProcessTransport } from './transport'

/**
 * Remote SSH exec stream transport implementing the exact same JSONL line-buffered
 * ProcessTransport contract as LocalProcessTransport.
 */
export class SshProcessTransport implements ProcessTransport {
  private readonly stream: ClientChannel
  private readonly lineHandlers = new Set<(line: string) => void>()
  private readonly stderrHandlers = new Set<(chunk: string) => void>()
  private readonly exitHandlers = new Set<(code: number | null, signal: NodeJS.Signals | null) => void>()
  private stdoutBuffer = ''
  private stderrTail = ''
  private exitCode: number | null = null
  private alive = true

  constructor(stream: ClientChannel) {
    this.stream = stream
    this.stream.setEncoding('utf-8')
    this.stream.stderr.setEncoding('utf-8')

    this.stream.on('data', (chunk: string) => {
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

    this.stream.stderr.on('data', (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-600)
      for (const handler of this.stderrHandlers) {
        handler(chunk)
      }
    })

    this.stream.on('close', (code: number | null) => {
      this.alive = false
      this.exitCode = code ?? 0
      if (this.stdoutBuffer.trim().length > 0) {
        const trailing = this.stdoutBuffer.trim()
        this.stdoutBuffer = ''
        for (const handler of this.lineHandlers) {
          handler(trailing)
        }
      }
      for (const handler of this.exitHandlers) {
        handler(code ?? 0, null)
      }
    })

    this.stream.on('error', (err: Error) => {
      this.alive = false
      for (const handler of this.stderrHandlers) {
        handler(`ssh stream error: ${err.message}\n`)
      }
      for (const handler of this.exitHandlers) {
        handler(-1, null)
      }
    })
  }

  writeLine(line: string): void {
    if (!this.alive || this.stream.destroyed) {
      const detail = this.stderrTail.trim()
      throw new Error(
        detail
          ? `远端 SSH 进程已提前退出 (code=${this.exitCode ?? '?'}): ${detail}`
          : `远端 SSH 进程不可写或已提前退出 (code=${this.exitCode ?? '?'})`,
      )
    }
    this.stream.write(`${line}\n`, 'utf-8')
  }

  endStdin(): void {
    if (!this.stream.destroyed) {
      this.stream.end()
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
    this.alive = false
    try {
      this.stream.signal(signal === 'SIGKILL' ? 'KILL' : 'TERM')
    } catch {
      // Some SSH servers ignore signal requests
    }
    try {
      this.stream.end()
      this.stream.close()
    } catch {
      // ignore
    }
  }

  isAlive(): boolean {
    return this.alive
  }
}
