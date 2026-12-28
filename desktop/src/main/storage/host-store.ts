import fs from 'fs'
import path from 'path'
import Database from 'better-sqlite3'
import type {
  BotPaneState,
  Conversation,
  DirectTab,
  GroupDraft,
  HostConfig,
  HostDbSnapshot,
  InteractionResolution,
  Message,
  Person,
  Project,
} from '../../shared/types'
import type {
  CreateBotInput,
  CreateGroupInput,
  CreateProjectInput,
  LoadOlderMessagesInput,
  LoadOlderMessagesResult,
  RestoredSessionResult,
  SendMessageInput,
  SessionHistoryItem,
  UpdateProjectPatch,
} from '../../shared/ipc'
import type { ListScopedArtifactsInput, ProjectArtifactSource } from '../../shared/project-artifacts'
import type { ArtifactRef } from '../../shared/types'
import type { BotFileStore } from './file-store'
import * as artifactsRepo from './host-store/artifacts-repo'
import * as entitiesRepo from './host-store/entities-repo'
import type { ProjectMeta } from './host-store/mappers'
import * as messagesRepo from './host-store/messages-repo'
import * as projectsRepo from './host-store/projects-repo'
import { initializeHostDatabase } from './host-store/schema'
import * as tabsRepo from './host-store/tabs-repo'

export type { ProjectMeta }

