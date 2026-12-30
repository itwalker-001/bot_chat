import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import type { ArtifactWebShareInfo, ProjectArtifactSubPage } from '../../shared/project-artifacts'
import type { ArtifactFormat, HostConfig } from '../../shared/types'
import type { SshPool } from './ssh-pool'

const MAX_RESOURCE_BYTES = 32 * 1024 * 1024
const MAX_ZIP_BYTES = 50 * 1024 * 1024
const MAX_ZIP_FILES = 500
const MAX_AUTH_BODY_BYTES = 4096

const ZIP_IGNORED_NAMES = new Set([
  '.git',
  'node_modules',
  '.next',
  '.nuxt',
  '.vite',
  '.cache',
  '__pycache__',
  '.DS_Store',
  'Thumbs.db',
])

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.wasm': 'application/wasm',
  '.pdf': 'application/pdf',
  '.xml': 'application/xml; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.ts': 'text/plain; charset=utf-8',
  '.tsx': 'text/plain; charset=utf-8',
  '.jsx': 'text/plain; charset=utf-8',
  '.py': 'text/plain; charset=utf-8',
  '.go': 'text/plain; charset=utf-8',
  '.rs': 'text/plain; charset=utf-8',
  '.java': 'text/plain; charset=utf-8',
  '.sh': 'text/plain; charset=utf-8',
  '.sql': 'text/plain; charset=utf-8',
}

export interface ResolvedWebShareTarget {
  targetKey: string
  projectId: string
  artifactId?: string
  sourceId?: string
  relPath?: string
  host: HostConfig
  /** Root directory accessible via /raw/ for relative assets (validated with realpath). */
  rootDir: string
  /** Directory used when building a ZIP download for HTML bundles. */
  bundleDir?: string
  entryAbsPath: string
  /** POSIX-style relative path from rootDir to entryAbsPath. */
  entryRelPath: string
  title: string
  format: ArtifactFormat
  fileName: string
  isBundle: boolean
  subPages?: ProjectArtifactSubPage[]
}

export interface CreateWebShareRecordOptions {
  allowDownload: boolean
  accessCode?: string
  expiresInMinutes?: number | null
  preserveExpiry?: boolean
  lanAccessible: boolean
}

export interface ArtifactWebShareServiceOptions {
  /** Optional path to persist active web shares & preferred port across restarts. */
  storageFilePath?: string
  /** Resolves a hostId back into its HostConfig when restoring persisted shares. */
  resolveHost?: (hostId: string) => HostConfig | undefined
}

interface PersistedWebShareTarget {
  targetKey: string
  projectId: string
  artifactId?: string
  sourceId?: string
  relPath?: string
  hostId: string
  rootDir: string
  bundleDir?: string
  entryAbsPath: string
  entryRelPath: string
  title: string
  format: ArtifactFormat
  fileName: string
  isBundle: boolean
  subPages?: ProjectArtifactSubPage[]
}

interface PersistedWebShareRecord {
  token: string
  target: PersistedWebShareTarget
  allowDownload: boolean
  accessCode?: string
  lanAccessible: boolean
  createdAt: string
  expiresAtMs?: number
  views: number
  downloads: number
  lastAccessedAt?: string
}

interface PersistedWebSharesState {
  version: 1
  preferredPort?: number
  cookieSecret?: string
  shares: PersistedWebShareRecord[]
}

interface ActiveShareRecord {
  token: string
  target: ResolvedWebShareTarget
  allowDownload: boolean
  accessCode?: string
  lanAccessible: boolean
  createdAt: string
  expiresAtMs?: number
  views: number
  downloads: number
  lastAccessedAt?: string
}

function within(root: string, target: string, paths: typeof path.posix | typeof path): boolean {
  const relative = paths.relative(root, target)
  return relative === '' || (!relative.startsWith(`..${paths.sep}`) && relative !== '..' && !paths.isAbsolute(relative))
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function encodeContentDisposition(fileName: string, disposition: 'attachment' | 'inline' = 'attachment'): string {
  const clean = fileName.replace(/[\r\n"]/g, '_').trim() || 'artifact'
  const asciiFallback = clean.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'artifact'
  const encoded = encodeURIComponent(clean).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function encodeUrlPath(relPosix: string): string {
  return relPosix
    .split('/')
    .filter(Boolean)
    .map(encodeURIComponent)
    .join('/')
}

export function detectLanIpv4Addresses(): string[] {
  const nets = os.networkInterfaces()
  const candidates: Array<{ address: string; priority: number }> = []
  for (const [ifaceName, addrs] of Object.entries(nets)) {
    if (!addrs) continue
    const lowerName = ifaceName.toLowerCase()
    const isVirtual =
      /^(docker|br-|veth|virbr|vmnet|vboxnet|tailscale|utun|tun|tap|lo|wsl|hyper-v)/.test(lowerName)
    for (const info of addrs) {
      if (info.family !== 'IPv4' || info.internal) continue
      const ip = info.address
      if (ip.startsWith('169.254.') || ip === '127.0.0.1') continue
      let priority = 10
      if (ip.startsWith('192.168.')) priority = 1
      else if (ip.startsWith('10.')) priority = 2
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) priority = 3
      if (isVirtual) priority += 20
      candidates.push({ address: ip, priority })
    }
  }
  candidates.sort((a, b) => a.priority - b.priority || a.address.localeCompare(b.address))
  return Array.from(new Set(candidates.map((c) => c.address)))
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!cookieHeader) return out
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const k = part.slice(0, idx).trim()
    const v = part.slice(idx + 1).trim()
    if (k) out[k] = v
  }
  return out
}

function safeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8')
  const bufB = Buffer.from(b, 'utf-8')
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

/** Pure-Node store-only ZIP builder using built-in zlib.crc32 (Node 22+). */
export function buildStoreZip(files: Array<{ name: string; data: Buffer; mtime?: Date }>): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const entry of files) {
    const normalizedName = entry.name.replace(/\\/g, '/').replace(/^\/+/, '')
    const nameBuf = Buffer.from(normalizedName, 'utf-8')
    const data = entry.data
    const crc = zlib.crc32(data) >>> 0
    const mtime = entry.mtime ?? new Date()
    const dosTime =
      ((mtime.getHours() & 0x1f) << 11) |
      ((mtime.getMinutes() & 0x3f) << 5) |
      ((mtime.getSeconds() >> 1) & 0x1f)
    const dosDate =
      ((Math.max(0, mtime.getFullYear() - 1980) & 0x7f) << 9) |
      (((mtime.getMonth() + 1) & 0x0f) << 5) |
      (mtime.getDate() & 0x1f)

    // Local file header (30 bytes + name)
    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0) // signature
    localHeader.writeUInt16LE(20, 4) // version needed
    localHeader.writeUInt16LE(0x0800, 6) // UTF-8 filename flag
    localHeader.writeUInt16LE(0, 8) // method 0 = store
    localHeader.writeUInt16LE(dosTime, 10)
    localHeader.writeUInt16LE(dosDate, 12)
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(data.length, 18)
    localHeader.writeUInt32LE(data.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28)

    localParts.push(localHeader, nameBuf, data)

    // Central directory header (46 bytes + name)
    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE(20, 4)
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(0x0800, 8)
    centralHeader.writeUInt16LE(0, 10)
    centralHeader.writeUInt16LE(dosTime, 12)
    centralHeader.writeUInt16LE(dosDate, 14)
    centralHeader.writeUInt32LE(crc, 16)
    centralHeader.writeUInt32LE(data.length, 20)
    centralHeader.writeUInt32LE(data.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt16LE(0, 34)
    centralHeader.writeUInt16LE(0, 36)
    centralHeader.writeUInt32LE(0, 38)
    centralHeader.writeUInt32LE(offset, 42)

    centralParts.push(centralHeader, nameBuf)
    offset += localHeader.length + nameBuf.length + data.length
  }

  const centralDirBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(centralDirBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralDirBuf, eocd])
}

