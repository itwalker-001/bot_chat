import { MultiFileDiff, type FileContents } from '@pierre/diffs/react'
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  Copy,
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
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { GitChangeEntry, GitFileDiffResult } from '../../shared/git-changes'
import { DiffLineStats, getGitEntryKey } from './GitChangesSidebar'
import { Tooltip } from './Tooltip'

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
}

interface LoadedDiffState {
  loading: boolean
  result?: GitFileDiffResult
  error?: string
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

function PierreDiffContent({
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
      lineDiffType: 'word' as const,
      hunkSeparators: 'line-info' as const,
    }),
    [diffStyle, wordWrap, themeMode],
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
      <div className="git-image-diff">
        {diff.oldImageDataUrl && (
          <div className="git-image-diff-card is-old">
            <div className="git-image-diff-label">修改前</div>
            <img src={diff.oldImageDataUrl} alt={`${diff.path} (before)`} />
          </div>
        )}
        {diff.newImageDataUrl && (
          <div className="git-image-diff-card is-new">
            <div className="git-image-diff-label">修改后</div>
            <img src={diff.newImageDataUrl} alt={`${diff.path} (after)`} />
          </div>
        )}
      </div>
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

  const oldFile: FileContents | null =
    diff.oldContent !== undefined
      ? {
          name: diff.oldPath || diff.path,
          contents: diff.oldContent,
        }
      : null

  const newFile: FileContents | null =
    diff.newContent !== undefined
      ? {
          name: diff.path,
          contents: diff.newContent,
        }
      : null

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
}

export function GitDiffPane({
  state,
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
}: GitDiffPaneProps) {
  const [diffStyle, setDiffStyle] = useState<'unified' | 'split'>('unified')
  const [wordWrap, setWordWrap] = useState(false)
  const [loadedMap, setLoadedMap] = useState<Record<string, LoadedDiffState>>({})
  const [collapsedKeys, setCollapsedKeys] = useState<Set<string>>(() => new Set())
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const requestIdRef = useRef(0)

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

  useEffect(() => {
    if (!state.open || !cwd || state.entries.length === 0) return
    const currentReq = ++requestIdRef.current
    let cancelled = false

    const run = async () => {
      // Load sequentially in small batches to keep SSH/local responsive
      const entries = state.entries.slice(0, 40)
      for (const entry of entries) {
        if (cancelled || requestIdRef.current !== currentReq) return
        await loadEntryDiff(entry)
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [state.open, state.entries, cwd, hostId, refreshTick, loadEntryDiff])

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
      setCollapsedKeys(new Set())
    } else {
      setCollapsedKeys(new Set(entries.map((e) => getGitEntryKey(e))))
    }
  }

  const toggleSection = (key: string) => {
    setCollapsedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  return (
    <section
      className={`git-diff-pane ${isResizing ? 'is-resizing' : ''}`}
      style={{ width: `${width}px` }}
      aria-label="代码变更 Diff 视图"
    >
      <div
        className="browser-resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="拖动调整 Diff 视图宽度"
        onMouseDown={onStartResize}
      />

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
          <Tooltip content="关闭 Diff 面板"><button
            type="button"
            className="icon-btn git-tool-btn"
            onClick={onClose}
          >
            <X size={15} />
          </button></Tooltip>
        </div>
      </div>

      <div className="git-diff-scroll">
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
      </div>
    </section>
  )
}
