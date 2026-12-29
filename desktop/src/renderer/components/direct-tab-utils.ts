export interface TabOverflowState {
  canScrollLeft: boolean
  canScrollRight: boolean
  isOverflowing: boolean
}

export function getTabOverflowState(
  scrollLeft: number,
  clientWidth: number,
  scrollWidth: number,
  epsilon = 2,
): TabOverflowState {
  if (clientWidth <= 0 || scrollWidth <= clientWidth + epsilon) {
    return { canScrollLeft: false, canScrollRight: false, isOverflowing: false }
  }
  const canScrollLeft = scrollLeft > epsilon
  const canScrollRight = scrollLeft + clientWidth < scrollWidth - epsilon
  return {
    canScrollLeft,
    canScrollRight,
    isOverflowing: true,
  }
}

/**
 * Compute the target scrollLeft needed to keep a tab (plus breathing margin for focus glow)
 * completely visible inside the horizontal tab strip. Returns null when already visible.
 */
export function computeRevealTabScrollLeft(
  scrollLeft: number,
  clientWidth: number,
  scrollWidth: number,
  tabLeftInScroll: number,
  tabWidth: number,
  margin = 8,
): number | null {
  if (clientWidth <= 0 || scrollWidth <= clientWidth) return null
  const maxScroll = Math.max(0, scrollWidth - clientWidth)
  const visibleLeft = scrollLeft
  const visibleRight = scrollLeft + clientWidth
  const desiredLeft = Math.max(0, tabLeftInScroll - margin)
  const desiredRight = Math.min(scrollWidth, tabLeftInScroll + tabWidth + margin)

  if (desiredLeft < visibleLeft) {
    return Math.max(0, Math.min(maxScroll, desiredLeft))
  }
  if (desiredRight > visibleRight) {
    return Math.max(0, Math.min(maxScroll, desiredRight - clientWidth))
  }
  return null
}

export function computeStepScrollLeft(
  scrollLeft: number,
  clientWidth: number,
  scrollWidth: number,
  direction: 'left' | 'right',
): number {
  const maxScroll = Math.max(0, scrollWidth - clientWidth)
  const step = Math.max(120, Math.round(clientWidth * 0.65))
  const next = direction === 'left' ? scrollLeft - step : scrollLeft + step
  return Math.max(0, Math.min(maxScroll, next))
}
