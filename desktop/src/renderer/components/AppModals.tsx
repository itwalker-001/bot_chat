import type { Dispatch, SetStateAction } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import type { BotSkillInfo, FilePreviewInput } from '@shared/ipc'
import {
  DEFAULT_PROJECT_ID,
  engineNames,
  type AutoCompactConfig,
  type DirectTab,
  type HostConfig,
  type Person,
  type Project,
  type ProxyConfig,
} from '@shared/types'
import { resolveBotWorkingDir } from '@shared/bot-cwd'
import { BotDocDialog } from './BotDocDialog'
import { AdapterDiagnosticsDialog } from './AdapterDiagnosticsDialog'
import { FilePreviewDialog } from './FilePreviewDialog'
import { CreateProjectDialog, ProjectMemoryDialog, ProjectSettingsDialog } from './ProjectDialogs'
import { ToolPolicyDialog } from './ToolPolicyDialog'
import { ImageLightbox } from './MessageCards'
import { TerminalTab } from './TerminalTab'
import { PiRelaySettings } from './PiRelaySettings'
import { AppSettingsDialog, type AppSettingsTab } from './AppSettingsDialog'
import type { UseAppUpdaterReturn } from '../hooks/useAppUpdater'
import { BotSkillsDialog } from './BotSkillsDialog'
import { RemoteHostDialogs } from './RemoteHostDialogs'
import { WorkspaceEntityDialogs, type WorkspaceEntityDialogsProps } from './WorkspaceEntityDialogs'
import { ConfirmHost, ToastHost, confirmAction } from '../ui'
import { useWorkspaceStore } from '../store/useWorkspaceStore'

export interface AppModalsProps {
  simpleMode?: boolean
  people: Record<string, Person>
  hosts: HostConfig[]
  projects: Project[]
  activeHost: HostConfig
  activeProject: Project | undefined
  activeBotId: string
  templateBots: Person[]
  soul: Record<string, string>
  memory: Record<string, string>
  appVersion: string
  dataDir: string
  defaultDataDir: string
  proxy: ProxyConfig
  autoCompact: AutoCompactConfig
  logoError: string
  onReadLogo: (file: File | undefined, onRead: (value: string) => void) => void

  // File preview
  filePreview: FilePreviewInput | null
  setFilePreview: Dispatch<SetStateAction<FilePreviewInput | null>>
  openFileInPreview: (input: FilePreviewInput) => void
  openUrlInPreview: (rawUrl: string, opts?: { external?: boolean; title?: string; fileInput?: FilePreviewInput }) => void
  onSaveFileAsArtifact: (input: FilePreviewInput) => Promise<boolean>
  onSaveContentAsArtifact: (input: {
    content: string
    title?: string
    format?: import('@shared/types').ArtifactFormat
    fileName?: string
  }) => Promise<boolean>

  // Bot Doc / Skills / Tool Policy
  docModalOpen: boolean
  setDocModalOpen: Dispatch<SetStateAction<boolean>>
  docModalKind: 'soul' | 'memory'
  setDocModalKind: Dispatch<SetStateAction<'soul' | 'memory'>>
  skillsModalOpen: boolean
  setSkillsModalOpen: Dispatch<SetStateAction<boolean>>
  botSkills: { skillsDir: string; skills: BotSkillInfo[] }
  setBotSkills: Dispatch<SetStateAction<{ skillsDir: string; skills: BotSkillInfo[] }>>
  setBotSkillsById: Dispatch<SetStateAction<Record<string, BotSkillInfo[]>>>
  skillsLoading: boolean
  refreshBotSkills: (botId: string) => Promise<void>
  toolPolicyModalOpen: boolean
  setToolPolicyModalOpen: Dispatch<SetStateAction<boolean>>

  // Project dialogs
  createProjectOpen: boolean
  setCreateProjectOpen: Dispatch<SetStateAction<boolean>>
  projectMemoryOpen: boolean
  setProjectMemoryOpen: Dispatch<SetStateAction<boolean>>
  projectSettingsOpen: boolean
  setProjectSettingsOpen: Dispatch<SetStateAction<boolean>>

