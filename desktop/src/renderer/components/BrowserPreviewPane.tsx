import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Globe,
  Loader2,
  PanelRightClose,
  Plus,
  RotateCw,
  X,
} from 'lucide-react'
import type { ElectronWebviewElement } from '../env'

export interface BrowserPreviewTab {
  id: string
  url: string
  title: string
  loading?: boolean
  canGoBack?: boolean
  canGoForward?: boolean
  errorText?: string
}

export function normalizeBrowserUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\d{1,3}(?:\.\d{1,3}){3})(:\d+)?(\/|$)/i.test(trimmed)) {
    return `http://${trimmed}`
  }
  return `https://${trimmed}`
}

export function fallbackTabTitle(url: string): string {
  if (!url) return '新标签页'
  try {
    const parsed = new URL(url)
    return parsed.host || url
  } catch {
    return url
  }
}

function PreviewWebview({
  tab,
  active,
  isResizing,
  registerRef,
  onUpdateTab,
}: {
  tab: BrowserPreviewTab
  active: boolean
  isResizing: boolean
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
    >
      <webview
        ref={webviewRef}
        className="browser-webview"
        src={initialUrlRef.current}
        partition="persist:preview"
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
}) {
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0]
  const [urlDraft, setUrlDraft] = useState(activeTab?.url ?? '')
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
              <div
                key={tab.id}
                role="tab"
                aria-selected={isActive}
                className={`browser-tab ${isActive ? 'is-active' : ''}`}
                title={tab.url || tab.title}
                onClick={() => onSelectTab(tab.id)}
              >
                {tab.loading ? (
                  <Loader2 size={13} className="spin-icon browser-tab-icon" />
                ) : (
                  <Globe size={13} className="browser-tab-icon" />
                )}
                <span className="browser-tab-title">{tab.title || fallbackTabTitle(tab.url)}</span>
                <button
                  type="button"
                  className="browser-tab-close"
                  title="关闭标签页"
                  aria-label={`关闭标签页 ${tab.title || '新标签页'}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    onCloseTab(tab.id)
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            )
          })}
          <button
            type="button"
            className="browser-tab-add"
            title="新建浏览器标签页"
            aria-label="新建浏览器标签页"
            onClick={onAddTab}
          >
            <Plus size={14} />
          </button>
        </div>
        <button
          type="button"
          className="browser-pane-close"
          title="收起预览面板"
          aria-label="收起预览面板"
          onClick={onClosePane}
        >
          <PanelRightClose size={16} />
        </button>
      </div>

      <div className="browser-toolbar">
        <div className="browser-nav-btns">
          <button
            type="button"
            className="browser-tool-btn"
            title="后退"
            aria-label="后退"
            disabled={!activeTab?.canGoBack}
            onClick={() => activeWebview?.goBack()}
          >
            <ArrowLeft size={15} />
          </button>
          <button
            type="button"
            className="browser-tool-btn"
            title="前进"
            aria-label="前进"
            disabled={!activeTab?.canGoForward}
            onClick={() => activeWebview?.goForward()}
          >
            <ArrowRight size={15} />
          </button>
          <button
            type="button"
            className="browser-tool-btn"
            title={activeTab?.loading ? '停止加载' : '刷新'}
            aria-label={activeTab?.loading ? '停止加载' : '刷新'}
            disabled={!activeTab?.url}
            onClick={() => {
              if (!activeWebview) return
              if (activeTab?.loading) activeWebview.stop()
              else activeWebview.reload()
            }}
          >
            {activeTab?.loading ? <X size={15} /> : <RotateCw size={14} />}
          </button>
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

        <button
          type="button"
          className="browser-tool-btn"
          title="在系统浏览器中打开"
          aria-label="在系统浏览器中打开"
          disabled={!activeTab?.url}
          onClick={() => {
            if (activeTab?.url) {
              void window.desktopApi.window.openExternal(activeTab.url)
            }
          }}
        >
          <ExternalLink size={15} />
        </button>
      </div>

      <div className="browser-stage">
        {tabs.map((tab) =>
          tab.url ? (
            <PreviewWebview
              key={tab.id}
              tab={tab}
              active={tab.id === activeTab?.id}
              isResizing={isResizing}
              registerRef={registerRef}
              onUpdateTab={onUpdateTab}
            />
          ) : null,
        )}
        {(!activeTab || !activeTab.url) && (
          <div className="browser-empty">
            <Globe size={28} />
            <strong>内置网页预览</strong>
            <p>点击聊天中的链接，或在上方地址栏输入网址（如 localhost:3000）即可在此并排预览。</p>
          </div>
        )}
      </div>
    </aside>
  )
}
