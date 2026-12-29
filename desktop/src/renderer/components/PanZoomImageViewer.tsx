import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react'
import { Tooltip } from './Tooltip'
import { computeFitDimensions, computeScaledDimensions, type Dimensions } from './pan-zoom-utils'

const MIN_SCALE = 0.25
const MAX_SCALE = 8
const ZOOM_STEP = 1.25

function clampScale(value: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value))
}

export function PanZoomImageViewer({
  src,
  alt,
  variant = 'default',
  enableKeyboardZoom = false,
  onBackdropClick,
  extraControls,
}: {
  src: string
  alt: string
  variant?: 'default' | 'lightbox'
  enableKeyboardZoom?: boolean
  onBackdropClick?: () => void
  extraControls?: ReactNode
}) {
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const [naturalSize, setNaturalSize] = useState<Dimensions | null>(null)
  const [stageSize, setStageSize] = useState<Dimensions | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const dragOriginRef = useRef<{ x: number; y: number; ox: number; oy: number; moved: boolean } | null>(null)

  useEffect(() => {
    setScale(1)
    setOffset({ x: 0, y: 0 })
    setNaturalSize(null)
  }, [src])

  useLayoutEffect(() => {
    const el = stageRef.current
    if (!el) return
    const measure = () => {
      const style = window.getComputedStyle(el)
      const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0)
      const padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0)
      const w = Math.max(0, el.clientWidth - padX)
      const h = Math.max(0, el.clientHeight - padY)
      setStageSize((prev) => (prev && prev.w === w && prev.h === h ? prev : { w, h }))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const displaySize = useMemo(() => {
    const base = computeFitDimensions(naturalSize, stageSize)
    return computeScaledDimensions(base, scale)
  }, [naturalSize, stageSize, scale])

  const resetView = useCallback(() => {
    setScale(1)
    setOffset({ x: 0, y: 0 })
  }, [])

  const zoomBy = useCallback((factor: number) => {
    setScale((prev) => {
      const next = clampScale(Number((prev * factor).toFixed(3)))
      if (next <= 1) setOffset({ x: 0, y: 0 })
      return next
    })
  }, [])

  useEffect(() => {
    if (!enableKeyboardZoom) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key === '+' || e.key === '=') {
        e.preventDefault()
        zoomBy(ZOOM_STEP)
      } else if (e.key === '-') {
        e.preventDefault()
        zoomBy(1 / ZOOM_STEP)
      } else if (e.key === '0') {
        e.preventDefault()
        resetView()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [enableKeyboardZoom, zoomBy, resetView])

  const handleWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault()
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12
    zoomBy(factor)
  }, [zoomBy])

  const handlePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    if (variant === 'lightbox' && e.target === e.currentTarget) {
      dragOriginRef.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y, moved: false }
      return
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    setDragging(true)
    dragOriginRef.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y, moved: false }
  }, [offset.x, offset.y, variant])

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current
    if (!origin) return
    const dx = e.clientX - origin.x
    const dy = e.clientY - origin.y
    if (!origin.moved && Math.hypot(dx, dy) > 3) {
      origin.moved = true
    }
    if (!dragging) return
    setOffset({
      x: origin.ox + dx,
      y: origin.oy + dy,
    })
  }, [dragging])

  const handlePointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current
    dragOriginRef.current = null
    setDragging(false)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    if (variant === 'lightbox' && onBackdropClick && e.target === e.currentTarget && origin && !origin.moved) {
      onBackdropClick()
    }
  }, [onBackdropClick, variant])

  const handleDoubleClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) return
    setScale((prev) => {
      if (prev !== 1) {
        setOffset({ x: 0, y: 0 })
        return 1
      }
      return 2
    })
  }, [])

  const isLightbox = variant === 'lightbox'
  const toolbar = (
    <div
      className={isLightbox ? 'pan-zoom-lightbox-bar' : 'pan-zoom-toolbar'}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="pan-zoom-controls" role="group" aria-label="图片缩放控制">
        <Tooltip content="缩小 (-)">
          <button
            type="button"
            className={isLightbox ? 'lightbox-tool-btn' : 'icon-btn'}
            aria-label="缩小图片"
            disabled={scale <= MIN_SCALE}
            onClick={() => zoomBy(1 / ZOOM_STEP)}
          >
            <ZoomOut size={14} />
          </button>
        </Tooltip>
        <span className="pan-zoom-pct">{Math.round(scale * 100)}%</span>
        <Tooltip content="放大 (+)">
          <button
            type="button"
            className={isLightbox ? 'lightbox-tool-btn' : 'icon-btn'}
            aria-label="放大图片"
            disabled={scale >= MAX_SCALE}
            onClick={() => zoomBy(ZOOM_STEP)}
          >
            <ZoomIn size={14} />
          </button>
        </Tooltip>
        <Tooltip content="重置视图 (0)">
          <button
            type="button"
            className={isLightbox ? 'lightbox-tool-btn' : 'icon-btn'}
            aria-label="重置视图"
            disabled={scale === 1 && offset.x === 0 && offset.y === 0}
            onClick={resetView}
          >
            <RotateCcw size={14} />
          </button>
        </Tooltip>
      </div>
      {naturalSize && (
        <span className="pan-zoom-meta">
          {naturalSize.w} × {naturalSize.h}
        </span>
      )}
      {extraControls && (
        <>
          <span className="pan-zoom-sep" aria-hidden="true" />
          <div className="pan-zoom-extra">{extraControls}</div>
        </>
      )}
    </div>
  )

  return (
    <div className={`pan-zoom-viewer${isLightbox ? ' is-lightbox' : ''}`}>
      {!isLightbox && toolbar}
      <div
        ref={stageRef}
        className={`pan-zoom-stage${isLightbox ? ' is-lightbox' : ''}${dragging ? ' is-dragging' : ''}`}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={handleDoubleClick}
      >
        <img
          src={src}
          alt={alt}
          draggable={false}
          className={isLightbox ? 'image-lightbox-img' : 'pan-zoom-img'}
          style={
            displaySize
              ? {
                  width: `${displaySize.w}px`,
                  height: `${displaySize.h}px`,
                  maxWidth: 'none',
                  maxHeight: 'none',
                  transform: offset.x !== 0 || offset.y !== 0 ? `translate(${offset.x}px, ${offset.y}px)` : undefined,
                }
              : {
                  transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
                }
          }
          onLoad={(e) => {
            const img = e.currentTarget
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight })
            }
          }}
        />
      </div>
      {isLightbox && toolbar}
    </div>
  )
}
