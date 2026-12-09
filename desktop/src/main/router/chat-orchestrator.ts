import path from 'path'
import { resolveBotWorkingDir } from '../../shared/bot-cwd'
import type { AgentEvent, ScopedAgentEvent } from '../../shared/events'
import {
  applyApprovalResolution,
  buildApprovalCardFromEvent,
  isRejectOption,
} from '../../shared/interactions'
import {
  DEFAULT_PROJECT_ID,
  defaultTabId,
  directConvId,
  type ApprovalCard,
  type GroupHandoff,
  type HostConfig,
  type InteractionResolution,
  type Message,
  type MessageAttachment,
  type RoutePreview,
  type ToolCallItem,
} from '../../shared/types'
import type { AdapterRegistry } from '../adapters/registry'
import type { BotFileStore } from '../storage/file-store'
import type { HostStore } from '../storage/host-store'
import { buildBotRuntimeSystemPrompt } from './bot-runtime-prompt'
import { canWriteAssistantMemory, memoryWriteScope, type MemoryWriteScope } from './memory-write-scope'
import { resolveTargetHosts } from './host-mention'
import { formatHostHandlesPromptHint, type ProvisionedTurnHandles } from '../runtime/host-handle-manager'
import { resolveGroupRouteModel } from './group-route-model'
import { buildGroupToDirectHandoffPrompt } from './group-handoff-prompt'

interface ActiveRunTracker {
  host: HostConfig
  sessionKey: string
  engineId: string
  messageId: string
  text: string
  tools: ToolCallItem[]
  failed?: boolean
  abortedByUser?: boolean
  sessionReady?: boolean
  injectedHandoffScope?: string
  approval?: ApprovalCard
  cleanupHostHandles?: () => Promise<void>
}

interface DirectProgressItem {
  senderName: string
  time: string
  tabTitle?: string
  text: string
}

export function encodeExternalSessionId(
  engineId: string,
  hostId: string,
  rawId: string,
  routeKey?: string,
): string {
  const trimmed = rawId.trim()
  if (!trimmed) return ''
  const scopedEngine = routeKey?.trim() ? `${engineId}:${routeKey.trim()}` : engineId
  return `${scopedEngine}@${hostId}::${trimmed}`
}

export function decodeExternalSessionId(
  stored: string | undefined,
  engineId: string,
  host: HostConfig,
  routeKey?: string,
): string | undefined {
  const trimmed = stored?.trim()
  if (!trimmed) return undefined
  const scopedMatch = trimmed.match(/^([a-z0-9_-]+)(?::([a-z0-9_.-]+))?@([^:]+)::([\s\S]+)$/i)
  if (scopedMatch) {
    const [, savedEngine, savedRouteKey, savedHostId, rawId] = scopedMatch
    if (savedEngine !== engineId || savedHostId !== host.id) {
      return undefined
    }
    const expectedRoute = routeKey?.trim() || 'official'
    const actualRoute = savedRouteKey?.trim() || 'official'
    if (routeKey?.trim() && actualRoute !== expectedRoute) {
      return undefined
    }
    return rawId.trim() || undefined
  }
  // Legacy untagged session IDs from older versions: only reuse for default/official route
  if (routeKey?.trim() && routeKey.trim() !== 'official') {
    return undefined
  }
  const looksLikePath = /[\\/]/.test(trimmed) || trimmed.endsWith('.jsonl')
  if (engineId === 'pi') {
    if (!trimmed.endsWith('.jsonl')) return undefined
    if (host.kind === 'remote' && !trimmed.startsWith('/')) return undefined
    return trimmed
  }
  if (looksLikePath) return undefined
  return trimmed
}

const DIRECT_HANDOFF_MAX_MESSAGES = 16
const DIRECT_HANDOFF_MAX_MSG_CHARS = 1200
const DIRECT_HANDOFF_MAX_TOTAL_CHARS = 10_000
const DIRECT_HANDOFF_MAX_ATTACHMENTS = 6

interface NormalizedHandoffMessage {
  senderLabel: string
  time: string
  text: string
  attachments: MessageAttachment[]
}

