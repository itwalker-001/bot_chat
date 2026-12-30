import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  deriveSourceNameFromGitUrl,
  type AddGitArtifactSourceInput,
  type AddLinkedArtifactSourceInput,
  type ArtifactBranchesResult,
  type ArtifactItemActionResult,
  type ArtifactSourceActionResult,
  type ArtifactWebShareActionResult,
  type ArtifactWebShareInfo,
  type CreateArtifactFromFileInput,
  type CreateArtifactFromMessageInput,
  type CreateArtifactWebShareInput,
  type ImportArtifactFilesInput,
  type ListScopedArtifactsInput,
  type OpenArtifactPreviewInput,
  type OpenArtifactPreviewResult,
  type OpenSingleArtifactPreviewInput,
  type PrepareArtifactAttachmentInput,
  type PrepareArtifactAttachmentResult,
  type ProjectArtifactEntry,
  type ProjectArtifactEntryKind,
  type ProjectArtifactSource,
  type ProjectArtifactSourceWithEntries,
  type ProjectArtifactSubPage,
  type RenameArtifactItemInput,
  type UpdateArtifactShareInput,
} from '../../shared/project-artifacts'
import type { ArtifactFormat, ArtifactRef, ArtifactShareScope, HostConfig, MessageAttachment } from '../../shared/types'
import type { BotFileStore } from '../storage/file-store'
import type { HostStore } from '../storage/host-store'
import { ArtifactWebShareService, type ResolvedWebShareTarget } from './artifact-web-share'
import { downloadPreviewFile, resolveFilePreviewTarget } from './file-preview'
import type { HtmlPreviewService } from './html-preview'
import { expandTilde, resolveLoginShellPath } from './path-resolver'
import type { SshPool } from './ssh-pool'

const MAX_SCAN_DEPTH = 6
const MAX_SCAN_ENTRIES = 300
const TITLE_SNIPPET_BYTES = 8192
const GIT_CLONE_TIMEOUT_MS = 120_000
const GIT_OP_TIMEOUT_MS = 45_000

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  '.nuxt',
  '.vite',
  '.cache',
  '__pycache__',
  '.idea',
  '.vscode',
  '.svn',
  'venv',
  '.venv',
])

const KIND_ORDER: Record<ProjectArtifactEntryKind, number> = {
  'html-bundle': 0,
  'html-file': 1,
  markdown: 2,
  pdf: 3,
}

function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`
}

function within(root: string, target: string, paths: typeof path.posix | typeof path = path): boolean {
  const rel = paths.relative(root, target)
  return rel === '' || (!rel.startsWith(`..${paths.sep}`) && rel !== '..' && !paths.isAbsolute(rel))
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ''
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ''
    })
}

export function extractHtmlTitle(snippet: string): string {
  const match = snippet.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  if (!match) return ''
  const cleaned = decodeHtmlEntities(match[1]).replace(/\s+/g, ' ').trim()
  if (!cleaned || /^(document|index|untitled|home)$/i.test(cleaned)) return ''
  return cleaned.slice(0, 120)
}

export function extractMarkdownTitle(snippet: string): string {
  const match = snippet.match(/^\s*#\s+(.+)$/m)
  if (!match) return ''
  return match[1]
    .replace(/\s+#+\s*$/, '')
    .replace(/[`*_~]/g, '')
    .trim()
    .slice(0, 120)
}

async function readHeadUtf8(filePath: string, maxBytes = TITLE_SNIPPET_BYTES): Promise<string> {
  const handle = await fs.open(filePath, 'r')
  try {
    const buf = Buffer.alloc(maxBytes)
    const { bytesRead } = await handle.read(buf, 0, maxBytes, 0)
    return buf.subarray(0, bytesRead).toString('utf-8')
  } finally {
    await handle.close()
  }
}

function fallbackTitleForFile(relPath: string, isBundleIndex: boolean): string {
  const segments = relPath.split('/').filter(Boolean)
  const fileName = segments[segments.length - 1] ?? relPath
  if (isBundleIndex && segments.length >= 2) {
    return segments[segments.length - 2]
  }
  return fileName.replace(/\.(html?|md|markdown|pdf)$/i, '') || fileName
}

function entryGroup(relPath: string): string {
  const idx = relPath.indexOf('/')
  return idx > 0 ? relPath.slice(0, idx) : ''
}

function sortArtifactEntries(entries: ProjectArtifactEntry[]): ProjectArtifactEntry[] {
  return entries.sort((a, b) => {
    if (a.group !== b.group) {
      if (!a.group) return -1
      if (!b.group) return 1
      return a.group.localeCompare(b.group, 'zh-CN')
    }
    if (KIND_ORDER[a.kind] !== KIND_ORDER[b.kind]) {
      return KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
    }
    return a.title.localeCompare(b.title, 'zh-CN')
  })
}

export async function scanLocalArtifactDirectory(
  sourceId: string,
  rootDir: string,
): Promise<ProjectArtifactEntry[]> {
  const entries: ProjectArtifactEntry[] = []

  async function walk(currentDir: string, relDir: string, depth: number): Promise<void> {
    if (depth > MAX_SCAN_DEPTH || entries.length >= MAX_SCAN_ENTRIES) return
    let dirents: import('node:fs').Dirent[]
    try {
      dirents = await fs.readdir(currentDir, { withFileTypes: true })
    } catch {
      return
    }

    const htmlFiles: string[] = []
    const mdFiles: string[] = []
    const pdfFiles: string[] = []
    const subDirs: string[] = []

    for (const d of dirents) {
      const name = d.name
      if (!name || name.startsWith('.') || IGNORED_DIRS.has(name)) continue
      if (d.isDirectory()) {
        subDirs.push(name)
      } else if (d.isFile()) {
        const ext = path.extname(name).toLowerCase()
        if (ext === '.html' || ext === '.htm') htmlFiles.push(name)
        else if (ext === '.md' || ext === '.markdown') mdFiles.push(name)
        else if (ext === '.pdf') pdfFiles.push(name)
      }
    }

    const toRel = (name: string) => (relDir ? `${relDir}/${name}` : name)

    const indexName =
      htmlFiles.find((f) => f.toLowerCase() === 'index.html') ??
      htmlFiles.find((f) => f.toLowerCase() === 'index.htm')

    if (indexName && entries.length < MAX_SCAN_ENTRIES) {
      const indexRel = toRel(indexName)
      const indexAbs = path.join(currentDir, indexName)
      const [stat, snippet] = await Promise.all([
        fs.stat(indexAbs).catch(() => null),
        readHeadUtf8(indexAbs).catch(() => ''),
      ])
      const siblings = htmlFiles
        .filter((f) => f !== indexName)
        .sort((a, b) => a.localeCompare(b, 'zh-CN'))
      const subPages: ProjectArtifactSubPage[] = []
      for (const sib of siblings) {
        const sibRel = toRel(sib)
        const sibAbs = path.join(currentDir, sib)
        const sibSnippet = await readHeadUtf8(sibAbs).catch(() => '')
        subPages.push({
          title: extractHtmlTitle(sibSnippet) || fallbackTitleForFile(sibRel, false),
          relPath: sibRel,
          fileName: sib,
        })
      }
      entries.push({
        id: `${sourceId}:${indexRel}`,
        sourceId,
        kind: 'html-bundle',
        title: extractHtmlTitle(snippet) || fallbackTitleForFile(indexRel, true),
        relPath: indexRel,
        fileName: indexName,
        group: entryGroup(indexRel),
        absolutePath: indexAbs,
        sizeBytes: stat?.size,
        updatedAt: stat?.mtimeMs,
        ...(subPages.length > 0 ? { subPages } : {}),
      })
    } else {
      for (const name of htmlFiles) {
        if (entries.length >= MAX_SCAN_ENTRIES) break
        const rel = toRel(name)
        const abs = path.join(currentDir, name)
        const [stat, snippet] = await Promise.all([
          fs.stat(abs).catch(() => null),
          readHeadUtf8(abs).catch(() => ''),
        ])
        entries.push({
          id: `${sourceId}:${rel}`,
          sourceId,
          kind: 'html-file',
          title: extractHtmlTitle(snippet) || fallbackTitleForFile(rel, false),
          relPath: rel,
          fileName: name,
          group: entryGroup(rel),
          absolutePath: abs,
          sizeBytes: stat?.size,
          updatedAt: stat?.mtimeMs,
        })
      }
    }

    for (const name of mdFiles) {
      if (entries.length >= MAX_SCAN_ENTRIES) break
      const rel = toRel(name)
      const abs = path.join(currentDir, name)
      const [stat, snippet] = await Promise.all([
        fs.stat(abs).catch(() => null),
        readHeadUtf8(abs, 4096).catch(() => ''),
      ])
      entries.push({
        id: `${sourceId}:${rel}`,
        sourceId,
        kind: 'markdown',
        title: extractMarkdownTitle(snippet) || fallbackTitleForFile(rel, false),
        relPath: rel,
        fileName: name,
        group: entryGroup(rel),
        absolutePath: abs,
        sizeBytes: stat?.size,
        updatedAt: stat?.mtimeMs,
      })
    }

    for (const name of pdfFiles) {
      if (entries.length >= MAX_SCAN_ENTRIES) break
      const rel = toRel(name)
      const abs = path.join(currentDir, name)
      const stat = await fs.stat(abs).catch(() => null)
      entries.push({
        id: `${sourceId}:${rel}`,
        sourceId,
        kind: 'pdf',
        title: fallbackTitleForFile(rel, false),
        relPath: rel,
        fileName: name,
        group: entryGroup(rel),
        absolutePath: abs,
        sizeBytes: stat?.size,
        updatedAt: stat?.mtimeMs,
      })
    }

    subDirs.sort((a, b) => a.localeCompare(b, 'zh-CN'))
    for (const sub of subDirs) {
      if (entries.length >= MAX_SCAN_ENTRIES) break
      await walk(path.join(currentDir, sub), toRel(sub), depth + 1)
    }
  }

  await walk(rootDir, '', 0)
  return sortArtifactEntries(entries)
}

