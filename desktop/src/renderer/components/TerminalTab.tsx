import { useCallback, useLayoutEffect, useState, type ComponentProps } from 'react'
import { createPortal } from 'react-dom'
import { TerminalView } from './TerminalView'

export function TerminalSlot({
  tabId,
  onSlotChange,
}: {
  tabId: string
  onSlotChange: (tabId: string, element: HTMLDivElement | null) => void
}) {
  const ref = useCallback((element: HTMLDivElement | null) => {
    onSlotChange(tabId, element)
  }, [onSlotChange, tabId])
  return <div className="terminal-slot" ref={ref} />
}

export function TerminalTab({
  slot,
  onFocusPane,
  ...terminalProps
}: ComponentProps<typeof TerminalView> & {
  slot?: HTMLDivElement
  onFocusPane: () => void
}) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null)

  useLayoutEffect(() => {
    if (!slot) return
    const element = container ?? document.createElement('div')
    // Keep the portal target stable. Moving it between panes (or parking it off-DOM)
    // must not unmount xterm or drop its subscriptions to the running PTY.
    element.className = 'terminal-slot'
    slot.appendChild(element)
    if (!container) setContainer(element)
    return () => element.remove()
  }, [container, slot])

  if (!container) return null
  return createPortal(
    <div className="terminal-slot" onMouseDown={onFocusPane}>
      <TerminalView {...terminalProps} visible={Boolean(slot)} />
    </div>,
    container,
  )
}
