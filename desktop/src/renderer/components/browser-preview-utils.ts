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
