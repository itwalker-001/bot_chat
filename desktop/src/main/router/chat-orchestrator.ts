import path from 'path'
import { resolveBotWorkingDir } from '../../shared/bot-cwd'
import { buildContextSessionScope, formatTokenCount } from '../../shared/context-usage'
import type { AgentEvent, ScopedAgentEvent } from '../../shared/events'
import {
  applyApprovalResolution,
  buildApprovalCardFromEvent,
  isRejectOption,
} from '../../shared/interactions'
import {
  DEFAULT_AUTO_COMPACT_CONFIG,
  SKILL_CURATOR_BOT_ID,
  defaultTabId,
  type ApprovalCard,
  type AutoCompactConfig,
  type GroupHandoff,
  type HostConfig,
  type InteractionResolution,
  type Message,
  type MessageAttachment,
  type RoutePreview,
  type SessionContextUsage,
  type ToolCallItem,
} from '../../shared/types'
import type { AdapterRegistry } from '../adapters/registry'
import type { BotFileStore } from '../storage/file-store'
import type { HostStore } from '../storage/host-store'
import { buildBotRuntimeSystemPrompt } from './bot-runtime-prompt'
import { decodeExternalSessionId, encodeExternalSessionId } from './external-session'
import { memoryWriteScope, type MemoryWriteScope } from './memory-write-scope'
import { applyBotMemoryProtocolTags } from './memory-protocol'
import {
  appendAttachmentHint,
  formatGroupHandoffPrompt,
} from './prompt-assembly'
import { resolveTargetHosts } from './host-mention'
import {
  formatSkillMentionPromptHint,
  resolveMentionedSkills,
  type InstalledBotSkill,
} from './skill-mention'
import { formatHostHandlesPromptHint, type ProvisionedTurnHandles } from '../runtime/host-handle-manager'
import { resolveGroupRouteModel } from './group-route-model'
import { buildGroupToDirectHandoffPrompt } from './group-handoff-prompt'
import { ContextSnapshotService } from './context-snapshot'
import { BtwRunner } from './btw'
import type { SshPool } from '../runtime/ssh-pool'

export { decodeExternalSessionId, encodeExternalSessionId }

interface DirectHandoff {
  priorMessages: Message[]
  botName: string
  directoryChanged: boolean
  projectId: string
}

interface ActiveRunTracker {
  host: HostConfig
  sessionKey: string
  messageId: string
  text: string
  tools: ToolCallItem[]
  failed?: boolean
  sessionReady?: boolean
  injectedHandoffScope?: string
  approval?: ApprovalCard
  cleanupHostHandles?: () => Promise<void>
  abortController: AbortController
  stopAdapter?: () => Promise<void>
  forceEndTurn?: () => void
  /** turn_end 已处理；之后到达的游离事件（如 CLI 后台重试）一律丢弃 */
  ended?: boolean
}

export class ChatOrchestrator {
  private readonly hostStore: HostStore
  private readonly fileStore: BotFileStore
  private readonly registry: AdapterRegistry
  private readonly getAutoCompactConfig?: () => AutoCompactConfig
  private readonly emitScoped: (ev: ScopedAgentEvent) => void
  private readonly onProjectMemorySynced?: (ev: { hostId: string; projectId: string; content: string }) => void
  private readonly onBotDocSynced?: (ev: { hostId: string; botId: string; kind: 'soul' | 'memory'; content: string }) => void
  private readonly resolveHost: (hostId?: string) => HostConfig
  private readonly listHosts?: () => HostConfig[]
  private readonly provisionHostHandles?: (input: {
    execHost: HostConfig
    turnId: string
    targets: HostConfig[]
  }) => Promise<ProvisionedTurnHandles>
  private readonly ensureHostConnected?: (hostId: string) => Promise<void>
  private readonly uploadRemoteAttachments?: (
    execHostId: string,
    attachments: MessageAttachment[],
  ) => Promise<MessageAttachment[]>
  private readonly pullRemoteBotSkills?: (execHostId: string, storageHostId: string, botId: string) => Promise<void>
  private readonly syncRemoteWiki?: (execHostId: string, storageHostId: string, scope: 'bot' | 'project', id: string) => Promise<string>
  private readonly activeRuns = new Map<string, ActiveRunTracker>()
  private readonly pendingApprovals = new Map<
    string,
    { sessionKey: string; engineId: string; requestId: string; card: ApprovalCard }
  >()
  private readonly directHandoffInjected = new Map<string, string>()
  private readonly lastContextUsage = new Map<string, SessionContextUsage>()
  private readonly lastAutoCompacted = new Map<
    string,
    { scope: string; tokensAtCompact: number; tokensAfter?: number }
  >()
  readonly btw: BtwRunner
  readonly snapshots: ContextSnapshotService