async function collectLocalDirFilesForZip(
  rootDir: string,
): Promise<Array<{ name: string; data: Buffer; mtime: Date }>> {
  const results: Array<{ name: string; data: Buffer; mtime: Date }> = []
  let totalBytes = 0

  async function walk(currentDir: string, relDir: string, depth: number): Promise<void> {
    if (depth > 8 || results.length >= MAX_ZIP_FILES) return
    const dirents = await fs.readdir(currentDir, { withFileTypes: true })
    dirents.sort((a, b) => a.name.localeCompare(b.name))
    for (const d of dirents) {
      if (!d.name || d.name.startsWith('.') || ZIP_IGNORED_NAMES.has(d.name)) continue
      const fullPath = path.join(currentDir, d.name)
      const rel = relDir ? `${relDir}/${d.name}` : d.name
      if (d.isDirectory()) {
        await walk(fullPath, rel, depth + 1)
      } else if (d.isFile()) {
        if (results.length >= MAX_ZIP_FILES) return
        const stat = await fs.stat(fullPath).catch(() => null)
        if (!stat || !stat.isFile()) continue
        if (totalBytes + stat.size > MAX_ZIP_BYTES) {
          throw new Error('产物目录超过 50 MB，暂不支持在线打包下载')
        }
        const data = await fs.readFile(fullPath)
        totalBytes += data.length
        results.push({ name: rel, data, mtime: stat.mtime })
      }
    }
  }

  await walk(rootDir, '', 0)
  return results
}

function sanitizeSafeUrl(href: string, resolveRelative?: (rel: string) => string): string | null {
  const trimmed = href.trim()
  if (!trimmed) return null
  if (/^(https?:|mailto:|#)/i.test(trimmed)) return trimmed
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return null // block javascript:, data:, vbscript:
  return resolveRelative ? resolveRelative(trimmed) : trimmed
}

function renderInlineMarkdown(raw: string, resolveRelativeAsset: (rel: string) => string): string {
  const codePlaceholders: string[] = []
  let text = escapeHtml(raw)

  // Protect inline code spans first
  text = text.replace(/`([^`]+)`/g, (_m, code) => {
    const idx = codePlaceholders.length
    codePlaceholders.push(`<code>${code}</code>`)
    return `\u0000CODE${idx}\u0000`
  })

  // Images: ![alt](src)
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (_m, alt, src) => {
    const safe = sanitizeSafeUrl(src.replace(/&amp;/g, '&'), resolveRelativeAsset)
    if (!safe) return alt
    return `<img src="${escapeHtml(safe)}" alt="${alt}" loading="lazy" />`
  })

  // Links: [label](href)
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label, href) => {
    const safe = sanitizeSafeUrl(href.replace(/&amp;/g, '&'), resolveRelativeAsset)
    if (!safe) return label
    const external = /^https?:/i.test(safe)
    const attrs = external ? ' target="_blank" rel="noopener noreferrer"' : ''
    return `<a href="${escapeHtml(safe)}"${attrs}>${label}</a>`
  })

  // Bold, italic, strikethrough
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  text = text.replace(/__([^_]+)__/g, '<strong>$1</strong>')
  text = text.replace(/~~([^~]+)~~/g, '<del>$1</del>')
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')

  // Restore inline code
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx) => codePlaceholders[Number(idx)] ?? '')
  return text
}

/** Lightweight, XSS-safe, zero-CDN Markdown-to-HTML renderer for Web Share pages. */
export function renderMarkdownToHtml(
  markdown: string,
  resolveRelativeAsset: (rel: string) => string,
): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    // Fenced code block
    const fenceMatch = line.match(/^```([a-zA-Z0-9_+-]*)\s*$/)
    if (fenceMatch) {
      const lang = fenceMatch[1] || ''
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1
      const langAttr = lang ? ` data-lang="${escapeHtml(lang)}"` : ''
      out.push(`<pre${langAttr}><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`)
      continue
    }

    // Blank line
    if (!line.trim()) {
      i += 1
      continue
    }

    // Horizontal rule
    if (/^\s*(?:---+|___+|\*\*\*+)\s*$/.test(line)) {
      out.push('<hr />')
      i += 1
      continue
    }

    // Headings
    const headingMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (headingMatch) {
      const level = headingMatch[1].length
      out.push(`<h${level}>${renderInlineMarkdown(headingMatch[2], resolveRelativeAsset)}</h${level}>`)
      i += 1
      continue
    }

    // GFM Table
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(lines[i + 1])
    ) {
      const splitRow = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((cell) => cell.trim())
      const headers = splitRow(line)
      i += 2
      const bodyRows: string[][] = []
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        bodyRows.push(splitRow(lines[i]))
        i += 1
      }
      const thead = `<thead><tr>${headers.map((h) => `<th>${renderInlineMarkdown(h, resolveRelativeAsset)}</th>`).join('')}</tr></thead>`
      const tbody = `<tbody>${bodyRows
        .map(
          (cols) =>
            `<tr>${headers
              .map((_h, idx) => `<td>${renderInlineMarkdown(cols[idx] ?? '', resolveRelativeAsset)}</td>`)
              .join('')}</tr>`,
        )
        .join('')}</tbody>`
      out.push(`<div class="table-wrap"><table>${thead}${tbody}</table></div>`)
      continue
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''))
        i += 1
      }
      out.push(`<blockquote>${renderMarkdownToHtml(quoteLines.join('\n'), resolveRelativeAsset)}</blockquote>`)
      continue
    }

    // Unordered list (including task items)
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const content = lines[i].replace(/^\s*[-*+]\s+/, '')
        const taskMatch = content.match(/^\[( |x|X)\]\s+(.*)$/)
        if (taskMatch) {
          const checked = taskMatch[1].toLowerCase() === 'x' ? ' checked' : ''
          items.push(
            `<li class="task-item"><input type="checkbox" disabled${checked} /> <span>${renderInlineMarkdown(taskMatch[2], resolveRelativeAsset)}</span></li>`,
          )
        } else {
          items.push(`<li>${renderInlineMarkdown(content, resolveRelativeAsset)}</li>`)
        }
        i += 1
      }
      out.push(`<ul>${items.join('')}</ul>`)
      continue
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const content = lines[i].replace(/^\s*\d+\.\s+/, '')
        items.push(`<li>${renderInlineMarkdown(content, resolveRelativeAsset)}</li>`)
        i += 1
      }
      out.push(`<ol>${items.join('')}</ol>`)
      continue
    }

    // Paragraph
    const paraLines: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i]) &&
      !/^#{1,6}\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^\s*(?:---+|___+|\*\*\*+)\s*$/.test(lines[i])
    ) {
      paraLines.push(lines[i])
      i += 1
    }
    out.push(`<p>${paraLines.map((l) => renderInlineMarkdown(l, resolveRelativeAsset)).join('<br />')}</p>`)
  }

  return out.join('\n')
}