function selectDirectHandoffWindow(
  priorMessages: Message[],
  botName: string,
): {
  selected: NormalizedHandoffMessage[]
  omittedCount: number
  recentAttachments: MessageAttachment[]
} {
  const normalized: NormalizedHandoffMessage[] = priorMessages
    .map((m) => ({
      senderLabel: m.sender === 'me' ? '用户' : botName,
      time: m.time,
      text: m.text.trim(),
      attachments: (m.attachments ?? []).filter((a) => Boolean(a.path || a.remotePath)),
    }))
    .filter((m) => m.text.length > 0 || m.attachments.length > 0)

  if (!normalized.length) {
    return { selected: [], omittedCount: 0, recentAttachments: [] }
  }

  const recentWindow = normalized.slice(-DIRECT_HANDOFF_MAX_MESSAGES)
  const selected: NormalizedHandoffMessage[] = []
  let totalChars = 0

  for (let i = recentWindow.length - 1; i >= 0; i--) {
    const item = recentWindow[i]
    const clippedLen = Math.min(item.text.length, DIRECT_HANDOFF_MAX_MSG_CHARS)
    const approxLen = clippedLen + item.attachments.length * 80 + 32
    if (selected.length > 0 && totalChars + approxLen > DIRECT_HANDOFF_MAX_TOTAL_CHARS) {
      break
    }
    selected.push(item)
    totalChars += approxLen
  }

  selected.reverse()
  const omittedCount = normalized.length - selected.length

  // Pick the most recent attachments from the selected window (capped, chronological order)
  const recentAttachmentsReversed: MessageAttachment[] = []
  const seenAttKeys = new Set<string>()
  for (let i = selected.length - 1; i >= 0 && recentAttachmentsReversed.length < DIRECT_HANDOFF_MAX_ATTACHMENTS; i--) {
    const atts = selected[i].attachments
    for (let j = atts.length - 1; j >= 0 && recentAttachmentsReversed.length < DIRECT_HANDOFF_MAX_ATTACHMENTS; j--) {
      const att = atts[j]
      const key = att.id || att.path || att.remotePath || `${i}:${j}`
      if (seenAttKeys.has(key)) continue
      seenAttKeys.add(key)
      recentAttachmentsReversed.push(att)
    }
  }
  recentAttachmentsReversed.reverse()

  return { selected, omittedCount, recentAttachments: recentAttachmentsReversed }
}

function buildDirectAdapterHandoffPrompt(
  selected: NormalizedHandoffMessage[],
  omittedCount: number,
  userText: string,
  syncedByKey: Map<string, MessageAttachment>,
  isRemoteExec: boolean,
): string {
  if (!selected.length) return userText

  const selectedLines = selected.map((item) => {
    const clippedText =
      item.text.length > DIRECT_HANDOFF_MAX_MSG_CHARS
        ? `${item.text.slice(0, DIRECT_HANDOFF_MAX_MSG_CHARS)}…（已截断）`
        : item.text
    const attParts = item.attachments.map((raw) => {
      const key = raw.id || raw.path || raw.remotePath || ''
      const att = (key ? syncedByKey.get(key) : undefined) ?? raw
      const targetPath = isRemoteExec ? (att.remotePath || att.path) : att.path
      return `[${att.kind === 'image' ? '图片' : '文件'}] ${att.name} -> ${targetPath}`
    })
    const attSuffix = attParts.length > 0 ? `（附带文件，可直接读取：${attParts.join('；')}）` : ''
    const body = clippedText ? (attSuffix ? `${clippedText} ${attSuffix}` : clippedText) : attSuffix
    return `- [${item.senderLabel} · ${item.time}] ${body}`
  })

  const headerLines = [
    '[跨适配器上下文交接 · 仅首轮提供]',
    '该聊天标签页刚刚切换到了当前适配器，以下是切换前本聊天的最近历史记录（含历史附带的图片/文件路径，按需可直接读取）。请自然承接上下文继续回答用户当前消息，无需复述或解释此次交接：',
  ]
  if (omittedCount > 0) {
    headerLines.push(`（更早的 ${omittedCount} 条消息已省略）`)
  }
  return `${headerLines.join('\n')}\n${selectedLines.join('\n')}\n\n[用户当前消息]\n${userText}`
}

