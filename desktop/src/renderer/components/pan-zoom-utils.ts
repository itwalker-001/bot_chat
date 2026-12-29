export interface Dimensions {
  w: number
  h: number
}

export function computeFitDimensions(
  natural: Dimensions | null,
  available: Dimensions | null,
): Dimensions | null {
  if (!natural || !available) return null
  if (natural.w <= 0 || natural.h <= 0 || available.w <= 0 || available.h <= 0) {
    return null
  }
  const ratio = Math.min(1, available.w / natural.w, available.h / natural.h)
  return {
    w: natural.w * ratio,
    h: natural.h * ratio,
  }
}

export function computeScaledDimensions(
  base: Dimensions | null,
  scale: number,
): Dimensions | null {
  if (!base || base.w <= 0 || base.h <= 0 || !Number.isFinite(scale) || scale <= 0) {
    return null
  }
  return {
    w: Math.max(1, Math.round(base.w * scale)),
    h: Math.max(1, Math.round(base.h * scale)),
  }
}