export function buildEntriesFromRelativePaths(
  sourceId: string,
  rootDir: string,
  relPaths: string[],
  isRemote: boolean,
): ProjectArtifactEntry[] {
  const paths = isRemote ? path.posix : path
  const byDir = new Map<string, { html: string[]; md: string[]; pdf: string[] }>()
  for (const raw of relPaths) {
    const clean = raw.replace(/^\.\//, '').replace(/\\/g, '/').trim()
    if (!clean || clean.includes('..')) continue
    const slashIdx = clean.lastIndexOf('/')
    const dir = slashIdx >= 0 ? clean.slice(0, slashIdx) : ''
    const fileName = slashIdx >= 0 ? clean.slice(slashIdx + 1) : clean
    const ext = path.posix.extname(fileName).toLowerCase()
    let bucket = byDir.get(dir)
    if (!bucket) {
      bucket = { html: [], md: [], pdf: [] }
      byDir.set(dir, bucket)
    }
    if (ext === '.html' || ext === '.htm') bucket.html.push(fileName)
    else if (ext === '.md' || ext === '.markdown') bucket.md.push(fileName)
    else if (ext === '.pdf') bucket.pdf.push(fileName)
  }

  const entries: ProjectArtifactEntry[] = []
  for (const [dir, bucket] of byDir) {
    const toRel = (name: string) => (dir ? `${dir}/${name}` : name)
    const indexName =
      bucket.html.find((f) => f.toLowerCase() === 'index.html') ??
      bucket.html.find((f) => f.toLowerCase() === 'index.htm')
    if (indexName) {
      const rel = toRel(indexName)
      const subPages = bucket.html
        .filter((f) => f !== indexName)
        .sort((a, b) => a.localeCompare(b, 'zh-CN'))
        .map((sib) => {
          const sibRel = toRel(sib)
          return {
            title: fallbackTitleForFile(sibRel, false),
            relPath: sibRel,
            fileName: sib,
          }
        })
      entries.push({
        id: `${sourceId}:${rel}`,
        sourceId,
        kind: 'html-bundle',
        title: fallbackTitleForFile(rel, true),
        relPath: rel,
        fileName: indexName,
        group: entryGroup(rel),
        absolutePath: paths.join(rootDir, ...rel.split('/')),
        ...(subPages.length > 0 ? { subPages } : {}),
      })
    } else {
      for (const name of bucket.html) {
        const rel = toRel(name)
        entries.push({
          id: `${sourceId}:${rel}`,
          sourceId,
          kind: 'html-file',
          title: fallbackTitleForFile(rel, false),
          relPath: rel,
          fileName: name,
          group: entryGroup(rel),
          absolutePath: paths.join(rootDir, ...rel.split('/')),
        })
      }
    }
    for (const name of bucket.md) {
      const rel = toRel(name)
      entries.push({
        id: `${sourceId}:${rel}`,
        sourceId,
        kind: 'markdown',
        title: fallbackTitleForFile(rel, false),
        relPath: rel,
        fileName: name,
        group: entryGroup(rel),
        absolutePath: paths.join(rootDir, ...rel.split('/')),
      })
    }
    for (const name of bucket.pdf) {
      const rel = toRel(name)
      entries.push({
        id: `${sourceId}:${rel}`,
        sourceId,
        kind: 'pdf',
        title: fallbackTitleForFile(rel, false),
        relPath: rel,
        fileName: name,
        group: entryGroup(rel),
        absolutePath: paths.join(rootDir, ...rel.split('/')),
      })
    }
  }
  return sortArtifactEntries(entries.slice(0, MAX_SCAN_ENTRIES))
}

function execLocalGit(
  args: string[],
  cwd: string,
  timeoutMs = GIT_OP_TIMEOUT_MS,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        env: {
          ...process.env,
          PATH: resolveLoginShellPath(),
          GIT_TERMINAL_PROMPT: '0',
        },
      },
      (err, stdout, stderr) => {
        if (err) {
          const errObj = err as { code?: unknown; killed?: boolean }
          if (errObj.code === 'ENOENT') {
            resolve({ code: 127, stdout: '', stderr: '未检测到 git 命令，请先在本机安装 Git。' })
            return
          }
          if (errObj.killed) {
            resolve({ code: 124, stdout: String(stdout ?? ''), stderr: 'Git 操作超时，请检查网络连接或仓库地址。' })
            return
          }
          const code = typeof errObj.code === 'number' ? errObj.code : 1
          resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr || err.message) })
          return
        }
        resolve({ code: 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
      },
    )
  })
}

function formatGitError(stderr: string, fallback: string): string {
  const clean = stderr.trim()
  if (!clean) return fallback
  if (/could not read Username|Authentication failed|401|403/i.test(clean)) {
    return `Git 认证失败：请先在本机配置该仓库的 Git 凭据或 SSH 密钥。\n${clean}`
  }
  if (/Repository not found|not found|does not appear to be a git repository/i.test(clean)) {
    return `仓库不存在或无访问权限：${clean}`
  }
  if (/Could not resolve host|Connection timed out|Failed to connect/i.test(clean)) {
    return `网络连接失败，请检查内网/代理设置：${clean}`
  }
  return clean
}

function validateGitUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return '请填写 Git 仓库地址'
  if (trimmed.startsWith('-')) return 'Git 仓库地址格式无效'
  if (/[\r\n\0]/.test(trimmed)) return 'Git 仓库地址包含非法字符'
  return null
}

