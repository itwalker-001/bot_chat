import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  FileCode2,
  FileImage,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  FoldVertical,
  Loader2,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import type { CodeExplorerEntry } from '@shared/code-explorer'
import type { GitChangeEntry, GitChangeStatus } from '@shared/git-changes'
import { Tooltip } from './Tooltip'

export interface ProjectFileTreeProps {
  cwd: string
  hostId?: string
  activeFilePath: string | null
  gitEntries?: GitChangeEntry[]
  onSelectFile: (relPath: string) => void
  /** Whether the tree is currently shown (it stays mounted while hidden to keep expansion state). */
  visible?: boolean
  /** Bumped after agent turns / git refresh; silently reloads loaded directories. */
  refreshTick?: number
}

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico'])
const JSON_EXTS = new Set(['.json', '.jsonc', '.yaml', '.yml', '.toml'])
const DOC_EXTS = new Set(['.md', '.mdx', '.txt', '.rst', '.csv', '.log'])

const STATUS_LETTER: Record<GitChangeStatus, string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  untracked: 'U',
  conflicted: 'C',
}

function getFileIcon(name: string) {
  const lower = name.toLowerCase()
  const dot = lower.lastIndexOf('.')
  const ext = dot >= 0 ? lower.slice(dot) : ''
  if (IMAGE_EXTS.has(ext)) return <FileImage size={14} className="code-tree-file-icon is-image" />
  if (JSON_EXTS.has(ext)) return <FileJson size={14} className="code-tree-file-icon is-config" />
  if (DOC_EXTS.has(ext)) return <FileText size={14} className="code-tree-file-icon is-doc" />
  return <FileCode2 size={14} className="code-tree-file-icon" />
}

function getRootName(cwd: string): string {
  const cleaned = cwd.replace(/[\\/]+$/, '')
  const idx = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'))
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned || '工作区'
}

function getAncestorDirs(relPath: string): string[] {
  const parts = relPath.split('/').filter(Boolean)
  const dirs: string[] = []
  for (let i = 1; i < parts.length; i += 1) {
    dirs.push(parts.slice(0, i).join('/'))
  }
  return dirs
}

