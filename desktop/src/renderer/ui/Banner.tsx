import type { HTMLAttributes, ReactNode } from 'react'
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react'
import { cn } from './cn'

export type BannerTone = 'info' | 'success' | 'warning' | 'error'

export interface BannerProps extends HTMLAttributes<HTMLDivElement> {
  tone?: BannerTone
  icon?: ReactNode
  actions?: ReactNode
  onClose?: () => void
  closeLabel?: string
}

function DefaultBannerIcon({ tone }: { tone: BannerTone }) {
  switch (tone) {
    case 'success':
      return <CheckCircle2 size={14} aria-hidden="true" />
    case 'warning':
      return <AlertTriangle size={14} aria-hidden="true" />
    case 'error':
      return <AlertCircle size={14} aria-hidden="true" />
    default:
      return <Info size={14} aria-hidden="true" />
  }
}

export function Banner({
  tone = 'info',
  icon,
  actions,
  onClose,
  closeLabel = '关闭提示',
  className,
  children,
  ...props
}: BannerProps) {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn('ui-banner', `ui-banner--${tone}`, className)}
      {...props}
    >
      <span className="ui-banner-icon">{icon ?? <DefaultBannerIcon tone={tone} />}</span>
      <div className="ui-banner-body">{children}</div>
      {actions && <div className="ui-banner-actions">{actions}</div>}
      {onClose && (
        <button type="button" className="ui-banner-close" aria-label={closeLabel} onClick={onClose}>
          <X size={12} />
        </button>
      )}
    </div>
  )
}
