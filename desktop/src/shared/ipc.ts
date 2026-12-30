import type {
  AdapterDiagnosticsSnapshot,
  AdapterSessionLogsResult,
} from './adapter-diagnostics'
import type {
  AppUpdateInstallResult,
  AppUpdateState,
} from './app-updater'
import type { AdapterHealth, ModelOption, ScopedAgentEvent } from './events'
import type {
  CliAdapterRelayConfig,
  CliAdapterRelayDraft,
  CliRelayEngine,
} from './cli-relay'
import type {
  EngineQuotaSnapshot,
  GitBranchInfo,
  GitBranchListResult,
  GitCheckoutResult,
} from './composer-status'
import type {
  CodeExplorerListRequest,
  CodeExplorerListResult,
  CodeExplorerReadRequest,
  CodeExplorerReadResult,
} from './code-explorer'
import type {
  GitActionResult,
  GitCommitDetailRequest,
  GitCommitDetailResult,
  GitDiscardItem,
  GitFileDiffRequest,
  GitFileDiffResult,
  GitLogRequest,
  GitLogResult,
  GitStatusSummary,
} from './git-changes'
import type {
  AddGitArtifactSourceInput,
  AddLinkedArtifactSourceInput,
  ArtifactBranchesResult,
  ArtifactItemActionResult,
  ArtifactSourceActionResult,
  ArtifactWebShareActionResult,
  ArtifactWebShareInfo,
  CreateArtifactFromFileInput,
  CreateArtifactFromMessageInput,
  CreateArtifactWebShareInput,
  ImportArtifactFilesInput,
  ListScopedArtifactsInput,
  OpenArtifactPreviewInput,
  OpenArtifactPreviewResult,
  OpenSingleArtifactPreviewInput,
  PrepareArtifactAttachmentInput,
  PrepareArtifactAttachmentResult,
  ProjectArtifactSourceWithEntries,
  RenameArtifactItemInput,
  UpdateArtifactShareInput,
} from './project-artifacts'
import type {
  ArtifactRef,
  AuthMethod,
  AutoCompactConfig,
  BotPaneState,
  ContextScope,
  Conversation,
  DirectTab,
  EngineId,
  GroupDraft,
  HostConfig,
  HostDbSnapshot,
  HostStatus,
  InteractionResolution,
  Message,
  MessageAttachment,
  MessageTargetHost,
  Person,
  Project,
  ProxyConfig,
} from './types'

export type PiRelayApi = 'openai-completions' | 'openai-responses' | 'anthropic-messages'
export interface PiRelayModel {
  id: string
  name?: string
  /** Optional per-model API protocol override; empty/undefined inherits relay.api. */
  api?: PiRelayApi | ''
  /** Optional per-model Base URL override; empty/undefined inherits relay.baseUrl. */
  baseUrl?: string
  /** Anthropic Messages compat: force adaptive thinking (required by Claude 4.6+ / 5.x). */
  forceAdaptiveThinking?: boolean
  contextWindow: string
  maxTokens: string
  reasoning: boolean
  imageInput?: boolean
}
export interface PiModelLookupResult {
  matchedId: string
  provider: string
  providerKey?: string
  name: string
  contextWindow: string
  maxTokens: string
  reasoning: boolean
  imageInput: boolean
}
export interface PiRelayKey { id: string; providerId?: string; label: string; models: PiRelayModel[] }
export interface PiExistingProvider {
  providerId: string
  name: string
  baseUrl: string
  api: string
  hasSecret: boolean
  models: PiRelayModel[]
}
export interface PiRelayEntry {
  id: string
  name: string
  baseUrl: string
  api: PiRelayApi
  keys: (PiRelayKey & { hasSecret: boolean })[]
}
export interface PiRelayEntryDraft {
  id: string
  name: string
  baseUrl: string
  api: PiRelayApi
  keys: (PiRelayKey & { secret: string; hasSecret?: boolean })[]
}
export interface PiRelayConfig {
  source?: 'botchat' | 'existing'
  relays: PiRelayEntry[]
  existingProviders?: PiExistingProvider[]
}
export interface PiRelayDraft {
  relays: PiRelayEntryDraft[]
  removedProviderIds?: string[]
}

export interface StorageInfo {
  dataDir: string
  defaultDataDir: string
  appVersion: string
}

