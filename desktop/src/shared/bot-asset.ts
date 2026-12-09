export const BOT_ASSET_SCHEME = 'bot-asset'
export const BOT_ASSET_ATTACHMENT_HOST = 'attachment'

export function isSafeAssetFileName(fileName: string): boolean {
  if (!fileName || fileName === '.' || fileName === '..') return false
  if (fileName.includes('/') || fileName.includes('\\') || fileName.includes('\0')) return false
  if (fileName.includes('..')) return false
  return true
}

export function buildAttachmentAssetUrl(fileName: string): string {
  if (!isSafeAssetFileName(fileName)) {
    throw new Error(`Invalid attachment file name: ${fileName}`)
  }
  return `${BOT_ASSET_SCHEME}://${BOT_ASSET_ATTACHMENT_HOST}/${encodeURIComponent(fileName)}`
}

export function parseAttachmentAssetFileName(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== `${BOT_ASSET_SCHEME}:`) return null
    if (parsed.hostname !== BOT_ASSET_ATTACHMENT_HOST) return null
    const rawPath = parsed.pathname.replace(/^\/+/, '')
    if (!rawPath || rawPath.includes('/')) return null
    const decoded = decodeURIComponent(rawPath)
    if (!isSafeAssetFileName(decoded)) return null
    return decoded
  } catch {
    return null
  }
}

export function isAttachmentAssetUrl(value: string): boolean {
  return parseAttachmentAssetFileName(value) !== null
}