export const ProjectFileTree = memo(function ProjectFileTree({
  cwd,
  hostId,
  activeFilePath,
  gitEntries,
  onSelectFile,
  visible = true,
  refreshTick = 0,
}: ProjectFileTreeProps) {
  const [entriesByDir, setEntriesByDir] = useState<Record<string, CodeExplorerEntry[]>>({})
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set())
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(() => new Set())
  const [rootError, setRootError] = useState<string | null>(null)
  const [showHidden, setShowHidden] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  const [filterQuery, setFilterQuery] = useState('')

  const reqSeqRef = useRef(0)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const entriesByDirRef = useRef(entriesByDir)
  entriesByDirRef.current = entriesByDir
  const expandedDirsRef = useRef(expandedDirs)
  expandedDirsRef.current = expandedDirs

  useEffect(() => {
    return () => {
      reqSeqRef.current += 1
    }
  }, [])

  const loadDir = useCallback(
    async (relPath: string, opts?: { silent?: boolean }) => {
      if (!cwd) return
      const seq = reqSeqRef.current
      const silent = Boolean(opts?.silent)
      if (!silent) {
        setLoadingDirs((prev) => {
          const next = new Set(prev)
          next.add(relPath)
          return next
        })
        if (relPath === '') setRootError(null)
      }
      const dropDir = () => {
        // Directory vanished or became unreadable: collapse it instead of spinning forever.
        setEntriesByDir((prev) => {
          if (!(relPath in prev)) return prev
          const next = { ...prev }
          delete next[relPath]
          return next
        })
        setExpandedDirs((prev) => {
          if (!prev.has(relPath)) return prev
          const next = new Set(prev)
          next.delete(relPath)
          return next
        })
      }
      try {
        const res = await window.desktopApi.fs.listDir({ cwd, relPath, hostId })
        if (reqSeqRef.current !== seq) return
        if (!res.ok) {
          if (relPath === '') {
            if (!silent) setRootError(res.error || '读取项目目录失败')
          } else {
            dropDir()
          }
          return
        }
        setEntriesByDir((prev) => ({ ...prev, [relPath]: res.entries }))
      } catch (err) {
        if (reqSeqRef.current !== seq) return
        if (relPath === '') {
          if (!silent) setRootError(err instanceof Error ? err.message : '读取项目目录失败')
        } else {
          dropDir()
        }
      } finally {
        if (!silent && reqSeqRef.current === seq) {
          setLoadingDirs((prev) => {
            if (!prev.has(relPath)) return prev
            const next = new Set(prev)
            next.delete(relPath)
            return next
          })
        }
      }
    },
    [cwd, hostId],
  )

  const handleRefresh = useCallback(() => {
    reqSeqRef.current += 1
    setEntriesByDir({})
    setExpandedDirs(new Set())
    setLoadingDirs(new Set())
    setRootError(null)
    void loadDir('')
  }, [loadDir])

  useEffect(() => {
    handleRefresh()
  }, [handleRefresh])

  // Silent refresh after agent turns / git refresh: reload visible directories without collapsing.
  const lastTickRef = useRef(refreshTick)
  useEffect(() => {
    if (refreshTick === lastTickRef.current) return
    lastTickRef.current = refreshTick
    const expanded = expandedDirsRef.current
    const targets = Object.keys(entriesByDirRef.current).filter((dir) => dir === '' || expanded.has(dir))
    // Drop cached collapsed directories so they are re-listed on next expand.
    setEntriesByDir((prev) => {
      const next: Record<string, CodeExplorerEntry[]> = {}
      let changed = false
      for (const [dir, list] of Object.entries(prev)) {
        if (dir === '' || expanded.has(dir)) next[dir] = list
        else changed = true
      }
      return changed ? next : prev
    })
    for (const dir of targets) void loadDir(dir, { silent: true })
  }, [refreshTick, loadDir])

  // Reveal the active file: expand its ancestor directories and scroll it into view once visible.
  const pendingRevealRef = useRef<string | null>(null)
  useEffect(() => {
    if (!activeFilePath) return
    const ancestors = getAncestorDirs(activeFilePath)
    if (activeFilePath.split('/').some((part) => part.startsWith('.'))) {
      setShowHidden(true)
    }
    if (ancestors.length > 0) {
      setExpandedDirs((prev) => {
        if (ancestors.every((dir) => prev.has(dir))) return prev
        const next = new Set(prev)
        for (const dir of ancestors) next.add(dir)
        return next
      })
      for (const dir of ancestors) {
        if (!entriesByDirRef.current[dir]) void loadDir(dir)
      }
    }
    pendingRevealRef.current = activeFilePath
  }, [activeFilePath, loadDir])

  const toggleDir = useCallback(
    (dirPath: string) => {
      const willExpand = !expandedDirsRef.current.has(dirPath)
      setExpandedDirs((prev) => {
        const next = new Set(prev)
        if (next.has(dirPath)) next.delete(dirPath)
        else next.add(dirPath)
        return next
      })
      if (willExpand && !entriesByDirRef.current[dirPath]) {
        void loadDir(dirPath)
      }
    },
    [loadDir],
  )

  const gitStatusByPath = useMemo(() => {
    const map = new Map<string, GitChangeStatus>()
    if (!gitEntries) return map
    for (const item of gitEntries) {
      if (!map.has(item.path) || item.status === 'conflicted') {
        map.set(item.path, item.status)
      }
    }
    return map
  }, [gitEntries])

  const normalizedQuery = filterQuery.trim().toLowerCase()

  const flatRows = useMemo(() => {
    const rows: Array<{ entry: CodeExplorerEntry; depth: number }> = []
    const walk = (dirPath: string, depth: number) => {
      const list = entriesByDir[dirPath]
      if (!list) return
      for (const entry of list) {
        if (!showHidden && entry.isHidden) continue
        if (normalizedQuery) {
          const matchesSelf =
            entry.name.toLowerCase().includes(normalizedQuery) ||
            entry.path.toLowerCase().includes(normalizedQuery)
          if (entry.kind === 'dir') {
            const subStart = rows.length
            rows.push({ entry, depth })
            if (expandedDirs.has(entry.path)) {
              walk(entry.path, depth + 1)
            }
            const hasMatchingChild = rows.length > subStart + 1
            if (!matchesSelf && !hasMatchingChild) {
              rows.pop()
            }
          } else if (matchesSelf) {
            rows.push({ entry, depth })
          }
        } else {
          rows.push({ entry, depth })
          if (entry.kind === 'dir' && expandedDirs.has(entry.path)) {
            walk(entry.path, depth + 1)
          }
        }
      }
    }
    walk('', 0)
    return rows
  }, [entriesByDir, expandedDirs, showHidden, normalizedQuery])

  const rootLoading = loadingDirs.has('') && !entriesByDir['']

  useEffect(() => {
    if (!visible) return
    const target = pendingRevealRef.current
    if (!target || !scrollRef.current) return
    const rows = scrollRef.current.querySelectorAll<HTMLElement>('[data-path]')
    for (const row of rows) {
      if (row.dataset.path === target) {
        row.scrollIntoView({ block: 'nearest' })
        pendingRevealRef.current = null
        return
      }
    }
  }, [visible, flatRows])

  return (
    <div className="code-tree-pane">
      <div className="code-tree-subheader">
        <Tooltip content={cwd}>
          <span className="code-tree-root-name">{getRootName(cwd)}</span>
        </Tooltip>
        <div className="code-tree-tools">
          <Tooltip content="筛选已展开文件">
            <button
              type="button"
              className={`icon-btn git-tool-btn ${filterOpen || normalizedQuery ? 'selected-tool' : ''}`}
              aria-label="筛选文件"
              onClick={() => {
                setFilterOpen((v) => {
                  if (v) setFilterQuery('')
                  return !v
                })
              }}
            >
              <Search size={13} />
            </button>
          </Tooltip>
          <Tooltip content={showHidden ? '隐藏点文件' : '显示隐藏文件'}>
            <button
              type="button"
              className={`icon-btn git-tool-btn ${showHidden ? 'selected-tool' : ''}`}
              aria-label={showHidden ? '隐藏点文件' : '显示隐藏文件'}
              onClick={() => setShowHidden((v) => !v)}
            >
              {showHidden ? <Eye size={13} /> : <EyeOff size={13} />}
            </button>
          </Tooltip>
          <Tooltip content="折叠全部目录">
            <button
              type="button"
              className="icon-btn git-tool-btn"
              aria-label="折叠全部目录"
              disabled={expandedDirs.size === 0}
              onClick={() => setExpandedDirs(new Set())}
            >
              <FoldVertical size={13} />
            </button>
          </Tooltip>
          <Tooltip content="刷新目录树">
            <button
              type="button"
              className="icon-btn git-tool-btn"
              aria-label="刷新目录树"
              onClick={handleRefresh}
            >
              <RefreshCw size={13} className={rootLoading ? 'spin-icon' : ''} />
            </button>
          </Tooltip>
        </div>
      </div>

      {filterOpen && (
        <div className="git-filter-bar">
          <Search size={13} className="git-filter-icon" />
          <input
            type="text"
            value={filterQuery}
            placeholder="过滤已加载的文件名..."
            onChange={(e) => setFilterQuery(e.target.value)}
            autoFocus
          />
          {filterQuery && (
            <button
              type="button"
              className="git-filter-clear"
              aria-label="清空筛选"
              onClick={() => setFilterQuery('')}
            >
              <X size={12} />
            </button>
          )}
        </div>
      )}

      <div className="code-tree-scroll" role="tree" aria-label="项目文件树" ref={scrollRef}>
        {rootLoading ? (
          <div className="git-changes-empty">
            <Loader2 size={18} className="spin-icon" />
            <span>正在读取目录...</span>
          </div>
        ) : rootError ? (
          <div className="git-changes-empty">
            <AlertCircle size={18} />
            <strong>无法读取目录</strong>
            <span>{rootError}</span>
            <button type="button" className="git-empty-action" onClick={handleRefresh}>
              重试
            </button>
          </div>
        ) : flatRows.length === 0 ? (
          <div className="git-changes-empty">
            <span>{normalizedQuery ? '没有匹配的文件' : '目录为空'}</span>
          </div>
        ) : (
          flatRows.map(({ entry, depth }) => {
            const isDir = entry.kind === 'dir'
            const isExpanded = isDir && expandedDirs.has(entry.path)
            const isLoading = isDir && loadingDirs.has(entry.path)
            const isActive = !isDir && activeFilePath === entry.path
            const gitStatus = !isDir ? gitStatusByPath.get(entry.path) : undefined

            return (
              <div
                key={entry.path}
                data-path={entry.path}
                role="treeitem"
                aria-expanded={isDir ? isExpanded : undefined}
                aria-selected={isActive}
                tabIndex={0}
                title={entry.path}
                className={`code-tree-row ${isActive ? 'is-active' : ''} ${entry.isHidden ? 'is-hidden-file' : ''}`}
                style={{ paddingLeft: `${10 + depth * 14}px` }}
                onClick={() => {
                  if (isDir) toggleDir(entry.path)
                  else onSelectFile(entry.path)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    if (isDir) toggleDir(entry.path)
                    else onSelectFile(entry.path)
                  }
                }}
              >
                <span className="code-tree-chevron">
                  {isDir ? (
                    isLoading ? (
                      <Loader2 size={12} className="spin-icon" />
                    ) : isExpanded ? (
                      <ChevronDown size={13} />
                    ) : (
                      <ChevronRight size={13} />
                    )
                  ) : null}
                </span>
                {isDir ? (
                  isExpanded ? (
                    <FolderOpen size={14} className="code-tree-folder-icon" />
                  ) : (
                    <Folder size={14} className="code-tree-folder-icon" />
                  )
                ) : (
                  getFileIcon(entry.name)
                )}
                <span className="code-tree-name">{entry.name}</span>
                {gitStatus && (
                  <span className={`git-status-badge status-${gitStatus} code-tree-status`}>
                    {STATUS_LETTER[gitStatus]}
                  </span>
                )}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
})
