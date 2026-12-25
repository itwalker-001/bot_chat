import path from 'path'
import { clipboard, ipcMain } from 'electron'
import { resolveBotWorkingDir } from '../../shared/bot-cwd'
import { IPC_CHANNELS, type BtwInput } from '../../shared/ipc'
import type { CodeExplorerListRequest, CodeExplorerReadRequest } from '../../shared/code-explorer'
import type {
  GitCommitDetailRequest,
  GitDiscardItem,
  GitFileDiffRequest,
  GitLogRequest,
} from '../../shared/git-changes'
import type { EngineId } from '../../shared/types'
import { listProjectDirectory, readProjectFile } from '../runtime/code-explorer'
import type { IpcRegisterContext } from './context'

export function registerRuntimeIpcHandlers(ctx: IpcRegisterContext): void {
  const {
    hostsRegistry,
    fileStore,
    hostStore,
    sshPool,
    ptyManager,
    gitWorktree,
    adapterRegistry,
    orchestrator,
  } = ctx.services
  const { getStorageHost, resolveExecHost } = ctx

  // Git Worktree & Branch operations (executes on active project's bound host)
  ipcMain.handle(IPC_CHANNELS.GIT_INSPECT, async (_ev, cwd: string, hostId?: string) => {
    const execHost = await resolveExecHost(hostId)
    if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
      await sshPool.connect(execHost.id)
    }
    return gitWorktree.inspect(execHost, cwd)
  })

  ipcMain.handle(IPC_CHANNELS.GIT_CURRENT_BRANCH, async (_ev, cwd: string, hostId?: string) => {
    const execHost = await resolveExecHost(hostId)
    if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
      throw new Error('SSH not connected')
    }
    return gitWorktree.getCurrentBranch(execHost, cwd)
  })

  ipcMain.handle(IPC_CHANNELS.GIT_LIST_BRANCHES, async (_ev, cwd: string, hostId?: string) => {
    const execHost = await resolveExecHost(hostId)
    if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
      return { ok: false, branches: [], error: '远程主机未连接' }
    }
    return gitWorktree.listBranches(execHost, cwd)
  })

  ipcMain.handle(
    IPC_CHANNELS.GIT_CHECKOUT_BRANCH,
    async (_ev, input: { cwd: string; branch: string; hostId?: string; isRemote?: boolean; create?: boolean }) => {
      const execHost = await resolveExecHost(input.hostId)
      if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
        return { ok: false, error: '远程主机未连接' }
      }
      return gitWorktree.checkoutBranch(execHost, input)
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.GIT_CREATE_WORKTREE,
    async (_ev, input: { repoCwd: string; branchName: string; baseRef?: string; hostId?: string }) => {
      const execHost = await resolveExecHost(input.hostId)
      if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
        await sshPool.connect(execHost.id)
      }
      return gitWorktree.createWorktree(execHost, input)
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.GIT_REMOVE_WORKTREE,
    async (_ev, input: { repoCwd: string; worktreePath: string; force?: boolean; hostId?: string }) => {
      const execHost = await resolveExecHost(input.hostId)
      if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
        await sshPool.connect(execHost.id)
      }
      return gitWorktree.removeWorktree(execHost, input)
    },
  )

  ipcMain.handle(IPC_CHANNELS.GIT_STATUS_SUMMARY, async (_ev, cwd: string, hostId?: string) => {
    const execHost = await resolveExecHost(hostId)
    if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
      return { isGitRepo: false, entries: [], error: '远程主机未连接' }
    }
    return gitWorktree.getStatusSummary(execHost, cwd)
  })

  ipcMain.handle(IPC_CHANNELS.GIT_FILE_DIFF, async (_ev, input: GitFileDiffRequest) => {
    const execHost = await resolveExecHost(input.hostId)
    if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
      return {
        ok: false,
        path: input.path,
        oldPath: input.oldPath,
        area: input.area,
        status: input.status ?? 'modified',
        kind: 'empty' as const,
        error: '远程主机未连接',
      }
    }
    return gitWorktree.getFileDiff(execHost, input)
  })

  ipcMain.handle(
    IPC_CHANNELS.GIT_STAGE_FILES,
    async (_ev, input: { cwd: string; paths: string[]; hostId?: string }) => {
      const execHost = await resolveExecHost(input.hostId)
      if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
        return { ok: false, error: '远程主机未连接' }
      }
      return gitWorktree.stageFiles(execHost, input.cwd, input.paths)
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.GIT_UNSTAGE_FILES,
    async (_ev, input: { cwd: string; paths: string[]; hostId?: string }) => {
      const execHost = await resolveExecHost(input.hostId)
      if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
        return { ok: false, error: '远程主机未连接' }
      }
      return gitWorktree.unstageFiles(execHost, input.cwd, input.paths)
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.GIT_DISCARD_FILES,
    async (_ev, input: { cwd: string; items: GitDiscardItem[]; hostId?: string }) => {
      const execHost = await resolveExecHost(input.hostId)
      if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
        return { ok: false, error: '远程主机未连接' }
      }
      return gitWorktree.discardFiles(execHost, input.cwd, input.items)
    },
  )

  ipcMain.handle(IPC_CHANNELS.GIT_LOG, async (_ev, input: GitLogRequest) => {
    const execHost = await resolveExecHost(input.hostId)
    if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
      return {
        ok: false,
        isGitRepo: false,
        currentBranch: '',
        entries: [],
        hasMore: false,
        error: '远程主机未连接',
      }
    }
    return gitWorktree.getLog(execHost, input)
  })

  ipcMain.handle(IPC_CHANNELS.GIT_COMMIT_DETAIL, async (_ev, input: GitCommitDetailRequest) => {
    const execHost = await resolveExecHost(input.hostId)
    if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
      return {
        ok: false,
        hash: input.hash,
        fullHash: '',
        message: '',
        body: '',
        authorName: '',
        authorEmail: '',
        date: '',
        parents: [],
        files: [],
        error: '远程主机未连接',
      }
    }
    return gitWorktree.getCommitDetail(execHost, input)
  })

  // Read-only Project File Explorer (local & remote SSH)
  ipcMain.handle(IPC_CHANNELS.FS_LIST_DIR, async (_ev, input: CodeExplorerListRequest) => {
    const execHost = await resolveExecHost(input.hostId)
    if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
      return {
        ok: false,
        rootPath: input.cwd ?? '',
        relPath: input.relPath ?? '',
        entries: [],
        error: '远程主机未连接',
      }
    }
    return listProjectDirectory(execHost, input, sshPool)
  })

  ipcMain.handle(IPC_CHANNELS.FS_READ_FILE, async (_ev, input: CodeExplorerReadRequest) => {
    const execHost = await resolveExecHost(input.hostId)
    if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
      return {
        ok: false,
        relPath: input.relPath ?? '',
        fileName: input.relPath ? path.posix.basename(input.relPath) : '',
        kind: 'empty' as const,
        error: '远程主机未连接',
      }
    }
    return readProjectFile(execHost, input, sshPool)
  })

  // Adapter health, models discovery, quota & abort (strictly scoped to active project's bound host)
  ipcMain.handle(IPC_CHANNELS.CHAT_CHECK_HEALTH, async (_ev, engine: EngineId, hostId?: string) => {
    const adapter = adapterRegistry.get(engine)
    if (!adapter) {
      return { available: false, reason: `适配器「${engine}」尚未启用` }
    }
    const execHost = await resolveExecHost(hostId)
    return adapter.checkHealth(execHost)
  })

  ipcMain.handle(IPC_CHANNELS.CHAT_LIST_MODELS, async (_ev, engine: EngineId, hostId?: string) => {
    const adapter = adapterRegistry.get(engine)
    if (!adapter) return []
    const execHost = await resolveExecHost(hostId)
    return adapter.listModels(execHost)
  })

  ipcMain.handle(
    IPC_CHANNELS.CHAT_GET_QUOTA,
    async (_ev, input: { engine: EngineId; model?: string; force?: boolean; hostId?: string }) => {
      const adapter = adapterRegistry.get(input.engine)
      if (!adapter) return { available: false, buckets: {}, fetchedAt: Date.now() }
      const execHost = await resolveExecHost(input.hostId)
      if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
        return { available: false, buckets: {}, fetchedAt: Date.now() }
      }
      return adapter.getQuotaUsage(execHost, input.model, input.force)
    },
  )

  ipcMain.handle(IPC_CHANNELS.CHAT_BTW, async ({ sender }, input: BtwInput) => {
    const { requestId, tabId } = input
    const stop = () => orchestrator.btw.stop(requestId)
    sender.once('destroyed', stop)
    sender.once('render-process-gone', stop)
    try {
      return await orchestrator.btw.ask(getStorageHost(), input, (delta) => {
        if (!sender.isDestroyed()) sender.send(IPC_CHANNELS.CHAT_BTW_DELTA, { requestId, tabId, delta })
      })
    } finally {
      sender.off('destroyed', stop)
      sender.off('render-process-gone', stop)
    }
  })
  ipcMain.handle(IPC_CHANNELS.CHAT_BTW_STOP, (_ev, requestId: string) => orchestrator.btw.stop(requestId))

  ipcMain.handle(
    IPC_CHANNELS.CHAT_COMPACT,
    async (
      _ev,
      input: {
        conversationId: string
        projectId?: string
        botId: string
        tabId: string
        customInstructions?: string
      },
    ) => {
      return orchestrator.compactDirectSession({
        host: getStorageHost(),
        ...input,
      })
    },
  )

  ipcMain.handle(IPC_CHANNELS.CHAT_ABORT, async (_ev, sessionKey: string) => {
    await orchestrator.abort(sessionKey)
  })

  // Adapter process pool & ring-buffer diagnostics
  ipcMain.handle(IPC_CHANNELS.DIAGNOSTICS_GET_SNAPSHOT, () => {
    return adapterRegistry.getDiagnosticsSnapshot()
  })

  ipcMain.handle(
    IPC_CHANNELS.DIAGNOSTICS_GET_SESSION_LOGS,
    (_ev, input: { sessionKey: string; closedAt?: number }) => {
      return adapterRegistry.getSessionLogs(input.sessionKey, input.closedAt)
    },
  )

  ipcMain.handle(IPC_CHANNELS.DIAGNOSTICS_DISPOSE_SESSION, async (_ev, sessionKey: string) => {
    const disposed = await adapterRegistry.disposeSessionByKey(sessionKey)
    return { disposed }
  })

  ipcMain.handle(IPC_CHANNELS.DIAGNOSTICS_DISPOSE_IDLE, async (_ev, hostId?: string) => {
    const disposedCount = await adapterRegistry.disposeIdleSessions(hostId)
    return { disposedCount }
  })

  // PTY Terminal (local node-pty or SSH routed by the project's bound host)
  ipcMain.handle(
    IPC_CHANNELS.TERMINAL_ATTACH,
    async (_ev, input: { botId: string; tabId: string; cwd?: string; cols: number; rows: number }) => {
      const storageHost = getStorageHost()
      const tab = await hostStore.getDirectTab(storageHost, input.tabId)
      const bot = await hostStore.getBot(storageHost, input.botId)
      const project = await hostStore.getProject(storageHost, tab?.projectId)
      const execHost = (project?.hostId ? hostsRegistry.getHost(project.hostId) : undefined) ?? storageHost
      if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
        await sshPool.connect(execHost.id)
      }
      const { cwd: effectiveCwd } = resolveBotWorkingDir({
        tabCwd: tab ? tab.cwd : input.cwd,
        botCwd: bot?.cwd,
        projectRootPath: project?.rootPath,
      })
      return ptyManager.attach({
        host: execHost,
        tabId: input.tabId,
        cwd: effectiveCwd,
        cols: input.cols,
        rows: input.rows,
      })
    },
  )

  ipcMain.on(IPC_CHANNELS.TERMINAL_WRITE, (_ev, input: { tabId: string; data: string }) => {
    ptyManager.write(input.tabId, input.data)
  })

  ipcMain.on(IPC_CHANNELS.TERMINAL_RESIZE, (_ev, input: { tabId: string; cols: number; rows: number }) => {
    ptyManager.resize(input.tabId, input.cols, input.rows)
  })

  ipcMain.handle(IPC_CHANNELS.TERMINAL_DETACH, (_ev, input: { tabId: string }) => {
    ptyManager.detach(input.tabId)
  })

  ipcMain.handle(
    IPC_CHANNELS.TERMINAL_PASTE_CLIPBOARD,
    async (_ev, input: { hostId?: string; tabId: string }) => {
      try {
        const img = clipboard.readImage()
        if (!img.isEmpty()) {
          const pngBuf = img.toPNG()
          if (pngBuf.length === 0) return { kind: 'empty' as const }
          const saved = fileStore.saveAttachmentFromBase64({
            name: 'screenshot.png',
            mimeType: 'image/png',
            base64: pngBuf.toString('base64'),
          })
          const storageHost = getStorageHost()
          let execHost = input.hostId ? hostsRegistry.getHost(input.hostId) : undefined
          if (!execHost) {
            const tab = await hostStore.getDirectTab(storageHost, input.tabId)
            const project = await hostStore.getProject(storageHost, tab?.projectId)
            execHost = (project?.hostId ? hostsRegistry.getHost(project.hostId) : undefined) ?? storageHost
          }
          let targetPath = saved.path
          if (execHost.kind === 'remote') {
            if (!sshPool.isConnected(execHost.id)) {
              await sshPool.connect(execHost.id)
            }
            const remoteHome = await sshPool.resolveRemoteHome(execHost.id)
            const remoteAttachDir = path.posix.join(remoteHome, '.bot_chat_remote', 'attachments')
            const rawBase = saved.path.split(/[\\/]/).pop() || `${saved.id}-screenshot.png`
            const baseName = rawBase.replace(/[^\w.\-\u4e00-\u9fa5]/g, '_')
            const remoteAbsPath = path.posix.join(remoteAttachDir, baseName)
            await sshPool.uploadFile(execHost.id, remoteAbsPath, pngBuf)
            targetPath = remoteAbsPath
          }
          clipboard.writeText(targetPath)
          const fileName = targetPath.split(/[\\/]/).pop() || 'screenshot.png'
          return { kind: 'image' as const, path: targetPath, fileName }
        }
        const text = clipboard.readText()
        if (text) return { kind: 'text' as const, text }
        return { kind: 'empty' as const }
      } catch (err) {
        return {
          kind: 'error' as const,
          error: err instanceof Error ? err.message : String(err),
        }
      }
    },
  )
}
