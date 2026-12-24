import { MultiFileDiff, Virtualizer, WorkerPoolContextProvider, type FileContents } from '@pierre/diffs/react'
import DiffWorker from '@pierre/diffs/worker/worker.js?worker'
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  Copy,
  FileCode2,
  FileDiff,
  FoldVertical,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  Rows2,
  UnfoldVertical,
  WrapText,
  X,
} from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import type { GitChangeEntry, GitFileDiffResult } from '../../shared/git-changes'
import { DiffLineStats, getGitEntryKey } from './GitChangesSidebar'
import { GitImageDiffView } from './GitImageDiffView'
import { Tooltip } from './Tooltip'

const AUTO_EXPAND_THRESHOLD = 5
const AUTO_EXPAND_INITIAL_COUNT = 3
const WORD_DIFF_MAX_CHARS = 120_000

const DIFF_WORKER_POOL_OPTIONS = {
  workerFactory: () => new DiffWorker(),
  poolSize: 2,
  totalASTLRUCacheSize: 20,
}

const DIFF_HIGHLIGHTER_OPTIONS = {
  theme: {
    dark: 'github-dark-default' as const,
    light: 'github-light-default' as const,
  },
}

export interface GitDiffPaneState {
  scopeKey?: string
  open: boolean
  mode: 'single' | 'all'
  title: string
  entries: GitChangeEntry[]
  activeKey: string | null
}

export interface GitDiffPaneProps {
  state: GitDiffPaneState
  embedded?: boolean
  cwd: string
  hostId?: string
  themeMode: 'light' | 'dark'
  width: number
  isResizing: boolean
  busy: boolean
  refreshTick: number
  onStartResize: (e: React.MouseEvent<HTMLDivElement>) => void
  onClose: () => void
  onRefresh: () => void
  onStagePaths: (paths: string[]) => Promise<void>
  onUnstagePaths: (paths: string[]) => Promise<void>
  onViewFullFile?: (relPath: string) => void
  /** Optional parent-owned cache so loaded diffs survive unmount (e.g. 差异/全文 toggling). */
  cacheRef?: MutableRefObject<GitDiffCache | null>
}

export interface LoadedDiffState {
  loading: boolean
  result?: GitFileDiffResult
  error?: string
}

export interface GitDiffCache {
  /** `${hostId}|${cwd}|${refreshTick}` — cache is only valid for the same data generation. */
  sig: string
  map: Record<string, LoadedDiffState>
}