const BASE_PAGE_STYLES = `
:root {
  --bg: #f6f7f9;
  --surface: #ffffff;
  --surface-2: #f1f3f6;
  --border: #e2e6ec;
  --text: #181c24;
  --text-muted: #5c6675;
  --accent: #2563eb;
  --accent-hover: #1d4ed8;
  --badge-bg: #eef2ff;
  --badge-fg: #3730a3;
  --code-bg: #f3f4f6;
  --pre-bg: #0f172a;
  --pre-fg: #e2e8f0;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0e1116;
    --surface: #161b22;
    --surface-2: #1f2630;
    --border: #2a3340;
    --text: #e6edf3;
    --text-muted: #93a1b5;
    --accent: #60a5fa;
    --accent-hover: #3b82f6;
    --badge-bg: rgba(96, 165, 250, 0.16);
    --badge-fg: #93c5fd;
    --code-bg: #222a36;
    --pre-bg: #0b0f14;
    --pre-fg: #e2e8f0;
  }
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--bg); color: var(--text); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
.topbar {
  position: sticky; top: 0; z-index: 20;
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  min-height: 52px; padding: 8px 16px;
  background: var(--surface); border-bottom: 1px solid var(--border);
}
.topbar-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
.brand-dot {
  width: 26px; height: 26px; border-radius: 7px; flex: none;
  background: linear-gradient(135deg, #2563eb, #7c3aed);
  color: #fff; font-weight: 700; font-size: 13px;
  display: inline-flex; align-items: center; justify-content: center;
}
.title-wrap { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.title-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.title-row h1 { margin: 0; font-size: 15px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.badge {
  flex: none; padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 600;
  background: var(--badge-bg); color: var(--badge-fg); letter-spacing: 0.02em;
}
.meta { font-size: 12px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.topbar-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
.btn {
  display: inline-flex; align-items: center; gap: 6px;
  height: 32px; padding: 0 12px; border-radius: 8px;
  border: 1px solid var(--border); background: var(--surface-2); color: var(--text);
  font-size: 13px; font-weight: 500; cursor: pointer; text-decoration: none; white-space: nowrap;
}
.btn:hover { border-color: var(--accent); text-decoration: none; }
.btn-primary { background: var(--accent); border-color: var(--accent); color: #fff; }
.btn-primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); color: #fff; }
.seg { display: inline-flex; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; background: var(--surface-2); }
.seg button {
  height: 30px; padding: 0 10px; border: 0; background: transparent; color: var(--text-muted);
  font-size: 12px; font-weight: 500; cursor: pointer;
}
.seg button.active { background: var(--surface); color: var(--text); }
.subpage-select {
  height: 32px; padding: 0 10px; border-radius: 8px; border: 1px solid var(--border);
  background: var(--surface-2); color: var(--text); font-size: 13px; max-width: 200px;
}
.frame-shell { width: 100%; height: calc(100vh - 53px); background: #fff; }
.frame-shell iframe { width: 100%; height: 100%; border: 0; display: block; }
.doc-shell { max-width: 920px; margin: 24px auto 48px; padding: 0 16px; }
.doc-card {
  background: var(--surface); border: 1px solid var(--border); border-radius: 12px;
  padding: 28px 32px; box-shadow: 0 2px 12px rgba(0,0,0,0.04);
}
.markdown-body { line-height: 1.7; font-size: 15px; word-break: break-word; }
.markdown-body h1, .markdown-body h2, .markdown-body h3, .markdown-body h4 { margin: 1.4em 0 0.6em; line-height: 1.3; }
.markdown-body h1:first-child, .markdown-body h2:first-child { margin-top: 0; }
.markdown-body h1 { font-size: 1.75em; padding-bottom: 0.3em; border-bottom: 1px solid var(--border); }
.markdown-body h2 { font-size: 1.38em; padding-bottom: 0.2em; border-bottom: 1px solid var(--border); }
.markdown-body p { margin: 0.8em 0; }
.markdown-body code { padding: 2px 6px; border-radius: 5px; background: var(--code-bg); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.9em; }
.markdown-body pre {
  background: var(--pre-bg); color: var(--pre-fg); padding: 14px 16px; border-radius: 10px;
  overflow-x: auto; line-height: 1.55; margin: 1em 0;
}
.markdown-body pre code { background: transparent; color: inherit; padding: 0; font-size: 13px; }
.markdown-body blockquote {
  margin: 1em 0; padding: 6px 14px; border-left: 3px solid var(--accent);
  background: var(--surface-2); border-radius: 0 8px 8px 0; color: var(--text-muted);
}
.markdown-body ul, .markdown-body ol { padding-left: 1.5em; margin: 0.7em 0; }
.markdown-body li { margin: 0.3em 0; }
.markdown-body li.task-item { list-style: none; margin-left: -1.2em; display: flex; align-items: baseline; gap: 6px; }
.markdown-body img { max-width: 100%; border-radius: 8px; border: 1px solid var(--border); }
.markdown-body hr { border: 0; border-top: 1px solid var(--border); margin: 1.6em 0; }
.table-wrap { overflow-x: auto; margin: 1em 0; }
.markdown-body table { border-collapse: collapse; width: 100%; font-size: 14px; }
.markdown-body th, .markdown-body td { border: 1px solid var(--border); padding: 8px 12px; text-align: left; }
.markdown-body th { background: var(--surface-2); font-weight: 600; }
.source-pre {
  margin: 0; padding: 18px 20px; background: var(--pre-bg); color: var(--pre-fg);
  border-radius: 10px; overflow-x: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 13px; line-height: 1.6; white-space: pre;
}
.source-pre.wrap { white-space: pre-wrap; word-break: break-word; }
.svg-stage {
  display: flex; align-items: center; justify-content: center; padding: 24px;
  background: repeating-conic-gradient(var(--surface-2) 0% 25%, transparent 0% 50%) 50% / 20px 20px;
  border-radius: 10px; overflow: auto; min-height: 360px;
}
.svg-stage img { max-width: 100%; max-height: 75vh; }
.center-card {
  max-width: 440px; margin: 80px auto; padding: 28px;
  background: var(--surface); border: 1px solid var(--border); border-radius: 14px;
  text-align: center; box-shadow: 0 4px 20px rgba(0,0,0,0.06);
}
.center-card h2 { margin: 12px 0 8px; font-size: 18px; }
.center-card p { margin: 0 0 18px; font-size: 14px; color: var(--text-muted); line-height: 1.5; }
.gate-form { display: flex; flex-direction: column; gap: 12px; text-align: left; }
.gate-input {
  width: 100%; height: 40px; padding: 0 12px; border-radius: 8px;
  border: 1px solid var(--border); background: var(--surface-2); color: var(--text); font-size: 15px;
}
.gate-error { color: #ef4444; font-size: 13px; margin: 0; }
.hidden { display: none !important; }
@media (max-width: 640px) {
  .topbar { padding: 8px 12px; }
  .doc-card { padding: 18px 16px; }
}
`

function renderStatusPage(title: string, heading: string, description: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(title)} - BotChat 分享</title>
<style>${BASE_PAGE_STYLES}</style>
</head>
<body>
  <div class="center-card">
    <div class="brand-dot" style="margin:0 auto">B</div>
    <h2>${escapeHtml(heading)}</h2>
    <p>${escapeHtml(description)}</p>
  </div>