export interface HostStore {
  loadSnapshot(host: HostConfig): Promise<HostDbSnapshot>
  getActiveProjectId(host: HostConfig): Promise<string>
  getProject(host: HostConfig, projectId?: string): Promise<ProjectMeta | undefined>
  listProjectMetas(host: HostConfig): Promise<{ activeProjectId: string; projects: ProjectMeta[] }>
  getBot(host: HostConfig, botId: string): Promise<Person | undefined>
  ensureSkillCurator(host: HostConfig): Promise<{ bot: Person; conversation: Conversation; tab: DirectTab }>
  getPeopleByIds(host: HostConfig, ids: string[]): Promise<Record<string, Person>>
  listBotIds(host: HostConfig): Promise<string[]>
  getConversation(host: HostConfig, conversationId: string): Promise<Conversation | undefined>
  getDirectTab(host: HostConfig, tabId: string): Promise<DirectTab | undefined>
  getMessageById(host: HostConfig, messageId: string): Promise<Message | undefined>
  getLatestGroupReply(host: HostConfig, sourceMessageId: string, botId: string): Promise<Message | undefined>
  getDirectTabMessages(host: HostConfig, conversationId: string, tabId: string, defaultTid: string): Promise<Message[]>
  createProject(host: HostConfig, input: CreateProjectInput): Promise<{
    project: Project
    group?: Conversation
    assistantBot?: Person
    clonedBots: Person[]
    conversations: Conversation[]
    defaultTabs: DirectTab[]
    soul: Record<string, string>
    memory: Record<string, string>
  }>
  updateProject(host: HostConfig, projectId: string, patch: UpdateProjectPatch): Promise<Project>
  resetProjectsHost(host: HostConfig, removedHostId: string): Promise<void>
  deleteProject(host: HostConfig, projectId: string): Promise<void>
  reorderProjects(host: HostConfig, projectIds: string[]): Promise<void>
  toggleProjectBot(host: HostConfig, projectId: string, botId: string): Promise<Project>
  cloneTemplateBot(
    host: HostConfig,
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
  setActiveProject(host: HostConfig, projectId: string): Promise<void>
  createBot(host: HostConfig, input: CreateBotInput): Promise<{ bot: Person; conversation: Conversation; defaultTab: DirectTab }>
  updateBot(host: HostConfig, botId: string, patch: Partial<Person>): Promise<Person>
  deleteBot(host: HostConfig, botId: string): Promise<void>
  createGroup(host: HostConfig, input: CreateGroupInput): Promise<{ group: Conversation; assistantBot: Person }>
  updateGroup(host: HostConfig, groupId: string, patch: GroupDraft): Promise<Conversation>
  deleteGroup(host: HostConfig, groupId: string): Promise<void>
  deleteArtifact(host: HostConfig, artifactId: string): Promise<void>
  listArtifactSources(host: HostConfig, projectId: string): Promise<ProjectArtifactSource[]>
  getArtifactSource(host: HostConfig, sourceId: string, projectId?: string): Promise<ProjectArtifactSource | undefined>
  insertArtifactSource(host: HostConfig, input: artifactsRepo.InsertArtifactSourceInput): Promise<ProjectArtifactSource>
  updateArtifactSource(
    host: HostConfig,
    sourceId: string,
    patch: artifactsRepo.UpdateArtifactSourcePatch,
  ): Promise<ProjectArtifactSource | undefined>
  deleteArtifactSource(host: HostConfig, sourceId: string, projectId?: string): Promise<boolean>
  listScopedArtifacts(host: HostConfig, input: ListScopedArtifactsInput): Promise<ArtifactRef[]>
  getArtifactItem(host: HostConfig, artifactId: string, projectId?: string): Promise<ArtifactRef | undefined>
  insertArtifactItem(host: HostConfig, input: artifactsRepo.InsertArtifactItemInput): Promise<ArtifactRef>
  updateArtifactItemShare(
    host: HostConfig,
    artifactId: string,
    patch: artifactsRepo.UpdateArtifactItemSharePatch,
    projectId?: string,
  ): Promise<ArtifactRef | undefined>
  renameArtifactItem(
    host: HostConfig,
    artifactId: string,
    title: string,
    projectId?: string,
  ): Promise<ArtifactRef | undefined>
  deleteArtifactItem(host: HostConfig, artifactId: string, projectId?: string): Promise<boolean>
  markRead(host: HostConfig, conversationId: string): Promise<void>
  upsertTab(host: HostConfig, tab: DirectTab): Promise<DirectTab>
  reorderTabs(host: HostConfig, projectId: string, botId: string, tabIds: string[]): Promise<void>
  closeTab(host: HostConfig, botId: string, tabId: string): Promise<void>
  listSessionHistory(
    host: HostConfig,
    input: { projectId: string; botId: string; query?: string },
  ): Promise<SessionHistoryItem[]>
  restoreSession(host: HostConfig, botId: string, tabId: string): Promise<RestoredSessionResult | null>
  deleteSession(host: HostConfig, botId: string, tabId: string): Promise<void>
  loadOlderMessages(host: HostConfig, input: LoadOlderMessagesInput): Promise<LoadOlderMessagesResult>
  updatePaneState(host: HostConfig, botId: string, pane: BotPaneState): Promise<void>
  sendMessage(host: HostConfig, input: SendMessageInput): Promise<Message>
  insertAssistantMessage(host: HostConfig, input: { conversationId: string; tabId?: string; sender: string; text?: string; sourceMessageId?: string }): Promise<Message>
  updateAssistantMessage(host: HostConfig, messageId: string, patch: { text?: string; tools?: Message['tools']; approval?: Message['approval']; failed?: boolean }): Promise<void>
  updateTabSessionId(host: HostConfig, tabId: string, externalSessionId: string, cwd?: string): Promise<void>
  resolveApproval(
    host: HostConfig,
    messageId: string,
    decisionOrResolution: 'approved' | 'rejected' | InteractionResolution,
  ): Promise<Message | null>
  checkpointAndCloseAll(): void
  closeHost(hostId: string): void
  setDataDir(nextDataDir: string): void
}

export class LocalSqliteHostStore implements HostStore {
  private dataDir: string
  private readonly fileStore: BotFileStore
  private dbs = new Map<string, Database.Database>()

  constructor(dataDir: string, fileStore: BotFileStore) {
    this.dataDir = dataDir
    this.fileStore = fileStore
  }

  setDataDir(nextDataDir: string): void {
    this.checkpointAndCloseAll()
    this.dataDir = nextDataDir
  }

