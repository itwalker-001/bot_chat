import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { AppUpdateState } from '../shared/app-updater'
import type { ScopedAgentEvent } from '../shared/events'
import {
  IPC_CHANNELS,
  type BotDocChangedEvent,
  type BtwDelta,
  type DesktopApi,
  type HostStatusChangedEvent,
  type ProjectMemoryChangedEvent,
} from '../shared/ipc'

const desktopApi: DesktopApi = {
  window: {
    minimize: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_MINIMIZE),
    toggleMaximize: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_TOGGLE_MAXIMIZE),
    close: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_CLOSE),
    getState: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_GET_STATE),
    onStateChange: (cb) => {
      const listener = (_: unknown, state: { maximized: boolean }) => cb(state)
      ipcRenderer.on(IPC_CHANNELS.WINDOW_STATE_CHANGED, listener)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.WINDOW_STATE_CHANGED, listener)
    },
    openExternal: (url) => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_OPEN_EXTERNAL, url),
    copyImage: (dataUrl) => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_COPY_IMAGE, dataUrl),
    copyMessage: (input) => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_COPY_MESSAGE, input),
    captureWebview: (input) => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_CAPTURE_WEBVIEW, input),
  },
  storage: {
    getInfo: () => ipcRenderer.invoke(IPC_CHANNELS.STORAGE_GET_INFO),
    pickDirectory: () => ipcRenderer.invoke(IPC_CHANNELS.STORAGE_PICK_DIR),
    changeDataDir: (input) => ipcRenderer.invoke(IPC_CHANNELS.STORAGE_CHANGE_DIR, input),
  },
  files: {
    readPreview: (input) => ipcRenderer.invoke(IPC_CHANNELS.FILES_READ_PREVIEW, input),
    download: (input) => ipcRenderer.invoke(IPC_CHANNELS.FILES_DOWNLOAD, input),
    getPathForFile: (file) => webUtils.getPathForFile(file),
  },
  proxy: {
    get: () => ipcRenderer.invoke(IPC_CHANNELS.PROXY_GET),
    set: (config) => ipcRenderer.invoke(IPC_CHANNELS.PROXY_SET, config),
  },
  autoCompact: {
    get: () => ipcRenderer.invoke(IPC_CHANNELS.AUTO_COMPACT_GET),
    set: (config) => ipcRenderer.invoke(IPC_CHANNELS.AUTO_COMPACT_SET, config),
  },
  update: {
    getState: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_GET_STATE),
    check: (opts) => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_CHECK, opts),
    download: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_DOWNLOAD),
    cancelDownload: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_CANCEL_DOWNLOAD),
    install: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_INSTALL),
    skipVersion: (version) => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_SKIP_VERSION, version),
    openDownloadedFolder: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_OPEN_DOWNLOADED_FOLDER),
    onStateChange: (cb) => {
      const listener = (_: unknown, state: AppUpdateState) => cb(state)
      ipcRenderer.on(IPC_CHANNELS.UPDATE_STATE_CHANGED, listener)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.UPDATE_STATE_CHANGED, listener)
    },
  },
  hosts: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.HOSTS_LIST),
    switch: (hostId) => ipcRenderer.invoke(IPC_CHANNELS.HOSTS_SWITCH, hostId),
    upsert: (input) => ipcRenderer.invoke(IPC_CHANNELS.HOSTS_UPSERT, input),
    remove: (hostId) => ipcRenderer.invoke(IPC_CHANNELS.HOSTS_REMOVE, hostId),
    updateProfile: (hostId, patch) => ipcRenderer.invoke(IPC_CHANNELS.HOSTS_UPDATE_PROFILE, hostId, patch),
    testConnection: (input) => ipcRenderer.invoke(IPC_CHANNELS.HOSTS_TEST_CONNECTION, input),
    connect: (hostId) => ipcRenderer.invoke(IPC_CHANNELS.HOSTS_CONNECT, hostId),
    disconnect: (hostId) => ipcRenderer.invoke(IPC_CHANNELS.HOSTS_DISCONNECT, hostId),
    onStatusChange: (cb) => {
      const listener = (_: unknown, ev: HostStatusChangedEvent) => cb(ev)
      ipcRenderer.on(IPC_CHANNELS.HOSTS_STATUS_CHANGED, listener)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.HOSTS_STATUS_CHANGED, listener)
    },
    browseDir: (hostId, dirPath) => ipcRenderer.invoke(IPC_CHANNELS.HOSTS_BROWSE_DIR, hostId, dirPath),
    createDir: (hostId, parentDir, name) =>
      ipcRenderer.invoke(IPC_CHANNELS.HOSTS_CREATE_DIR, hostId, parentDir, name),
    pickKeyFile: (currentPath) => ipcRenderer.invoke(IPC_CHANNELS.HOSTS_PICK_KEY_FILE, currentPath),
  },
  piRelay: {
    get: (hostId) => ipcRenderer.invoke(IPC_CHANNELS.PI_RELAY_GET, hostId),
    apply: (hostId, draft, confirmed) => ipcRenderer.invoke(IPC_CHANNELS.PI_RELAY_APPLY, hostId, draft, confirmed),
    lookupModel: (modelId, opts) => ipcRenderer.invoke(IPC_CHANNELS.PI_RELAY_LOOKUP_MODEL, modelId, opts),
    refreshModelsDev: () => ipcRenderer.invoke(IPC_CHANNELS.PI_RELAY_REFRESH_MODELS_DEV),
  },
  cliRelay: {
    get: (hostId, engine) => ipcRenderer.invoke(IPC_CHANNELS.CLI_RELAY_GET, hostId, engine),
    save: (hostId, engine, draft) => ipcRenderer.invoke(IPC_CHANNELS.CLI_RELAY_SAVE, hostId, engine, draft),
    fetchGeminiModels: (input) => ipcRenderer.invoke(IPC_CHANNELS.CLI_RELAY_FETCH_GEMINI_MODELS, input),
  },
  workspace: {
    load: (hostId) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_LOAD, hostId),
    createBot: (input) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_CREATE_BOT, input),
    updateBot: (botId, patch) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_UPDATE_BOT, botId, patch),
    deleteBot: (botId) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_DELETE_BOT, botId),
    createGroup: (input) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_CREATE_GROUP, input),
    updateGroup: (groupId, patch) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_UPDATE_GROUP, groupId, patch),
    deleteGroup: (groupId) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_DELETE_GROUP, groupId),
    markRead: (conversationId) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_MARK_READ, conversationId),
    upsertTab: (tab) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_UPSERT_TAB, tab),
    reorderTabs: (projectId, botId, tabIds) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_REORDER_TABS, projectId, botId, tabIds),
    closeTab: (botId, tabId) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_CLOSE_TAB, botId, tabId),
    listSessionHistory: (input) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_LIST_SESSION_HISTORY, input),
    restoreSession: (botId, tabId) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_RESTORE_SESSION, botId, tabId),
    deleteSession: (botId, tabId) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_DELETE_SESSION, botId, tabId),
    loadOlderMessages: (input) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_LOAD_OLDER_MESSAGES, input),
    updatePaneState: (botId, pane) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_UPDATE_PANE, botId, pane),
    sendMessage: (input) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_SEND_MESSAGE, input),
    retryGroupBot: (input) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_RETRY_GROUP_BOT, input),
    resolveApproval: (input) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_RESOLVE_APPROVAL, input),
    writeBotDoc: (botId, kind, content) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_WRITE_DOC, botId, kind, content),
    onBotDocChanged: (cb) => {
      const listener = (_: unknown, ev: BotDocChangedEvent) => cb(ev)
      ipcRenderer.on(IPC_CHANNELS.WORKSPACE_DOC_CHANGED, listener)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.WORKSPACE_DOC_CHANGED, listener)
    },
    listBotSkills: (botId, opts) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_LIST_SKILLS, botId, opts),
    removeBotSkill: (botId, skillPath) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_REMOVE_SKILL, botId, skillPath),
    openBotSkillsDir: (botId) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_OPEN_SKILLS_DIR, botId),
    listGlobalSkills: () => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_LIST_GLOBAL_SKILLS),
    importGlobalSkill: (sourcePath) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_IMPORT_GLOBAL_SKILL, sourcePath),
    removeGlobalSkill: (skillPath) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_REMOVE_GLOBAL_SKILL, skillPath),
    openGlobalSkillsDir: () => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_OPEN_GLOBAL_SKILLS_DIR),
    installGlobalSkillToBot: (botId, globalSkillPath) =>
      ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_INSTALL_GLOBAL_SKILL_TO_BOT, botId, globalSkillPath),
    updateGlobalSkillMeta: (skillPath, patch) =>
      ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_UPDATE_GLOBAL_SKILL_META, skillPath, patch),
    ensureSkillCurator: () => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_ENSURE_SKILL_CURATOR),
    createProject: (input) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_CREATE_PROJECT, input),
    updateProject: (projectId, patch) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_UPDATE_PROJECT, projectId, patch),
    deleteProject: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_DELETE_PROJECT, projectId),
    reorderProjects: (projectIds) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_REORDER_PROJECTS, projectIds),
    toggleProjectBot: (projectId, botId) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_TOGGLE_PROJECT_BOT, projectId, botId),
    cloneTemplateBot: (projectId, templateBotId) =>
      ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_CLONE_TEMPLATE_BOT, projectId, templateBotId),
    setActiveProject: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_SET_ACTIVE_PROJECT, projectId),
    listWikiPages: (scope, id) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_WIKI_PAGES, scope, id),
    readWikiPage: (scope, id, name) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_WIKI_READ, scope, id, name),
    writeWikiPage: (scope, id, name, content) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_WIKI_WRITE, scope, id, name, content),
    deleteWikiPage: (scope, id, name) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_WIKI_DELETE, scope, id, name),
    writeProjectMemory: (projectId, content) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_WRITE_PROJECT_MEMORY, projectId, content),
    onProjectMemoryChanged: (cb) => {
      const listener = (_: unknown, ev: ProjectMemoryChangedEvent) => cb(ev)
      ipcRenderer.on(IPC_CHANNELS.WORKSPACE_PROJECT_MEMORY_CHANGED, listener)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.WORKSPACE_PROJECT_MEMORY_CHANGED, listener)
    },
    deleteArtifact: (artifactId) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_DELETE_ARTIFACT, artifactId),
    pickAttachments: () => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_PICK_ATTACHMENTS),
    saveAttachment: (input) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_SAVE_ATTACHMENT, input),
  },
  git: {
    inspect: (cwd, hostId) => ipcRenderer.invoke(IPC_CHANNELS.GIT_INSPECT, cwd, hostId),
    currentBranch: (cwd, hostId) => ipcRenderer.invoke(IPC_CHANNELS.GIT_CURRENT_BRANCH, cwd, hostId),
    listBranches: (cwd, hostId) => ipcRenderer.invoke(IPC_CHANNELS.GIT_LIST_BRANCHES, cwd, hostId),
    checkoutBranch: (input) => ipcRenderer.invoke(IPC_CHANNELS.GIT_CHECKOUT_BRANCH, input),
    createWorktree: (input) => ipcRenderer.invoke(IPC_CHANNELS.GIT_CREATE_WORKTREE, input),
    removeWorktree: (input) => ipcRenderer.invoke(IPC_CHANNELS.GIT_REMOVE_WORKTREE, input),
    statusSummary: (cwd, hostId) => ipcRenderer.invoke(IPC_CHANNELS.GIT_STATUS_SUMMARY, cwd, hostId),
    fileDiff: (input) => ipcRenderer.invoke(IPC_CHANNELS.GIT_FILE_DIFF, input),
    stageFiles: (input) => ipcRenderer.invoke(IPC_CHANNELS.GIT_STAGE_FILES, input),
    unstageFiles: (input) => ipcRenderer.invoke(IPC_CHANNELS.GIT_UNSTAGE_FILES, input),
    discardFiles: (input) => ipcRenderer.invoke(IPC_CHANNELS.GIT_DISCARD_FILES, input),
    log: (input) => ipcRenderer.invoke(IPC_CHANNELS.GIT_LOG, input),
    commitDetail: (input) => ipcRenderer.invoke(IPC_CHANNELS.GIT_COMMIT_DETAIL, input),
  },
  fs: {
    listDir: (input) => ipcRenderer.invoke(IPC_CHANNELS.FS_LIST_DIR, input),
    readFile: (input) => ipcRenderer.invoke(IPC_CHANNELS.FS_READ_FILE, input),
  },
  artifacts: {
    list: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.ARTIFACTS_LIST, projectId),
    addGit: (input) => ipcRenderer.invoke(IPC_CHANNELS.ARTIFACTS_ADD_GIT, input),
    addLinked: (input) => ipcRenderer.invoke(IPC_CHANNELS.ARTIFACTS_ADD_LINKED, input),
    importFiles: (input) => ipcRenderer.invoke(IPC_CHANNELS.ARTIFACTS_IMPORT_FILES, input),
    sync: (projectId, sourceId) => ipcRenderer.invoke(IPC_CHANNELS.ARTIFACTS_SYNC, projectId, sourceId),
    listBranches: (projectId, sourceId) => ipcRenderer.invoke(IPC_CHANNELS.ARTIFACTS_LIST_BRANCHES, projectId, sourceId),
    switchBranch: (projectId, sourceId, branch) =>
      ipcRenderer.invoke(IPC_CHANNELS.ARTIFACTS_SWITCH_BRANCH, projectId, sourceId, branch),
    remove: (projectId, sourceId) => ipcRenderer.invoke(IPC_CHANNELS.ARTIFACTS_REMOVE, projectId, sourceId),
    openPreview: (input) => ipcRenderer.invoke(IPC_CHANNELS.ARTIFACTS_OPEN_PREVIEW, input),
    openFolder: (projectId, sourceId) => ipcRenderer.invoke(IPC_CHANNELS.ARTIFACTS_OPEN_FOLDER, projectId, sourceId),
    listItems: (input) => ipcRenderer.invoke(IPC_CHANNELS.ARTIFACTS_LIST_ITEMS, input),
    createFromMessage: (input) => ipcRenderer.invoke(IPC_CHANNELS.ARTIFACTS_CREATE_FROM_MESSAGE, input),
    createFromFile: (input) => ipcRenderer.invoke(IPC_CHANNELS.ARTIFACTS_CREATE_FROM_FILE, input),
    updateShare: (input) => ipcRenderer.invoke(IPC_CHANNELS.ARTIFACTS_UPDATE_SHARE, input),
    renameItem: (input) => ipcRenderer.invoke(IPC_CHANNELS.ARTIFACTS_RENAME_ITEM, input),
    deleteItem: (projectId, artifactId) => ipcRenderer.invoke(IPC_CHANNELS.ARTIFACTS_DELETE_ITEM, projectId, artifactId),
    openItemPreview: (input) => ipcRenderer.invoke(IPC_CHANNELS.ARTIFACTS_OPEN_ITEM_PREVIEW, input),
    prepareAttachment: (input) => ipcRenderer.invoke(IPC_CHANNELS.ARTIFACTS_PREPARE_ATTACHMENT, input),
    createWebShare: (input) => ipcRenderer.invoke(IPC_CHANNELS.ARTIFACTS_WEB_SHARE_CREATE, input),
    listWebShares: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.ARTIFACTS_WEB_SHARE_LIST, projectId),
    revokeWebShare: (token) => ipcRenderer.invoke(IPC_CHANNELS.ARTIFACTS_WEB_SHARE_REVOKE, token),
    stopAllWebShares: () => ipcRenderer.invoke(IPC_CHANNELS.ARTIFACTS_WEB_SHARE_STOP_ALL),
  },
  chat: {
    checkHealth: (engine, hostId) => ipcRenderer.invoke(IPC_CHANNELS.CHAT_CHECK_HEALTH, engine, hostId),
    listModels: (engine, hostId) => ipcRenderer.invoke(IPC_CHANNELS.CHAT_LIST_MODELS, engine, hostId),
    getQuota: (input) => ipcRenderer.invoke(IPC_CHANNELS.CHAT_GET_QUOTA, input),
    compact: (input) => ipcRenderer.invoke(IPC_CHANNELS.CHAT_COMPACT, input),
    abort: (sessionKey) => ipcRenderer.invoke(IPC_CHANNELS.CHAT_ABORT, sessionKey),
    askBtw: (input) => ipcRenderer.invoke(IPC_CHANNELS.CHAT_BTW, input),
    stopBtw: (requestId) => ipcRenderer.invoke(IPC_CHANNELS.CHAT_BTW_STOP, requestId),
    onBtwDelta: (cb) => {
      const listener = (_: unknown, ev: BtwDelta) => cb(ev)
      ipcRenderer.on(IPC_CHANNELS.CHAT_BTW_DELTA, listener)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.CHAT_BTW_DELTA, listener)
    },
    onAgentEvent: (cb) => {
      const listener = (_: unknown, ev: ScopedAgentEvent) => cb(ev)
      ipcRenderer.on(IPC_CHANNELS.CHAT_AGENT_EVENT, listener)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.CHAT_AGENT_EVENT, listener)
    },
  },
  diagnostics: {
    getSnapshot: () => ipcRenderer.invoke(IPC_CHANNELS.DIAGNOSTICS_GET_SNAPSHOT),
    getSessionLogs: (input) => ipcRenderer.invoke(IPC_CHANNELS.DIAGNOSTICS_GET_SESSION_LOGS, input),
    disposeSession: (sessionKey) => ipcRenderer.invoke(IPC_CHANNELS.DIAGNOSTICS_DISPOSE_SESSION, sessionKey),
    disposeIdle: (hostId) => ipcRenderer.invoke(IPC_CHANNELS.DIAGNOSTICS_DISPOSE_IDLE, hostId),
  },
  terminal: {
    attach: (input) => ipcRenderer.invoke(IPC_CHANNELS.TERMINAL_ATTACH, input),
    write: (input) => ipcRenderer.send(IPC_CHANNELS.TERMINAL_WRITE, input),
    resize: (input) => ipcRenderer.send(IPC_CHANNELS.TERMINAL_RESIZE, input),
    detach: (input) => ipcRenderer.invoke(IPC_CHANNELS.TERMINAL_DETACH, input),
    pasteClipboard: (input) => ipcRenderer.invoke(IPC_CHANNELS.TERMINAL_PASTE_CLIPBOARD, input),
    onData: (cb) => {
      const listener = (_: unknown, ev: { tabId: string; data: string }) => cb(ev)
      ipcRenderer.on(IPC_CHANNELS.TERMINAL_DATA, listener)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.TERMINAL_DATA, listener)
    },
    onExit: (cb) => {
      const listener = (_: unknown, ev: { tabId: string; code: number | null }) => cb(ev)
      ipcRenderer.on(IPC_CHANNELS.TERMINAL_EXIT, listener)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.TERMINAL_EXIT, listener)
    },
  },
}

contextBridge.exposeInMainWorld('desktopApi', desktopApi)
