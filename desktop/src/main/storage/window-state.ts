import fs from 'fs'
import path from 'path'

export const DEFAULT_WINDOW_WIDTH = 1280
export const DEFAULT_WINDOW_HEIGHT = 820
export const MIN_WINDOW_WIDTH = 920
export const MIN_WINDOW_HEIGHT = 560

export interface WindowBounds {
  x?: number
  y?: number
  width: number
  height: number
}

export interface PersistedWindowState extends WindowBounds {
  isMaximized: boolean
  isFullScreen: boolean
}

export interface DisplayWorkArea {
  x: number
  y: number
  width: number
  height: number
}

export function createDefaultWindowState(): PersistedWindowState {
  return {
    width: DEFAULT_WINDOW_WIDTH,
    height: DEFAULT_WINDOW_HEIGHT,
    isMaximized: false,
    isFullScreen: false,
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function hasVisibleIntersection(
  rect: { x: number; y: number; width: number; height: number },
  area: DisplayWorkArea,
): boolean {
  const overlapX = Math.min(rect.x + rect.width, area.x + area.width) - Math.max(rect.x, area.x)
  const overlapY = Math.min(rect.y + rect.height, area.y + area.height) - Math.max(rect.y, area.y)
  return overlapX >= 80 && overlapY >= 60
}

export function sanitizeWindowState(
  raw: unknown,
  displays: DisplayWorkArea[] = [],
): PersistedWindowState {
  const fallback = createDefaultWindowState()
  if (!raw || typeof raw !== 'object') {
    return fallback
  }

  const obj = raw as Record<string, unknown>
  let width = isFiniteNumber(obj.width) ? Math.round(obj.width) : fallback.width
  let height = isFiniteNumber(obj.height) ? Math.round(obj.height) : fallback.height

  width = Math.max(MIN_WINDOW_WIDTH, width)
  height = Math.max(MIN_WINDOW_HEIGHT, height)

  const x = isFiniteNumber(obj.x) ? Math.round(obj.x) : undefined
  const y = isFiniteNumber(obj.y) ? Math.round(obj.y) : undefined
  const isFullScreen = Boolean(obj.isFullScreen)
  const isMaximized = !isFullScreen && Boolean(obj.isMaximized)

  let matchedDisplay: DisplayWorkArea | undefined
  let finalX = x
  let finalY = y

  if (displays.length > 0) {
    if (typeof x === 'number' && typeof y === 'number') {
      matchedDisplay = displays.find((area) =>
        hasVisibleIntersection({ x, y, width, height }, area),
      )
      if (!matchedDisplay) {
        finalX = undefined
        finalY = undefined
      }
    }
    const targetArea = matchedDisplay ?? displays[0]
    if (targetArea) {
      if (targetArea.width >= MIN_WINDOW_WIDTH) {
        width = Math.min(width, targetArea.width)
      }
      if (targetArea.height >= MIN_WINDOW_HEIGHT) {
        height = Math.min(height, targetArea.height)
      }
    }
  }

  const result: PersistedWindowState = {
    width,
    height,
    isMaximized,
    isFullScreen,
  }
  if (typeof finalX === 'number' && typeof finalY === 'number') {
    result.x = finalX
    result.y = finalY
  }
  return result
}

export class WindowStateStore {
  private readonly filePath: string

  constructor(userDataDir: string, fileName = 'window-state.json') {
    fs.mkdirSync(userDataDir, { recursive: true })
    this.filePath = path.join(userDataDir, fileName)
  }

  load(displays: DisplayWorkArea[] = []): PersistedWindowState {
    try {
      if (!fs.existsSync(this.filePath)) {
        return createDefaultWindowState()
      }
      const raw = fs.readFileSync(this.filePath, 'utf-8')
      return sanitizeWindowState(JSON.parse(raw), displays)
    } catch {
      return createDefaultWindowState()
    }
  }

  save(state: PersistedWindowState): void {
    const normalized = sanitizeWindowState(state)
    const content = JSON.stringify(normalized, null, 2)
    const tmp = `${this.filePath}.tmp`
    try {
      fs.writeFileSync(tmp, content, 'utf-8')
      fs.renameSync(tmp, this.filePath)
    } catch {
      try {
        fs.writeFileSync(this.filePath, content, 'utf-8')
      } catch {
        // Ignore transient disk write failures on shutdown
      }
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}
