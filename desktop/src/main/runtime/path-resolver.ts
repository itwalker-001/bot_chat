import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

let cachedEnvPath: string | null = null

/**
 * Resolve full shell PATH for packaged Electron apps (macOS/Linux GUI launches often miss nvm/volta/local node bins).
 */
export function resolveLoginShellPath(): string {
  if (cachedEnvPath) return cachedEnvPath
  const fallback = process.env.PATH ?? ''
  const extraDirs = (
    process.platform === 'win32'
      ? [
          process.env.APPDATA ? path.join(process.env.APPDATA, 'npm') : '',
          process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs') : '',
          path.join(process.env.USERPROFILE || os.homedir(), '.local', 'bin'),
          path.join(process.env.USERPROFILE || os.homedir(), '.volta', 'bin'),
        ]
      : [
          path.join(os.homedir(), '.local', 'node', 'bin'),
          path.join(os.homedir(), '.local', 'bin'),
          path.join(os.homedir(), '.volta', 'bin'),
          path.join(os.homedir(), '.pnpm-global', 'bin'),
          '/opt/homebrew/bin',
          '/usr/local/bin',
        ]
  ).filter((d) => Boolean(d) && fs.existsSync(d))

  let shellPath = fallback
  if (process.platform !== 'win32') {
    const shell = process.env.SHELL || '/bin/bash'
    try {
      const out = execFileSync(shell, ['-lc', 'printf %s "$PATH"'], {
        encoding: 'utf-8',
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
      if (out) shellPath = out
    } catch {
      // Keep fallback PATH
    }
  }

  const merged = Array.from(
    new Set([...shellPath.split(path.delimiter), ...extraDirs, ...fallback.split(path.delimiter)].filter(Boolean)),
  ).join(path.delimiter)

  cachedEnvPath = merged
  return merged
}

export function resolveExecutable(binaryName: string): string | null {
  const fullPath = resolveLoginShellPath()
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  for (const dir of fullPath.split(path.delimiter)) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${binaryName}${ext}`)
      try {
        const stat = fs.statSync(candidate)
        if (!stat.isFile()) continue
        if (process.platform !== 'win32') {
          fs.accessSync(candidate, fs.constants.X_OK)
        }
        return candidate
      } catch {
        // continue
      }
    }
  }
  return null
}

export function expandTilde(inputPath: string): string {
  if (!inputPath) return os.homedir()
  if (inputPath === '~') return os.homedir()
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.join(os.homedir(), inputPath.slice(2))
  }
  return inputPath
}
