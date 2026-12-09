import * as TooltipPrimitive from '@radix-ui/react-tooltip'
import { forwardRef, type ComponentPropsWithoutRef, type ReactElement, type ReactNode } from 'react'

interface TooltipProps extends Omit<ComponentPropsWithoutRef<typeof TooltipPrimitive.Trigger>, 'asChild' | 'children' | 'content'> {
  content: ReactNode
  description?: ReactNode
  side?: TooltipPrimitive.TooltipContentProps['side']
  children: ReactElement
}

function hasRenderableNode(node: ReactNode): boolean {
  return (
    node !== null &&
    node !== undefined &&
    node !== false &&
    (typeof node !== 'string' || node.trim().length > 0)
  )
}

export const Tooltip = forwardRef<HTMLButtonElement, TooltipProps>(function Tooltip(
  { content, description, side = 'top', children, ...triggerProps },
  ref
) {
  const hasContent = hasRenderableNode(content)
  const hasDescription = hasRenderableNode(description)
  const hasTooltip = hasContent || hasDescription

  return (
    <TooltipPrimitive.Root open={hasTooltip ? undefined : false}>
      <TooltipPrimitive.Trigger ref={ref} asChild {...triggerProps}>
        {children}
      </TooltipPrimitive.Trigger>
      {hasTooltip && (
        <TooltipPrimitive.Portal>
          <TooltipPrimitive.Content
            className={hasDescription ? 'app-tooltip has-description' : 'app-tooltip'}
            side={side}
            sideOffset={8}
            collisionPadding={8}
          >
            {hasDescription ? (
              <>
                {hasContent && <div className="app-tooltip-title">{content}</div>}
                <div className="app-tooltip-desc">{description}</div>
              </>
            ) : (
              content
            )}
            <TooltipPrimitive.Arrow className="app-tooltip-arrow" />
          </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      )}
    </TooltipPrimitive.Root>
  )
})