</body>
</html>`
}

function renderPasscodeGatePage(token: string, title: string, errorMessage?: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(title)} - 需要提取码</title>
<style>${BASE_PAGE_STYLES}</style>
</head>
<body>
  <div class="center-card">
    <div class="brand-dot" style="margin:0 auto">B</div>
    <h2>请输入访问提取码</h2>
    <p>产物「${escapeHtml(title)}」已开启访问保护</p>
    <form class="gate-form" method="POST" action="/s/${encodeURIComponent(token)}/auth">
      <input class="gate-input" type="password" name="code" placeholder="输入提取码" autofocus required />
      ${errorMessage ? `<p class="gate-error">${escapeHtml(errorMessage)}</p>` : ''}
      <button class="btn btn-primary" style="justify-content:center;height:38px" type="submit">验证并查看</button>
    </form>
  </div>
</body>
</html>`
}

function listenOnHost(srv: http.Server, port: number, host: '0.0.0.0' | '127.0.0.1'): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      srv.removeListener('listening', onListen)
      reject(err)
    }
    const onListen = () => {
      srv.removeListener('error', onError)
      resolve()
    }
    srv.once('error', onError)
    srv.once('listening', onListen)
    srv.listen(port, host)
  })
}

export class ArtifactWebShareService {
  private cookieSecret: Buffer = randomBytes(32)
  private shares = new Map<string, ActiveShareRecord>()
  private tokenByTargetKey = new Map<string, string>()
  private server: http.Server | null = null
  private listenHost: '0.0.0.0' | '127.0.0.1' | null = null
  private port = 0
  private preferredPort = 0
  private readonly storageFilePath?: string
  private readonly resolveHost?: (hostId: string) => HostConfig | undefined
  private statsSaveTimer: NodeJS.Timeout | null = null
  private statsDirty = false

  constructor(
    private readonly sshPool: SshPool,
    options?: ArtifactWebShareServiceOptions,
  ) {
    this.storageFilePath = options?.storageFilePath
    this.resolveHost = options?.resolveHost
  }

  getPort(): number {
    return this.port
  }

  isRunning(): boolean {
    return Boolean(this.server && this.port > 0)
  }

  private toPersistedRecord(record: ActiveShareRecord): PersistedWebShareRecord {
    const { host, ...restTarget } = record.target
    return {
      token: record.token,
      target: {
        ...restTarget,
        hostId: host.id,
      },
      allowDownload: record.allowDownload,
      accessCode: record.accessCode,
      lanAccessible: record.lanAccessible,
      createdAt: record.createdAt,
      expiresAtMs: record.expiresAtMs,
      views: record.views,
      downloads: record.downloads,
      lastAccessedAt: record.lastAccessedAt,
    }
  }

  private persistStateSync(): void {
    if (!this.storageFilePath) return
    if (this.statsSaveTimer) {
      clearTimeout(this.statsSaveTimer)
      this.statsSaveTimer = null
    }
    this.statsDirty = false
    const state: PersistedWebSharesState = {
      version: 1,
      ...(this.preferredPort > 0 ? { preferredPort: this.preferredPort } : {}),
      cookieSecret: this.cookieSecret.toString('base64url'),
      shares: Array.from(this.shares.values()).map((r) => this.toPersistedRecord(r)),
    }
    try {
      fsSync.mkdirSync(path.dirname(this.storageFilePath), { recursive: true })
      const tmpPath = `${this.storageFilePath}.tmp.${process.pid}.${Date.now()}`
      fsSync.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf-8')
      fsSync.renameSync(tmpPath, this.storageFilePath)
    } catch {
      // Ignore persistence errors so live sharing never breaks
    }
  }

  private scheduleStatsPersist(): void {
    if (!this.storageFilePath) return
    this.statsDirty = true
    if (this.statsSaveTimer) return
    this.statsSaveTimer = setTimeout(() => {
      this.statsSaveTimer = null
      if (this.statsDirty) {
        this.persistStateSync()
      }
    }, 1000)
    this.statsSaveTimer.unref?.()
  }

  async restore(): Promise<number> {
    if (!this.storageFilePath) return 0
    let raw: string
    try {
      raw = await fs.readFile(this.storageFilePath, 'utf-8')
    } catch {
      return 0
    }

    let parsed: Partial<PersistedWebSharesState>
    try {
      parsed = JSON.parse(raw) as Partial<PersistedWebSharesState>
    } catch {
      return 0
    }

    if (
      typeof parsed.preferredPort === 'number' &&
      Number.isInteger(parsed.preferredPort) &&
      parsed.preferredPort > 0 &&
      parsed.preferredPort <= 65535
    ) {
      this.preferredPort = parsed.preferredPort
    }

    if (typeof parsed.cookieSecret === 'string' && parsed.cookieSecret.length > 0) {
      try {
        const decoded = Buffer.from(parsed.cookieSecret, 'base64url')
        if (decoded.length === 32) {
          this.cookieSecret = decoded
        }
      } catch {
        // Keep fresh secret on malformed value
      }
    }

    const rawShares = Array.isArray(parsed.shares) ? parsed.shares : []
    let changed = false
    const now = Date.now()

    for (const item of rawShares) {
      if (!item || typeof item.token !== 'string' || !item.token || !item.target || typeof item.target.targetKey !== 'string') {
        changed = true
        continue
      }
      if (typeof item.expiresAtMs === 'number' && now > item.expiresAtMs) {
        changed = true
        continue
      }
      const hostId = item.target.hostId || 'local'
      const host = this.resolveHost?.(hostId)
      if (!host) {
        changed = true
        continue
      }
      if (host.kind === 'local') {
        const stat = await fs.stat(item.target.entryAbsPath).catch(() => null)
        if (!stat?.isFile()) {
          changed = true
          continue
        }
      }

      const { hostId: _ignoredHostId, ...targetRest } = item.target
      const record: ActiveShareRecord = {
        token: item.token,
        target: {
          ...targetRest,
          host,
        },
        allowDownload: item.allowDownload !== false,
        accessCode: typeof item.accessCode === 'string' && item.accessCode.trim() ? item.accessCode.trim() : undefined,
        lanAccessible: item.lanAccessible !== false,
        createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
        expiresAtMs: typeof item.expiresAtMs === 'number' ? item.expiresAtMs : undefined,
        views: typeof item.views === 'number' && Number.isFinite(item.views) ? item.views : 0,
        downloads: typeof item.downloads === 'number' && Number.isFinite(item.downloads) ? item.downloads : 0,
        lastAccessedAt: typeof item.lastAccessedAt === 'string' ? item.lastAccessedAt : undefined,
      }
      this.shares.set(record.token, record)
      this.tokenByTargetKey.set(record.target.targetKey, record.token)
    }

    if (this.shares.size > 0) {
      const needLan = Array.from(this.shares.values()).some((s) => s.lanAccessible)
      const prevPreferred = this.preferredPort
      await this.ensureServer(needLan)
      if (this.port !== prevPreferred) {
        changed = true
      }
    }

    if (changed) {
      this.persistStateSync()
    }
    return this.shares.size
  }

  private signAuthCookie(token: string, accessCode: string): string {
    return createHmac('sha256', this.cookieSecret).update(`${token}:${accessCode}`).digest('base64url')
  }

  private isAuthorized(record: ActiveShareRecord, req: IncomingMessage): boolean {
    if (!record.accessCode) return true
    const cookies = parseCookies(req.headers.cookie)
    const cookieVal = cookies[`botchat_share_${record.token}`]
    if (!cookieVal) return false
    const expected = this.signAuthCookie(record.token, record.accessCode)
    return safeEqualString(cookieVal, expected)
  }

  private isExpired(record: ActiveShareRecord): boolean {
    return Boolean(record.expiresAtMs && Date.now() > record.expiresAtMs)
  }