export interface UpsertHostInput {
  id?: string
  name: string
  host: string
  port: string
  username: string
  authMethod: AuthMethod
  password?: string
  keyPath?: string
  passphrase?: string
  proxyJump?: string
  /** Omit to preserve the current value; pass an empty string to clear it. */
  agentProxyUrl?: string
  /** Omit to preserve the current bypass list; pass an empty string to inherit remotely. */
  remoteNoProxy?: string
  keepAliveSec?: string
}

export type HostProfilePatch = Partial<
  Pick<HostConfig, 'profileName' | 'profileInitials' | 'profileAvatarSeed' | 'profileLogo'>
>

export interface CreateBotInput {
  name: string
  role: string
  cwd?: string
  logo?: string
  avatarSeed?: string
  accessory?: Person['accessory']
  engine?: EngineId
  model?: string
  projectId?: string
}

export interface CreateGroupInput {
  name: string
  logo?: string
  members: string[]
  projectId?: string
}

export interface CreateProjectInput {
  name: string
  hostId?: string
  rootPath?: string
  logo?: string
  botIds: string[]
}

export interface UpdateProjectPatch {
  name?: string
  hostId?: string
  rootPath?: string
  logo?: string
}

export interface BtwInput {
  tabId: string
  requestId: string
  question: string
}

export interface BtwDelta {
  requestId: string
  tabId: string
  delta: string
}

export interface SendMessageInput {
  conversationId: string
  projectId?: string
  tabId?: string
  text: string
  scope?: ContextScope
  selectedMessageIds?: string[]
  pinnedArtifacts?: ArtifactRef[]
  attachments?: MessageAttachment[]
  targetHostIds?: string[]
  targetHosts?: MessageTargetHost[]
  /** When true, run the turn in read-only planning mode across all engines. */
  planMode?: boolean
}

export interface SaveAttachmentInput {
  name: string
  mimeType: string
  base64: string
}

export interface SessionHistoryItem {
  id: string
  botId: string
  projectId: string
  title: string
  firstUserPreview?: string
  kind: 'chat' | 'terminal'
  cwd?: string
  branch?: string
  archived: boolean
  messageCount: number
  lastMessagePreview?: string
  lastMessageTime?: string
  lastActiveAt: string
}

export interface RestoredSessionResult {
  tab: DirectTab
  messages: Message[]
  hasMore?: boolean
}

export interface LoadOlderMessagesInput {
  conversationId: string
  tabId?: string
  defaultTabId?: string
  beforeMessageId: string
  limit?: number
}

export interface LoadOlderMessagesResult {
  messages: Message[]
  hasMore: boolean
}

export interface BotDocChangedEvent {
  hostId: string
  botId: string
  kind: 'soul' | 'memory'
  content: string
}

export interface ProjectMemoryChangedEvent {
  hostId: string
  projectId: string
  content: string
}

export interface BotSkillInfo {
  name: string
  description: string
  path: string
  displayName?: string
  category?: string
  author?: string
  icon?: string
  color?: string
  sourceUrl?: string
  updatedAt?: number
}

export interface SkillMetaPatch {
  displayName?: string
  description?: string
  category?: string
  author?: string
  icon?: string
  color?: string
  sourceUrl?: string
}

export interface EnsureSkillCuratorResult {
  bot: Person
  conversation: Conversation
  tab: DirectTab
}

export interface BotSkillsResult {
  skillsDir: string
  remoteSkillsDir?: string
  skills: BotSkillInfo[]
}

export interface GlobalSkillsResult {
  skillsDir: string
  skills: BotSkillInfo[]
}

export interface ImportGlobalSkillResult extends GlobalSkillsResult {
  imported?: BotSkillInfo
  canceled?: boolean
}

export interface GitWorktreeEntry {
  path: string
  branch: string
  head: string
  isMain: boolean
  isManaged: boolean
}

export interface GitRepoInfo {
  isGitRepo: boolean
  repoRoot?: string
  currentBranch?: string
  worktrees: GitWorktreeEntry[]
  error?: string
}

export interface HostStatusChangedEvent {
  hostId: string
  status: HostStatus
  reason?: string
}

export interface RemoteDirEntry {
  name: string
  path: string
  isHidden: boolean
  isSymlink: boolean
  isGitRepo: boolean
}

export interface RemoteDirListResult {
  ok: boolean
  cwd: string
  homeDir: string
  parentDir: string | null
  isGitRepo: boolean
  entries: RemoteDirEntry[]
  error?: string
}

export interface RemoteCreateDirResult {
  ok: boolean
  path?: string
  error?: string
}

