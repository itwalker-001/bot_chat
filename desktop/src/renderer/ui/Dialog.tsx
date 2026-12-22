import { useEffect, useState, type ReactNode } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { Maximize2, Minimize2, X } from 'lucide-react'
import { cn } from './cn'
import { Button, IconButton } from './Button'
import { toast } from './Toast'

export type DialogSize = 'sm' | 'md' | 'lg' | 'wide'

export interface UiDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  size?: DialogSize
  fullscreen?: boolean
  onToggleFullscreen?: () => void
  headerActions?: ReactNode
  footer?: ReactNode
  overlayClassName?: string
  contentClassName?: string
  bodyClassName?: string
  children?: ReactNode
}

export function UiDialog({
  open,
  onOpenChange,
  title,
  description,
  size = 'md',
  fullscreen = false,
  onToggleFullscreen,
  headerActions,
  footer,
  overlayClassName,
  contentClassName,
  bodyClassName,
  children,
}: UiDialogProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={cn('dialog-overlay', overlayClassName)} />
        <DialogPrimitive.Content
          className={cn(
            'dialog',
            'ui-dialog',
            `ui-dialog--${size}`,
            fullscreen && 'is-fullscreen',
            contentClassName,
          )}
        >
          <div className="dialog-head ui-dialog-head">
            <div className="ui-dialog-heading">
              <DialogPrimitive.Title>{title}</DialogPrimitive.Title>
              {description && <DialogPrimitive.Description>{description}</DialogPrimitive.Description>}
            </div>
            <div className="ui-dialog-head-actions">
              {headerActions}
              {onToggleFullscreen && (
                <IconButton
                  size="md"
                  aria-label={fullscreen ? '退出全屏' : '全屏显示'}
                  onClick={onToggleFullscreen}
                >
                  {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                </IconButton>
              )}
              <DialogPrimitive.Close asChild>
                <IconButton size="md" aria-label="关闭">
                  <X size={16} />
                </IconButton>
              </DialogPrimitive.Close>
            </div>
          </div>
          {children && <div className={cn('ui-dialog-body', bodyClassName)}>{children}</div>}
          {footer && <div className="dialog-actions ui-dialog-footer">{footer}</div>}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

export interface ConfirmDialogState {
  title: string
  description: string
  confirmLabel?: string
  cancelLabel?: string
  confirmTone?: 'danger' | 'primary'
  onConfirm: () => void | Promise<void>
}

export function ConfirmDialog({
  dialog,
  onClose,
}: {
  dialog: ConfirmDialogState | null
  onClose: () => void
}) {
  const [submitting, setSubmitting] = useState(false)

  return (
    <DialogPrimitive.Root
      open={Boolean(dialog)}
      onOpenChange={(open) => {
        if (!open && !submitting) onClose()
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="dialog-overlay confirm-overlay" />
        <DialogPrimitive.Content className="dialog confirm-dialog">
          <div className="dialog-head">
            <div>
              <DialogPrimitive.Title>{dialog?.title}</DialogPrimitive.Title>
              <DialogPrimitive.Description>{dialog?.description}</DialogPrimitive.Description>
            </div>
            <DialogPrimitive.Close asChild>
              <IconButton size="md" aria-label="关闭" disabled={submitting}>
                <X size={16} />
              </IconButton>
            </DialogPrimitive.Close>
          </div>
          <div className="dialog-actions">
            <Button variant="secondary" size="md" disabled={submitting} onClick={onClose}>
              {dialog?.cancelLabel ?? '取消'}
            </Button>
            <Button
              variant={dialog?.confirmTone === 'primary' ? 'primary' : 'danger-solid'}
              size="md"
              loading={submitting}
              onClick={() => {
                if (!dialog) return
                try {
                  const res = dialog.onConfirm()
                  if (res && typeof (res as Promise<void>).then === 'function') {
                    setSubmitting(true)
                    void (res as Promise<void>)
                      .catch((err) => {
                        toast.error(err instanceof Error ? err.message : String(err))
                      })
                      .finally(() => {
                        setSubmitting(false)
                        onClose()
                      })
                  } else {
                    onClose()
                  }
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err))
                  onClose()
                }
              }}
            >
              {dialog?.confirmLabel ?? '确认'}
            </Button>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

/* Imperative confirm() service so callers don't have to drill onRequestConfirm props */
export interface ConfirmOptions {
  title: string
  description: string
  confirmLabel?: string
  cancelLabel?: string
  confirmTone?: 'danger' | 'primary'
  /** Optional async/sync action executed inside the dialog with loading state before closing. */
  onConfirm?: () => void | Promise<void>
}

type PendingConfirm = {
  options: ConfirmOptions
  resolve: (confirmed: boolean) => void
}

let activeConfirm: PendingConfirm | null = null
const confirmListeners = new Set<(pending: PendingConfirm | null) => void>()

function emitConfirm() {
  confirmListeners.forEach((fn) => fn(activeConfirm))
}

export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  if (activeConfirm) {
    activeConfirm.resolve(false)
  }
  return new Promise<boolean>((resolve) => {
    activeConfirm = { options, resolve }
    emitConfirm()
  })
}

export function ConfirmHost() {
  const [pending, setPending] = useState<PendingConfirm | null>(activeConfirm)

  useEffect(() => {
    confirmListeners.add(setPending)
    return () => {
      confirmListeners.delete(setPending)
    }
  }, [])

  const finish = (accepted: boolean) => {
    const current = activeConfirm
    activeConfirm = null
    emitConfirm()
    current?.resolve(accepted)
  }

  return (
    <ConfirmDialog
      dialog={
        pending
          ? {
              ...pending.options,
              onConfirm: async () => {
                if (pending.options.onConfirm) {
                  try {
                    await pending.options.onConfirm()
                    finish(true)
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : String(err))
                    finish(false)
                  }
                } else {
                  finish(true)
                }
              },
            }
          : null
      }
      onClose={() => finish(false)}
    />
  )
}
