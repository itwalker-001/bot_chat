import path from 'path'
import { dialog, ipcMain, shell } from 'electron'
import { normalizeResolveInput, type ResolveApprovalInput } from '../../shared/interactions'
import {
  IPC_CHANNELS,
  type CreateBotInput,
  type CreateGroupInput,
  type CreateProjectInput,
  type SaveAttachmentInput,
  type SendMessageInput,
  type SkillMetaPatch,
  type UpdateProjectPatch,
} from '../../shared/ipc'
import type { BotPaneState, DirectTab, GroupDraft, HostConfig, Person } from '../../shared/types'
import type { HostStore } from '../storage/host-store'
import type { IpcRegisterContext } from './context'

export function registerWorkspaceIpcHandlers(ctx: IpcRegisterContext): void {
  const {
    hostsRegistry,
    fileStore,
    hostStore,
    sshPool,
    ptyManager,
    adapterRegistry,
    orchestrator,
    getMainWindow,
  } = ctx.services
  const { getStorageHost } = ctx

  // Workspace CRUD (SQLite + Markdown)
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_LOAD, async (_ev, hostId: string) => {
    const host = hostsRegistry.getHost(hostId) ?? getStorageHost()
    return hostStore.loadSnapshot(host)
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_CREATE_BOT, async (_ev, input: CreateBotInput) => {
    const host = getStorageHost()
    const result = await hostStore.createBot(host, input)
    fileStore.watchHostBots(host.id, await hostStore.listBotIds(host))
    return result
  })

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_UPDATE_BOT,
    async (_ev, botId: string, patch: Partial<Person>) => {
      const host = getStorageHost()
      const updated = await hostStore.updateBot(host, botId, patch)
      // A directory change is picked up by ensureSession on the next turn. Do not
      // abort running tasks or dispose independent Worktree sessions on this Bot.
      if (patch.toolPolicy !== undefined) {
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
    return hostStore.deleteBot(getStorageHost(), botId)
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_CREATE_GROUP, async (_ev, input: CreateGroupInput) => {
    return hostStore.createGroup(getStorageHost(), input)
  })

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_UPDATE_GROUP,
    async (_ev, groupId: string, patch: GroupDraft) => {
      return hostStore.updateGroup(getStorageHost(), groupId, patch)
    },
  )

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_DELETE_GROUP, async (_ev, groupId: string) => {
    return hostStore.deleteGroup(getStorageHost(), groupId)
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_MARK_READ, async (_ev, conversationId: string) => {
    return hostStore.markRead(getStorageHost(), conversationId)
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_UPSERT_TAB, async (_ev, tab: DirectTab) => {
    return hostStore.upsertTab(getStorageHost(), tab)
  })

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_REORDER_TABS,
    async (_ev, projectId: string, botId: string, tabIds: string[]) => {
      return hostStore.reorderTabs(getStorageHost(), projectId, botId, tabIds)
    },
  )

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_CLOSE_TAB, async (_ev, botId: string, tabId: string) => {
    ptyManager.detach(tabId)
    orchestrator.btw.stopTab(tabId)
    return hostStore.closeTab(getStorageHost(), botId, tabId)
  })

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_LIST_SESSION_HISTORY,
    async (_ev, input: { projectId: string; botId: string; query?: string }) => {
      return hostStore.listSessionHistory(getStorageHost(), input)
    },
  )

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_RESTORE_SESSION, async (_ev, botId: string, tabId: string) => {
    return hostStore.restoreSession(getStorageHost(), botId, tabId)
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_DELETE_SESSION, async (_ev, botId: string, tabId: string) => {
    const host = getStorageHost()
    const tab = await hostStore.getDirectTab(host, tabId)
    if (!tab || tab.botId !== botId) return
    ptyManager.detach(tabId)
    orchestrator.btw.stopTab(tabId)
    await hostStore.deleteSession(host, botId, tabId)
    if (tab.projectId) {
      const execHost = await ctx.resolveProjectExecHost(tab.projectId)
      await orchestrator.snapshots.remove({ storageHostId: host.id, execHost, botId, projectId: tab.projectId, tabId })
        .catch(() => console.warn('无法清理会话历史快照'))
    }
  })

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_LOAD_OLDER_MESSAGES,
    async (_ev, input: Parameters<HostStore['loadOlderMessages']>[1]) => {
      return hostStore.loadOlderMessages(getStorageHost(), input)
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_UPDATE_PANE,
    async (_ev, botId: string, pane: BotPaneState) => {
      return hostStore.updatePaneState(getStorageHost(), botId, pane)
    },
  )

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_SEND_MESSAGE, async (_ev, input: SendMessageInput) => {
    const host = getStorageHost()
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
        planMode: input.planMode,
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
        planMode: input.planMode,
      })
      return { userMessage, assistantMessages, sessionKeys }
    }
    return { userMessage, assistantMessages: [], sessionKeys: {} }
  })

  const pendingGroupRetries = new Set<string>()
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_RETRY_GROUP_BOT, async (_ev, input: { userMessageId: string; botId: string }) => {
    const host = getStorageHost()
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
        host,
        groupId: group.id,
        groupName: group.name,
        triggerText: original.text,
        routes: [route],
        attachments: original.attachments,
        sourceMessageId: original.id,
        planMode: original.planMode,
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
      const updated = await hostStore.resolveApproval(getStorageHost(), input.messageId, resolution)
      await orchestrator.replyApproval(input.messageId, resolution)
      return updated
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_WRITE_DOC,
    async (_ev, botId: string, kind: 'soul' | 'memory', content: string) => {
      const host = getStorageHost()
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

  const remoteSkillsPullAt = new Map<string, number>()
  const remoteSkillsPullInFlight = new Set<string>()
  const REMOTE_SKILLS_SYNC_TTL_MS = 60_000

  function triggerBackgroundRemoteSkillsSync(host: HostConfig, botId: string, skillsDir: string): void {
    const syncKey = `${host.id}:${botId}`
    const now = Date.now()
    if (
      remoteSkillsPullInFlight.has(syncKey) ||
      now - (remoteSkillsPullAt.get(syncKey) ?? 0) < REMOTE_SKILLS_SYNC_TTL_MS
    ) {
      return
    }
    remoteSkillsPullInFlight.add(syncKey)
    void (async () => {
      try {
        const remoteHosts = await resolveBotRemoteHosts(host, botId)
        if (remoteHosts.length > 0) {
          await pullRemoteBotSkills(remoteHosts, botId, skillsDir)
        }
        remoteSkillsPullAt.set(syncKey, Date.now())
      } catch {
        // Non-fatal background sync
      } finally {
        remoteSkillsPullInFlight.delete(syncKey)
      }
    })()
  }

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_LIST_SKILLS,
    async (_ev, botId: string, opts?: { syncRemote?: boolean }) => {
      const host = getStorageHost()
      const skillsDir = fileStore.getBotSkillsDir(host.id, botId)
      const syncRemote = opts?.syncRemote !== false
      if (!syncRemote) {
        const skills = fileStore.listBotSkills(host.id, botId)
        triggerBackgroundRemoteSkillsSync(host, botId, skillsDir)
        return { skillsDir, skills }
      }
      const remoteHosts = await resolveBotRemoteHosts(host, botId)
      const remoteSkillsDir = await pullRemoteBotSkills(remoteHosts, botId, skillsDir)
      remoteSkillsPullAt.set(`${host.id}:${botId}`, Date.now())
      const skills = fileStore.listBotSkills(host.id, botId)
      return { skillsDir, remoteSkillsDir, skills }
    },
  )

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_REMOVE_SKILL, async (_ev, botId: string, skillPath: string) => {
    const host = getStorageHost()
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
    const host = getStorageHost()
    const skillsDir = fileStore.getBotSkillsDir(host.id, botId)
    await shell.openPath(skillsDir)
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_LIST_GLOBAL_SKILLS, async () => {
    const skillsDir = fileStore.getGlobalSkillsDir()
    const skills = fileStore.listGlobalSkills()
    return { skillsDir, skills }
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_IMPORT_GLOBAL_SKILL, async (_ev, sourcePath?: string) => {
    const skillsDir = fileStore.getGlobalSkillsDir()
    let chosenPath = sourcePath?.trim()
    if (!chosenPath) {
      const win = getMainWindow()
      const res = win
        ? await dialog.showOpenDialog(win, {
            title: '选择要导入的 Skill 目录（需包含 SKILL.md）',
            properties: ['openDirectory'],
          })
        : await dialog.showOpenDialog({
            title: '选择要导入的 Skill 目录（需包含 SKILL.md）',
            properties: ['openDirectory'],
          })
      if (res.canceled || !res.filePaths[0]) {
        return { skillsDir, skills: fileStore.listGlobalSkills(), canceled: true }
      }
      chosenPath = res.filePaths[0]
    }
    const imported = fileStore.importGlobalSkillFromPath(chosenPath)
    const skills = fileStore.listGlobalSkills()
    return { skillsDir, skills, imported }
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_REMOVE_GLOBAL_SKILL, async (_ev, skillPath: string) => {
    fileStore.removeGlobalSkill(skillPath)
    const skillsDir = fileStore.getGlobalSkillsDir()
    const skills = fileStore.listGlobalSkills()
    return { skillsDir, skills }
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_OPEN_GLOBAL_SKILLS_DIR, async () => {
    const skillsDir = fileStore.getGlobalSkillsDir()
    await shell.openPath(skillsDir)
  })

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_UPDATE_GLOBAL_SKILL_META,
    async (_ev, skillPath: string, patch: SkillMetaPatch) => {
      fileStore.updateGlobalSkillMeta(skillPath, patch)
      const skillsDir = fileStore.getGlobalSkillsDir()
      const skills = fileStore.listGlobalSkills()
      return { skillsDir, skills }
    },
  )

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_ENSURE_SKILL_CURATOR, async () => {
    const host = getStorageHost()
    return hostStore.ensureSkillCurator(host)
  })

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_INSTALL_GLOBAL_SKILL_TO_BOT,
    async (_ev, botId: string, globalSkillPath: string) => {
      const host = getStorageHost()
      fileStore.installGlobalSkillToBot(host.id, botId, globalSkillPath)
      const skillsDir = fileStore.getBotSkillsDir(host.id, botId)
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
          await sshPool.syncDirectory(remoteHost.id, skillsDir, remoteSkillsDir)
        } catch {
          // Non-fatal: will sync on next chat run if remote host is offline
        }
        await adapterRegistry.disposeBot(remoteHost.id, botId)
      }
      await adapterRegistry.disposeBot(host.id, botId)
      const skills = fileStore.listBotSkills(host.id, botId)
      return { skillsDir, remoteSkillsDir: remoteSkillsDirLabel, skills }
    },
  )

  // Projects & Bot Templates
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_CREATE_PROJECT, async (_ev, input: CreateProjectInput) => {
    const host = getStorageHost()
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
      return hostStore.updateProject(getStorageHost(), projectId, patch)
    },
  )

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_DELETE_PROJECT, async (_ev, projectId: string) => {
    return hostStore.deleteProject(getStorageHost(), projectId)
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_REORDER_PROJECTS, async (_ev, projectIds: string[]) => {
    return hostStore.reorderProjects(getStorageHost(), projectIds)
  })

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_TOGGLE_PROJECT_BOT,
    async (_ev, projectId: string, botId: string) => {
      return hostStore.toggleProjectBot(getStorageHost(), projectId, botId)
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_CLONE_TEMPLATE_BOT,
    async (_ev, projectId: string, templateBotId: string) => {
      const host = getStorageHost()
      const result = await hostStore.cloneTemplateBot(host, projectId, templateBotId)
      fileStore.watchHostBots(host.id, await hostStore.listBotIds(host))
      return result
    },
  )

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_SET_ACTIVE_PROJECT, async (_ev, projectId: string) => {
    return hostStore.setActiveProject(getStorageHost(), projectId)
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_WIKI_PAGES, (_ev, scope: 'bot' | 'project', id: string) => {
    return fileStore.listMemoryPages(getStorageHost().id, scope, id)
  })
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_WIKI_READ, (_ev, scope: 'bot' | 'project', id: string, name: string) => {
    return fileStore.readMemoryPage(getStorageHost().id, scope, id, name)
  })
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_WIKI_WRITE, (_ev, scope: 'bot' | 'project', id: string, name: string, content: string) => {
    fileStore.writeMemoryPage(getStorageHost().id, scope, id, name, content)
  })
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_WIKI_DELETE, (_ev, scope: 'bot' | 'project', id: string, name: string) => {
    fileStore.deleteMemoryPage(getStorageHost().id, scope, id, name)
  })

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_WRITE_PROJECT_MEMORY,
    async (_ev, projectId: string, content: string) => {
      const host = getStorageHost()
      fileStore.writeProjectMemory(host.id, projectId, content)
    },
  )

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_DELETE_ARTIFACT, async (_ev, artifactId: string) => {
    if (ctx.services.projectArtifacts) {
      await ctx.services.projectArtifacts.deleteItem('', artifactId)
      return
    }
    await hostStore.deleteArtifact(getStorageHost(), artifactId)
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
}