export type TerminalPasteResult =
  | { kind: 'image'; path: string; fileName: string }
  | { kind: 'text'; text: string }
  | { kind: 'empty' }
  | { kind: 'error'; error: string }

export interface FilePreviewInput {
  projectId: string
  href: string
  /** Absolute path of the document containing a relative link. */
  basePath?: string
  /** Optional project artifact source ID when previewing files from a mounted artifact source. */
  artifactSourceId?: string
  /** Optional single artifact ID when previewing a chat/shared artifact item. */
  artifactId?: string
}

export type FilePreviewResult =
  | { ok: true; path: string; content: string; markdown: boolean; line?: number; column?: number; previewUrl?: string; imageDataUrl?: string }
  | { ok: false; error: string }

export type FileDownloadResult =
  | { ok: true; savedPath: string; canceled?: false }
  | { ok: true; canceled: true }
  | { ok: false; error: string }

export interface CaptureWebviewInput {
  webContentsId: number
  rect?: { x: number; y: number; width: number; height: number }
  action: 'base64' | 'clipboard' | 'save'
  defaultFileName?: string
}

export type CaptureWebviewResult =
  | {
      ok: true
      width: number
      height: number
      base64?: string
      savedPath?: string
      canceled?: boolean
    }
  | { ok: false; error: string }

