export type GitChangeArea = 'staged' | 'unstaged' | 'untracked'

export type GitChangeStatus =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'untracked'
  | 'conflicted'

export interface GitChangeEntry {
  path: string
  oldPath?: string
  area: GitChangeArea
  status: GitChangeStatus
  added?: number
  removed?: number
  binary?: boolean
}

export interface GitStatusSummary {
  isGitRepo: boolean
  repoRoot?: string
  branch?: string
  entries: GitChangeEntry[]
  error?: string
}

export interface GitFileDiffRequest {
  cwd: string
  hostId?: string
  path: string
  oldPath?: string
  area: GitChangeArea
  status?: GitChangeStatus
}

export interface GitFileDiffResult {
  ok: boolean
  isGitRepo?: boolean
  path: string
  oldPath?: string
  area: GitChangeArea
  status: GitChangeStatus
  kind: 'text' | 'binary' | 'image' | 'too-large' | 'empty'
  oldContent?: string
  newContent?: string
  patch?: string
  added?: number
  removed?: number
  mimeType?: string
  oldImageDataUrl?: string
  newImageDataUrl?: string
  sizeBytes?: number
  error?: string
}

export interface GitActionResult {
  ok: boolean
  error?: string
}

export interface GitDiscardItem {
  path: string
  area: GitChangeArea
  status?: GitChangeStatus
}
