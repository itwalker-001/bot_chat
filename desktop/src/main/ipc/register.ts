import fs from 'fs'
import os from 'os'
import path from 'path'
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from 'electron'
import { resolveBotWorkingDir } from '../../shared/bot-cwd'
import { normalizeResolveInput, type ResolveApprovalInput } from '../../shared/interactions'
import { IPC_CHANNELS } from '../../shared/ipc'
import { isCliRelayEngine, type CliAdapterRelayDraft, type CliRelayEngine } from '../../shared/cli-relay'
import type {
  CreateBotInput,
  CreateGroupInput,
  CreateProjectInput,
  FilePreviewInput,
  HostProfilePatch,
  SaveAttachmentInput,
  SendMessageInput,
  UpdateProjectPatch,
  UpsertHostInput,
  PiRelayDraft,
} from '../../shared/ipc'
import type { BotPaneState, DirectTab, EngineId, GroupDraft, HostConfig, Person, ProxyConfig } from '../../shared/types'
import { applyProxyConfig } from '../runtime/proxy'
import { expandTilde } from '../runtime/path-resolver'
import type { AdapterRegistry } from '../adapters/registry'
import type { ChatOrchestrator } from '../router/chat-orchestrator'
import type { GitWorktreeService } from '../runtime/git-worktree'
import type { PtyManager } from '../runtime/pty-manager'
import type { SshPool } from '../runtime/ssh-pool'
import { browseRemoteDirectory, createRemoteDirectory } from '../runtime/ssh-remote-browse'
import { readFilePreview } from '../runtime/file-preview'
import type { HtmlPreviewService } from '../runtime/html-preview'
import type { BootstrapStorage } from '../storage/bootstrap'
import type { CliRelayStore } from '../storage/cli-relay-store'
import type { BotFileStore } from '../storage/file-store'
import type { HostStore } from '../storage/host-store'
import type { HostsRegistry } from '../storage/hosts-registry'
import { lookupModelFromModelsDev } from '../storage/models-dev'
import { PiRelayService } from '../storage/pi-relay'

export interface MainServices {
  bootstrap: BootstrapStorage
  hostsRegistry: HostsRegistry
  cliRelayStore: CliRelayStore
  fileStore: BotFileStore
  hostStore: HostStore
  sshPool: SshPool
  htmlPreview: HtmlPreviewService
  ptyManager: PtyManager
  gitWorktree: GitWorktreeService
  adapterRegistry: AdapterRegistry
  orchestrator: ChatOrchestrator
  getMainWindow: () => BrowserWindow | null
}

