import { useEffect, useState } from 'react'
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react'
import { cn } from './cn'

export type ToastTone = 'info' | 'success' | 'warning' | 'error'

export interface ToastAction {
  label: string
  onClick: () => void
}

export interface ToastOptions {
  id?: string
  tone?: ToastTone
  duration?: number
  action?: ToastAction
}

export interface ToastItem {
  id: string
  tone: ToastTone
  message: string
  duration: number
  action?: ToastAction
}

type Listener = (items: ToastItem[]) => void

const DEFAULT_DURATION = 3800
const MAX_TOASTS = 4

let toastSeq = 0
let items: ToastItem[] = []
const listeners = new Set<Listener>()
const timers = new Map<string, ReturnType<typeof setTimeout>>()

function notify() {
  const snapshot = [...items]
  listeners.forEach((fn) => fn(snapshot))
}

function scheduleDismiss(item: ToastItem) {
  const existing = timers.get(item.id)
  if (existing) clearTimeout(existing)
  if (item.duration <= 0) return
  timers.set(
    item.id,
    setTimeout(() => {
      dismissToast(item.id)
    }, item.duration),
  )
}

export function dismissToast(id: string) {
  const existing = timers.get(id)
  if (existing) {
    clearTimeout(existing)
    timers.delete(id)
  }
  const next = items.filter((t) => t.id !== id)
  if (next.length !== items.length) {
    items = next
    notify()
  }
}

export function pushToast(message: string, opts: ToastOptions = {}): string {
  const trimmed = message.trim()
  if (!trimmed) return ''
  const id = opts.id ?? `toast-${++toastSeq}`
  const item: ToastItem = {
    id,
    tone: opts.tone ?? 'info',
    message: trimmed,
    duration: opts.duration ?? DEFAULT_DURATION,
    action: opts.action,
  }
  items = [...items.filter((t) => t.id !== id), item].slice(-MAX_TOASTS)
  scheduleDismiss(item)
  notify()
  return id
}

export const toast = {
  show: pushToast,
  info: (message: string, opts?: Omit<ToastOptions, 'tone'>) => pushToast(message, { ...opts, tone: 'info' }),
  success: (message: string, opts?: Omit<ToastOptions, 'tone'>) => pushToast(message, { ...opts, tone: 'success' }),
  warning: (message: string, opts?: Omit<ToastOptions, 'tone'>) => pushToast(message, { ...opts, tone: 'warning' }),
  error: (message: string, opts?: Omit<ToastOptions, 'tone'>) => pushToast(message, { ...opts, tone: 'error', duration: opts?.duration ?? 5500 }),
  dismiss: dismissToast,
}

function ToastIcon({ tone }: { tone: ToastTone }) {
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

export function ToastHost({ className }: { className?: string }) {
  const [list, setList] = useState<ToastItem[]>(() => [...items])

  useEffect(() => {
    listeners.add(setList)
    setList([...items])
    return () => {
      listeners.delete(setList)
    }
  }, [])

  if (list.length === 0) return null

  return (
    <div className={cn('ui-toast-host', className)} aria-live="polite">
      {list.map((item) => (
        <div
          key={item.id}
          className={cn('ui-toast', `ui-toast--${item.tone}`)}
          role={item.tone === 'error' ? 'alert' : 'status'}
          onMouseEnter={() => {
            const existing = timers.get(item.id)
            if (existing) {
              clearTimeout(existing)
              timers.delete(item.id)
            }
          }}
          onMouseLeave={() => scheduleDismiss(item)}
        >
          <span className="ui-toast-icon">
            <ToastIcon tone={item.tone} />
          </span>
          <span className="ui-toast-text">{item.message}</span>
          {item.action && (
            <button
              type="button"
              className="ui-toast-action"
              onClick={() => {
                item.action?.onClick()
                dismissToast(item.id)
              }}
            >
              {item.action.label}
            </button>
          )}
          <button
            type="button"
            className="ui-toast-close"
            aria-label="关闭提示"
            onClick={() => dismissToast(item.id)}
          >
            <X size={12} />
          </button>
        </div>
      ))}
    </div>
  )
}
