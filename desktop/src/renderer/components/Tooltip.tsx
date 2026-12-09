import * as TooltipPrimitive from '@radix-ui/react-tooltip'
import { forwardRef, type ComponentPropsWithoutRef, type ReactElement, type ReactNode } from 'react'

interface TooltipProps extends Omit<ComponentPropsWithoutRef<typeof TooltipPrimitive.Trigger>, 'asChild' | 'children' | 'content'> {
  content: ReactNode
  side?: TooltipPrimitive.TooltipContentProps['side']
  children: ReactElement
}

export const Tooltip = forwardRef<HTMLButtonElement, TooltipProps>(function Tooltip(
  { content, side = 'top', children, ...triggerProps },
  ref
) {
  const hasContent =
    content !== null &&
    content !== undefined &&
    content !== false &&
    (typeof content !== 'string' || content.trim().length > 0)

  return (
    <TooltipPrimitive.Root open={hasContent ? undefined : false}>
      <TooltipPrimitive.Trigger ref={ref} asChild {...triggerProps}>
        {children}
      </TooltipPrimitive.Trigger>
      {hasContent && (
        <TooltipPrimitive.Portal>
          <TooltipPrimitive.Content className="app-tooltip" side={side} sideOffset={8} collisionPadding={8}>
            {content}
            <TooltipPrimitive.Arrow className="app-tooltip-arrow" />
          </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      )}
    </TooltipPrimitive.Root>
  )
})