  private cleanupExpired(): void {
    let removed = false
    for (const [token, rec] of this.shares) {
      if (this.isExpired(rec)) {
        this.shares.delete(token)
        if (this.tokenByTargetKey.get(rec.target.targetKey) === token) {
          this.tokenByTargetKey.delete(rec.target.targetKey)
        }
        removed = true
      }
    }
    if (removed) {
      this.persistStateSync()
      if (this.shares.size === 0) {
        void this.stopServer()
      }
    }
  }

  private async ensureServer(requireLan: boolean): Promise<void> {
    const desiredHost: '0.0.0.0' | '127.0.0.1' = requireLan ? '0.0.0.0' : '127.0.0.1'
    if (this.server && this.port > 0) {
      if (this.listenHost === '0.0.0.0' || this.listenHost === desiredHost) {
        return
      }
      // Upgrade from 127.0.0.1 to 0.0.0.0 so LAN shares become reachable.
      await this.stopServer()
    }

    const srv = http.createServer((req, res) => {
      void this.handleRequest(req, res)
    })

    if (this.preferredPort > 0) {
      try {
        await listenOnHost(srv, this.preferredPort, desiredHost)
      } catch {
        await listenOnHost(srv, 0, desiredHost)
      }
    } else {
      await listenOnHost(srv, 0, desiredHost)
    }

    const addr = srv.address()
    if (!addr || typeof addr === 'string') {
      srv.close()
      throw new Error('无法获取 Web 分享服务监听端口')
    }
    this.server = srv
    this.listenHost = desiredHost
    this.port = addr.port
    this.preferredPort = addr.port
  }

  private async stopServer(): Promise<void> {
    const srv = this.server
    this.server = null
    this.listenHost = null
    this.port = 0
    if (!srv) return
    await new Promise<void>((resolve) => {
      try {
        srv.close(() => resolve())
      } catch {
        resolve()
      }
    })
  }

  private toPublicInfo(record: ActiveShareRecord): ArtifactWebShareInfo {
    const baseLocal = `http://127.0.0.1:${this.port}/s/${record.token}`
    const lanIps = record.lanAccessible ? detectLanIpv4Addresses() : []
    const lanUrls = lanIps.map((ip) => `http://${ip}:${this.port}/s/${record.token}/`)
    const localUrl = `${baseLocal}/`
    const primaryBase = lanIps.length > 0 ? `http://${lanIps[0]}:${this.port}/s/${record.token}` : baseLocal
    const canZip = record.target.isBundle && record.target.host.kind === 'local' && Boolean(record.target.bundleDir)
    return {
      token: record.token,
      targetKey: record.target.targetKey,
      projectId: record.target.projectId,
      artifactId: record.target.artifactId,
      sourceId: record.target.sourceId,
      relPath: record.target.relPath,
      title: record.target.title,
      format: record.target.format,
      fileName: record.target.fileName,
      isBundle: record.target.isBundle,
      allowDownload: record.allowDownload,
      hasAccessCode: Boolean(record.accessCode),
      accessCode: record.accessCode,
      lanAccessible: record.lanAccessible,
      port: this.port,
      localUrl,
      lanUrls,
      primaryUrl: `${primaryBase}/`,
      ...(record.allowDownload ? { downloadUrl: `${primaryBase}/download` } : {}),
      ...(record.allowDownload && canZip ? { zipDownloadUrl: `${primaryBase}/download-zip` } : {}),
      createdAt: record.createdAt,
      expiresAt: record.expiresAtMs ? new Date(record.expiresAtMs).toISOString() : undefined,
      views: record.views,
      downloads: record.downloads,
      lastAccessedAt: record.lastAccessedAt,
    }
  }

  async createOrUpdateShare(
    target: ResolvedWebShareTarget,
    options: CreateWebShareRecordOptions,
  ): Promise<ArtifactWebShareInfo> {
    this.cleanupExpired()
    const cleanCode = options.accessCode?.trim() || undefined
    const expiresAtMs =
      options.expiresInMinutes && options.expiresInMinutes > 0
        ? Date.now() + options.expiresInMinutes * 60_000
        : undefined

    const existingToken = this.tokenByTargetKey.get(target.targetKey)
    const existing = existingToken ? this.shares.get(existingToken) : undefined

    const needLan = options.lanAccessible || Array.from(this.shares.values()).some((s) => s.lanAccessible)
    await this.ensureServer(needLan)

    if (existing) {
      existing.target = target
      existing.allowDownload = options.allowDownload
      existing.accessCode = cleanCode
      existing.lanAccessible = options.lanAccessible
      if (!options.preserveExpiry) {
        existing.expiresAtMs = expiresAtMs
      }
      this.persistStateSync()
      return this.toPublicInfo(existing)
    }

    const token = randomBytes(16).toString('base64url')
    const record: ActiveShareRecord = {
      token,
      target,
      allowDownload: options.allowDownload,
      accessCode: cleanCode,
      lanAccessible: options.lanAccessible,
      createdAt: new Date().toISOString(),
      expiresAtMs,
      views: 0,
      downloads: 0,
    }
    this.shares.set(token, record)
    this.tokenByTargetKey.set(target.targetKey, token)
    this.persistStateSync()
    return this.toPublicInfo(record)
  }