function formatGroupHandoffPrompt(
  groupName: string,
  route: RoutePreview,
  triggerText: string,
  recentDirectProgress?: DirectProgressItem[],
): string {
  const lines: string[] = [
    `[群聊协作交接信封 · ${groupName}]`,
    '你在群聊中被 @ 提及，请结合以下前情、上游产物以及你刚刚在私聊中的最新进展完成任务，并给出简洁清晰的群内结论：',
  ]
  if (recentDirectProgress?.length) {
    lines.push('\n## 你刚刚在私聊中的最新进展（仅你可见，供接续参考）')
    for (const item of recentDirectProgress) {
      const tabLabel = item.tabTitle ? ` · ${item.tabTitle}` : ''
      lines.push(`- [${item.senderName}${tabLabel} · ${item.time}] ${item.text}`)
    }
  }
  if (route.artifacts?.length) {
    lines.push('\n## 上游产物引用（请按需直接读取文件或查看 Git diff）')
    for (const art of route.artifacts) {
      lines.push(`- [${art.kind} · ${art.access}] ${art.title} -> ${art.ref}（${art.summary}）`)
    }
  }
  if (route.contextItems?.length) {
    lines.push('\n## 群聊前情记录')
    for (const item of route.contextItems) {
      lines.push(`- [${item.senderName}${item.role ? ` · ${item.role}` : ''} · ${item.time}] ${item.text}`)
    }
  }
  lines.push(`\n## 当前触发指令\n${triggerText}`)
  return lines.join('\n')
}

function appendAttachmentHint(
  text: string,
  attachments: MessageAttachment[] | undefined,
  engineId: string,
  isRemoteExec: boolean,
): string {
  if (!attachments?.length) return text
  const needsAllPaths = engineId === 'agy' || engineId === 'gemini' || isRemoteExec
  const listed = needsAllPaths ? attachments : attachments.filter((a) => a.kind !== 'image')
  if (!listed.length) return text
  const lines = [
    text.trim() ? `${text.trim()}\n` : '',
    '[用户附加文件（可直接读取）]',
    ...listed.map((a) => {
      const targetPath = isRemoteExec ? (a.remotePath || a.path) : a.path
      return `- [${a.kind === 'image' ? '图片' : '文件'}] ${a.name} -> ${targetPath}`
    }),
  ]
  return lines.filter(Boolean).join('\n')
}

export class ChatOrchestrator {
  private readonly hostStore: HostStore
  private readonly fileStore: BotFileStore
  private readonly registry: AdapterRegistry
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