  constructor(deps: {
    sshPool?: SshPool
    hostStore: HostStore
    fileStore: BotFileStore
    registry: AdapterRegistry
    getAutoCompactConfig?: () => AutoCompactConfig
    emitScoped: (ev: ScopedAgentEvent) => void
    onProjectMemorySynced?: (ev: { hostId: string; projectId: string; content: string }) => void
    onBotDocSynced?: (ev: { hostId: string; botId: string; kind: 'soul' | 'memory'; content: string }) => void
    resolveHost: (hostId?: string) => HostConfig
    listHosts?: () => HostConfig[]
    provisionHostHandles?: (input: {
      execHost: HostConfig
      turnId: string
      targets: HostConfig[]
    }) => Promise<ProvisionedTurnHandles>
    ensureHostConnected?: (hostId: string) => Promise<void>
    uploadRemoteAttachments?: (execHostId: string, attachments: MessageAttachment[]) => Promise<MessageAttachment[]>
    pullRemoteBotSkills?: (execHostId: string, storageHostId: string, botId: string) => Promise<void>
    syncRemoteWiki?: (execHostId: string, storageHostId: string, scope: 'bot' | 'project', id: string) => Promise<string>
  }) {
    this.hostStore = deps.hostStore
    this.fileStore = deps.fileStore
    this.registry = deps.registry
    this.getAutoCompactConfig = deps.getAutoCompactConfig
    this.emitScoped = deps.emitScoped
    this.onProjectMemorySynced = deps.onProjectMemorySynced
    this.onBotDocSynced = deps.onBotDocSynced
    this.resolveHost = deps.resolveHost
    this.listHosts = deps.listHosts
    this.provisionHostHandles = deps.provisionHostHandles
    this.ensureHostConnected = deps.ensureHostConnected
    this.uploadRemoteAttachments = deps.uploadRemoteAttachments
    this.pullRemoteBotSkills = deps.pullRemoteBotSkills
    this.syncRemoteWiki = deps.syncRemoteWiki
    this.snapshots = new ContextSnapshotService(deps.fileStore, deps.sshPool, deps.uploadRemoteAttachments)
    this.btw = new BtwRunner({ ...deps, snapshots: this.snapshots, progress: (key) => this.activeRuns.get(key) })
  }

  private async memoryPath(execHost: HostConfig, storageHostId: string, scope: 'bot' | 'project', id: string): Promise<string | undefined> {
    this.fileStore.listMemoryPages(storageHostId, scope, id)
    if (execHost.kind === 'local') {
      return path.join(this.fileStore.getMemoryDir(storageHostId, scope, id), 'MEMORY.md')
    }
    try {
      return await this.syncRemoteWiki?.(execHost.id, storageHostId, scope, id)
    } catch {
      return undefined
    }
  }

  async runDirectTurn(input: {
    host: HostConfig
    conversationId: string
    projectId?: string
    botId: string
    tabId: string
    userMessageId?: string
    userText: string
    attachments?: MessageAttachment[]
    targetHostIds?: string[]
  }): Promise<{ assistantMessage: Message; sessionKey: string }> {
    const { host: storageHost, conversationId, projectId, botId, tabId, userMessageId, userText, attachments, targetHostIds } = input
    const bot = await this.hostStore.getBot(storageHost, botId)
    if (!bot) throw new Error(`Bot not found: ${botId}`)

    const tab = await this.hostStore.getDirectTab(storageHost, tabId)
    const effectiveProjectId = projectId ?? tab?.projectId ?? (await this.hostStore.getActiveProjectId(storageHost))
    const project = await this.hostStore.getProject(storageHost, effectiveProjectId)
    const isSkillCurator = botId === SKILL_CURATOR_BOT_ID
    const execHost = isSkillCurator ? storageHost : this.resolveHost(project?.hostId)
    const resolvedCwd = isSkillCurator
      ? { cwd: this.fileStore.getGlobalSkillsDir(), hasBoundRoot: true, source: 'bot' as const }
      : resolveBotWorkingDir({
          tabCwd: tab?.cwd,
          botCwd: bot.cwd,
          projectRootPath: project?.rootPath,
        })
    const effectiveCwd = resolvedCwd.cwd
    const engineId = tab?.engine ?? bot.engine ?? 'pi'
    const effectiveModel = tab?.model !== undefined ? tab.model : bot.model
    const effectiveThinkingLevel = tab?.thinkingLevel !== undefined ? tab.thinkingLevel : bot.thinkingLevel
    const sessionKey = `${execHost.id}:${effectiveProjectId}:${tabId}`
    const routeKey = this.registry.get(engineId)?.getSessionRouteKey(execHost.id, effectiveModel) ?? ''
    const directoryChanged = Boolean(tab?.sessionCwd && tab.sessionCwd !== effectiveCwd)
    const externalSessionId = directoryChanged ? undefined : decodeExternalSessionId(tab?.externalSessionId, engineId, execHost, routeKey)
    const engineHostScope = JSON.stringify([engineId, routeKey, execHost.id, effectiveCwd])

    let directHandoff: DirectHandoff | undefined
    let groupHandoff: { handoff: GroupHandoff; botName: string } | undefined
    let injectedHandoffScope: string | undefined
    if (externalSessionId) {
      this.directHandoffInjected.set(tabId, engineHostScope)
    } else if (effectiveModel?.trim() && this.directHandoffInjected.get(tabId) !== engineHostScope) {
      if (tab?.handoff) {
        groupHandoff = { handoff: tab.handoff, botName: bot.name }
      }
      const defaultTid = defaultTabId(botId, effectiveProjectId)
      const tabMessages = await this.hostStore.getDirectTabMessages(storageHost, conversationId, tabId, defaultTid)
      const priorMessages = tabMessages.filter(
        (m) =>
          m.id !== userMessageId &&
          !m.streaming &&
          (m.text.trim().length > 0 || Boolean(m.attachments?.length)),
      )
      if (priorMessages.length > 0) {
        directHandoff = { priorMessages, botName: bot.name, directoryChanged, projectId: effectiveProjectId }
      }
      this.directHandoffInjected.set(tabId, engineHostScope)
      injectedHandoffScope = engineHostScope
    }

    const assistantMessage = await this.hostStore.insertAssistantMessage(storageHost, {
      conversationId,
      tabId,
      sender: botId,
      text: '',
    })

    const soul = this.fileStore.readDoc(storageHost.id, botId, 'soul')
    const botDir = this.fileStore.getBotDir(storageHost.id, botId)
    const sessionDir = path.join(botDir, 'sessions')
    const isLocalExec = execHost.kind === 'local'
    const skillsDir = this.fileStore.getBotSkillsDir(storageHost.id, botId)
    const promptSkillsDir = isLocalExec ? skillsDir : `~/.bot_chat_remote/bots/${botId}/skills`
    const installedSkills = this.fileStore.listBotSkills(storageHost.id, botId)
    const guardExtensionPath = this.fileStore.ensurePiGuardExtension()
    const [memoryFilePath, projectMemoryFilePath] = await Promise.all([
      this.memoryPath(execHost, storageHost.id, 'bot', botId),
      project?.kind === 'project'
        ? this.memoryPath(execHost, storageHost.id, 'project', project.id)
        : Promise.resolve(undefined),
    ])
    const soulFilePath = isLocalExec ? path.join(botDir, 'SOUL.md') : undefined
    const assistantWriteScope = memoryWriteScope(
      userText,
      project?.kind === 'project' && (!bot.id.startsWith('ga-') || project.id === bot.ownerProjectId) ? project.id : undefined,
    )

    this.launchTurn({
      storageHost,
      execHost,
      projectId: project?.kind === 'project' ? project.id : undefined,
      conversationId,
      tabId,
      botId,
      assistantWriteScope,
      engineId,
      routeKey,
      model: effectiveModel,
      thinkingLevel: effectiveThinkingLevel,
      cwd: effectiveCwd,
      systemPrompt: buildBotRuntimeSystemPrompt({
        bot,
        host: execHost,
        cwd: effectiveCwd,
        hasProjectRoot: resolvedCwd.hasBoundRoot,
        cwdSource: resolvedCwd.source,
        branch: tab?.branch,
        scene: 'direct',
        assistantWriteScope,
        projectName: project?.kind === 'project' ? project.name : undefined,
        projectMemoryFilePath: bot.id.startsWith('ga-') && project?.id !== bot.ownerProjectId
          ? undefined
          : projectMemoryFilePath,
        soul,
        memoryFilePath,
        soulFilePath,
        skillsDir: promptSkillsDir,
        installedSkills,
      }),
      wikiIndexPaths: [memoryFilePath, projectMemoryFilePath].filter((p): p is string => Boolean(p)),
      promptText: userText,
      rawUserText: userText,
      targetHostIds,
      directHandoff,
      groupHandoff,
      injectedHandoffScope,
      attachments,
      externalSessionId,
      sessionDir,
      skillsDir,
      promptSkillsDir,
      installedSkills,
      toolPolicy: bot.toolPolicy,
      guardExtensionPath,
      sessionKey,
      assistantMessage,
    })

    return { assistantMessage, sessionKey }
  }

