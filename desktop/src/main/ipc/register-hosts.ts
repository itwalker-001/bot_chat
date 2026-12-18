import fs from 'fs'
import os from 'os'
import path from 'path'
import { dialog, ipcMain } from 'electron'
import { IPC_CHANNELS, type HostProfilePatch, type UpsertHostInput } from '../../shared/ipc'
import { shellQuote } from '../adapters/base-adapter'
import { expandTilde } from '../runtime/path-resolver'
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
    const prev = input.id ? hostsRegistry.getHost(input.id) : undefined
    const wasConnectedOrReconnecting = Boolean(
      prev && (sshPool.isConnected(prev.id) || sshPool.hasAutoReconnect(prev.id)),
    )
    const { host } = hostsRegistry.upsert(input)

    const sshConfigChanged =
      Boolean(prev && host.kind === 'remote') &&
      (prev!.host !== host.host ||
        (prev!.port || '22') !== (host.port || '22') ||
        prev!.username !== host.username ||
        prev!.authMethod !== host.authMethod ||
        (prev!.keyPath || '') !== (host.keyPath || '') ||
        (prev!.proxyJump || '') !== (host.proxyJump || '') ||
        (prev!.keepAliveSec || '') !== (host.keepAliveSec || '') ||
        Boolean(input.password?.trim()) ||
        Boolean(input.passphrase?.trim()))

    if (sshConfigChanged && wasConnectedOrReconnecting) {
      ptyManager.disposeHost(host.id)
      await adapterRegistry.disposeHost(host.id)
      sshPool.disconnect(host.id)
      void sshPool.connect(host.id).catch(() => {})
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

  ipcMain.handle(IPC_CHANNELS.HOSTS_TEST_CONNECTION, async (_ev, input: UpsertHostInput) => {
    try {
      await sshPool.testConnection(input)
      return { ok: true }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        error: message
          .replace('All configured authentication methods failed', 'SSH 认证失败，请检查用户名和密码或私钥')
          .replace('Timed out while waiting for handshake', 'SSH 握手超时'),
      }
    }
  })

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