  // Host & Adapter & Settings dialogs
  hostsOpen: boolean
  setHostsOpen: Dispatch<SetStateAction<boolean>>
  connectOpen: boolean
  setConnectOpen: Dispatch<SetStateAction<boolean>>
  editingHost: HostConfig | null
  setEditingHost: Dispatch<SetStateAction<HostConfig | null>>
  openConnectModal: () => void
  openEditHostModal: (host: HostConfig) => void
  relayOpen: boolean
  setRelayOpen: Dispatch<SetStateAction<boolean>>
  profileOpen: boolean
  setProfileOpen: Dispatch<SetStateAction<boolean>>
  profileInitialTab?: AppSettingsTab
  updater: UseAppUpdaterReturn
  diagnosticsOpen: boolean
  setDiagnosticsOpen: Dispatch<SetStateAction<boolean>>
  diagnosticsSessionKey?: string
  isMac: boolean

  // Entity dialogs (Group / Bot / Direct)
  entityDialogProps: Omit<
    WorkspaceEntityDialogsProps,
    'people' | 'activeHost' | 'activeProject' | 'logoError' | 'onReadLogo' | 'onPickLocalDir'
  >

  // Terminal portals & composer lightbox
  directTabs: DirectTab[]
  terminalSlots: Record<string, HTMLDivElement | undefined>
  isSplit: boolean
  secondaryTab: DirectTab | undefined
  setFocusedPane: Dispatch<SetStateAction<'primary' | 'secondary'>>
  setTabDirectory: (tab: DirectTab, dir?: string) => Promise<void>
  composerLightbox: { src: string; name: string } | null
  setComposerLightbox: Dispatch<SetStateAction<{ src: string; name: string } | null>>
}