  private getDbPath(hostId: string): string {
    return path.join(this.fileStore.getHostDir(hostId), 'bot-chat.sqlite')
  }

  private openDb(host: HostConfig): Database.Database {
    const cached = this.dbs.get(host.id)
    if (cached) return cached

    const hostDir = this.fileStore.getHostDir(host.id)
    fs.mkdirSync(hostDir, { recursive: true })
    const db = new Database(this.getDbPath(host.id))
    initializeHostDatabase(db, host, hostDir, this.fileStore)
    this.dbs.set(host.id, db)
    return db
  }

  async getActiveProjectId(host: HostConfig): Promise<string> {
    return entitiesRepo.getActiveProjectId(this.openDb(host))
  }

  async getProject(host: HostConfig, projectId?: string): Promise<ProjectMeta | undefined> {
    return entitiesRepo.getProject(this.openDb(host), projectId)
  }

  async listProjectMetas(host: HostConfig): Promise<{ activeProjectId: string; projects: ProjectMeta[] }> {
    return entitiesRepo.listProjectMetas(this.openDb(host))
  }

  async getBot(host: HostConfig, botId: string): Promise<Person | undefined> {
    return entitiesRepo.getBot(this.openDb(host), host, botId)
  }

  async ensureSkillCurator(host: HostConfig): Promise<{ bot: Person; conversation: Conversation; tab: DirectTab }> {
    return entitiesRepo.ensureSkillCurator(this.openDb(host), host, this.fileStore)
  }

  async getPeopleByIds(host: HostConfig, ids: string[]): Promise<Record<string, Person>> {
    return entitiesRepo.getPeopleByIds(this.openDb(host), host, ids)
  }

  async listBotIds(host: HostConfig): Promise<string[]> {
    return entitiesRepo.listBotIds(this.openDb(host))
  }

  async getConversation(host: HostConfig, conversationId: string): Promise<Conversation | undefined> {
    return entitiesRepo.getConversation(this.openDb(host), conversationId)
  }

  async getDirectTab(host: HostConfig, tabId: string): Promise<DirectTab | undefined> {
    return tabsRepo.getDirectTab(this.openDb(host), tabId)
  }

  async getMessageById(host: HostConfig, messageId: string): Promise<Message | undefined> {
    return messagesRepo.getMessageById(this.openDb(host), this.fileStore, messageId)
  }

  async getLatestGroupReply(host: HostConfig, sourceMessageId: string, botId: string): Promise<Message | undefined> {
    return messagesRepo.getLatestGroupReply(this.openDb(host), this.fileStore, sourceMessageId, botId)
  }

  async getDirectTabMessages(host: HostConfig, conversationId: string, tabId: string, defaultTid: string): Promise<Message[]> {
    return messagesRepo.getDirectTabMessages(this.openDb(host), this.fileStore, conversationId, tabId, defaultTid)
  }

  async loadOlderMessages(host: HostConfig, input: LoadOlderMessagesInput): Promise<LoadOlderMessagesResult> {
    return messagesRepo.loadOlderMessages(this.openDb(host), this.fileStore, input)
  }

  async loadSnapshot(host: HostConfig): Promise<HostDbSnapshot> {
    return projectsRepo.loadSnapshot(this.openDb(host), this.fileStore, host)
  }

  async createProject(host: HostConfig, input: CreateProjectInput) {
    return projectsRepo.createProject(this.openDb(host), this.fileStore, host, input)
  }

  async updateProject(host: HostConfig, projectId: string, patch: UpdateProjectPatch): Promise<Project> {
    return projectsRepo.updateProject(this.openDb(host), this.fileStore, host, projectId, patch)
  }

  async resetProjectsHost(host: HostConfig, removedHostId: string): Promise<void> {
    projectsRepo.resetProjectsHost(this.openDb(host), removedHostId)
  }

  async deleteProject(host: HostConfig, projectId: string): Promise<void> {
    projectsRepo.deleteProject(this.openDb(host), this.fileStore, host, projectId)
  }

