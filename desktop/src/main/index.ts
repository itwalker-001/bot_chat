import { spawn } from 'child_process'
import fs from 'fs'
import path from 'path'
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, net, protocol, safeStorage, screen, session, shell, webContents } from 'electron'
import { IPC_CHANNELS, type CaptureWebviewInput, type CaptureWebviewResult } from '../shared/ipc'
import { encodeMessageClipboardHtml } from '../shared/message-clipboard'
import type { MessageAttachment } from '../shared/types'
import { AdapterRegistry } from './adapters/registry'
import { ChatOrchestrator } from './router/chat-orchestrator'
import {
  AppUpdaterService,
  computeLocalNativeCompat,
  resolveInstalledAsarPath,
} from './runtime/app-updater'
import { GitWorktreeService } from './runtime/git-worktree'
import { HostHandleManager } from './runtime/host-handle-manager'
import { applyProxyConfig, describeProxyForLog } from './runtime/proxy'
import { PtyManager } from './runtime/pty-manager'
import { SshPool } from './runtime/ssh-pool'
import { BootstrapStorage } from './storage/bootstrap'
import { CliRelayStore } from './storage/cli-relay-store'
import { BotFileStore } from './storage/file-store'
import { LocalSqliteHostStore } from './storage/host-store'
import { HostsRegistry, type SecretCipher } from './storage/hosts-registry'
import {
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  WindowStateStore,
  type PersistedWindowState,
} from './storage/window-state'
import { registerIpcHandlers } from './ipc/register'
import { HtmlPreviewService } from './runtime/html-preview'
import { ProjectArtifactsService } from './runtime/project-artifacts'
import { HTML_PREVIEW_SCHEME, isHtmlPreviewUrl } from '../shared/html-preview'
import { BOT_ASSET_SCHEME } from '../shared/bot-asset'

// 关闭 Chromium 后台网络服务（GCM 推送等），避免离线/内网环境刷 "ConnectionHandler failed with net error: -2" 日志
app.commandLine.appendSwitch('disable-background-networking')

protocol.registerSchemesAsPrivileged([
  {
    scheme: HTML_PREVIEW_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
  {
    scheme: BOT_ASSET_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
])

// On Linux desktop sessions launched from non-login shells/SSH, missing DBUS_SESSION_BUS_ADDRESS
// causes xdg-desktop-portal file dialogs to hang ~25s before falling back.
if (process.platform === 'linux' && typeof process.getuid === 'function') {
  const uid = process.getuid()
  const runtimeDir = process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`
  const busPath = `${runtimeDir}/bus`
  if (!process.env.XDG_RUNTIME_DIR && fs.existsSync(runtimeDir)) {
    process.env.XDG_RUNTIME_DIR = runtimeDir
  }
  if (!process.env.DBUS_SESSION_BUS_ADDRESS && fs.existsSync(busPath)) {
    process.env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${busPath}`
  }
}

function spawnDetachedCommand(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
    let settled = false
    child.once('error', (err) => {
      if (settled) return
      settled = true
      reject(err)
    })
    child.once('spawn', () => {
      if (settled) return
      settled = true
      child.unref()
      resolve()
    })
  })
}

