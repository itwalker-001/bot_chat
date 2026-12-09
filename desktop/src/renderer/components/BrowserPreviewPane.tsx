import { useEffect, useRef, useState } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ExternalLink,
  Globe,
  Loader2,
  PanelRightClose,
  MousePointer2,
  Plus,
  RotateCw,
  X,
} from 'lucide-react'
import type { ElectronWebviewElement } from '../env'
import type { FilePreviewInput } from '@shared/ipc'
import { isHtmlPreviewUrl } from '@shared/html-preview'
import { buildElementPickerScript, cancelElementPickerScript, isPickedWebElement, type PickedWebElement } from './browser-element-picker'
import { Tooltip } from './Tooltip'

export interface BrowserPreviewTab {
  id: string
  url: string
  title: string
  loading?: boolean
  canGoBack?: boolean
  canGoForward?: boolean
  errorText?: string
  fileInput?: FilePreviewInput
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

const viewportPresets = {
  desktop: { label: '桌面', width: 1920, height: 1080 },
  tablet: { label: '平板', width: 768, height: 1024 },
  mobile: { label: '手机', width: 390, height: 844 },
} as const

type ViewportPreset = 'auto' | 'custom' | keyof typeof viewportPresets
const zoomLevels = [50, 75, 100, 125] as const
const dimensionLimits = { min: 240, max: 3840 }

function clampDimension(value: string, fallback: number): number {
  const parsed = Number(value)
  return value.trim() && Number.isFinite(parsed)
    ? Math.min(dimensionLimits.max, Math.max(dimensionLimits.min, Math.round(parsed)))
    : fallback
}

function PreviewFileTab({ tab, onUpdateTab, ...props }: Parameters<typeof PreviewWebview>[0]) {
  const [retry, setRetry] = useState(0)
  const updateRef = useRef(onUpdateTab)
  updateRef.current = onUpdateTab
  useEffect(() => {
    if (!tab.fileInput) return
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
  }, [tab.id, tab.fileInput, retry])

  if (tab.url) return <PreviewWebview {...props} tab={tab} onUpdateTab={onUpdateTab} />
  if (!props.active) return null
  return (
    <div className="browser-empty" role={tab.errorText ? 'alert' : 'status'}>
      {tab.loading ? <><Loader2 size={24} className="spin-icon" /><p>正在读取文件…</p></> : <>
        <p>{tab.errorText}</p>
        <button type="button" className="button-secondary" onClick={() => setRetry((value) => value + 1)}>重试</button>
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
  const onUpdateRef = useRef(onUpdateTab)
  onUpdateRef.current = onUpdateTab

  useEffect(() => {
    const el = webviewRef.current
    registerRef(tab.id, el)
    if (!el) return

    const syncNav = (url?: string) => {
      let canGoBack = false
      let canGoForward = false
      try {
        canGoBack = el.canGoBack()
        canGoForward = el.canGoForward()
      } catch {
        // webview not attached yet
      }
      onUpdateRef.current(tab.id, {
        ...(url ? { url } : {}),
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

    el.addEventListener('did-start-loading', handleStartLoading)
    el.addEventListener('did-stop-loading', handleStopLoading)
    el.addEventListener('did-navigate', handleNavigate)
    el.addEventListener('did-navigate-in-page', handleNavigate)
    el.addEventListener('page-title-updated', handleTitleUpdated)
    el.addEventListener('did-fail-load', handleFailLoad)

    return () => {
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
}) {
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0]
  const [urlDraft, setUrlDraft] = useState(activeTab?.url ?? '')
  const [viewport, setViewport] = useState<ViewportPreset>('auto')
  const [zoom, setZoom] = useState(75)
  const [customSize, setCustomSize] = useState({ width: 393, height: 852 })
  const [widthDraft, setWidthDraft] = useState('393')
  const [heightDraft, setHeightDraft] = useState('852')
  const [pickingTabId, setPickingTabId] = useState<string | null>(null)
  const dimensions = viewport === 'auto' ? null : viewport === 'custom' ? customSize : viewportPresets[viewport]

  const selectViewport = (next: ViewportPreset) => {
    if (next === 'custom' && viewport !== 'custom') {
      const size = dimensions ?? customSize
      setCustomSize({ width: size.width, height: size.height })
      setWidthDraft(String(size.width))
      setHeightDraft(String(size.height))
    }
    setViewport(next)
  }
  const commitDimension = (axis: 'width' | 'height') => {
    const next = clampDimension(axis === 'width' ? widthDraft : heightDraft, customSize[axis])
    setCustomSize((size) => ({ ...size, [axis]: next }))
    if (axis === 'width') setWidthDraft(String(next))
    else setHeightDraft(String(next))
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
              <Tooltip content={tab.url || tab.title}><div
                key={tab.id}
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
          onClick={() => setPickingTabId((id) => id === activeTab?.id ? null : activeTab?.id ?? null)}
        >
          <MousePointer2 size={15} />
        </button></Tooltip>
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
              {viewport === 'auto' ? '自适应' : viewport === 'custom' ? '自定义' : viewportPresets[viewport].label}
              <ChevronDown size={12} />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="popup browser-viewport-menu" sideOffset={6} align="start">
              {(['auto', 'desktop', 'tablet', 'mobile', 'custom'] as ViewportPreset[]).map((option) => (
                <DropdownMenu.Item key={option} className="popup-item browser-viewport-option" onSelect={() => selectViewport(option)}>
                  <span>{option === 'auto' ? '自适应' : option === 'custom' ? '自定义尺寸' : viewportPresets[option].label}</span>
                  {viewport === option && <Check size={13} />}
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        {viewport === 'custom' ? (
          <div className="browser-viewport-dimensions">
            <Tooltip content="宽度（像素）"><input type="number" min={dimensionLimits.min} max={dimensionLimits.max} value={widthDraft}
              aria-label="预览宽度（像素）"  onChange={(e) => setWidthDraft(e.target.value)}
              onBlur={() => commitDimension('width')}
              onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} /></Tooltip>
            <span>×</span>
            <Tooltip content="高度（像素）"><input type="number" min={dimensionLimits.min} max={dimensionLimits.max} value={heightDraft}
              aria-label="预览高度（像素）"  onChange={(e) => setHeightDraft(e.target.value)}
              onBlur={() => commitDimension('height')}
              onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} /></Tooltip>
          </div>
        ) : <span className="browser-viewport-size">{dimensions ? `${dimensions.width} × ${dimensions.height}` : '跟随面板'}</span>}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button type="button" className="browser-viewport-trigger" aria-label="预览缩放" disabled={!dimensions}>
              {zoom}% <ChevronDown size={12} />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="popup browser-viewport-menu browser-zoom-menu" sideOffset={6} align="end">
              {zoomLevels.map((level) => (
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
          className="browser-viewport-frame"
          style={dimensions ? { width: dimensions.width * zoom / 100, height: dimensions.height * zoom / 100 } : undefined}
        >
          {tabs.map((tab) => {
            if (!tab.url && !tab.fileInput) return null
            const Preview = tab.fileInput ? PreviewFileTab : PreviewWebview
            return (
              <Preview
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
