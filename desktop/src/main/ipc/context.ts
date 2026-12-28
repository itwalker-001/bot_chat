import type { BrowserWindow } from 'electron'
import type { HostConfig } from '../../shared/types'
import type { AdapterRegistry } from '../adapters/registry'
import type { ChatOrchestrator } from '../router/chat-orchestrator'
import type { AppUpdaterService } from '../runtime/app-updater'
import type { GitWorktreeService } from '../runtime/git-worktree'
import type { HtmlPreviewService } from '../runtime/html-preview'
import type { ProjectArtifactsService } from '../runtime/project-artifacts'
import type { PtyManager } from '../runtime/pty-manager'
import type { SshPool } from '../runtime/ssh-pool'
import type { BootstrapStorage } from '../storage/bootstrap'
import type { CliRelayStore } from '../storage/cli-relay-store'
import type { BotFileStore } from '../storage/file-store'
import type { HostStore } from '../storage/host-store'
import type { HostsRegistry } from '../storage/hosts-registry'

export interface MainServices {
  bootstrap: BootstrapStorage
  hostsRegistry: HostsRegistry
  cliRelayStore: CliRelayStore
  fileStore: BotFileStore
  hostStore: HostStore
  sshPool: SshPool
  htmlPreview: HtmlPreviewService
  projectArtifacts?: ProjectArtifactsService
  ptyManager: PtyManager
  gitWorktree: GitWorktreeService
  adapterRegistry: AdapterRegistry
  orchestrator: ChatOrchestrator
  appUpdater: AppUpdaterService
  getMainWindow: () => BrowserWindow | null
}

export interface IpcRegisterContext {
  services: MainServices
  /** Unified local host that owns the SQLite DB, Markdown docs, and local attachments. */
  getStorageHost: () => HostConfig
  /** Looks up an explicit host by ID or throws when missing. */
  requireHost: (hostId: string) => HostConfig
  /** Resolves the execution host bound to a project (or active project when omitted). */
  resolveProjectExecHost: (projectId?: string) => Promise<HostConfig>
  /** Resolves an execution host: explicit `hostId` if provided, else the project's bound execution host. */
  resolveExecHost: (hostId?: string, projectId?: string) => Promise<HostConfig>
}

export function createIpcRegisterContext(services: MainServices): IpcRegisterContext {
  const { hostsRegistry, hostStore } = services

  const getStorageHost = (): HostConfig => hostsRegistry.getLocalHost()

  const requireHost = (hostId: string): HostConfig => {
    const host = hostsRegistry.getHost(hostId)
    if (!host) throw new Error('主机不存在')
    return host
  }

  const resolveProjectExecHost = async (projectId?: string): Promise<HostConfig> => {
    const storageHost = getStorageHost()
    const project = await hostStore.getProject(storageHost, projectId)
    return (project?.hostId ? hostsRegistry.getHost(project.hostId) : undefined) ?? storageHost
  }

  const resolveExecHost = async (hostId?: string, projectId?: string): Promise<HostConfig> => {
    if (hostId !== undefined) return requireHost(hostId)
    return resolveProjectExecHost(projectId)
  }

  return {
    services,
    getStorageHost,
    requireHost,
    resolveProjectExecHost,
    resolveExecHost,
  }
}
