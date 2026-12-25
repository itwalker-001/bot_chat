import { useCallback, useEffect, useRef, useState, type ReactNode, type UIEvent } from 'react'
import { ArrowDown } from 'lucide-react'
import {
  beginJumpToBottom,
  createInitialScrollToBottomState,
  evaluateScrollToBottom,
  getDistanceFromBottom,
  HIDE_NEAR_BOTTOM_PX,
  type ScrollToBottomState,
} from '../store/scroll-to-bottom'

export interface MessagesViewportProps {
  /** Changes when switching conversation or tab to reset scroll button visibility. */
  resetKey: string
  /** Callback to expose the underlying `.messages` scroll element to parent refs. */
  scrollContainerRef?: (el: HTMLDivElement | null) => void
  /** Optional scroll handler invoked alongside scroll-to-bottom tracking. */
  onScroll?: (e: UIEvent<HTMLDivElement>) => void
  children: ReactNode
}

export function MessagesViewport({
  resetKey,
  scrollContainerRef,
  onScroll,
  children,
}: MessagesViewportProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const stateRef = useRef<ScrollToBottomState>(createInitialScrollToBottomState())
  const jumpTimerRef = useRef<number | null>(null)
  const [showScrollBottom, setShowScrollBottom] = useState(false)

  const clearJumpTimer = useCallback(() => {
    if (jumpTimerRef.current !== null) {
      window.clearTimeout(jumpTimerRef.current)
      jumpTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    clearJumpTimer()
    stateRef.current = createInitialScrollToBottomState()
    setShowScrollBottom(false)
  }, [resetKey, clearJumpTimer])

  useEffect(() => clearJumpTimer, [clearJumpTimer])

  const setRef = useCallback(
    (el: HTMLDivElement | null) => {
      containerRef.current = el
      scrollContainerRef?.(el)
    },
    [scrollContainerRef],
  )

  const handleScroll = useCallback(
    (e: UIEvent<HTMLDivElement>) => {
      const el = e.currentTarget
      const next = evaluateScrollToBottom(stateRef.current, {
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        timestamp: performance.now(),
      })
      stateRef.current = next
      if (!next.jumping) {
        clearJumpTimer()
      }
      setShowScrollBottom((prev) => (prev === next.visible ? prev : next.visible))
      onScroll?.(e)
    },
    [onScroll, clearJumpTimer],
  )

  const handleJumpToBottom = useCallback(() => {
    const el = containerRef.current
    if (!el) return
    clearJumpTimer()
    stateRef.current = beginJumpToBottom(stateRef.current)
    setShowScrollBottom(false)
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    jumpTimerRef.current = window.setTimeout(() => {
      jumpTimerRef.current = null
      const current = containerRef.current
      if (!current) return
      const distance = getDistanceFromBottom(current)
      if (distance > HIDE_NEAR_BOTTOM_PX) {
        // Ensure we land at the very bottom if new content streamed in during smooth scroll
        current.scrollTop = current.scrollHeight
      }
      stateRef.current = {
        visible: false,
        jumping: false,
        lastScrollTop: current.scrollTop,
        lastTimestamp: performance.now(),
      }
    }, 550)
  }, [clearJumpTimer])

  return (
    <div className="messages-viewport">
      <div className="messages" ref={setRef} onScroll={handleScroll}>
        {children}
      </div>
      {showScrollBottom && (
        <div className="scroll-to-bottom-anchor">
          <button
            type="button"
            className="scroll-to-bottom-btn"
            aria-label="回到底部"
            title="回到最新底部"
            onClick={handleJumpToBottom}
          >
            <ArrowDown size={14} />
            <span>回到底部</span>
          </button>
        </div>
      )}
    </div>
  )
}
