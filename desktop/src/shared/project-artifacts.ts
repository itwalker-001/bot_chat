import type { ArtifactFormat, ArtifactRef, ArtifactShareScope, MessageAttachment } from './types'

export type ProjectArtifactSourceKind = 'git' | 'linked' | 'managed'

export type ProjectArtifactEntryKind = 'html-bundle' | 'html-file' | 'markdown' | 'pdf'

export interface ProjectArtifactSubPage {
  title: string
  relPath: string
  fileName: string
}

export interface ProjectArtifactEntry {
  id: string
  sourceId: string
  kind: ProjectArtifactEntryKind
  title: string
  /** POSIX-style path relative to the source root directory. */
  relPath: string
  fileName: string
  /** First-level directory name used for grouping in UI (empty string for root-level entries). */
  group: string
  absolutePath: string
  sizeBytes?: number
  updatedAt?: number
  /** Sibling HTML pages folded under an index.html bundle directory. */
  subPages?: ProjectArtifactSubPage[]
}

export interface ProjectArtifactSource {
  id: string
  projectId: string
  name: string
  kind: ProjectArtifactSourceKind
  hostId: string
  gitUrl?: string
  branch?: string
  localPath: string
  lastSyncedAt?: string
  lastCommit?: string
  lastError?: string
  createdAt: string
  updatedAt: string
}

export interface ProjectArtifactSourceWithEntries {
  source: ProjectArtifactSource
  entries: ProjectArtifactEntry[]
  scanError?: string
}

export interface AddGitArtifactSourceInput {
  projectId: string
  gitUrl: string
  name?: string
  branch?: string
}

export interface AddLinkedArtifactSourceInput {
  projectId: string
  dirPath: string
  hostId?: string
  name?: string
}

export interface ImportArtifactFilesInput {
  projectId: string
  name?: string
  filePaths?: string[]
}

export type ArtifactSourceActionResult =
  | { ok: true; item: ProjectArtifactSourceWithEntries; canceled?: false }
  | { ok: true; canceled: true }
  | { ok: false; error: string }

export interface ArtifactBranchesResult {
  ok: boolean
  currentBranch?: string
  branches: string[]
  error?: string
}

export interface OpenArtifactPreviewInput {
  projectId: string
  sourceId: string
  relPath: string
}

export type OpenArtifactPreviewResult =
  | {
      ok: true
      mode: 'browser'
      previewUrl: string
      title: string
      absolutePath: string
    }
  | {
      ok: true
      mode: 'file'
      title: string
      absolutePath: string
      fileInput: {
        projectId: string
        href: string
        artifactSourceId?: string
        artifactId?: string
      }
    }
  | { ok: false; error: string }

export interface ListScopedArtifactsInput {
  projectId: string
  conversationId?: string
  tabId?: string
  defaultTabId?: string
  botId?: string
  groupId?: string
  scope?: ArtifactShareScope
}

export interface CreateArtifactFromMessageInput {
  projectId: string
  conversationId: string
  tabId?: string
  messageId?: string | null
  producerBotId: string
  title?: string
  content: string
  format?: ArtifactFormat
  fileName?: string
  summary?: string
  shareScope?: ArtifactShareScope
  sharedBotId?: string | null
  sharedGroupId?: string | null
}

export interface CreateArtifactFromFileInput {
  projectId: string
  href: string
  basePath?: string
  artifactId?: string
  artifactSourceId?: string
  forceLocal?: boolean
  conversationId: string
  tabId?: string
  producerBotId: string
  title?: string
  summary?: string
  shareScope?: ArtifactShareScope
  sharedBotId?: string | null
  sharedGroupId?: string | null
}

export interface UpdateArtifactShareInput {
  projectId: string
  artifactId: string
  shareScope: ArtifactShareScope
  sharedBotId?: string | null
  sharedGroupId?: string | null
}

export interface RenameArtifactItemInput {
  projectId: string
  artifactId: string
  title: string
}

export interface OpenSingleArtifactPreviewInput {
  projectId: string
  artifactId: string
}

export interface PrepareArtifactAttachmentInput {
  projectId: string
  artifactId?: string
  sourceId?: string
  relPath?: string
}

export type ArtifactItemActionResult =
  | { ok: true; artifact: ArtifactRef }
  | { ok: false; error: string }

export type PrepareArtifactAttachmentResult =
  | { ok: true; attachment: MessageAttachment }
  | { ok: false; error: string }

export interface ArtifactWebShareTarget {
  projectId: string
  artifactId?: string
  sourceId?: string
  relPath?: string
}

export interface CreateArtifactWebShareInput extends ArtifactWebShareTarget {
  allowDownload?: boolean
  accessCode?: string
  /** Expiry duration in minutes; null or 0 means valid while desktop app stays running. */
  expiresInMinutes?: number | null
  /** When updating an existing share, preserve its current expiry timestamp instead of resetting it. */
  preserveExpiry?: boolean
  /** Bind on 0.0.0.0 so LAN teammates can open the link; false restricts to 127.0.0.1. */
  lanAccessible?: boolean
}

export interface ArtifactWebShareInfo {
  token: string
  targetKey: string
  projectId: string
  artifactId?: string
  sourceId?: string
  relPath?: string
  title: string
  format: ArtifactFormat
  fileName: string
  isBundle: boolean
  allowDownload: boolean
  hasAccessCode: boolean
  accessCode?: string
  lanAccessible: boolean
  port: number
  localUrl: string
  lanUrls: string[]
  primaryUrl: string
  downloadUrl?: string
  zipDownloadUrl?: string
  createdAt: string
  expiresAt?: string
  views: number
  downloads: number
  lastAccessedAt?: string
}

export type ArtifactWebShareActionResult =
  | { ok: true; share: ArtifactWebShareInfo }
  | { ok: false; error: string }

export function deriveSourceNameFromGitUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/[\\/]+$/, '')
  if (!trimmed) return '项目产物'
  const withoutGit = trimmed.replace(/\.git$/i, '')
  const tail = withoutGit.split(/[/:\\]/).filter(Boolean).pop()
  return tail || '项目产物'
}
