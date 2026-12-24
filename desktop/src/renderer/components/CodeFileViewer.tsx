import { File as PierreFile, Virtualizer, WorkerPoolContextProvider, type FileContents } from '@pierre/diffs/react'
import DiffWorker from '@pierre/diffs/worker/worker.js?worker'
import {
  AlertCircle,
  Check,
  Copy,
  FileCode2,
  FileDiff,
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

export interface CodeFileViewerProps {
  cwd: string
  hostId?: string
  relPath: string | null
  themeMode: 'light' | 'dark'
  emptyHintMode?: 'changes' | 'files'
  matchingGitEntry?: GitChangeEntry
  onOpenGitDiff?: (entry: GitChangeEntry) => void
}

export const CodeFileViewer = memo(function CodeFileViewer({
  cwd,
  hostId,
  relPath,
  themeMode,
  emptyHintMode = 'changes',
  matchingGitEntry,
  onOpenGitDiff,
}: CodeFileViewerProps) {
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<CodeExplorerReadResult | null>(null)
  const [wordWrap, setWordWrap] = useState(false)
  const [copiedMode, setCopiedMode] = useState<'path' | 'content' | null>(null)

  const reqSeqRef = useRef(0)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      reqSeqRef.current += 1
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
        copyTimerRef.current = null
      }
    }
  }, [])

  const loadFile = useCallback(async () => {
    if (!cwd || !relPath) {
      setResult(null)
      setLoading(false)
      return
    }
    const seq = ++reqSeqRef.current
    setLoading(true)
    try {
      const res = await window.desktopApi.fs.readFile({ cwd, relPath, hostId })
      if (reqSeqRef.current !== seq) return
      setResult(res)
    } catch (err) {
      if (reqSeqRef.current !== seq) return
      setResult({
        ok: false,
        relPath,
        fileName: relPath.split('/').pop() || relPath,
        kind: 'empty',
        error: err instanceof Error ? err.message : '读取文件失败',
      })
    } finally {
      if (reqSeqRef.current === seq) setLoading(false)
    }
  }, [cwd, hostId, relPath])

  useEffect(() => {
    void loadFile()
  }, [loadFile])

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
    return (
      <div className="code-viewer-empty">
        {emptyHintMode === 'changes' ? <FileDiff size={26} /> : <FileCode2 size={26} />}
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
              onClick={() => void loadFile()}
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
            <button type="button" className="git-empty-action" onClick={() => void loadFile()}>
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