  async reorderProjects(host: HostConfig, projectIds: string[]): Promise<void> {
    projectsRepo.reorderProjects(this.openDb(host), projectIds)
  }

  async toggleProjectBot(host: HostConfig, projectId: string, botId: string): Promise<Project> {
    return projectsRepo.toggleProjectBot(this.openDb(host), this.fileStore, host, projectId, botId)
  }

  async cloneTemplateBot(host: HostConfig, projectId: string, templateBotId: string) {
    return projectsRepo.cloneTemplateBot(this.openDb(host), this.fileStore, host, projectId, templateBotId)
  }

  async setActiveProject(host: HostConfig, projectId: string): Promise<void> {
    projectsRepo.setActiveProject(this.openDb(host), projectId)
  }

  async createBot(host: HostConfig, input: CreateBotInput) {
    return entitiesRepo.createBot(this.openDb(host), this.fileStore, host, input)
  }

  async updateBot(host: HostConfig, botId: string, patch: Partial<Person>): Promise<Person> {
    return entitiesRepo.updateBot(this.openDb(host), botId, patch)
  }

  async deleteBot(host: HostConfig, botId: string): Promise<void> {
    entitiesRepo.deleteBot(this.openDb(host), this.fileStore, host, botId)
  }

  async createGroup(host: HostConfig, input: CreateGroupInput) {
    return entitiesRepo.createGroup(this.openDb(host), this.fileStore, host, input)
  }

  async updateGroup(host: HostConfig, groupId: string, patch: GroupDraft): Promise<Conversation> {
    return entitiesRepo.updateGroup(this.openDb(host), groupId, patch)
  }

  async deleteGroup(host: HostConfig, groupId: string): Promise<void> {
    entitiesRepo.deleteGroup(this.openDb(host), this.fileStore, host, groupId)
  }

  async deleteArtifact(host: HostConfig, artifactId: string): Promise<void> {
    entitiesRepo.deleteArtifact(this.openDb(host), artifactId)
  }

  async listArtifactSources(host: HostConfig, projectId: string): Promise<ProjectArtifactSource[]> {
    return artifactsRepo.listArtifactSources(this.openDb(host), projectId)
  }

  async getArtifactSource(
    host: HostConfig,
    sourceId: string,
    projectId?: string,
  ): Promise<ProjectArtifactSource | undefined> {
    return artifactsRepo.getArtifactSource(this.openDb(host), sourceId, projectId)
  }

  async insertArtifactSource(
    host: HostConfig,
    input: artifactsRepo.InsertArtifactSourceInput,
  ): Promise<ProjectArtifactSource> {
    return artifactsRepo.insertArtifactSource(this.openDb(host), input)
  }

  async updateArtifactSource(
    host: HostConfig,
    sourceId: string,
    patch: artifactsRepo.UpdateArtifactSourcePatch,
  ): Promise<ProjectArtifactSource | undefined> {
    return artifactsRepo.updateArtifactSource(this.openDb(host), sourceId, patch)
  }

  async deleteArtifactSource(host: HostConfig, sourceId: string, projectId?: string): Promise<boolean> {
    return artifactsRepo.deleteArtifactSource(this.openDb(host), sourceId, projectId)
  }

  async listScopedArtifacts(host: HostConfig, input: ListScopedArtifactsInput): Promise<ArtifactRef[]> {
    return artifactsRepo.listScopedArtifacts(this.openDb(host), input)
  }

  async getArtifactItem(host: HostConfig, artifactId: string, projectId?: string): Promise<ArtifactRef | undefined> {
    return artifactsRepo.getArtifactItem(this.openDb(host), artifactId, projectId)
  }

  async insertArtifactItem(
    host: HostConfig,
    input: artifactsRepo.InsertArtifactItemInput,
  ): Promise<ArtifactRef> {
    return artifactsRepo.insertArtifactItem(this.openDb(host), input)
  }