  constructor(deps: {
    hostStore: HostStore
    fileStore: BotFileStore
    registry: AdapterRegistry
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
    const execHost = this.resolveHost(project?.hostId)
    const resolvedCwd = resolveBotWorkingDir({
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
    const externalSessionId = decodeExternalSessionId(tab?.externalSessionId, engineId, execHost, routeKey)
    const engineHostScope = routeKey ? `${engineId}:${routeKey}@${execHost.id}` : `${engineId}@${execHost.id}`

    let directHandoff: { priorMessages: Message[]; botName: string } | undefined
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
        directHandoff = { priorMessages, botName: bot.name }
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
    const memoryFilePath = await this.memoryPath(execHost, storageHost.id, 'bot', botId)
    const soulFilePath = isLocalExec ? path.join(botDir, 'SOUL.md') : undefined
    const projectMemoryFilePath = project?.kind === 'project'
      ? await this.memoryPath(execHost, storageHost.id, 'project', project.id)
      : undefined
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
    retry?: boolean
  }): Promise<{ assistantMessages: Message[]; sessionKeys: Record<string, string> }> {
    const { host: storageHost, groupId, groupName, triggerText, routes, attachments, targetHostIds, sourceMessageId, retry } = input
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

      // Bounded Context Handoff (Direct -> Group): pull the target Bot's latest direct progress in this project
      let recentDirectProgress: DirectProgressItem[] = []
      if (!retry) {
        const directCid = directConvId(effectiveProjectId ?? DEFAULT_PROJECT_ID, route.botId)
        const botDirectTabs = await this.hostStore.listBotDirectTabs(storageHost, route.botId)
        const groupHandoffTabIds = botDirectTabs
          .filter((tab) => tab.handoff?.sourceGroupId === groupId)
          .map((tab) => tab.id)
        const recentMsgs = await this.hostStore.getRecentDirectProgressMessages(
          storageHost,
          directCid,
          groupHandoffTabIds,
          4,
        )
        const tabById = new Map(botDirectTabs.map((t) => [t.id, t]))
        recentDirectProgress = recentMsgs.map((m) => {
          const tabObj = m.tabId ? tabById.get(m.tabId) : undefined
          const senderName = m.sender === 'me' ? '我' : (people[m.sender]?.name ?? bot.name)
          const compactText = m.text.replace(/\s+/g, ' ').trim().slice(0, 320)
          return {
            senderName,
            time: m.time,
            tabTitle: tabObj?.title,
            text: compactText,
          }
        })
      }

      this.launchTurn({
        storageHost,
        execHost,
        projectId: project?.kind === 'project' ? project.id : undefined,
        conversationId: groupId,
        botId: route.botId,
        assistantWriteScope,
        engineId,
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
        promptText: formatGroupHandoffPrompt(groupName, route, triggerText, recentDirectProgress),
        rawUserText: triggerText,
        targetHostIds,
        attachments,
        sessionDir,
        skillsDir,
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
    directHandoff?: { priorMessages: Message[]; botName: string }
    groupHandoff?: { handoff: GroupHandoff; botName: string }
    injectedHandoffScope?: string
    attachments?: MessageAttachment[]
    externalSessionId?: string
    sessionDir: string
    skillsDir?: string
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
      toolPolicy,
      guardExtensionPath,
      sessionKey,
      assistantMessage,
    } = params

    const tracker: ActiveRunTracker = {
      host: storageHost,
      sessionKey,
      engineId,
      messageId: assistantMessage.id,
      text: '',
      tools: [],
      injectedHandoffScope,
    }
    this.activeRuns.set(sessionKey, tracker)

    const onEvent = (event: AgentEvent) => {
      let emittedEvent = event
      switch (event.type) {
        case 'session_ready': {
          const encodedSessionId = encodeExternalSessionId(engineId, execHost.id, event.externalSessionId, routeKey)
          if (tabId && encodedSessionId) {
            tracker.sessionReady = true
            void this.hostStore.updateTabSessionId(storageHost, tabId, encodedSessionId)
          }
          if (encodedSessionId) {
            emittedEvent = { ...event, externalSessionId: encodedSessionId }
          }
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
        case 'error': {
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
          const isAborted = Boolean(tracker.abortedByUser || event.aborted)
          if (isAborted) event.aborted = true
          if (isAborted || !tracker.text.trim()) tracker.failed = true
          let finalText = tracker.text
          const canWriteMemory = (scope: MemoryWriteScope): boolean => canWriteAssistantMemory(botId, scope, assistantWriteScope)
          const wikiTag = /<bot_chat_wiki_page\s+scope="(bot|project)"\s+file="([a-z0-9-]+\.md|MEMORY\.md)">([\s\S]*?)<\/bot_chat_wiki_page>/gi
          finalText = finalText.replace(wikiTag, (tag, scope: string, file: string, body: string) => {
            if (!canWriteMemory(scope as MemoryWriteScope) || (scope === 'project' && !projectId)) {
              return '\n\n> ⚠️ 记忆页面未保存：本轮不允许写入该记忆范围。\n'
            }
            try {
              this.fileStore.writeMemoryPage(storageHost.id, scope as 'bot' | 'project', scope === 'bot' ? botId : projectId!, file, body.trim())
              if (file === 'MEMORY.md') {
                if (scope === 'bot') this.onBotDocSynced?.({ hostId: storageHost.id, botId, kind: 'memory', content: body.trim() })
                else this.onProjectMemorySynced?.({ hostId: storageHost.id, projectId: projectId!, content: body.trim() })
              }
              return '\n\n> ✅ 已更新记忆页面 ' + file + '\n'
            } catch {
              return '\n\n> ⚠️ 记忆页面保存失败：' + file + '\n'
            }
          })
          const botSoulMatch = finalText.match(/<bot_chat_soul>([\s\S]*?)<\/bot_chat_soul>/i)
          if (botSoulMatch) {
            const soulContent = botSoulMatch[1].trim()
            if (soulContent) {
              this.fileStore.writeDoc(storageHost.id, botId, 'soul', soulContent)
              this.onBotDocSynced?.({ hostId: storageHost.id, botId, kind: 'soul', content: soulContent })
            }
            finalText = finalText.replace(botSoulMatch[0], '\n\n> ✅ 已自动同步更新角色设定（SOUL.md）\n').trim()
          }
          const projMemMatch = finalText.match(/<bot_chat_project_memory>([\s\S]*?)<\/bot_chat_project_memory>/i)
          if (projMemMatch) {
            if (!canWriteMemory('project') || !projectId) {
              finalText = finalText.replace(projMemMatch[0], '\n\n> ⚠️ 项目记忆未保存：本轮不允许写入项目记忆。\n').trim()
            } else {
              const memContent = projMemMatch[1].trim()
              if (memContent) {
                this.fileStore.writeLegacyMemory(storageHost.id, 'project', projectId, memContent)
                this.onProjectMemorySynced?.({ hostId: storageHost.id, projectId, content: this.fileStore.readProjectMemory(storageHost.id, projectId) })
              }
              finalText = finalText.replace(projMemMatch[0], '\n\n> ✅ 已自动同步更新「项目共享记忆」\n').trim()
            }
          }
          const botMemMatch = finalText.match(/<bot_chat_memory>([\s\S]*?)<\/bot_chat_memory>/i)
          if (botMemMatch) {
            if (!canWriteMemory('bot')) {
              finalText = finalText.replace(botMemMatch[0], '\n\n> ⚠️ 个人记忆未保存：本轮不允许写入个人记忆。\n').trim()
            } else {
              const memContent = botMemMatch[1].trim()
              if (memContent) {
                this.fileStore.writeLegacyMemory(storageHost.id, 'bot', botId, memContent)
                this.onBotDocSynced?.({ hostId: storageHost.id, botId, kind: 'memory', content: this.fileStore.readDoc(storageHost.id, botId, 'memory') })
              }
              finalText = finalText.replace(botMemMatch[0], '\n\n> ✅ 已自动同步更新个人长期记忆\n').trim()
            }
          }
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
          this.activeRuns.delete(sessionKey)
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
      }
      let effectiveAttachments = attachments
      if (execHost.kind === 'remote' && attachments?.length && this.uploadRemoteAttachments) {
        effectiveAttachments = await this.uploadRemoteAttachments(execHost.id, attachments)
      }

      let basePromptText = promptText
      let mergedAttachments = effectiveAttachments
      if (directHandoff) {
        const { selected, omittedCount, recentAttachments } = selectDirectHandoffWindow(
          directHandoff.priorMessages,
          directHandoff.botName,
        )
        let syncedHandoffAttachments = recentAttachments
        if (execHost.kind === 'remote' && recentAttachments.length && this.uploadRemoteAttachments) {
          syncedHandoffAttachments = await this.uploadRemoteAttachments(execHost.id, recentAttachments)
        }
        const syncedByKey = new Map<string, MessageAttachment>()
        for (const att of syncedHandoffAttachments) {
          const key = att.id || att.path || att.remotePath
          if (key) syncedByKey.set(key, att)
        }
        basePromptText = buildDirectAdapterHandoffPrompt(
          selected,
          omittedCount,
          promptText,
          syncedByKey,
          execHost.kind === 'remote',
        )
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

      await adapter.sendMessage(
        {
          sessionKey,
          host: execHost,
          botId,
          cwd,
          model,
          thinkingLevel,
          systemPrompt,
          wikiIndexPaths,
          promptText: finalPromptText,
          attachments: mergedAttachments,
          externalSessionId,
          sessionDir,
          skillsDir,
          toolPolicy,
          guardExtensionPath,
        },
        onEvent,
      )
    })().catch((err) => {
      const msg = err instanceof Error ? err.message : String(err)
      onEvent({ type: 'error', message: msg })
      onEvent({ type: 'turn_end', runId: 'dispatch-error', aborted: true })
    })
  }

  isGroupRouteActive(hostId: string, groupId: string, botId: string): boolean {
    return this.activeRuns.has(`${hostId}:group:${groupId}:${botId}`)
  }

  async abort(sessionKey: string): Promise<void> {
    const tracker = this.activeRuns.get(sessionKey)
    if (!tracker) return
    tracker.abortedByUser = true
    const adapter = this.registry.get(tracker.engineId)
    if (adapter) {
      await adapter.abort(sessionKey)
    }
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
