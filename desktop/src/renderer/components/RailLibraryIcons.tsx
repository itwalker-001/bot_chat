/**
 * 侧栏「Bot 库」「技能库」入口的单色线稿图标。
 * 颜色跟随 `currentColor`：默认灰、选中紫，由 `.rail-project-btn.is-library` 的样式控制。
 * 规格：24 网格、stroke-width 1.9、圆头圆角、默认 22px。
 */

interface RailLibraryIconProps {
  size?: number
}

export function BotLibraryIcon({ size = 22 }: RailLibraryIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M7.5 4.5h9" />
      <rect x="4" y="8" width="16" height="12.5" rx="3.2" />
      <path d="M2 14h2" />
      <path d="M20 14h2" />
      <path d="M9.5 13.5v1.8" />
      <path d="M14.5 13.5v1.8" />
    </svg>
  )
}

export function SkillsLibraryIcon({ size = 22 }: RailLibraryIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 6.5h3.6a2.3 2.3 0 1 1 4.4 0H16.5A1.5 1.5 0 0 1 18 8v3.1a2.3 2.3 0 1 1 0 4.4V19a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19V8A1.5 1.5 0 0 1 5 6.5Z" />
    </svg>
  )
}