function validateBranchName(branch: string): string | null {
  const trimmed = branch.trim()
  if (!trimmed) return '分支名不能为空'
  if (trimmed.startsWith('-') || /[\s\r\n\0~^:?*[\\]/.test(trimmed) || trimmed.includes('..')) {
    return '分支名格式无效'
  }
  return null
}

function guessArtifactMimeType(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase()
  switch (ext) {
    case '.html':
    case '.htm':
      return 'text/html'
    case '.md':
    case '.markdown':
      return 'text/markdown'
    case '.pdf':
      return 'application/pdf'
    case '.svg':
      return 'image/svg+xml'
    case '.png':
      return 'image/png'
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.webp':
      return 'image/webp'
    case '.json':
      return 'application/json'
    case '.txt':
      return 'text/plain'
    default:
      return 'application/octet-stream'
  }
}

function sanitizeArtifactFileStem(raw: string): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56)
  return cleaned || 'artifact'
}

export function inferArtifactFromText(
  rawContent: string,
  explicitFormat?: ArtifactFormat,
  explicitTitle?: string,
): { format: ArtifactFormat; content: string; title: string; ext: string; summary: string } {
  const trimmed = rawContent.trim()
  let format: ArtifactFormat = explicitFormat ?? 'markdown'
  let content = trimmed

  if (!explicitFormat) {
    const htmlFence = trimmed.match(/```(?:html|htm)\s*\n([\s\S]*?)```/i)
    const svgFence = trimmed.match(/```svg\s*\n([\s\S]*?)```/i)
    const strippedWithoutHtmlFence = htmlFence ? trimmed.replace(htmlFence[0], '').trim() : ''
    const strippedWithoutSvgFence = svgFence ? trimmed.replace(svgFence[0], '').trim() : ''

    if (/^<!doctype\s+html|^<html[\s>]/i.test(trimmed)) {
      format = 'html'
    } else if (htmlFence && (htmlFence[1].includes('<html') || htmlFence[1].includes('<!DOCTYPE') || strippedWithoutHtmlFence.length < 240)) {
      format = 'html'
      content = htmlFence[1].trim()
    } else if (/^<svg[\s>]/i.test(trimmed)) {
      format = 'svg'
    } else if (svgFence && strippedWithoutSvgFence.length < 240) {
      format = 'svg'
      content = svgFence[1].trim()
    } else {
      format = 'markdown'
    }
  }

  const extMap: Record<ArtifactFormat, string> = {
    markdown: '.md',
    html: '.html',
    pdf: '.pdf',
    svg: '.svg',
    code: '.txt',
    file: '.txt',
  }
  const ext = extMap[format] || '.md'

  let title = explicitTitle?.trim() || ''
  if (!title) {
    if (format === 'html') {
      title = extractHtmlTitle(content) || 'HTML 原型产物'
    } else if (format === 'svg') {
      title = 'SVG 图表产物'
    } else {
      title = extractMarkdownTitle(content)
      if (!title) {
        const firstLine = content
          .split(/\r?\n/)
          .map((l) => l.replace(/^[#>*\-\s`]+/, '').trim())
          .find(Boolean)
        title = (firstLine || '文档产物').slice(0, 48)
      }
    }
  }

  const summary = content
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140)

  return { format, content, title, ext, summary }
}

const CODE_FILE_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.jsonc',
  '.py', '.go', '.rs', '.java', '.kt', '.swift', '.c', '.cc', '.cpp', '.h', '.hpp', '.cs', '.rb', '.php',
  '.css', '.scss', '.less', '.xml', '.yml', '.yaml', '.toml', '.ini', '.conf', '.env',
  '.sh', '.bash', '.zsh', '.ps1', '.bat', '.cmd', '.sql', '.graphql', '.dockerfile', '.txt', '.log', '.csv',
])

export function inferFormatFromFileExt(ext: string): ArtifactFormat {
  const normalized = ext.trim().toLowerCase()
  if (normalized === '.md' || normalized === '.markdown' || normalized === '.mdx') return 'markdown'
  if (normalized === '.html' || normalized === '.htm') return 'html'
  if (normalized === '.pdf') return 'pdf'
  if (normalized === '.svg') return 'svg'
  if (CODE_FILE_EXTS.has(normalized)) return 'code'
  return 'file'
}