  async runGroupRoutes(input: {
    host: HostConfig
    groupId: string
    groupName: string
    triggerText: string
    routes: RoutePreview[]
    attachments?: MessageAttachment[]
    targetHostIds?: string[]
    sourceMessageId?: string
  }): Promise<{ assistantMessages: Message[]; sessionKeys: Record<string, string> }> {
    const { host: storageHost, groupId, groupName, triggerText, routes, attachments, targetHostIds, sourceMessageId } = input
    const groupConv = await this.hostStore.getConversation(storageHost, groupId)
    const effectiveProjectId = groupConv?.projectId ?? (await this.hostStore.getActiveProjectId(storageHost))
    const project = await this.hostStore.getProject(storageHost, effectiveProjectId)
    const execHost = this.resolveHost(project?.hostId)
    const isLocalExec = execHost.kind === 'local'
    const projectMemoryFilePath = project?.kind === 'project'
      ? await this.memoryPath(execHost, storageHost.id, 'project', project.id)
      : undefined
    const neededPeopleIds = [
      ...(groupConv?.members ?? []),
      ...routes.map((r) => r.botId),
    ]
    const people = await this.hostStore.getPeopleByIds(storageHost, neededPeopleIds)
    const assistantMessages: Message[] = []
    const sessionKeys: Record<string, string> = {}

    for (const route of routes) {
      const bot = people[route.botId]
      if (!bot) continue
      // Group @ mentions only route to members; memory writes require a private chat target.
      const assistantWriteScope = undefined
      const groupModel = route.model && route.model !== '默认模型'
        ? { engine: route.engine, model: route.model, thinkingLevel: route.thinkingLevel }
        : resolveGroupRouteModel(bot)
      const engineId = groupModel.engine ?? 'pi'
      const routeKey = this.registry.get(engineId)?.getSessionRouteKey(execHost.id, groupModel.model) ?? ''
      const sessionKey = `${execHost.id}:group:${groupId}:${route.botId}`
      const assistantMessage = await this.hostStore.insertAssistantMessage(storageHost, {
        conversationId: groupId,
        sender: route.botId,
        text: '',
        sourceMessageId,
      })
      assistantMessages.push(assistantMessage)
      sessionKeys[route.botId] = sessionKey

      const soul = this.fileStore.readDoc(storageHost.id, route.botId, 'soul')
      const botDir = this.fileStore.getBotDir(storageHost.id, route.botId)
      const sessionDir = path.join(botDir, 'sessions')
      const skillsDir = this.fileStore.getBotSkillsDir(storageHost.id, route.botId)
      const promptSkillsDir = isLocalExec ? skillsDir : `~/.bot_chat_remote/bots/${route.botId}/skills`
      const installedSkills = this.fileStore.listBotSkills(storageHost.id, route.botId)
      const guardExtensionPath = this.fileStore.ensurePiGuardExtension()
      const memoryFilePath = await this.memoryPath(execHost, storageHost.id, 'bot', route.botId)
      const soulFilePath = isLocalExec ? path.join(botDir, 'SOUL.md') : undefined
      const groupArtifactsDir = isLocalExec ? this.fileStore.getGroupArtifactsDir(storageHost.id, groupId) : undefined
      const resolvedCwd = resolveBotWorkingDir({
        botCwd: bot.cwd,
        projectRootPath: project?.rootPath,
      })
      const effectiveCwd = resolvedCwd.cwd

      const groupMembers = (groupConv?.members ?? [])
        .filter((id) => id !== 'me' && Boolean(people[id]))
        .map((id) => ({ name: people[id].name, role: people[id].role }))

      this.launchTurn({
        storageHost,
        execHost,
        projectId: project?.kind === 'project' ? project.id : undefined,
        conversationId: groupId,
        botId: route.botId,
        assistantWriteScope,
        engineId,
        routeKey,
        model: groupModel.model,
        thinkingLevel: groupModel.thinkingLevel,
        cwd: effectiveCwd,
        systemPrompt: buildBotRuntimeSystemPrompt({
          bot,
          host: execHost,
          cwd: effectiveCwd,
          hasProjectRoot: resolvedCwd.hasBoundRoot,
          cwdSource: resolvedCwd.source,
          scene: 'group',
          assistantWriteScope,
          groupName,
          groupMembers,
          groupArtifactsDir,
          projectName: project?.kind === 'project' ? project.name : undefined,
          projectMemoryFilePath: bot.id.startsWith('ga-') && project?.id !== bot.ownerProjectId
            ? undefined
            : projectMemoryFilePath,
          soul,
          memoryFilePath,
          soulFilePath,
          skillsDir: promptSkillsDir,
          installedSkills,
        }),
        wikiIndexPaths: [memoryFilePath, projectMemoryFilePath].filter((p): p is string => Boolean(p)),
        promptText: formatGroupHandoffPrompt(groupName, route, triggerText),
        rawUserText: triggerText,
        targetHostIds,
        attachments,
        sessionDir,
        skillsDir,
        promptSkillsDir,
        installedSkills,
        toolPolicy: bot.toolPolicy,
        guardExtensionPath,
        sessionKey,
        assistantMessage,
      })
    }

    return { assistantMessages, sessionKeys }
  }

