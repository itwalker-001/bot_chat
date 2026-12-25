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

export interface GitLogCommitEntry {
  hash: string
  fullHash: string
  parents: string[]
  branch: string
  refs: string[]
  message: string
  committerDate: string
  authorDate: string
  author: {
    name: string
    email: string
  }
}

export interface GitLogRequest {
  cwd: string
  hostId?: string
  limit?: number
  scope?: 'all' | 'current'
}

export interface GitLogResult {
  ok: boolean
  isGitRepo: boolean
  currentBranch: string
  headHash?: string
  entries: GitLogCommitEntry[]
  hasMore: boolean
  error?: string
}

export interface GitCommitFileChange {
  path: string
  oldPath?: string
  status: GitChangeStatus
  added?: number
  removed?: number
}

export interface GitCommitDetailRequest {
  cwd: string
  hash: string
  hostId?: string
}

export interface GitCommitDetailResult {
  ok: boolean
  hash: string
  fullHash: string
  message: string
  body: string
  authorName: string
  authorEmail: string
  date: string
  parents: string[]
  files: GitCommitFileChange[]
  error?: string
}
