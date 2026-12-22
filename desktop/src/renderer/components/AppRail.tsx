import { Bot, MessageCircle, Moon, Plug, Server, Settings2, Sparkles, Sun } from 'lucide-react'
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
  onToggleUiMode: () => void
  onSelectProject?: (projectId: string) => void
  onSetSkillLibraryOpen: (open: boolean) => void
  onOpenCreateProject: () => void
  onOpenHosts: () => void
  onOpenRelay: () => void
  onToggleTheme: () => void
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
  onToggleUiMode,
  onSelectProject,
  onSetSkillLibraryOpen,
  onOpenCreateProject,
  onOpenHosts,
  onOpenRelay,
  onToggleTheme,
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
                {isSimple ? <MessageCircle size={19} /> : <BotLibraryIcon size={22} />}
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
            <SkillsLibraryIcon size={22} />
          </button>
        </Tooltip>
      )}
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
      <Tooltip
        content={isSimple ? '切换到 Bot 模式' : '切换到简洁模式'}
        description={isSimple ? '开启多 Bot 协作、群聊、项目记忆与技能库' : '专注单对话与 CLI 终端的轻量视图'}
        side="right"
      >
        <button
          type="button"
          className={`rail-button ${isSimple ? 'active' : ''}`}
          aria-label={isSimple ? '切换到 Bot 模式' : '切换到简洁模式'}
          onClick={onToggleUiMode}
        >
          {isSimple ? <Bot size={19} /> : <Sparkles size={19} />}
        </button>
      </Tooltip>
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