  listShares(projectId?: string): ArtifactWebShareInfo[] {
    this.cleanupExpired()
    if (!this.isRunning()) return []
    const items = Array.from(this.shares.values())
      .filter((r) => !projectId || r.target.projectId === projectId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    return items.map((r) => this.toPublicInfo(r))
  }

  async revokeShare(token: string): Promise<boolean> {
    const existing = this.shares.get(token)
    if (!existing) return false
    this.shares.delete(token)
    if (this.tokenByTargetKey.get(existing.target.targetKey) === token) {
      this.tokenByTargetKey.delete(existing.target.targetKey)
    }
    this.persistStateSync()
    if (this.shares.size === 0) {
      await this.stopServer()
    }
    return true
  }

  async revokeByTargetKey(targetKey: string): Promise<boolean> {
    const token = this.tokenByTargetKey.get(targetKey)
    if (!token) return false
    return this.revokeShare(token)
  }

  async stopAll(): Promise<void> {
    this.shares.clear()
    this.tokenByTargetKey.clear()
    this.persistStateSync()
    await this.stopServer()
  }

  dispose(): void {
    if (this.statsDirty) {
      this.persistStateSync()
    } else if (this.statsSaveTimer) {
      clearTimeout(this.statsSaveTimer)
      this.statsSaveTimer = null
    }
    this.shares.clear()
    this.tokenByTargetKey.clear()
    if (this.server) {
      try {
        this.server.close()
      } catch {
        // ignore shutdown errors
      }
      this.server = null
      this.listenHost = null
      this.port = 0
    }
  }

  private async readTargetFile(
    host: HostConfig,
    rootDir: string,
    relPosix: string,
  ): Promise<{ data: Buffer; resolvedPath: string; fileName: string; ext: string }> {
    if (/[\0\\]/.test(relPosix)) {
      throw Object.assign(new Error('文件路径无效'), { statusCode: 400 })
    }
    const isRemote = host.kind === 'remote'
    const paths = isRemote ? path.posix : path
    const normalizedRoot = isRemote ? await this.sshPool.realpath(host.id, rootDir) : await fs.realpath(rootDir)
    const candidate = paths.resolve(normalizedRoot, ...relPosix.split('/').filter(Boolean))
    if (!within(normalizedRoot, candidate, paths)) {
      throw Object.assign(new Error('文件超出分享目录范围'), { statusCode: 403 })
    }
    const resolved = isRemote ? await this.sshPool.realpath(host.id, candidate) : await fs.realpath(candidate)
    if (!within(normalizedRoot, resolved, paths)) {
      throw Object.assign(new Error('文件超出分享目录范围'), { statusCode: 403 })
    }

    let data: Buffer
    if (isRemote) {
      if (!this.sshPool.isConnected(host.id)) {
        throw Object.assign(new Error(`远程主机「${host.name}」未连接`), { statusCode: 503 })
      }
      data = await this.sshPool.readFile(host.id, resolved, MAX_RESOURCE_BYTES)
    } else {
      const handle = await fs.open(resolved, 'r')
      try {
        const stat = await handle.stat()
        if (!stat.isFile()) {
          throw Object.assign(new Error('目标不是普通文件'), { statusCode: 400 })
        }
        if (stat.size > MAX_RESOURCE_BYTES) {
          throw Object.assign(new Error('文件超过 32 MB，暂不支持在线预览/下载'), { statusCode: 413 })
        }
        data = await fs.readFile(resolved)
      } finally {
        await handle.close()
      }
    }
    const fileName = paths.basename(resolved)
    const ext = paths.extname(resolved).toLowerCase()
    return { data, resolvedPath: resolved, fileName, ext }
  }

  private sendHtml(res: ServerResponse, status: number, html: string, headOnly = false): void {
    const buf = Buffer.from(html, 'utf-8')
    res.writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': String(buf.length),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    res.end(headOnly ? undefined : buf)
  }

  private sendText(res: ServerResponse, status: number, text: string, headOnly = false): void {
    const buf = Buffer.from(text, 'utf-8')
    res.writeHead(status, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': String(buf.length),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    res.end(headOnly ? undefined : buf)
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const method = (req.method || 'GET').toUpperCase()
      const parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${this.port || 80}`)
      const pathname = parsedUrl.pathname

      const match = pathname.match(/^\/s\/([A-Za-z0-9_-]+)(\/.*)?$/)
      if (!match) {
        this.sendHtml(res, 404, renderStatusPage('未找到', '分享链接不存在', '请确认链接是否完整，或联系分享者重新生成。'), method === 'HEAD')
        return
      }

      const token = match[1]
      const rest = match[2] || ''
      const record = this.shares.get(token)
      if (!record) {
        this.sendHtml(res, 404, renderStatusPage('链接已失效', '该分享已停止或不存在', '分享者已关闭此链接，或该分享已过期失效。'), method === 'HEAD')
        return
      }

      if (this.isExpired(record)) {
        await this.revokeShare(token)
        this.sendHtml(res, 410, renderStatusPage('链接已过期', '该分享链接已过期', '请联系分享者延长有效期或重新分享。'), method === 'HEAD')
        return
      }

      // Handle passcode login submission
      if (rest === '/auth' && method === 'POST') {
        await this.handleAuthPost(record, req, res)
        return
      }

      if (method !== 'GET' && method !== 'HEAD') {
        this.sendText(res, 405, 'Method Not Allowed')
        return
      }

      if (!this.isAuthorized(record, req)) {
        this.sendHtml(res, 401, renderPasscodeGatePage(record.token, record.target.title), method === 'HEAD')
        return
      }

      // Normalize /s/<token> -> /s/<token>/
      if (rest === '') {
        res.writeHead(302, { Location: `/s/${record.token}/` })
        res.end()
        return
      }

      if (rest === '/') {
        if (method === 'GET') {
          record.views += 1
          record.lastAccessedAt = new Date().toISOString()
          this.scheduleStatsPersist()
        }
        await this.handleViewerPage(record, res, method === 'HEAD')
        return
      }

      if (rest === '/download') {
        if (!record.allowDownload) {
          this.sendHtml(res, 403, renderStatusPage('禁止下载', '该分享未开启下载权限', '分享者仅允许在线查看此产物。'), method === 'HEAD')
          return
        }
        const file = await this.readTargetFile(record.target.host, record.target.rootDir, record.target.entryRelPath)
        if (method === 'GET') {
          record.downloads += 1
          record.lastAccessedAt = new Date().toISOString()
          this.scheduleStatsPersist()
        }
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[file.ext] || 'application/octet-stream',
          'Content-Length': String(file.data.length),
          'Content-Disposition': encodeContentDisposition(record.target.fileName || file.fileName, 'attachment'),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        })
        res.end(method === 'HEAD' ? undefined : file.data)
        return
      }

      if (rest === '/download-zip') {
        if (!record.allowDownload) {
          this.sendHtml(res, 403, renderStatusPage('禁止下载', '该分享未开启下载权限', '分享者仅允许在线查看此产物。'), method === 'HEAD')
          return
        }
        if (!record.target.isBundle || record.target.host.kind !== 'local' || !record.target.bundleDir) {
          this.sendText(res, 404, '当前产物不支持 ZIP 打包下载', method === 'HEAD')
          return
        }
        const files = await collectLocalDirFilesForZip(record.target.bundleDir)
        const zipBuf = buildStoreZip(files)
        if (method === 'GET') {
          record.downloads += 1
          record.lastAccessedAt = new Date().toISOString()
          this.scheduleStatsPersist()
        }
        const zipName = `${record.target.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 64) || 'artifact'}.zip`
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Length': String(zipBuf.length),
          'Content-Disposition': encodeContentDisposition(zipName, 'attachment'),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        })
        res.end(method === 'HEAD' ? undefined : zipBuf)
        return
      }

      if (rest.startsWith('/raw/')) {
        const rawRel = decodeURIComponent(rest.slice('/raw/'.length))
        if (!rawRel) {
          this.sendText(res, 400, '缺少文件路径', method === 'HEAD')
          return
        }
        const file = await this.readTargetFile(record.target.host, record.target.rootDir, rawRel)
        const isPdf = file.ext === '.pdf'
        const range = method === 'GET' ? req.headers.range : undefined
        const total = file.data.length
        let payload = file.data
        let status = 200
        const headers: Record<string, string> = {
          'Content-Type': MIME_TYPES[file.ext] || 'application/octet-stream',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        }
        if (isPdf) {
          headers['Content-Disposition'] = encodeContentDisposition(file.fileName, 'inline')
          headers['Accept-Ranges'] = 'bytes'
        }
        if (range && isPdf) {
          const m = range.match(/^bytes=(\d*)-(\d*)$/)
          if (m && (m[1] || m[2])) {
            const start = m[1] ? Number(m[1]) : Math.max(0, total - Number(m[2]))
            const end = m[1] && m[2] ? Math.min(Number(m[2]), total - 1) : total - 1
            if (start >= total || start > end || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
              res.writeHead(416, { 'Content-Range': `bytes */${total}` })
              res.end()
              return
            }
            payload = file.data.subarray(start, end + 1)
            status = 206
            headers['Content-Range'] = `bytes ${start}-${end}/${total}`
          }
        }
        headers['Content-Length'] = String(payload.length)
        res.writeHead(status, headers)
        res.end(method === 'HEAD' ? undefined : payload)
        return
      }

      this.sendHtml(res, 404, renderStatusPage('未找到', '页面不存在', '请返回分享首页查看产物。'), method === 'HEAD')
    } catch (error) {
      const errObj = error as { statusCode?: number; code?: string | number; message?: string }
      const status =
        typeof errObj?.statusCode === 'number'
          ? errObj.statusCode
          : errObj?.code === 'ENOENT' || errObj?.code === 2
            ? 404
            : errObj?.code === 'EACCES' || errObj?.code === 3
              ? 403
              : 500
      const msg =
        status === 404
          ? '目标文件不存在或已被移动'
          : status === 403
            ? '没有权限访问此文件'
            : error instanceof Error
              ? error.message
              : String(error)
      this.sendHtml(res, status, renderStatusPage('无法访问', `无法加载产物 (${status})`, msg))
    }
  }

  private async handleAuthPost(record: ActiveShareRecord, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = []
    let total = 0
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += buf.length
      if (total > MAX_AUTH_BODY_BYTES) {
        this.sendText(res, 413, 'Payload Too Large')
        return
      }
      chunks.push(buf)
    }
    const rawBody = Buffer.concat(chunks).toString('utf-8')
    let submitted = ''
    const ct = (req.headers['content-type'] || '').toLowerCase()
    if (ct.includes('application/json')) {
      try {
        const parsed = JSON.parse(rawBody) as { code?: unknown }
        submitted = typeof parsed.code === 'string' ? parsed.code.trim() : ''
      } catch {
        submitted = ''
      }
    } else {
      const params = new URLSearchParams(rawBody)
      submitted = (params.get('code') || '').trim()
    }

    if (!record.accessCode || safeEqualString(submitted, record.accessCode)) {
      const sig = record.accessCode ? this.signAuthCookie(record.token, record.accessCode) : ''
      res.writeHead(303, {
        Location: `/s/${record.token}/`,
        ...(sig
          ? {
              'Set-Cookie': `botchat_share_${record.token}=${sig}; HttpOnly; SameSite=Lax; Path=/s/${record.token}`,
            }
          : {}),
      })
      res.end()
      return
    }

    this.sendHtml(res, 401, renderPasscodeGatePage(record.token, record.target.title, '提取码不正确，请重试'))
  }

  private async handleViewerPage(record: ActiveShareRecord, res: ServerResponse, headOnly: boolean): Promise<void> {
    const { target } = record
    const file = await this.readTargetFile(target.host, target.rootDir, target.entryRelPath)
    const rawEntryUrl = `/s/${record.token}/raw/${encodeUrlPath(target.entryRelPath)}`
    const downloadBtn = record.allowDownload
      ? `<a class="btn btn-primary" href="/s/${record.token}/download">下载文件</a>`
      : ''
    const canZip = target.isBundle && target.host.kind === 'local' && Boolean(target.bundleDir)
    const zipBtn =
      record.allowDownload && canZip
        ? `<a class="btn" href="/s/${record.token}/download-zip">打包下载 (.zip)</a>`
        : ''
    const metaLine = `${target.fileName} · ${formatBytes(file.data.length)}`
    const badgeMap: Record<ArtifactFormat, string> = {
      html: target.isBundle ? 'HTML 原型套件' : 'HTML',
      markdown: 'Markdown',
      pdf: 'PDF',
      svg: 'SVG',
      code: '源码',
      file: '文件',
    }
    const badgeText = badgeMap[target.format] || '产物'

    // 1. HTML / Prototype Bundle
    if (target.format === 'html' || file.ext === '.html' || file.ext === '.htm') {
      const subPages = target.subPages ?? []
      const subPageOptions =
        subPages.length > 0
          ? `<select id="subpage-select" class="subpage-select" aria-label="切换页面">
              <option value="${escapeHtml(rawEntryUrl)}">${escapeHtml(target.title)} (${escapeHtml(target.fileName)})</option>
              ${subPages
                .map((sp) => {
                  const spUrl = `/s/${record.token}/raw/${encodeUrlPath(sp.relPath)}`
                  return `<option value="${escapeHtml(spUrl)}">${escapeHtml(sp.title)} (${escapeHtml(sp.fileName)})</option>`
                })
                .join('')}
            </select>`
          : ''

      const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(target.title)} - BotChat 分享</title>
<style>${BASE_PAGE_STYLES}</style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-left">
      <div class="brand-dot">B</div>
      <div class="title-wrap">
        <div class="title-row">
          <h1 title="${escapeHtml(target.title)}">${escapeHtml(target.title)}</h1>
          <span class="badge">${escapeHtml(badgeText)}</span>
        </div>
        <div class="meta">${escapeHtml(metaLine)}</div>
      </div>
    </div>
    <div class="topbar-actions">
      ${subPageOptions}
      <a id="open-raw-link" class="btn" href="${escapeHtml(rawEntryUrl)}" target="_blank" rel="noopener noreferrer">全屏打开</a>
      ${zipBtn}
      ${downloadBtn}
    </div>
  </header>
  <main class="frame-shell">
    <iframe id="preview-frame" src="${escapeHtml(rawEntryUrl)}" title="${escapeHtml(target.title)}"></iframe>
  </main>
  <script>
    (function(){
      var sel = document.getElementById('subpage-select');
      var frame = document.getElementById('preview-frame');
      var rawLink = document.getElementById('open-raw-link');
      if (sel && frame) {
        sel.addEventListener('change', function(){
          frame.src = sel.value;
          if (rawLink) rawLink.href = sel.value;
        });
      }
    })();
  </script>
</body>
</html>`
      this.sendHtml(res, 200, html, headOnly)
      return
    }

    // 2. PDF
    if (target.format === 'pdf' || file.ext === '.pdf') {
      const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(target.title)} - BotChat 分享</title>
<style>${BASE_PAGE_STYLES}</style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-left">
      <div class="brand-dot">B</div>
      <div class="title-wrap">
        <div class="title-row">
          <h1>${escapeHtml(target.title)}</h1>
          <span class="badge">PDF</span>
        </div>
        <div class="meta">${escapeHtml(metaLine)}</div>
      </div>
    </div>
    <div class="topbar-actions">
      <a class="btn" href="${escapeHtml(rawEntryUrl)}" target="_blank" rel="noopener noreferrer">新窗口打开</a>
      ${downloadBtn}
    </div>
  </header>
  <main class="frame-shell">
    <iframe src="${escapeHtml(rawEntryUrl)}" title="${escapeHtml(target.title)}"></iframe>
  </main>
</body>
</html>`
      this.sendHtml(res, 200, html, headOnly)
      return
    }

    // 3. Markdown
    if (target.format === 'markdown' || file.ext === '.md' || file.ext === '.markdown') {
      const rawText = file.data.toString('utf-8')
      const entryDir = path.posix.dirname(target.entryRelPath)
      const resolveRelativeAsset = (rel: string): string => {
        const cleaned = rel.replace(/\\/g, '/')
        const joined =
          cleaned.startsWith('/')
            ? cleaned.slice(1)
            : entryDir && entryDir !== '.'
              ? path.posix.normalize(`${entryDir}/${cleaned}`)
              : path.posix.normalize(cleaned)
        if (joined.startsWith('..')) return rel
        return `/s/${record.token}/raw/${encodeUrlPath(joined)}`
      }
      const renderedHtml = renderMarkdownToHtml(rawText, resolveRelativeAsset)
      const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(target.title)} - BotChat 分享</title>
<style>${BASE_PAGE_STYLES}</style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-left">
      <div class="brand-dot">B</div>
      <div class="title-wrap">
        <div class="title-row">
          <h1>${escapeHtml(target.title)}</h1>
          <span class="badge">Markdown</span>
        </div>
        <div class="meta">${escapeHtml(metaLine)}</div>
      </div>
    </div>
    <div class="topbar-actions">
      <div class="seg" role="group">
        <button type="button" id="btn-preview" class="active">预览</button>
        <button type="button" id="btn-source">源码</button>
      </div>
      <button type="button" id="btn-copy" class="btn">复制文本</button>
      ${downloadBtn}
    </div>
  </header>
  <main class="doc-shell">
    <article class="doc-card">
      <div id="view-preview" class="markdown-body">${renderedHtml}</div>
      <pre id="view-source" class="source-pre wrap hidden">${escapeHtml(rawText)}</pre>
    </article>
  </main>
  <script>
    (function(){
      var bp = document.getElementById('btn-preview');
      var bs = document.getElementById('btn-source');
      var vp = document.getElementById('view-preview');
      var vs = document.getElementById('view-source');
      var bc = document.getElementById('btn-copy');
      if (bp && bs && vp && vs) {
        bp.onclick = function(){ bp.classList.add('active'); bs.classList.remove('active'); vp.classList.remove('hidden'); vs.classList.add('hidden'); };
        bs.onclick = function(){ bs.classList.add('active'); bp.classList.remove('active'); vs.classList.remove('hidden'); vp.classList.add('hidden'); };
      }
      if (bc && vs) {
        bc.onclick = function(){
          navigator.clipboard && navigator.clipboard.writeText(vs.textContent || '').then(function(){
            bc.textContent = '已复制';
            setTimeout(function(){ bc.textContent = '复制文本'; }, 1600);
          });
        };
      }
    })();
  </script>
</body>
</html>`
      this.sendHtml(res, 200, html, headOnly)
      return
    }

