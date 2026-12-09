import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  AlertCircle,
  ArrowUp,
  Check,
  ChevronRight,
  CornerDownLeft,
  Eye,
  EyeOff,
  Folder,
  FolderGit2,
  FolderPlus,
  GitBranch,
  Home,
  Link2,
  Loader2,
  RefreshCw,
  Search,
  Server,
  X,
} from 'lucide-react'
import type { RemoteDirEntry } from '@shared/ipc'
import type { HostConfig } from '@shared/types'
import { Tooltip } from './Tooltip'

interface BreadcrumbSegment {
  label: string
  path: string
}

function buildBreadcrumbs(cwd: string): BreadcrumbSegment[] {
  const cleaned = cwd.trim()
  if (!cleaned || cleaned === '~') return []
  const parts = cleaned.split('/').filter(Boolean)
  const segments: BreadcrumbSegment[] = [{ label: '/', path: '/' }]
  let acc = ''
  for (const part of parts) {
    acc += `/${part}`
    segments.push({ label: part, path: acc })
  }
  return segments
}

export function RemoteDirectoryDialog({
  open,
  onOpenChange,
  host,
  initialPath,
  onSelect,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  host: HostConfig | undefined
  initialPath?: string
  onSelect: (path: string) => void
}) {
  const [cwd, setCwd] = useState('')
  const [homeDir, setHomeDir] = useState('')
  const [parentDir, setParentDir] = useState<string | null>(null)
  const [isGitRepo, setIsGitRepo] = useState(false)
  const [entries, setEntries] = useState<RemoteDirEntry[]>([])
  const [pathInput, setPathInput] = useState('')
  const [filter, setFilter] = useState('')
  const [showHidden, setShowHidden] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [createError, setCreateError] = useState<string | null>(null)
  const [creatingBusy, setCreatingBusy] = useState(false)

  const reqSeqRef = useRef(0)
  const newFolderInputRef = useRef<HTMLInputElement | null>(null)

  const hostId = host?.id

  const browse = useCallback(
    async (targetPath?: string) => {
      if (!hostId) return
      const seq = ++reqSeqRef.current
      setLoading(true)
      setError(null)
      try {
        const res = await window.desktopApi.hosts.browseDir(hostId, targetPath)
        if (seq !== reqSeqRef.current) return
        if (res.ok) {
          setCwd(res.cwd)
          setPathInput(res.cwd)
          setHomeDir(res.homeDir)
          setParentDir(res.parentDir)
          setIsGitRepo(res.isGitRepo)
          setEntries(res.entries)
          setFilter('')
          setError(null)
        } else {
          setError(res.error || '无法读取远程目录')
        }
      } catch (err) {
        if (seq !== reqSeqRef.current) return
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (seq === reqSeqRef.current) {
          setLoading(false)
        }
      }
    },
    [hostId],
  )

  useEffect(() => {
    if (!open || !hostId) return
    setCreatingFolder(false)
    setNewFolderName('')
    setCreateError(null)
    setFilter('')
    const startPath = initialPath?.trim() || '~'
    setPathInput(startPath)
    void browse(startPath)
  }, [open, hostId, initialPath, browse])

  useEffect(() => {
    if (creatingFolder) {
      setTimeout(() => newFolderInputRef.current?.focus(), 0)
    }
  }, [creatingFolder])

  const hiddenCount = useMemo(() => entries.filter((e) => e.isHidden).length, [entries])

  const visibleEntries = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return entries.filter((entry) => {
      if (!showHidden && entry.isHidden) return false
      if (q && !entry.name.toLowerCase().includes(q)) return false
      return true
    })
  }, [entries, showHidden, filter])

  const breadcrumbs = useMemo(() => buildBreadcrumbs(cwd), [cwd])

  const handleGoPath = () => {
    const target = pathInput.trim() || '~'
    void browse(target)
  }

  const handleCreateFolder = async () => {
    if (!hostId || !cwd || !newFolderName.trim()) return
    setCreatingBusy(true)
    setCreateError(null)
    try {
      const res = await window.desktopApi.hosts.createDir(hostId, cwd, newFolderName.trim())
      if (res.ok && res.path) {
        setCreatingFolder(false)
        setNewFolderName('')
        setCreateError(null)
        await browse(res.path)
      } else {
        setCreateError(res.error || '创建目录失败')
      }
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : String(err))
    } finally {
      setCreatingBusy(false)
    }
  }

  const handlePickPath = (pickedPath: string) => {
    onSelect(pickedPath)
    onOpenChange(false)
  }

  if (!host || host.kind !== 'remote') return null

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay remote-browser-overlay" />
        <Dialog.Content className="dialog remote-browser-dialog">
          <div className="dialog-head">
            <div>
              <Dialog.Title className="dialog-title-inline">
                <Server size={16} />
                选择远程目录
              </Dialog.Title>
              <Dialog.Description className="remote-browser-subtitle">
                <span className={`host-live-dot ${host.status}`} />
                <span>{host.name}</span>
                <code>{host.address}</code>
              </Dialog.Description>
            </div>
            <Dialog.Close className="icon-btn" aria-label="关闭">
              <X size={18} />
            </Dialog.Close>
          </div>

          <div className="remote-browser-nav">
            <div className="remote-browser-nav-btns">
              <Tooltip content="上级目录"><button
                type="button"
                className="host-mini-btn"
                aria-label="上级目录"
                disabled={loading || !parentDir}
                onClick={() => parentDir && void browse(parentDir)}
              >
                <ArrowUp size={13} />
              </button></Tooltip>
              <Tooltip content="主目录 (~)"><button
                type="button"
                className="host-mini-btn"
                aria-label="主目录"
                disabled={loading}
                onClick={() => void browse(homeDir || '~')}
              >
                <Home size={13} />
              </button></Tooltip>
              <Tooltip content="刷新目录"><button
                type="button"
                className="host-mini-btn"
                aria-label="刷新目录"
                disabled={loading}
                onClick={() => void browse(cwd || pathInput || '~')}
              >
                <RefreshCw size={13} className={loading ? 'spin-icon' : ''} />
              </button></Tooltip>
            </div>

            <div className="remote-browser-path-form">
              <input
                className="field-input mono-input remote-browser-path-input"
                value={pathInput}
                placeholder="输入远程路径，例如 ~/projects 或 /srv"
                onChange={(e) => setPathInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    handleGoPath()
                  }
                }}
              />
              <Tooltip content="跳转到输入路径"><button
                type="button"
                className="host-mini-btn"
                disabled={loading}
                onClick={handleGoPath}
              >
                <CornerDownLeft size={12} /> 前往
              </button></Tooltip>
            </div>

            <div className="remote-browser-nav-btns">
              <Tooltip content={showHidden ? '隐藏以 . 开头的目录' : '显示隐藏目录'}><button
                type="button"
                className={`host-mini-btn ${showHidden ? 'is-active' : ''}`}
                aria-pressed={showHidden}
                onClick={() => setShowHidden((v) => !v)}
              >
                {showHidden ? <Eye size={13} /> : <EyeOff size={13} />}
              </button></Tooltip>
              <Tooltip content="在当前位置新建目录"><button
                type="button"
                className={`host-mini-btn ${creatingFolder ? 'is-active' : ''}`}
                disabled={loading || !cwd}
                onClick={() => {
                  setCreatingFolder((v) => !v)
                  setCreateError(null)
                }}
              >
                <FolderPlus size={13} />
              </button></Tooltip>
            </div>
          </div>

          {breadcrumbs.length > 0 && (
            <div className="remote-browser-breadcrumbs" aria-label="路径面包屑">
              <div className="remote-browser-crumb-list">
                {breadcrumbs.map((seg, idx) => {
                  const isLast = idx === breadcrumbs.length - 1
                  return (
                    <span key={seg.path} className="remote-browser-crumb-item">
                      {idx > 0 && <ChevronRight size={11} className="remote-browser-crumb-sep" />}
                      <button
                        type="button"
                        className={`remote-browser-crumb-btn ${isLast ? 'is-current' : ''}`}
                        disabled={loading || isLast}
                        onClick={() => void browse(seg.path)}
                      >
                        {seg.label}
                      </button>
                    </span>
                  )
                })}
              </div>
              {isGitRepo && (
                <span className="remote-browser-git-pill">
                  <GitBranch size={11} /> Git 仓库
                </span>
              )}
            </div>
          )}

          {creatingFolder && (
            <div className="remote-browser-mkdir-bar">
              <input
                ref={newFolderInputRef}
                className="field-input mono-input"
                placeholder="输入新目录名称…"
                value={newFolderName}
                disabled={creatingBusy}
                onChange={(e) => {
                  setNewFolderName(e.target.value)
                  if (createError) setCreateError(null)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newFolderName.trim()) {
                    e.preventDefault()
                    void handleCreateFolder()
                  } else if (e.key === 'Escape') {
                    e.preventDefault()
                    setCreatingFolder(false)
                  }
                }}
              />
              <button
                type="button"
                className="button-primary remote-browser-mkdir-btn"
                disabled={creatingBusy || !newFolderName.trim()}
                onClick={() => void handleCreateFolder()}
              >
                {creatingBusy ? '创建中…' : '创建并进入'}
              </button>
              <button
                type="button"
                className="button-secondary remote-browser-mkdir-btn"
                disabled={creatingBusy}
                onClick={() => {
                  setCreatingFolder(false)
                  setCreateError(null)
                }}
              >
                取消
              </button>
              {createError && <div className="remote-browser-mkdir-err">{createError}</div>}
            </div>
          )}

          <div className="remote-browser-filter-row">
            <Search size={13} className="remote-browser-filter-icon" />
            <input
              className="remote-browser-filter-input"
              placeholder="筛选当前目录下的子目录…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            {filter && (
              <button
                type="button"
                className="icon-btn remote-browser-filter-clear"
                aria-label="清空筛选"
                onClick={() => setFilter('')}
              >
                <X size={12} />
              </button>
            )}
            <span className="remote-browser-count">{visibleEntries.length} 个目录</span>
          </div>

          <div className="remote-browser-list" role="listbox" aria-label="远程子目录列表">
            {loading ? (
              <div className="remote-browser-state">
                <Loader2 size={18} className="spin-icon" />
                <span>{host.status === 'connected' ? '正在读取远程目录…' : '正在连接远程主机并读取目录…'}</span>
              </div>
            ) : error ? (
              <div className="remote-browser-state is-error">
                <AlertCircle size={18} />
                <p>{error}</p>
                <div className="remote-browser-state-actions">
                  <button
                    type="button"
                    className="button-secondary"
                    onClick={() => void browse(pathInput || '~')}
                  >
                    重试
                  </button>
                  <button
                    type="button"
                    className="button-secondary"
                    onClick={() => void browse('~')}
                  >
                    回到主目录 (~)
                  </button>
                </div>
              </div>
            ) : visibleEntries.length === 0 ? (
              <div className="remote-browser-state">
                <Folder size={20} />
                <span>
                  {filter.trim()
                    ? `没有匹配「${filter.trim()}」的子目录`
                    : '当前目录下没有子目录'}
                </span>
                {!filter.trim() && !showHidden && hiddenCount > 0 && (
                  <button
                    type="button"
                    className="host-mini-btn"
                    onClick={() => setShowHidden(true)}
                  >
                    显示 {hiddenCount} 个隐藏目录
                  </button>
                )}
              </div>
            ) : (
              visibleEntries.map((entry) => (
                <div
                  key={entry.path}
                  className="remote-browser-row"
                  role="option"
                  aria-selected={false}
                  tabIndex={0}
                  onClick={() => void browse(entry.path)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      void browse(entry.path)
                    }
                  }}
                >
                  <span className={`remote-browser-row-icon ${entry.isGitRepo ? 'is-git' : ''}`}>
                    {entry.isGitRepo ? <FolderGit2 size={15} /> : <Folder size={15} />}
                  </span>
                  <Tooltip content={entry.path}><span className="remote-browser-row-name" >
                    {entry.name}
                  </span></Tooltip>
                  <div className="remote-browser-row-meta">
                    {entry.isSymlink && (
                      <Tooltip content="符号链接目录"><span className="remote-browser-tag" >
                        <Link2 size={10} /> 链接
                      </span></Tooltip>
                    )}
                    {entry.isGitRepo && (
                      <Tooltip content="Git 仓库"><span className="remote-browser-tag is-git" >
                        <GitBranch size={10} /> Git
                      </span></Tooltip>
                    )}
                    <button
                      type="button"
                      className="remote-browser-pick-btn"
                      onClick={(e) => {
                        e.stopPropagation()
                        handlePickPath(entry.path)
                      }}
                    >
                      <Check size={11} /> 选择
                    </button>
                    <ChevronRight size={14} className="remote-browser-row-chevron" />
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="remote-browser-footer">
            <Tooltip content={cwd}><div className="remote-browser-selected-path" >
              <span>当前目录</span>
              <code>{cwd || '—'}</code>
            </div></Tooltip>
            <div className="dialog-actions remote-browser-footer-actions">
              <Dialog.Close asChild>
                <button type="button" className="button-secondary">
                  取消
                </button>
              </Dialog.Close>
              <button
                type="button"
                className="button-primary"
                disabled={loading || !cwd || Boolean(error)}
                onClick={() => handlePickPath(cwd)}
              >
                <Check size={14} /> 选择当前目录
              </button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
