import { File as PierreFile, Virtualizer, WorkerPoolContextProvider, type FileContents } from '@pierre/diffs/react'
import DiffWorker from '@pierre/diffs/worker/worker.js?worker'
import {
  AlertCircle,
  Check,
  Copy,
  FileCode2,
  FileDiff,
  FolderCode,
  Loader2,
  RefreshCw,
  WrapText,
} from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CodeExplorerReadResult } from '@shared/code-explorer'
import type { GitChangeEntry } from '@shared/git-changes'
import { Tooltip } from './Tooltip'

const CODE_WORKER_POOL_OPTIONS = {
  workerFactory: () => new DiffWorker(),
  poolSize: 2,
  totalASTLRUCacheSize: 20,
}

const CODE_HIGHLIGHTER_OPTIONS = {
  theme: {
    dark: 'github-dark-default' as const,
    light: 'github-light-default' as const,
  },
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

const FILE_CACHE_LIMIT = 8

export interface CodeFileCacheEntry {
  tick: number
  result: CodeExplorerReadResult
}

/** Parent-owned LRU cache keyed by `${hostId}|${cwd}|${relPath}`; dropped when the pane unmounts. */
export type CodeFileCache = Map<string, CodeFileCacheEntry>

function isSameReadResult(a: CodeExplorerReadResult | null, b: CodeExplorerReadResult): boolean {
  if (!a) return false
  return (
    a.ok === b.ok &&
    a.relPath === b.relPath &&
    a.kind === b.kind &&
    a.sizeBytes === b.sizeBytes &&
    a.content === b.content &&
    a.imageDataUrl === b.imageDataUrl &&
    a.error === b.error
  )
}

export interface CodeFileViewerProps {
  cwd: string
  hostId?: string
  relPath: string | null
  themeMode: 'light' | 'dark'
  emptyHintMode?: 'changes' | 'files'
  /** Set when the 变更 tab has nothing to show (clean workspace / not a git repo). */
  noChangesReason?: 'clean' | 'not-git' | null
  onBrowseAllFiles?: () => void
  onRefreshChanges?: () => void
  refreshingChanges?: boolean
  matchingGitEntry?: GitChangeEntry
  onOpenGitDiff?: (entry: GitChangeEntry) => void
  /** Bumped after agent turns / git refresh; triggers a silent reload of the open file. */
  refreshTick?: number
  cache?: CodeFileCache
}

export const CodeFileViewer = memo(function CodeFileViewer({
  cwd,
  hostId,
  relPath,
  themeMode,
  emptyHintMode = 'changes',
  noChangesReason = null,
  onBrowseAllFiles,
  onRefreshChanges,
  refreshingChanges = false,
  matchingGitEntry,
  onOpenGitDiff,
  refreshTick = 0,
  cache,
}: CodeFileViewerProps) {
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<CodeExplorerReadResult | null>(null)
  const [wordWrap, setWordWrap] = useState(false)
  const [copiedMode, setCopiedMode] = useState<'path' | 'content' | null>(null)

  const reqSeqRef = useRef(0)
  const copyTimerRef = useRef<number | null>(null)
  const refreshTickRef = useRef(refreshTick)
  refreshTickRef.current = refreshTick

  useEffect(() => {
    return () => {
      reqSeqRef.current += 1
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
        copyTimerRef.current = null
      }
    }
  }, [])

  const loadFile = useCallback(
    async (opts?: { silent?: boolean; force?: boolean }) => {
      if (!cwd || !relPath) {
        reqSeqRef.current += 1
        setResult(null)
        setLoading(false)
        return
      }
      const cacheKey = `${hostId ?? ''}|${cwd}|${relPath}`
      const tick = refreshTickRef.current
      const cached = cache?.get(cacheKey)
      if (!opts?.force && cached && cached.tick === tick) {
        reqSeqRef.current += 1
        setResult(cached.result)
        setLoading(false)
        return
      }
      const seq = ++reqSeqRef.current
      if (!opts?.silent) setLoading(true)
      let next: CodeExplorerReadResult
      try {
        next = await window.desktopApi.fs.readFile({ cwd, relPath, hostId })
      } catch (err) {
        next = {
          ok: false,
          relPath,
          fileName: relPath.split('/').pop() || relPath,
          kind: 'empty',
          error: err instanceof Error ? err.message : '读取文件失败',
        }
      }
      if (reqSeqRef.current !== seq) return
      if (cache) {
        cache.delete(cacheKey)
        if (next.ok) {
          cache.set(cacheKey, { tick, result: next })
          while (cache.size > FILE_CACHE_LIMIT) {
            const oldest = cache.keys().next().value
            if (oldest === undefined) break
            cache.delete(oldest)
          }
        }
      }
      // Keep the same object when nothing changed so the highlighted view is not re-rendered.
      setResult((prev) => (isSameReadResult(prev, next) ? prev : next))
      setLoading(false)
    },
    [cwd, hostId, relPath, cache],
  )

  useEffect(() => {
    void loadFile()
  }, [loadFile])

  // Silent reload when the workspace refresh tick advances (e.g. after an agent turn).
  const lastTickRef = useRef(refreshTick)
  useEffect(() => {
    if (refreshTick === lastTickRef.current) return
    lastTickRef.current = refreshTick
    void loadFile({ silent: true, force: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick])

  const copyText = useCallback((text: string, mode: 'path' | 'content') => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedMode(mode)
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null
        setCopiedMode(null)
      }, 1500)
    })
  }, [])

  const fileContents = useMemo<FileContents | null>(() => {
    if (!result || !result.ok || result.kind !== 'text') return null
    return {
      name: result.relPath || result.fileName,
      contents: result.content ?? '',
    }
  }, [result])

  const fileOptions = useMemo(
    () => ({
      theme: {
        dark: 'github-dark-default' as const,
        light: 'github-light-default' as const,
      },
      themeType: themeMode,
      overflow: wordWrap ? ('wrap' as const) : ('scroll' as const),
      disableFileHeader: true,
    }),
    [themeMode, wordWrap],
  )

  if (!relPath) {
    if (emptyHintMode === 'changes' && noChangesReason) {
      return (
        <div className="code-viewer-empty">
          <div className="code-viewer-empty-icon">
            <FileDiff size={20} />
          </div>
          <strong>
            {noChangesReason === 'clean' ? '工作区很干净，没有未提交的改动' : '当前目录不是 Git 仓库'}
          </strong>
          <span>
            {noChangesReason === 'clean'
              ? 'Bot 修改文件后会自动出现在这里，也可以先浏览项目文件。'
              : '无法展示变更，但仍可以只读浏览项目文件。'}
          </span>
          {(onBrowseAllFiles || onRefreshChanges) && (
            <div className="code-viewer-empty-actions">
              {onBrowseAllFiles && (
                <button
                  type="button"
                  className="code-viewer-empty-primary-btn"
                  onClick={onBrowseAllFiles}
                >
                  <FolderCode size={14} />
                  <span>浏览全部文件</span>
                </button>
              )}
              {onRefreshChanges && (
                <button
                  type="button"
                  className="code-viewer-empty-secondary-btn"
                  disabled={refreshingChanges}
                  onClick={onRefreshChanges}
                >
                  <RefreshCw size={13} className={refreshingChanges ? 'spin-icon' : ''} />
                  <span>刷新</span>
                </button>
              )}
            </div>
          )}
        </div>
      )
    }
    return (
      <div className="code-viewer-empty">
        <div className="code-viewer-empty-icon">
          {emptyHintMode === 'changes' ? <FileDiff size={20} /> : <FileCode2 size={20} />}
        </div>
        <strong>
          {emptyHintMode === 'changes'
            ? '选择左侧变更文件查看差异或全文'
            : '选择左侧文件以只读预览'}
        </strong>
        <span>
          {emptyHintMode === 'changes'
            ? '点击变更文件后可在「差异」与「全文」之间切换，也可切到左侧「全部文件」按需浏览项目目录。'
            : '支持语法高亮、行号、大文件虚拟滚动与图片预览。'}
        </span>
      </div>
    )
  }

  return (
    <div className="code-viewer-root">
      <div className="git-diff-toolbar code-viewer-toolbar">
        <div className="git-diff-toolbar-left">
          <FileCode2 size={15} className="git-diff-toolbar-icon" />
          <Tooltip content={relPath}>
            <span className="git-diff-toolbar-title">{relPath}</span>
          </Tooltip>
          {result?.ok && result.sizeBytes ? (
            <span className="git-diff-area-tag">{formatBytes(result.sizeBytes)}</span>
          ) : null}
        </div>

        <div className="git-diff-toolbar-actions">
          {matchingGitEntry && onOpenGitDiff && (
            <div className="git-diff-segmented" role="group" aria-label="视图切换">
              <Tooltip content="查看文件差异">
                <button
                  type="button"
                  aria-pressed="false"
                  onClick={() => onOpenGitDiff(matchingGitEntry)}
                >
                  <FileDiff size={13} />
                  <span>差异</span>
                </button>
              </Tooltip>
              <Tooltip content="当前正在查看完整文件内容">
                <button type="button" className="is-active" aria-pressed="true">
                  <FileCode2 size={13} />
                  <span>全文</span>
                </button>
              </Tooltip>
            </div>
          )}

          {result?.ok && result.kind === 'text' && (
            <>
              <Tooltip content={wordWrap ? '关闭自动换行' : '开启自动换行'}>
                <button
                  type="button"
                  className={`icon-btn git-tool-btn ${wordWrap ? 'selected-tool' : ''}`}
                  onClick={() => setWordWrap((w) => !w)}
                >
                  <WrapText size={14} />
                </button>
              </Tooltip>
              <Tooltip content={copiedMode === 'content' ? '已复制代码' : '复制文件内容'}>
                <button
                  type="button"
                  className="icon-btn git-tool-btn"
                  onClick={() => copyText(result.content ?? '', 'content')}
                >
                  {copiedMode === 'content' ? <Check size={14} /> : <Copy size={14} />}
                </button>
              </Tooltip>
            </>
          )}

          <Tooltip content={copiedMode === 'path' ? '已复制路径' : '复制相对路径'}>
            <button
              type="button"
              className="code-viewer-path-btn"
              onClick={() => copyText(relPath, 'path')}
            >
              {copiedMode === 'path' ? '已复制' : '复制路径'}
            </button>
          </Tooltip>

          <Tooltip content="重新读取文件">
            <button
              type="button"
              className="icon-btn git-tool-btn"
              disabled={loading}
              onClick={() => void loadFile({ force: true })}
            >
              <RefreshCw size={14} className={loading ? 'spin-icon' : ''} />
            </button>
          </Tooltip>
        </div>
      </div>

      <div className="code-viewer-body">
        {loading ? (
          <div className="git-diff-loading">
            <Loader2 size={15} className="spin-icon" />
            <span>正在读取文件...</span>
          </div>
        ) : !result || !result.ok ? (
          <div className="git-diff-error">
            <AlertCircle size={15} />
            <span>{result?.error || '读取文件失败'}</span>
            <button type="button" className="git-empty-action" onClick={() => void loadFile({ force: true })}>
              重试
            </button>
          </div>
        ) : result.kind === 'empty' ? (
          <div className="git-diff-notice">
            <strong>空文件</strong>
            <span>该文件目前没有任何内容。</span>
          </div>
        ) : result.kind === 'too-large' ? (
          <div className="git-diff-notice">
            <strong>文件体积过大，已跳过文本渲染</strong>
            <span>当前文件大小 {formatBytes(result.sizeBytes)}，超过只读预览上限（1 MB）。</span>
          </div>
        ) : result.kind === 'binary' ? (
          <div className="git-diff-notice">
            <strong>二进制文件</strong>
            <span>无法以文本方式预览此文件（{formatBytes(result.sizeBytes) || '未知大小'}）。</span>
          </div>
        ) : result.kind === 'image' && result.imageDataUrl ? (
          <div className="code-viewer-image-wrap">
            <img src={result.imageDataUrl} alt={result.fileName} className="code-viewer-image" />
          </div>
        ) : fileContents ? (
          <WorkerPoolContextProvider
            poolOptions={CODE_WORKER_POOL_OPTIONS}
            highlighterOptions={CODE_HIGHLIGHTER_OPTIONS}
          >
            <Virtualizer className="git-diff-scroll" contentClassName="code-viewer-scroll-content">
              <PierreFile file={fileContents} options={fileOptions} />
            </Virtualizer>
          </WorkerPoolContextProvider>
        ) : null}
      </div>
    </div>
  )
})
