import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { HTML_PREVIEW_SCHEME } from '../../shared/html-preview'
import type { HostConfig } from '../../shared/types'
import type { SshPool } from './ssh-pool'

const MAX_RESOURCE_BYTES = 16 * 1024 * 1024
const mimeTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.avif': 'image/avif',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm', '.pdf': 'application/pdf',
}

interface PreviewRoot { host: HostConfig; root: string }

function within(root: string, target: string, paths: typeof path.posix): boolean {
  const relative = paths.relative(root, target)
  return relative === '' || (!relative.startsWith(`..${paths.sep}`) && relative !== '..' && !paths.isAbsolute(relative))
}

/** Serves files only inside an explicitly opened preview's project/directory. */
export class HtmlPreviewService {
  private roots = new Map<string, PreviewRoot>()

  constructor(private sshPool: SshPool) {}

  async open(host: HostConfig, absolutePath: string, projectRoot?: string): Promise<string> {
    const paths = host.kind === 'remote' ? path.posix : path
    const home = host.kind === 'remote' ? await this.sshPool.resolveRemoteHome(host.id) : os.homedir()
    const expandedRoot = projectRoot === '~' ? home
      : projectRoot?.startsWith('~/') ? paths.join(home, projectRoot.slice(2)) : projectRoot
    const candidate = expandedRoot && paths.isAbsolute(expandedRoot) && within(expandedRoot, absolutePath, paths)
      ? expandedRoot : paths.dirname(absolutePath)
    const realpath = (value: string) => host.kind === 'remote'
      ? this.sshPool.realpath(host.id, value) : fs.realpath(value)
    let root = await realpath(candidate)
    const file = await realpath(absolutePath)
    if (!within(root, file, paths)) root = paths.dirname(file)
    let token = [...this.roots].find(([, entry]) => entry.host.id === host.id && entry.root === root)?.[0]
    if (!token) {
      token = randomUUID()
      this.roots.set(token, { host, root })
    }
    const relative = paths.relative(root, file).split(paths.sep).map(encodeURIComponent).join('/')
    return `${HTML_PREVIEW_SCHEME}://${token}/${relative}`
  }

  async handle(request: { url: string; method: string; headers?: { get(name: string): string | null } }): Promise<Response> {
    try {
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('不支持此请求', { status: 405 })
      const url = new URL(request.url)
      const entry = url.protocol === `${HTML_PREVIEW_SCHEME}:` ? this.roots.get(url.hostname) : undefined
      if (!entry) return new Response('文件预览已失效，请重新点击聊天中的链接', { status: 404 })
      const relative = decodeURIComponent(url.pathname).slice(1)
      if (/[\0\\]/.test(relative)) return new Response('文件路径无效', { status: 400 })
      const paths = entry.host.kind === 'remote' ? path.posix : path
      const target = paths.resolve(entry.root, relative)
      if (!within(entry.root, target, paths)) return new Response('文件超出预览目录', { status: 403 })
      const resolved = entry.host.kind === 'remote'
        ? await this.sshPool.realpath(entry.host.id, target) : await fs.realpath(target)
      if (!within(entry.root, resolved, paths)) return new Response('文件超出预览目录', { status: 403 })
      let data: Buffer
      if (entry.host.kind === 'remote') {
        data = await this.sshPool.readFile(entry.host.id, resolved, MAX_RESOURCE_BYTES)
      } else {
        const file = await fs.open(resolved, 'r')
        try {
          const stat = await file.stat()
          if (!stat.isFile()) return new Response('目标不是普通文件', { status: 400 })
          if (stat.size > MAX_RESOURCE_BYTES) return new Response('文件超过 16 MB，暂不支持预览', { status: 413 })
          data = Buffer.alloc(MAX_RESOURCE_BYTES + 1)
          let total = 0
          while (total < data.length) {
            const { bytesRead } = await file.read(data, total, data.length - total)
            if (!bytesRead) break
            total += bytesRead
          }
          if (total > MAX_RESOURCE_BYTES) return new Response('文件超过 16 MB，暂不支持预览', { status: 413 })
          data = data.subarray(0, total)
        } finally { await file.close() }
      }
      const pdf = paths.extname(resolved).toLowerCase() === '.pdf'
      const range = request.method === 'GET' ? request.headers?.get('range') : null
      const total = data.length
      let start = 0
      let end = total - 1
      if (range && pdf) {
        const match = range.match(/^bytes=(\d*)-(\d*)$/)
        if (match && (match[1] || match[2])) {
          start = match[1] ? Number(match[1]) : Math.max(0, total - Number(match[2]))
          end = match[1] && match[2] ? Math.min(Number(match[2]), total - 1) : total - 1
        } else start = total
        if (start >= total || start > end || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
          return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${total}` } })
        }
        data = data.subarray(start, end + 1)
      }
      return new Response(request.method === 'HEAD' ? null : new Uint8Array(data), {
        status: range && pdf ? 206 : 200,
        headers: {
          'Content-Type': mimeTypes[paths.extname(resolved).toLowerCase()] || 'application/octet-stream',
          'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
          'Content-Length': String(data.length),
          ...(pdf ? { 'Content-Disposition': 'inline', 'Accept-Ranges': 'bytes' } : {}),
          ...(range && pdf ? { 'Content-Range': `bytes ${start}-${end}/${total}` } : {}),
        },
      })
    } catch (error) {
      const code = (error as { code?: string | number })?.code
      const status = code === 'ENOENT' || code === 2 ? 404 : code === 'EACCES' || code === 3 ? 403 : 500
      const message = status === 404 ? '文件不存在，请确认路径是否正确' : status === 403 ? '没有权限读取此文件'
        : error instanceof Error ? error.message : String(error)
      return new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
    }
  }
}