function formatFileSizeSummary(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let idx = 0
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024
    idx += 1
  }
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`
}

export interface ProjectArtifactsServiceDeps {
  hostStore: HostStore
  fileStore: BotFileStore
  sshPool: SshPool
  htmlPreview: HtmlPreviewService
  webShare?: ArtifactWebShareService
  webShareStoragePath?: string
  getStorageHost: () => HostConfig
  resolveHost: (hostId: string) => HostConfig | undefined
}

export class ProjectArtifactsService {
  private readonly webShare: ArtifactWebShareService

  constructor(private readonly deps: ProjectArtifactsServiceDeps) {
    this.webShare =
      deps.webShare ??
      new ArtifactWebShareService(deps.sshPool, {
        storageFilePath: deps.webShareStoragePath,
        resolveHost: deps.resolveHost,
      })
  }

  async restoreWebShares(): Promise<number> {
    return this.webShare.restore()
  }

  dispose(): void {
    this.webShare.dispose()
  }

  private async readGitMeta(repoDir: string): Promise<{ branch?: string; lastCommit?: string }> {
    const [branchRes, commitRes] = await Promise.all([
      execLocalGit(['rev-parse', '--abbrev-ref', 'HEAD'], repoDir, 10_000),
      execLocalGit(['log', '-1', '--format=%h %s'], repoDir, 10_000),
    ])
    const rawBranch = branchRes.code === 0 ? branchRes.stdout.trim() : ''
    const branch = rawBranch && rawBranch !== 'HEAD' ? rawBranch : undefined
    const lastCommit = commitRes.code === 0 ? commitRes.stdout.trim().slice(0, 120) || undefined : undefined
    return { branch, lastCommit }
  }

  private async scanSource(source: ProjectArtifactSource): Promise<ProjectArtifactSourceWithEntries> {
    const host = this.deps.resolveHost(source.hostId) ?? this.deps.getStorageHost()
    if (host.kind === 'remote') {
      if (!this.deps.sshPool.isConnected(host.id)) {
        return {
          source,
          entries: [],
          scanError: `远程主机「${host.name}」未连接，连接后点击刷新即可扫描产物`,
        }
      }
      try {
        const remoteHome = await this.deps.sshPool.resolveRemoteHome(host.id)
        const targetDir =
          source.localPath === '~'
            ? remoteHome
            : source.localPath.startsWith('~/')
              ? path.posix.join(remoteHome, source.localPath.slice(2))
              : source.localPath
        const cmd = `cd ${shellQuote(targetDir)} && find . -maxdepth ${MAX_SCAN_DEPTH} \\( -name .git -o -name node_modules -o -name '.?*' \\) -prune -o -type f \\( -iname '*.html' -o -iname '*.htm' -o -iname '*.md' -o -iname '*.markdown' -o -iname '*.pdf' \\) -print | head -n ${MAX_SCAN_ENTRIES}`
        const res = await this.deps.sshPool.execCommand(host.id, cmd, 15_000)
        if (res.code !== 0) {
          return {
            source,
            entries: [],
            scanError: res.stderr.trim() || '无法读取远程目录',
          }
        }
        const relPaths = res.stdout.split('\n').map((s) => s.trim()).filter(Boolean)
        const entries = buildEntriesFromRelativePaths(source.id, targetDir, relPaths, true)
        return { source, entries }
      } catch (err) {
        return {
          source,
          entries: [],
          scanError: err instanceof Error ? err.message : String(err),
        }
      }
    }

    try {
      const stat = await fs.stat(source.localPath)
      if (!stat.isDirectory()) {
        return { source, entries: [], scanError: '产物目录不存在或已被移动' }
      }
      const entries = await scanLocalArtifactDirectory(source.id, source.localPath)
      return { source, entries }
    } catch (err) {
      const code = (err as { code?: string })?.code
      return {
        source,
        entries: [],
        scanError:
          code === 'ENOENT'
            ? '产物目录不存在，请检查路径或重新同步'
            : err instanceof Error
              ? err.message
              : String(err),
      }
    }
  }

  async list(projectId: string): Promise<ProjectArtifactSourceWithEntries[]> {
    const storageHost = this.deps.getStorageHost()
    const sources = await this.deps.hostStore.listArtifactSources(storageHost, projectId)
    return Promise.all(sources.map((src) => this.scanSource(src)))
  }

  async addGitSource(input: AddGitArtifactSourceInput): Promise<ArtifactSourceActionResult> {
    const urlError = validateGitUrl(input.gitUrl)
    if (urlError) return { ok: false, error: urlError }

    const branch = input.branch?.trim() || undefined
    if (branch) {
      const branchErr = validateBranchName(branch)
      if (branchErr) return { ok: false, error: branchErr }
    }

    const storageHost = this.deps.getStorageHost()
    const project = await this.deps.hostStore.getProject(storageHost, input.projectId)
    if (!project) return { ok: false, error: '项目不存在' }

    const sourceId = `art-${randomUUID().slice(0, 8)}`
    const artifactsDir = this.deps.fileStore.getProjectArtifactsDir(storageHost.id, input.projectId)
    const targetDir = path.join(artifactsDir, sourceId)
    const gitUrl = input.gitUrl.trim()
    const displayName = input.name?.trim() || deriveSourceNameFromGitUrl(gitUrl)

    const cloneArgs = ['clone']
    if (branch) {
      cloneArgs.push('--branch', branch)
    }
    cloneArgs.push('--', gitUrl, targetDir)

    const cloneRes = await execLocalGit(cloneArgs, artifactsDir, GIT_CLONE_TIMEOUT_MS)
    if (cloneRes.code !== 0) {
      await fs.rm(targetDir, { recursive: true, force: true }).catch(() => {})
      return { ok: false, error: formatGitError(cloneRes.stderr, '克隆 Git 仓库失败') }
    }

    const meta = await this.readGitMeta(targetDir)
    const now = new Date().toISOString()
    const saved = await this.deps.hostStore.insertArtifactSource(storageHost, {
      id: sourceId,
      projectId: input.projectId,
      name: displayName,
      kind: 'git',
      hostId: 'local',
      gitUrl,
      branch: meta.branch ?? branch,
      localPath: targetDir,
      lastSyncedAt: now,
      lastCommit: meta.lastCommit,
    })

    const item = await this.scanSource(saved)
    return { ok: true, item }
  }

  async addLinkedDirSource(input: AddLinkedArtifactSourceInput): Promise<ArtifactSourceActionResult> {
    const rawDir = input.dirPath?.trim()
    if (!rawDir) return { ok: false, error: '请选择或填写目录路径' }

    const storageHost = this.deps.getStorageHost()
    const project = await this.deps.hostStore.getProject(storageHost, input.projectId)
    if (!project) return { ok: false, error: '项目不存在' }

    const hostId = input.hostId?.trim() || 'local'
    const targetHost = this.deps.resolveHost(hostId)
    if (!targetHost) return { ok: false, error: '目标主机不存在' }

    let resolvedPath = rawDir
    if (targetHost.kind === 'remote') {
      if (!this.deps.sshPool.isConnected(targetHost.id)) {
        return { ok: false, error: `远程主机「${targetHost.name}」未连接，请先连接后再添加远程目录` }
      }
      const remoteHome = await this.deps.sshPool.resolveRemoteHome(targetHost.id)
      resolvedPath =
        rawDir === '~'
          ? remoteHome
          : rawDir.startsWith('~/')
            ? path.posix.join(remoteHome, rawDir.slice(2))
            : rawDir
      const check = await this.deps.sshPool.execCommand(
        targetHost.id,
        `test -d ${shellQuote(resolvedPath)}`,
        10_000,
      )
      if (check.code !== 0) {
        return { ok: false, error: `远程目录不存在或不可访问：${resolvedPath}` }
      }
    } else {
      resolvedPath = path.resolve(expandTilde(rawDir))
      try {
        const stat = await fs.stat(resolvedPath)
        if (!stat.isDirectory()) return { ok: false, error: '所选路径不是有效目录' }
      } catch {
        return { ok: false, error: `目录不存在或无权访问：${resolvedPath}` }
      }
    }

    const baseName =
      (targetHost.kind === 'remote' ? path.posix.basename(resolvedPath) : path.basename(resolvedPath)) ||
      '本地目录'
    const sourceId = `art-${randomUUID().slice(0, 8)}`
    const saved = await this.deps.hostStore.insertArtifactSource(storageHost, {
      id: sourceId,
      projectId: input.projectId,
      name: input.name?.trim() || baseName,
      kind: 'linked',
      hostId: targetHost.id,
      localPath: resolvedPath,
      lastSyncedAt: new Date().toISOString(),
    })

    const item = await this.scanSource(saved)
    return { ok: true, item }
  }

  async importFilesSource(input: ImportArtifactFilesInput): Promise<ArtifactSourceActionResult> {
    const filePaths = (input.filePaths ?? []).map((p) => p.trim()).filter(Boolean)
    if (filePaths.length === 0) return { ok: true, canceled: true }

    const storageHost = this.deps.getStorageHost()
    const project = await this.deps.hostStore.getProject(storageHost, input.projectId)
    if (!project) return { ok: false, error: '项目不存在' }

    const sourceId = `art-${randomUUID().slice(0, 8)}`
    const artifactsDir = this.deps.fileStore.getProjectArtifactsDir(storageHost.id, input.projectId)
    const targetDir = path.join(artifactsDir, sourceId)
    await fs.mkdir(targetDir, { recursive: true })

    const copiedNames: string[] = []
    try {
      for (const srcPath of filePaths) {
        const resolved = path.resolve(expandTilde(srcPath))
        const stat = await fs.stat(resolved)
        if (!stat.isFile()) continue
        const rawBase = path.basename(resolved)
        let destName = rawBase
        let counter = 1
        while (copiedNames.includes(destName)) {
          const ext = path.extname(rawBase)
          const stem = rawBase.slice(0, rawBase.length - ext.length)
          destName = `${stem}-${counter}${ext}`
          counter += 1
        }
        await fs.copyFile(resolved, path.join(targetDir, destName))
        copiedNames.push(destName)
      }
      if (copiedNames.length === 0) {
        await fs.rm(targetDir, { recursive: true, force: true }).catch(() => {})
        return { ok: false, error: '未找到可导入的有效文件' }
      }
    } catch (err) {
      await fs.rm(targetDir, { recursive: true, force: true }).catch(() => {})
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }

    const firstStem = copiedNames[0].replace(/\.(html?|md|markdown|pdf)$/i, '') || copiedNames[0]
    const defaultName =
      copiedNames.length === 1 ? firstStem : `${firstStem} 等 ${copiedNames.length} 个文件`
    const saved = await this.deps.hostStore.insertArtifactSource(storageHost, {
      id: sourceId,
      projectId: input.projectId,
      name: input.name?.trim() || defaultName,
      kind: 'managed',
      hostId: 'local',
      localPath: targetDir,
      lastSyncedAt: new Date().toISOString(),
    })

    const item = await this.scanSource(saved)
    return { ok: true, item }
  }

  async syncSource(projectId: string, sourceId: string): Promise<ArtifactSourceActionResult> {
    const storageHost = this.deps.getStorageHost()
    const source = await this.deps.hostStore.getArtifactSource(storageHost, sourceId, projectId)
    if (!source) return { ok: false, error: '产物来源不存在' }

    if (source.kind !== 'git') {
      const updated =
        (await this.deps.hostStore.updateArtifactSource(storageHost, source.id, {
          lastSyncedAt: new Date().toISOString(),
          lastError: null,
        })) ?? source
      const item = await this.scanSource(updated)
      return { ok: true, item }
    }

    const fetchRes = await execLocalGit(['fetch', '--all', '--prune'], source.localPath, GIT_OP_TIMEOUT_MS)
    if (fetchRes.code !== 0) {
      const errMsg = formatGitError(fetchRes.stderr, '拉取远程更新失败')
      await this.deps.hostStore.updateArtifactSource(storageHost, source.id, { lastError: errMsg })
      return { ok: false, error: errMsg }
    }

    const pullRes = await execLocalGit(['pull', '--ff-only'], source.localPath, GIT_OP_TIMEOUT_MS)
    if (pullRes.code !== 0) {
      const errMsg = formatGitError(pullRes.stderr, '合并更新失败（请确认远程分支可快进更新）')
      await this.deps.hostStore.updateArtifactSource(storageHost, source.id, { lastError: errMsg })
      return { ok: false, error: errMsg }
    }

    const meta = await this.readGitMeta(source.localPath)
    const updated =
      (await this.deps.hostStore.updateArtifactSource(storageHost, source.id, {
        branch: meta.branch ?? source.branch ?? null,
        lastCommit: meta.lastCommit ?? null,
        lastSyncedAt: new Date().toISOString(),
        lastError: null,
      })) ?? source

    const item = await this.scanSource(updated)
    return { ok: true, item }
  }

  async listBranches(projectId: string, sourceId: string): Promise<ArtifactBranchesResult> {
    const storageHost = this.deps.getStorageHost()
    const source = await this.deps.hostStore.getArtifactSource(storageHost, sourceId, projectId)
    if (!source || source.kind !== 'git') {
      return { ok: false, branches: [], error: '该产物不是 Git 仓库' }
    }

    // Best-effort remote refresh so newly pushed version branches show up; continue offline if fetch fails.
    await execLocalGit(['fetch', '--prune'], source.localPath, 15_000).catch(() => {})

    const [currentMeta, branchRes] = await Promise.all([
      this.readGitMeta(source.localPath),
      execLocalGit(['branch', '-a', '--format=%(refname:short)'], source.localPath, 10_000),
    ])
    if (branchRes.code !== 0) {
      return { ok: false, branches: [], error: formatGitError(branchRes.stderr, '读取分支列表失败') }
    }

    const seen = new Set<string>()
    for (const rawLine of branchRes.stdout.split('\n')) {
      const line = rawLine.trim()
      if (!line || line === 'HEAD' || line === 'origin' || line === 'origin/HEAD') continue
      const normalized = line.startsWith('origin/') ? line.slice('origin/'.length) : line
      if (!normalized || normalized === 'HEAD') continue
      seen.add(normalized)
    }
    const currentBranch = currentMeta.branch
    const branches = Array.from(seen).sort((a, b) => {
      if (a === currentBranch) return -1
      if (b === currentBranch) return 1
      if (a === 'main' || a === 'master') return -1
      if (b === 'main' || b === 'master') return 1
      return a.localeCompare(b, 'en')
    })
    return { ok: true, currentBranch, branches }
  }

  async switchBranch(projectId: string, sourceId: string, branch: string): Promise<ArtifactSourceActionResult> {
    const branchErr = validateBranchName(branch)
    if (branchErr) return { ok: false, error: branchErr }

    const storageHost = this.deps.getStorageHost()
    const source = await this.deps.hostStore.getArtifactSource(storageHost, sourceId, projectId)
    if (!source || source.kind !== 'git') {
      return { ok: false, error: '该产物不是 Git 仓库' }
    }

    const cleanBranch = branch.trim()
    const hasLocal = await execLocalGit(
      ['show-ref', '--verify', '--quiet', `refs/heads/${cleanBranch}`],
      source.localPath,
      10_000,
    )
    const checkoutArgs =
      hasLocal.code === 0
        ? ['checkout', cleanBranch]
        : ['checkout', '-b', cleanBranch, '--track', `origin/${cleanBranch}`]
    const checkoutRes = await execLocalGit(checkoutArgs, source.localPath, GIT_OP_TIMEOUT_MS)
    if (checkoutRes.code !== 0) {
      return { ok: false, error: formatGitError(checkoutRes.stderr, `切换分支「${cleanBranch}」失败`) }
    }

    // Fast-forward to latest remote tip if tracking branch is available.
    await execLocalGit(['pull', '--ff-only'], source.localPath, 20_000).catch(() => {})

    const meta = await this.readGitMeta(source.localPath)
    const updated =
      (await this.deps.hostStore.updateArtifactSource(storageHost, source.id, {
        branch: meta.branch ?? cleanBranch,
        lastCommit: meta.lastCommit ?? null,
        lastSyncedAt: new Date().toISOString(),
        lastError: null,
      })) ?? source

    const item = await this.scanSource(updated)
    return { ok: true, item }
  }

  async removeSource(projectId: string, sourceId: string): Promise<{ ok: boolean; error?: string }> {
    const storageHost = this.deps.getStorageHost()
    const source = await this.deps.hostStore.getArtifactSource(storageHost, sourceId, projectId)
    if (!source) return { ok: false, error: '产物来源不存在' }

    await this.deps.hostStore.deleteArtifactSource(storageHost, source.id, projectId)
    for (const share of this.webShare.listShares(projectId)) {
      if (share.sourceId === source.id) {
        await this.webShare.revokeShare(share.token)
      }
    }

    if (source.kind === 'git' || source.kind === 'managed') {
      const artifactsDir = this.deps.fileStore.getProjectArtifactsDir(storageHost.id, projectId)
      const resolvedRoot = path.resolve(artifactsDir)
      const resolvedTarget = path.resolve(source.localPath)
      if (resolvedTarget !== resolvedRoot && within(resolvedRoot, resolvedTarget, path)) {
        await fs.rm(resolvedTarget, { recursive: true, force: true }).catch(() => {})
      }
    }
    return { ok: true }
  }

  async openPreview(input: OpenArtifactPreviewInput): Promise<OpenArtifactPreviewResult> {
    const storageHost = this.deps.getStorageHost()
    const source = await this.deps.hostStore.getArtifactSource(storageHost, input.sourceId, input.projectId)
    if (!source) return { ok: false, error: '产物来源不存在' }

    const rel = input.relPath.replace(/\\/g, '/').replace(/^\/+/, '').trim()
    if (!rel || /[\0]/.test(rel)) return { ok: false, error: '产物路径无效' }

    const execHost = this.deps.resolveHost(source.hostId) ?? storageHost
    const isRemote = execHost.kind === 'remote'
    const paths = isRemote ? path.posix : path

    let root = source.localPath
    if (isRemote && (root === '~' || root.startsWith('~/'))) {
      if (!this.deps.sshPool.isConnected(execHost.id)) {
        return { ok: false, error: `远程主机「${execHost.name}」未连接` }
      }
      const home = await this.deps.sshPool.resolveRemoteHome(execHost.id)
      root = root === '~' ? home : path.posix.join(home, root.slice(2))
    } else if (!isRemote) {
      root = path.resolve(root === '~' || root.startsWith('~/') ? expandTilde(root) : root)
    }

    const absolutePath = paths.resolve(root, ...rel.split('/'))
    if (!within(root, absolutePath, paths)) {
      return { ok: false, error: '文件路径超出产物目录范围' }
    }

    const ext = paths.extname(absolutePath).toLowerCase()
    const isHtml = ext === '.html' || ext === '.htm'
    const isPdf = ext === '.pdf'
    let title = fallbackTitleForFile(rel, /^index\.html?$/i.test(paths.basename(absolutePath)))
    if (!isRemote && isHtml) {
      const snippet = await readHeadUtf8(absolutePath).catch(() => '')
      title = extractHtmlTitle(snippet) || title
    } else if (!isRemote && (ext === '.md' || ext === '.markdown')) {
      const snippet = await readHeadUtf8(absolutePath, 4096).catch(() => '')
      title = extractMarkdownTitle(snippet) || title
    }

    if (isHtml || isPdf) {
      try {
        const previewUrl = await this.deps.htmlPreview.open(execHost, absolutePath, root)
        return { ok: true, mode: 'browser', previewUrl, title, absolutePath }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }

    return {
      ok: true,
      mode: 'file',
      title,
      absolutePath,
      fileInput: {
        projectId: input.projectId,
        href: absolutePath,
        artifactSourceId: source.id,
      },
    }
  }

  async listItems(input: ListScopedArtifactsInput): Promise<ArtifactRef[]> {
    const storageHost = this.deps.getStorageHost()
    return this.deps.hostStore.listScopedArtifacts(storageHost, input)
  }

  async createFromMessage(input: CreateArtifactFromMessageInput): Promise<ArtifactItemActionResult> {
    const rawText = input.content?.trim()
    if (!rawText) return { ok: false, error: '消息内容为空，无法保存为产物' }

    const storageHost = this.deps.getStorageHost()
    const project = await this.deps.hostStore.getProject(storageHost, input.projectId)
    if (!project) return { ok: false, error: '项目不存在' }

    const inferred = inferArtifactFromText(rawText, input.format, input.title)
    const artifactId = `art-item-${randomUUID().slice(0, 8)}`
    const safeFileName =
      input.fileName?.trim() || `${sanitizeArtifactFileStem(inferred.title)}${inferred.ext}`
    const itemsRoot = path.join(this.deps.fileStore.getProjectArtifactsDir(storageHost.id, input.projectId), 'items')
    const itemDir = path.join(itemsRoot, artifactId)
    const filePath = path.join(itemDir, safeFileName)

    try {
      await fs.mkdir(itemDir, { recursive: true })
      await fs.writeFile(filePath, inferred.content, 'utf-8')
    } catch (err) {
      await fs.rm(itemDir, { recursive: true, force: true }).catch(() => {})
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }

    const requestedScope = input.shareScope ?? 'message'
    let shareScope: ArtifactShareScope = 'message'
    let sharedBotId: string | null = null
    let sharedGroupId: string | null = null
    if (requestedScope === 'group' && input.sharedGroupId?.trim()) {
      shareScope = 'group'
      sharedGroupId = input.sharedGroupId.trim()
    } else if (requestedScope === 'bot') {
      shareScope = 'bot'
      sharedBotId = input.sharedBotId?.trim() || input.producerBotId || 'me'
    } else if (requestedScope === 'project') {
      shareScope = 'project'
    }

    const preview =
      inferred.format === 'markdown' || inferred.format === 'code'
        ? inferred.content.slice(0, 1200)
        : undefined
    const saved = await this.deps.hostStore.insertArtifactItem(storageHost, {
      id: artifactId,
      projectId: input.projectId,
      conversationId: input.conversationId,
      tabId: input.tabId ?? null,
      messageId: input.messageId?.trim() || null,
      producerBotId: input.producerBotId || 'me',
      kind: inferred.format === 'markdown' ? 'doc' : 'file',
      format: inferred.format,
      title: inferred.title,
      ref: safeFileName,
      summary: input.summary?.trim() || inferred.summary,
      access: 'read-only',
      preview,
      filePath,
      hostId: 'local',
      shareScope,
      sharedBotId,
      sharedGroupId,
    })
    return { ok: true, artifact: saved }
  }

  async createFromFile(input: CreateArtifactFromFileInput): Promise<ArtifactItemActionResult> {
    if (!input?.projectId || !input.href?.trim()) {
      return { ok: false, error: '文件路径无效，无法保存为产物' }
    }
    const conversationId = input.conversationId?.trim()
    if (!conversationId) {
      return { ok: false, error: '请先进入对话后再保存为产物' }
    }

    const storageHost = this.deps.getStorageHost()
    const project = await this.deps.hostStore.getProject(storageHost, input.projectId)
    if (!project) return { ok: false, error: '项目不存在' }

    let execHost: HostConfig | undefined
    let rootPath: string | undefined
    if (input.forceLocal) {
      execHost = storageHost
      rootPath = undefined
    } else if (input.artifactId) {
      const item = await this.deps.hostStore.getArtifactItem(storageHost, input.artifactId, project.id)
      if (!item || !item.filePath) return { ok: false, error: '产物不存在或未绑定文件' }
      execHost = item.hostId ? this.deps.resolveHost(item.hostId) : storageHost
      if (!execHost) return { ok: false, error: '产物所在主机不存在' }
      rootPath = execHost.kind === 'remote' ? path.posix.dirname(item.filePath) : path.dirname(item.filePath)
    } else if (input.artifactSourceId) {
      const source = await this.deps.hostStore.getArtifactSource(storageHost, input.artifactSourceId, project.id)
      if (!source) return { ok: false, error: '产物来源不存在' }
      execHost = source.hostId ? this.deps.resolveHost(source.hostId) : storageHost
      if (!execHost) return { ok: false, error: '产物所在主机不存在' }
      rootPath = source.localPath
    } else {
      execHost = project.hostId ? this.deps.resolveHost(project.hostId) : storageHost
      if (!execHost) return { ok: false, error: '项目绑定的主机不存在' }
      rootPath = project.rootPath
    }

    let resolved: { absolutePath: string; remote: boolean }
    try {
      resolved = await resolveFilePreviewTarget(
        {
          projectId: input.projectId,
          href: input.href,
          basePath: input.basePath,
          artifactId: input.artifactId,
          artifactSourceId: input.artifactSourceId,
        },
        rootPath,
        execHost,
        this.deps.sshPool,
      )
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }

    const rawName = resolved.absolutePath.split(/[\\/]/).pop()?.trim() || 'artifact-file'
    const safeFileName = rawName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'artifact-file'
    const artifactId = `art-item-${randomUUID().slice(0, 8)}`
    const itemsRoot = path.join(
      this.deps.fileStore.getProjectArtifactsDir(storageHost.id, input.projectId),
      'items',
    )
    const itemDir = path.join(itemsRoot, artifactId)
    const destPath = path.join(itemDir, safeFileName)

    try {
      await fs.mkdir(itemDir, { recursive: true })
      const transferred = await downloadPreviewFile(
        resolved.absolutePath,
        resolved.remote,
        execHost,
        this.deps.sshPool,
        destPath,
      )
      if (!transferred.ok) {
        await fs.rm(itemDir, { recursive: true, force: true }).catch(() => {})
        return { ok: false, error: transferred.error || '复制文件到产物目录失败' }
      }
    } catch (err) {
      await fs.rm(itemDir, { recursive: true, force: true }).catch(() => {})
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }

    const ext = path.extname(safeFileName).toLowerCase()
    const format = inferFormatFromFileExt(ext)
    const kind = format === 'markdown' ? 'doc' : 'file'

    let preview: string | undefined
    let fileSummary = ''
    try {
      const stat = await fs.stat(destPath)
      const sizeLabel = formatFileSizeSummary(stat.size)
      if ((format === 'markdown' || format === 'code') && stat.size <= 256 * 1024) {
        const text = await fs.readFile(destPath, 'utf-8')
        preview = text.slice(0, 1200)
        fileSummary = text
          .replace(/```[\s\S]*?```/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 140)
      }
      if (!fileSummary) {
        const extLabel = ext ? ext.slice(1).toUpperCase() : '文件'
        fileSummary = `${sizeLabel} · ${extLabel}`
      }
    } catch {
      // ignore optional preview/summary stat failures
    }

    const requestedScope = input.shareScope ?? 'message'
    let shareScope: ArtifactShareScope = 'message'
    let sharedBotId: string | null = null
    let sharedGroupId: string | null = null
    if (requestedScope === 'group' && input.sharedGroupId?.trim()) {
      shareScope = 'group'
      sharedGroupId = input.sharedGroupId.trim()
    } else if (requestedScope === 'bot') {
      shareScope = 'bot'
      sharedBotId = input.sharedBotId?.trim() || input.producerBotId || 'me'
    } else if (requestedScope === 'project') {
      shareScope = 'project'
    }

    try {
      const saved = await this.deps.hostStore.insertArtifactItem(storageHost, {
        id: artifactId,
        projectId: input.projectId,
        conversationId,
        tabId: input.tabId ?? null,
        messageId: null,
        producerBotId: input.producerBotId || 'me',
        kind,
        format,
        title: input.title?.trim() || safeFileName,
        ref: safeFileName,
        summary: input.summary?.trim() || fileSummary,
        access: 'read-only',
        preview,
        filePath: destPath,
        hostId: 'local',
        shareScope,
        sharedBotId,
        sharedGroupId,
      })
      return { ok: true, artifact: saved }
    } catch (err) {
      await fs.rm(itemDir, { recursive: true, force: true }).catch(() => {})
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async updateShare(input: UpdateArtifactShareInput): Promise<ArtifactItemActionResult> {
    const storageHost = this.deps.getStorageHost()
    const existing = await this.deps.hostStore.getArtifactItem(storageHost, input.artifactId, input.projectId)
    if (!existing) return { ok: false, error: '产物不存在' }

    if (input.shareScope === 'group' && !input.sharedGroupId?.trim()) {
      return { ok: false, error: '请选择要共享的目标群' }
    }

    const updated = await this.deps.hostStore.updateArtifactItemShare(
      storageHost,
      existing.id,
      {
        shareScope: input.shareScope,
        sharedBotId:
          input.shareScope === 'bot' ? (input.sharedBotId?.trim() || existing.producerBotId) : null,
        sharedGroupId: input.shareScope === 'group' ? (input.sharedGroupId?.trim() ?? null) : null,
      },
      input.projectId,
    )
    if (!updated) return { ok: false, error: '更新共享范围失败' }
    return { ok: true, artifact: updated }
  }

  async renameItem(input: RenameArtifactItemInput): Promise<ArtifactItemActionResult> {
    const cleanTitle = input.title.trim().slice(0, 160)
    if (!cleanTitle) return { ok: false, error: '产物名称不能为空' }
    const storageHost = this.deps.getStorageHost()
    const existing = await this.deps.hostStore.getArtifactItem(storageHost, input.artifactId, input.projectId)
    if (!existing) return { ok: false, error: '产物不存在' }
    const updated = await this.deps.hostStore.renameArtifactItem(
      storageHost,
      existing.id,
      cleanTitle,
      input.projectId,
    )
    if (!updated) return { ok: false, error: '重命名产物失败' }
    return { ok: true, artifact: updated }
  }

  async deleteItem(projectId: string, artifactId: string): Promise<{ ok: boolean; error?: string }> {
    const storageHost = this.deps.getStorageHost()
    const existing = await this.deps.hostStore.getArtifactItem(storageHost, artifactId, projectId || undefined)
    if (!existing) return { ok: false, error: '产物不存在' }

    const effectiveProjectId = projectId || existing.projectId || 'default'
    await this.deps.hostStore.deleteArtifactItem(storageHost, existing.id)
    await this.webShare.revokeByTargetKey(`item:${existing.id}`)

    if (existing.filePath && (!existing.hostId || existing.hostId === 'local')) {
      const itemsRoot = path.resolve(
        this.deps.fileStore.getProjectArtifactsDir(storageHost.id, effectiveProjectId),
        'items',
      )
      const itemDir = path.resolve(path.dirname(existing.filePath))
      if (itemDir !== itemsRoot && within(itemsRoot, itemDir, path)) {
        await fs.rm(itemDir, { recursive: true, force: true }).catch(() => {})
      }
    }
    return { ok: true }
  }

  async openItemPreview(input: OpenSingleArtifactPreviewInput): Promise<OpenArtifactPreviewResult> {
    const storageHost = this.deps.getStorageHost()
    const item = await this.deps.hostStore.getArtifactItem(storageHost, input.artifactId, input.projectId)
    if (!item) return { ok: false, error: '产物不存在' }
    if (!item.filePath) {
      return { ok: false, error: '该产物未绑定本地或远端文件' }
    }

    const execHost = this.deps.resolveHost(item.hostId || 'local') ?? storageHost
    const isRemote = execHost.kind === 'remote'
    const paths = isRemote ? path.posix : path
    const absolutePath = isRemote ? item.filePath : path.resolve(item.filePath)
    const rootDir = paths.dirname(absolutePath)
    const ext = paths.extname(absolutePath).toLowerCase()
    const isHtml = ext === '.html' || ext === '.htm' || item.format === 'html'
    const isPdf = ext === '.pdf' || item.format === 'pdf'

    if (isHtml || isPdf) {
      try {
        const previewUrl = await this.deps.htmlPreview.open(execHost, absolutePath, rootDir)
        return { ok: true, mode: 'browser', previewUrl, title: item.title, absolutePath }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }

    return {
      ok: true,
      mode: 'file',
      title: item.title,
      absolutePath,
      fileInput: {
        projectId: input.projectId,
        href: absolutePath,
        artifactId: item.id,
      },
    }
  }

  async prepareAttachment(input: PrepareArtifactAttachmentInput): Promise<PrepareArtifactAttachmentResult> {
    const storageHost = this.deps.getStorageHost()

    if (input.artifactId) {
      const item = await this.deps.hostStore.getArtifactItem(storageHost, input.artifactId, input.projectId)
      if (!item) return { ok: false, error: '产物不存在' }
      if (!item.filePath) return { ok: false, error: '该产物缺少关联文件，无法引用' }

      const execHost = this.deps.resolveHost(item.hostId || 'local') ?? storageHost
      const isRemote = execHost.kind === 'remote'
      const paths = isRemote ? path.posix : path
      const fileName = paths.basename(item.filePath) || item.ref || 'artifact.md'
      const mimeType = guessArtifactMimeType(fileName)
      const isImage = mimeType.startsWith('image/') && mimeType !== 'image/svg+xml'

      if (isRemote) {
        const attachment: MessageAttachment = {
          id: `art-att-${randomUUID().slice(0, 8)}`,
          name: fileName,
          kind: isImage ? 'image' : 'file',
          mimeType,
          size: 0,
          path: '',
          remotePath: item.filePath,
        }
        return { ok: true, attachment }
      }

      const resolved = path.resolve(item.filePath)
      const stat = await fs.stat(resolved).catch(() => null)
      if (!stat?.isFile()) return { ok: false, error: '产物文件不存在或已被移除' }
      const attachment: MessageAttachment = {
        id: `art-att-${randomUUID().slice(0, 8)}`,
        name: fileName,
        kind: isImage ? 'image' : 'file',
        mimeType,
        size: stat.size,
        path: resolved,
      }
      return { ok: true, attachment }
    }

    if (input.sourceId && input.relPath) {
      const source = await this.deps.hostStore.getArtifactSource(storageHost, input.sourceId, input.projectId)
      if (!source) return { ok: false, error: '产物来源不存在' }

      const rel = input.relPath.replace(/\\/g, '/').replace(/^\/+/, '').trim()
      if (!rel || /[\0]/.test(rel)) return { ok: false, error: '产物路径无效' }

      const execHost = this.deps.resolveHost(source.hostId) ?? storageHost
      const isRemote = execHost.kind === 'remote'
      const paths = isRemote ? path.posix : path

      let root = source.localPath
      if (isRemote && (root === '~' || root.startsWith('~/'))) {
        if (!this.deps.sshPool.isConnected(execHost.id)) {
          return { ok: false, error: `远程主机「${execHost.name}」未连接` }
        }
        const home = await this.deps.sshPool.resolveRemoteHome(execHost.id)
        root = root === '~' ? home : path.posix.join(home, root.slice(2))
      } else if (!isRemote) {
        root = path.resolve(root === '~' || root.startsWith('~/') ? expandTilde(root) : root)
      }

      const absolutePath = paths.resolve(root, ...rel.split('/'))
      if (!within(root, absolutePath, paths)) {
        return { ok: false, error: '文件路径超出产物目录范围' }
      }

      const fileName = paths.basename(absolutePath)
      const mimeType = guessArtifactMimeType(fileName)
      const isImage = mimeType.startsWith('image/') && mimeType !== 'image/svg+xml'

      if (isRemote) {
        return {
          ok: true,
          attachment: {
            id: `art-att-${randomUUID().slice(0, 8)}`,
            name: fileName,
            kind: isImage ? 'image' : 'file',
            mimeType,
            size: 0,
            path: '',
            remotePath: absolutePath,
          },
        }
      }

      const stat = await fs.stat(absolutePath).catch(() => null)
      if (!stat?.isFile()) return { ok: false, error: '产物文件不存在' }
      return {
        ok: true,
        attachment: {
          id: `art-att-${randomUUID().slice(0, 8)}`,
          name: fileName,
          kind: isImage ? 'image' : 'file',
          mimeType,
          size: stat.size,
          path: absolutePath,
        },
      }
    }

    return { ok: false, error: '缺少产物标识' }
  }

  private inferFormatFromExt(ext: string, fallback?: ArtifactFormat): ArtifactFormat {
    if (fallback) return fallback
    switch (ext.toLowerCase()) {
      case '.html':
      case '.htm':
        return 'html'
      case '.md':
      case '.markdown':
        return 'markdown'
      case '.pdf':
        return 'pdf'
      case '.svg':
        return 'svg'
      case '.ts':
      case '.tsx':
      case '.js':
      case '.jsx':
      case '.json':
      case '.css':
      case '.py':
      case '.go':
      case '.rs':
      case '.java':
      case '.sh':
      case '.sql':
      case '.yaml':
      case '.yml':
      case '.txt':
        return 'code'
      default:
        return 'file'
    }
  }

  private async resolveWebShareTarget(
    input: CreateArtifactWebShareInput,
  ): Promise<{ ok: true; target: ResolvedWebShareTarget } | { ok: false; error: string }> {
    const storageHost = this.deps.getStorageHost()

    if (input.artifactId) {
      const item = await this.deps.hostStore.getArtifactItem(storageHost, input.artifactId, input.projectId)
      if (!item) return { ok: false, error: '产物不存在' }
      if (!item.filePath) return { ok: false, error: '该产物未关联文件，无法 Web 分享' }

      const execHost = this.deps.resolveHost(item.hostId || 'local') ?? storageHost
      const isRemote = execHost.kind === 'remote'
      const paths = isRemote ? path.posix : path
      if (isRemote && !this.deps.sshPool.isConnected(execHost.id)) {
        return { ok: false, error: `远程主机「${execHost.name}」未连接，无法分享远程产物` }
      }

      const absolutePath = isRemote ? item.filePath : path.resolve(item.filePath)
      if (!isRemote) {
        const stat = await fs.stat(absolutePath).catch(() => null)
        if (!stat?.isFile()) return { ok: false, error: '产物文件不存在或已被删除' }
      }
      const rootDir = paths.dirname(absolutePath)
      const fileName = paths.basename(absolutePath) || item.ref || 'artifact'
      const ext = paths.extname(fileName).toLowerCase()
      const format = this.inferFormatFromExt(ext, item.format)

      return {
        ok: true,
        target: {
          targetKey: `item:${item.id}`,
          projectId: input.projectId || item.projectId || 'default',
          artifactId: item.id,
          host: execHost,
          rootDir,
          entryAbsPath: absolutePath,
          entryRelPath: fileName,
          title: item.title,
          format,
          fileName,
          isBundle: false,
        },
      }
    }

    if (input.sourceId && input.relPath) {
      const source = await this.deps.hostStore.getArtifactSource(storageHost, input.sourceId, input.projectId)
      if (!source) return { ok: false, error: '产物来源不存在' }

      const rel = input.relPath.replace(/\\/g, '/').replace(/^\/+/, '').trim()
      if (!rel || /[\0]/.test(rel)) return { ok: false, error: '产物路径无效' }

      const execHost = this.deps.resolveHost(source.hostId) ?? storageHost
      const isRemote = execHost.kind === 'remote'
      const paths = isRemote ? path.posix : path

      let root = source.localPath
      if (isRemote) {
        if (!this.deps.sshPool.isConnected(execHost.id)) {
          return { ok: false, error: `远程主机「${execHost.name}」未连接` }
        }
        if (root === '~' || root.startsWith('~/')) {
          const home = await this.deps.sshPool.resolveRemoteHome(execHost.id)
          root = root === '~' ? home : path.posix.join(home, root.slice(2))
        }
      } else {
        root = path.resolve(root === '~' || root.startsWith('~/') ? expandTilde(root) : root)
      }

      const absolutePath = paths.resolve(root, ...rel.split('/'))
      if (!within(root, absolutePath, paths)) {
        return { ok: false, error: '文件路径超出产物目录范围' }
      }
      if (!isRemote) {
        const stat = await fs.stat(absolutePath).catch(() => null)
        if (!stat?.isFile()) return { ok: false, error: '产物文件不存在' }
      }

      const fileName = paths.basename(absolutePath)
      const ext = paths.extname(fileName).toLowerCase()
      const isIndexHtml = /^index\.html?$/i.test(fileName)
      const format = this.inferFormatFromExt(ext)
      let title = fallbackTitleForFile(rel, isIndexHtml)
      let subPages: ProjectArtifactSubPage[] | undefined
      let isBundle = false
      let bundleDir: string | undefined

      if (!isRemote && (ext === '.html' || ext === '.htm')) {
        const snippet = await readHeadUtf8(absolutePath).catch(() => '')
        title = extractHtmlTitle(snippet) || title
        const entryDir = path.dirname(absolutePath)
        const dirRel = path.posix.dirname(rel)
        const dirents = await fs.readdir(entryDir, { withFileTypes: true }).catch(() => [])
        const visibleItems = dirents.filter((d) => d.name && !d.name.startsWith('.') && !IGNORED_DIRS.has(d.name))
        if (isIndexHtml || visibleItems.length > 1) {
          isBundle = true
          bundleDir = entryDir
        }
        const siblingHtmls = visibleItems
          .filter((d) => d.isFile() && d.name !== fileName && /\.(html?)$/i.test(d.name))
          .map((d) => d.name)
          .sort((a, b) => a.localeCompare(b, 'zh-CN'))
        if (siblingHtmls.length > 0) {
          subPages = []
          for (const sib of siblingHtmls) {
            const sibRel = dirRel && dirRel !== '.' ? `${dirRel}/${sib}` : sib
            const sibSnippet = await readHeadUtf8(path.join(entryDir, sib)).catch(() => '')
            subPages.push({
              title: extractHtmlTitle(sibSnippet) || fallbackTitleForFile(sibRel, false),
              relPath: sibRel,
              fileName: sib,
            })
          }
        }
      } else if (!isRemote && (ext === '.md' || ext === '.markdown')) {
        const snippet = await readHeadUtf8(absolutePath, 4096).catch(() => '')
        title = extractMarkdownTitle(snippet) || title
      }

      return {
        ok: true,
        target: {
          targetKey: `source:${source.id}:${rel}`,
          projectId: input.projectId,
          sourceId: source.id,
          relPath: rel,
          host: execHost,
          rootDir: root,
          bundleDir,
          entryAbsPath: absolutePath,
          entryRelPath: rel,
          title,
          format,
          fileName,
          isBundle,
          subPages,
        },
      }
    }

    return { ok: false, error: '缺少产物标识' }
  }

  async createWebShare(input: CreateArtifactWebShareInput): Promise<ArtifactWebShareActionResult> {
    const resolved = await this.resolveWebShareTarget(input)
    if (!resolved.ok) return resolved
    try {
      const share = await this.webShare.createOrUpdateShare(resolved.target, {
        allowDownload: input.allowDownload !== false,
        accessCode: input.accessCode,
        expiresInMinutes: input.expiresInMinutes === undefined ? 24 * 60 : input.expiresInMinutes,
        preserveExpiry: input.preserveExpiry === true,
        lanAccessible: input.lanAccessible !== false,
      })
      return { ok: true, share }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  listWebShares(projectId?: string): ArtifactWebShareInfo[] {
    return this.webShare.listShares(projectId)
  }

  async revokeWebShare(token: string): Promise<{ ok: boolean; error?: string }> {
    const removed = await this.webShare.revokeShare(token)
    return removed ? { ok: true } : { ok: false, error: '分享链接不存在或已失效' }
  }

  async stopAllWebShares(): Promise<{ ok: boolean }> {
    await this.webShare.stopAll()
    return { ok: true }
  }
}