function getDiffCacheSig(cwd: string, hostId: string | undefined, refreshTick: number): string {
  return `${hostId ?? ''}|${cwd}|${refreshTick}`
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function splitPathPrefix(filePath: string): { prefix: string; fileName: string } {
  const idx = filePath.lastIndexOf('/')
  if (idx < 0) return { prefix: '', fileName: filePath }
  return { prefix: filePath.slice(0, idx + 1), fileName: filePath.slice(idx + 1) }
}

const PierreDiffContent = memo(function PierreDiffContent({
  diff,
  diffStyle,
  wordWrap,
  themeMode,
}: {
  diff: GitFileDiffResult
  diffStyle: 'unified' | 'split'
  wordWrap: boolean
  themeMode: 'light' | 'dark'
}) {
  const totalChars = (diff.oldContent?.length ?? 0) + (diff.newContent?.length ?? 0)
  const disableWordDiff = totalChars > WORD_DIFF_MAX_CHARS

  const options = useMemo(
    () => ({
      diffStyle,
      theme: {
        dark: 'github-dark-default' as const,
        light: 'github-light-default' as const,
      },
      themeType: themeMode,
      overflow: wordWrap ? ('wrap' as const) : ('scroll' as const),
      disableFileHeader: true,
      lineDiffType: disableWordDiff ? ('none' as const) : ('word' as const),
      hunkSeparators: 'line-info' as const,
    }),
    [diffStyle, wordWrap, themeMode, disableWordDiff],
  )

  const oldFile: FileContents | null = useMemo(
    () =>
      diff.oldContent !== undefined
        ? {
            name: diff.oldPath || diff.path,
            contents: diff.oldContent,
          }
        : null,
    [diff.oldPath, diff.path, diff.oldContent],
  )

  const newFile: FileContents | null = useMemo(
    () =>
      diff.newContent !== undefined
        ? {
            name: diff.path,
            contents: diff.newContent,
          }
        : null,
    [diff.path, diff.newContent],
  )

  if (diff.kind === 'too-large') {
    return (
      <div className="git-diff-notice">
        <strong>文件体积过大，已跳过文本 Diff 渲染</strong>
        <span>当前文件大小 {formatBytes(diff.sizeBytes)}，超过安全预览上限（512 KB）。</span>
      </div>
    )
  }

  if (diff.kind === 'binary') {
    return (
      <div className="git-diff-notice">
        <strong>二进制文件已更改</strong>
        <span>无法以文本方式对比此文件（{formatBytes(diff.sizeBytes) || '未知大小'}）。</span>
      </div>
    )
  }

  if (diff.kind === 'image') {
    return (
      <GitImageDiffView
        path={diff.path}
        oldImageDataUrl={diff.oldImageDataUrl}
        newImageDataUrl={diff.newImageDataUrl}
      />
    )
  }

  if (diff.kind === 'empty' || (diff.oldContent === undefined && diff.newContent === undefined)) {
    return (
      <div className="git-diff-notice">
        <strong>当前文件无文本差异</strong>
        <span>文件内容与基准一致，或为空文件。</span>
      </div>
    )
  }

  if (!oldFile && !newFile) {
    return (
      <div className="git-diff-notice">
        <strong>暂无可展示内容</strong>
      </div>
    )
  }

  return (
    <div className="pierre-diff-host">
      {oldFile && newFile ? (
        <MultiFileDiff oldFile={oldFile} newFile={newFile} options={options} />
      ) : oldFile ? (
        <MultiFileDiff oldFile={oldFile} newFile={null} options={options} />
      ) : (
        <MultiFileDiff oldFile={null} newFile={newFile!} options={options} />
      )}
    </div>
  )
})

export const GitDiffPane = memo(function GitDiffPane({
  state,
  embedded = false,
  cwd,
  hostId,
  themeMode,
  width,
  isResizing,
  busy,
  refreshTick,
  onStartResize,
  onClose,
  onRefresh,
  onStagePaths,
  onUnstagePaths,
  onViewFullFile,
  cacheRef,
}: GitDiffPaneProps) {
  const [diffStyle, setDiffStyle] = useState<'unified' | 'split'>('unified')
  const [wordWrap, setWordWrap] = useState(false)
  const cacheSig = getDiffCacheSig(cwd, hostId, refreshTick)
  const [initialCacheHit] = useState(() => {
    const cached = cacheRef?.current
    return Boolean(cached && cached.sig === cacheSig)
  })
  const [loadedMap, setLoadedMap] = useState<Record<string, LoadedDiffState>>(() =>
    initialCacheHit && cacheRef?.current ? cacheRef.current.map : {},
  )
  const [collapsedState, setCollapsedState] = useState<{ scopeSig: string; keys: Set<string> }>(() => ({
    scopeSig: '',
    keys: new Set(),
  }))
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const requestIdRef = useRef(0)
  const loadedMapRef = useRef(loadedMap)
  loadedMapRef.current = loadedMap

  const scopeSig = useMemo(
    () =>
      state.open
        ? `${cwd}|${hostId ?? ''}|${state.mode}|${state.entries.map((e) => getGitEntryKey(e)).join(',')}`
        : '',
    [state.open, state.mode, state.entries, cwd, hostId],
  )

  const collapsedKeys = useMemo(() => {
    if (!state.open) return new Set<string>()
    if (collapsedState.scopeSig === scopeSig) return collapsedState.keys
    if (state.mode === 'all' && state.entries.length > AUTO_EXPAND_THRESHOLD) {
      return new Set(state.entries.slice(AUTO_EXPAND_INITIAL_COUNT).map((e) => getGitEntryKey(e)))
    }
    return new Set<string>()
  }, [state.open, state.mode, state.entries, scopeSig, collapsedState])

  const loadEntryDiff = useCallback(
    async (entry: GitChangeEntry) => {
      const key = getGitEntryKey(entry)
      setLoadedMap((prev) => ({
        ...prev,
        [key]: { ...prev[key], loading: true, error: undefined },
      }))
      try {
        const result = await window.desktopApi.git.fileDiff({
          cwd,
          hostId,
          path: entry.path,
          oldPath: entry.oldPath,
          area: entry.area,
          status: entry.status,
        })
        setLoadedMap((prev) => ({
          ...prev,
          [key]: {
            loading: false,
            result: result.ok ? result : undefined,
            error: result.ok ? undefined : result.error || '读取文件 Diff 失败',
          },
        }))
      } catch (err) {
        setLoadedMap((prev) => ({
          ...prev,
          [key]: {
            loading: false,
            error: err instanceof Error ? err.message : '读取文件 Diff 失败',
          },
        }))
      }
    },
    [cwd, hostId],
  )

  // Release cached file contents & base64 images when the pane closes or scope changes.
  useEffect(() => {
    if (!state.open) {
      requestIdRef.current++
      setLoadedMap({})
      setCollapsedState({ scopeSig: '', keys: new Set() })
      return
    }
    const activeKeys = new Set(state.entries.map((e) => getGitEntryKey(e)))
    setLoadedMap((prev) => {
      const next: Record<string, LoadedDiffState> = {}
      let changed = false
      for (const [k, v] of Object.entries(prev)) {
        if (activeKeys.has(k)) next[k] = v
        else changed = true
      }
      return changed ? next : prev
    })
  }, [state.open, state.entries, cwd, hostId])

  // Persist settled results to the parent cache (in-flight entries are skipped so they reload on remount).
  useEffect(() => {
    if (!cacheRef) return
    const settled: Record<string, LoadedDiffState> = {}
    for (const [k, v] of Object.entries(loadedMap)) {
      if (!v.loading) settled[k] = v
    }
    cacheRef.current = { sig: cacheSig, map: settled }
  }, [cacheRef, cacheSig, loadedMap])

  // Load only currently expanded entries; force reload on explicit refresh or scope change.
  // On a cache hit, start from the current signature so remounting does not refetch.
  const prevRefreshSigRef = useRef(initialCacheHit ? `${scopeSig}|${refreshTick}` : '')
  useEffect(() => {
    if (!state.open || !cwd || state.entries.length === 0) return
    const refreshSig = `${scopeSig}|${refreshTick}`
    const isForceRefresh = prevRefreshSigRef.current !== refreshSig
    prevRefreshSigRef.current = refreshSig

    const currentReq = ++requestIdRef.current
    let cancelled = false

    const run = async () => {
      const targets = state.entries.filter((entry) => {
        const key = getGitEntryKey(entry)
        if (collapsedKeys.has(key)) return false
        if (isForceRefresh) return true
        const existing = loadedMapRef.current[key]
        return !existing || (!existing.loading && !existing.result && !existing.error)
      })
      for (const entry of targets) {
        if (cancelled || requestIdRef.current !== currentReq) return
        await loadEntryDiff(entry)
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [state.open, state.entries, scopeSig, collapsedKeys, cwd, hostId, refreshTick, loadEntryDiff])

  if (!state.open) return null

  const entries = state.entries
  const singleEntry = state.mode === 'single' ? entries[0] : undefined
  const singleLoaded = singleEntry ? loadedMap[getGitEntryKey(singleEntry)] : undefined
  const singleIsNonGit = singleLoaded?.result?.isGitRepo === false
  const allCollapsed = entries.length > 0 && entries.every((e) => collapsedKeys.has(getGitEntryKey(e)))

  const handleCopyPath = async (pathText: string, key: string) => {
    try {
      await navigator.clipboard.writeText(pathText)
      setCopiedKey(key)
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev))
      }, 1500)
    } catch {
      // ignore clipboard errors
    }
  }

  const toggleCollapseAll = () => {
    if (allCollapsed) {
      setCollapsedState({ scopeSig, keys: new Set() })
    } else {
      setCollapsedState({ scopeSig, keys: new Set(entries.map((e) => getGitEntryKey(e))) })
    }
  }

  const toggleSection = (key: string) => {
    setCollapsedState((prev) => {
      const base = prev.scopeSig === scopeSig ? prev.keys : collapsedKeys
      const next = new Set(base)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return { scopeSig, keys: next }
    })
  }

  return (
    <section
      className={`git-diff-pane ${embedded ? 'is-embedded' : ''} ${isResizing ? 'is-resizing' : ''}`}
      style={embedded ? undefined : { width: `${width}px` }}
      aria-label="代码变更 Diff 视图"
    >
      {!embedded && (
        <div
          className="browser-resize-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整 Diff 视图宽度"
          onMouseDown={onStartResize}
        />
      )}

      <div className="git-diff-toolbar">
        <div className="git-diff-toolbar-left">
          <FileDiff size={15} className="git-diff-toolbar-icon" />
          <Tooltip content={singleEntry?.path || state.title}><span className="git-diff-toolbar-title" >
            {singleEntry ? splitPathPrefix(singleEntry.path).fileName : state.title}
          </span></Tooltip>
          {singleEntry && (
            <span className="git-diff-area-tag">
              {singleIsNonGit
                ? '非 Git 文件'
                : singleEntry.area === 'staged'
                  ? '已暂存'
                  : singleEntry.area === 'untracked'
                    ? '未跟踪'
                    : '未暂存'}
            </span>
          )}
        </div>

        <div className="git-diff-toolbar-actions">
          {singleEntry && onViewFullFile && (
            <div className="git-diff-segmented" role="group" aria-label="视图切换">
              <Tooltip content="查看文件差异">
                <button type="button" className="is-active" aria-pressed="true">
                  <FileDiff size={13} />
                  <span>差异</span>
                </button>
              </Tooltip>
              <Tooltip
                content={
                  singleEntry.status === 'deleted'
                    ? '文件已删除，无法查看全文'
                    : '查看完整文件内容'
                }
              >
                <button
                  type="button"
                  disabled={singleEntry.status === 'deleted'}
                  aria-pressed="false"
                  onClick={() => onViewFullFile(singleEntry.path)}
                >
                  <FileCode2 size={13} />
                  <span>全文</span>
                </button>
              </Tooltip>
            </div>
          )}

          <div className="git-diff-segmented" role="group" aria-label="Diff 布局模式">
            <Tooltip content="单栏堆叠 (Unified)"><button
              type="button"
              className={diffStyle === 'unified' ? 'is-active' : ''}
              onClick={() => setDiffStyle('unified')}
            >
              <Rows2 size={13} />
              <span>Unified</span>
            </button></Tooltip>
            <Tooltip content="左右并排 (Split)"><button
              type="button"
              className={diffStyle === 'split' ? 'is-active' : ''}
              onClick={() => setDiffStyle('split')}
            >
              <Columns2 size={13} />
              <span>Split</span>
            </button></Tooltip>
          </div>

          <Tooltip content={wordWrap ? '关闭自动换行' : '开启自动换行'}><button
            type="button"
            className={`icon-btn git-tool-btn ${wordWrap ? 'selected-tool' : ''}`}
            onClick={() => setWordWrap((w) => !w)}
          >
            <WrapText size={14} />
          </button></Tooltip>

          {state.mode === 'all' && entries.length > 1 && (
            <Tooltip content={allCollapsed ? '展开全部文件' : '折叠全部文件'}><button
              type="button"
              className="icon-btn git-tool-btn"
              onClick={toggleCollapseAll}
            >
              {allCollapsed ? <UnfoldVertical size={14} /> : <FoldVertical size={14} />}
            </button></Tooltip>
          )}

          {singleEntry && !singleIsNonGit &&
            (singleEntry.area === 'staged' ? (
              <Tooltip content="取消暂存 (Unstage)"><button
                type="button"
                className="icon-btn git-tool-btn"
                disabled={busy}
                onClick={() => void onUnstagePaths([singleEntry.path])}
              >
                <Minus size={14} />
              </button></Tooltip>
            ) : (
              <Tooltip content="暂存 (Stage)"><button
                type="button"
                className="icon-btn git-tool-btn"
                disabled={busy}
                onClick={() => void onStagePaths([singleEntry.path])}
              >
                <Plus size={14} />
              </button></Tooltip>
            ))}

          <Tooltip content="刷新 Diff"><button
            type="button"
            className="icon-btn git-tool-btn"
            onClick={onRefresh}
          >
            <RefreshCw size={14} />
          </button></Tooltip>
          {!embedded && (
            <Tooltip content="关闭 Diff 面板"><button
              type="button"
              className="icon-btn git-tool-btn"
              onClick={onClose}
            >
              <X size={15} />
            </button></Tooltip>
          )}
        </div>
      </div>

      <WorkerPoolContextProvider
        poolOptions={DIFF_WORKER_POOL_OPTIONS}
        highlighterOptions={DIFF_HIGHLIGHTER_OPTIONS}
      >
        <Virtualizer className="git-diff-scroll" contentClassName="git-diff-scroll-content">
          {entries.length === 0 ? (
            <div className="git-diff-empty">
              <FileDiff size={24} />
              <strong>当前范围已无文件改动</strong>
              <span>可能已提交、撤销，或工作区已清理干净。</span>
            </div>
          ) : (
            entries.map((entry) => {
              const key = getGitEntryKey(entry)
              const loaded = loadedMap[key]
              const collapsed = collapsedKeys.has(key)
              const { prefix, fileName } = splitPathPrefix(entry.path)
              const added = entry.added ?? loaded?.result?.added
              const removed = entry.removed ?? loaded?.result?.removed

              return (
                <div className="git-diff-section" key={key}>
                  <div
                    className="git-diff-section-header"
                    role="button"
                    tabIndex={0}
                    onClick={() => toggleSection(key)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        toggleSection(key)
                      }
                    }}
                  >
                    <span className="git-diff-section-chevron">
                      {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                    </span>
                    <Tooltip content={entry.path}><span className="git-diff-section-path" >
                      {prefix && <span className="git-diff-path-prefix">{prefix}</span>}
                      <span className="git-diff-path-file">{fileName}</span>
                    </span></Tooltip>
                    <div
                      className="git-diff-section-right"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <DiffLineStats added={added} removed={removed} />
                      <Tooltip content={copiedKey === key ? '已复制路径' : '复制文件路径'}><button
                        type="button"
                        className="git-row-action-btn"
                        onClick={() => void handleCopyPath(entry.path, key)}
                      >
                        {copiedKey === key ? <Check size={12} /> : <Copy size={12} />}
                      </button></Tooltip>
                    </div>
                  </div>

                  {!collapsed && (
                    <div className="git-diff-section-body">
                      {!loaded || loaded.loading ? (
                        <div className="git-diff-loading">
                          <Loader2 size={14} className="spin-icon" />
                          <span>正在加载 Diff...</span>
                        </div>
                      ) : loaded.error ? (
                        <div className="git-diff-error">
                          <AlertCircle size={14} />
                          <span>{loaded.error}</span>
                          <button
                            type="button"
                            className="git-empty-action"
                            onClick={() => void loadEntryDiff(entry)}
                          >
                            重试
                          </button>
                        </div>
                      ) : loaded.result ? (
                        <PierreDiffContent
                          diff={loaded.result}
                          diffStyle={diffStyle}
                          wordWrap={wordWrap}
                          themeMode={themeMode}
                        />
                      ) : null}
                    </div>
                  )}
                </div>
              )
            })
          )}
        </Virtualizer>
      </WorkerPoolContextProvider>
    </section>
  )
})
