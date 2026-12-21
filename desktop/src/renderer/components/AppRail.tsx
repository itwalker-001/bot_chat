import { Moon, Plug, Server, Settings2, Sun } from 'lucide-react'
import type { Project } from '@shared/types'
import { ProjectRailList } from './ProjectRailList'
import { BotLibraryIcon, SkillsLibraryIcon } from './RailLibraryIcons'
import { Tooltip } from './Tooltip'
import { useWorkspaceStore } from '../store/useWorkspaceStore'

export interface AppRailProps {
  projects: Project[]
  activeProjectId: string | undefined
  streamingProjectIds: Set<string>
  skillLibraryOpen: boolean
  theme: 'light' | 'dark'
  appVersion: string
  onSetSkillLibraryOpen: (open: boolean) => void
  onOpenCreateProject: () => void
  onOpenHosts: () => void
  onOpenRelay: () => void
  onToggleTheme: () => void
  onOpenProfile: () => void
}

export function AppRail({
  projects,
  activeProjectId,
  streamingProjectIds,
  skillLibraryOpen,
  theme,
  appVersion,
  onSetSkillLibraryOpen,
  onOpenCreateProject,
  onOpenHosts,
  onOpenRelay,
  onToggleTheme,
  onOpenProfile,
}: AppRailProps) {
  const store = useWorkspaceStore.getState()

  return (
    <aside className="rail">
      {projects
        .filter((p) => p.kind === 'general')
        .map((p) => {
          const isStreaming = streamingProjectIds.has(p.id)
          return (
            <Tooltip key={p.id} content={p.name} description="新建项目时可复制的基础 Bot 模板" side="right">
              <button
                type="button"
                className={`rail-project-btn is-library is-general ${!skillLibraryOpen && activeProjectId === p.id ? 'active' : ''} ${isStreaming ? 'is-streaming' : ''}`}
                aria-label={p.name}
                onClick={() => {
                  onSetSkillLibraryOpen(false)
                  void store.switchProject(p.id)
                }}
              >
                <BotLibraryIcon size={22} />
                {isStreaming && <span className="rail-project-stream-dot" aria-hidden="true" />}
              </button>
            </Tooltip>
          )
        })}
      <Tooltip content="技能库" description="全局可复用技能库与内置技能助手" side="right">
        <button
          type="button"
          className={`rail-project-btn is-library is-skill-library ${skillLibraryOpen ? 'active' : ''}`}
          aria-label="技能库"
          onClick={() => onSetSkillLibraryOpen(true)}
        >
          <SkillsLibraryIcon size={22} />
        </button>
      </Tooltip>
      <div className="rail-divider" />
      <ProjectRailList
        projects={projects.filter((p) => p.kind === 'project')}
        activeProjectId={skillLibraryOpen ? undefined : activeProjectId}
        streamingProjectIds={streamingProjectIds}
        onSelectProject={(projectId) => {
          onSetSkillLibraryOpen(false)
          void store.switchProject(projectId)
        }}
        onReorderProjects={(projectIds) => void store.reorderProjects(projectIds)}
        onCreateProject={onOpenCreateProject}
      />
      <div className="rail-spacer" />
      <Tooltip content="远程主机" side="right">
        <button
          type="button"
          className="rail-button"
          aria-label="远程主机"
          onClick={onOpenHosts}
        >
          <Server size={19} />
        </button>
      </Tooltip>
      <Tooltip content="适配器设置" side="right">
        <button
          type="button"
          className="rail-button"
          aria-label="适配器设置"
          onClick={onOpenRelay}
        >
          <Plug size={19} />
        </button>
      </Tooltip>
      <Tooltip content={theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'} side="right">
        <button
          className="rail-button"
          aria-label="切换浅色或深色主题"
          onClick={onToggleTheme}
        >
          {theme === 'dark' ? <Sun size={19} /> : <Moon size={19} />}
        </button>
      </Tooltip>
      <Tooltip content={appVersion ? `应用设置 · v${appVersion}` : '应用设置'} side="right">
        <button
          className="rail-button"
          aria-label="应用设置"
          onClick={onOpenProfile}
        >
          <Settings2 size={19} />
        </button>
      </Tooltip>
    </aside>
  )
}