  private launchTurn(params: {
    storageHost: HostConfig
    execHost: HostConfig
    projectId?: string
    conversationId: string
    tabId?: string
    botId: string
    assistantWriteScope?: MemoryWriteScope
    engineId: string
    routeKey?: string
    model?: string
    thinkingLevel?: import('../../shared/types').ThinkingLevel
    cwd: string
    systemPrompt: string
    wikiIndexPaths?: string[]
    promptText: string
    rawUserText?: string
    targetHostIds?: string[]
    directHandoff?: DirectHandoff
    groupHandoff?: { handoff: GroupHandoff; botName: string }
    injectedHandoffScope?: string
    attachments?: MessageAttachment[]
    externalSessionId?: string
    sessionDir: string
    skillsDir?: string
    promptSkillsDir?: string
    installedSkills?: InstalledBotSkill[]
    toolPolicy?: import('../../shared/types').ToolPermissionPolicy
    guardExtensionPath?: string
    sessionKey: string
    assistantMessage: Message
  }): void {
    const {
      storageHost,
      execHost,
      projectId,
      conversationId,
      tabId,
      botId,
      assistantWriteScope,
      engineId,
      routeKey,
      model,
      thinkingLevel,
      cwd,
      systemPrompt,
      wikiIndexPaths,
      promptText,
      rawUserText,
      targetHostIds,
      directHandoff,
      groupHandoff,
      injectedHandoffScope,
      attachments,
      externalSessionId,
      sessionDir,
      skillsDir,
      promptSkillsDir,
      installedSkills,
      toolPolicy,
      guardExtensionPath,
      sessionKey,
      assistantMessage,
    } = params

    const tracker: ActiveRunTracker = {
      host: storageHost,
      sessionKey,
      messageId: assistantMessage.id,
      text: '',
      tools: [],
      injectedHandoffScope,
      abortController: new AbortController(),
    }
    this.activeRuns.set(sessionKey, tracker)
    const { signal } = tracker.abortController

    const onEvent = (event: AgentEvent) => {
      if (tracker.ended) return
      if (signal.aborted && event.type !== 'turn_end' && event.type !== 'interaction_cancelled') return
      if (event.type === 'turn_end') tracker.ended = true
      let emittedEvent = event
      switch (event.type) {
        case 'session_ready': {
          const encodedSessionId = encodeExternalSessionId(engineId, execHost.id, event.externalSessionId, routeKey)
          if (tabId && encodedSessionId) {
            tracker.sessionReady = true
            void this.hostStore.updateTabSessionId(storageHost, tabId, encodedSessionId, cwd)
          }
          if (encodedSessionId) {
            emittedEvent = { ...event, externalSessionId: encodedSessionId }
          }
          break
        }
        case 'context_usage': {
          this.lastContextUsage.set(sessionKey, event.usage)
          break
        }
        case 'text_delta':
          tracker.text += event.delta
          break
        case 'tool_start':
          tracker.tools.push({
            id: event.toolId,
            name: event.name,
            target: event.target,
            status: 'running',
            output: '',
          })
          break
        case 'tool_update': {
          const item = tracker.tools.find((t) => t.id === event.toolId)
          if (item) item.output = event.output
          break
        }
        case 'tool_end': {
          const item = tracker.tools.find((t) => t.id === event.toolId)
          if (item) {
            item.status = event.ok === false ? 'error' : 'done'
            item.output = event.output
          }
          break
        }
        case 'interaction_request': {
          const card = buildApprovalCardFromEvent(event, cwd)
          tracker.approval = card
          this.pendingApprovals.set(assistantMessage.id, {
            sessionKey,
            engineId,
            requestId: event.requestId,
            card,
          })
          void this.hostStore.updateAssistantMessage(storageHost, assistantMessage.id, {
            text: tracker.text,
            tools: tracker.tools,
            approval: card,
          })
          break
        }
        case 'interaction_cancelled': {
          const pending = this.pendingApprovals.get(assistantMessage.id)
          if (pending && pending.requestId === event.requestId) {
            this.pendingApprovals.delete(assistantMessage.id)
          }
          if (tracker.approval && tracker.approval.id === event.requestId && tracker.approval.status === 'pending') {
            tracker.approval = { ...tracker.approval, status: 'cancelled' }
            void this.hostStore.updateAssistantMessage(storageHost, assistantMessage.id, {
              text: tracker.text,
              tools: tracker.tools,
              approval: tracker.approval,
            })
          }
          break
        }
        case 'status_notice': {
          // 重试、截断等提示归入执行过程，不写进回复正文
          const noticeText = event.text.trim()
          if (!noticeText) break
          const lastNotice = tracker.tools[tracker.tools.length - 1]
          if (lastNotice?.status === 'notice' && lastNotice.target === noticeText) break
          const toolId = `notice-${tracker.tools.length + 1}-${Date.now()}`
          const target = noticeText.split('\n')[0].slice(0, 120)
          tracker.tools.push({ id: toolId, name: '提示', target, status: 'notice', output: noticeText })
          this.emitScoped({
            hostId: storageHost.id,
            conversationId,
            tabId,
            botId,
            messageId: assistantMessage.id,
            sessionKey,
            event: { type: 'tool_start', runId: event.runId ?? '', toolId, name: '提示', target },
          })
          emittedEvent = {
            type: 'tool_end',
            runId: event.runId ?? '',
            toolId,
            output: noticeText,
            ok: true,
            status: 'notice',
          }
          break
        }
        case 'error': {
          // 仅「取消 / 终止」类错误写入回复正文，其余错误记录为步骤，避免污染回复内容
          if (!/取消|终止|中断|退出|cancel|abort|terminat|interrupt/i.test(event.message)) {
            const toolId = `error-${tracker.tools.length + 1}-${Date.now()}`
            const target = event.message.split('\n')[0].slice(0, 120)
            tracker.tools.push({ id: toolId, name: '错误', target, status: 'error', output: event.message })
            this.emitScoped({
              hostId: storageHost.id,
              conversationId,
              tabId,
              botId,
              messageId: assistantMessage.id,
              sessionKey,
              event: { type: 'tool_start', runId: event.runId ?? '', toolId, name: '错误', target },
            })
            emittedEvent = { type: 'tool_end', runId: event.runId ?? '', toolId, output: event.message, ok: false }
            break
          }
          tracker.failed = true
          const formatted = `⚠️ ${event.message}`
          if (!tracker.text.trim()) {
            tracker.text = formatted
          } else if (!tracker.text.includes(event.message)) {
            tracker.text += `\n\n${formatted}`
          }
          break
        }
        case 'turn_end': {
          const isAborted = Boolean(signal.aborted || event.aborted)
          if (isAborted) event.aborted = true
          if (isAborted || !tracker.text.trim()) tracker.failed = true
          const finalText = applyBotMemoryProtocolTags(tracker.text, {
            storageHostId: storageHost.id,
            projectId,
            botId,
            assistantWriteScope,
            fileStore: this.fileStore,
            onBotDocSynced: this.onBotDocSynced,
            onProjectMemorySynced: this.onProjectMemorySynced,
          })
          this.pendingApprovals.delete(assistantMessage.id)
          if (tracker.approval && tracker.approval.status === 'pending') {
            tracker.approval = { ...tracker.approval, status: 'cancelled' }
          }
          event.failed = Boolean(tracker.failed)
          event.finalText =
            finalText.trim() ||
            (isAborted
              ? '已取消本次回复'
              : '⚠️ 模型未返回文本输出（请检查该 Bot 的模型配置、API 凭据或网络代理设置）')
          void this.hostStore.updateAssistantMessage(storageHost, assistantMessage.id, {
            text: event.finalText,
            failed: Boolean(tracker.failed),
            tools: tracker.tools.length ? tracker.tools : undefined,
            approval: tracker.approval,
          })
          if (execHost.kind === 'remote' && this.pullRemoteBotSkills) {
            void this.pullRemoteBotSkills(execHost.id, storageHost.id, botId).catch(() => {
              // Non-fatal: skills will still be pulled when opening/refreshing the Skills dialog
            })
          }
          if (tracker.cleanupHostHandles) {
            const cleanup = tracker.cleanupHostHandles
            tracker.cleanupHostHandles = undefined
            void cleanup().catch(() => {})
          }
          if (
            tabId &&
            tracker.failed &&
            !tracker.sessionReady &&
            tracker.injectedHandoffScope &&
            this.directHandoffInjected.get(tabId) === tracker.injectedHandoffScope
          ) {
            this.directHandoffInjected.delete(tabId)
          }
          if (this.activeRuns.get(sessionKey) === tracker) this.activeRuns.delete(sessionKey)
          break
        }
        default:
          break
      }

      this.emitScoped({
        hostId: storageHost.id,
        conversationId,
        tabId,
        botId,
        messageId: assistantMessage.id,
        sessionKey,
        event: emittedEvent,
      })
    }
    tracker.forceEndTurn = () => onEvent({ type: 'turn_end', runId: tracker.messageId, aborted: true })

    if (!model?.trim()) {
      onEvent({
        type: 'error',
        message: '当前 Bot 尚未选择模型，请先在对话输入框右下角选择适配器与模型后再试。',
      })
      onEvent({ type: 'turn_end', runId: 'missing-model', aborted: true })
      return
    }

    let adapter
    try {
      adapter = this.registry.require(engineId)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      onEvent({ type: 'error', message: msg })
      onEvent({ type: 'turn_end', runId: 'init-error', aborted: true })
      return
    }

    void (async () => {
      if (execHost.kind === 'remote' && this.ensureHostConnected) {
        await this.ensureHostConnected(execHost.id)
        if (signal.aborted) return
      }
      let effectiveAttachments = attachments
      if (execHost.kind === 'remote' && attachments?.length && this.uploadRemoteAttachments) {
        effectiveAttachments = await this.uploadRemoteAttachments(execHost.id, attachments)
        if (signal.aborted) return
      }

      let basePromptText = promptText
      let mergedAttachments = effectiveAttachments
      let historyPath: string | undefined
      if (directHandoff && tabId) {
        const context = await this.snapshots.prepare(
          { storageHostId: storageHost.id, execHost, botId, tabId, projectId: directHandoff.projectId },
          directHandoff.priorMessages, directHandoff.botName, promptText,
          { changedCwd: directHandoff.directoryChanged ? cwd : undefined },
        )
        if (signal.aborted) return
        basePromptText = context.promptText
        historyPath = context.historyPath
        const syncedHandoffAttachments = context.attachments
        if (syncedHandoffAttachments.length > 0) {
          const seen = new Set<string>()
          const combined: MessageAttachment[] = []
          for (const att of [...syncedHandoffAttachments, ...(effectiveAttachments ?? [])]) {
            const key = att.id || att.path || att.remotePath || ''
            if (key && seen.has(key)) continue
            if (key) seen.add(key)
            combined.push(att)
          }
          mergedAttachments = combined
        }
      }
      if (groupHandoff) {
        basePromptText = buildGroupToDirectHandoffPrompt(
          groupHandoff.handoff,
          groupHandoff.botName,
          basePromptText,
        )
      }

      let finalPromptText = appendAttachmentHint(
        basePromptText,
        effectiveAttachments,
        engineId,
        execHost.kind === 'remote',
      )

      const resolvedTargets = resolveTargetHosts({
        userText: rawUserText ?? promptText,
        targetHostIds,
        execHost,
        hosts: this.listHosts?.() ?? [],
      })
      if (
        resolvedTargets.remoteTargets.length > 0 ||
        resolvedTargets.selfTargets.length > 0 ||
        resolvedTargets.unreachableLocalTargets.length > 0
      ) {
        let provisionedHandles: ProvisionedTurnHandles | undefined
        if (resolvedTargets.remoteTargets.length > 0 && this.provisionHostHandles) {
          provisionedHandles = await this.provisionHostHandles({
            execHost,
            turnId: assistantMessage.id,
            targets: resolvedTargets.remoteTargets,
          })
          if (signal.aborted) {
            await provisionedHandles.cleanup()
            return
          }
          tracker.cleanupHostHandles = provisionedHandles.cleanup
        }
        const hostHint = formatHostHandlesPromptHint({
          handles: provisionedHandles?.handles ?? [],
          selfTargets: resolvedTargets.selfTargets,
          unreachableLocalTargets: resolvedTargets.unreachableLocalTargets,
        })
        if (hostHint) {
          finalPromptText = finalPromptText.trim() ? `${finalPromptText.trim()}\n\n${hostHint}` : hostHint
        }
      }

      const resolvedSkills = resolveMentionedSkills({
        userText: rawUserText ?? promptText,
        installedSkills: installedSkills ?? [],
        localSkillsDir: skillsDir ?? '',
        promptSkillsDir: promptSkillsDir ?? skillsDir ?? '',
      })
      const skillHint = formatSkillMentionPromptHint(
        resolvedSkills,
        promptSkillsDir ?? skillsDir ?? '',
      )
      if (skillHint) {
        finalPromptText = finalPromptText.trim() ? `${finalPromptText.trim()}\n\n${skillHint}` : skillHint
      }

      if (signal.aborted) return
      tracker.stopAdapter = () => adapter.abort(sessionKey)

      // Pre-send auto-compaction: if context usage reached threshold, compact before sending the next turn.
      const autoCompactCfg = this.getAutoCompactConfig?.() ?? DEFAULT_AUTO_COMPACT_CONFIG
      if (autoCompactCfg.enabled && adapter.canCompact()) {
        const currentScope = buildContextSessionScope({
          engine: engineId,
          routeKey: routeKey ?? '',
          hostId: execHost.id,
          cwd,
        })
        const usage = adapter.getSessionContextUsage(sessionKey) ?? this.lastContextUsage.get(sessionKey)
        const hasCompactableSession = adapter.hasAliveSession(sessionKey) || Boolean(externalSessionId)
        if (
          hasCompactableSession &&
          usage &&
          usage.sessionScope === currentScope &&
          typeof usage.contextWindow === 'number' &&
          usage.contextWindow > 0 &&
          usage.contextTokens > 0
        ) {
          const pct = (usage.contextTokens / usage.contextWindow) * 100
          const prevCompact = this.lastAutoCompacted.get(sessionKey)
          const alreadyCompactedAtOrAbove =
            prevCompact &&
            prevCompact.scope === currentScope &&
            usage.contextTokens <= (prevCompact.tokensAfter ?? prevCompact.tokensAtCompact)
          if (pct >= autoCompactCfg.thresholdPct && !alreadyCompactedAtOrAbove) {
            onEvent({
              type: 'status_notice',
              runId: assistantMessage.id,
              text: `上下文已达 ${Math.round(pct)}%（阈值 ${autoCompactCfg.thresholdPct}%），正在发送前自动压缩上下文…`,
            })
            try {
              const compactRes = await adapter.compactSession(
                {
                  sessionKey,
                  host: execHost,
                  botId,
                  cwd,
                  model,
                  routeKey,
                  thinkingLevel,
                  systemPrompt,
                  wikiIndexPaths,
                  externalSessionId,
                  sessionDir,
                  skillsDir,
                  toolPolicy,
                  guardExtensionPath,
                  signal,
                },
                (compactEvent) => {
                  if (compactEvent.type === 'context_usage') {
                    this.lastContextUsage.set(sessionKey, compactEvent.usage)
                    onEvent(compactEvent)
                  } else if (compactEvent.type === 'session_ready' && compactEvent.externalSessionId) {
                    const encoded = encodeExternalSessionId(engineId, execHost.id, compactEvent.externalSessionId, routeKey)
                    if (tabId && encoded) {
                      void this.hostStore.updateTabSessionId(storageHost, tabId, encoded, cwd).catch(() => {})
                    }
                  }
                },
              )
              if (signal.aborted) return
              const latestAfter =
                compactRes.tokensAfter ??
                adapter.getSessionContextUsage(sessionKey)?.contextTokens ??
                this.lastContextUsage.get(sessionKey)?.contextTokens
              this.lastAutoCompacted.set(sessionKey, {
                scope: currentScope,
                tokensAtCompact: usage.contextTokens,
                tokensAfter: compactRes.ok ? latestAfter : usage.contextTokens,
              })
              if (compactRes.ok) {
                const beforeTok = compactRes.tokensBefore ?? usage.contextTokens
                const summaryText =
                  beforeTok && latestAfter && latestAfter < beforeTok
                    ? `自动压缩完成（${formatTokenCount(beforeTok)} → ${formatTokenCount(latestAfter)} tokens），正在继续发送…`
                    : '自动压缩完成，正在继续发送…'
                onEvent({ type: 'status_notice', runId: assistantMessage.id, text: summaryText })
              } else {
                onEvent({
                  type: 'status_notice',
                  runId: assistantMessage.id,
                  text: `自动压缩未完成（${compactRes.message}），将继续发送当前消息`,
                })
              }
            } catch (compactErr) {
              if (signal.aborted) return
              this.lastAutoCompacted.set(sessionKey, {
                scope: currentScope,
                tokensAtCompact: usage.contextTokens,
                tokensAfter: usage.contextTokens,
              })
              const reason = compactErr instanceof Error ? compactErr.message : String(compactErr)
              onEvent({
                type: 'status_notice',
                runId: assistantMessage.id,
                text: `自动压缩异常（${reason}），将继续发送当前消息`,
              })
            }
          }
        }
      }

      if (signal.aborted) return
      await adapter.sendMessage(
        {
          sessionKey,
          host: execHost,
          botId,
          cwd,
          model,
          routeKey,
          thinkingLevel,
          systemPrompt,
          wikiIndexPaths,
          promptText: finalPromptText,
          historyPath,
          attachments: mergedAttachments,
          externalSessionId,
          sessionDir,
          skillsDir,
          toolPolicy,
          guardExtensionPath,
          signal,
        },
        onEvent,
      )
    })().catch((err) => {
      if (signal.aborted) return
      const msg = err instanceof Error ? err.message : String(err)
      onEvent({ type: 'error', message: msg })
      onEvent({ type: 'turn_end', runId: 'dispatch-error', aborted: true })
    })
  }

