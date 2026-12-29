import { useEffect, useRef, useState } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import {
  ArrowLeft,
  ArrowRight,
  BookmarkPlus,
  Camera,
  Check,
  ChevronDown,
  Code2,
  Copy,
  Crop,
  Download,
  ExternalLink,
  Globe,
  Home,
  Link2,
  Loader2,
  PanelRightClose,
  Paperclip,
  MousePointer2,
  Plus,
  RotateCw,
  Send,
  Trash2,
  X,
} from 'lucide-react'
import type { ElectronWebviewElement } from '../env'
import { parseFileLink } from '@shared/file-links'
import { isHtmlPreviewUrl } from '@shared/html-preview'
import { isDownloadablePreviewError } from '@shared/image-preview'
import type { FilePreviewInput } from '@shared/ipc'
import type { MessageAttachment } from '@shared/types'
import { buildElementPickerScript, cancelElementPickerScript, isPickedWebElement, type PickedWebElement } from './browser-element-picker'
import { Tooltip } from './Tooltip'
import {
  BROWSER_ZOOM_LEVELS,
  VIEWPORT_DIMENSION_LIMITS,
  clampViewportDimension,
  fallbackTabTitle,
  loadBrowserViewportState,
  normalizeBrowserUrl,
  saveBrowserViewportState,
  type BrowserArtifactOrigin,
  type BrowserPreviewTab,
  type SavedViewportPreset,
} from './browser-preview-utils'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import { toast } from '../ui'

export type { BrowserArtifactOrigin, BrowserPreviewTab } from './browser-preview-utils'

const viewportPresets = {
  desktop: { label: '桌面', width: 1920, height: 1080 },
  tablet: { label: '平板', width: 768, height: 1024 },
  mobile: { label: '手机', width: 390, height: 844 },
} as const

type BuiltinViewportPreset = 'auto' | 'custom' | keyof typeof viewportPresets
type ViewportSelection = BuiltinViewportPreset | `saved:${string}`

function isHtmlFileInput(fileInput?: FilePreviewInput): boolean {
  if (!fileInput) return false
  try {
    return /\.html?$/i.test(parseFileLink(fileInput.href).path)
  } catch {
    return false
  }
}

