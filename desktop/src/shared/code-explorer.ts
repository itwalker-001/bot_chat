export type CodeExplorerEntryKind = 'dir' | 'file' | 'symlink'

export interface CodeExplorerEntry {
  name: string
  /** POSIX path relative to the workspace root cwd */
  path: string
  kind: CodeExplorerEntryKind
  sizeBytes?: number
  isHidden: boolean
}

export interface CodeExplorerListRequest {
  cwd: string
  /** POSIX path relative to cwd; empty or omitted means root */
  relPath?: string
  hostId?: string
}

export interface CodeExplorerListResult {
  ok: boolean
  rootPath: string
  relPath: string
  entries: CodeExplorerEntry[]
  error?: string
}

export type CodeExplorerFileKind = 'text' | 'image' | 'binary' | 'too-large' | 'empty'

export interface CodeExplorerReadRequest {
  cwd: string
  /** POSIX path relative to cwd */
  relPath: string
  hostId?: string
}

export interface CodeExplorerReadResult {
  ok: boolean
  relPath: string
  fileName: string
  kind: CodeExplorerFileKind
  content?: string
  imageDataUrl?: string
  sizeBytes?: number
  error?: string
}
