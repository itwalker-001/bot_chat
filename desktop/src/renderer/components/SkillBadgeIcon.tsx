import {
  BookOpen,
  Code2,
  Cpu,
  Database,
  FileText,
  Globe,
  Layers,
  Layout,
  Palette,
  PenTool,
  ShieldCheck,
  Sparkles,
  Terminal,
  Wrench,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import type { BotSkillInfo } from '../../shared/ipc'

export const SUGGESTED_SKILL_CATEGORIES = [
  '研发',
  '文档办公',
  '产品运营',
  '运维',
  '数据分析',
  '内容创作',
] as const

export const SKILL_ICON_OPTIONS: Array<{ id: string; label: string; Icon: LucideIcon }> = [
  { id: 'code', label: '代码', Icon: Code2 },
  { id: 'pen', label: '写作', Icon: PenTool },
  { id: 'file', label: '文档', Icon: FileText },
  { id: 'terminal', label: '终端', Icon: Terminal },
  { id: 'database', label: '数据', Icon: Database },
  { id: 'sparkles', label: '智能', Icon: Sparkles },
  { id: 'layout', label: '界面', Icon: Layout },
  { id: 'shield', label: '安全', Icon: ShieldCheck },
  { id: 'wrench', label: '工具', Icon: Wrench },
  { id: 'globe', label: '网络', Icon: Globe },
  { id: 'palette', label: '设计', Icon: Palette },
  { id: 'cpu', label: '系统', Icon: Cpu },
  { id: 'layers', label: '架构', Icon: Layers },
  { id: 'book', label: '知识', Icon: BookOpen },
  { id: 'zap', label: '效率', Icon: Zap },
]

export const SKILL_COLOR_OPTIONS = [
  { id: 'emerald', label: '青绿' },
  { id: 'amber', label: '暖黄' },
  { id: 'sky', label: '晴蓝' },
  { id: 'violet', label: '淡紫' },
  { id: 'rose', label: '玫红' },
  { id: 'teal', label: '薄荷' },
  { id: 'indigo', label: '靛蓝' },
  { id: 'orange', label: '暖橙' },
  { id: 'slate', label: '雾灰' },
] as const

const ICON_MAP = new Map<string, LucideIcon>(SKILL_ICON_OPTIONS.map((o) => [o.id, o.Icon]))

function hashString(input: string): number {
  let h = 0
  for (let i = 0; i < input.length; i++) {
    h = (h * 31 + input.charCodeAt(i)) >>> 0
  }
  return h
}

export function getSkillCategory(skill: Pick<BotSkillInfo, 'category'>): string {
  return skill.category?.trim() || ''
}

function matchCategoryTheme(skill: Pick<BotSkillInfo, 'name' | 'displayName' | 'description' | 'category'>): string {
  const text = `${skill.category ?? ''} ${skill.name} ${skill.displayName ?? ''} ${skill.description}`.toLowerCase()
  if (/doc|pdf|ppt|excel|word|markdown|文档|办公|表格|汇报|周报/.test(text)) return 'doc'
  if (/write|story|blog|article|copy|写作|文案|文章|故事|创作/.test(text)) return 'write'
  if (/ops|deploy|docker|k8s|nginx|ssh|linux|server|运维|部署|监控|发布/.test(text)) return 'ops'
  if (/data|sql|chart|metric|analytics|分析|报表|数据/.test(text)) return 'data'
  if (/product|prd|growth|marketing|design|运营|产品|需求|原型|设计/.test(text)) return 'product'
  if (/code|git|dev|react|vue|css|web|api|test|bug|pr|review|ui|开发|研发|前端|后端|代码|架构|性能|安全/.test(text)) return 'dev'
  return ''
}

export function resolveSkillIconId(skill: Pick<BotSkillInfo, 'name' | 'displayName' | 'description' | 'category' | 'icon'>): string {
  if (skill.icon && ICON_MAP.has(skill.icon)) return skill.icon
  const theme = matchCategoryTheme(skill)
  if (theme === 'dev') return 'code'
  if (theme === 'write') return 'pen'
  if (theme === 'doc') return 'file'
  if (theme === 'ops') return 'terminal'
  if (theme === 'data') return 'database'
  if (theme === 'product') return 'layout'
  const fallbackIcons = ['sparkles', 'wrench', 'layers', 'book', 'zap']
  return fallbackIcons[hashString(skill.name) % fallbackIcons.length]
}

export function resolveSkillColorId(skill: Pick<BotSkillInfo, 'name' | 'displayName' | 'description' | 'category' | 'color'>): string {
  if (skill.color && SKILL_COLOR_OPTIONS.some((c) => c.id === skill.color)) return skill.color
  const theme = matchCategoryTheme(skill)
  if (theme === 'dev') return 'emerald'
  if (theme === 'write') return 'amber'
  if (theme === 'doc') return 'sky'
  if (theme === 'ops') return 'violet'
  if (theme === 'data') return 'indigo'
  if (theme === 'product') return 'orange'
  return SKILL_COLOR_OPTIONS[hashString(skill.name) % SKILL_COLOR_OPTIONS.length].id
}

export function SkillBadgeIcon({
  skill,
  size = 18,
}: {
  skill: Pick<BotSkillInfo, 'name' | 'displayName' | 'description' | 'category' | 'icon' | 'color'>
  size?: number
}) {
  const iconId = resolveSkillIconId(skill)
  const colorId = resolveSkillColorId(skill)
  const Icon = ICON_MAP.get(iconId) ?? Code2
  return (
    <span className={`skill-card-logo skill-logo-${colorId}`} aria-hidden="true">
      <Icon size={size} strokeWidth={2} />
    </span>
  )
}