    // 4. SVG
    if (target.format === 'svg' || file.ext === '.svg') {
      const rawText = file.data.toString('utf-8')
      const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(target.title)} - BotChat 分享</title>
<style>${BASE_PAGE_STYLES}</style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-left">
      <div class="brand-dot">B</div>
      <div class="title-wrap">
        <div class="title-row">
          <h1>${escapeHtml(target.title)}</h1>
          <span class="badge">SVG</span>
        </div>
        <div class="meta">${escapeHtml(metaLine)}</div>
      </div>
    </div>
    <div class="topbar-actions">
      <div class="seg" role="group">
        <button type="button" id="btn-preview" class="active">图形</button>
        <button type="button" id="btn-source">源码</button>
      </div>
      <button type="button" id="btn-copy" class="btn">复制源码</button>
      ${downloadBtn}
    </div>
  </header>
  <main class="doc-shell">
    <div class="doc-card">
      <div id="view-preview" class="svg-stage">
        <img src="${escapeHtml(rawEntryUrl)}" alt="${escapeHtml(target.title)}" />
      </div>
      <pre id="view-source" class="source-pre wrap hidden">${escapeHtml(rawText)}</pre>
    </div>
  </main>
  <script>
    (function(){
      var bp = document.getElementById('btn-preview');
      var bs = document.getElementById('btn-source');
      var vp = document.getElementById('view-preview');
      var vs = document.getElementById('view-source');
      var bc = document.getElementById('btn-copy');
      if (bp && bs && vp && vs) {
        bp.onclick = function(){ bp.classList.add('active'); bs.classList.remove('active'); vp.classList.remove('hidden'); vs.classList.add('hidden'); };
        bs.onclick = function(){ bs.classList.add('active'); bp.classList.remove('active'); vs.classList.remove('hidden'); vp.classList.add('hidden'); };
      }
      if (bc && vs) {
        bc.onclick = function(){
          navigator.clipboard && navigator.clipboard.writeText(vs.textContent || '').then(function(){
            bc.textContent = '已复制';
            setTimeout(function(){ bc.textContent = '复制源码'; }, 1600);
          });
        };
      }
    })();
  </script>
</body>
</html>`
      this.sendHtml(res, 200, html, headOnly)
      return
    }

    // 5. Image
    const isImage = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif'].includes(file.ext)
    if (isImage) {
      const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(target.title)} - BotChat 分享</title>
<style>${BASE_PAGE_STYLES}</style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-left">
      <div class="brand-dot">B</div>
      <div class="title-wrap">
        <div class="title-row">
          <h1>${escapeHtml(target.title)}</h1>
          <span class="badge">图片</span>
        </div>
        <div class="meta">${escapeHtml(metaLine)}</div>
      </div>
    </div>
    <div class="topbar-actions">
      <a class="btn" href="${escapeHtml(rawEntryUrl)}" target="_blank" rel="noopener noreferrer">查看原图</a>
      ${downloadBtn}
    </div>
  </header>
  <main class="doc-shell">
    <div class="doc-card">
      <div class="svg-stage">
        <img src="${escapeHtml(rawEntryUrl)}" alt="${escapeHtml(target.title)}" />
      </div>
    </div>
  </main>
</body>
</html>`
      this.sendHtml(res, 200, html, headOnly)
      return
    }

    // 6. Code / Text vs Binary download card
    const mime = MIME_TYPES[file.ext] || ''
    const isTextLike =
      target.format === 'code' ||
      mime.startsWith('text/') ||
      mime.includes('json') ||
      mime.includes('xml') ||
      !file.data.subarray(0, 4096).includes(0)

    if (isTextLike) {
      const rawText = file.data.toString('utf-8')
      const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(target.title)} - BotChat 分享</title>