export const IPC_CHANNELS = {
  WINDOW_MINIMIZE: 'window:minimize',
  WINDOW_TOGGLE_MAXIMIZE: 'window:toggleMaximize',
  WINDOW_CLOSE: 'window:close',
  WINDOW_GET_STATE: 'window:getState',
  WINDOW_STATE_CHANGED: 'window:stateChanged',
  WINDOW_OPEN_EXTERNAL: 'window:openExternal',
  WINDOW_COPY_IMAGE: 'window:copyImage',
  WINDOW_COPY_MESSAGE: 'window:copyMessage',
  WINDOW_CAPTURE_WEBVIEW: 'window:captureWebview',

  STORAGE_GET_INFO: 'storage:getInfo',
  STORAGE_PICK_DIR: 'storage:pickDir',
  STORAGE_CHANGE_DIR: 'storage:changeDir',
  FILES_READ_PREVIEW: 'files:readPreview',
  FILES_DOWNLOAD: 'files:download',

  PROXY_GET: 'proxy:get',
  PROXY_SET: 'proxy:set',

  AUTO_COMPACT_GET: 'autoCompact:get',
  AUTO_COMPACT_SET: 'autoCompact:set',

  UPDATE_GET_STATE: 'update:getState',
  UPDATE_CHECK: 'update:check',
  UPDATE_DOWNLOAD: 'update:download',
  UPDATE_CANCEL_DOWNLOAD: 'update:cancelDownload',
  UPDATE_INSTALL: 'update:install',
  UPDATE_SKIP_VERSION: 'update:skipVersion',
  UPDATE_OPEN_DOWNLOADED_FOLDER: 'update:openDownloadedFolder',
  UPDATE_STATE_CHANGED: 'update:stateChanged',

  HOSTS_LIST: 'hosts:list',
  HOSTS_SWITCH: 'hosts:switch',
  HOSTS_UPSERT: 'hosts:upsert',
  HOSTS_REMOVE: 'hosts:remove',
  HOSTS_UPDATE_PROFILE: 'hosts:updateProfile',
  HOSTS_TEST_CONNECTION: 'hosts:testConnection',
  HOSTS_CONNECT: 'hosts:connect',
  HOSTS_DISCONNECT: 'hosts:disconnect',
  HOSTS_STATUS_CHANGED: 'hosts:statusChanged',
  HOSTS_BROWSE_DIR: 'hosts:browseDir',
  HOSTS_CREATE_DIR: 'hosts:createDir',
  HOSTS_PICK_KEY_FILE: 'hosts:pickKeyFile',
  PI_RELAY_GET: 'piRelay:get',
  PI_RELAY_APPLY: 'piRelay:apply',
  PI_RELAY_LOOKUP_MODEL: 'piRelay:lookupModel',
  PI_RELAY_REFRESH_MODELS_DEV: 'piRelay:refreshModelsDev',
  CLI_RELAY_GET: 'cliRelay:get',
  CLI_RELAY_SAVE: 'cliRelay:save',
  CLI_RELAY_FETCH_GEMINI_MODELS: 'cliRelay:fetchGeminiModels',

  WORKSPACE_LOAD: 'workspace:load',
  WORKSPACE_CREATE_BOT: 'workspace:createBot',
  WORKSPACE_UPDATE_BOT: 'workspace:updateBot',
  WORKSPACE_DELETE_BOT: 'workspace:deleteBot',
  WORKSPACE_CREATE_GROUP: 'workspace:createGroup',
  WORKSPACE_UPDATE_GROUP: 'workspace:updateGroup',
  WORKSPACE_DELETE_GROUP: 'workspace:deleteGroup',
  WORKSPACE_MARK_READ: 'workspace:markRead',
  WORKSPACE_UPSERT_TAB: 'workspace:upsertTab',
  WORKSPACE_REORDER_TABS: 'workspace:reorderTabs',
  WORKSPACE_CLOSE_TAB: 'workspace:closeTab',
  WORKSPACE_LIST_SESSION_HISTORY: 'workspace:listSessionHistory',
  WORKSPACE_RESTORE_SESSION: 'workspace:restoreSession',
  WORKSPACE_DELETE_SESSION: 'workspace:deleteSession',
  WORKSPACE_LOAD_OLDER_MESSAGES: 'workspace:loadOlderMessages',
  WORKSPACE_UPDATE_PANE: 'workspace:updatePane',
  WORKSPACE_SEND_MESSAGE: 'workspace:sendMessage',
  WORKSPACE_RETRY_GROUP_BOT: 'workspace:retryGroupBot',
  WORKSPACE_RESOLVE_APPROVAL: 'workspace:resolveApproval',
  WORKSPACE_WRITE_DOC: 'workspace:writeDoc',
  WORKSPACE_DOC_CHANGED: 'workspace:docChanged',
  WORKSPACE_LIST_SKILLS: 'workspace:listSkills',
  WORKSPACE_REMOVE_SKILL: 'workspace:removeSkill',
  WORKSPACE_OPEN_SKILLS_DIR: 'workspace:openSkillsDir',
  WORKSPACE_LIST_GLOBAL_SKILLS: 'workspace:listGlobalSkills',
  WORKSPACE_IMPORT_GLOBAL_SKILL: 'workspace:importGlobalSkill',
  WORKSPACE_REMOVE_GLOBAL_SKILL: 'workspace:removeGlobalSkill',
  WORKSPACE_OPEN_GLOBAL_SKILLS_DIR: 'workspace:openGlobalSkillsDir',
  WORKSPACE_INSTALL_GLOBAL_SKILL_TO_BOT: 'workspace:installGlobalSkillToBot',
  WORKSPACE_UPDATE_GLOBAL_SKILL_META: 'workspace:updateGlobalSkillMeta',
  WORKSPACE_ENSURE_SKILL_CURATOR: 'workspace:ensureSkillCurator',
  WORKSPACE_CREATE_PROJECT: 'workspace:createProject',
  WORKSPACE_UPDATE_PROJECT: 'workspace:updateProject',
  WORKSPACE_DELETE_PROJECT: 'workspace:deleteProject',
  WORKSPACE_REORDER_PROJECTS: 'workspace:reorderProjects',
  WORKSPACE_TOGGLE_PROJECT_BOT: 'workspace:toggleProjectBot',
  WORKSPACE_CLONE_TEMPLATE_BOT: 'workspace:cloneTemplateBot',
  WORKSPACE_SET_ACTIVE_PROJECT: 'workspace:setActiveProject',
  WORKSPACE_WIKI_PAGES: 'workspace:wikiPages',
  WORKSPACE_WIKI_READ: 'workspace:wikiRead',
  WORKSPACE_WIKI_WRITE: 'workspace:wikiWrite',
  WORKSPACE_WIKI_DELETE: 'workspace:wikiDelete',
  WORKSPACE_WRITE_PROJECT_MEMORY: 'workspace:writeProjectMemory',
  WORKSPACE_PROJECT_MEMORY_CHANGED: 'workspace:projectMemoryChanged',
  WORKSPACE_DELETE_ARTIFACT: 'workspace:deleteArtifact',
  WORKSPACE_PICK_ATTACHMENTS: 'workspace:pickAttachments',
  WORKSPACE_SAVE_ATTACHMENT: 'workspace:saveAttachment',

  GIT_INSPECT: 'git:inspect',
  GIT_CURRENT_BRANCH: 'git:currentBranch',
  GIT_LIST_BRANCHES: 'git:listBranches',
  GIT_CHECKOUT_BRANCH: 'git:checkoutBranch',
  GIT_CREATE_WORKTREE: 'git:createWorktree',
  GIT_REMOVE_WORKTREE: 'git:removeWorktree',
  GIT_STATUS_SUMMARY: 'git:statusSummary',
  GIT_FILE_DIFF: 'git:fileDiff',
  GIT_STAGE_FILES: 'git:stageFiles',
  GIT_UNSTAGE_FILES: 'git:unstageFiles',
  GIT_DISCARD_FILES: 'git:discardFiles',
  GIT_LOG: 'git:log',
  GIT_COMMIT_DETAIL: 'git:commitDetail',

  FS_LIST_DIR: 'fs:listDir',
  FS_READ_FILE: 'fs:readFile',

  ARTIFACTS_LIST: 'artifacts:list',
  ARTIFACTS_ADD_GIT: 'artifacts:addGit',
  ARTIFACTS_ADD_LINKED: 'artifacts:addLinked',
  ARTIFACTS_IMPORT_FILES: 'artifacts:importFiles',
  ARTIFACTS_SYNC: 'artifacts:sync',
  ARTIFACTS_LIST_BRANCHES: 'artifacts:listBranches',
  ARTIFACTS_SWITCH_BRANCH: 'artifacts:switchBranch',
  ARTIFACTS_REMOVE: 'artifacts:remove',
  ARTIFACTS_OPEN_PREVIEW: 'artifacts:openPreview',
  ARTIFACTS_OPEN_FOLDER: 'artifacts:openFolder',
  ARTIFACTS_LIST_ITEMS: 'artifacts:listItems',
  ARTIFACTS_CREATE_FROM_MESSAGE: 'artifacts:createFromMessage',
  ARTIFACTS_CREATE_FROM_FILE: 'artifacts:createFromFile',
  ARTIFACTS_UPDATE_SHARE: 'artifacts:updateShare',
  ARTIFACTS_RENAME_ITEM: 'artifacts:renameItem',
  ARTIFACTS_DELETE_ITEM: 'artifacts:deleteItem',
  ARTIFACTS_OPEN_ITEM_PREVIEW: 'artifacts:openItemPreview',
  ARTIFACTS_PREPARE_ATTACHMENT: 'artifacts:prepareAttachment',
  ARTIFACTS_WEB_SHARE_CREATE: 'artifacts:webShareCreate',
  ARTIFACTS_WEB_SHARE_LIST: 'artifacts:webShareList',
  ARTIFACTS_WEB_SHARE_REVOKE: 'artifacts:webShareRevoke',
  ARTIFACTS_WEB_SHARE_STOP_ALL: 'artifacts:webShareStopAll',

  CHAT_CHECK_HEALTH: 'chat:checkHealth',
  CHAT_LIST_MODELS: 'chat:listModels',
  CHAT_GET_QUOTA: 'chat:getQuota',
  CHAT_BTW: 'chat:btw',
  CHAT_BTW_DELTA: 'chat:btwDelta',
  CHAT_BTW_STOP: 'chat:btwStop',
  CHAT_COMPACT: 'chat:compact',
  CHAT_ABORT: 'chat:abort',
  CHAT_AGENT_EVENT: 'chat:agentEvent',

  DIAGNOSTICS_GET_SNAPSHOT: 'diagnostics:getSnapshot',
  DIAGNOSTICS_GET_SESSION_LOGS: 'diagnostics:getSessionLogs',
  DIAGNOSTICS_DISPOSE_SESSION: 'diagnostics:disposeSession',
  DIAGNOSTICS_DISPOSE_IDLE: 'diagnostics:disposeIdle',

  TERMINAL_ATTACH: 'terminal:attach',
  TERMINAL_WRITE: 'terminal:write',
  TERMINAL_RESIZE: 'terminal:resize',
  TERMINAL_DETACH: 'terminal:detach',
  TERMINAL_PASTE_CLIPBOARD: 'terminal:pasteClipboard',
  TERMINAL_DATA: 'terminal:data',
  TERMINAL_EXIT: 'terminal:exit',
} as const