export function AppModals({
  simpleMode = false,
  people,
  hosts,
  projects,
  activeHost,
  activeProject,
  activeBotId,
  templateBots,
  soul,
  memory,
  appVersion,
  dataDir,
  defaultDataDir,
  proxy,
  autoCompact,
  logoError,
  onReadLogo,
  filePreview,
  setFilePreview,
  openFileInPreview,
  openUrlInPreview,
  onSaveFileAsArtifact,
  onSaveContentAsArtifact,
  docModalOpen,
  setDocModalOpen,
  docModalKind,
  setDocModalKind,
  skillsModalOpen,
  setSkillsModalOpen,
  botSkills,
  setBotSkills,
  setBotSkillsById,
  skillsLoading,
  refreshBotSkills,
  toolPolicyModalOpen,
  setToolPolicyModalOpen,
  createProjectOpen,
  setCreateProjectOpen,
  projectMemoryOpen,
  setProjectMemoryOpen,
  projectSettingsOpen,
  setProjectSettingsOpen,
  hostsOpen,
  setHostsOpen,
  connectOpen,
  setConnectOpen,
  editingHost,
  setEditingHost,
  openConnectModal,
  openEditHostModal,
  relayOpen,
  setRelayOpen,
  profileOpen,
  setProfileOpen,
  profileInitialTab,
  updater,
  diagnosticsOpen,
  setDiagnosticsOpen,
  diagnosticsSessionKey,
  isMac,
  entityDialogProps,
  directTabs,
  terminalSlots,
  isSplit,
  secondaryTab,
  setFocusedPane,
  setTabDirectory,
  composerLightbox,
  setComposerLightbox,
}: AppModalsProps) {
  const store = useWorkspaceStore.getState()

  return (
    <>
      <ConfirmHost />
      <ToastHost />

      {filePreview && (
        <FilePreviewDialog
          key={`${filePreview.projectId}:${filePreview.href}`}
          input={filePreview}
          onOpenFile={openFileInPreview}
          onSaveAsArtifact={onSaveFileAsArtifact}
          onSaveContentAsArtifact={onSaveContentAsArtifact}
          onClose={() => setFilePreview(null)}
          onOpenUrl={(url, opts) => {
            openUrlInPreview(url, opts)
            setFilePreview(null)
          }}
        />
      )}

      {/* Bot SOUL.md / MEMORY.md Modal */}
      {people[activeBotId] && (
        <BotDocDialog
          open={docModalOpen}
          onOpenChange={setDocModalOpen}
          botName={people[activeBotId].name}
          botId={activeBotId}
          activeKind={docModalKind}
          onChangeKind={setDocModalKind}
          soul={soul[activeBotId] ?? ''}
          memory={memory[activeBotId] ?? ''}
          onChangeDoc={(kind, content) => {
            if (kind === 'memory') store.setWikiIndex('bot', activeBotId, content)
            else void store.writeBotDoc(activeBotId, kind, content)
          }}
        />
      )}

      {people[activeBotId] && (
        <BotSkillsDialog
          open={skillsModalOpen}
          onOpenChange={setSkillsModalOpen}
          botId={activeBotId}
          botName={people[activeBotId].name}
          botSkills={botSkills}
          skillsLoading={skillsLoading}
          onRefresh={refreshBotSkills}
          onBotSkillsChange={(targetBotId, next) => {
            if (targetBotId === activeBotId) {
              setBotSkills(next)
            }
            setBotSkillsById((prev) => ({ ...prev, [targetBotId]: next.skills }))
          }}
          onRequestRemoveSkill={(skill) => {
            void confirmAction({
              title: `卸载技能「${skill.name}」`,
              description: `将从 ${people[activeBotId].name} 的专属目录中移除该技能文件，且不影响其他 Bot。`,
              confirmLabel: '确认卸载',
              onConfirm: async () => {
                const next = await window.desktopApi.workspace.removeBotSkill(activeBotId, skill.path)
                setBotSkills(next)
                setBotSkillsById((prev) => ({ ...prev, [activeBotId]: next.skills }))
              },
            })
          }}
        />
      )}

      {/* Bot Tool Permission Policy Modal */}
      {people[activeBotId] && (
        <ToolPolicyDialog
          open={toolPolicyModalOpen}
          onOpenChange={setToolPolicyModalOpen}
          botName={people[activeBotId].name}
          policy={people[activeBotId].toolPolicy}
          onSave={async (nextPolicy) => {
            await store.updateBot(activeBotId, { toolPolicy: nextPolicy })
          }}
        />
      )}

      {/* Create Project & Project Settings Modals */}
      <CreateProjectDialog
        open={createProjectOpen}
        onOpenChange={setCreateProjectOpen}
        simpleMode={simpleMode}
        hosts={hosts}
        templateBots={templateBots}
        onPickLocalDir={() => store.pickDataDir()}
        onAddRemoteHost={openConnectModal}
        onEditRemoteHost={openEditHostModal}
        onRemoveRemoteHost={(h) =>
          void confirmAction({
            title: `删除远程主机「${h.name}」`,
            description: '删除后，已绑定该主机的项目将自动回退为本机目录，不会删除任何本地聊天记录。',
            confirmLabel: '删除主机',
            onConfirm: () => store.removeHost(h.id),
          })
        }
        onConnectHost={(id) => store.toggleHostConnection(id)}
        onCreate={(input) => store.createProject(input)}
      />
      <ProjectMemoryDialog
        open={projectMemoryOpen}
        onOpenChange={setProjectMemoryOpen}
        projectName={activeProject?.name ?? '当前项目'}
        projectId={activeProject?.id ?? ''}
        memory={activeProject?.memory ?? ''}
        onChangeMemory={(content) => {
          if (activeProject) store.setWikiIndex('project', activeProject.id, content)
        }}
      />
      <ProjectSettingsDialog
        open={projectSettingsOpen}
        onOpenChange={setProjectSettingsOpen}
        simpleMode={simpleMode}
        project={activeProject}
        hosts={hosts}
        templateBots={templateBots}
        onPickLocalDir={() => store.pickDataDir()}
        onAddRemoteHost={openConnectModal}
        onEditRemoteHost={openEditHostModal}
        onRemoveRemoteHost={(h) =>
          void confirmAction({
            title: `删除远程主机「${h.name}」`,
            description: '删除后，已绑定该主机的项目将自动回退为本机目录，不会删除任何本地聊天记录。',
            confirmLabel: '删除主机',
            onConfirm: () => store.removeHost(h.id),
          })
        }
        onConnectHost={(id) => store.toggleHostConnection(id)}
        onUpdateProject={(patch) =>
          activeProject ? store.updateProject(activeProject.id, patch) : Promise.resolve()
        }
        onCloneTemplate={(templateBotId) =>
          activeProject ? store.cloneTemplateBot(activeProject.id, templateBotId) : Promise.resolve()
        }
        onDeleteProject={() => {
          if (!activeProject) return
          const targetId = activeProject.id
          const targetName = activeProject.name
          setProjectSettingsOpen(false)
          void confirmAction({
            title: `删除项目「${targetName}」？`,
            description: '将删除该项目空间下的项目群聊、项目标签与本项目独立 Bot，Bot 库不会受影响。',
            confirmLabel: '确认删除',
            onConfirm: async () => {
              await store.deleteProject(targetId)
            },
          })
        }}
      />

      <WorkspaceEntityDialogs
        people={people}
        activeHost={activeHost}
        activeProject={activeProject}
        logoError={logoError}
        onReadLogo={onReadLogo}
        onPickLocalDir={() => store.pickDataDir()}
        {...entityDialogProps}
      />

      <RemoteHostDialogs
        hostsOpen={hostsOpen}
        onHostsOpenChange={setHostsOpen}
        connectOpen={connectOpen}
        onConnectOpenChange={(open) => {
          setConnectOpen(open)
          if (!open) setEditingHost(null)
        }}
        editingHost={editingHost}
        onOpenConnectModal={openConnectModal}
        onOpenEditHostModal={openEditHostModal}
        hosts={hosts}
        projects={projects}
        onToggleHostConnection={(hostId) => store.toggleHostConnection(hostId)}
        onUpsertHost={(input) => store.upsertHost(input)}
        onRemoveHost={(hostId) => store.removeHost(hostId)}
      />

      {/* Adapter Settings Dialog */}
      <Dialog.Root open={relayOpen} onOpenChange={setRelayOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog adapter-dialog" aria-describedby="adapter-dialog-description">
            <div className="dialog-head adapter-dialog-head">
              <div>
                <Dialog.Title>适配器设置</Dialog.Title>
                <Dialog.Description id="adapter-dialog-description">
                  选择目标主机与适配器，分别管理官方账号与自定义中转站配置并随时切换。
                </Dialog.Description>
              </div>
              <Dialog.Close className="icon-btn" aria-label="关闭适配器设置">
                <X size={18} />
              </Dialog.Close>
            </div>
            <PiRelaySettings
              hosts={hosts}
              open={relayOpen}
              onModelsChanged={(eng) => {
                void store.refreshModels(eng)
                store.bumpStatusRefresh()
              }}
            />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <AppSettingsDialog
        open={profileOpen}
        onOpenChange={setProfileOpen}
        initialTab={profileInitialTab}
        appVersion={appVersion}
        updater={updater}
        activeHost={activeHost}
        dataDir={dataDir}
        defaultDataDir={defaultDataDir}
        proxy={proxy}
        autoCompact={autoCompact}
        logoError={logoError}
        onReadLogo={onReadLogo}
        onUpdateActiveHostProfile={(patch) => store.updateActiveHostProfile(patch)}
        onSaveProxy={(next) => store.saveProxy(next)}
        onSaveAutoCompact={(next) => store.saveAutoCompact(next)}
        onPickDataDir={() => store.pickDataDir()}
        onChangeDataDir={(nextDir, mode) => store.changeDataDir(nextDir, mode)}
      />

      {directTabs.map((tab) => {
        if (tab.kind !== 'terminal') return null
        const bot = people[tab.botId]
        if (!bot) return null
        const project = projects.find((item) => item.id === (tab.projectId ?? DEFAULT_PROJECT_ID))
        const host = hosts.find((item) => item.id === project?.hostId) ?? activeHost
        const { cwd, source } = resolveBotWorkingDir({
          tabCwd: tab.cwd,
          botCwd: bot.cwd,
          projectRootPath: project?.rootPath,
        })
        return (
          <TerminalTab
            key={tab.id}
            slot={terminalSlots[tab.id]}
            onFocusPane={() => {
              if (isSplit) setFocusedPane(tab.id === secondaryTab?.id ? 'secondary' : 'primary')
            }}
            host={host}
            botId={tab.botId}
            botName={bot.name}
            tabId={tab.id}
            tabTitle={tab.title}
            engineLabel={engineNames[bot.engine ?? 'pi'] ?? (bot.engine ?? 'pi')}
            cwd={cwd}
            source={source}
            onFollowBot={() => setTabDirectory(tab)}
            branch={tab.branch}
          />
        )
      })}
      {diagnosticsOpen && (
        <AdapterDiagnosticsDialog
          open={diagnosticsOpen}
          onOpenChange={setDiagnosticsOpen}
          hosts={hosts}
          people={people}
          preferredSessionKey={diagnosticsSessionKey}
          isMac={isMac}
        />
      )}

      {composerLightbox && (
        <ImageLightbox
          src={composerLightbox.src}
          name={composerLightbox.name}
          onClose={() => setComposerLightbox(null)}
        />
      )}
    </>
  )
}
