import fs from 'fs'
import os from 'os'
import path from 'path'
import { dialog, ipcMain } from 'electron'
import { IPC_CHANNELS, type HostProfilePatch, type UpsertHostInput } from '../../shared/ipc'
import { shellQuote } from '../adapters/base-adapter'
import { expandTilde } from '../runtime/path-resolver'
import { normalizeProxyUrl } from '../runtime/remote-env'
import { browseRemoteDirectory, createRemoteDirectory } from '../runtime/ssh-remote-browse'
import type { IpcRegisterContext } from './context'

export function registerHostIpcHandlers(ctx: IpcRegisterContext): void {
  const {
    hostsRegistry,
    hostStore,
    sshPool,
    ptyManager,
    adapterRegistry,
    getMainWindow,
  } = ctx.services
  const { getStorageHost } = ctx

  // Hosts & Identity (Unified local DB; remote SSH hosts act purely as project directory & execution providers)
  ipcMain.handle(IPC_CHANNELS.HOSTS_LIST, () => hostsRegistry.list())

  ipcMain.handle(IPC_CHANNELS.HOSTS_SWITCH, async () => {
    const storageHost = getStorageHost()
    const snapshot = await hostStore.loadSnapshot(storageHost)
    const { hosts } = hostsRegistry.list()
    return { hosts, activeHostId: storageHost.id, snapshot }
  })

  ipcMain.handle(IPC_CHANNELS.HOSTS_UPSERT, async (_ev, input: UpsertHostInput) => {
    // Validate before persisting so a typo cannot silently break every remote CLI.
    const proxyUrl = normalizeProxyUrl(input.proxyUrl) || undefined
    const prev = input.id ? hostsRegistry.getHost(input.id) : undefined
    const { host } = hostsRegistry.upsert({
      ...input,
      proxyUrl,
      proxyNoProxy: input.proxyNoProxy?.trim() || undefined,
    })
    if (
      prev &&
      host.kind === 'remote' &&
      (prev.proxyUrl !== host.proxyUrl || prev.proxyNoProxy !== host.proxyNoProxy)
    ) {
      // Running sessions hold the old env; restart them on next message.
      await adapterRegistry.disposeHost(host.id)
    }
    const { hosts } = hostsRegistry.list()
    return { host, hosts, activeHostId: 'local' }
  })

  ipcMain.handle(IPC_CHANNELS.HOSTS_REMOVE, async (_ev, hostId: string) => {
    const storageHost = getStorageHost()
    ptyManager.disposeHost(hostId)
    await adapterRegistry.disposeHost(hostId)
    sshPool.disconnect(hostId)
    await hostStore.resetProjectsHost(storageHost, hostId)
    hostsRegistry.remove(hostId)
    const snapshot = await hostStore.loadSnapshot(storageHost)
    const { hosts } = hostsRegistry.list()
    return { hosts, activeHostId: storageHost.id, snapshot }
  })

  ipcMain.handle(
    IPC_CHANNELS.HOSTS_UPDATE_PROFILE,
    (_ev, hostId: string, patch: HostProfilePatch) => {
      const host = hostsRegistry.updateProfile(hostId, patch)
      const { hosts } = hostsRegistry.list()
      return { host, hosts }
    },
  )

  // Real ssh2 connect / disconnect
  ipcMain.handle(IPC_CHANNELS.HOSTS_CONNECT, async (_ev, hostId: string) => {
    const target = hostsRegistry.getHost(hostId)
    if (!target) return { status: 'disconnected' as const, error: '主机不存在' }
    if (target.kind === 'local') return { status: 'connected' as const }
    try {
      await sshPool.connect(hostId)
      return { status: 'connected' as const }
    } catch (err) {
      return {
        status: 'disconnected' as const,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  })

  ipcMain.handle(IPC_CHANNELS.HOSTS_DISCONNECT, async (_ev, hostId: string) => {
    ptyManager.disposeHost(hostId)
    await adapterRegistry.disposeHost(hostId)
    sshPool.disconnect(hostId)
    return { status: 'disconnected' as const }
  })

  ipcMain.handle(IPC_CHANNELS.HOSTS_PICK_KEY_FILE, async (_ev, currentPath?: string) => {
    const win = getMainWindow()
    const sshDir = path.join(os.homedir(), '.ssh')
    let defaultPath = fs.existsSync(sshDir) ? sshDir : os.homedir()
    const trimmed = currentPath?.trim()
    if (trimmed) {
      const resolved = expandTilde(trimmed)
      if (fs.existsSync(resolved)) {
        defaultPath = resolved
      } else {
        const parent = path.dirname(resolved)
        if (fs.existsSync(parent)) {
          defaultPath = parent
        }
      }
    }
    const options: Electron.OpenDialogOptions = {
      title: '选择 SSH 私钥文件',
      defaultPath,
      properties: ['openFile', 'showHiddenFiles'],
    }
    const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (res.canceled || res.filePaths.length === 0) return null
    return res.filePaths[0]
  })

  ipcMain.handle(IPC_CHANNELS.HOSTS_TEST_PROXY, async (_ev, hostId: string, candidateUrl?: string) => {
    const target = hostsRegistry.getHost(hostId)
    if (!target || target.kind !== 'remote') {
      return { ok: false, detail: '目标不是远程 SSH 主机' }
    }
    let url = ''
    try {
      url = normalizeProxyUrl(candidateUrl ?? target.proxyUrl)
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) }
    }
    if (!url) return { ok: false, detail: '未配置代理地址' }
    try {
      await sshPool.connect(hostId)
    } catch (err) {
      return { ok: false, detail: `SSH 连接失败：${err instanceof Error ? err.message : String(err)}` }
    }
    const probe = `curl -sS -o /dev/null --max-time 8 -w '%{http_code}' -x ${shellQuote(url)} https://www.gstatic.com/generate_204`
    try {
      const res = await sshPool.execCommand(hostId, `bash -lc ${shellQuote(probe)}`, 15_000)
      const httpCode = res.stdout.trim()
      if (res.code === 0 && (httpCode === '200' || httpCode === '204')) {
        return { ok: true, detail: `代理可用（HTTP ${httpCode}）` }
      }
      const detail =
        res.code === 127
          ? '远端未安装 curl，无法测试代理'
          : res.stderr.trim() || `代理无响应（HTTP ${httpCode || '—'}）`
      return { ok: false, detail: detail.slice(0, 300) }
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle(IPC_CHANNELS.HOSTS_BROWSE_DIR, async (_ev, hostId: string, dirPath?: string) => {
    const target = hostsRegistry.getHost(hostId)
    if (!target || target.kind !== 'remote') {
      return {
        ok: false,
        cwd: dirPath ?? '',
        homeDir: '',
        parentDir: null,
        isGitRepo: false,
        entries: [],
        error: '目标不是有效的远程 SSH 主机',
      }
    }
    return browseRemoteDirectory(sshPool, hostId, dirPath)
  })

  ipcMain.handle(
    IPC_CHANNELS.HOSTS_CREATE_DIR,
    async (_ev, hostId: string, parentDir: string, name: string) => {
      const target = hostsRegistry.getHost(hostId)
      if (!target || target.kind !== 'remote') {
        return { ok: false, error: '目标不是有效的远程 SSH 主机' }
      }
      return createRemoteDirectory(sshPool, hostId, parentDir, name)
    },
  )
}
