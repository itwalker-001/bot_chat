export interface ScrollToBottomState {
  visible: boolean
  jumping: boolean
  lastScrollTop: number
  lastTimestamp: number
}

export interface ScrollMetrics {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  timestamp: number
}

export const HIDE_NEAR_BOTTOM_PX = 80
export const SHOW_DISTANCE_PX = 240
export const FAST_SCROLL_MIN_DISTANCE_PX = 120
export const FAST_SCROLL_DELTA_PX = 90
export const FAST_SCROLL_VELOCITY_PX_PER_MS = 0.65

export function createInitialScrollToBottomState(): ScrollToBottomState {
  return {
    visible: false,
    jumping: false,
    lastScrollTop: 0,
    lastTimestamp: 0,
  }
}

export function getDistanceFromBottom(metrics: Pick<ScrollMetrics, 'scrollTop' | 'scrollHeight' | 'clientHeight'>): number {
  return Math.max(0, metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight)
}

export function evaluateScrollToBottom(
  prev: ScrollToBottomState,
  metrics: ScrollMetrics,
): ScrollToBottomState {
  const distanceFromBottom = getDistanceFromBottom(metrics)
  if (distanceFromBottom <= HIDE_NEAR_BOTTOM_PX) {
    return {
      visible: false,
      jumping: false,
      lastScrollTop: metrics.scrollTop,
      lastTimestamp: metrics.timestamp,
    }
  }

  const delta = metrics.scrollTop - prev.lastScrollTop
  if (prev.jumping) {
    // Keep button hidden during programmatic jump-to-bottom unless user scrolls back up
    if (delta >= -4) {
      return {
        visible: false,
        jumping: true,
        lastScrollTop: metrics.scrollTop,
        lastTimestamp: metrics.timestamp,
      }
    }
  }

  const dt = Math.max(1, metrics.timestamp - prev.lastTimestamp)
  const absDelta = Math.abs(delta)
  const velocity = prev.lastTimestamp > 0 ? absDelta / dt : 0
  const isFastScroll =
    prev.lastTimestamp > 0 &&
    (absDelta >= FAST_SCROLL_DELTA_PX || velocity >= FAST_SCROLL_VELOCITY_PX_PER_MS)

  const visible =
    prev.visible ||
    distanceFromBottom >= SHOW_DISTANCE_PX ||
    (isFastScroll && distanceFromBottom >= FAST_SCROLL_MIN_DISTANCE_PX)

  return {
    visible,
    jumping: false,
    lastScrollTop: metrics.scrollTop,
    lastTimestamp: metrics.timestamp,
  }
}

export function beginJumpToBottom(prev: ScrollToBottomState): ScrollToBottomState {
  return {
    ...prev,
    visible: false,
    jumping: true,
  }
}
