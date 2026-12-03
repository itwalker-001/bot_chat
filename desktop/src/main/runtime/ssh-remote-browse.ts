import type { RemoteCreateDirResult, RemoteDirEntry, RemoteDirListResult } from '../../shared/ipc'
import type { SshPool } from './ssh-pool'

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function joinPosix(base: string, name: string): string {
  if (!base || base === '/') return `/${name}`
  return `${base.replace(/\/+$/, '')}/${name}`
}

function parentPosix(dir: string): string | null {
  const cleaned = dir.replace(/\/+$/, '')
  if (!cleaned || cleaned === '/') return null
  const idx = cleaned.lastIndexOf('/')
  if (idx <= 0) return '/'
  return cleaned.slice(0, idx)
}

export async function browseRemoteDirectory(
  sshPool: SshPool,
  hostId: string,
  dirPath?: string,
): Promise<RemoteDirListResult> {
  const rawTarget = (dirPath ?? '').trim()
  const script = [
    'HOME_DIR="$HOME"',
    `TARGET=${shellQuote(rawTarget)}`,
    'if [ -z "$TARGET" ] || [ "$TARGET" = "~" ]; then',
    '  TARGET="$HOME_DIR"',
    'else',
    '  case "$TARGET" in',
    '    "~/"*) TARGET="$HOME_DIR/${TARGET#~/}" ;;',
    '  esac',
    'fi',
    'if [ ! -e "$TARGET" ]; then',
    '  printf "ERR:NOT_FOUND:%s\\n" "$TARGET" >&2',
    '  exit 2',
    'fi',
    'if [ ! -d "$TARGET" ]; then',
    '  printf "ERR:NOT_DIR:%s\\n" "$TARGET" >&2',
    '  exit 3',
    'fi',
    'cd -- "$TARGET" 2>/dev/null || { printf "ERR:NO_ACCESS:%s\\n" "$TARGET" >&2; exit 4; }',
    'CUR=$(pwd)',
    'CUR_GIT=0; [ -e ".git" ] && CUR_GIT=1',
    'printf "HOME\\t%s\\n" "$HOME_DIR"',
    'printf "PWD\\t%s\\n" "$CUR"',
    'printf "CURGIT\\t%s\\n" "$CUR_GIT"',
    'for name in .[!.]* ..?* *; do',
    '  [ -e "$name" ] || [ -L "$name" ] || continue',
    '  [ -d "$name" ] || continue',
    '  is_link=0; [ -L "$name" ] && is_link=1',
    '  is_git=0; [ -e "$name/.git" ] && is_git=1',
    '  printf "DIR\\t%s\\t%s\\t%s\\n" "$is_link" "$is_git" "$name"',
    'done',
  ].join('\n')

  try {
    const res = await sshPool.execCommand(hostId, `sh -c ${shellQuote(script)}`, 15_000)
    if (res.code !== 0) {
      const errText = res.stderr.trim()
      let message = errText || `无法读取远程目录（退出码 ${res.code}）`
      if (errText.startsWith('ERR:NOT_FOUND:')) {
        message = `目录不存在：${errText.slice('ERR:NOT_FOUND:'.length)}`
      } else if (errText.startsWith('ERR:NOT_DIR:')) {
        message = `目标不是目录：${errText.slice('ERR:NOT_DIR:'.length)}`
      } else if (errText.startsWith('ERR:NO_ACCESS:')) {
        message = `无权限访问目录：${errText.slice('ERR:NO_ACCESS:'.length)}`
      }
      return {
        ok: false,
        cwd: rawTarget || '~',
        homeDir: '',
        parentDir: null,
        isGitRepo: false,
        entries: [],
        error: message,
      }
    }

    let homeDir = ''
    let cwd = rawTarget || '/'
    let isGitRepo = false
    const entries: RemoteDirEntry[] = []

    for (const line of res.stdout.split(/\r?\n/)) {
      if (!line) continue
      if (line.startsWith('HOME\t')) {
        homeDir = line.slice(5)
      } else if (line.startsWith('PWD\t')) {
        cwd = line.slice(4)
      } else if (line.startsWith('CURGIT\t')) {
        isGitRepo = line.slice(7) === '1'
      } else if (line.startsWith('DIR\t')) {
        const rest = line.slice(4)
        const tab1 = rest.indexOf('\t')
        const tab2 = tab1 >= 0 ? rest.indexOf('\t', tab1 + 1) : -1
        if (tab1 < 0 || tab2 < 0) continue
        const isSymlink = rest.slice(0, tab1) === '1'
        const entryGit = rest.slice(tab1 + 1, tab2) === '1'
        const name = rest.slice(tab2 + 1)
        if (!name || name === '.' || name === '..') continue
        entries.push({
          name,
          path: joinPosix(cwd, name),
          isHidden: name.startsWith('.'),
          isSymlink,
          isGitRepo: entryGit,
        })
      }
    }

    entries.sort((a, b) => {
      if (a.isGitRepo !== b.isGitRepo) return a.isGitRepo ? -1 : 1
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    })

    return {
      ok: true,
      cwd,
      homeDir,
      parentDir: parentPosix(cwd),
      isGitRepo,
      entries,
    }
  } catch (err) {
    return {
      ok: false,
      cwd: rawTarget || '~',
      homeDir: '',
      parentDir: null,
      isGitRepo: false,
      entries: [],
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export async function createRemoteDirectory(
  sshPool: SshPool,
  hostId: string,
  parentDir: string,
  name: string,
): Promise<RemoteCreateDirResult> {
  const trimmedName = name.trim()
  if (!trimmedName || trimmedName === '.' || trimmedName === '..' || trimmedName.includes('/')) {
    return { ok: false, error: '目录名称无效，不能包含斜杠或为 . / ..' }
  }
  const script = [
    `PARENT=${shellQuote(parentDir)}`,
    `NAME=${shellQuote(trimmedName)}`,
    'if [ -z "$PARENT" ] || [ "$PARENT" = "~" ]; then PARENT="$HOME"; fi',
    'TARGET="$PARENT/$NAME"',
    'if [ -e "$TARGET" ]; then',
    '  printf "ERR:EXISTS:%s\\n" "$TARGET" >&2',
    '  exit 2',
    'fi',
    'mkdir -p -- "$TARGET" 2>&1 || exit 3',
    'cd -- "$TARGET" && pwd',
  ].join('\n')

  try {
    const res = await sshPool.execCommand(hostId, `sh -c ${shellQuote(script)}`, 10_000)
    if (res.code !== 0) {
      const errText = res.stderr.trim() || res.stdout.trim()
      if (errText.startsWith('ERR:EXISTS:')) {
        return { ok: false, error: '同名目录或文件已存在' }
      }
      return { ok: false, error: errText || `创建目录失败（退出码 ${res.code}）` }
    }
    const createdPath = res.stdout.trim() || joinPosix(parentDir, trimmedName)
    return { ok: true, path: createdPath }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
