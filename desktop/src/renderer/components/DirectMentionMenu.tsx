import { BookOpen, Server, Sparkles } from 'lucide-react'
import type { BotSkillInfo } from '@shared/ipc'

export interface DirectMemoryOption {
  name: string
  detail: string
}

export interface DirectHostOption {
  id: string
  name: string
  address?: string
  host?: string
}

export interface DirectMentionMenuProps {
  skillOptions: BotSkillInfo[]
  memoryOptions: DirectMemoryOption[]
  hostOptions: DirectHostOption[]
  activeIndex: number
  onHoverIndex: (index: number) => void
  onSelectSkill: (skillName: string) => void
  onSelectMemory: (memoryName: string) => void
  onSelectHost: (hostId: string) => void
}

export function DirectMentionMenu({
  skillOptions,
  memoryOptions,
  hostOptions,
  activeIndex,
  onHoverIndex,
  onSelectSkill,
  onSelectMemory,
  onSelectHost,
}: DirectMentionMenuProps) {
  const totalCount = skillOptions.length + memoryOptions.length + hostOptions.length
  if (totalCount === 0) return null
  const clampedIndex = Math.min(activeIndex, totalCount - 1)

  return (
    <div className="mention-menu" role="listbox" aria-label="快捷提及">
      {skillOptions.length > 0 && (
        <>
          <div className="mention-title">专属技能</div>
          {skillOptions.map((skill, sIndex) => {
            const active = sIndex === clampedIndex
            return (
              <button
                key={`skill:${skill.name}`}
                type="button"
                role="option"
                aria-selected={active}
                title={skill.description ? `${skill.name}\n${skill.description}` : skill.name}
                className={`mention-skill-item${active ? ' mention-active' : ''}`}
                onMouseEnter={() => onHoverIndex(sIndex)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onSelectSkill(skill.name)}
              >
                <span className="mention-skill-icon" aria-hidden="true">
                  <Sparkles size={14} />
                </span>
                <span className="mention-skill-name">{skill.name}</span>
              </button>
            )
          })}
        </>
      )}
      {memoryOptions.length > 0 && (
        <>
          <div className="mention-title">记忆目标</div>
          {memoryOptions.map((option, index) => {
            const flatIndex = skillOptions.length + index
            const active = flatIndex === clampedIndex
            return (
              <button
                key={`mem:${option.name}`}
                type="button"
                role="option"
                aria-selected={active}
                className={active ? 'mention-active' : ''}
                onMouseEnter={() => onHoverIndex(flatIndex)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onSelectMemory(option.name)}
              >
                <BookOpen size={14} />
                <span>{option.name}</span>
                <span className="mention-role">{option.detail}</span>
              </button>
            )
          })}
        </>
      )}
      {hostOptions.length > 0 && (
        <>
          <div className="mention-title">临时授权主机</div>
          {hostOptions.map((host, hIndex) => {
            const flatIndex = skillOptions.length + memoryOptions.length + hIndex
            const active = flatIndex === clampedIndex
            return (
              <button
                key={`host:${host.id}`}
                type="button"
                role="option"
                aria-selected={active}
                className={active ? 'mention-active' : ''}
                onMouseEnter={() => onHoverIndex(flatIndex)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onSelectHost(host.id)}
              >
                <Server size={14} />
                <span>@主机:{host.name}</span>
                <span className="mention-role">{host.address || host.host || ''}</span>
              </button>
            )
          })}
        </>
      )}
    </div>
  )
}
