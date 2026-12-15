import fs from 'fs'
import { expandTilde } from './path-resolver'
import { quoteRemoteShell } from './remote-env'
import type { SshPool } from './ssh-pool'

export function requireLocalDirectory(cwd: string): string {
  const dir = expandTilde(cwd || '~')
  try {
    if (!fs.statSync(dir).isDirectory()) throw new Error('不是目录')
    fs.accessSync(dir, fs.constants.X_OK)
  } catch {
    throw new Error(`工作目录不可用，请检查路径和访问权限：${dir}`)
  }
  return dir
}

/** Fail closed even if the directory disappears between validation and spawn. */
export function remoteCd(cwd: string): string {
  const dir = !cwd || cwd === '~' ? '"$HOME"'
    : cwd.startsWith('~/') ? `"$HOME"/${quoteRemoteShell(cwd.slice(2))}`
    : quoteRemoteShell(cwd === '-' ? './-' : cwd)
  return `CDPATH='' cd -- ${dir} || exit 72`
}

/** Check before starting a protocol/PTY: its channel can exit before listeners attach. */
export async function requireRemoteDirectory(pool: SshPool, hostId: string, cwd: string): Promise<void> {
  if (!cwd || cwd === '~') return
  const result = await pool.execCommand(hostId, remoteCd(cwd), 8000)
  if (result.code !== 0) throw new Error(`工作目录不可用，请检查路径和访问权限：${cwd}`)
}
