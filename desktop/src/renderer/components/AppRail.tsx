import { ArrowUpCircle, MessageCircle, Moon, Plug, Server, Settings2, Sun } from 'lucide-react'
import type { Project } from '@shared/types'
import type { UiMode } from '../store/ui-mode'
import { ProjectRailList } from './ProjectRailList'
import { BotLibraryIcon, SkillsLibraryIcon } from './RailLibraryIcons'
import { Tooltip } from './Tooltip'
import { useWorkspaceStore } from '../store/useWorkspaceStore'

export interface AppRailProps {
  uiMode: UiMode
  projects: Project[]
  activeProjectId: string | undefined
  streamingProjectIds: Set<string>
  skillLibraryOpen: boolean
  theme: 'light' | 'dark'
  appVersion: string
  hasUpdate?: boolean
  availableVersion?: string
  onSelectProject?: (projectId: string) => void
  onSetSkillLibraryOpen: (open: boolean) => void
  onOpenCreateProject: () => void
  onOpenHosts: () => void
  onOpenRelay: () => void
  onToggleTheme: () => void
  onOpenUpdate: () => void
  onOpenProfile: () => void
}

export function AppRail({
  uiMode,
  projects,
  activeProjectId,
  streamingProjectIds,
  skillLibraryOpen,
  theme,
  appVersion,
  hasUpdate = false,
  availableVersion,
  onSelectProject,
  onSetSkillLibraryOpen,
  onOpenCreateProject,
  onOpenHosts,
  onOpenRelay,
  onToggleTheme,
  onOpenUpdate,
  onOpenProfile,
}: AppRailProps) {
  const store = useWorkspaceStore.getState()
  const isSimple = uiMode === 'simple'

  const handleSelectProject = (projectId: string) => {
    onSetSkillLibraryOpen(false)
    if (onSelectProject) {
      onSelectProject(projectId)
    } else {
      void store.switchProject(projectId)
    }
  }

  return (
    <aside className="rail">
      <div className="rail-group rail-top-group">
        {projects
          .filter((p) => p.kind === 'general')
          .map((p) => {
            const isStreaming = streamingProjectIds.has(p.id)
            const label = isSimple ? '通用对话' : p.name
            const desc = isSimple ? '不绑定项目目录的通用对话' : '新建项目时可复制的基础 Bot 模板'
            return (
              <Tooltip key={p.id} content={label} description={desc} side="right">
                <button
                  type="button"
                  className={`rail-project-btn is-library is-general ${!skillLibraryOpen && activeProjectId === p.id ? 'active' : ''} ${isStreaming ? 'is-streaming' : ''}`}
                  aria-label={label}
                  onClick={() => handleSelectProject(p.id)}
                >
                  {isSimple ? <MessageCircle size={18} /> : <BotLibraryIcon size={20} />}
                  {isStreaming && <span className="rail-project-stream-dot" aria-hidden="true" />}
                </button>
              </Tooltip>
            )
          })}
        {!isSimple && (
          <Tooltip content="技能库" description="全局可复用技能库与内置技能助手" side="right">
            <button
              type="button"
              className={`rail-project-btn is-library is-skill-library ${skillLibraryOpen ? 'active' : ''}`}
              aria-label="技能库"
              onClick={() => onSetSkillLibraryOpen(true)}
            >
              <SkillsLibraryIcon size={20} />
            </button>
          </Tooltip>
        )}
      </div>
      <div className="rail-divider" />
      <ProjectRailList
        projects={projects.filter((p) => p.kind === 'project')}
        activeProjectId={skillLibraryOpen ? undefined : activeProjectId}
        streamingProjectIds={streamingProjectIds}
        onSelectProject={handleSelectProject}
        onReorderProjects={(projectIds) => void store.reorderProjects(projectIds)}
        onCreateProject={onOpenCreateProject}
      />
      <div className="rail-spacer" />
      <div className="rail-group rail-bottom-group">
        <Tooltip content="远程主机" side="right">
          <button
            type="button"
            className="rail-button"
            aria-label="远程主机"
            onClick={onOpenHosts}
          >
            <Server size={18} />
          </button>
        </Tooltip>
        <Tooltip content="适配器设置" side="right">
          <button
            type="button"
            className="rail-button"
            aria-label="适配器设置"
            onClick={onOpenRelay}
          >
            <Plug size={18} />
          </button>
        </Tooltip>
        <Tooltip content={theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'} side="right">
          <button
            className="rail-button"
            aria-label="切换浅色或深色主题"
            onClick={onToggleTheme}
          >
            {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
          </button>
        </Tooltip>
        <Tooltip
          content={
            hasUpdate && availableVersion
              ? `版本更新 · 发现新版本 v${availableVersion}`
              : appVersion
                ? `版本更新 · 当前 v${appVersion}`
                : '版本更新'
          }
          side="right"
        >
          <button
            type="button"
            className="rail-button"
            aria-label={hasUpdate && availableVersion ? `版本更新（发现新版本 v${availableVersion}）` : '版本更新'}
            onClick={onOpenUpdate}
          >
            <ArrowUpCircle size={18} />
            {hasUpdate && <span className="rail-update-dot" aria-hidden="true" />}
          </button>
        </Tooltip>
        <Tooltip content="应用设置" side="right">
          <button
            type="button"
            className="rail-button"
            aria-label="应用设置"
            onClick={onOpenProfile}
          >
            <Settings2 size={18} />
          </button>
        </Tooltip>
      </div>
    </aside>
  )
}
