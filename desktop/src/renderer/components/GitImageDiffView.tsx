import { useCallback, useRef, useState } from 'react'
import { Columns2, Layers, SplitSquareHorizontal } from 'lucide-react'
import { ImageLightbox } from './ImageLightbox'

type ImageDiffMode = 'side-by-side' | 'swipe' | 'onion'

export function GitImageDiffView({
  path,
  oldImageDataUrl,
  newImageDataUrl,
}: {
  path: string
  oldImageDataUrl?: string
  newImageDataUrl?: string
}) {
  const hasBoth = Boolean(oldImageDataUrl && newImageDataUrl)
  const [mode, setMode] = useState<ImageDiffMode>('side-by-side')
  const [swipePct, setSwipePct] = useState(50)
  const [onionOpacity, setOnionOpacity] = useState(50)
  const [oldDims, setOldDims] = useState<{ w: number; h: number } | null>(null)
  const [newDims, setNewDims] = useState<{ w: number; h: number } | null>(null)
  const [lightbox, setLightbox] = useState<{ src: string; name: string } | null>(null)
  const swipeStageRef = useRef<HTMLDivElement>(null)
  const draggingSwipeRef = useRef(false)

  const updateSwipeFromClientX = useCallback((clientX: number) => {
    const el = swipeStageRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0) return
    const pct = ((clientX - rect.left) / rect.width) * 100
    setSwipePct(Math.min(100, Math.max(0, Math.round(pct))))
  }, [])

  if (!hasBoth) {
    return (
      <>
        <div className="git-image-diff">
          {oldImageDataUrl && (
            <div className="git-image-diff-card is-old">
              <div className="git-image-diff-label">
                修改前（已删除）{oldDims ? ` · ${oldDims.w}×${oldDims.h}` : ''}
              </div>
              <img
                src={oldImageDataUrl}
                alt={`${path} (before)`}
                className="is-zoomable"
                onClick={() => setLightbox({ src: oldImageDataUrl, name: `${path}（修改前）` })}
                onLoad={(e) => {
                  const img = e.currentTarget
                  if (img.naturalWidth > 0) setOldDims({ w: img.naturalWidth, h: img.naturalHeight })
                }}
              />
            </div>
          )}
          {newImageDataUrl && (
            <div className="git-image-diff-card is-new">
              <div className="git-image-diff-label">
                修改后（新增）{newDims ? ` · ${newDims.w}×${newDims.h}` : ''}
              </div>
              <img
                src={newImageDataUrl}
                alt={`${path} (after)`}
                className="is-zoomable"
                onClick={() => setLightbox({ src: newImageDataUrl, name: `${path}（修改后）` })}
                onLoad={(e) => {
                  const img = e.currentTarget
                  if (img.naturalWidth > 0) setNewDims({ w: img.naturalWidth, h: img.naturalHeight })
                }}
              />
            </div>
          )}
        </div>
        {lightbox && (
          <ImageLightbox
            src={lightbox.src}
            name={lightbox.name}
            onClose={() => setLightbox(null)}
          />
        )}
      </>
    )
  }

  return (
    <div className="git-image-diff-wrap">
      <div className="git-image-diff-toolbar">
        <div className="git-image-diff-modes" role="tablist" aria-label="图片对比模式">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'side-by-side'}
            className={mode === 'side-by-side' ? 'is-active' : ''}
            onClick={() => setMode('side-by-side')}
          >
            <Columns2 size={12} />
            并排
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'swipe'}
            className={mode === 'swipe' ? 'is-active' : ''}
            onClick={() => setMode('swipe')}
          >
            <SplitSquareHorizontal size={12} />
            卷帘
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'onion'}
            className={mode === 'onion' ? 'is-active' : ''}
            onClick={() => setMode('onion')}
          >
            <Layers size={12} />
            叠放
          </button>
        </div>
        {mode === 'swipe' && (
          <label className="git-image-diff-slider-label">
            <span>修改前 / 后</span>
            <input
              type="range"
              min={0}
              max={100}
              value={swipePct}
              onChange={(e) => setSwipePct(Number(e.target.value))}
            />
            <span className="git-image-diff-slider-val">{swipePct}%</span>
          </label>
        )}
        {mode === 'onion' && (
          <label className="git-image-diff-slider-label">
            <span>修改后透明度</span>
            <input
              type="range"
              min={0}
              max={100}
              value={onionOpacity}
              onChange={(e) => setOnionOpacity(Number(e.target.value))}
            />
            <span className="git-image-diff-slider-val">{onionOpacity}%</span>
          </label>
        )}
      </div>

      {mode === 'side-by-side' ? (
        <div className="git-image-diff">
          <div className="git-image-diff-card is-old">
            <div className="git-image-diff-label">
              修改前{oldDims ? ` · ${oldDims.w}×${oldDims.h}` : ''}
            </div>
            <img
              src={oldImageDataUrl}
              alt={`${path} (before)`}
              className="is-zoomable"
              onClick={() => oldImageDataUrl && setLightbox({ src: oldImageDataUrl, name: `${path}（修改前）` })}
              onLoad={(e) => {
                const img = e.currentTarget
                if (img.naturalWidth > 0) setOldDims({ w: img.naturalWidth, h: img.naturalHeight })
              }}
            />
          </div>
          <div className="git-image-diff-card is-new">
            <div className="git-image-diff-label">
              修改后{newDims ? ` · ${newDims.w}×${newDims.h}` : ''}
            </div>
            <img
              src={newImageDataUrl}
              alt={`${path} (after)`}
              className="is-zoomable"
              onClick={() => newImageDataUrl && setLightbox({ src: newImageDataUrl, name: `${path}（修改后）` })}
              onLoad={(e) => {
                const img = e.currentTarget
                if (img.naturalWidth > 0) setNewDims({ w: img.naturalWidth, h: img.naturalHeight })
              }}
            />
          </div>
        </div>
      ) : mode === 'swipe' ? (
        <div className="git-image-overlay-box">
          <div
            ref={swipeStageRef}
            className="git-image-swipe-stage"
            onPointerDown={(e) => {
              if (e.button !== 0) return
              e.currentTarget.setPointerCapture(e.pointerId)
              draggingSwipeRef.current = true
              updateSwipeFromClientX(e.clientX)
            }}
            onPointerMove={(e) => {
              if (!draggingSwipeRef.current) return
              updateSwipeFromClientX(e.clientX)
            }}
            onPointerUp={(e) => {
              draggingSwipeRef.current = false
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId)
              }
            }}
            onPointerCancel={() => {
              draggingSwipeRef.current = false
            }}
          >
            <img
              src={oldImageDataUrl}
              alt={`${path} (before)`}
              draggable={false}
              className="git-image-overlay-base"
            />
            <img
              src={newImageDataUrl}
              alt={`${path} (after)`}
              draggable={false}
              className="git-image-overlay-top"
              style={{ clipPath: `inset(0 ${100 - swipePct}% 0 0)` }}
            />
            <div
              className="git-image-swipe-divider"
              style={{ left: `${swipePct}%` }}
              aria-hidden="true"
            >
              <span className="git-image-swipe-handle" />
            </div>
            <span className="git-image-corner-tag is-left">修改后</span>
            <span className="git-image-corner-tag is-right">修改前</span>
          </div>
        </div>
      ) : (
        <div className="git-image-overlay-box">
          <div className="git-image-onion-stage">
            <img
              src={oldImageDataUrl}
              alt={`${path} (before)`}
              draggable={false}
              className="git-image-overlay-base"
            />
            <img
              src={newImageDataUrl}
              alt={`${path} (after)`}
              draggable={false}
              className="git-image-overlay-top"
              style={{ opacity: onionOpacity / 100 }}
            />
          </div>
        </div>
      )}
      {lightbox && (
        <ImageLightbox
          src={lightbox.src}
          name={lightbox.name}
          onClose={() => setLightbox(null)}
        />
      )}
    </div>
  )
}
