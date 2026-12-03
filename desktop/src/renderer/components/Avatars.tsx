import { createContext, useContext } from 'react'
import BoringAvatar from 'boring-avatars'
import {
  Code2,
  Coffee,
  Compass,
  Flower2,
  Hash,
  Heart,
  Music2,
  Palette,
  Rocket,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import type { Accessory, Conversation, HostConfig, Person } from '@shared/types'

export const PeopleContext = createContext<Record<string, Person>>({})

export const avatarColors = ['#27272a', '#5e6ad2', '#818cf8', '#e4e4e7', '#f59e0b']

export const avatarStyles = [
  {
    id: 'beam',
    label: '表情',
    seeds: ['moss', 'coral', 'sky', 'sunny', 'mint', 'ink', 'sora', 'luna', 'ember', 'willow', 'nova', 'pixel'],
  },
] as const

export const accessories: { id: Accessory; label: string; icon: typeof Sparkles | null }[] = [
  { id: 'none', label: '无配饰', icon: null },
  { id: 'code', label: '代码', icon: Code2 },
  { id: 'shield', label: '守护', icon: ShieldCheck },
  { id: 'sparkle', label: '灵感', icon: Sparkles },
  { id: 'rocket', label: '启程', icon: Rocket },
  { id: 'palette', label: '创意', icon: Palette },
  { id: 'flower', label: '花朵', icon: Flower2 },
  { id: 'music', label: '音乐', icon: Music2 },
  { id: 'coffee', label: '咖啡', icon: Coffee },
  { id: 'heart', label: '爱心', icon: Heart },
  { id: 'compass', label: '探索', icon: Compass },
]

export function GeneratedAvatar({ preset }: { preset: string }) {
  const [style, seed] = preset.includes(':') ? preset.split(':', 2) : ['beam', preset]
  const variant = (['beam', 'sunset', 'bauhaus', 'marble'] as const).find((v) => v === style) ?? 'beam'
  return <BoringAvatar name={seed || 'moss'} variant={variant} size="100%" square colors={avatarColors} />
}

export function Avatar({ id, size = 'normal' }: { id: string; size?: 'normal' | 'small' }) {
  const p = useContext(PeopleContext)[id]
  const Badge = accessories.find((a) => a.id === p?.accessory)?.icon
  return (
    <span className={`avatar-shell ${size === 'small' ? 'avatar-shell-small' : ''}`} title={p?.name}>
      {p?.logo ? (
        <img className="avatar-image" src={p.logo} alt="" />
      ) : p?.id === 'me' && !p.avatarSeed ? (
        <span className="avatar self">{p.initials}</span>
      ) : (
        <GeneratedAvatar preset={p?.avatarSeed ?? p?.id ?? id} />
      )}
      {Badge && (
        <span className={`avatar-badge accessory-badge accessory-${p?.accessory}`}>
          <Badge size={size === 'small' ? 12 : 13} strokeWidth={2.4} />
        </span>
      )}
    </span>
  )
}

export function GroupAvatar({ group, size = 'normal' }: { group: Conversation; size?: 'normal' | 'small' }) {
  return (
    <span className={`avatar-shell group-shell ${size === 'small' ? 'avatar-shell-small' : ''}`}>
      {group.logo ? (
        <img className="avatar-image" src={group.logo} alt="" />
      ) : (
        <span className="group-avatar">
          <Hash size={size === 'small' ? 16 : 21} />
        </span>
      )}
    </span>
  )
}

export function HostAvatar({ host, size = 'small' }: { host: HostConfig; size?: 'small' | 'mini' }) {
  return (
    <span className={`avatar-shell ${size === 'mini' ? 'avatar-shell-mini' : 'avatar-shell-small'}`}>
      {host.profileLogo ? (
        <img className="avatar-image" src={host.profileLogo} alt="" />
      ) : !host.profileAvatarSeed ? (
        <span className="avatar self">{host.profileInitials ?? Array.from(host.name)[0] ?? '主'}</span>
      ) : (
        <GeneratedAvatar preset={host.profileAvatarSeed} />
      )}
    </span>
  )
}

export function ActivitySpinner({ size = 13, className = '' }: { size?: number; className?: string }) {
  return (
    <span
      className={`activity-spinner ${className}`.trim()}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 16 16" width={size} height={size} fill="none">
        <circle cx="8" cy="8" r="6" stroke="currentColor" strokeOpacity="0.2" strokeWidth="1.9" />
        <path
          d="M14 8a6 6 0 0 0-6-6"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
        />
      </svg>
    </span>
  )
}

export function ActivityWave({ size = 13, className = '' }: { size?: number; className?: string }) {
  return (
    <span
      className={`activity-wave ${className}`.trim()}
      style={{ height: size }}
      aria-hidden="true"
    >
      <i />
      <i />
      <i />
    </span>
  )
}

export function AvatarChoices({
  selected,
  onSelect,
  allowInitials = false,
}: {
  selected?: string
  onSelect: (preset: string) => void
  allowInitials?: boolean
}) {
  return (
    <div className="avatar-library" role="group" aria-label="头像库">
      {allowInitials && (
        <button
          type="button"
          className={`avatar-choice ${!selected ? 'chosen-avatar' : ''}`}
          title="文字头像"
          aria-label="文字头像"
          aria-pressed={!selected}
          onClick={() => onSelect('')}
        >
          <span className="avatar self">我</span>
        </button>
      )}
      {avatarStyles.map((style) => (
        <div className="avatar-family" key={style.id}>
          <div className="library-caption">{style.label}</div>
          <div className="avatar-choices">
            {style.seeds.map((seed) => {
              const preset = `${style.id}:${seed}`
              const chosen = selected === preset || (style.id === 'beam' && selected === seed)
              return (
                <button
                  type="button"
                  key={preset}
                  className={`avatar-choice ${chosen ? 'chosen-avatar' : ''}`}
                  title={`${style.label} ${seed}`}
                  aria-label={`${style.label} ${seed}`}
                  aria-pressed={chosen}
                  onClick={() => onSelect(preset)}
                >
                  <GeneratedAvatar preset={preset} />
                </button>
              )
            })}
          </div>
        </div>
      ))}
    </div>
  )
}
