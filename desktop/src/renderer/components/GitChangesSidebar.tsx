import { useMemo, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileDiff,
  Folder,
  FolderOpen,
  GitBranch,
  List,
  ListTree,
  Minus,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import type {
  GitChangeArea,
  GitChangeEntry,
  GitChangeStatus,
  GitDiscardItem,
  GitStatusSummary,
} from '../../shared/git-changes'
import { confirmAction } from '../ui'
import { Tooltip } from './Tooltip'

export interface GitChangesSidebarProps {
  open: boolean
  embedded?: boolean
  cwd: string
  summary: GitStatusSummary | null
  loading: boolean
  busy: boolean
  activeEntryKey: string | null
  onClose: () => void
  onRefresh: () => void
  onOpenFileDiff: (entry: GitChangeEntry) => void
  onOpenAllDiffs: (entries: GitChangeEntry[], title: string) => void
  onStagePaths: (paths: string[]) => Promise<void>
  onUnstagePaths: (paths: string[]) => Promise<void>
  onDiscardItems: (items: GitDiscardItem[]) => Promise<void>
}

export function getGitEntryKey(entry: Pick<GitChangeEntry, 'area' | 'path'>): string {
  return `${entry.area}::${entry.path}`
}

const STATUS_LETTER: Record<GitChangeStatus, string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  untracked: 'U',
  conflicted: 'C',
}

function splitFilePath(filePath: string): { fileName: string; dirPath: string } {
  const idx = filePath.lastIndexOf('/')
  if (idx < 0) return { fileName: filePath, dirPath: '' }
  return { fileName: filePath.slice(idx + 1), dirPath: filePath.slice(0, idx) }
}

interface TreeNode {
  key: string
  name: string
  depth: number
  kind: 'dir' | 'file'
  fileCount?: number
  entry?: GitChangeEntry
  children?: TreeNode[]
}

function buildCompactTree(entries: GitChangeEntry[], sectionId: string): TreeNode[] {
  interface MutableDir {
    name: string
    fullPath: string
    dirs: Map<string, MutableDir>
    files: GitChangeEntry[]
  }
  const root: MutableDir = { name: '', fullPath: '', dirs: new Map(), files: [] }

  for (const entry of entries) {
    const parts = entry.path.split('/').filter(Boolean)
    if (parts.length <= 1) {
      root.files.push(entry)
      continue
    }
    let cur = root
    let acc = ''
    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = parts[i]
      acc = acc ? `${acc}/${seg}` : seg
      let next = cur.dirs.get(seg)
      if (!next) {
        next = { name: seg, fullPath: acc, dirs: new Map(), files: [] }
        cur.dirs.set(seg, next)
      }
      cur = next
    }
    cur.files.push(entry)
  }

  function countFiles(dir: MutableDir): number {
    let total = dir.files.length
    for (const sub of dir.dirs.values()) total += countFiles(sub)
    return total
  }

  function toNodes(dir: MutableDir, depth: number): TreeNode[] {
    const out: TreeNode[] = []
    const sortedDirs = [...dir.dirs.values()].sort((a, b) => a.name.localeCompare(b.name))
    for (const sub of sortedDirs) {
      // Compact single-child directories like `src/renderer/components`
      let compact = sub
      let label = sub.name
      while (compact.files.length === 0 && compact.dirs.size === 1) {
        const only = [...compact.dirs.values()][0]
        label = `${label}/${only.name}`
        compact = only
      }
      out.push({
        key: `${sectionId}:dir:${compact.fullPath}`,
        name: label,
        depth,
        kind: 'dir',
        fileCount: countFiles(compact),
        children: toNodes(compact, depth + 1),
      })
    }
    const sortedFiles = [...dir.files].sort((a, b) => a.path.localeCompare(b.path))
    for (const entry of sortedFiles) {
      out.push({
        key: getGitEntryKey(entry),
        name: splitFilePath(entry.path).fileName,
        depth,
        kind: 'file',
        entry,
      })
    }
    return out
  }

  return toNodes(root, 0)
}