async function openExternalUrl(rawUrl: string): Promise<void> {
  if (typeof rawUrl !== 'string') return
  const trimmed = rawUrl.trim()
  if (!trimmed || /[\r\n]/.test(trimmed)) return
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:' && parsed.protocol !== 'mailto:') {
    return
  }
  const safeUrl = parsed.toString()
  try {
    await shell.openExternal(safeUrl, { activate: true })
    return
  } catch (primaryErr) {
    console.warn('[window] shell.openExternal failed, trying OS fallback:', safeUrl, primaryErr)
    const fallbacks: Array<[string, string[]]> =
      process.platform === 'win32'
        ? [
            ['rundll32.exe', ['url.dll,FileProtocolHandler', safeUrl]],
            ['explorer.exe', [safeUrl]],
          ]
        : process.platform === 'darwin'
          ? [['open', [safeUrl]]]
          : [['xdg-open', [safeUrl]]]

    let lastErr: unknown = primaryErr
    for (const [cmd, args] of fallbacks) {
      try {
        await spawnDetachedCommand(cmd, args)
        return
      } catch (fallbackErr) {
        lastErr = fallbackErr
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
  }
}

let mainWindow: BrowserWindow | null = null
let flushMainWindowState: (() => void) | null = null

const electronSecretCipher: SecretCipher = {
  encrypt(plain: string): string {
    if (safeStorage.isEncryptionAvailable()) {
      return `safe:${safeStorage.encryptString(plain).toString('base64')}`
    }
    return `b64:${Buffer.from(plain, 'utf-8').toString('base64')}`
  },
  decrypt(cipher: string): string {
    if (cipher.startsWith('safe:') && safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(Buffer.from(cipher.slice(5), 'base64'))
    }
    if (cipher.startsWith('b64:')) {
      return Buffer.from(cipher.slice(4), 'base64').toString('utf-8')
    }
    return cipher
  },
}

function resolveAppIcon(): string | undefined {
  const candidates = [
    path.join(__dirname, '../renderer/bot-chat-logo.png'),
    path.join(__dirname, '../../build/icon.png'),
  ]
  return candidates.find((p) => fs.existsSync(p))
}

function createWindow(windowStateStore: WindowStateStore): BrowserWindow {
  const isMac = process.platform === 'darwin'
  const displays = screen.getAllDisplays().map((d) => d.workArea)
  const initialState = windowStateStore.load(displays)
  let currentState: PersistedWindowState = { ...initialState }
  let restored = false
  let saveTimer: NodeJS.Timeout | null = null

  const win = new BrowserWindow({
    width: initialState.width,
    height: initialState.height,
    ...(typeof initialState.x === 'number' && typeof initialState.y === 'number'
      ? { x: initialState.x, y: initialState.y }
      : {}),
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    show: false,
    frame: isMac,
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 14, y: 10 },
        }
      : {}),
    autoHideMenuBar: true,
    title: 'Bot Chat',
    icon: resolveAppIcon(),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
    },
  })

  const captureWindowState = () => {
    if (!restored || win.isDestroyed()) return
    const isFullScreen = win.isFullScreen()
    const isMaximized = win.isMaximized()
    const isMinimized = win.isMinimized()
    if (isMinimized) return
    if (!isFullScreen && !isMaximized) {
      const bounds = win.getBounds()
      if (bounds.width >= MIN_WINDOW_WIDTH && bounds.height >= MIN_WINDOW_HEIGHT) {
        currentState = {
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
          isMaximized: false,
          isFullScreen: false,
        }
        return
      }
    }
    if (typeof win.getNormalBounds === 'function') {
      const normal = win.getNormalBounds()
      if (normal.width >= MIN_WINDOW_WIDTH && normal.height >= MIN_WINDOW_HEIGHT) {
        currentState = {
          x: normal.x,
          y: normal.y,
          width: normal.width,
          height: normal.height,
          isMaximized,
          isFullScreen,
        }
        return
      }
    }
    currentState = {
      ...currentState,
      isMaximized,
      isFullScreen,
    }
  }

  const flushWindowState = () => {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    captureWindowState()
    if (restored) {
      windowStateStore.save(currentState)
    }
  }

  const scheduleSaveWindowState = () => {
    if (!restored) return
    captureWindowState()
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      saveTimer = null
      windowStateStore.save(currentState)
    }, 250)
  }

  flushMainWindowState = flushWindowState

  const notifyWindowState = () => {
    if (!win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.WINDOW_STATE_CHANGED, { maximized: win.isMaximized() })
    }
  }
  win.on('maximize', () => {
    notifyWindowState()
    flushWindowState()
  })
  win.on('unmaximize', () => {
    notifyWindowState()
    flushWindowState()
  })
  win.on('enter-full-screen', () => {
    notifyWindowState()
    flushWindowState()
  })
  win.on('leave-full-screen', () => {
    notifyWindowState()
    flushWindowState()
  })
  win.on('resize', scheduleSaveWindowState)
  win.on('move', scheduleSaveWindowState)
  win.on('close', flushWindowState)
  win.on('closed', () => {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    if (flushMainWindowState === flushWindowState) {
      flushMainWindowState = null
    }
  })

  win.once('ready-to-show', () => {
    if (initialState.isFullScreen) {
      win.setFullScreen(true)
    } else if (initialState.isMaximized) {
      win.maximize()
    }
    win.show()
    restored = true
    notifyWindowState()
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void openExternalUrl(url).catch(() => {})
    }
    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (event, url) => {
    const currentUrl = win.webContents.getURL()
    if (url === currentUrl) return
    event.preventDefault()
    if (url.startsWith('https://') || url.startsWith('http://') || url.startsWith('mailto:')) {
      void openExternalUrl(url).catch(() => {})
    }
  })

  win.webContents.on('will-attach-webview', (_event, preferences) => {
    delete preferences.preload
    preferences.nodeIntegration = false
    preferences.contextIsolation = true
    preferences.sandbox = true
    preferences.plugins = true
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  return win
}

app.whenReady().then(() => {
  const bootstrap = new BootstrapStorage(app.getPath('userData'), undefined, electronSecretCipher)
  bootstrap.ensureSubdirs()
  const startupProxy = bootstrap.getProxy()
  applyProxyConfig(startupProxy).catch((err) => {
    console.warn(
      `[proxy] failed to apply saved proxy (${describeProxyForLog(startupProxy)}); using direct networking:`,
      err instanceof Error ? err.message : err,
    )
  })

  const dataDir = bootstrap.getDataDir()
  const hostsRegistry = new HostsRegistry(dataDir, electronSecretCipher)
  const cliRelayStore = new CliRelayStore(dataDir, electronSecretCipher)
  const fileStore = new BotFileStore(
    dataDir,
    (ev) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.WORKSPACE_DOC_CHANGED, ev)
      }
    },
    (ev) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.WORKSPACE_PROJECT_MEMORY_CHANGED, ev)
      }
    },
  )
  const hostStore = new LocalSqliteHostStore(dataDir, fileStore)
  const sendToRenderer = (channel: string, payload: unknown) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(channel, payload)
    }
  }
  const sshPool = new SshPool(hostsRegistry, (hostId, status, reason) => {
    sendToRenderer(IPC_CHANNELS.HOSTS_STATUS_CHANGED, { hostId, status, reason })
  })
  const hostHandleManager = new HostHandleManager(hostsRegistry, sshPool)
  const htmlPreview = new HtmlPreviewService(sshPool)
  const projectArtifacts = new ProjectArtifactsService({
    hostStore,
    fileStore,
    sshPool,
    htmlPreview,
    webShareStoragePath: path.join(dataDir, 'web-shares.json'),
    getStorageHost: () => hostsRegistry.getLocalHost(),
    resolveHost: (hostId) => hostsRegistry.getHost(hostId),
  })
  void projectArtifacts.restoreWebShares().catch((err) => {
    console.warn('[web-share] failed to restore persisted shares:', err instanceof Error ? err.message : err)
  })
  session.fromPartition('persist:preview').protocol.handle(HTML_PREVIEW_SCHEME, (request) => htmlPreview.handle(request))
  protocol.handle(BOT_ASSET_SCHEME, async (request) => {
    const filePath = fileStore.resolveAttachmentAssetPath(request.url)
    if (!filePath) {
      return new Response('Forbidden', { status: 403 })
    }
    try {
      const stat = await fs.promises.stat(filePath)
      if (!stat.isFile() || stat.size > 50 * 1024 * 1024) {
        return new Response('Not Found', { status: 404 })
      }
      const data = await fs.promises.readFile(filePath)
      const mimeType = fileStore.inferMimeType(filePath, 'application/octet-stream')
      return new Response(data, {
        status: 200,
        headers: {
          'Content-Type': mimeType,
          'Content-Length': String(data.byteLength),
          'Cache-Control': 'public, max-age=31536000, immutable',
        },
      })
    } catch {
      return new Response('Not Found', { status: 404 })
    }
  })
  const gitWorktree = new GitWorktreeService(sshPool)
  const ptyManager = new PtyManager({
    sshPool,
    onData: (ev) => sendToRenderer(IPC_CHANNELS.TERMINAL_DATA, ev),
    onExit: (ev) => sendToRenderer(IPC_CHANNELS.TERMINAL_EXIT, ev),
  })
  const adapterRegistry = new AdapterRegistry(sshPool, cliRelayStore)
  const appUpdater = new AppUpdaterService({
    currentVersion: app.getVersion(),
    updatesDir: path.join(app.getPath('userData'), 'updates'),
    asarPath: app.isPackaged ? resolveInstalledAsarPath(app.getAppPath()) : undefined,
    nativeCompat: computeLocalNativeCompat(),
    fetchImpl: (url, init) => net.fetch(url, init),
    isOnline: () => net.isOnline(),
    getSkippedVersion: () => bootstrap.getSkippedUpdateVersion(),
    setSkippedVersion: (version) => bootstrap.setSkippedUpdateVersion(version),
    onStateChange: (state) => sendToRenderer(IPC_CHANNELS.UPDATE_STATE_CHANGED, state),
    openPath: (filePath) => shell.openPath(filePath),
    showItemInFolder: (filePath) => shell.showItemInFolder(filePath),
    quitApp: () => app.quit(),
    relaunchApp: () => app.relaunch(),
  })
  const orchestrator = new ChatOrchestrator({
    sshPool,
    hostStore,
    fileStore,
    registry: adapterRegistry,
    getAutoCompactConfig: () => bootstrap.getAutoCompact(),
    emitScoped: (ev) => sendToRenderer(IPC_CHANNELS.CHAT_AGENT_EVENT, ev),
    onProjectMemorySynced: (ev) => sendToRenderer(IPC_CHANNELS.WORKSPACE_PROJECT_MEMORY_CHANGED, ev),
    onBotDocSynced: (ev) => sendToRenderer(IPC_CHANNELS.WORKSPACE_DOC_CHANGED, ev),
    resolveHost: (hostId) => (hostId ? hostsRegistry.getHost(hostId) : undefined) ?? hostsRegistry.getLocalHost(),
    listHosts: () => hostsRegistry.list().hosts,
    provisionHostHandles: (input) => hostHandleManager.provisionTurnHandles(input),
    ensureHostConnected: async (hostId) => {
      if (!sshPool.isConnected(hostId)) {
        await sshPool.connect(hostId)
      }
    },
    uploadRemoteAttachments: async (execHostId, attachments) => {
      if (!attachments.length) return attachments
      if (!sshPool.isConnected(execHostId)) {
        await sshPool.connect(execHostId)
      }
      const remoteHome = await sshPool.resolveRemoteHome(execHostId)
      const remoteAttachDir = path.posix.join(remoteHome, '.bot_chat_remote', 'attachments')
      const synced = []
      for (const att of attachments) {
        if (!att.path || !fs.existsSync(att.path)) {
          synced.push(att)
          continue
        }
        const rawBase = att.path.split(/[\\/]/).pop() || `${att.id}-${att.name || 'file'}`
        const baseName = rawBase.replace(/[^\w.\-\u4e00-\u9fa5]/g, '_')
        const remoteAbsPath = path.posix.join(remoteAttachDir, baseName)
        const fileBuf = await fs.promises.readFile(att.path)
        await sshPool.uploadFile(execHostId, remoteAbsPath, fileBuf)
        synced.push({ ...att, remotePath: remoteAbsPath })
      }
      return synced
    },
    syncRemoteWiki: async (execHostId, storageHostId, scope, id) => {
      if (!sshPool.isConnected(execHostId)) await sshPool.connect(execHostId)
      const remoteHome = await sshPool.resolveRemoteHome(execHostId)
      const remoteDir = path.posix.join(remoteHome, '.bot_chat_remote', scope === 'bot' ? 'bots' : 'projects', id, 'wiki')
      const pages = fileStore.listMemoryPages(storageHostId, scope, id)
      const content = Object.fromEntries(pages.map((page) => [page, fileStore.readMemoryPage(storageHostId, scope, id, page)]))
      await sshPool.syncWikiPages(execHostId, remoteDir, content)
      return path.posix.join(remoteDir, 'MEMORY.md')
    },
    pullRemoteBotSkills: async (execHostId, storageHostId, botId) => {
      if (!sshPool.isConnected(execHostId)) return
      const remoteHome = await sshPool.resolveRemoteHome(execHostId)
      const remoteSkillsDir = path.posix.join(remoteHome, '.bot_chat_remote', 'bots', botId, 'skills')
      const localSkillsDir = fileStore.getBotSkillsDir(storageHostId, botId)
      await sshPool.pullDirectory(execHostId, remoteSkillsDir, localSkillsDir)
    },
  })

  registerIpcHandlers({
    bootstrap,
    hostsRegistry,
    cliRelayStore,
    fileStore,
    hostStore,
    sshPool,
    ptyManager,
    gitWorktree,
    adapterRegistry,
    orchestrator,
    htmlPreview,
    projectArtifacts,
    appUpdater,
    getMainWindow: () => mainWindow,
  })

  ipcMain.handle(IPC_CHANNELS.WINDOW_MINIMIZE, () => {
    mainWindow?.minimize()
  })
  ipcMain.handle(IPC_CHANNELS.WINDOW_TOGGLE_MAXIMIZE, () => {
    if (!mainWindow) return { maximized: false }
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize()
    } else {
      mainWindow.maximize()
    }
    return { maximized: mainWindow.isMaximized() }
  })
  ipcMain.handle(IPC_CHANNELS.WINDOW_CLOSE, () => {
    mainWindow?.close()
  })
  ipcMain.handle(IPC_CHANNELS.WINDOW_GET_STATE, () => ({
    maximized: mainWindow?.isMaximized() ?? false,
    platform: process.platform,
  }))
  ipcMain.handle(IPC_CHANNELS.WINDOW_OPEN_EXTERNAL, async (_ev, url: string) => {
    await openExternalUrl(url)
  })
  ipcMain.handle(
    IPC_CHANNELS.WINDOW_CAPTURE_WEBVIEW,
    async (_ev, input: CaptureWebviewInput): Promise<CaptureWebviewResult> => {
      try {
        if (!input || !Number.isInteger(input.webContentsId) || input.webContentsId <= 0) {
          return { ok: false, error: '无效的浏览器视图标识' }
        }
        const wc = webContents.fromId(input.webContentsId)
        if (!wc || wc.isDestroyed() || wc.getType() !== 'webview') {
          return { ok: false, error: '目标浏览器页面已关闭或不可用' }
        }
        let rect: Electron.Rectangle | undefined
        if (input.rect) {
          const x = Math.max(0, Math.round(input.rect.x))
          const y = Math.max(0, Math.round(input.rect.y))
          const width = Math.round(input.rect.width)
          const height = Math.round(input.rect.height)
          if (width <= 0 || height <= 0) {
            return { ok: false, error: '截图区域过小' }
          }
          rect = { x, y, width, height }
        }
        const image = rect ? await wc.capturePage(rect) : await wc.capturePage()
        if (image.isEmpty()) {
          return { ok: false, error: '当前页面无可截取内容' }
        }
        const { width, height } = image.getSize()
        if (input.action === 'clipboard') {
          clipboard.writeImage(image)
          return { ok: true, width, height }
        }
        if (input.action === 'save') {
          const rawName = (input.defaultFileName || '').trim()
          const safeName =
            rawName
              .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
              .replace(/\s+/g, '-')
              .slice(0, 80) || `screenshot-${Date.now()}`
          const defaultFile = safeName.toLowerCase().endsWith('.png') ? safeName : `${safeName}.png`
          const options: Electron.SaveDialogOptions = {
            title: '保存网页截图',
            defaultPath: path.join(app.getPath('pictures'), defaultFile),
            filters: [{ name: 'PNG 图片', extensions: ['png'] }],
          }
          const res = mainWindow
            ? await dialog.showSaveDialog(mainWindow, options)
            : await dialog.showSaveDialog(options)
          if (res.canceled || !res.filePath) {
            return { ok: true, width, height, canceled: true }
          }
          fs.writeFileSync(res.filePath, image.toPNG())
          return { ok: true, width, height, savedPath: res.filePath }
        }
        return {
          ok: true,
          width,
          height,
          base64: image.toPNG().toString('base64'),
        }
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }
      }
    },
  )
  ipcMain.handle(IPC_CHANNELS.WINDOW_COPY_IMAGE, (_ev, imageUrl: string) => {
    if (typeof imageUrl !== 'string') return false
    try {
      if (imageUrl.startsWith('data:image/')) {
        const img = nativeImage.createFromDataURL(imageUrl)
        if (img.isEmpty()) return false
        clipboard.writeImage(img)
        return true
      }
      const assetPath = fileStore.resolveAttachmentAssetPath(imageUrl)
      if (assetPath && fs.existsSync(assetPath)) {
        const img = nativeImage.createFromPath(assetPath)
        if (img.isEmpty()) return false
        clipboard.writeImage(img)
        return true
      }
      return false
    } catch {
      return false
    }
  })

  ipcMain.handle(
    IPC_CHANNELS.WINDOW_COPY_MESSAGE,
    (_ev, input: { text?: string; attachments?: MessageAttachment[] }) => {
      try {
        const text = typeof input?.text === 'string' ? input.text : ''
        const attachments = Array.isArray(input?.attachments) ? input.attachments : []
        if (!text && attachments.length === 0) return false

        let firstImage: Electron.NativeImage | undefined
        for (const att of attachments) {
          if (att?.kind !== 'image') continue
          let img: Electron.NativeImage | undefined
          if (att.previewDataUrl?.startsWith('data:image/')) {
            img = nativeImage.createFromDataURL(att.previewDataUrl)
          } else {
            const candidatePath =
              (att.previewDataUrl ? fileStore.resolveAttachmentAssetPath(att.previewDataUrl) : null) ||
              att.path
            if (candidatePath && fs.existsSync(candidatePath)) {
              img = nativeImage.createFromPath(candidatePath)
            }
          }
          if (img && !img.isEmpty()) {
            firstImage = img
            break
          }
        }

        const plainText =
          text.trim().length > 0
            ? text
            : firstImage
              ? ''
              : attachments.map((a) => a.name).filter(Boolean).join('\n')

        const writeData: Electron.Data = {}
        if (plainText) writeData.text = plainText
        if (firstImage) writeData.image = firstImage
        if (attachments.length > 0) {
          writeData.html = encodeMessageClipboardHtml({ text, attachments })
        }
        if (!writeData.text && !writeData.image && !writeData.html) return false
        clipboard.write(writeData)
        return true
      } catch {
        return false
      }
    },
  )

  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() === 'webview') {
      contents.setWindowOpenHandler(({ url }) => {
        if (isHtmlPreviewUrl(url)) {
          void contents.loadURL(url)
        } else if (url.startsWith('https://') || url.startsWith('http://')) {
          void openExternalUrl(url).catch(() => {})
        }
        return { action: 'deny' }
      })
    }
  })

  const windowStateStore = new WindowStateStore(app.getPath('userData'))
  mainWindow = createWindow(windowStateStore)
  appUpdater.scheduleStartupCheck(5_000)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow(windowStateStore)
    }
  })

  app.on('before-quit', () => {
    flushMainWindowState?.()
    appUpdater.dispose()
    projectArtifacts.dispose()
    void hostHandleManager.cleanupAll()
    ptyManager.disposeAll()
    void adapterRegistry.disposeAll()
    sshPool.disconnectAll()
    fileStore.closeAllWatchers()
    hostStore.checkpointAndCloseAll()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
