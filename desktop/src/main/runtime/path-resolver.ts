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
      const out = execFileSync(shell, ['-lic', 'printf "__BOTCHAT_PATH__%s__END__" "$PATH"'], {
        encoding: 'utf-8',
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      const match = out.match(/__BOTCHAT_PATH__(.+?)__END__/)
      if (match?.[1]?.trim()) shellPath = match[1].trim()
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
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : ['']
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

/**
 * On Windows, npm-installed CLIs (pi.cmd, claude.cmd, codex.cmd) are .cmd shims.
 * Spawning .cmd with `shell: true` passes args through cmd.exe, which breaks multi-line
 * system prompts containing quotes, pipes, `&`, `<`, `>`, or newlines.
 * Unwrapping the npm .cmd shim to invoke `node.exe <entry.js> ...args` directly with
 * `shell: false` avoids cmd.exe completely and preserves all arguments verbatim.
 */
export function unwrapWindowsCmdShim(
  command: string,
  args: string[],
): { command: string; args: string[]; shell: boolean } {
  if (process.platform !== 'win32' || !/\.(cmd|bat)$/i.test(command)) {
    return { command, args, shell: false }
  }
  try {
    const content = fs.readFileSync(command, 'utf-8')
    const jsMatch = content.match(/"%(?:dp0|~dp0)%(?:\\|\/)([^"]+\.(?:m?js|cjs))"/i)
    if (jsMatch?.[1]) {
      const scriptPath = path.resolve(path.dirname(command), jsMatch[1])
      if (fs.existsSync(scriptPath)) {
        const nodeBin = resolveExecutable('node') || 'node'
        return { command: nodeBin, args: [scriptPath, ...args], shell: false }
      }
    }
    const exeMatch = content.match(/"%(?:dp0|~dp0)%(?:\\|\/)([^"]+\.exe)"/i)
    if (exeMatch?.[1]) {
      const exePath = path.resolve(path.dirname(command), exeMatch[1])
      if (fs.existsSync(exePath)) {
        return { command: exePath, args, shell: false }
      }
    }
  } catch {
    // Fall back to shell: true below
  }
  return { command, args, shell: true }
}