function flattenVisibleTree(nodes: TreeNode[], collapsedDirs: Set<string>): TreeNode[] {
  const rows: TreeNode[] = []
  const walk = (list: TreeNode[]) => {
    for (const node of list) {
      rows.push(node)
      if (node.kind === 'dir' && !collapsedDirs.has(node.key) && node.children) {
        walk(node.children)
      }
    }
  }
  walk(nodes)
  return rows
}

export function DiffLineStats({
  added,
  removed,
}: {
  added?: number
  removed?: number
}) {
  const add = typeof added === 'number' && added > 0 ? added : 0
  const rem = typeof removed === 'number' && removed > 0 ? removed : 0
  if (add === 0 && rem === 0) return null
  return (
    <span className="git-line-counts">
      {add > 0 && <span className="git-count-add">+{add}</span>}
      {rem > 0 && <span className="git-count-del">-{rem}</span>}
    </span>
  )
}

export function GitChangesSidebar({
  open,
  embedded = false,
  cwd,
  summary,
  loading,
  busy,
  activeEntryKey,
  onClose,
  onRefresh,
  onOpenFileDiff,
  onOpenAllDiffs,
  onStagePaths,
  onUnstagePaths,
  onDiscardItems,
}: GitChangesSidebarProps) {
  const [viewMode, setViewMode] = useState<'list' | 'tree'>('list')
  const [filterOpen, setFilterOpen] = useState(false)
  const [filterQuery, setFilterQuery] = useState('')
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(() => new Set())
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set())

  const normalizedQuery = filterQuery.trim().toLowerCase()
  const allEntries = summary?.entries ?? []

  const filteredEntries = useMemo(() => {
    if (!normalizedQuery) return allEntries
    return allEntries.filter(
      (e) =>
        e.path.toLowerCase().includes(normalizedQuery) ||
        (e.oldPath?.toLowerCase().includes(normalizedQuery) ?? false),
    )
  }, [allEntries, normalizedQuery])

  const sections = useMemo(() => {
    const conflicts = filteredEntries.filter((e) => e.status === 'conflicted')
    const staged = filteredEntries.filter((e) => e.area === 'staged' && e.status !== 'conflicted')
    const changes = filteredEntries.filter(
      (e) => (e.area === 'unstaged' || e.area === 'untracked') && e.status !== 'conflicted',
    )
    const list: Array<{
      id: 'conflicts' | 'staged' | 'changes'
      label: string
      area: GitChangeArea
      entries: GitChangeEntry[]
    }> = []
    if (conflicts.length > 0) {
      list.push({ id: 'conflicts', label: '冲突', area: 'unstaged', entries: conflicts })
    }
    if (staged.length > 0) {
      list.push({ id: 'staged', label: '已暂存', area: 'staged', entries: staged })
    }
    if (changes.length > 0) {
      list.push({ id: 'changes', label: '更改', area: 'unstaged', entries: changes })
    }
    return list
  }, [filteredEntries])

  const totalStats = useMemo(() => {
    let added = 0
    let removed = 0
    for (const entry of allEntries) {
      added += entry.added ?? 0
      removed += entry.removed ?? 0
    }
    return { added, removed }
  }, [allEntries])

  if (!open) return null

  const toggleSection = (id: string) => {
    setCollapsedSections((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleDir = (key: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const confirmDiscard = (items: GitDiscardItem[], label: string) => {
    const hasUntracked = items.some((i) => i.area === 'untracked')
    void confirmAction({
      title: hasUntracked ? '确认放弃或删除文件？' : '确认放弃改动？',
      description: `${label}。此操作无法撤销，未提交的内容将被永久清除。`,
      confirmLabel: hasUntracked ? '确认清除' : '放弃改动',
      onConfirm: () => onDiscardItems(items),
    })
  }

  const renderFileRow = (entry: GitChangeEntry, depth = 0, showPathHint = true) => {
    const key = getGitEntryKey(entry)
    const isActive = activeEntryKey === key
    const { fileName, dirPath } = splitFilePath(entry.path)
    const isUntracked = entry.area === 'untracked'
    const isStaged = entry.area === 'staged'

    return (
      <Tooltip key={key} content={entry.oldPath ? `${entry.oldPath} → ${entry.path}` : entry.path}><div
        role="button"
        tabIndex={0}
        className={`git-file-row ${isActive ? 'is-active' : ''}`}
        style={{ paddingLeft: `${10 + depth * 14}px` }}
        onClick={() => onOpenFileDiff(entry)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onOpenFileDiff(entry)
          }
        }}
      >
        <FileCode2 size={14} className={`git-file-icon status-${entry.status}`} />
        <div className="git-file-name-wrap">
          <span className="git-file-name">{fileName}</span>
          {showPathHint && dirPath && <span className="git-file-dir">{dirPath}</span>}
        </div>
        <div className="git-file-meta">
          <DiffLineStats added={entry.added} removed={entry.removed} />
          <span className={`git-status-badge status-${entry.status}`}>
            {STATUS_LETTER[entry.status]}
          </span>
        </div>
        <div className="git-row-actions" onClick={(e) => e.stopPropagation()}>
          {!isStaged && (
            <Tooltip content={isUntracked ? '删除未跟踪文件' : '放弃改动'}><button
              type="button"
              className="git-row-action-btn"
              disabled={busy}
              onClick={() =>
                confirmDiscard(
                  [{ path: entry.path, area: entry.area, status: entry.status }],
                  isUntracked ? `将删除文件 ${entry.path}` : `将放弃 ${entry.path} 的本地改动`,
                )
              }
            >
              {isUntracked ? <Trash2 size={12} /> : <Undo2 size={12} />}
            </button></Tooltip>
          )}
          {!isStaged ? (
            <Tooltip content="暂存 (Stage)"><button
              type="button"
              className="git-row-action-btn"
              disabled={busy}
              onClick={() => void onStagePaths([entry.path])}
            >
              <Plus size={13} />
            </button></Tooltip>
          ) : (
            <Tooltip content="取消暂存 (Unstage)"><button
              type="button"
              className="git-row-action-btn"
              disabled={busy}
              onClick={() => void onUnstagePaths([entry.path])}
            >
              <Minus size={13} />
            </button></Tooltip>
          )}
        </div>
      </div></Tooltip>
    )
  }

  const hasEntries = allEntries.length > 0
  const hasLineStats = totalStats.added > 0 || totalStats.removed > 0
  const embeddedBranchLabel = summary?.isGitRepo
    ? summary.branch || 'HEAD'
    : loading
      ? '正在检查...'
      : summary?.error
        ? 'Git 异常'
        : '非 Git 仓库'

  return (
    <aside className={embedded ? 'git-changes-sidebar is-embedded' : 'details git-changes-sidebar'}>
      {embedded ? (
        <div className="git-changes-embedded-bar">
          <Tooltip content={summary?.repoRoot || cwd || '未设置工作目录'}>
            <span className={`git-branch-chip ${summary?.isGitRepo ? '' : 'is-muted'}`}>
              <GitBranch size={12} />
              <span>{embeddedBranchLabel}</span>
            </span>
          </Tooltip>
          <div className="git-changes-header-tools">
            <Tooltip content="筛选文件">
              <button
                type="button"
                className={`icon-btn git-tool-btn ${filterOpen || normalizedQuery ? 'selected-tool' : ''}`}
                aria-label="筛选文件"
                disabled={!hasEntries && !filterOpen && !normalizedQuery}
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
            <Tooltip content={viewMode === 'tree' ? '切换为平铺列表' : '切换为目录树'}>
              <button
                type="button"
                className="icon-btn git-tool-btn"
                aria-label={viewMode === 'tree' ? '切换为平铺列表' : '切换为目录树'}
                disabled={!hasEntries}
                onClick={() => setViewMode((m) => (m === 'list' ? 'tree' : 'list'))}
              >
                {viewMode === 'tree' ? <List size={13} /> : <ListTree size={13} />}
              </button>
            </Tooltip>
            <Tooltip content="刷新变更状态">
              <button
                type="button"
                className="icon-btn git-tool-btn"
                aria-label="刷新变更状态"
                disabled={loading || busy}
                onClick={onRefresh}
              >
                <RefreshCw size={13} className={loading ? 'spin-icon' : ''} />
              </button>
            </Tooltip>
          </div>
        </div>
      ) : (
        <>
          <div className="details-header git-changes-header">
            <div className="git-changes-title-group">
              <FileDiff size={15} />
              <span>变更</span>
              {hasEntries && <span className="git-changes-count-pill">{allEntries.length}</span>}
            </div>
            <div className="git-changes-header-tools">
              <Tooltip content="筛选文件"><button
                type="button"
                className={`icon-btn git-tool-btn ${filterOpen || normalizedQuery ? 'selected-tool' : ''}`}
                aria-label="筛选文件"
                disabled={!hasEntries && !filterOpen && !normalizedQuery}
                onClick={() => {
                  setFilterOpen((v) => {
                    if (v) setFilterQuery('')
                    return !v
                  })
                }}
              >
                <Search size={14} />
              </button></Tooltip>
              <Tooltip content={viewMode === 'tree' ? '切换为平铺列表' : '切换为目录树'}><button
                type="button"
                className="icon-btn git-tool-btn"
                aria-label={viewMode === 'tree' ? '切换为平铺列表' : '切换为目录树'}
                disabled={!hasEntries}
                onClick={() => setViewMode((m) => (m === 'list' ? 'tree' : 'list'))}
              >
                {viewMode === 'tree' ? <List size={14} /> : <ListTree size={14} />}
              </button></Tooltip>
              <Tooltip content="刷新变更状态"><button
                type="button"
                className="icon-btn git-tool-btn"
                aria-label="刷新变更状态"
                disabled={loading || busy}
                onClick={onRefresh}
              >
                <RefreshCw size={14} className={loading ? 'spin-icon' : ''} />
              </button></Tooltip>
              <Tooltip content="关闭变更面板"><button type="button" className="icon-btn git-tool-btn" onClick={onClose}>
                <X size={15} />
              </button></Tooltip>
            </div>
          </div>

          {summary?.isGitRepo && (
            <div className="git-changes-subheader">
              <Tooltip content={summary.repoRoot || cwd}><span className="git-branch-chip" >
                <GitBranch size={12} />
                <span>{summary.branch || 'HEAD'}</span>
              </span></Tooltip>
              <div className="git-subheader-right">
                <DiffLineStats added={totalStats.added} removed={totalStats.removed} />
                {hasEntries && (
                  <button
                    type="button"
                    className="git-view-all-link"
                    onClick={() => onOpenAllDiffs(allEntries, `全部变更 (${allEntries.length})`)}
                  >
                    查看全部
                  </button>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {filterOpen && (hasEntries || normalizedQuery.length > 0) && (
        <div className="git-filter-bar">
          <Search size={13} className="git-filter-icon" />
          <input
            type="text"
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            placeholder="按文件名或路径筛选..."
            autoFocus
          />
          {filterQuery && (
            <button
              type="button"
              className="git-filter-clear"
              aria-label="清除筛选"
              onClick={() => setFilterQuery('')}
            >
              <X size={12} />
            </button>
          )}
        </div>
      )}

      {embedded && hasEntries && (
        <div className="git-changes-summary-bar">
          {hasLineStats ? (
            <DiffLineStats added={totalStats.added} removed={totalStats.removed} />
          ) : (
            <span className="git-summary-count">{allEntries.length} 个文件</span>
          )}
          <button
            type="button"
            className="git-view-all-link"
            onClick={() => onOpenAllDiffs(allEntries, `全部变更 (${allEntries.length})`)}
          >
            查看全部
          </button>
        </div>
      )}

      <div className="details-scroll git-changes-scroll">
        {summary?.error ? (
          <div className="git-empty-state">
            <div className="git-empty-heading">无法读取 Git 变更</div>
            <div className="git-empty-desc">{summary.error}</div>
            <button type="button" className="git-empty-action" onClick={onRefresh}>
              重试
            </button>
          </div>
        ) : !summary ? (
          <div className="git-empty-state">
            <div className="git-empty-heading">{loading ? '正在读取变更...' : '暂无变更数据'}</div>
            <div className="git-empty-desc">{cwd || '未设置工作目录'}</div>
          </div>
        ) : !summary.isGitRepo ? (
          <div className="git-empty-state">
            <div className="git-empty-heading">当前目录不是 Git 仓库</div>
            <div className="git-empty-desc">切换到 Git 项目目录后可查看改动文件与 Diff。</div>
          </div>
        ) : allEntries.length === 0 ? (
          <div className="git-empty-state">
            <div className="git-empty-heading">暂无未提交改动</div>
            <div className="git-empty-desc">当前工作区干净，与 HEAD 保持一致。</div>
          </div>
        ) : filteredEntries.length === 0 ? (
          <div className="git-empty-state">
            <div className="git-empty-heading">没有匹配的文件</div>
            <div className="git-empty-desc">未找到包含“{filterQuery}”的改动路径。</div>
            <button
              type="button"
              className="git-empty-action"
              onClick={() => setFilterQuery('')}
            >
              清除筛选
            </button>
          </div>
        ) : (
          sections.map((section) => {
            const isCollapsed = collapsedSections.has(section.id)
            const treeNodes =
              viewMode === 'tree'
                ? flattenVisibleTree(buildCompactTree(section.entries, section.id), collapsedDirs)
                : []
            return (
              <div className="git-section" key={section.id}>
                <div className="git-section-header">
                  <button
                    type="button"
                    className="git-section-toggle"
                    onClick={() => toggleSection(section.id)}
                    aria-expanded={!isCollapsed}
                  >
                    {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                    <span className="git-section-label">{section.label}</span>
                    <span className="git-section-count">{section.entries.length}</span>
                  </button>
                  <div className="git-section-actions">
                    {section.id === 'changes' && !normalizedQuery && (
                      <>
                        <Tooltip content="放弃全部未暂存改动"><button
                          type="button"
                          className="git-row-action-btn"
                          disabled={busy}
                          onClick={() =>
                            confirmDiscard(
                              section.entries.map((e) => ({
                                path: e.path,
                                area: e.area,
                                status: e.status,
                              })),
                              `将放弃全部 ${section.entries.length} 个未暂存文件的改动`,
                            )
                          }
                        >
                          <Undo2 size={12} />
                        </button></Tooltip>
                        <Tooltip content="暂存全部更改"><button
                          type="button"
                          className="git-row-action-btn"
                          disabled={busy}
                          onClick={() => void onStagePaths(section.entries.map((e) => e.path))}
                        >
                          <Plus size={13} />
                        </button></Tooltip>
                      </>
                    )}
                    {section.id === 'staged' && !normalizedQuery && (
                      <Tooltip content="全部取消暂存"><button
                        type="button"
                        className="git-row-action-btn"
                        disabled={busy}
                        onClick={() => void onUnstagePaths(section.entries.map((e) => e.path))}
                      >
                        <Minus size={13} />
                      </button></Tooltip>
                    )}
                    <button
                      type="button"
                      className="git-section-view-all"
                      onClick={() =>
                        onOpenAllDiffs(
                          section.entries,
                          `${section.label} (${section.entries.length})`,
                        )
                      }
                    >
                      查看全部
                    </button>
                  </div>
                </div>
                {!isCollapsed && (
                  <div className="git-section-body">
                    {viewMode === 'list'
                      ? section.entries.map((entry) => renderFileRow(entry, 0, true))
                      : treeNodes.map((node) => {
                          if (node.kind === 'dir') {
                            const dirCollapsed = collapsedDirs.has(node.key)
                            return (
                              <button
                                key={node.key}
                                type="button"
                                className="git-tree-dir-row"
                                style={{ paddingLeft: `${10 + node.depth * 14}px` }}
                                onClick={() => toggleDir(node.key)}
                                aria-expanded={!dirCollapsed}
                              >
                                {dirCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                                {dirCollapsed ? <Folder size={13} /> : <FolderOpen size={13} />}
                                <span className="git-tree-dir-name">{node.name}</span>
                                <span className="git-tree-dir-count">{node.fileCount}</span>
                              </button>
                            )
                          }
                          return node.entry ? renderFileRow(node.entry, node.depth, false) : null
                        })}
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>
    </aside>
  )
}
