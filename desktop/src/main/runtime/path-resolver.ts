import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

let cachedEnvPath: string | null = null

function expandWindowsEnvVars(value: string): string {
  return value.replace(/%([^%]+)%/g, (match, key: string) => {
    return process.env[key] ?? process.env[key.toUpperCase()] ?? match
  })
}

function normalizePathEntries(rawPath: string): string[] {
  return rawPath
    .split(path.delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean)
}

function readWindowsRegistryPath(): string[] {
  if (process.platform !== 'win32') return []
  const hives = [
    'HKCU\\Environment',
    'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment',
  ]
  const dirs: string[] = []
  for (const hive of hives) {
    try {
      const out = execFileSync('reg', ['query', hive, '/v', 'Path'], {
        encoding: 'utf-8',
        timeout: 2000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      const match = out.match(/Path\s+REG_(?:EXPAND_)?SZ\s+(.+)/i)
      if (match?.[1]) {
        const expanded = expandWindowsEnvVars(match[1].trim())
        dirs.push(...normalizePathEntries(expanded))
      }
    } catch {
      // Ignore missing registry keys or query errors
    }
  }
  return dirs
}

/**
 * Resolve full shell PATH for packaged Electron apps (macOS/Linux GUI launches often miss nvm/volta/local node bins;
 * Windows GUI launches may miss newly updated User/System registry PATH or common CLI install directories).
 */
export function resolveLoginShellPath(forceRefresh = false): string {
  if (cachedEnvPath && !forceRefresh) return cachedEnvPath
  const fallback = process.env.PATH ?? ''
  const home = process.env.USERPROFILE || os.homedir()
  const localAppData = process.env.LOCALAPPDATA || ''
  const appData = process.env.APPDATA || ''
  const programFiles = process.env.ProgramFiles || process.env.PROGRAMFILES || ''

  const extraDirs = (
    process.platform === 'win32'
      ? [
          appData ? path.join(appData, 'npm') : '',
          localAppData ? path.join(localAppData, 'Programs') : '',
          localAppData ? path.join(localAppData, 'Programs', 'Antigravity', 'bin') : '',
          localAppData ? path.join(localAppData, 'Programs', 'Antigravity', 'resources', 'app', 'bin') : '',
          localAppData ? path.join(localAppData, 'Programs', 'antigravity-cli') : '',
          localAppData ? path.join(localAppData, 'Programs', 'antigravity-cli', 'bin') : '',
          localAppData ? path.join(localAppData, 'Antigravity', 'bin') : '',
          localAppData ? path.join(localAppData, 'antigravity-cli', 'bin') : '',
          localAppData ? path.join(localAppData, 'Microsoft', 'WinGet', 'Links') : '',
          localAppData ? path.join(localAppData, 'pnpm') : '',
          programFiles ? path.join(programFiles, 'Antigravity', 'bin') : '',
          programFiles ? path.join(programFiles, 'Antigravity', 'resources', 'app', 'bin') : '',
          path.join(home, '.antigravity', 'bin'),
          path.join(home, '.antigravity-cli', 'bin'),
          path.join(home, '.gemini', 'antigravity-cli', 'bin'),
          path.join(home, '.gemini', 'bin'),
          path.join(home, '.local', 'bin'),
          path.join(home, '.volta', 'bin'),
          path.join(home, '.bun', 'bin'),
          path.join(home, '.cargo', 'bin'),
          path.join(home, 'scoop', 'shims'),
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

  let shellPathDirs: string[] = []
  if (process.platform === 'win32') {
    shellPathDirs = readWindowsRegistryPath()
  } else {
    const shell = process.env.SHELL || '/bin/bash'
    try {
      const out = execFileSync(shell, ['-lic', 'printf "__BOTCHAT_PATH__%s__END__" "$PATH"'], {
        encoding: 'utf-8',
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      const match = out.match(/__BOTCHAT_PATH__(.+?)__END__/)
      if (match?.[1]?.trim()) shellPathDirs = normalizePathEntries(match[1].trim())
    } catch {
      // Keep fallback PATH
    }
  }

  const merged = Array.from(
    new Set([...shellPathDirs, ...normalizePathEntries(fallback), ...extraDirs].filter(Boolean)),
  ).join(path.delimiter)

  cachedEnvPath = merged
  return merged
}

function searchExecutableInPath(binaryName: string, fullPath: string): string | null {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : ['']
  for (const dir of normalizePathEntries(fullPath)) {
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

export function resolveExecutable(binaryName: string): string | null {
  const cachedHit = searchExecutableInPath(binaryName, resolveLoginShellPath(false))
  if (cachedHit) return cachedHit

  // On miss, refresh PATH (e.g. CLI installed after app launch or updated in Windows Registry)
  const refreshedPath = resolveLoginShellPath(true)
  const refreshedHit = searchExecutableInPath(binaryName, refreshedPath)
  if (refreshedHit) return refreshedHit

  if (process.platform === 'win32') {
    try {
      const out = execFileSync('where.exe', [binaryName], {
        encoding: 'utf-8',
        timeout: 3000,
        windowsHide: true,
        env: { ...process.env, PATH: refreshedPath },
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      const lines = out
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
      const preferred =
        lines.find((line) => /\.(exe|cmd|bat)$/i.test(line) && fs.existsSync(line)) ??
        lines.find((line) => fs.existsSync(line))
      if (preferred) return preferred
    } catch {
      // Not found via where.exe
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