export interface DesktopApi {
  window: {
    minimize(): Promise<void>
    toggleMaximize(): Promise<{ maximized: boolean }>
    close(): Promise<void>
    getState(): Promise<{ maximized: boolean; platform: string }>
    onStateChange(cb: (state: { maximized: boolean }) => void): () => void
    openExternal(url: string): Promise<void>
    copyImage(dataUrl: string): Promise<boolean>
    copyMessage(input: { text?: string; attachments?: MessageAttachment[] }): Promise<boolean>
    captureWebview(input: CaptureWebviewInput): Promise<CaptureWebviewResult>
  }
  storage: {
    getInfo(): Promise<StorageInfo>
    pickDirectory(): Promise<string | null>
    changeDataDir(input: {
      nextDir: string
      mode: 'move' | 'switch'
    }): Promise<{ ok: boolean; dataDir: string; error?: string }>
  }
  files: {
    readPreview(input: FilePreviewInput): Promise<FilePreviewResult>
    download(input: FilePreviewInput): Promise<FileDownloadResult>
    getPathForFile(file: File): string
  }
  proxy: {
    get(): Promise<ProxyConfig>
    set(config: ProxyConfig): Promise<ProxyConfig>
  }
  autoCompact: {
    get(): Promise<AutoCompactConfig>
    set(config: AutoCompactConfig): Promise<AutoCompactConfig>
  }
  update: {
    getState(): Promise<AppUpdateState>
    check(opts?: { manual?: boolean }): Promise<AppUpdateState>
    download(): Promise<AppUpdateState>
    cancelDownload(): Promise<AppUpdateState>
    install(): Promise<AppUpdateInstallResult>
    skipVersion(version?: string): Promise<AppUpdateState>
    openDownloadedFolder(): Promise<void>
    onStateChange(cb: (state: AppUpdateState) => void): () => void
  }
  hosts: {
    list(): Promise<{ hosts: HostConfig[]; activeHostId: string }>
    switch(hostId: string): Promise<{ hosts: HostConfig[]; activeHostId: string; snapshot: HostDbSnapshot }>
    upsert(input: UpsertHostInput): Promise<{ host: HostConfig; hosts: HostConfig[]; activeHostId: string; snapshot?: HostDbSnapshot }>
    testConnection(input: UpsertHostInput): Promise<{ ok: true } | { ok: false; error: string }>
    remove(hostId: string): Promise<{ hosts: HostConfig[]; activeHostId: string; snapshot: HostDbSnapshot }>
    updateProfile(hostId: string, patch: HostProfilePatch): Promise<{ host: HostConfig; hosts: HostConfig[] }>
    connect(hostId: string): Promise<{ status: HostStatus; error?: string }>
    disconnect(hostId: string): Promise<{ status: HostStatus }>
    onStatusChange(cb: (ev: HostStatusChangedEvent) => void): () => void
    browseDir(hostId: string, dirPath?: string): Promise<RemoteDirListResult>
    createDir(hostId: string, parentDir: string, name: string): Promise<RemoteCreateDirResult>
    pickKeyFile(currentPath?: string): Promise<string | null>
  }
  piRelay: {
    get(hostId: string): Promise<PiRelayConfig | null>
    apply(hostId: string, draft: PiRelayDraft, confirmed: boolean): Promise<{ backupPath: string | null }>
    lookupModel(modelId: string, opts?: { forceRefresh?: boolean }): Promise<PiModelLookupResult | null>
    refreshModelsDev(): Promise<{ count: number; fetchedAt: number }>
  }
  cliRelay: {
    get(hostId: string, engine: CliRelayEngine): Promise<CliAdapterRelayConfig>
    save(hostId: string, engine: CliRelayEngine, draft: CliAdapterRelayDraft): Promise<CliAdapterRelayConfig>
    fetchGeminiModels(input: {
      hostId: string
      engine: 'gemini' | 'agy'
      baseUrl: string
      secret?: string
      relayId?: string
    }): Promise<string[]>
  }
  workspace: {
    load(hostId: string): Promise<HostDbSnapshot>
    createBot(input: CreateBotInput): Promise<{ bot: Person; conversation: Conversation; defaultTab: DirectTab }>
    updateBot(botId: string, patch: Partial<Person>): Promise<Person>
    deleteBot(botId: string): Promise<void>
    createGroup(input: CreateGroupInput): Promise<{ group: Conversation; assistantBot: Person }>
    updateGroup(groupId: string, patch: GroupDraft): Promise<Conversation>
    deleteGroup(groupId: string): Promise<void>
    markRead(conversationId: string): Promise<void>
    upsertTab(tab: DirectTab): Promise<DirectTab>
    reorderTabs(projectId: string, botId: string, tabIds: string[]): Promise<void>
    closeTab(botId: string, tabId: string): Promise<void>
    listSessionHistory(input: { projectId: string; botId: string; query?: string }): Promise<SessionHistoryItem[]>
    restoreSession(botId: string, tabId: string): Promise<RestoredSessionResult | null>
    deleteSession(botId: string, tabId: string): Promise<void>
    loadOlderMessages(input: LoadOlderMessagesInput): Promise<LoadOlderMessagesResult>
    updatePaneState(botId: string, pane: BotPaneState): Promise<void>
    sendMessage(input: SendMessageInput): Promise<{ userMessage: Message; assistantMessages: Message[]; sessionKeys: Record<string, string> }>
    retryGroupBot(input: { userMessageId: string; botId: string }): Promise<{ assistantMessage: Message; sessionKey: string }>
    resolveApproval(input: {
      messageId: string
      decision?: 'approved' | 'rejected'
      resolution?: InteractionResolution
    }): Promise<Message | null>
    writeBotDoc(botId: string, kind: 'soul' | 'memory', content: string): Promise<void>
    onBotDocChanged(cb: (ev: BotDocChangedEvent) => void): () => void
    listBotSkills(botId: string, opts?: { syncRemote?: boolean }): Promise<BotSkillsResult>
    removeBotSkill(botId: string, skillPath: string): Promise<BotSkillsResult>
    openBotSkillsDir(botId: string): Promise<void>
    listGlobalSkills(): Promise<GlobalSkillsResult>
    importGlobalSkill(sourcePath?: string): Promise<ImportGlobalSkillResult>
    removeGlobalSkill(skillPath: string): Promise<GlobalSkillsResult>
    openGlobalSkillsDir(): Promise<void>
    installGlobalSkillToBot(botId: string, globalSkillPath: string): Promise<BotSkillsResult>
    updateGlobalSkillMeta(skillPath: string, patch: SkillMetaPatch): Promise<GlobalSkillsResult>
    ensureSkillCurator(): Promise<EnsureSkillCuratorResult>
    createProject(input: CreateProjectInput): Promise<{
      project: Project
      group?: Conversation
      assistantBot?: Person
      clonedBots: Person[]
      conversations: Conversation[]
      defaultTabs: DirectTab[]
      soul: Record<string, string>
      memory: Record<string, string>
    }>
    updateProject(projectId: string, patch: UpdateProjectPatch): Promise<Project>
    deleteProject(projectId: string): Promise<void>
    reorderProjects(projectIds: string[]): Promise<void>
    toggleProjectBot(projectId: string, botId: string): Promise<Project>
    cloneTemplateBot(
      projectId: string,
      templateBotId: string,
    ): Promise<{
      project: Project
      bot: Person
      conversation: Conversation
      defaultTab: DirectTab
      soul: string
      memory: string
    }>
    setActiveProject(projectId: string): Promise<void>
    listWikiPages(scope: 'bot' | 'project', id: string): Promise<string[]>
    readWikiPage(scope: 'bot' | 'project', id: string, name: string): Promise<string>
    writeWikiPage(scope: 'bot' | 'project', id: string, name: string, content: string): Promise<void>
    deleteWikiPage(scope: 'bot' | 'project', id: string, name: string): Promise<void>
    writeProjectMemory(projectId: string, content: string): Promise<void>
    onProjectMemoryChanged(cb: (ev: ProjectMemoryChangedEvent) => void): () => void
    deleteArtifact(artifactId: string): Promise<void>
    pickAttachments(): Promise<MessageAttachment[]>
    saveAttachment(input: SaveAttachmentInput): Promise<MessageAttachment>
  }
  git: {
    inspect(cwd: string, hostId?: string): Promise<GitRepoInfo>
    currentBranch(cwd: string, hostId?: string): Promise<GitBranchInfo>
    listBranches(cwd: string, hostId?: string): Promise<GitBranchListResult>
    checkoutBranch(input: {
      cwd: string
      branch: string
      hostId?: string
      isRemote?: boolean
      create?: boolean
    }): Promise<GitCheckoutResult>
    createWorktree(input: {
      repoCwd: string
      branchName: string
      baseRef?: string
      hostId?: string
    }): Promise<{ ok: boolean; worktreePath?: string; branch?: string; error?: string }>
    removeWorktree(input: {
      repoCwd: string
      worktreePath: string
      force?: boolean
      hostId?: string
    }): Promise<{ ok: boolean; error?: string }>
    statusSummary(cwd: string, hostId?: string): Promise<GitStatusSummary>
    fileDiff(input: GitFileDiffRequest): Promise<GitFileDiffResult>
    stageFiles(input: { cwd: string; paths: string[]; hostId?: string }): Promise<GitActionResult>
    unstageFiles(input: { cwd: string; paths: string[]; hostId?: string }): Promise<GitActionResult>
    discardFiles(input: { cwd: string; items: GitDiscardItem[]; hostId?: string }): Promise<GitActionResult>
    log(input: GitLogRequest): Promise<GitLogResult>
    commitDetail(input: GitCommitDetailRequest): Promise<GitCommitDetailResult>
  }
  fs: {
    listDir(input: CodeExplorerListRequest): Promise<CodeExplorerListResult>
    readFile(input: CodeExplorerReadRequest): Promise<CodeExplorerReadResult>
  }
  artifacts: {
    list(projectId: string): Promise<ProjectArtifactSourceWithEntries[]>
    addGit(input: AddGitArtifactSourceInput): Promise<ArtifactSourceActionResult>
    addLinked(input: AddLinkedArtifactSourceInput): Promise<ArtifactSourceActionResult>
    importFiles(input: ImportArtifactFilesInput): Promise<ArtifactSourceActionResult>
    sync(projectId: string, sourceId: string): Promise<ArtifactSourceActionResult>
    listBranches(projectId: string, sourceId: string): Promise<ArtifactBranchesResult>
    switchBranch(projectId: string, sourceId: string, branch: string): Promise<ArtifactSourceActionResult>
    remove(projectId: string, sourceId: string): Promise<{ ok: boolean; error?: string }>
    openPreview(input: OpenArtifactPreviewInput): Promise<OpenArtifactPreviewResult>
    openFolder(projectId: string, sourceId: string): Promise<{ ok: boolean; error?: string }>
    listItems(input: ListScopedArtifactsInput): Promise<ArtifactRef[]>
    createFromMessage(input: CreateArtifactFromMessageInput): Promise<ArtifactItemActionResult>
    createFromFile(input: CreateArtifactFromFileInput): Promise<ArtifactItemActionResult>
    updateShare(input: UpdateArtifactShareInput): Promise<ArtifactItemActionResult>
    renameItem(input: RenameArtifactItemInput): Promise<ArtifactItemActionResult>
    deleteItem(projectId: string, artifactId: string): Promise<{ ok: boolean; error?: string }>
    openItemPreview(input: OpenSingleArtifactPreviewInput): Promise<OpenArtifactPreviewResult>
    prepareAttachment(input: PrepareArtifactAttachmentInput): Promise<PrepareArtifactAttachmentResult>
    createWebShare(input: CreateArtifactWebShareInput): Promise<ArtifactWebShareActionResult>
    listWebShares(projectId?: string): Promise<ArtifactWebShareInfo[]>
    revokeWebShare(token: string): Promise<{ ok: boolean; error?: string }>
    stopAllWebShares(): Promise<{ ok: boolean }>
  }
  chat: {
    checkHealth(engine: EngineId, hostId?: string): Promise<AdapterHealth>
    listModels(engine: EngineId, hostId?: string): Promise<ModelOption[]>
    getQuota(input: { engine: EngineId; model?: string; force?: boolean; hostId?: string }): Promise<EngineQuotaSnapshot>
    compact(input: {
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
    }>
    abort(sessionKey: string): Promise<void>
    askBtw(input: BtwInput): Promise<{ text: string; stopped?: boolean }>
    stopBtw(requestId: string): Promise<void>
    onBtwDelta(cb: (ev: BtwDelta) => void): () => void
    onAgentEvent(cb: (ev: ScopedAgentEvent) => void): () => void
  }
  diagnostics: {
    getSnapshot(): Promise<AdapterDiagnosticsSnapshot>
    getSessionLogs(input: { sessionKey: string; closedAt?: number }): Promise<AdapterSessionLogsResult>
    disposeSession(sessionKey: string): Promise<{ disposed: boolean }>
    disposeIdle(hostId?: string): Promise<{ disposedCount: number }>
  }
  terminal: {
    attach(input: {
      botId: string
      tabId: string
      cwd?: string
      cols: number
      rows: number
    }): Promise<{ connected: boolean; cwd: string; error?: string }>
    write(input: { tabId: string; data: string }): void
    resize(input: { tabId: string; cols: number; rows: number }): void
    detach(input: { tabId: string }): Promise<void>
    pasteClipboard(input: { hostId?: string; tabId: string }): Promise<TerminalPasteResult>
    onData(cb: (ev: { tabId: string; data: string }) => void): () => void
    onExit(cb: (ev: { tabId: string; code: number | null }) => void): () => void
  }
}
