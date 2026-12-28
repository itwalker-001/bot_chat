import path from 'node:path'
import { app, dialog, ipcMain } from 'electron'
import { IPC_CHANNELS, type FilePreviewInput } from '../../shared/ipc'
import type { AutoCompactConfig, ProxyConfig } from '../../shared/types'
import { downloadPreviewFile, readFilePreview, resolveFilePreviewTarget } from '../runtime/file-preview'
import { normalizeProxyUrl } from '../../shared/network-proxy'
import { applyProxyConfig, validateProxyConfig } from '../runtime/proxy'
import type { IpcRegisterContext } from './context'

export function registerSystemIpcHandlers(ctx: IpcRegisterContext): void {
  const {
    bootstrap,
    hostsRegistry,
    cliRelayStore,
    fileStore,
    hostStore,
    sshPool,
    adapterRegistry,
    appUpdater,
    getMainWindow,
  } = ctx.services
  const { getStorageHost } = ctx

  // Storage & dataDir
  ipcMain.handle(IPC_CHANNELS.STORAGE_GET_INFO, () => ({
    dataDir: bootstrap.getDataDir(),
    defaultDataDir: bootstrap.getDefaultDataDir(),
    appVersion: app.getVersion(),
  }))

  ipcMain.handle(IPC_CHANNELS.STORAGE_PICK_DIR, async () => {
    const win = getMainWindow()
    const options: Electron.OpenDialogOptions = {
      title: '选择 Bot Chat 数据存储目录',
      defaultPath: bootstrap.getDataDir(),
      properties: ['openDirectory', 'createDirectory'],
    }
    const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (res.canceled || res.filePaths.length === 0) return null
    return res.filePaths[0]
  })

  ipcMain.handle(
    IPC_CHANNELS.STORAGE_CHANGE_DIR,
    async (_ev, input: { nextDir: string; mode: 'move' | 'switch' }) => {
      const res = bootstrap.applyDataDirChange(
        input.nextDir,
        input.mode,
        () => {
          fileStore.closeAllWatchers()
          hostStore.checkpointAndCloseAll()
        },
        () => {
          const next = bootstrap.getDataDir()
          fileStore.setDataDir(next)
          hostStore.setDataDir(next)
          hostsRegistry.reload(next)
          cliRelayStore.reload(next)
        },
      )
      if (res.ok) {
        await adapterRegistry.disposeAll()
      }
      return res
    },
  )

  // Network Proxy (local only: Electron session + local CLI child processes & newly opened terminals)
  ipcMain.handle(IPC_CHANNELS.PROXY_GET, () => bootstrap.getProxy())

  ipcMain.handle(IPC_CHANNELS.PROXY_SET, async (_ev, next: ProxyConfig) => {
    const invalid = validateProxyConfig(next)
    if (invalid) throw new Error(invalid)
    const normalizedUrl = normalizeProxyUrl(next.url)
    next = { ...next, url: normalizedUrl.ok ? normalizedUrl.value : '' }
    const prev = bootstrap.getProxy()
    try {
      await applyProxyConfig(next)
    } catch (err) {
      // Roll back so the live session matches what is persisted.
      await applyProxyConfig(prev).catch(() => {})
      throw new Error(`应用代理失败：${err instanceof Error ? err.message : String(err)}`)
    }
    const saved = bootstrap.setProxy(next)
    await adapterRegistry.disposeHost('local')
    return saved
  })

  // Auto-compaction (global app preference, applies to both local and remote hosts)
  ipcMain.handle(IPC_CHANNELS.AUTO_COMPACT_GET, () => bootstrap.getAutoCompact())
  ipcMain.handle(IPC_CHANNELS.AUTO_COMPACT_SET, (_ev, next: Partial<AutoCompactConfig>) =>
    bootstrap.setAutoCompact(next),
  )

  // GitHub Release Auto-Updater
  ipcMain.handle(IPC_CHANNELS.UPDATE_GET_STATE, () => appUpdater.getState())
  ipcMain.handle(IPC_CHANNELS.UPDATE_CHECK, (_ev, opts?: { manual?: boolean }) =>
    appUpdater.checkForUpdates({ manual: opts?.manual ?? true }),
  )
  ipcMain.handle(IPC_CHANNELS.UPDATE_DOWNLOAD, () => appUpdater.downloadUpdate())
  ipcMain.handle(IPC_CHANNELS.UPDATE_CANCEL_DOWNLOAD, () => appUpdater.cancelDownload())
  ipcMain.handle(IPC_CHANNELS.UPDATE_INSTALL, () => appUpdater.installDownloaded())
  ipcMain.handle(IPC_CHANNELS.UPDATE_SKIP_VERSION, (_ev, version?: string) =>
    appUpdater.skipVersion(version),
  )
  ipcMain.handle(IPC_CHANNELS.UPDATE_OPEN_DOWNLOADED_FOLDER, () =>
    appUpdater.openDownloadedFolder(),
  )

  const resolvePreviewScope = async (input: FilePreviewInput) => {
    const storageHost = getStorageHost()
    const project = await hostStore.getProject(storageHost, input.projectId)
    if (!project) return { ok: false as const, error: '项目不存在' }
    if (input.artifactId) {
      const item = await hostStore.getArtifactItem(storageHost, input.artifactId, project.id)
      if (!item || !item.filePath) return { ok: false as const, error: '产物不存在或未绑定文件' }
      const execHost = item.hostId ? hostsRegistry.getHost(item.hostId) : storageHost
      if (!execHost) return { ok: false as const, error: '产物所在主机不存在' }
      const isRemote = execHost.kind === 'remote'
      const rootPath = isRemote ? path.posix.dirname(item.filePath) : path.dirname(item.filePath)
      return { ok: true as const, execHost, rootPath }
    }
    if (input.artifactSourceId) {
      const source = await hostStore.getArtifactSource(storageHost, input.artifactSourceId, project.id)
      if (!source) return { ok: false as const, error: '产物来源不存在' }
      const execHost = source.hostId ? hostsRegistry.getHost(source.hostId) : storageHost
      if (!execHost) return { ok: false as const, error: '产物所在主机不存在' }
      return { ok: true as const, execHost, rootPath: source.localPath }
    }
    const execHost = project.hostId ? hostsRegistry.getHost(project.hostId) : storageHost
    if (!execHost) return { ok: false as const, error: '项目绑定的主机不存在' }
    return { ok: true as const, execHost, rootPath: project.rootPath }
  }

  // File & HTML/PDF Preview
  ipcMain.handle(IPC_CHANNELS.FILES_READ_PREVIEW, async (_ev, input: FilePreviewInput) => {
    if (!input || typeof input.projectId !== 'string') return { ok: false, error: '项目无效' }
    const scope = await resolvePreviewScope(input)
    if (!scope.ok) return { ok: false, error: scope.error }
    const result = await readFilePreview(input, scope.rootPath, scope.execHost, sshPool)
    if (result.ok && (/\.html?$/i.test(result.path) || /\.pdf$/i.test(result.path))) {
      try {
        const url = await ctx.services.htmlPreview.open(scope.execHost, result.path, scope.rootPath)
        const hashIndex = input.href.indexOf('#')
        const rawHash = hashIndex >= 0 ? input.href.slice(hashIndex) : ''
        const preserveHash = rawHash && !/^#L\d+/i.test(rawHash) ? rawHash : ''
        return { ...result, previewUrl: url + preserveHash }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
    return result
  })

  ipcMain.handle(IPC_CHANNELS.FILES_DOWNLOAD, async (_ev, input: FilePreviewInput) => {
    if (!input || typeof input.projectId !== 'string') return { ok: false, error: '项目无效' }
    const scope = await resolvePreviewScope(input)
    if (!scope.ok) return { ok: false, error: scope.error }
    let resolved: { absolutePath: string; remote: boolean }
    try {
      resolved = await resolveFilePreviewTarget(input, scope.rootPath, scope.execHost, sshPool)
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    const defaultName = resolved.absolutePath.split(/[\\/]/).pop() || 'download'
    const win = getMainWindow()
    const saveOpts: Electron.SaveDialogOptions = {
      title: '下载文件',
      defaultPath: path.join(app.getPath('downloads'), defaultName),
    }
    const saveRes = win ? await dialog.showSaveDialog(win, saveOpts) : await dialog.showSaveDialog(saveOpts)
    if (saveRes.canceled || !saveRes.filePath) return { ok: true, canceled: true }
    return downloadPreviewFile(resolved.absolutePath, resolved.remote, scope.execHost, sshPool, saveRes.filePath)
  })
}