  isGroupRouteActive(hostId: string, groupId: string, botId: string): boolean {
    return this.activeRuns.has(`${hostId}:group:${groupId}:${botId}`)
  }

  async compactDirectSession(input: {
    host: HostConfig
    conversationId: string
    projectId?: string
    botId: string
    tabId: string
    customInstructions?: string
  }): Promise<{
    ok: boolean
    unsupported?: boolean
    message: string
    tokensBefore?: number
    tokensAfter?: number
  }> {
    const { host: storageHost, conversationId, projectId, botId, tabId, customInstructions } = input
    const bot = await this.hostStore.getBot(storageHost, botId)
    if (!bot) {
      return { ok: false, message: `未找到对应的 Bot (${botId})` }
    }
    const tab = await this.hostStore.getDirectTab(storageHost, tabId)
    const effectiveProjectId = projectId ?? tab?.projectId ?? (await this.hostStore.getActiveProjectId(storageHost))
    const project = await this.hostStore.getProject(storageHost, effectiveProjectId)
    const isSkillCurator = botId === SKILL_CURATOR_BOT_ID
    const execHost = isSkillCurator ? storageHost : this.resolveHost(project?.hostId)
    const resolvedCwd = isSkillCurator
      ? { cwd: this.fileStore.getGlobalSkillsDir(), hasBoundRoot: true, source: 'bot' as const }
      : resolveBotWorkingDir({
          tabCwd: tab?.cwd,
          botCwd: bot.cwd,
          projectRootPath: project?.rootPath,
        })
    const effectiveCwd = resolvedCwd.cwd
    const engineId = tab?.engine ?? bot.engine ?? 'pi'
    const effectiveModel = tab?.model !== undefined ? tab.model : bot.model
    const effectiveThinkingLevel = tab?.thinkingLevel !== undefined ? tab.thinkingLevel : bot.thinkingLevel
    const sessionKey = `${execHost.id}:${effectiveProjectId}:${tabId}`
    if (this.activeRuns.has(sessionKey)) {
      return { ok: false, message: '当前会话仍在处理任务，请等待完成后再压缩上下文' }
    }
    const adapter = this.registry.require(engineId)
    const routeKey = adapter.getSessionRouteKey(execHost.id, effectiveModel)
    const directoryChanged = Boolean(tab?.sessionCwd && tab.sessionCwd !== effectiveCwd)
    const externalSessionId = directoryChanged
      ? undefined
      : decodeExternalSessionId(tab?.externalSessionId, engineId, execHost, routeKey)

    if (execHost.kind === 'remote' && this.ensureHostConnected) {
      try {
        await this.ensureHostConnected(execHost.id)
      } catch (err) {
        return {
          ok: false,
          message: err instanceof Error ? err.message : String(err),
        }
      }
    }

    const botDir = this.fileStore.getBotDir(storageHost.id, botId)
    const sessionDir = path.join(botDir, 'sessions')
    const skillsDir = this.fileStore.getBotSkillsDir(storageHost.id, botId)
    const guardExtensionPath = this.fileStore.ensurePiGuardExtension()

    try {
      return await adapter.compactSession(
        {
          sessionKey,
          host: execHost,
          botId,
          cwd: effectiveCwd,
          model: effectiveModel,
          routeKey,
          thinkingLevel: effectiveThinkingLevel,
          externalSessionId,
          sessionDir,
          skillsDir,
          toolPolicy: bot.toolPolicy,
          guardExtensionPath,
          customInstructions,
        },
        (event) => {
          if (event.type === 'context_usage') {
            this.lastContextUsage.set(sessionKey, event.usage)
            this.emitScoped({
              hostId: storageHost.id,
              conversationId,
              tabId,
              botId,
              sessionKey,
              messageId: '',
              event,
            })
          } else if (event.type === 'session_ready' && event.externalSessionId) {
            const encoded = encodeExternalSessionId(engineId, execHost.id, event.externalSessionId, routeKey)
            if (encoded) {
              void this.hostStore.updateTabSessionId(storageHost, tabId, encoded, effectiveCwd).catch(() => {})
            }
          }
        },
      )
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      }
    }
  }

  async abort(sessionKey: string): Promise<void> {
    const tracker = this.activeRuns.get(sessionKey)
    if (!tracker || tracker.abortController.signal.aborted) return
    tracker.abortController.abort()
    await tracker.stopAdapter?.()
    tracker.forceEndTurn?.()
  }

  async replyApproval(
    messageId: string,
    decisionOrResolution: 'approved' | 'rejected' | InteractionResolution,
  ): Promise<void> {
    const pending = this.pendingApprovals.get(messageId)
    if (!pending) return
    this.pendingApprovals.delete(messageId)
    const resolution: InteractionResolution =
      typeof decisionOrResolution === 'string'
        ? { kind: 'option', optionId: decisionOrResolution === 'approved' ? 'allow' : 'deny' }
        : decisionOrResolution
    const tracker = this.activeRuns.get(pending.sessionKey)
    if (tracker && tracker.messageId === messageId && tracker.approval) {
      tracker.approval = applyApprovalResolution(tracker.approval, resolution)
    }
    const adapter = this.registry.get(pending.engineId)
    if (!adapter) return
    if (resolution.kind === 'cancelled') {
      await adapter.replyInteraction(pending.sessionKey, {
        requestId: pending.requestId,
        cancelled: true,
      })
      return
    }
    if (resolution.kind === 'answers') {
      await adapter.replyInteraction(pending.sessionKey, {
        requestId: pending.requestId,
        answers: resolution.answers,
      })
      return
    }
    const matched = pending.card.options?.find((opt) => opt.id === resolution.optionId)
    const rejected = isRejectOption(matched, resolution.optionId)
    await adapter.replyInteraction(pending.sessionKey, {
      requestId: pending.requestId,
      optionId: resolution.optionId,
      confirmed: !rejected,
    })
  }
}
