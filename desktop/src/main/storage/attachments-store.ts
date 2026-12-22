import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { buildAttachmentAssetUrl, parseAttachmentAssetFileName } from '../../shared/bot-asset'
import type { MessageAttachment } from '../../shared/types'

const MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.ts': 'text/typescript',
  '.tsx': 'text/typescript',
  '.js': 'text/javascript',
  '.py': 'text/x-python',
}

export class AttachmentsStore {
  constructor(private readonly getDataDir: () => string) {}

  getAttachmentsDir(): string {
    const dir = path.join(this.getDataDir(), 'attachments')
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  inferMimeType(filePath: string, fallback = 'application/octet-stream'): string {
    const ext = path.extname(filePath).toLowerCase()
    return MIME_MAP[ext] || fallback
  }

  saveAttachmentFromPath(sourcePath: string): MessageAttachment {
    const id = crypto.randomUUID().slice(0, 10)
    const originalName = path.basename(sourcePath) || `file-${id}`
    const safeName = originalName.replace(/[^\w.\-\u4e00-\u9fa5]/g, '_')
    const destPath = path.join(this.getAttachmentsDir(), `${id}-${safeName}`)
    fs.copyFileSync(sourcePath, destPath)
    const stat = fs.statSync(destPath)
    const mimeType = this.inferMimeType(originalName)
    const kind: 'image' | 'file' = mimeType.startsWith('image/') ? 'image' : 'file'
    const att: MessageAttachment = {
      id,
      kind,
      name: originalName,
      mimeType,
      size: stat.size,
      path: destPath,
    }
    return this.hydrateAttachmentPreview(att)
  }

  saveAttachmentFromBase64(input: { name: string; mimeType: string; base64: string }): MessageAttachment {
    const id = crypto.randomUUID().slice(0, 10)
    const cleanB64 = input.base64.replace(/^data:[^;]+;base64,/, '')
    const buf = Buffer.from(cleanB64, 'base64')
    const extFromMime = input.mimeType === 'image/png'
      ? '.png'
      : input.mimeType === 'image/jpeg'
        ? '.jpg'
        : input.mimeType === 'image/webp'
          ? '.webp'
          : input.mimeType === 'image/gif'
            ? '.gif'
            : ''
    const rawName = input.name?.trim() || `image-${id}${extFromMime}`
    const safeName = rawName.replace(/[^\w.\-\u4e00-\u9fa5]/g, '_')
    const destPath = path.join(this.getAttachmentsDir(), `${id}-${safeName}`)
    fs.writeFileSync(destPath, buf)
    const mimeType = input.mimeType?.trim() || this.inferMimeType(rawName)
    const kind: 'image' | 'file' = mimeType.startsWith('image/') ? 'image' : 'file'
    const att: MessageAttachment = {
      id,
      kind,
      name: rawName,
      mimeType,
      size: buf.length,
      path: destPath,
    }
    return this.hydrateAttachmentPreview(att)
  }

  resolveAttachmentAssetPath(rawUrl: string): string | null {
    const fileName = parseAttachmentAssetFileName(rawUrl)
    if (!fileName) return null
    const attachmentsDir = path.resolve(this.getDataDir(), 'attachments')
    const resolved = path.resolve(attachmentsDir, fileName)
    const rel = path.relative(attachmentsDir, resolved)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null
    return resolved
  }

  removeAttachmentFiles(paths: string[]): number {
    if (!paths.length) return 0
    const attachmentsDir = path.resolve(this.getDataDir(), 'attachments')
    let removed = 0
    const seen = new Set<string>()
    for (const rawPath of paths) {
      if (!rawPath) continue
      const resolved = path.resolve(rawPath)
      if (seen.has(resolved)) continue
      seen.add(resolved)
      const rel = path.relative(attachmentsDir, resolved)
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep)) {
        continue
      }
      try {
        if (fs.existsSync(resolved)) {
          fs.unlinkSync(resolved)
          removed += 1
        }
      } catch {
        // Non-fatal: ignore locked or already-removed attachment files
      }
    }
    return removed
  }

  hydrateAttachmentPreview(att: MessageAttachment): MessageAttachment {
    if (!att.path) return att
    try {
      const attachmentsDir = path.resolve(this.getDataDir(), 'attachments')
      const resolved = path.resolve(att.path)
      const rel = path.relative(attachmentsDir, resolved)
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.includes(path.sep)) {
        if (att.kind === 'image' && !att.previewDataUrl) {
          return { ...att, previewDataUrl: buildAttachmentAssetUrl(rel) }
        }
        return att
      }
      // Fallback for attachments migrated from a previous dataDir where SQLite still holds the old absolute path.
      const fileName = path.basename(att.path)
      if (fileName) {
        const migratedPath = path.resolve(attachmentsDir, fileName)
        const migratedRel = path.relative(attachmentsDir, migratedPath)
        if (
          migratedRel &&
          !migratedRel.startsWith('..') &&
          !path.isAbsolute(migratedRel) &&
          !migratedRel.includes(path.sep) &&
          fs.existsSync(migratedPath)
        ) {
          return {
            ...att,
            path: migratedPath,
            ...(att.kind === 'image' && !att.previewDataUrl
              ? { previewDataUrl: buildAttachmentAssetUrl(migratedRel) }
              : {}),
          }
        }
      }
    } catch {
      // Ignore preview hydration error
    }
    return att
  }
}
