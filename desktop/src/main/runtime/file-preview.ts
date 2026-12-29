import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { parseFileLink } from '../../shared/file-links'
import { imageMimeType } from '../../shared/image-preview'
import type { FilePreviewInput, FilePreviewResult } from '../../shared/ipc'
import type { HostConfig } from '../../shared/types'
import type { SshPool } from './ssh-pool'

export const MAX_PREVIEW_BYTES = 2 * 1024 * 1024
export const MAX_IMAGE_PREVIEW_BYTES = 16 * 1024 * 1024

export async function resolveFilePreviewTarget(
  input: FilePreviewInput,
  projectRoot: string | undefined,
  host: HostConfig,
  sshPool: SshPool,
): Promise<{ absolutePath: string; remote: boolean; line?: number; column?: number }> {
  if (typeof input.href !== 'string' || (input.basePath !== undefined && typeof input.basePath !== 'string')) {
    throw new Error('文件链接无效')
  }
  const target = parseFileLink(input.href)
  const remote = host.kind === 'remote'
  const paths = remote ? path.posix : path
  const home = remote ? await sshPool.resolveRemoteHome(host.id) : os.homedir()
  const expandHome = (value: string) =>
    value === '~' ? home : /^~[\\/]/.test(value) ? paths.join(home, value.slice(2)) : value
  if (remote && /^[a-z]:[\\/]/i.test(target.path)) throw new Error('远程主机不支持 Windows 文件路径')
  const root = expandHome(projectRoot?.trim() || '~')
  if (!paths.isAbsolute(root)) throw new Error('项目目录必须为绝对路径')
  if (input.basePath && !paths.isAbsolute(input.basePath)) throw new Error('文档基准路径无效')
  const base = input.basePath ? paths.dirname(input.basePath) : root
  const absolutePath = paths.resolve(base, expandHome(target.path))
  return { absolutePath, remote, line: target.line, column: target.column }
}

function formatFileAccessError(error: unknown): string {
  const code = (error as { code?: string | number } | null)?.code
  if (code === 'ENOENT' || code === 2) return '文件不存在，请确认路径是否正确'
  if (code === 'EACCES' || code === 3) return '没有权限读取此文件'
  return error instanceof Error ? error.message : String(error)
}

export async function downloadPreviewFile(
  absolutePath: string,
  remote: boolean,
  host: HostConfig,
  sshPool: SshPool,
  destPath: string,
): Promise<{ ok: true; savedPath: string } | { ok: false; error: string }> {
  try {
    if (remote) {
      await sshPool.downloadFile(host.id, absolutePath, destPath)
    } else {
      const stat = await fs.stat(absolutePath)
      if (!stat.isFile()) throw new Error('目标不是普通文件')
      if (path.resolve(absolutePath) !== path.resolve(destPath)) {
        await fs.copyFile(absolutePath, destPath)
      }
    }
    return { ok: true, savedPath: destPath }
  } catch (error) {
    return { ok: false, error: formatFileAccessError(error) }
  }
}

export async function readFilePreview(
  input: FilePreviewInput,
  projectRoot: string | undefined,
  host: HostConfig,
  sshPool: SshPool,
): Promise<FilePreviewResult> {
  try {
    const { absolutePath, remote, line, column } = await resolveFilePreviewTarget(
      input,
      projectRoot,
      host,
      sshPool,
    )
    const imageType = imageMimeType(absolutePath)
    const isPdf = /\.pdf$/i.test(absolutePath)
    const maxBytes = imageType || isPdf ? MAX_IMAGE_PREVIEW_BYTES : MAX_PREVIEW_BYTES
    const sizeError = `文件超过 ${maxBytes / (1024 * 1024)} MB，暂不支持预览`
    let buffer: Buffer
    if (remote) {
      buffer = await sshPool.readFile(host.id, absolutePath, maxBytes)
    } else {
      const file = await fs.open(absolutePath, 'r')
      try {
        const stat = await file.stat()
        if (!stat.isFile()) throw new Error('目标不是普通文件')
        if (stat.size > maxBytes) throw new Error(sizeError)
        const data = Buffer.alloc(maxBytes + 1)
        let total = 0
        while (total < data.length) {
          const { bytesRead } = await file.read(data, total, data.length - total)
          if (!bytesRead) break
          total += bytesRead
        }
        if (total > maxBytes) throw new Error(sizeError)
        buffer = data.subarray(0, total)
      } finally {
        await file.close()
      }
    }
    if (imageType) {
      let content = ''
      if (imageType === 'image/svg+xml') {
        try {
          const decoded = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
          if (!decoded.includes('\0')) content = decoded
        } catch {
          // Keep empty content if SVG is not valid UTF-8; imageDataUrl still renders.
        }
      }
      return {
        ok: true,
        path: absolutePath,
        content,
        markdown: false,
        line: imageType === 'image/svg+xml' ? line : undefined,
        column: imageType === 'image/svg+xml' ? column : undefined,
        imageDataUrl: `data:${imageType};base64,${buffer.toString('base64')}`,
      }
    }
    if (isPdf) {
      if (!buffer.subarray(0, 1024).includes('%PDF-')) throw new Error('文件不是有效的 PDF')
      return { ok: true, path: absolutePath, content: '', markdown: false }
    }
    let content: string
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
      if (content.includes('\0')) throw new Error('binary')
    } catch {
      throw new Error('该文件不是 UTF-8 文本，暂不支持预览')
    }
    return {
      ok: true,
      path: absolutePath,
      content,
      markdown: /\.(md|markdown|mdown)$/i.test(absolutePath),
      line,
      column,
    }
  } catch (error) {
    return { ok: false, error: formatFileAccessError(error) }
  }
}