<style>${BASE_PAGE_STYLES}</style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-left">
      <div class="brand-dot">B</div>
      <div class="title-wrap">
        <div class="title-row">
          <h1>${escapeHtml(target.title)}</h1>
          <span class="badge">${escapeHtml(badgeText)}</span>
        </div>
        <div class="meta">${escapeHtml(metaLine)}</div>
      </div>
    </div>
    <div class="topbar-actions">
      <button type="button" id="btn-wrap" class="btn">自动换行</button>
      <button type="button" id="btn-copy" class="btn">复制内容</button>
      ${downloadBtn}
    </div>
  </header>
  <main class="doc-shell">
    <div class="doc-card" style="padding:18px">
      <pre id="code-view" class="source-pre wrap">${escapeHtml(rawText)}</pre>
    </div>
  </main>
  <script>
    (function(){
      var pre = document.getElementById('code-view');
      var bw = document.getElementById('btn-wrap');
      var bc = document.getElementById('btn-copy');
      if (bw && pre) {
        bw.onclick = function(){ pre.classList.toggle('wrap'); };
      }
      if (bc && pre) {
        bc.onclick = function(){
          navigator.clipboard && navigator.clipboard.writeText(pre.textContent || '').then(function(){
            bc.textContent = '已复制';
            setTimeout(function(){ bc.textContent = '复制内容'; }, 1600);
          });
        };
      }
    })();
  </script>
</body>
</html>`
      this.sendHtml(res, 200, html, headOnly)
      return
    }

    const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(target.title)} - BotChat 分享</title>
<style>${BASE_PAGE_STYLES}</style>
</head>
<body>
  <div class="center-card">
    <div class="brand-dot" style="margin:0 auto">B</div>
    <h2>${escapeHtml(target.title)}</h2>
    <p>${escapeHtml(metaLine)}</p>
    ${record.allowDownload ? `<a class="btn btn-primary" style="justify-content:center;height:38px" href="/s/${record.token}/download">下载文件</a>` : '<p>该分享未开启下载权限</p>'}
  </div>
</body>
</html>`
    this.sendHtml(res, 200, html, headOnly)
  }
}