export function registerIpcHandlers(services: MainServices): void {
  const {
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
    getMainWindow,
  } = services

  const piRelay = new PiRelayService(() => bootstrap.getDataDir(), sshPool)
  const relayHost = (hostId: string) => {
    const host = hostsRegistry.getHost(hostId)
    if (!host) throw new Error('主机不存在')
    return host
  }
  ipcMain.handle(IPC_CHANNELS.PI_RELAY_GET, (_ev, hostId: string) => piRelay.get(relayHost(hostId)))
  ipcMain.handle(IPC_CHANNELS.PI_RELAY_APPLY, (_ev, hostId: string, draft: PiRelayDraft, confirmed: boolean) => piRelay.apply(relayHost(hostId), draft, confirmed))
  ipcMain.handle(IPC_CHANNELS.PI_RELAY_LOOKUP_MODEL, (_ev, modelId: string) => lookupModelFromModelsDev(modelId))

  const assertCliRelayEngine = (engine: string): CliRelayEngine => {
    if (!isCliRelayEngine(engine)) throw new Error(`不支持的 CLI 适配器：${engine}`)
    return engine
  }
  ipcMain.handle(IPC_CHANNELS.CLI_RELAY_GET, async (_ev, hostId: string, engine: CliRelayEngine) => {
    const host = relayHost(hostId)
    const validEngine = assertCliRelayEngine(engine)
    const cfg = cliRelayStore.getPublicConfig(host.id, validEngine)
    const diagnostics = await cliRelayStore.inspectHostDiagnostics(host, validEngine, sshPool)
    return { ...cfg, diagnostics }
  })
  ipcMain.handle(
    IPC_CHANNELS.CLI_RELAY_SAVE,
    async (_ev, hostId: string, engine: CliRelayEngine, draft: CliAdapterRelayDraft) => {
      const host = relayHost(hostId)
      const validEngine = assertCliRelayEngine(engine)
      const saved = cliRelayStore.save(host.id, validEngine, draft)
      await adapterRegistry.disposeHostEngine(host.id, validEngine)
      const diagnostics = await cliRelayStore.inspectHostDiagnostics(host, validEngine, sshPool)
      return { ...saved, diagnostics }
    },
  )
  ipcMain.handle(
    IPC_CHANNELS.CLI_RELAY_FETCH_GEMINI_MODELS,
    async (
      _ev,
      input: {
        hostId: string
        engine: 'gemini' | 'agy'
        baseUrl: string
        secret?: string
        relayId?: string
      },
    ) => {
      const host = relayHost(input.hostId)
      if (input.engine !== 'gemini' && input.engine !== 'agy') {
        throw new Error('仅 Gemini CLI 与 Antigravity 支持拉取 /v1beta/models 列表')
      }
      return cliRelayStore.fetchGeminiEndpointModels({
        host,
        engine: input.engine,
        baseUrl: input.baseUrl,
        secret: input.secret,
        relayId: input.relayId,
        sshPool,
      })
    },
  )

  const broadcast = (channel: string, payload: unknown) => {
    const win = getMainWindow()
    if (win && !win.isDestroyed()) {
      win.webContents.send(channel, payload)
    }
  }

  // 1. Storage & dataDir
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

  // 1b. Network Proxy (applies to Electron session + all local CLI child processes & terminals)
  ipcMain.handle(IPC_CHANNELS.PROXY_GET, () => bootstrap.getProxy())

  ipcMain.handle(IPC_CHANNELS.PROXY_SET, async (_ev, next: ProxyConfig) => {
    const saved = bootstrap.setProxy(next)
    await applyProxyConfig(saved)
    await adapterRegistry.disposeHost('local')
    return saved
  })

  const resolveProjectExecHost = async (projectId?: string): Promise<HostConfig> => {
    const localHost = hostsRegistry.getLocalHost()
    const project = await hostStore.getProject(localHost, projectId)
    return (project?.hostId ? hostsRegistry.getHost(project.hostId) : undefined) ?? localHost
  }

  ipcMain.handle(IPC_CHANNELS.FILES_READ_PREVIEW, async (_ev, input: FilePreviewInput) => {
    if (!input || typeof input.projectId !== 'string') return { ok: false, error: '项目无效' }
    const localHost = hostsRegistry.getLocalHost()
    const project = await hostStore.getProject(localHost, input.projectId)
    if (!project) return { ok: false, error: '项目不存在' }
    const host = project.hostId ? hostsRegistry.getHost(project.hostId) : localHost
    if (!host) return { ok: false, error: '项目绑定的主机不存在' }
    const result = await readFilePreview(input, project.rootPath, host, sshPool)
    if (result.ok && ((/\.html?$/i.test(result.path) && !result.line) || /\.pdf$/i.test(result.path))) {
      try {
        const url = await services.htmlPreview.open(host, result.path, project.rootPath)
        const hashIndex = input.href.indexOf('#')
        return { ...result, previewUrl: url + (hashIndex >= 0 ? input.href.slice(hashIndex) : '') }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
    return result
  })

  // 2. Hosts & Identity (Unified local DB; remote SSH hosts act purely as project directory & execution providers)
  ipcMain.handle(IPC_CHANNELS.HOSTS_LIST, () => hostsRegistry.list())

  ipcMain.handle(IPC_CHANNELS.HOSTS_SWITCH, async () => {
    const localHost = hostsRegistry.getLocalHost()
    const snapshot = await hostStore.loadSnapshot(localHost)
    const { hosts } = hostsRegistry.list()
    return { hosts, activeHostId: localHost.id, snapshot }
  })

  ipcMain.handle(IPC_CHANNELS.HOSTS_UPSERT, async (_ev, input: UpsertHostInput) => {
    const { host } = hostsRegistry.upsert(input)
    const { hosts } = hostsRegistry.list()
    return { host, hosts, activeHostId: 'local' }
  })

  ipcMain.handle(IPC_CHANNELS.HOSTS_REMOVE, async (_ev, hostId: string) => {
    const localHost = hostsRegistry.getLocalHost()
    ptyManager.disposeHost(hostId)
    await adapterRegistry.disposeHost(hostId)
    sshPool.disconnect(hostId)
    await hostStore.resetProjectsHost(localHost, hostId)
    hostsRegistry.remove(hostId)
    const snapshot = await hostStore.loadSnapshot(localHost)
    const { hosts } = hostsRegistry.list()
    return { hosts, activeHostId: localHost.id, snapshot }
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

  // 3. Workspace CRUD (SQLite + Markdown)
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_LOAD, async (_ev, hostId: string) => {
    const host = hostsRegistry.getHost(hostId) ?? hostsRegistry.getActiveHost()
    return hostStore.loadSnapshot(host)
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_CREATE_BOT, async (_ev, input: CreateBotInput) => {
    const host = hostsRegistry.getActiveHost()
    const result = await hostStore.createBot(host, input)
    fileStore.watchHostBots(host.id, await hostStore.listBotIds(host))
    return result
  })

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_UPDATE_BOT,
    async (_ev, botId: string, patch: Partial<Person>) => {
      const host = hostsRegistry.getActiveHost()
      const updated = await hostStore.updateBot(host, botId, patch)
      if (patch.toolPolicy !== undefined || patch.cwd !== undefined) {
        const hostIds = new Set<string>([host.id])
        if (updated.ownerProjectId) {
          const ownerProject = await hostStore.getProject(host, updated.ownerProjectId)
          if (ownerProject?.hostId) hostIds.add(ownerProject.hostId)
        }
        await Promise.all(Array.from(hostIds).map((hid) => adapterRegistry.disposeBot(hid, botId)))
      }
      return updated
    },
  )

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_DELETE_BOT, async (_ev, botId: string) => {
    return hostStore.deleteBot(hostsRegistry.getActiveHost(), botId)
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_CREATE_GROUP, async (_ev, input: CreateGroupInput) => {
    return hostStore.createGroup(hostsRegistry.getActiveHost(), input)
  })

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_UPDATE_GROUP,
    async (_ev, groupId: string, patch: GroupDraft) => {
      return hostStore.updateGroup(hostsRegistry.getActiveHost(), groupId, patch)
    },
  )

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_DELETE_GROUP, async (_ev, groupId: string) => {
    return hostStore.deleteGroup(hostsRegistry.getActiveHost(), groupId)
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_MARK_READ, async (_ev, conversationId: string) => {
    return hostStore.markRead(hostsRegistry.getActiveHost(), conversationId)
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_UPSERT_TAB, async (_ev, tab: DirectTab) => {
    return hostStore.upsertTab(hostsRegistry.getActiveHost(), tab)
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_CLOSE_TAB, async (_ev, botId: string, tabId: string) => {
    ptyManager.detach(tabId)
    return hostStore.closeTab(hostsRegistry.getActiveHost(), botId, tabId)
  })

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_LIST_SESSION_HISTORY,
    async (_ev, input: { projectId: string; botId: string; query?: string }) => {
      return hostStore.listSessionHistory(hostsRegistry.getActiveHost(), input)
    },
  )

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_RESTORE_SESSION, async (_ev, botId: string, tabId: string) => {
    return hostStore.restoreSession(hostsRegistry.getActiveHost(), botId, tabId)
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_DELETE_SESSION, async (_ev, botId: string, tabId: string) => {
    ptyManager.detach(tabId)
    return hostStore.deleteSession(hostsRegistry.getActiveHost(), botId, tabId)
  })

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_LOAD_OLDER_MESSAGES,
    async (_ev, input: Parameters<HostStore['loadOlderMessages']>[1]) => {
      return hostStore.loadOlderMessages(hostsRegistry.getActiveHost(), input)
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_UPDATE_PANE,
    async (_ev, botId: string, pane: BotPaneState) => {
      return hostStore.updatePaneState(hostsRegistry.getActiveHost(), botId, pane)
    },
  )

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_SEND_MESSAGE, async (_ev, input: SendMessageInput) => {
    const host = hostsRegistry.getActiveHost()
    const resolvedTargetHosts = input.targetHostIds?.length
      ? input.targetHostIds
          .map((id) => hostsRegistry.getHost(id))
          .filter((h): h is HostConfig => Boolean(h))
          .map((h) => ({ id: h.id, name: h.name, address: h.address || h.host }))
      : undefined
    const userMessage = await hostStore.sendMessage(host, {
      ...input,
      targetHosts: resolvedTargetHosts?.length ? resolvedTargetHosts : undefined,
    })
    if (input.tabId) {
      const botId = input.conversationId.includes('::')
        ? input.conversationId.split('::')[1]
        : input.conversationId
      const { assistantMessage, sessionKey } = await orchestrator.runDirectTurn({
        host,
        conversationId: input.conversationId,
        projectId: input.projectId,
        botId,
        tabId: input.tabId,
        userMessageId: userMessage.id,
        userText: input.text,
        attachments: input.attachments,
        targetHostIds: input.targetHostIds,
      })
      return {
        userMessage,
        assistantMessages: [assistantMessage],
        sessionKeys: { [input.tabId]: sessionKey },
      }
    }
    if (userMessage.routes?.length) {
      const groupConv = await hostStore.getConversation(host, input.conversationId)
      const groupName = groupConv?.name ?? '群聊'
      const { assistantMessages, sessionKeys } = await orchestrator.runGroupRoutes({
        host,
        groupId: input.conversationId,
        groupName,
        triggerText: input.text,
        routes: userMessage.routes,
        attachments: input.attachments,
        targetHostIds: input.targetHostIds,
        sourceMessageId: userMessage.id,
      })
      return { userMessage, assistantMessages, sessionKeys }
    }
    return { userMessage, assistantMessages: [], sessionKeys: {} }
  })

  const pendingGroupRetries = new Set<string>()
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_RETRY_GROUP_BOT, async (_ev, input: { userMessageId: string; botId: string }) => {
    const host = hostsRegistry.getActiveHost()
    const originalMsg = await hostStore.getMessageById(host, input.userMessageId)
    const original = originalMsg?.sender === 'me' ? originalMsg : undefined
    const groupConv = original ? await hostStore.getConversation(host, original.conversationId) : undefined
    const group = groupConv?.kind === 'group' ? groupConv : undefined
    const route = original?.routes?.find((r) => r.botId === input.botId)
    const targetBot = await hostStore.getBot(host, input.botId)
    if (!original || !group || !route || !targetBot || !group.members.includes(input.botId)) {
      throw new Error('原群消息或目标 Bot 已失效，无法重试')
    }
    if (!route.model || route.model === '默认模型' || !adapterRegistry.get(route.engine)) {
      throw new Error('原路由的模型配置不可用，请重新选择模型后发送新消息')
    }
    const latestReply = await hostStore.getLatestGroupReply(host, original.id, input.botId)
    if (!latestReply?.failed) {
      throw new Error('此 Bot 的最新回复未失败，无需重试')
    }
    if (orchestrator.isGroupRouteActive(host.id, group.id, input.botId)) {
      throw new Error('此 Bot 正在回复该群消息，请等待完成后再试')
    }
    const retryKey = `${host.id}:${group.id}:${input.botId}`
    if (pendingGroupRetries.has(retryKey)) throw new Error('此 Bot 的重试正在启动，请稍后再试')
    pendingGroupRetries.add(retryKey)
    try {
      const { assistantMessages, sessionKeys } = await orchestrator.runGroupRoutes({
        host, groupId: group.id, groupName: group.name, triggerText: original.text,
        routes: [route], attachments: original.attachments, sourceMessageId: original.id, retry: true,
      })
      const assistantMessage = assistantMessages[0]
      if (!assistantMessage) throw new Error('目标 Bot 不可用')
      return { assistantMessage, sessionKey: sessionKeys[input.botId] }
    } finally {
      pendingGroupRetries.delete(retryKey)
    }
  })

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_RESOLVE_APPROVAL,
    async (_ev, input: ResolveApprovalInput) => {
      const resolution = normalizeResolveInput(input)
      const updated = await hostStore.resolveApproval(hostsRegistry.getActiveHost(), input.messageId, resolution)
      await orchestrator.replyApproval(input.messageId, resolution)
      return updated
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_WRITE_DOC,
    async (_ev, botId: string, kind: 'soul' | 'memory', content: string) => {
      const host = hostsRegistry.getActiveHost()
      fileStore.writeDoc(host.id, botId, kind, content)
    },
  )

  const resolveBotRemoteHosts = async (storageHost: HostConfig, botId: string): Promise<HostConfig[]> => {
    const found = new Map<string, HostConfig>()
    if (storageHost.kind === 'remote') {
      found.set(storageHost.id, storageHost)
    }
    try {
      const { activeProjectId, projects } = await hostStore.listProjectMetas(storageHost)
      const activeProject = projects.find((p) => p.id === activeProjectId)
      const candidateProjects = projects.filter(
        (p) => p.botIds.includes(botId) || (activeProject && p.id === activeProject.id),
      )
      for (const proj of candidateProjects) {
        if (!proj.hostId) continue
        const h = hostsRegistry.getHost(proj.hostId)
        if (h && h.kind === 'remote') {
          found.set(h.id, h)
        }
      }
    } catch {
      // Non-fatal: fall back to storageHost only
    }
    return Array.from(found.values())
  }

  const pullRemoteBotSkills = async (remoteHosts: HostConfig[], botId: string, localSkillsDir: string): Promise<string | undefined> => {
    let remoteSkillsDirLabel: string | undefined
    for (const remoteHost of remoteHosts) {
      if (!remoteSkillsDirLabel) {
        remoteSkillsDirLabel = `~/.bot_chat_remote/bots/${botId}/skills`
      }
      try {
        if (!sshPool.isConnected(remoteHost.id)) {
          await sshPool.connect(remoteHost.id)
        }
        const remoteHome = await sshPool.resolveRemoteHome(remoteHost.id)
        const remoteSkillsDir = path.posix.join(remoteHome, '.bot_chat_remote', 'bots', botId, 'skills')
        remoteSkillsDirLabel = remoteSkillsDir
        await sshPool.pullDirectory(remoteHost.id, remoteSkillsDir, localSkillsDir)
      } catch {
        // Non-fatal: keep showing local durable copy when SSH host is offline
      }
    }
    return remoteSkillsDirLabel
  }

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_LIST_SKILLS, async (_ev, botId: string) => {
    const host = hostsRegistry.getActiveHost()
    const skillsDir = fileStore.getBotSkillsDir(host.id, botId)
    const remoteHosts = await resolveBotRemoteHosts(host, botId)
    const remoteSkillsDir = await pullRemoteBotSkills(remoteHosts, botId, skillsDir)
    const skills = fileStore.listBotSkills(host.id, botId)
    return { skillsDir, remoteSkillsDir, skills }
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_REMOVE_SKILL, async (_ev, botId: string, skillPath: string) => {
    const host = hostsRegistry.getActiveHost()
    const relTarget = fileStore.removeBotSkill(host.id, botId, skillPath)
    const remoteHosts = await resolveBotRemoteHosts(host, botId)
    let remoteSkillsDirLabel: string | undefined
    for (const remoteHost of remoteHosts) {
      remoteSkillsDirLabel = remoteSkillsDirLabel ?? `~/.bot_chat_remote/bots/${botId}/skills`
      try {
        if (!sshPool.isConnected(remoteHost.id)) {
          await sshPool.connect(remoteHost.id)
        }
        const remoteHome = await sshPool.resolveRemoteHome(remoteHost.id)
        const remoteSkillsDir = path.posix.join(remoteHome, '.bot_chat_remote', 'bots', botId, 'skills')
        remoteSkillsDirLabel = remoteSkillsDir
        await sshPool.removeRemoteSubpath(remoteHost.id, remoteSkillsDir, relTarget)
      } catch {
        // Non-fatal if remote host is unreachable
      }
      await adapterRegistry.disposeBot(remoteHost.id, botId)
    }
    await adapterRegistry.disposeBot(host.id, botId)
    const skillsDir = fileStore.getBotSkillsDir(host.id, botId)
    const skills = fileStore.listBotSkills(host.id, botId)
    return { skillsDir, remoteSkillsDir: remoteSkillsDirLabel, skills }
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_OPEN_SKILLS_DIR, async (_ev, botId: string) => {
    const host = hostsRegistry.getActiveHost()
    const skillsDir = fileStore.getBotSkillsDir(host.id, botId)
    await shell.openPath(skillsDir)
  })

  // Projects & Bot Templates
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_CREATE_PROJECT, async (_ev, input: CreateProjectInput) => {
    const host = hostsRegistry.getActiveHost()
    const result = await hostStore.createProject(host, input)
    const { projects } = await hostStore.listProjectMetas(host)
    fileStore.watchHostProjects(
      host.id,
      projects.map((p) => p.id),
    )
    fileStore.watchHostBots(host.id, await hostStore.listBotIds(host))
    return result
  })

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_UPDATE_PROJECT,
    async (_ev, projectId: string, patch: UpdateProjectPatch) => {
      return hostStore.updateProject(hostsRegistry.getActiveHost(), projectId, patch)
    },
  )

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_DELETE_PROJECT, async (_ev, projectId: string) => {
    return hostStore.deleteProject(hostsRegistry.getActiveHost(), projectId)
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_REORDER_PROJECTS, async (_ev, projectIds: string[]) => {
    return hostStore.reorderProjects(hostsRegistry.getActiveHost(), projectIds)
  })

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_TOGGLE_PROJECT_BOT,
    async (_ev, projectId: string, botId: string) => {
      return hostStore.toggleProjectBot(hostsRegistry.getActiveHost(), projectId, botId)
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_CLONE_TEMPLATE_BOT,
    async (_ev, projectId: string, templateBotId: string) => {
      const host = hostsRegistry.getActiveHost()
      const result = await hostStore.cloneTemplateBot(host, projectId, templateBotId)
      fileStore.watchHostBots(host.id, await hostStore.listBotIds(host))
      return result
    },
  )

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_SET_ACTIVE_PROJECT, async (_ev, projectId: string) => {
    return hostStore.setActiveProject(hostsRegistry.getActiveHost(), projectId)
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_WIKI_PAGES, (_ev, scope: 'bot' | 'project', id: string) => {
    return fileStore.listMemoryPages(hostsRegistry.getActiveHost().id, scope, id)
  })
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_WIKI_READ, (_ev, scope: 'bot' | 'project', id: string, name: string) => {
    return fileStore.readMemoryPage(hostsRegistry.getActiveHost().id, scope, id, name)
  })
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_WIKI_WRITE, (_ev, scope: 'bot' | 'project', id: string, name: string, content: string) => {
    fileStore.writeMemoryPage(hostsRegistry.getActiveHost().id, scope, id, name, content)
  })
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_WIKI_DELETE, (_ev, scope: 'bot' | 'project', id: string, name: string) => {
    fileStore.deleteMemoryPage(hostsRegistry.getActiveHost().id, scope, id, name)
  })

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_WRITE_PROJECT_MEMORY,
    async (_ev, projectId: string, content: string) => {
      const host = hostsRegistry.getActiveHost()
      fileStore.writeProjectMemory(host.id, projectId, content)
    },
  )

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_DELETE_ARTIFACT, async (_ev, artifactId: string) => {
    await hostStore.deleteArtifact(hostsRegistry.getActiveHost(), artifactId)
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_PICK_ATTACHMENTS, async () => {
    const win = getMainWindow()
    const opts = {
      title: '选择照片或文件',
      properties: ['openFile', 'multiSelections'] as Array<'openFile' | 'multiSelections'>,
    }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (res.canceled || res.filePaths.length === 0) return []
    return res.filePaths.map((p) => fileStore.saveAttachmentFromPath(p))
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_SAVE_ATTACHMENT, async (_ev, input: SaveAttachmentInput) => {
    return fileStore.saveAttachmentFromBase64(input)
  })

  // Git Worktree automation (executes on active project's bound host)
  ipcMain.handle(IPC_CHANNELS.GIT_INSPECT, async (_ev, cwd: string, hostId?: string) => {
    const execHost = hostId !== undefined ? relayHost(hostId) : await resolveProjectExecHost()
    if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
      await sshPool.connect(execHost.id)
    }
    return gitWorktree.inspect(execHost, cwd)
  })

  ipcMain.handle(IPC_CHANNELS.GIT_CURRENT_BRANCH, async (_ev, cwd: string, hostId?: string) => {
    const execHost = hostId !== undefined ? relayHost(hostId) : await resolveProjectExecHost()
    if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
      return { isGitRepo: false }
    }
    return gitWorktree.getCurrentBranch(execHost, cwd)
  })

  ipcMain.handle(IPC_CHANNELS.GIT_LIST_BRANCHES, async (_ev, cwd: string, hostId?: string) => {
    const execHost = hostId !== undefined ? relayHost(hostId) : await resolveProjectExecHost()
    if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
      return { ok: false, branches: [], error: '远程主机未连接' }
    }
    return gitWorktree.listBranches(execHost, cwd)
  })

  ipcMain.handle(
    IPC_CHANNELS.GIT_CHECKOUT_BRANCH,
    async (_ev, input: { cwd: string; branch: string; hostId?: string; isRemote?: boolean; create?: boolean }) => {
      const execHost = input.hostId !== undefined ? relayHost(input.hostId) : await resolveProjectExecHost()
      if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
        return { ok: false, error: '远程主机未连接' }
      }
      return gitWorktree.checkoutBranch(execHost, input)
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.GIT_CREATE_WORKTREE,
    async (_ev, input: { repoCwd: string; branchName: string; baseRef?: string; hostId?: string }) => {
      const execHost = input.hostId !== undefined ? relayHost(input.hostId) : await resolveProjectExecHost()
      if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
        await sshPool.connect(execHost.id)
      }
      return gitWorktree.createWorktree(execHost, input)
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.GIT_REMOVE_WORKTREE,
    async (_ev, input: { repoCwd: string; worktreePath: string; force?: boolean; hostId?: string }) => {
      const execHost = input.hostId !== undefined ? relayHost(input.hostId) : await resolveProjectExecHost()
      if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
        await sshPool.connect(execHost.id)
      }
      return gitWorktree.removeWorktree(execHost, input)
    },
  )

  // 4. Adapter health, models.json discovery & abort (strictly scoped to active project's bound host)
  ipcMain.handle(IPC_CHANNELS.CHAT_CHECK_HEALTH, async (_ev, engine: EngineId, hostId?: string) => {
    const adapter = adapterRegistry.get(engine)
    if (!adapter) {
      return { available: false, reason: `适配器「${engine}」尚未启用` }
    }
    const execHost = hostId !== undefined ? relayHost(hostId) : await resolveProjectExecHost()
    return adapter.checkHealth(execHost)
  })

  ipcMain.handle(IPC_CHANNELS.CHAT_LIST_MODELS, async (_ev, engine: EngineId, hostId?: string) => {
    const adapter = adapterRegistry.get(engine)
    if (!adapter) return []
    const execHost = hostId !== undefined ? relayHost(hostId) : await resolveProjectExecHost()
    return adapter.listModels(execHost)
  })

  ipcMain.handle(
    IPC_CHANNELS.CHAT_GET_QUOTA,
    async (_ev, input: { engine: EngineId; model?: string; force?: boolean; hostId?: string }) => {
      const adapter = adapterRegistry.get(input.engine)
      if (!adapter) return { available: false, buckets: {}, fetchedAt: Date.now() }
      const execHost = input.hostId !== undefined ? relayHost(input.hostId) : await resolveProjectExecHost()
      if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
        return { available: false, buckets: {}, fetchedAt: Date.now() }
      }
      return adapter.getQuotaUsage(execHost, input.model, input.force)
    },
  )

  ipcMain.handle(IPC_CHANNELS.CHAT_ABORT, async (_ev, sessionKey: string) => {
    await orchestrator.abort(sessionKey)
  })

  // 5. PTY Terminal (local node-pty & remote ssh2.shell routed by project's bound host)
  ipcMain.handle(
    IPC_CHANNELS.TERMINAL_ATTACH,
    async (_ev, input: { botId: string; tabId: string; cwd?: string; cols: number; rows: number }) => {
      const localHost = hostsRegistry.getLocalHost()
      const tab = await hostStore.getDirectTab(localHost, input.tabId)
      const bot = await hostStore.getBot(localHost, input.botId)
      const project = await hostStore.getProject(localHost, tab?.projectId)
      const execHost = (project?.hostId ? hostsRegistry.getHost(project.hostId) : undefined) ?? localHost
      if (execHost.kind === 'remote' && !sshPool.isConnected(execHost.id)) {
        await sshPool.connect(execHost.id)
      }
      const { cwd: effectiveCwd } = resolveBotWorkingDir({
        tabCwd: tab?.cwd || input.cwd,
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
          const localHost = hostsRegistry.getLocalHost()
          let execHost = input.hostId ? hostsRegistry.getHost(input.hostId) : undefined
          if (!execHost) {
            const tab = await hostStore.getDirectTab(localHost, input.tabId)
            const project = await hostStore.getProject(localHost, tab?.projectId)
            execHost = (project?.hostId ? hostsRegistry.getHost(project.hostId) : undefined) ?? localHost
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

  void broadcast
}
