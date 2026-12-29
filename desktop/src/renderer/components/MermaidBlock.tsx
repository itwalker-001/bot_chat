import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { AlertCircle, Check, Code2, Copy, Eye, Layers, Loader2, Maximize2 } from 'lucide-react'
import { useCopy } from '../hooks/useCopy'
import { Tooltip } from './Tooltip'
import { ImageLightbox } from './ImageLightbox'
import {
  getMermaidDiagramLabel,
  normalizeMermaidSvgForImage,
  resolveMermaidRenderConfig,
  type MermaidDocTheme,
} from './mermaid-utils'

const MAX_CACHE_ENTRIES = 120
const svgCache = new Map<string, string>()

let mermaidModulePromise: Promise<typeof import('mermaid').default> | null = null
let renderQueue: Promise<unknown> = Promise.resolve()
let renderCounter = 0

function readDocumentTheme(): MermaidDocTheme {
  if (typeof document === 'undefined') return 'light'
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'
}

function getMermaidModule(): Promise<typeof import('mermaid').default> {
  if (!mermaidModulePromise) {
    mermaidModulePromise = import('mermaid').then((mod) => mod.default)
  }
  return mermaidModulePromise
}

function setCachedSvg(key: string, svg: string): void {
  if (svgCache.has(key)) {
    svgCache.delete(key)
  } else if (svgCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = svgCache.keys().next().value
    if (oldest !== undefined) svgCache.delete(oldest)
  }
  svgCache.set(key, svg)
}

function renderMermaidSvg(code: string, docTheme: MermaidDocTheme): Promise<string> {
  const cacheKey = `${docTheme}\0${code}`
  const cached = svgCache.get(cacheKey)
  if (cached) return Promise.resolve(cached)

  const task = renderQueue.then(async () => {
    const hit = svgCache.get(cacheKey)
    if (hit) return hit

    const config = resolveMermaidRenderConfig(docTheme)
    const mermaid = await getMermaidModule()
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      theme: config.theme,
    })

    const id = `botchat-mermaid-${++renderCounter}`
    try {
      const { svg } = await mermaid.render(id, code)
      setCachedSvg(cacheKey, svg)
      return svg
    } finally {
      // Clean up any stray temporary container Mermaid might leave on parse errors
      if (typeof document !== 'undefined') {
        document.getElementById(`d${id}`)?.remove()
      }
    }
  })

  renderQueue = task.catch(() => {})
  return task
}

export type SaveMermaidAsArtifactFn = (input: {
  svg: string
  title: string
  fileName: string
}) => Promise<boolean> | boolean

