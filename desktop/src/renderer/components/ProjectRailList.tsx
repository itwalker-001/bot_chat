import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { Plus } from 'lucide-react'
import type { Project } from '@shared/types'
import { Tooltip } from './Tooltip'

interface ProjectRailListProps {
  projects: Project[]
  activeProjectId?: string
  streamingProjectIds?: Set<string>
  onSelectProject: (projectId: string) => void
  onReorderProjects: (projectIds: string[]) => void
  onCreateProject: () => void
}

interface DragState {
  projectId: string
  fromIndex: number
  dropIndex: number
  ghostLeft: number
  ghostTop: number
}

const DRAG_THRESHOLD_PX = 5
const AVATAR_TONE_COUNT = 6

function getProjectTone(seed: string): number {
  let hash = 0
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0
  }
  return hash % AVATAR_TONE_COUNT
}

export function ProjectRailList({
  projects,
  activeProjectId,
  streamingProjectIds,
  onSelectProject,
  onReorderProjects,
  onCreateProject,
}: ProjectRailListProps) {
  const [dragState, setDragState] = useState<DragState | null>(null)
  const buttonRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const suppressClickRef = useRef(false)
  const cleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    return () => {
      cleanupRef.current?.()
    }
  }, [])

  const computeDropIndex = (clientY: number, currentProjects: Project[]): number => {
    for (let i = 0; i < currentProjects.length; i += 1) {
      const el = buttonRefs.current.get(currentProjects[i].id)
      if (!el) continue
      const rect = el.getBoundingClientRect()
      if (clientY < rect.top + rect.height / 2) {
        return i
      }
    }
    return currentProjects.length
  }

  const startDragSession = (e: ReactPointerEvent<HTMLButtonElement>, project: Project, fromIndex: number) => {
    if (e.button !== 0 || projects.length <= 1) return

    cleanupRef.current?.()

    const targetEl = e.currentTarget
    const pointerId = e.pointerId
    const initialRect = targetEl.getBoundingClientRect()
    const startX = e.clientX
    const startY = e.clientY
    const offsetY = e.clientY - initialRect.top
    const ghostLeft = initialRect.left
    const currentProjects = projects

    let dragging = false
    let latestDropIndex = fromIndex

    const teardown = (commit: boolean) => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onCancel)
      cleanupRef.current = null
      document.body.classList.remove('is-dragging-project')
      try {
        if (targetEl.hasPointerCapture(pointerId)) {
          targetEl.releasePointerCapture(pointerId)
        }
      } catch {
        // ignore release errors if element unmounted
      }

      const wasDragging = dragging
      dragging = false
      setDragState(null)

      if (wasDragging) {
        suppressClickRef.current = true
        window.setTimeout(() => {
          suppressClickRef.current = false
        }, 0)

        if (commit && latestDropIndex !== fromIndex && latestDropIndex !== fromIndex + 1) {
          const nextIds = currentProjects.map((p) => p.id)
          const [moved] = nextIds.splice(fromIndex, 1)
          const insertAt = latestDropIndex > fromIndex ? latestDropIndex - 1 : latestDropIndex
          nextIds.splice(insertAt, 0, moved)
          onReorderProjects(nextIds)
        }
      }
    }

    const onPointerMove = (ev: PointerEvent) => {
      if (!dragging) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD_PX) {
          return
        }
        dragging = true
        document.body.classList.add('is-dragging-project')
        try {
          targetEl.setPointerCapture(pointerId)
        } catch {
          // non-fatal
        }
      }

      ev.preventDefault()
      latestDropIndex = computeDropIndex(ev.clientY, currentProjects)
      setDragState({
        projectId: project.id,
        fromIndex,
        dropIndex: latestDropIndex,
        ghostLeft,
        ghostTop: ev.clientY - offsetY,
      })
    }

    const onPointerUp = () => teardown(true)
    const onCancel = () => teardown(false)
    const onKeyDown = (ev: globalThis.KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        teardown(false)
      }
    }

    window.addEventListener('pointermove', onPointerMove, { passive: false })
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onCancel)
    cleanupRef.current = () => teardown(false)
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!e.altKey || projects.length <= 1) return
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    const targetIndex = e.key === 'ArrowUp' ? index - 1 : index + 1
    if (targetIndex < 0 || targetIndex >= projects.length) return
    e.preventDefault()
    const nextIds = projects.map((p) => p.id)
    const [moved] = nextIds.splice(index, 1)
    nextIds.splice(targetIndex, 0, moved)
    onReorderProjects(nextIds)
  }

  const hasEffectiveMove =
    dragState !== null &&
    dragState.dropIndex !== dragState.fromIndex &&
    dragState.dropIndex !== dragState.fromIndex + 1

  const draggingProject = dragState ? projects.find((p) => p.id === dragState.projectId) : null

  return (
    <div className={`rail-projects ${dragState ? 'is-reordering' : ''}`}>
      {projects.map((p, index) => {
        const isDragging = dragState?.projectId === p.id
        const isStreaming = Boolean(streamingProjectIds?.has(p.id))
        const showIndicatorBefore = hasEffectiveMove && dragState?.dropIndex === index
        const showIndicatorAfter =
          hasEffectiveMove && index === projects.length - 1 && dragState?.dropIndex === projects.length

        return (
          <div key={p.id} className="rail-project-slot">
            {showIndicatorBefore && <div className="rail-drop-indicator is-before" aria-hidden="true" />}
            <Tooltip content={`${p.name}${p.rootPath ? ` · ${p.rootPath}` : ''}${projects.length > 1 ? '（可拖拽排序）' : ''}`} side="right"><button
              ref={(el) => {
                if (el) {
                  buttonRefs.current.set(p.id, el)
                } else {
                  buttonRefs.current.delete(p.id)
                }
              }}
              type="button"
              className={`rail-project-btn ${p.logo ? 'has-logo' : 'has-initials'} ${activeProjectId === p.id ? 'active' : ''} ${isStreaming ? 'is-streaming' : ''} ${isDragging ? 'is-dragging' : ''}`}
              data-tone={p.logo ? undefined : getProjectTone(p.name || p.id)}
              aria-label={p.name}
              onPointerDown={(e) => startDragSession(e, p, index)}
              onKeyDown={(e) => handleKeyDown(e, index)}
              onClick={() => {
                if (suppressClickRef.current) {
                  suppressClickRef.current = false
                  return
                }
                onSelectProject(p.id)
              }}
            >
              {p.logo ? <img src={p.logo} alt="" draggable={false} /> : <span>{p.initials}</span>}
              {isStreaming && <span className="rail-project-stream-dot" aria-hidden="true" />}
            </button></Tooltip>
            {showIndicatorAfter && <div className="rail-drop-indicator is-after" aria-hidden="true" />}
          </div>
        )
      })}
      <Tooltip content="新建项目空间" side="right"><button
        type="button"
        className="rail-project-add"
        aria-label="新建项目空间"
        onClick={onCreateProject}
      >
        <Plus size={17} />
      </button></Tooltip>

      {dragState &&
        draggingProject &&
        createPortal(
          <div
            className={`rail-project-btn rail-project-ghost ${draggingProject.logo ? 'has-logo' : 'has-initials'}`}
            data-tone={draggingProject.logo ? undefined : getProjectTone(draggingProject.name || draggingProject.id)}
            style={{
              left: `${dragState.ghostLeft}px`,
              top: `${dragState.ghostTop}px`,
            }}
            aria-hidden="true"
          >
            {draggingProject.logo ? (
              <img src={draggingProject.logo} alt="" draggable={false} />
            ) : (
              <span>{draggingProject.initials}</span>
            )}
          </div>,
          document.body,
        )}
    </div>
  )
}
