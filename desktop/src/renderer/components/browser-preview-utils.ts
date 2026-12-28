import type { FilePreviewInput } from '@shared/ipc'
import { isHtmlPreviewUrl } from '@shared/html-preview'

// 非组件导出集中在此文件，保持 BrowserPreviewPane.tsx 只导出组件，避免 Vite Fast Refresh 失效。

export interface BrowserArtifactOrigin {
  entryUrl: string
  title: string
  projectId?: string
  artifactId?: string
  sourceId?: string
  relPath?: string
}

export interface BrowserPreviewTab {
  id: string
  url: string
  title: string
  loading?: boolean
  canGoBack?: boolean
  canGoForward?: boolean
  errorText?: string
  fileInput?: FilePreviewInput
  artifactOrigin?: BrowserArtifactOrigin
  navNonce?: number
}

export interface SavedViewportPreset {
  id: string
  label: string
  width: number
  height: number
}

export interface BrowserViewportStorageState {
  viewport: string
  zoom: number
  customSize: { width: number; height: number }
  savedPresets: SavedViewportPreset[]
}

export const BROWSER_VIEWPORT_STORAGE_KEY = 'bot-chat:browser-viewport:v1'
export const VIEWPORT_DIMENSION_LIMITS = { min: 240, max: 3840 } as const
export const BROWSER_ZOOM_LEVELS = [50, 75, 100, 125] as const

export function clampViewportDimension(value: string | number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : value.trim() ? Number(value) : Number.NaN
  return Number.isFinite(parsed)
    ? Math.min(VIEWPORT_DIMENSION_LIMITS.max, Math.max(VIEWPORT_DIMENSION_LIMITS.min, Math.round(parsed)))
    : fallback
}

export function loadBrowserViewportState(storage?: Pick<Storage, 'getItem'> | null): BrowserViewportStorageState {
  const fallback: BrowserViewportStorageState = {
    viewport: 'auto',
    zoom: 75,
    customSize: { width: 393, height: 852 },
    savedPresets: [],
  }
  const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null)
  if (!store) return fallback
  try {
    const raw = store.getItem(BROWSER_VIEWPORT_STORAGE_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<BrowserViewportStorageState>
    const savedPresets: SavedViewportPreset[] = Array.isArray(parsed.savedPresets)
      ? parsed.savedPresets
          .filter((item): item is SavedViewportPreset => (
            Boolean(item) &&
            typeof item.id === 'string' &&
            item.id.trim().length > 0 &&
            typeof item.label === 'string' &&
            typeof item.width === 'number' &&
            typeof item.height === 'number'
          ))
          .map((item) => ({
            id: item.id.trim(),
            label: item.label.trim() || `${clampViewportDimension(item.width, 1280)} × ${clampViewportDimension(item.height, 800)}`,
            width: clampViewportDimension(item.width, 1280),
            height: clampViewportDimension(item.height, 800),
          }))
      : []
    const validPresetIds = new Set(savedPresets.map((p) => `saved:${p.id}`))
    const rawViewport = typeof parsed.viewport === 'string' ? parsed.viewport : 'auto'
    const viewport =
      rawViewport === 'auto' ||
      rawViewport === 'desktop' ||
      rawViewport === 'tablet' ||
      rawViewport === 'mobile' ||
      rawViewport === 'custom' ||
      validPresetIds.has(rawViewport)
        ? rawViewport
        : 'auto'
    const zoom = typeof parsed.zoom === 'number' && (BROWSER_ZOOM_LEVELS as readonly number[]).includes(parsed.zoom)
      ? parsed.zoom
      : fallback.zoom
    const customSize = {
      width: clampViewportDimension(parsed.customSize?.width ?? Number.NaN, fallback.customSize.width),
      height: clampViewportDimension(parsed.customSize?.height ?? Number.NaN, fallback.customSize.height),
    }
    return { viewport, zoom, customSize, savedPresets }
  } catch {
    return fallback
  }
}

export function saveBrowserViewportState(
  state: BrowserViewportStorageState,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null)
  if (!store) return
  try {
    store.setItem(BROWSER_VIEWPORT_STORAGE_KEY, JSON.stringify(state))
  } catch {
    // ignore storage quota errors
  }
}

export function normalizeBrowserUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (/^https?:\/\//i.test(trimmed) || isHtmlPreviewUrl(trimmed)) return trimmed
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\d{1,3}(?:\.\d{1,3}){3})(:\d+)?(\/|$)/i.test(trimmed)) {
    return `http://${trimmed}`
  }
  return `https://${trimmed}`
}

export function fallbackTabTitle(url: string): string {
  if (!url) return '新标签页'
  try {
    const parsed = new URL(url)
    if (isHtmlPreviewUrl(url)) return decodeURIComponent(parsed.pathname.split('/').pop() || '') || '文件预览'
    return parsed.host || url
  } catch {
    return url
  }
}