  async updateArtifactItemShare(
    host: HostConfig,
    artifactId: string,
    patch: artifactsRepo.UpdateArtifactItemSharePatch,
    projectId?: string,
  ): Promise<ArtifactRef | undefined> {
    return artifactsRepo.updateArtifactItemShare(this.openDb(host), artifactId, patch, projectId)
  }

  async renameArtifactItem(
    host: HostConfig,
    artifactId: string,
    title: string,
    projectId?: string,
  ): Promise<ArtifactRef | undefined> {
    return artifactsRepo.renameArtifactItem(this.openDb(host), artifactId, title, projectId)
  }

  async deleteArtifactItem(host: HostConfig, artifactId: string, projectId?: string): Promise<boolean> {
    return artifactsRepo.deleteArtifactItem(this.openDb(host), artifactId, projectId)
  }

  async markRead(host: HostConfig, conversationId: string): Promise<void> {
    entitiesRepo.markRead(this.openDb(host), conversationId)
  }

  async upsertTab(host: HostConfig, tab: DirectTab): Promise<DirectTab> {
    return tabsRepo.upsertTab(this.openDb(host), tab)
  }

  async reorderTabs(host: HostConfig, projectId: string, botId: string, tabIds: string[]): Promise<void> {
    tabsRepo.reorderTabs(this.openDb(host), projectId, botId, tabIds)
  }

  async closeTab(host: HostConfig, botId: string, tabId: string): Promise<void> {
    tabsRepo.closeTab(this.openDb(host), botId, tabId)
  }

  async listSessionHistory(
    host: HostConfig,
    input: { projectId: string; botId: string; query?: string },
  ): Promise<SessionHistoryItem[]> {
    return tabsRepo.listSessionHistory(this.openDb(host), input)
  }

  async restoreSession(host: HostConfig, botId: string, tabId: string): Promise<RestoredSessionResult | null> {
    return tabsRepo.restoreSession(this.openDb(host), this.fileStore, botId, tabId)
  }

  async deleteSession(host: HostConfig, botId: string, tabId: string): Promise<void> {
    tabsRepo.deleteSession(this.openDb(host), this.fileStore, botId, tabId)
  }

  async updatePaneState(host: HostConfig, paneKey: string, pane: BotPaneState): Promise<void> {
    tabsRepo.updatePaneState(this.openDb(host), paneKey, pane)
  }

  async sendMessage(host: HostConfig, input: SendMessageInput): Promise<Message> {
    return messagesRepo.sendMessage(this.openDb(host), host, input)
  }

  async insertAssistantMessage(
    host: HostConfig,
    input: { conversationId: string; tabId?: string; sender: string; text?: string; sourceMessageId?: string },
  ): Promise<Message> {
    return messagesRepo.insertAssistantMessage(this.openDb(host), input)
  }

  async updateAssistantMessage(
    host: HostConfig,
    messageId: string,
    patch: { text?: string; tools?: Message['tools']; approval?: Message['approval']; failed?: boolean },
  ): Promise<void> {
    messagesRepo.updateAssistantMessage(this.openDb(host), messageId, patch)
  }

  async updateTabSessionId(host: HostConfig, tabId: string, externalSessionId: string, cwd?: string): Promise<void> {
    tabsRepo.updateTabSessionId(this.openDb(host), tabId, externalSessionId, cwd)
  }

  async resolveApproval(
    host: HostConfig,
    messageId: string,
    decisionOrResolution: 'approved' | 'rejected' | InteractionResolution,
  ): Promise<Message | null> {
    return messagesRepo.resolveApproval(this.openDb(host), messageId, decisionOrResolution)
  }

  closeHost(hostId: string): void {
    const db = this.dbs.get(hostId)
    if (!db) return
    try {
      db.pragma('wal_checkpoint(TRUNCATE)')
    } catch {
      // Ignore checkpoint errors on close
    }
    try {
      db.close()
    } catch {
      // Ignore close errors
    }
    this.dbs.delete(hostId)
  }

  checkpointAndCloseAll(): void {
    for (const hostId of Array.from(this.dbs.keys())) {
      this.closeHost(hostId)
    }
  }
}