function PreviewFileTab({
  tab,
  onUpdateTab,
  onViewFileSource,
  ...props
}: Parameters<typeof PreviewWebview>[0] & {
  onViewFileSource?: (input: FilePreviewInput) => void
}) {
  const [retry, setRetry] = useState(0)
  const [downloading, setDownloading] = useState(false)
  const updateRef = useRef(onUpdateTab)
  updateRef.current = onUpdateTab
  useEffect(() => {
    if (!tab.fileInput || (tab.url && retry === 0)) return
    let cancelled = false
    updateRef.current(tab.id, { loading: true, errorText: '' })
    void window.desktopApi.files.readPreview(tab.fileInput).then((result) => {
      if (cancelled) return
      if (result.ok && result.previewUrl) {
        updateRef.current(tab.id, { url: result.previewUrl, title: fallbackTabTitle(result.previewUrl) })
      } else {
        updateRef.current(tab.id, { loading: false, errorText: result.ok ? '此文件无法在浏览器中预览' : result.error })
      }
    }).catch((error: unknown) => {
      if (!cancelled) updateRef.current(tab.id, { loading: false,
        errorText: error instanceof Error ? error.message : String(error) })
    })
    return () => { cancelled = true }
  }, [tab.id, tab.fileInput, tab.url, retry])

  async function handleDownload() {
    if (!tab.fileInput || downloading) return
    setDownloading(true)
    try {
      const res = await window.desktopApi.files.download(tab.fileInput)
      if (!res.ok) {
        toast.error(res.error || '下载文件失败')
      } else if (!res.canceled) {
        toast.success(`已保存到 ${res.savedPath}`)
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setDownloading(false)
    }
  }

  if (tab.url) return <PreviewWebview {...props} tab={tab} onUpdateTab={onUpdateTab} />
  if (!props.active) return null
  const canDownload = isDownloadablePreviewError(tab.errorText)
  const canViewSource = Boolean(tab.fileInput && isHtmlFileInput(tab.fileInput) && onViewFileSource && canDownload)
  return (
    <div className="browser-empty" role={tab.errorText ? 'alert' : 'status'}>
      {tab.loading ? <><Loader2 size={24} className="spin-icon" /><p>正在读取文件…</p></> : <>
        <p>{tab.errorText}</p>
        <div className="browser-empty-actions">
          {canDownload && (
            <button
              type="button"
              className="button-primary"
              disabled={downloading}
              onClick={() => void handleDownload()}
            >
              {downloading ? '正在下载…' : '下载文件'}
            </button>
          )}
          {canViewSource && tab.fileInput && (
            <button
              type="button"
              className="button-secondary"
              onClick={() => onViewFileSource?.(tab.fileInput!)}
            >
              查看源码
            </button>
          )}
          <button type="button" className="button-secondary" onClick={() => setRetry((value) => value + 1)}>重试</button>
        </div>
      </>}
    </div>
  )
}

function PreviewWebview({
  tab,
  active,
  isResizing,
  dimensions,
  zoom,
  registerRef,
  onUpdateTab,
}: {
  tab: BrowserPreviewTab
  active: boolean
  isResizing: boolean
  dimensions: { width: number; height: number } | null
  zoom: number
  registerRef: (tabId: string, el: ElectronWebviewElement | null) => void
  onUpdateTab: (tabId: string, patch: Partial<BrowserPreviewTab>) => void
}) {
  const webviewRef = useRef<ElectronWebviewElement | null>(null)
  const initialUrlRef = useRef(tab.url)
  const appliedNavNonceRef = useRef(tab.navNonce ?? 0)
  const onUpdateRef = useRef(onUpdateTab)
  onUpdateRef.current = onUpdateTab

  useEffect(() => {
    const nextNonce = tab.navNonce ?? 0
    if (nextNonce === appliedNavNonceRef.current) return
    appliedNavNonceRef.current = nextNonce
    const el = webviewRef.current
    if (!el || !tab.url) return
    try {
      void el.loadURL(tab.url)
    } catch {
      el.src = tab.url
    }
  }, [tab.navNonce, tab.url])

  useEffect(() => {
    const el = webviewRef.current
    registerRef(tab.id, el)
    if (!el) return

    const syncNav = (url?: string) => {
      let canGoBack = false
      let canGoForward = false
      let currentUrl = url
      try {
        canGoBack = el.canGoBack()
        canGoForward = el.canGoForward()
        if (!currentUrl) {
          const liveUrl = el.getURL()
          if (liveUrl) currentUrl = liveUrl
        }
      } catch {
        // webview not attached yet
      }
      onUpdateRef.current(tab.id, {
        ...(currentUrl ? { url: currentUrl } : {}),
        canGoBack,
        canGoForward,
      })
    }

    const handleStartLoading = () => {
      onUpdateRef.current(tab.id, { loading: true, errorText: '' })
    }
    const handleStopLoading = () => {
      onUpdateRef.current(tab.id, { loading: false })
      syncNav()
    }
    const handleDomReady = () => {
      syncNav()
    }
    const handleNavigate = (ev: Event) => {
      const navEv = ev as Event & { url?: string }
      syncNav(navEv.url)
    }
    const handleTitleUpdated = (ev: Event) => {
      const titleEv = ev as Event & { title?: string }
      if (titleEv.title?.trim()) {
        onUpdateRef.current(tab.id, { title: titleEv.title.trim() })
      }
    }
    const handleFailLoad = (ev: Event) => {
      const failEv = ev as Event & { errorCode?: number; errorDescription?: string; isMainFrame?: boolean }
      // Ignore ERR_ABORTED (-3) triggered by redirects or manual stop
      if (failEv.errorCode === -3 || failEv.isMainFrame === false) return
      onUpdateRef.current(tab.id, {
        loading: false,
        errorText: failEv.errorDescription || `加载失败 (${failEv.errorCode ?? 'unknown'})`,
      })
    }

    el.addEventListener('dom-ready', handleDomReady)
    el.addEventListener('did-start-loading', handleStartLoading)
    el.addEventListener('did-stop-loading', handleStopLoading)
    el.addEventListener('did-navigate', handleNavigate)
    el.addEventListener('did-navigate-in-page', handleNavigate)
    el.addEventListener('page-title-updated', handleTitleUpdated)
    el.addEventListener('did-fail-load', handleFailLoad)

    return () => {
      el.removeEventListener('dom-ready', handleDomReady)
      el.removeEventListener('did-start-loading', handleStartLoading)
      el.removeEventListener('did-stop-loading', handleStopLoading)
      el.removeEventListener('did-navigate', handleNavigate)
      el.removeEventListener('did-navigate-in-page', handleNavigate)
      el.removeEventListener('page-title-updated', handleTitleUpdated)
      el.removeEventListener('did-fail-load', handleFailLoad)
      registerRef(tab.id, null)
    }
  }, [tab.id, registerRef])

  return (
    <div
      className={`browser-webview-slot ${active ? 'is-active' : ''} ${isResizing ? 'is-resizing' : ''}`}
      aria-hidden={!active}
      style={dimensions === null ? undefined : {
        width: dimensions.width,
        height: dimensions.height,
        transform: `scale(${zoom / 100})`,
      }}
    >
      <webview
        ref={webviewRef}
        className="browser-webview"
        src={initialUrlRef.current}
        partition="persist:preview"
        plugins
      />
      {tab.errorText && (
        <div className="browser-error-banner" role="alert">
          <span>页面加载失败：{tab.errorText}</span>
          <button
            type="button"
            className="text-button"
            onClick={() => {
              onUpdateTab(tab.id, { errorText: '' })
              webviewRef.current?.reload()
            }}
          >
            重试
          </button>
        </div>
      )}
    </div>
  )
}

export function BrowserPreviewPane({
  visible,
  tabs,
  activeTabId,
  width,
  isResizing,
  onStartResize,
  onSelectTab,
  onAddTab,
  onCloseTab,
  onUpdateTab,
  onNavigateTab,
  onClosePane,
  onPickElement,
  onAttachScreenshot,
  onOpenArtifacts,
  onQuoteArtifact,
  onOpenArtifactWebShare,
  activeWebShareTargetKeys,
  onViewFileSource,
}: {
  visible: boolean
  tabs: BrowserPreviewTab[]
  activeTabId: string
  width: number
  isResizing: boolean
  onStartResize: (e: React.MouseEvent<HTMLDivElement>) => void
  onSelectTab: (tabId: string) => void
  onAddTab: () => void
  onCloseTab: (tabId: string) => void
  onUpdateTab: (tabId: string, patch: Partial<BrowserPreviewTab>) => void
  onNavigateTab: (tabId: string, url: string) => void
  onClosePane: () => void
  onPickElement: (element: PickedWebElement) => void
  onAttachScreenshot?: (attachment: MessageAttachment) => void
  onOpenArtifacts?: () => void
  onQuoteArtifact?: (origin: BrowserArtifactOrigin) => void | Promise<void>
  onOpenArtifactWebShare?: (origin: BrowserArtifactOrigin) => void
  activeWebShareTargetKeys?: Set<string>
  onViewFileSource?: (input: FilePreviewInput) => void
}) {
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0]
  const [urlDraft, setUrlDraft] = useState(activeTab?.url ?? '')
  const initialViewportRef = useRef<ReturnType<typeof loadBrowserViewportState> | null>(null)
  if (!initialViewportRef.current) {
    initialViewportRef.current = loadBrowserViewportState()
  }
  const [viewport, setViewport] = useState<ViewportSelection>(initialViewportRef.current.viewport as ViewportSelection)
  const [zoom, setZoom] = useState(initialViewportRef.current.zoom)
  const [customSize, setCustomSize] = useState(initialViewportRef.current.customSize)
  const [savedPresets, setSavedPresets] = useState<SavedViewportPreset[]>(initialViewportRef.current.savedPresets)
  const [widthDraft, setWidthDraft] = useState(String(initialViewportRef.current.customSize.width))
  const [heightDraft, setHeightDraft] = useState(String(initialViewportRef.current.customSize.height))
  const [savingPreset, setSavingPreset] = useState(false)
  const [presetNameDraft, setPresetNameDraft] = useState('')
  const [pickingTabId, setPickingTabId] = useState<string | null>(null)
  const [capturing, setCapturing] = useState(false)
  const [cropMode, setCropMode] = useState(false)
  const [cropRect, setCropRect] = useState<{ x: number; y: number; width: number; height: number } | null>(null)
  const [cropDragging, setCropDragging] = useState(false)
  const cropStartRef = useRef<{ x: number; y: number } | null>(null)
  const viewportFrameRef = useRef<HTMLDivElement>(null)
  const activeSavedPreset = viewport.startsWith('saved:')
    ? savedPresets.find((p) => `saved:${p.id}` === viewport) ?? null
    : null
  const dimensions =
    viewport === 'auto'
      ? null
      : viewport === 'custom'
        ? customSize
        : activeSavedPreset
          ? { width: activeSavedPreset.width, height: activeSavedPreset.height }
          : viewport in viewportPresets
            ? viewportPresets[viewport as keyof typeof viewportPresets]
            : null

  useEffect(() => {
    saveBrowserViewportState({ viewport, zoom, customSize, savedPresets })
  }, [viewport, zoom, customSize, savedPresets])

  const selectViewport = (next: ViewportSelection) => {
    if (next === 'custom' && viewport !== 'custom') {
      const size = dimensions ?? customSize
      setCustomSize({ width: size.width, height: size.height })
      setWidthDraft(String(size.width))
      setHeightDraft(String(size.height))
    }
    setSavingPreset(false)
    setPresetNameDraft('')
    setViewport(next)
  }
  const commitDimension = (axis: 'width' | 'height') => {
    const next = clampViewportDimension(axis === 'width' ? widthDraft : heightDraft, customSize[axis])
    setCustomSize((size) => ({ ...size, [axis]: next }))
    if (axis === 'width') setWidthDraft(String(next))
    else setHeightDraft(String(next))
    return next
  }
  const handleSaveCustomPreset = () => {
    const width = commitDimension('width')
    const height = commitDimension('height')
    const defaultLabel = `${width} × ${height}`
    const label = presetNameDraft.trim() || defaultLabel
    const existing = savedPresets.find((p) => p.label === label && p.width === width && p.height === height)
    if (existing) {
      setViewport(`saved:${existing.id}`)
      setSavingPreset(false)
      setPresetNameDraft('')
      toast.info(`已切换到预设「${existing.label}」`)
      return
    }
    const id = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : `${Date.now().toString(36)}`
    const nextPreset: SavedViewportPreset = { id, label, width, height }
    setSavedPresets((prev) => [...prev, nextPreset])
    setViewport(`saved:${id}`)
    setSavingPreset(false)
    setPresetNameDraft('')
    toast.success(`已固化尺寸预设「${label}」`)
  }
  const handleDeleteSavedPreset = (presetId: string) => {
    const target = savedPresets.find((p) => p.id === presetId)
    setSavedPresets((prev) => prev.filter((p) => p.id !== presetId))
    if (viewport === `saved:${presetId}`) {
      if (target) {
        setCustomSize({ width: target.width, height: target.height })
        setWidthDraft(String(target.width))
        setHeightDraft(String(target.height))
      }
      setViewport('custom')
    }
  }
  const urlInputRef = useRef<HTMLInputElement>(null)
  const webviewsRef = useRef<Record<string, ElectronWebviewElement | null>>({})

  useEffect(() => {
    setUrlDraft(activeTab?.url ?? '')
    if (activeTab && !activeTab.url) {
      window.setTimeout(() => urlInputRef.current?.focus(), 0)
    }
  }, [activeTab?.id, activeTab?.url])

  const registerRef = useRef((tabId: string, el: ElectronWebviewElement | null) => {
    if (el) {
      webviewsRef.current[tabId] = el
    } else {
      delete webviewsRef.current[tabId]
    }
  }).current

  const navigateActive = (rawUrl: string) => {
    if (!activeTab) return
    const normalized = normalizeBrowserUrl(rawUrl)
    if (!normalized) return
    setUrlDraft(normalized)
    const hadUrl = Boolean(activeTab.url)
    onNavigateTab(activeTab.id, normalized)
    if (hadUrl) {
      const el = webviewsRef.current[activeTab.id]
      if (el) {
        try {
          void el.loadURL(normalized)
        } catch {
          el.src = normalized
        }
      }
    }
  }

  const activeWebview = activeTab ? webviewsRef.current[activeTab.id] : null
  const activeArtifactOrigin = activeTab?.artifactOrigin
  const showArtifactBar = Boolean(
    onOpenArtifacts &&
      activeTab &&
      (activeArtifactOrigin || (activeTab.url && isHtmlPreviewUrl(activeTab.url))),
  )
  const hasNavigatedAwayFromArtifact = Boolean(
    activeArtifactOrigin &&
      activeTab?.url &&
      activeTab.url !== activeArtifactOrigin.entryUrl,
  )
  const canArtifactActions = Boolean(
    activeArtifactOrigin &&
      (activeArtifactOrigin.artifactId || (activeArtifactOrigin.sourceId && activeArtifactOrigin.relPath)),
  )
  const isArtifactWebShared = Boolean(
    activeArtifactOrigin &&
      activeWebShareTargetKeys &&
      (activeArtifactOrigin.artifactId
        ? activeWebShareTargetKeys.has(`item:${activeArtifactOrigin.artifactId}`)
        : activeArtifactOrigin.sourceId && activeArtifactOrigin.relPath
          ? activeWebShareTargetKeys.has(`source:${activeArtifactOrigin.sourceId}:${activeArtifactOrigin.relPath}`)
          : false),
  )
  const onPickRef = useRef(onPickElement)
  onPickRef.current = onPickElement

  useEffect(() => {
    if (pickingTabId && (!visible || activeTab?.id !== pickingTabId || !activeTab?.url || activeTab.loading)) {
      setPickingTabId(null)
    }
  }, [visible, activeTab?.id, activeTab?.url, activeTab?.loading, pickingTabId])

  useEffect(() => {
    if (!pickingTabId) return
    const webview = webviewsRef.current[pickingTabId]
    if (!webview) { setPickingTabId(null); return }
    let cancelled = false
    void webview.executeJavaScript(buildElementPickerScript()).then((result: unknown) => {
      if (cancelled) {
        void webview.executeJavaScript(cancelElementPickerScript).catch(() => {})
        return
      }
      const picked = result as { status?: unknown; element?: unknown } | null
      if (picked?.status === 'selected' && isPickedWebElement(picked.element)) {
        onPickRef.current(picked.element)
      }
      setPickingTabId(null)
    }).catch(() => { if (!cancelled) setPickingTabId(null) })
    return () => {
      cancelled = true
      void webview.executeJavaScript(cancelElementPickerScript).catch(() => {})
    }
  }, [pickingTabId])

  useEffect(() => {
    if (!pickingTabId) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); setPickingTabId(null) }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [pickingTabId])

  useEffect(() => {
    if (cropMode && (!visible || !activeTab?.url || activeTab.loading)) {
      setCropMode(false)
      setCropRect(null)
      setCropDragging(false)
    }
  }, [cropMode, visible, activeTab?.id, activeTab?.url, activeTab?.loading])

  useEffect(() => {
    if (cropMode) {
      setCropRect(null)
      setCropDragging(false)
    }
  }, [viewport, zoom, customSize.width, customSize.height])

  useEffect(() => {
    if (!cropMode) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setCropMode(false)
        setCropRect(null)
        setCropDragging(false)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [cropMode])

  const buildScreenshotFileName = () => {
    const raw = (activeTab?.title || 'page')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/\s+/g, '-')
      .slice(0, 40)
    const now = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
    return `${raw || 'screenshot'}-${stamp}.png`
  }

  const captureActivePage = async (
    action: 'chat' | 'clipboard' | 'save',
    screenCrop?: { x: number; y: number; width: number; height: number } | null,
  ) => {
    if (capturing || !activeTab?.url || !activeWebview) return
    let webContentsId = 0
    try {
      webContentsId = activeWebview.getWebContentsId()
    } catch {
      toast.error('浏览器页面尚未就绪，请稍后再试')
      return
    }
    if (!webContentsId) {
      toast.error('无法获取当前浏览器视图')
      return
    }
    const scale = dimensions ? zoom / 100 : 1
    const rect =
      screenCrop && screenCrop.width >= 4 && screenCrop.height >= 4
        ? {
            x: screenCrop.x / scale,
            y: screenCrop.y / scale,
            width: screenCrop.width / scale,
            height: screenCrop.height / scale,
          }
        : undefined
    const fileName = buildScreenshotFileName()
    setCapturing(true)
    try {
      const res = await window.desktopApi.window.captureWebview({
        webContentsId,
        rect,
        action: action === 'chat' ? 'base64' : action,
        defaultFileName: fileName,
      })
      if (!res.ok) {
        toast.error(res.error || '截图失败')
        return
      }
      if (action === 'clipboard') {
        toast.success(`已复制截图到剪贴板（${res.width} × ${res.height}）`)
      } else if (action === 'save') {
        if (!res.canceled && res.savedPath) {
          toast.success(`截图已保存到 ${res.savedPath}`)
        }
      } else if (action === 'chat') {
        if (!res.base64) {
          toast.error('截图数据为空')
          return
        }
        const att = await useWorkspaceStore.getState().saveAttachment({
          name: fileName,
          mimeType: 'image/png',
          base64: res.base64,
        })
        onAttachScreenshot?.(att)
        toast.success('已将网页截图添加到聊天输入框')
      }
      setCropMode(false)
      setCropRect(null)
      setCropDragging(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '截图失败')
    } finally {
      setCapturing(false)
    }
  }

  const handleCropPointerDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('.browser-crop-actions')) return
    const frame = viewportFrameRef.current
    if (!frame) return
    e.preventDefault()
    const box = frame.getBoundingClientRect()
    const x = Math.max(0, Math.min(box.width, e.clientX - box.left))
    const y = Math.max(0, Math.min(box.height, e.clientY - box.top))
    cropStartRef.current = { x, y }
    setCropDragging(true)
    setCropRect({ x, y, width: 0, height: 0 })
  }

  const handleCropPointerMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!cropDragging || !cropStartRef.current) return
    const frame = viewportFrameRef.current
    if (!frame) return
    const box = frame.getBoundingClientRect()
    const curX = Math.max(0, Math.min(box.width, e.clientX - box.left))
    const curY = Math.max(0, Math.min(box.height, e.clientY - box.top))
    const start = cropStartRef.current
    setCropRect({
      x: Math.min(start.x, curX),
      y: Math.min(start.y, curY),
      width: Math.abs(curX - start.x),
      height: Math.abs(curY - start.y),
    })
  }

  useEffect(() => {
    if (!cropDragging) return
    const onWinMouseUp = () => {
      setCropDragging(false)
      cropStartRef.current = null
      setCropRect((curr) => (curr && curr.width >= 8 && curr.height >= 8 ? curr : null))
    }
    window.addEventListener('mouseup', onWinMouseUp)
    return () => window.removeEventListener('mouseup', onWinMouseUp)
  }, [cropDragging])

  const handleCropPointerUp = () => {
    if (!cropDragging) return
    setCropDragging(false)
    cropStartRef.current = null
    setCropRect((curr) => (curr && curr.width >= 8 && curr.height >= 8 ? curr : null))
  }

  return (
    <aside
      className={`browser-preview-pane ${visible ? '' : 'is-hidden'}`}
      style={{ width }}
      aria-label="内置浏览器预览"
      aria-hidden={!visible}
    >
      <div
        className={`browser-resize-handle ${isResizing ? 'is-dragging' : ''}`}
        role="separator"
        aria-orientation="vertical"
        aria-label="调整预览面板宽度"
        onMouseDown={onStartResize}
      />
      <div className="browser-tabbar" role="tablist" aria-label="浏览器标签页">
        <div className="browser-tabs">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTab?.id
            return (
              <Tooltip key={tab.id} content={tab.url || tab.title}><div
                role="tab"
                aria-selected={isActive}
                className={`browser-tab ${isActive ? 'is-active' : ''}`}
                onClick={() => onSelectTab(tab.id)}
              >
                {tab.loading ? (
                  <Loader2 size={13} className="spin-icon browser-tab-icon" />
                ) : (
                  <Globe size={13} className="browser-tab-icon" />
                )}
                <span className="browser-tab-title">{tab.title || fallbackTabTitle(tab.url)}</span>
                <Tooltip content="关闭标签页"><button
                  type="button"
                  className="browser-tab-close"
                  aria-label={`关闭标签页 ${tab.title || '新标签页'}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    onCloseTab(tab.id)
                  }}
                >
                  <X size={12} />
                </button></Tooltip>
              </div></Tooltip>
            )
          })}
          <Tooltip content="新建浏览器标签页"><button
            type="button"
            className="browser-tab-add"
            aria-label="新建浏览器标签页"
            onClick={onAddTab}
          >
            <Plus size={14} />
          </button></Tooltip>
        </div>
        <Tooltip content="收起预览面板"><button
          type="button"
          className="browser-pane-close"
          aria-label="收起预览面板"
          onClick={onClosePane}
        >
          <PanelRightClose size={16} />
        </button></Tooltip>
      </div>

      {showArtifactBar && onOpenArtifacts && (
        <div className="browser-artifact-bar" role="region" aria-label="产物导航栏">
          <button
            type="button"
            className="browser-artifact-back-btn"
            onClick={onOpenArtifacts}
          >
            <ArrowLeft size={13} />
            <span>返回产物</span>
          </button>
          <span className="browser-artifact-divider" aria-hidden="true" />
          <span
            className="browser-artifact-title"
            title={activeArtifactOrigin?.title || activeTab?.title || '产物预览'}
          >
            {activeArtifactOrigin?.title || activeTab?.title || '产物预览'}
          </span>
          <div className="browser-artifact-actions">
            {hasNavigatedAwayFromArtifact && activeArtifactOrigin && (
              <Tooltip content="已跳转至其他页面，点击回到当前产物初始页面">
                <button
                  type="button"
                  className="browser-artifact-home-btn"
                  onClick={() => navigateActive(activeArtifactOrigin.entryUrl)}
                >
                  <Home size={12} />
                  <span>回到产物首页</span>
                </button>
              </Tooltip>
            )}
            {canArtifactActions && activeArtifactOrigin && onQuoteArtifact && (
              <Tooltip content="引用到输入框（支持跨 Bot 与远端主机）">
                <button
                  type="button"
                  className="browser-artifact-action-btn"
                  aria-label="引用到输入框"
                  onClick={() => void onQuoteArtifact(activeArtifactOrigin)}
                >
                  <Paperclip size={12} />
                  <span>引用</span>
                </button>
              </Tooltip>
            )}
            {canArtifactActions && activeArtifactOrigin && onOpenArtifactWebShare && (
              <Tooltip content={isArtifactWebShared ? '网页外链已开启（点击管理链接）' : '生成网页外链供查看或下载'}>
                <button
                  type="button"
                  className={`browser-artifact-action-btn ${isArtifactWebShared ? 'is-web-shared' : ''}`}
                  aria-label="网页外链"
                  onClick={() => onOpenArtifactWebShare(activeArtifactOrigin)}
                >
                  <Link2 size={12} />
                  <span>{isArtifactWebShared ? '外链中' : '外链'}</span>
                </button>
              </Tooltip>
            )}
          </div>
        </div>
      )}

      <div className="browser-toolbar">
        <div className="browser-nav-btns">
          <Tooltip content="后退"><button
            type="button"
            className="browser-tool-btn"
            aria-label="后退"
            disabled={!activeTab?.canGoBack}
            onClick={() => activeWebview?.goBack()}
          >
            <ArrowLeft size={15} />
          </button></Tooltip>
          <Tooltip content="前进"><button
            type="button"
            className="browser-tool-btn"
            aria-label="前进"
            disabled={!activeTab?.canGoForward}
            onClick={() => activeWebview?.goForward()}
          >
            <ArrowRight size={15} />
          </button></Tooltip>
          <Tooltip content={activeTab?.loading ? '停止加载' : '刷新'}><button
            type="button"
            className="browser-tool-btn"
            aria-label={activeTab?.loading ? '停止加载' : '刷新'}
            disabled={!activeTab?.url}
            onClick={() => {
              if (!activeWebview) return
              if (activeTab?.loading) activeWebview.stop()
              else activeWebview.reload()
            }}
          >
            {activeTab?.loading ? <X size={15} /> : <RotateCw size={14} />}
          </button></Tooltip>
        </div>

        <form
          className="browser-url-form"
          onSubmit={(e) => {
            e.preventDefault()
            navigateActive(urlDraft)
          }}
        >
          <Globe size={13} className="browser-url-icon" />
          <input
            ref={urlInputRef}
            type="text"
            className="browser-url-input"
            value={urlDraft}
            placeholder="输入网址，如 http://localhost:3000"
            aria-label="网页地址栏"
            spellCheck={false}
            onChange={(e) => setUrlDraft(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
          />
        </form>

        <Tooltip content={pickingTabId ? '取消选取元素（Esc）' : '选取页面元素到聊天框'}><button
          type="button"
          className={`browser-tool-btn ${pickingTabId === activeTab?.id ? 'is-picking' : ''}`}
          aria-label={pickingTabId ? '取消选取元素' : '选取页面元素到聊天框'}
          aria-pressed={pickingTabId === activeTab?.id}
          disabled={!activeTab?.url || activeTab.loading}
          onClick={() => {
            setCropMode(false)
            setCropRect(null)
            setPickingTabId((id) => id === activeTab?.id ? null : activeTab?.id ?? null)
          }}
        >
          <MousePointer2 size={15} />
        </button></Tooltip>
        {cropMode ? (
          <Tooltip content="取消框选截图（Esc）">
            <button
              type="button"
              className="browser-tool-btn is-picking"
              aria-label="取消框选截图"
              aria-pressed
              onClick={() => {
                setCropMode(false)
                setCropRect(null)
                setCropDragging(false)
              }}
            >
              <Camera size={15} />
            </button>
          </Tooltip>
        ) : (
          <DropdownMenu.Root>
            <Tooltip content="网页截图">
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  className="browser-tool-btn"
                  aria-label="网页截图"
                  disabled={!activeTab?.url || activeTab.loading || capturing}
                >
                  {capturing ? <Loader2 size={14} className="spin-icon" /> : <Camera size={15} />}
                </button>
              </DropdownMenu.Trigger>
            </Tooltip>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="popup browser-capture-menu" sideOffset={6} align="end">
                {onAttachScreenshot && (
                  <DropdownMenu.Item
                    className="popup-item"
                    onSelect={() => void captureActivePage('chat')}
                  >
                    <Send size={14} />
                    <span>截图发送到聊天框</span>
                  </DropdownMenu.Item>
                )}
                <DropdownMenu.Item
                  className="popup-item"
                  onSelect={() => {
                    setPickingTabId(null)
                    setCropRect(null)
                    setCropDragging(false)
                    setCropMode(true)
                  }}
                >
                  <Crop size={14} />
                  <span>框选区域截图</span>
                </DropdownMenu.Item>
                <DropdownMenu.Separator className="popup-separator" />
                <DropdownMenu.Item
                  className="popup-item"
                  onSelect={() => void captureActivePage('clipboard')}
                >
                  <Copy size={14} />
                  <span>复制截图到剪贴板</span>
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className="popup-item"
                  onSelect={() => void captureActivePage('save')}
                >
                  <Download size={14} />
                  <span>保存截图到本地…</span>
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        )}
        {activeTab?.fileInput && isHtmlFileInput(activeTab.fileInput) && onViewFileSource && (
          <Tooltip content="查看 HTML 源码">
            <button
              type="button"
              className="browser-tool-btn"
              aria-label="查看 HTML 源码"
              onClick={() => onViewFileSource(activeTab.fileInput!)}
            >
              <Code2 size={15} />
            </button>
          </Tooltip>
        )}
        <Tooltip content="在系统浏览器中打开"><button
          type="button"
          className="browser-tool-btn"
          aria-label="在系统浏览器中打开"
          disabled={!activeTab?.url || isHtmlPreviewUrl(activeTab.url)}
          onClick={() => {
            if (activeTab?.url) {
              void window.desktopApi.window.openExternal(activeTab.url)
            }
          }}
        >
          <ExternalLink size={15} />
        </button></Tooltip>
      </div>

      <div className="browser-viewport-toolbar" aria-label="网页预览尺寸">
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button type="button" className="browser-viewport-trigger" aria-label="选择预览设备">
              {viewport === 'auto'
                ? '自适应'
                : viewport === 'custom'
                  ? '自定义'
                  : activeSavedPreset
                    ? activeSavedPreset.label
                    : viewport in viewportPresets
                      ? viewportPresets[viewport as keyof typeof viewportPresets].label
                      : '自适应'}
              <ChevronDown size={12} />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="popup browser-viewport-menu" sideOffset={6} align="start">
              {(['auto', 'desktop', 'tablet', 'mobile'] as BuiltinViewportPreset[]).map((option) => (
                <DropdownMenu.Item key={option} className="popup-item browser-viewport-option" onSelect={() => selectViewport(option)}>
                  <span className="browser-viewport-option-main">
                    <span>{option === 'auto' ? '自适应' : viewportPresets[option as keyof typeof viewportPresets].label}</span>
                    {option !== 'auto' && (
                      <span className="browser-viewport-option-dim">
                        {viewportPresets[option as keyof typeof viewportPresets].width}×{viewportPresets[option as keyof typeof viewportPresets].height}
                      </span>
                    )}
                  </span>
                  {viewport === option && <Check size={13} />}
                </DropdownMenu.Item>
              ))}
              {savedPresets.length > 0 && (
                <>
                  <DropdownMenu.Separator className="popup-separator" />
                  {savedPresets.map((preset) => {
                    const key: ViewportSelection = `saved:${preset.id}`
                    const dimText = `${preset.width}×${preset.height}`
                    const showDim = preset.label.replace(/\s+/g, '') !== dimText
                    return (
                      <DropdownMenu.Item
                        key={key}
                        className="popup-item browser-viewport-option browser-viewport-saved-option"
                        onSelect={() => selectViewport(key)}
                      >
                        <span className="browser-viewport-option-main">
                          <span className="browser-viewport-option-label">{preset.label}</span>
                          {showDim && <span className="browser-viewport-option-dim">{dimText}</span>}
                        </span>
                        <span className="browser-viewport-option-end">
                          {viewport === key && <Check size={13} />}
                          <button
                            type="button"
                            className="browser-viewport-delete-btn"
                            title="删除此预设"
                            aria-label={`删除预设 ${preset.label}`}
                            onClick={(e) => {
                              e.preventDefault()
                              e.stopPropagation()
                              handleDeleteSavedPreset(preset.id)
                            }}
                          >
                            <Trash2 size={12} />
                          </button>
                        </span>
                      </DropdownMenu.Item>
                    )
                  })}
                </>
              )}
              <DropdownMenu.Separator className="popup-separator" />
              <DropdownMenu.Item className="popup-item browser-viewport-option" onSelect={() => selectViewport('custom')}>
                <span>自定义尺寸</span>
                {viewport === 'custom' && <Check size={13} />}
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        {viewport === 'custom' ? (
          savingPreset ? (
            <form
              className="browser-viewport-save-form"
              onSubmit={(e) => {
                e.preventDefault()
                handleSaveCustomPreset()
              }}
            >
              <input
                type="text"
                className="browser-viewport-preset-input"
                value={presetNameDraft}
                placeholder={`预设名（默认 ${customSize.width}×${customSize.height}）`}
                aria-label="自定义尺寸预设名称"
                autoFocus
                maxLength={24}
                onChange={(e) => setPresetNameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    setSavingPreset(false)
                    setPresetNameDraft('')
                  }
                }}
              />
              <Tooltip content="保存预设">
                <button type="submit" className="browser-viewport-save-btn is-confirm" aria-label="保存预设">
                  <Check size={13} />
                </button>
              </Tooltip>
              <Tooltip content="取消">
                <button
                  type="button"
                  className="browser-viewport-save-btn"
                  aria-label="取消保存预设"
                  onClick={() => {
                    setSavingPreset(false)
                    setPresetNameDraft('')
                  }}
                >
                  <X size={13} />
                </button>
              </Tooltip>
            </form>
          ) : (
            <div className="browser-viewport-dimensions">
              <Tooltip content="宽度（像素）"><input type="number" min={VIEWPORT_DIMENSION_LIMITS.min} max={VIEWPORT_DIMENSION_LIMITS.max} value={widthDraft}
                aria-label="预览宽度（像素）" onChange={(e) => setWidthDraft(e.target.value)}
                onBlur={() => commitDimension('width')}
                onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} /></Tooltip>
              <span>×</span>
              <Tooltip content="高度（像素）"><input type="number" min={VIEWPORT_DIMENSION_LIMITS.min} max={VIEWPORT_DIMENSION_LIMITS.max} value={heightDraft}
                aria-label="预览高度（像素）" onChange={(e) => setHeightDraft(e.target.value)}
                onBlur={() => commitDimension('height')}
                onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} /></Tooltip>
              <Tooltip content="固化为常用尺寸预设">
                <button
                  type="button"
                  className="browser-viewport-save-btn"
                  aria-label="固化为常用尺寸预设"
                  onClick={() => {
                    commitDimension('width')
                    commitDimension('height')
                    setPresetNameDraft('')
                    setSavingPreset(true)
                  }}
                >
                  <BookmarkPlus size={14} />
                </button>
              </Tooltip>
            </div>
          )
        ) : <span className="browser-viewport-size">{dimensions ? `${dimensions.width} × ${dimensions.height}` : '跟随面板'}</span>}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button type="button" className="browser-viewport-trigger" aria-label="预览缩放" disabled={!dimensions}>
              {zoom}% <ChevronDown size={12} />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="popup browser-viewport-menu browser-zoom-menu" sideOffset={6} align="end">
              {BROWSER_ZOOM_LEVELS.map((level) => (
                <DropdownMenu.Item key={level} className="popup-item browser-viewport-option" onSelect={() => setZoom(level)}>
                  <span>{level}%</span>{zoom === level && <Check size={13} />}
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>

      <div className={`browser-stage ${dimensions ? 'is-device-preview' : ''}`}>
        <div
          ref={viewportFrameRef}
          className="browser-viewport-frame"
          style={dimensions ? { width: dimensions.width * zoom / 100, height: dimensions.height * zoom / 100 } : undefined}
        >
          {tabs.map((tab) => {
            if (!tab.url && !tab.fileInput) return null
            if (tab.fileInput) {
              return (
                <PreviewFileTab
                  key={tab.id}
                  tab={tab}
                  active={tab.id === activeTab?.id}
                  isResizing={isResizing}
                  dimensions={dimensions}
                  zoom={zoom}
                  registerRef={registerRef}
                  onUpdateTab={onUpdateTab}
                  onViewFileSource={onViewFileSource}
                />
              )
            }
            return (
              <PreviewWebview
                key={tab.id}
                tab={tab}
                active={tab.id === activeTab?.id}
                isResizing={isResizing}
                dimensions={dimensions}
                zoom={zoom}
                registerRef={registerRef}
                onUpdateTab={onUpdateTab}
              />
            )
          })}
          {cropMode && activeTab?.url && (
            <div
              className="browser-crop-overlay"
              role="region"
              aria-label="框选截图区域"
              onMouseDown={handleCropPointerDown}
              onMouseMove={handleCropPointerMove}
              onMouseUp={handleCropPointerUp}
            >
              {!cropRect && (
                <div className="browser-crop-hint">
                  拖拽框选要截取的区域 · 按 Esc 取消
                </div>
              )}
              {cropRect && cropRect.width > 1 && cropRect.height > 1 && (
                <div
                  className="browser-crop-box"
                  style={{
                    left: cropRect.x,
                    top: cropRect.y,
                    width: cropRect.width,
                    height: cropRect.height,
                  }}
                >
                  <span className={`browser-crop-size ${cropRect.y < 28 ? 'is-inside' : ''}`}>
                    {Math.round(cropRect.width / (dimensions ? zoom / 100 : 1))} ×{' '}
                    {Math.round(cropRect.height / (dimensions ? zoom / 100 : 1))}
                  </span>
                  {!cropDragging && cropRect.width >= 8 && cropRect.height >= 8 && (
                    <div
                      className={`browser-crop-actions ${
                        viewportFrameRef.current &&
                        cropRect.y + cropRect.height + 44 > viewportFrameRef.current.clientHeight
                          ? 'is-above'
                          : ''
                      }`}
                    >
                      {onAttachScreenshot && (
                        <button
                          type="button"
                          className="browser-crop-action-btn is-primary"
                          disabled={capturing}
                          onClick={() => void captureActivePage('chat', cropRect)}
                        >
                          <Send size={12} />
                          <span>发到聊天框</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="browser-crop-action-btn"
                        disabled={capturing}
                        onClick={() => void captureActivePage('clipboard', cropRect)}
                      >
                        <Copy size={12} />
                        <span>复制</span>
                      </button>
                      <button
                        type="button"
                        className="browser-crop-action-btn"
                        disabled={capturing}
                        onClick={() => void captureActivePage('save', cropRect)}
                      >
                        <Download size={12} />
                        <span>保存</span>
                      </button>
                      <button
                        type="button"
                        className="browser-crop-action-btn"
                        disabled={capturing}
                        onClick={() => {
                          setCropMode(false)
                          setCropRect(null)
                        }}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
          {(!activeTab || (!activeTab.url && !activeTab.fileInput)) && (
            <div className="browser-empty">
              <Globe size={32} />
              <strong>浏览器</strong>
              <p>粘贴或输入 URL 以打开网页。</p>
            </div>
          )}
        </div>
      </div>
    </aside>
  )
}