export function MermaidBlock({
  code,
  onSaveAsArtifact,
}: {
  code: string
  onSaveAsArtifact?: SaveMermaidAsArtifactFn
}) {
  const trimmedCode = code.trim()
  const { copied, copy } = useCopy()
  const [docTheme, setDocTheme] = useState<MermaidDocTheme>(readDocumentTheme)
  const [viewMode, setViewMode] = useState<'diagram' | 'source'>('diagram')
  const [svg, setSvg] = useState<string>(() => svgCache.get(`${readDocumentTheme()}\0${trimmedCode}`) ?? '')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState<boolean>(() => !svgCache.has(`${readDocumentTheme()}\0${trimmedCode}`))
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null)
  const [savingArtifact, setSavingArtifact] = useState(false)
  const [savedArtifact, setSavedArtifact] = useState(false)
  const savedTimerRef = useRef<number | null>(null)
  const headingId = useId()

  useEffect(() => {
    return () => {
      if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current)
    }
  }, [])

  const diagramLabel = useMemo(() => getMermaidDiagramLabel(trimmedCode), [trimmedCode])
  const renderConfig = useMemo(() => resolveMermaidRenderConfig(docTheme), [docTheme])

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    const root = document.documentElement
    const observer = new MutationObserver(() => {
      setDocTheme(readDocumentTheme())
    })
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!trimmedCode) {
      setSvg('')
      setError(null)
      setLoading(false)
      return
    }

    const cacheKey = `${docTheme}\0${trimmedCode}`
    const cached = svgCache.get(cacheKey)
    if (cached) {
      setSvg(cached)
      setError(null)
      setLoading(false)
      return
    }

    let cancelled = false
    setLoading(true)
    const timer = window.setTimeout(() => {
      void renderMermaidSvg(trimmedCode, docTheme)
        .then((rendered) => {
          if (cancelled) return
          setSvg(rendered)
          setError(null)
          setLoading(false)
        })
        .catch((err) => {
          if (cancelled) return
          const msg = err instanceof Error ? err.message : String(err)
          setError(msg || 'Mermaid 语法解析失败')
          setLoading(false)
        })
    }, 160)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [trimmedCode, docTheme])

  useEffect(() => {
    if (!lightboxOpen || !svg) {
      setLightboxUrl(null)
      return
    }
    const normalized = normalizeMermaidSvgForImage(svg, {
      background: renderConfig.background,
      padding: 24,
    })
    const blob = new Blob([normalized], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    setLightboxUrl(url)
    return () => {
      URL.revokeObjectURL(url)
    }
  }, [lightboxOpen, svg, renderConfig.background])

  const handleSaveAsArtifact = useCallback(async () => {
    if (!onSaveAsArtifact || !svg || savingArtifact) return
    setSavingArtifact(true)
    try {
      const normalized = normalizeMermaidSvgForImage(svg, {
        background: renderConfig.background,
        padding: 24,
      })
      const ok = await onSaveAsArtifact({
        svg: normalized,
        title: diagramLabel,
        fileName: `${diagramLabel}.svg`,
      })
      if (ok) {
        setSavedArtifact(true)
        if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current)
        savedTimerRef.current = window.setTimeout(() => setSavedArtifact(false), 2000)
      }
    } finally {
      setSavingArtifact(false)
    }
  }, [onSaveAsArtifact, svg, savingArtifact, renderConfig.background, diagramLabel])

  const showSource = viewMode === 'source' || (!svg && Boolean(error))

  return (
    <div className="md-mermaid-block" role="region" aria-labelledby={headingId}>
      <div className="md-mermaid-toolbar">
        <span id={headingId} className="md-mermaid-label">
          {diagramLabel}
        </span>
        <div className="md-mermaid-actions">
          {svg && (
            <Tooltip content={viewMode === 'source' ? '查看图表' : '查看源码'}>
              <button
                type="button"
                className={`md-mermaid-btn ${viewMode === 'source' ? 'is-active' : ''}`}
                aria-label={viewMode === 'source' ? '查看图表' : '查看源码'}
                onClick={() => setViewMode((prev) => (prev === 'source' ? 'diagram' : 'source'))}
              >
                {viewMode === 'source' ? <Eye size={12} /> : <Code2 size={12} />}
                <span>{viewMode === 'source' ? '图表' : '源码'}</span>
              </button>
            </Tooltip>
          )}
          {svg && (
            <Tooltip content="放大查看">
              <button
                type="button"
                className="md-mermaid-btn"
                aria-label="放大查看"
                onClick={() => setLightboxOpen(true)}
              >
                <Maximize2 size={12} />
                <span>放大</span>
              </button>
            </Tooltip>
          )}
          {svg && onSaveAsArtifact && (
            <Tooltip content={savingArtifact ? '正在存为产物…' : savedArtifact ? '已存为产物' : '存为产物'}>
              <button
                type="button"
                className={`md-mermaid-btn ${savedArtifact ? 'is-copied' : ''}`}
                aria-label={savedArtifact ? '已存为产物' : '存为产物'}
                disabled={savingArtifact}
                onClick={() => void handleSaveAsArtifact()}
              >
                {savingArtifact ? (
                  <Loader2 size={12} className="spin-icon" />
                ) : savedArtifact ? (
                  <Check size={12} />
                ) : (
                  <Layers size={12} />
                )}
                <span>{savedArtifact ? '已存' : '存为产物'}</span>
              </button>
            </Tooltip>
          )}
          <Tooltip content={copied ? '已复制代码' : '复制代码'}>
            <button
              type="button"
              className={`md-mermaid-btn ${copied ? 'is-copied' : ''}`}
              aria-label={copied ? '已复制代码' : '复制代码'}
              onClick={() => void copy(trimmedCode)}
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
              <span>{copied ? '已复制' : '复制'}</span>
            </button>
          </Tooltip>
        </div>
      </div>

      {showSource ? (
        <div className="md-mermaid-source-wrap">
          {error && (
            <div className="md-mermaid-error" role="status">
              <AlertCircle size={13} />
              <span>图表渲染失败，已回退显示源码：{error.split('\n')[0]}</span>
            </div>
          )}
          <pre className="md-mermaid-source">
            <code>{trimmedCode}</code>
          </pre>
        </div>
      ) : svg ? (
        <div
          className="md-mermaid-canvas"
          title="双击放大查看"
          onDoubleClick={() => setLightboxOpen(true)}
          // Mermaid runs with securityLevel: 'strict'
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <div className="md-mermaid-loading">
          {loading ? '正在渲染图表…' : '暂无可渲染内容'}
        </div>
      )}

      {lightboxOpen && lightboxUrl && (
        <ImageLightbox
          src={lightboxUrl}
          name={`${diagramLabel}.svg`}
          savingArtifact={savingArtifact}
          savedArtifact={savedArtifact}
          onSaveAsArtifact={onSaveAsArtifact ? () => void handleSaveAsArtifact() : undefined}
          onClose={() => setLightboxOpen(false)}
        />
      )}
    </div>
  )
}
