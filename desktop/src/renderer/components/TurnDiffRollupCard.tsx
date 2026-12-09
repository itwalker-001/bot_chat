import { memo, useMemo, useState } from 'react'
import { ChevronRight, FileDiff, FileMinus2, FilePen, FilePlus2 } from 'lucide-react'
import type { GitChangeEntry } from '../../shared/git-changes'
import type { ToolCallItem } from '../../shared/types'
import { DiffLineStats } from './GitChangesSidebar'
import { Tooltip } from './Tooltip'

export interface TurnChangedFile {
  path: string
  displayPath: string
  kind: 'added' | 'modified' | 'deleted'
  added?: number
  removed?: number
  gitEntry?: GitChangeEntry
}

const DEFAULT_VISIBLE_LIMIT = 5

const FILE_EDIT_TOOL_NAMES = new Set([
  'edit',
  'edit_file',
  'write',
  'write_file',
  'write_to_file',
  'create_file',
  'delete_file',
  'remove_file',
  'replace_file_content',
  'multi_replace_file_content',
  'strreplace',
  'str_replace',
  'notebookedit',
  'apply_patch',
  'patch',
])

function normalizeRelPath(rawPath: string, cwd?: string): string {
  let clean = rawPath.trim().replace(/^['"`]|['"`]$/g, '').replace(/\\/g, '/')
  // Strip trailing line range suffixes like `:10-20` or `#L10`
  clean = clean.replace(/(?::\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)$/, '')
  if (cwd) {
    const normCwd = cwd.trim().replace(/\\/g, '/').replace(/\/+$/, '')
    if (normCwd && clean.startsWith(`${normCwd}/`)) {
      clean = clean.slice(normCwd.length + 1)
    }
  }
  return clean.replace(/^\.\//, '')
}

function classifyKind(toolName: string): 'added' | 'modified' | 'deleted' {
  const lower = toolName.toLowerCase()
  if (lower.includes('delete') || lower.includes('remove')) return 'deleted'
  if (lower.includes('create') || lower === 'write' || lower === 'write_file' || lower === 'write_to_file') {
    return 'added'
  }
  return 'modified'
}

function extractPathsFromPatchText(text: string): Array<{ path: string; kind: 'added' | 'modified' | 'deleted' }> {
  const results: Array<{ path: string; kind: 'added' | 'modified' | 'deleted' }> = []
  if (!text) return results

  // Codex / apply_patch markers: *** Update File: path / *** Add File: path / *** Delete File: path
  const applyPatchRe = /^\*\*\*\s+(Add|Update|Delete)\s+File:\s+(.+)$/gm
  let m: RegExpExecArray | null
  while ((m = applyPatchRe.exec(text)) !== null) {
    const verb = m[1].toLowerCase()
    const filePath = m[2].trim()
    if (filePath) {
      results.push({
        path: filePath,
        kind: verb === 'add' ? 'added' : verb === 'delete' ? 'deleted' : 'modified',
      })
    }
  }
  if (results.length > 0) return results

  // Standard unified diff markers: +++ b/path
  const unifiedRe = /^\+\+\+\s+b\/(.+)$/gm
  while ((m = unifiedRe.exec(text)) !== null) {
    const filePath = m[1].trim()
    if (filePath && filePath !== '/dev/null') {
      results.push({ path: filePath, kind: 'modified' })
    }
  }
  return results
}

function parseLineCountsFromOutput(output: string): { added?: number; removed?: number } {
  if (!output) return {}
  // Match compact summary like `(+34/-0 lines)` or `+12 -3`
  const parenMatch = /\(\+(\d+)\/-(\d+)\s*lines?\)/i.exec(output)
  if (parenMatch) {
    return {
      added: Number.parseInt(parenMatch[1], 10),
      removed: Number.parseInt(parenMatch[2], 10),
    }
  }
  return {}
}

export function extractTurnChangedFiles(
  tools: ToolCallItem[] | undefined,
  cwd?: string,
  gitEntries?: GitChangeEntry[],
): TurnChangedFile[] {
  if (!tools || tools.length === 0) return []

  const gitByPath = new Map<string, GitChangeEntry>()
  if (gitEntries) {
    for (const entry of gitEntries) {
      // Prefer unstaged/untracked over staged when matching live changes
      const existing = gitByPath.get(entry.path)
      if (!existing || existing.area === 'staged') {
        gitByPath.set(entry.path, entry)
      }
    }
  }

  const byPath = new Map<string, TurnChangedFile>()

  const upsert = (
    rawPath: string,
    kind: 'added' | 'modified' | 'deleted',
    counts?: { added?: number; removed?: number },
  ) => {
    const rel = normalizeRelPath(rawPath, cwd)
    if (!rel || rel.includes('\n') || rel.length > 260) return
    const gitEntry = gitByPath.get(rel)
    const prev = byPath.get(rel)
    const mergedKind =
      gitEntry?.status === 'deleted'
        ? 'deleted'
        : gitEntry?.status === 'added' || gitEntry?.status === 'untracked'
          ? 'added'
          : prev?.kind === 'added' && kind === 'modified'
            ? 'added'
            : kind
    byPath.set(rel, {
      path: rel,
      displayPath: rel,
      kind: mergedKind,
      added: gitEntry?.added ?? counts?.added ?? prev?.added,
      removed: gitEntry?.removed ?? counts?.removed ?? prev?.removed,
      gitEntry,
    })
  }

  for (const tool of tools) {
    if (tool.status === 'error') continue
    const normalizedName = tool.name.trim().toLowerCase()
    const isPatchTool = normalizedName === 'apply_patch' || normalizedName === 'patch'

    if (isPatchTool) {
      const patchFiles = extractPathsFromPatchText(`${tool.target}\n${tool.output}`)
      for (const pf of patchFiles) {
        upsert(pf.path, pf.kind)
      }
      continue
    }

    if (!FILE_EDIT_TOOL_NAMES.has(normalizedName)) continue
    if (!tool.target?.trim()) continue

    const counts = parseLineCountsFromOutput(tool.output)
    upsert(tool.target, classifyKind(normalizedName), counts)
  }

  return [...byPath.values()]
}

function splitName(filePath: string): { fileName: string; dirPath: string } {
  const idx = filePath.lastIndexOf('/')
  if (idx < 0) return { fileName: filePath, dirPath: '' }
  return { fileName: filePath.slice(idx + 1), dirPath: filePath.slice(0, idx) }
}

export const TurnDiffRollupCard = memo(function TurnDiffRollupCard({
  tools,
  cwd,
  gitEntries,
  onOpenFileDiff,
  onOpenAllDiffs,
}: {
  tools?: ToolCallItem[]
  cwd?: string
  gitEntries?: GitChangeEntry[]
  onOpenFileDiff?: (entry: GitChangeEntry) => void
  onOpenAllDiffs?: (entries: GitChangeEntry[], title: string) => void
}) {
  const [showAll, setShowAll] = useState(false)

  const files = useMemo(
    () => extractTurnChangedFiles(tools, cwd, gitEntries),
    [tools, cwd, gitEntries],
  )

  if (files.length === 0) return null

  const totalAdded = files.reduce((sum, f) => sum + (f.added ?? 0), 0)
  const totalRemoved = files.reduce((sum, f) => sum + (f.removed ?? 0), 0)
  const visibleFiles = showAll ? files : files.slice(0, DEFAULT_VISIBLE_LIMIT)
  const hiddenCount = files.length - visibleFiles.length

  const toGitEntry = (file: TurnChangedFile): GitChangeEntry => {
    if (file.gitEntry) return file.gitEntry
    return {
      path: file.path,
      area: file.kind === 'added' ? 'untracked' : 'unstaged',
      status: file.kind === 'added' ? 'untracked' : file.kind,
      added: file.added,
      removed: file.removed,
    }
  }

  return (
    <div className="turn-diff-rollup">
      <div className="turn-diff-rollup-head">
        <div className="turn-diff-rollup-title">
          <FileDiff size={13} />
          <span>改动 {files.length} 个文件</span>
          <DiffLineStats added={totalAdded} removed={totalRemoved} />
        </div>
        {onOpenAllDiffs && files.length > 0 && (
          <button
            type="button"
            className="turn-diff-view-all-btn"
            onClick={() =>
              onOpenAllDiffs(
                files.map(toGitEntry),
                `本轮改动 (${files.length})`,
              )
            }
          >
            查看 Diff
          </button>
        )}
      </div>

      <div className="turn-diff-rollup-list">
        {visibleFiles.map((file) => {
          const { fileName, dirPath } = splitName(file.displayPath)
          const Icon =
            file.kind === 'added'
              ? FilePlus2
              : file.kind === 'deleted'
                ? FileMinus2
                : FilePen
          return (
            <Tooltip content={file.path}><button
              key={file.path}
              type="button"
              className="turn-diff-row"
              onClick={() => onOpenFileDiff?.(toGitEntry(file))}
            >
              <Icon size={13} className={`turn-diff-row-icon kind-${file.kind}`} />
              <span className="turn-diff-row-name">{fileName}</span>
              {dirPath && <span className="turn-diff-row-dir">{dirPath}</span>}
              <span className="turn-diff-row-right">
                <DiffLineStats added={file.added} removed={file.removed} />
                <ChevronRight size={12} className="turn-diff-row-chevron" />
              </span>
            </button></Tooltip>
          )
        })}

        {hiddenCount > 0 && (
          <button
            type="button"
            className="turn-diff-more-btn"
            onClick={() => setShowAll(true)}
          >
            展开其余 {hiddenCount} 个文件
          </button>
        )}
      </div>
    </div>
  )
})
