import type { MessageAttachment } from './types'

const MARKER_PREFIX = '<!--botchat-clipboard:'
const MARKER_SUFFIX = '-->'

export interface MessageClipboardPayload {
  text?: string
  attachments: MessageAttachment[]
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function toBase64Utf8(str: string): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(str, 'utf8').toString('base64')
  }
  const bytes = new TextEncoder().encode(str)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

function fromBase64Utf8(b64: string): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(b64, 'base64').toString('utf8')
  }
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new TextDecoder().decode(bytes)
}

function sanitizeAttachment(raw: unknown): MessageAttachment | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (
    typeof r.id !== 'string' ||
    (r.kind !== 'image' && r.kind !== 'file') ||
    typeof r.name !== 'string' ||
    typeof r.mimeType !== 'string' ||
    typeof r.size !== 'number' ||
    !Number.isFinite(r.size) ||
    typeof r.path !== 'string' ||
    !r.path
  ) {
    return null
  }
  const preview =
    typeof r.previewDataUrl === 'string' && !r.previewDataUrl.startsWith('data:')
      ? r.previewDataUrl
      : undefined
  return {
    id: r.id,
    kind: r.kind,
    name: r.name,
    mimeType: r.mimeType,
    size: r.size,
    path: r.path,
    ...(typeof r.remotePath === 'string' && r.remotePath ? { remotePath: r.remotePath } : {}),
    ...(preview ? { previewDataUrl: preview } : {}),
  }
}

export function encodeMessageClipboardHtml(payload: {
  text?: string
  attachments?: MessageAttachment[]
}): string {
  const attachments = (payload.attachments ?? [])
    .map(sanitizeAttachment)
    .filter((a): a is MessageAttachment => a !== null)
  const text = typeof payload.text === 'string' ? payload.text : ''
  const encoded = toBase64Utf8(JSON.stringify({ v: 1, text, attachments }))
  const visibleHtml = text ? `<div>${escapeHtml(text).replace(/\r?\n/g, '<br>')}</div>` : ''
  return `${visibleHtml}${MARKER_PREFIX}${encoded}${MARKER_SUFFIX}`
}

export function decodeMessageClipboardHtml(html: string): MessageClipboardPayload | null {
  if (!html) return null
  const start = html.indexOf(MARKER_PREFIX)
  if (start < 0) return null
  const end = html.indexOf(MARKER_SUFFIX, start + MARKER_PREFIX.length)
  if (end < 0) return null
  try {
    const json = fromBase64Utf8(html.slice(start + MARKER_PREFIX.length, end).trim())
    const parsed = JSON.parse(json) as { v?: unknown; text?: unknown; attachments?: unknown }
    if (!parsed || parsed.v !== 1 || !Array.isArray(parsed.attachments)) return null
    const attachments = parsed.attachments
      .map(sanitizeAttachment)
      .filter((a): a is MessageAttachment => a !== null)
    return {
      text: typeof parsed.text === 'string' ? parsed.text : undefined,
      attachments,
    }
  } catch {
    return null
  }
}
