import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { MessageCircle, TerminalSquare, X } from 'lucide-react'
import type { DirectTab } from '@shared/types'
import { ActivityWave } from './Avatars'
import { Tooltip } from './Tooltip'

interface DirectTabListProps {
  tabs: DirectTab[]
  primaryTabId?: string
  secondaryTabId?: string
  isSplit: boolean
  focusedPane: 'primary' | 'secondary'
  streamingTabIds: Set<string>
  editingTabId: string | null
  editingTabTitle: string
  onSelectTab: (tabId: string) => void
  onStartRename: (tab: DirectTab) => void
  onChangeEditingTitle: (title: string) => void
  onCommitRename: () => void
  onCancelRename: () => void
  onContextMenu: (tabId: string, x: number, y: number) => void
  onCloseTab: (tabId: string) => void
  onReorderTabs: (tabIds: string[]) => void
}

interface TabDragState {
  tabId: string
  fromIndex: number
  dropIndex: number
  ghostLeft: number
  ghostTop: number
  ghostWidth: number
}

const DRAG_THRESHOLD_PX = 5
const EDGE_SCROLL_ZONE_PX = 36
const EDGE_SCROLL_STEP_PX = 10

export function DirectTabList({
  tabs,
  primaryTabId,
  secondaryTabId,
  isSplit,
  focusedPane,
  streamingTabIds,
  editingTabId,
  editingTabTitle,
  onSelectTab,
  onStartRename,
  onChangeEditingTitle,
  onCommitRename,
  onCancelRename,
  onContextMenu,
  onCloseTab,
  onReorderTabs,
}: DirectTabListProps) {
  const [dragState, setDragState] = useState<TabDragState | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const tabRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  const suppressClickRef = useRef(false)
  const cleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    return () => {
      cleanupRef.current?.()
    }
  }, [])

  // Cancel any active drag if the user enters rename mode or tab count drops to 1.
  useEffect(() => {
    if (editingTabId || tabs.length <= 1) {
      cleanupRef.current?.()
    }
  }, [editingTabId, tabs.length])

  const computeDropIndex = (clientX: number, currentTabs: DirectTab[]): number => {
    for (let i = 0; i < currentTabs.length; i += 1) {
      const el = tabRefs.current.get(currentTabs[i].id)
      if (!el) continue
      const rect = el.getBoundingClientRect()
      if (clientX < rect.left + rect.width / 2) {
        return i
      }
    }
    return currentTabs.length
  }

  const startDragSession = (e: ReactPointerEvent<HTMLDivElement>, tab: DirectTab, fromIndex: number) => {
    if (e.button !== 0 || tabs.length <= 1 || editingTabId === tab.id) return
    const targetNode = e.target as HTMLElement | null
    if (targetNode?.closest('button, input')) return

    cleanupRef.current?.()

    const targetEl = e.currentTarget
    const pointerId = e.pointerId
    const initialRect = targetEl.getBoundingClientRect()
    const startX = e.clientX
    const startY = e.clientY
    const offsetX = e.clientX - initialRect.left
    const ghostTop = initialRect.top
    const ghostWidth = initialRect.width
    const currentTabs = tabs

    let dragging = false
    let latestDropIndex = fromIndex

    const teardown = (commit: boolean) => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onCancel)
      cleanupRef.current = null
      document.body.classList.remove('is-dragging-tab')
      try {
        if (targetEl.hasPointerCapture(pointerId)) {
          targetEl.releasePointerCapture(pointerId)
        }
      } catch {
        // ignore release errors if element unmounted
      }

      const wasDragging = dragging
      dragging = false
      setDragState(null)

      if (wasDragging) {
        suppressClickRef.current = true
        window.setTimeout(() => {
          suppressClickRef.current = false
        }, 0)

        if (commit && latestDropIndex !== fromIndex && latestDropIndex !== fromIndex + 1) {
          const nextIds = currentTabs.map((t) => t.id)
          const [moved] = nextIds.splice(fromIndex, 1)
          const insertAt = latestDropIndex > fromIndex ? latestDropIndex - 1 : latestDropIndex
          nextIds.splice(insertAt, 0, moved)
          onReorderTabs(nextIds)
        }
      }
    }

    const onPointerMove = (ev: PointerEvent) => {
      if (!dragging) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD_PX) {
          return
        }
        dragging = true
        document.body.classList.add('is-dragging-tab')
        try {
          targetEl.setPointerCapture(pointerId)
        } catch {
          // non-fatal
        }
      }

      ev.preventDefault()

      // Smoothly nudge horizontal scroll when dragging near left/right edge of the tab bar.
      const scroller = containerRef.current
      if (scroller && scroller.scrollWidth > scroller.clientWidth) {
        const box = scroller.getBoundingClientRect()
        if (ev.clientX < box.left + EDGE_SCROLL_ZONE_PX) {
          scroller.scrollLeft -= EDGE_SCROLL_STEP_PX
        } else if (ev.clientX > box.right - EDGE_SCROLL_ZONE_PX) {
          scroller.scrollLeft += EDGE_SCROLL_STEP_PX
        }
      }

      latestDropIndex = computeDropIndex(ev.clientX, currentTabs)
      setDragState({
        tabId: tab.id,
        fromIndex,
        dropIndex: latestDropIndex,
        ghostLeft: ev.clientX - offsetX,
        ghostTop,
        ghostWidth,
      })
    }

    const onPointerUp = () => teardown(true)
    const onCancel = () => teardown(false)
    const onKeyDown = (ev: globalThis.KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        teardown(false)
      }
    }

    window.addEventListener('pointermove', onPointerMove, { passive: false })
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onCancel)
    cleanupRef.current = () => teardown(false)
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>, tab: DirectTab, index: number) => {
    if (editingTabId === tab.id || e.target instanceof HTMLInputElement) return
    if (!e.altKey || tabs.length <= 1) return
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    const targetIndex = e.key === 'ArrowLeft' ? index - 1 : index + 1
    if (targetIndex < 0 || targetIndex >= tabs.length) return
    e.preventDefault()
    const nextIds = tabs.map((t) => t.id)
    const [moved] = nextIds.splice(index, 1)
    nextIds.splice(targetIndex, 0, moved)
    onReorderTabs(nextIds)
  }

  const hasEffectiveMove =
    dragState !== null &&
    dragState.dropIndex !== dragState.fromIndex &&
    dragState.dropIndex !== dragState.fromIndex + 1

  const draggingTab = dragState ? tabs.find((t) => t.id === dragState.tabId) : null
  const draggingBusy = draggingTab ? streamingTabIds.has(draggingTab.id) : false

  return (
    <div ref={containerRef} className={`direct-tabs ${dragState ? 'is-reordering' : ''}`}>
      {tabs.map((tab, index) => {
        const isPrimary = primaryTabId === tab.id
        const isSecondary = secondaryTabId === tab.id
        const isCurrentFocused =
          (isPrimary && (!isSplit || focusedPane === 'primary')) ||
          (isSecondary && focusedPane === 'secondary')
        const isTabBusy = streamingTabIds.has(tab.id)
        const isDragging = dragState?.tabId === tab.id
        const showIndicatorBefore = hasEffectiveMove && dragState?.dropIndex === index
        const showIndicatorAfter =
          hasEffectiveMove && index === tabs.length - 1 && dragState?.dropIndex === tabs.length

        return (
          <div key={tab.id} className="direct-tab-slot">
            {showIndicatorBefore && <div className="direct-tab-drop-indicator is-before" aria-hidden="true" />}
            <Tooltip content={tabs.length > 1 ? '双击重命名 · 拖动调整顺序' : '双击重命名聊天'}>
              <div
                ref={(el) => {
                  if (el) tabRefs.current.set(tab.id, el)
                  else tabRefs.current.delete(tab.id)
                }}
                role="tab"
                tabIndex={0}
                aria-selected={isPrimary || isSecondary}
                className={`direct-tab ${isCurrentFocused ? 'tab-active' : isPrimary || isSecondary ? 'tab-visible' : ''} ${isTabBusy ? 'is-streaming' : ''} ${isDragging ? 'is-dragging' : ''}`}
                onPointerDown={(e) => startDragSession(e, tab, index)}
                onKeyDown={(e) => handleKeyDown(e, tab, index)}
                onClick={() => {
                  if (suppressClickRef.current) {
                    suppressClickRef.current = false
                    return
                  }
                  onSelectTab(tab.id)
                }}
                onDoubleClick={() => onStartRename(tab)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  onContextMenu(tab.id, e.clientX, e.clientY)
                }}
              >
                {isTabBusy ? (
                  <ActivityWave size={11} className="tab-stream-wave" />
                ) : tab.kind === 'terminal' ? (
                  <TerminalSquare size={13} />
                ) : (
                  <MessageCircle size={13} />
                )}
                {editingTabId === tab.id ? (
                  <input
                    className="tab-rename-input"
                    autoFocus
                    value={editingTabTitle}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => onChangeEditingTitle(e.target.value)}
                    onBlur={onCommitRename}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') onCommitRename()
                      else if (e.key === 'Escape') onCancelRename()
                    }}
                  />
                ) : (
                  <span className="direct-tab-title">{tab.title}</span>
                )}
                {isSplit && (isPrimary || isSecondary) && (
                  <span className="pane-badge">{isPrimary ? '左' : '右'}</span>
                )}
                {tabs.length > 1 && (
                  <Tooltip content="关闭标签页" description="聊天保留在历史中">
                    <button
                      type="button"
                      className="direct-tab-close"
                      aria-label={`关闭标签页 ${tab.title}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        onCloseTab(tab.id)
                      }}
                    >
                      <X size={12} />
                    </button>
                  </Tooltip>
                )}
              </div>
            </Tooltip>
            {showIndicatorAfter && <div className="direct-tab-drop-indicator is-after" aria-hidden="true" />}
          </div>
        )
      })}

      {dragState &&
        draggingTab &&
        createPortal(
          <div
            className="direct-tab direct-tab-ghost"
            style={{
              left: `${dragState.ghostLeft}px`,
              top: `${dragState.ghostTop}px`,
              width: `${dragState.ghostWidth}px`,
            }}
            aria-hidden="true"
          >
            {draggingBusy ? (
              <ActivityWave size={11} className="tab-stream-wave" />
            ) : draggingTab.kind === 'terminal' ? (
              <TerminalSquare size={13} />
            ) : (
              <MessageCircle size={13} />
            )}
            <span className="direct-tab-title">{draggingTab.title}</span>
          </div>,
          document.body,
        )}
    </div>
  )
}
