import { useCallback, useState, type Dispatch, type MouseEvent as ReactMouseEvent, type SetStateAction } from 'react'
import type { FilePreviewInput } from '@shared/ipc'
import { isBrowserFileLink, parseFileLink } from '@shared/file-links'
import {
  fallbackTabTitle,
  normalizeBrowserUrl,
  type BrowserArtifactOrigin,
  type BrowserPreviewTab,
} from '../components/browser-preview-utils'

export interface UseBrowserPreviewOptions {
  setShowMembers: Dispatch<SetStateAction<boolean>>
  setFilePreview: Dispatch<SetStateAction<FilePreviewInput | null>>
}

export function useBrowserPreview({ setShowMembers, setFilePreview }: UseBrowserPreviewOptions) {
  const [browserState, setBrowserState] = useState<{
    open: boolean
    tabs: BrowserPreviewTab[]
    activeTabId: string
  }>({ open: false, tabs: [], activeTabId: '' })
  const [browserWidth, setBrowserWidth] = useState(520)
  const [isResizingBrowser, setIsResizingBrowser] = useState(false)

  const openUrlInPreview = useCallback(
    (rawUrl: string, opts?: { external?: boolean; title?: string; artifactOrigin?: BrowserArtifactOrigin; fileInput?: FilePreviewInput }) => {
      const url = normalizeBrowserUrl(rawUrl)
      if (!url) return
      if (opts?.external) {
        void window.desktopApi.window.openExternal(url)
        return
      }
      const nextTitle = opts?.title?.trim() || fallbackTabTitle(url)
      setShowMembers(false)
      setBrowserState((prev) => {
        const existing =
          prev.tabs.find((t) => t.url === url) ??
          (opts?.artifactOrigin
            ? prev.tabs.find((t) => t.artifactOrigin?.entryUrl === opts.artifactOrigin!.entryUrl)
            : undefined)
        if (existing) {
          const needsNavigateBack = existing.url !== url
          return {
            open: true,
            tabs: prev.tabs.map((t) =>
              t.id === existing.id
                ? {
                    ...t,
                    url,
                    ...(opts?.title ? { title: nextTitle } : {}),
                    ...(opts?.artifactOrigin ? { artifactOrigin: opts.artifactOrigin } : {}),
                    ...(opts?.fileInput ? { fileInput: opts.fileInput } : {}),
                    ...(needsNavigateBack
                      ? { loading: true, errorText: '', navNonce: (t.navNonce ?? 0) + 1 }
                      : {}),
                  }
                : t,
            ),
            activeTabId: existing.id,
          }
        }
        const blank =
          prev.tabs.find((t) => t.id === prev.activeTabId && !t.url && !t.fileInput) ??
          prev.tabs.find((t) => !t.url && !t.fileInput)
        if (blank) {
          return {
            open: true,
            activeTabId: blank.id,
            tabs: prev.tabs.map((t) =>
              t.id === blank.id
                ? {
                    ...t,
                    url,
                    title: nextTitle,
                    loading: true,
                    errorText: '',
                    artifactOrigin: opts?.artifactOrigin,
                    fileInput: opts?.fileInput,
                  }
                : t,
            ),
          }
        }
        const id = crypto.randomUUID()
        return {
          open: true,
          activeTabId: id,
          tabs: [
            ...prev.tabs,
            { id, url, title: nextTitle, loading: true, artifactOrigin: opts?.artifactOrigin, fileInput: opts?.fileInput },
          ],
        }
      })
    },
    [setShowMembers],
  )

  const openFileInPreview = useCallback(
    (input: FilePreviewInput) => {
      if (!isBrowserFileLink(input.href)) {
        setFilePreview(input)
        return
      }
      setFilePreview(null)
      setShowMembers(false)
      setBrowserState((prev) => {
        const existing = prev.tabs.find(
          (tab) =>
            tab.fileInput &&
            tab.fileInput.projectId === input.projectId &&
            tab.fileInput.href === input.href &&
            tab.fileInput.basePath === input.basePath,
        )
        if (existing) return { ...prev, open: true, activeTabId: existing.id }
        const id = crypto.randomUUID()
        const title = parseFileLink(input.href).path.split(/[\\/]/).pop() || '文件预览'
        return { open: true, activeTabId: id, tabs: [...prev.tabs, { id, url: '', title, fileInput: input, loading: true }] }
      })
    },
    [setFilePreview, setShowMembers],
  )

  const openFileSourceInPreview = useCallback(
    (input: FilePreviewInput) => {
      setFilePreview(input)
    },
    [setFilePreview],
  )

  const toggleBrowserPane = useCallback(() => {
    setBrowserState((prev) => {
      if (prev.open) {
        return { ...prev, open: false }
      }
      setShowMembers(false)
      if (prev.tabs.length > 0) {
        return { ...prev, open: true }
      }
      const id = crypto.randomUUID()
      return {
        open: true,
        activeTabId: id,
        tabs: [{ id, url: '', title: '新标签页' }],
      }
    })
  }, [setShowMembers])

  const closeBrowserPane = useCallback(() => {
    setBrowserState((prev) =>
      prev.open
        ? {
            ...prev,
            open: false,
            tabs: prev.tabs.map((t) => (t.loading ? { ...t, loading: false } : t)),
          }
        : prev,
    )
  }, [])

  const selectBrowserTab = useCallback((tabId: string) => {
    setBrowserState((prev) => ({ ...prev, activeTabId: tabId }))
  }, [])

  const handleAddBrowserTab = useCallback(() => {
    const id = crypto.randomUUID()
    setBrowserState((prev) => ({
      ...prev,
      open: true,
      activeTabId: id,
      tabs: [...prev.tabs, { id, url: '', title: '新标签页' }],
    }))
  }, [])

  const handleCloseBrowserTab = useCallback((tabId: string) => {
    setBrowserState((prev) => {
      const nextTabs = prev.tabs.filter((t) => t.id !== tabId)
      if (nextTabs.length === 0) {
        return { open: false, tabs: [], activeTabId: '' }
      }
      if (prev.activeTabId === tabId) {
        const closedIdx = prev.tabs.findIndex((t) => t.id === tabId)
        const fallback = nextTabs[Math.min(closedIdx, nextTabs.length - 1)] ?? nextTabs[0]
        return { ...prev, tabs: nextTabs, activeTabId: fallback.id }
      }
      return { ...prev, tabs: nextTabs }
    })
  }, [])

  const handleUpdateBrowserTab = useCallback((tabId: string, patch: Partial<BrowserPreviewTab>) => {
    setBrowserState((prev) => ({
      ...prev,
      tabs: prev.tabs.map((t) => (t.id === tabId ? { ...t, ...patch } : t)),
    }))
  }, [])

  const handleNavigateBrowserTab = useCallback((tabId: string, url: string) => {
    setBrowserState((prev) => ({
      ...prev,
      tabs: prev.tabs.map((t) =>
        t.id === tabId
          ? {
              ...t,
              url,
              fileInput: undefined,
              title: t.url === url ? t.title : fallbackTabTitle(url),
              loading: true,
              errorText: '',
            }
          : t,
      ),
    }))
  }, [])

  const startResizeBrowser = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      e.preventDefault()
      const startX = e.clientX
      const startWidth = browserWidth
      setIsResizingBrowser(true)

      const onMove = (ev: MouseEvent) => {
        const maxWidth = Math.max(420, window.innerWidth - 520)
        const nextWidth = Math.min(maxWidth, Math.max(320, startWidth + (startX - ev.clientX)))
        setBrowserWidth(nextWidth)
      }
      const onUp = () => {
        setIsResizingBrowser(false)
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
      }
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    },
    [browserWidth],
  )

  return {
    browserState,
    browserWidth,
    isResizingBrowser,
    openUrlInPreview,
    openFileInPreview,
    openFileSourceInPreview,
    toggleBrowserPane,
    closeBrowserPane,
    selectBrowserTab,
    handleAddBrowserTab,
    handleCloseBrowserTab,
    handleUpdateBrowserTab,
    handleNavigateBrowserTab,
    startResizeBrowser,
  }
}
