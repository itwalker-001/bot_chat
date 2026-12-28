import fs from 'fs'
import path from 'path'
import type { BotSkillInfo, SkillMetaPatch } from '../../shared/ipc'
import type { MessageAttachment } from '../../shared/types'
import { AttachmentsStore } from './attachments-store'
import { ensurePiGuardExtensionFile } from './pi-guard-extension'
import { SkillsStore } from './skills-store'

export type BotDocKind = 'soul' | 'memory'

export class BotFileStore {
  private dataDir: string
  private readonly skillsStore: SkillsStore
  private readonly attachmentsStore: AttachmentsStore
  private watchers = new Map<string, fs.FSWatcher>()
  private projectWatchers = new Map<string, fs.FSWatcher>()
  private selfWriteSuppress = new Map<string, number>()
  private onExternalChange?: (ev: {
    hostId: string
    botId: string
    kind: BotDocKind
    content: string
  }) => void
  private onProjectMemoryChange?: (ev: {
    hostId: string
    projectId: string
    content: string
  }) => void

  constructor(
    dataDir: string,
    onExternalChange?: (ev: { hostId: string; botId: string; kind: BotDocKind; content: string }) => void,
    onProjectMemoryChange?: (ev: { hostId: string; projectId: string; content: string }) => void,
  ) {
    this.dataDir = dataDir
    this.onExternalChange = onExternalChange
    this.onProjectMemoryChange = onProjectMemoryChange
    this.skillsStore = new SkillsStore(() => this.dataDir)
    this.attachmentsStore = new AttachmentsStore(() => this.dataDir)
  }

  setDataDir(nextDataDir: string): void {
    this.closeAllWatchers()
    this.dataDir = nextDataDir
  }

  private assertSafeSegment(seg: string): string {
    if (!seg || seg.includes('..') || seg.includes('/') || seg.includes('\\')) {
      throw new Error(`Invalid path segment: ${seg}`)
    }
    return seg
  }

  getHostDir(hostId: string): string {
    return path.join(this.dataDir, 'hosts', this.assertSafeSegment(hostId))
  }

  getBotDir(hostId: string, botId: string): string {
    return path.join(this.getHostDir(hostId), 'bots', this.assertSafeSegment(botId))
  }

  getBotSkillsDir(hostId: string, botId: string): string {
    const botDir = this.getBotDir(hostId, botId)
    const dir = path.join(botDir, 'skills')
    fs.mkdirSync(dir, { recursive: true })
    this.skillsStore.ensureBuiltinBotSkills(botDir, dir)
    return dir
  }

  ensurePiGuardExtension(): string {
    return ensurePiGuardExtensionFile(this.dataDir)
  }

  getGlobalSkillsDir(): string {
    return this.skillsStore.getGlobalSkillsDir()
  }

  removeBotSkill(hostId: string, botId: string, skillPath: string): string {
    return this.skillsStore.removeSkillInDir(
      this.getBotSkillsDir(hostId, botId),
      skillPath,
      '仅允许删除当前 Bot 专属 skills 目录内的技能',
      '不能删除 skills 根目录',
    )
  }

  listBotSkills(hostId: string, botId: string): Array<{ name: string; description: string; path: string }> {
    return this.skillsStore.listSkillsInDir(this.getBotSkillsDir(hostId, botId))
  }

  listGlobalSkills(): Array<{ name: string; description: string; path: string }> {
    return this.skillsStore.listGlobalSkills()
  }

  removeGlobalSkill(skillPath: string): string {
    return this.skillsStore.removeGlobalSkill(skillPath)
  }

  importGlobalSkillFromPath(sourcePath: string): BotSkillInfo {
    return this.skillsStore.importGlobalSkillFromPath(sourcePath)
  }

  installGlobalSkillToBot(
    hostId: string,
    botId: string,
    globalSkillPath: string,
  ): { relTarget: string; skill: BotSkillInfo } {
    return this.skillsStore.installGlobalSkillToDir(this.getBotSkillsDir(hostId, botId), globalSkillPath)
  }

  updateGlobalSkillMeta(skillPath: string, patch: SkillMetaPatch): BotSkillInfo {
    return this.skillsStore.updateGlobalSkillMeta(skillPath, patch)
  }

  getAttachmentsDir(): string {
    return this.attachmentsStore.getAttachmentsDir()
  }

  inferMimeType(filePath: string, fallback = 'application/octet-stream'): string {
    return this.attachmentsStore.inferMimeType(filePath, fallback)
  }

  saveAttachmentFromPath(sourcePath: string): MessageAttachment {
    return this.attachmentsStore.saveAttachmentFromPath(sourcePath)
  }

  saveAttachmentFromBase64(input: { name: string; mimeType: string; base64: string }): MessageAttachment {
    return this.attachmentsStore.saveAttachmentFromBase64(input)
  }

  resolveAttachmentAssetPath(rawUrl: string): string | null {
    return this.attachmentsStore.resolveAttachmentAssetPath(rawUrl)
  }

  removeAttachmentFiles(paths: string[]): number {
    return this.attachmentsStore.removeAttachmentFiles(paths)
  }

  hydrateAttachmentPreview(att: MessageAttachment): MessageAttachment {
    return this.attachmentsStore.hydrateAttachmentPreview(att)
  }

  getGroupArtifactsDir(hostId: string, groupId: string): string {
    const dir = path.join(this.getHostDir(hostId), 'groups', this.assertSafeSegment(groupId), 'artifacts')
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  getProjectDir(hostId: string, projectId: string): string {
    const dir = path.join(this.getHostDir(hostId), 'projects', this.assertSafeSegment(projectId))
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  getProjectArtifactsDir(hostId: string, projectId: string): string {
    const dir = path.join(this.getProjectDir(hostId, projectId), 'artifacts')
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  private memoryPagePath(dir: string, name: string): string {
    if (!/^(?:MEMORY|[a-z0-9][a-z0-9-]{0,79})\.md$/.test(name)) {
      throw new Error('Invalid memory page name')
    }
    const target = path.join(dir, name)
    if (fs.existsSync(target) && !fs.lstatSync(target).isFile()) throw new Error('Invalid memory page type')
    return target
  }

  private ensureMemoryIndex(dir: string): void {
    const entry = path.join(dir, 'MEMORY.md')
    const marker = path.join(dir, '.wiki-initialized')
    if (fs.existsSync(marker)) return
    if (!fs.existsSync(entry)) fs.writeFileSync(entry, '# 记忆索引\n', 'utf-8')
    const content = fs.readFileSync(entry, 'utf-8')
    if (content.trim() && !/^# .*索引\n/.test(content)) {
      const legacy = path.join(dir, 'legacy-memory.md')
      if (fs.existsSync(legacy)) {
        if (fs.readFileSync(legacy, 'utf-8') !== content) throw new Error('Memory migration conflict: legacy-memory.md already exists')
      } else {
        fs.writeFileSync(legacy, content, { flag: 'wx' })
      }
      this.selfWriteSuppress.set(entry, Date.now() + 800)
      fs.writeFileSync(`${entry}.tmp`, '# 记忆索引\n\n- [原有记忆](legacy-memory.md)：迁移前的完整记忆，按需阅读。\n', 'utf-8')
      fs.renameSync(`${entry}.tmp`, entry)
    }
    fs.writeFileSync(marker, '', { flag: 'wx' })
  }

  listMemoryPages(hostId: string, scope: 'bot' | 'project', id: string): string[] {
    if (scope !== 'bot' && scope !== 'project') throw new Error('Invalid memory scope')
    const dir = scope === 'bot' ? this.getBotDir(hostId, id) : this.getProjectDir(hostId, id)
    this.ensureMemoryIndex(dir)
    const names = fs.readdirSync(dir).filter((name) => /^(?:MEMORY|[a-z0-9][a-z0-9-]{0,79})\.md$/.test(name) && fs.lstatSync(path.join(dir, name)).isFile())
    const index = fs.readFileSync(path.join(dir, 'MEMORY.md'), 'utf-8')
    const ordered = [...index.matchAll(/\]\(([a-z0-9-]+\.md)\)/g)].map((match) => match[1])
    const rest = names.filter((name) => name !== 'MEMORY.md')
    return ['MEMORY.md', ...ordered.filter((name, i) => rest.includes(name) && ordered.indexOf(name) === i), ...rest.filter((name) => !ordered.includes(name)).sort()]
  }

  readMemoryPage(hostId: string, scope: 'bot' | 'project', id: string, name: string): string {
    const dir = scope === 'bot' ? this.getBotDir(hostId, id) : this.getProjectDir(hostId, id)
    this.ensureMemoryIndex(dir)
    return fs.readFileSync(this.memoryPagePath(dir, name), 'utf-8')
  }

  writeMemoryPage(hostId: string, scope: 'bot' | 'project', id: string, name: string, content: string): void {
    const dir = scope === 'bot' ? this.getBotDir(hostId, id) : this.getProjectDir(hostId, id)
    this.ensureMemoryIndex(dir)
    const filePath = this.memoryPagePath(dir, name)
    this.selfWriteSuppress.set(filePath, Date.now() + 800)
    fs.writeFileSync(`${filePath}.tmp`, content, 'utf-8')
    fs.renameSync(`${filePath}.tmp`, filePath)
  }

  deleteMemoryPage(hostId: string, scope: 'bot' | 'project', id: string, name: string): void {
    if (name === 'MEMORY.md') throw new Error('Cannot delete memory index')
    const dir = scope === 'bot' ? this.getBotDir(hostId, id) : this.getProjectDir(hostId, id)
    fs.unlinkSync(this.memoryPagePath(dir, name))
  }

  writeLegacyMemory(hostId: string, scope: 'bot' | 'project', id: string, content: string): void {
    this.listMemoryPages(hostId, scope, id)
    this.writeMemoryPage(hostId, scope, id, 'legacy-memory.md', content)
    const index = this.readMemoryPage(hostId, scope, id, 'MEMORY.md')
    if (!index.includes('](legacy-memory.md)')) {
      this.writeMemoryPage(hostId, scope, id, 'MEMORY.md', `${index.trimEnd()}\n\n- [原有记忆](legacy-memory.md)：迁移前的完整记忆，按需阅读。\n`)
    }
  }

  getMemoryDir(hostId: string, scope: 'bot' | 'project', id: string): string {
    return scope === 'bot' ? this.getBotDir(hostId, id) : this.getProjectDir(hostId, id)
  }

  getProjectMemoryPath(hostId: string, projectId: string): string {
    return path.join(this.getProjectDir(hostId, projectId), 'MEMORY.md')
  }

  readProjectMemory(hostId: string, projectId: string): string {
    const filePath = this.getProjectMemoryPath(hostId, projectId)
    try {
      if (fs.existsSync(filePath)) {
        return fs.readFileSync(filePath, 'utf-8')
      }
    } catch {
      // ignore
    }
    return ''
  }

  writeProjectMemory(hostId: string, projectId: string, content: string): void {
    const filePath = this.getProjectMemoryPath(hostId, projectId)
    this.selfWriteSuppress.set(filePath, Date.now() + 800)
    const tmp = `${filePath}.tmp`
    fs.writeFileSync(tmp, content, 'utf-8')
    fs.renameSync(tmp, filePath)
  }

  watchHostProjects(hostId: string, projectIds: string[]): void {
    for (const watcher of this.projectWatchers.values()) {
      try {
        watcher.close()
      } catch {
        // ignore
      }
    }
    this.projectWatchers.clear()
    for (const projectId of projectIds) {
      const projDir = this.getProjectDir(hostId, projectId)
      try {
        const watcher = fs.watch(projDir, (_eventType, filename) => {
          if (filename !== 'MEMORY.md') return
          const fullPath = path.join(projDir, 'MEMORY.md')
          const suppressUntil = this.selfWriteSuppress.get(fullPath) ?? 0
          if (Date.now() < suppressUntil) return
          if (!fs.existsSync(fullPath)) return
          try {
            const content = fs.readFileSync(fullPath, 'utf-8')
            this.onProjectMemoryChange?.({ hostId, projectId, content })
          } catch {
            // ignore transient read error
          }
        })
        this.projectWatchers.set(`${hostId}:${projectId}`, watcher)
      } catch {
        // ignore
      }
    }
  }

  private getDocPath(hostId: string, botId: string, kind: BotDocKind): string {
    const fileName = kind === 'soul' ? 'SOUL.md' : 'MEMORY.md'
    return path.join(this.getBotDir(hostId, botId), fileName)
  }

  ensureBotWorkspace(hostId: string, botId: string, defaultSoul = '', defaultMemory = ''): void {
    const botDir = this.getBotDir(hostId, botId)
    fs.mkdirSync(path.join(botDir, 'sessions'), { recursive: true })
    fs.mkdirSync(path.join(botDir, 'skills'), { recursive: true })
    const soulPath = this.getDocPath(hostId, botId, 'soul')
    const memPath = this.getDocPath(hostId, botId, 'memory')
    if (!fs.existsSync(soulPath)) {
      fs.writeFileSync(soulPath, defaultSoul, 'utf-8')
    }
    if (!fs.existsSync(memPath)) {
      fs.writeFileSync(memPath, defaultMemory, 'utf-8')
    }
  }

  cloneBotWorkspace(
    hostId: string,
    sourceBotId: string,
    targetBotId: string,
    fallbackSoul = '',
    fallbackMemory = '',
  ): { soul: string; memory: string } {
    const sourcePages = this.listMemoryPages(hostId, 'bot', sourceBotId)
    const soul = this.readDoc(hostId, sourceBotId, 'soul') || fallbackSoul
    const memory = this.readDoc(hostId, sourceBotId, 'memory') || fallbackMemory
    this.ensureBotWorkspace(hostId, targetBotId, soul, memory)
    const srcBotDir = this.getBotDir(hostId, sourceBotId)
    const dstBotDir = this.getBotDir(hostId, targetBotId)
    for (const name of sourcePages) {
      if (name !== 'MEMORY.md') {
        fs.copyFileSync(path.join(srcBotDir, name), path.join(dstBotDir, name))
      }
    }
    const dstMarker = path.join(dstBotDir, '.wiki-initialized')
    fs.writeFileSync(dstMarker, '', { flag: 'w' })
    const srcSkillsDir = path.join(srcBotDir, 'skills')
    const dstSkillsDir = path.join(dstBotDir, 'skills')
    try {
      if (fs.existsSync(srcSkillsDir)) {
        fs.cpSync(srcSkillsDir, dstSkillsDir, { recursive: true, force: true })
      }
      const srcMarker = path.join(srcBotDir, '.builtin-skills-seeded')
      if (fs.existsSync(srcMarker)) {
        fs.copyFileSync(srcMarker, path.join(dstBotDir, '.builtin-skills-seeded'))
      }
    } catch {
      // Non-fatal: continue even if copying optional skills fails
    }
    return { soul, memory }
  }

  readDoc(hostId: string, botId: string, kind: BotDocKind): string {
    const filePath = this.getDocPath(hostId, botId, kind)
    try {
      if (fs.existsSync(filePath)) {
        return fs.readFileSync(filePath, 'utf-8')
      }
    } catch {
      // Ignore read errors
    }
    return ''
  }

  writeDoc(hostId: string, botId: string, kind: BotDocKind, content: string): void {
    const botDir = this.getBotDir(hostId, botId)
    fs.mkdirSync(botDir, { recursive: true })
    const filePath = this.getDocPath(hostId, botId, kind)
    this.selfWriteSuppress.set(filePath, Date.now() + 800)
    const tmp = `${filePath}.tmp`
    fs.writeFileSync(tmp, content, 'utf-8')
    fs.renameSync(tmp, filePath)
  }

  readAllDocs(hostId: string, botIds: string[]): { soul: Record<string, string>; memory: Record<string, string> } {
    const soul: Record<string, string> = {}
    const memory: Record<string, string> = {}
    for (const botId of botIds) {
      soul[botId] = this.readDoc(hostId, botId, 'soul')
      memory[botId] = this.readDoc(hostId, botId, 'memory')
    }
    return { soul, memory }
  }

  watchHostBots(hostId: string, botIds: string[]): void {
    this.closeAllWatchers()
    for (const botId of botIds) {
      const botDir = this.getBotDir(hostId, botId)
      if (!fs.existsSync(botDir)) continue
      try {
        const watcher = fs.watch(botDir, (_eventType, filename) => {
          if (filename !== 'SOUL.md' && filename !== 'MEMORY.md') return
          const kind: BotDocKind = filename === 'SOUL.md' ? 'soul' : 'memory'
          const fullPath = path.join(botDir, filename)
          const suppressUntil = this.selfWriteSuppress.get(fullPath) ?? 0
          if (Date.now() < suppressUntil) return
          if (!fs.existsSync(fullPath)) return
          try {
            const content = fs.readFileSync(fullPath, 'utf-8')
            this.onExternalChange?.({ hostId, botId, kind, content })
          } catch {
            // Ignore transient read error during external atomic rename
          }
        })
        this.watchers.set(`${hostId}:${botId}`, watcher)
      } catch {
        // Ignore watch errors on unsupported filesystems
      }
    }
  }

  removeBotWorkspace(hostId: string, botId: string): void {
    const key = `${hostId}:${botId}`
    this.watchers.get(key)?.close()
    this.watchers.delete(key)
    const botDir = this.getBotDir(hostId, botId)
    if (fs.existsSync(botDir)) {
      fs.rmSync(botDir, { recursive: true, force: true })
    }
  }

  removeHostDir(hostId: string): void {
    this.closeAllWatchers()
    const hostDir = this.getHostDir(hostId)
    if (fs.existsSync(hostDir)) {
      fs.rmSync(hostDir, { recursive: true, force: true })
    }
  }

  closeAllWatchers(): void {
    for (const watcher of this.watchers.values()) {
      try {
        watcher.close()
      } catch {
        // Ignore close error
      }
    }
    this.watchers.clear()
    for (const watcher of this.projectWatchers.values()) {
      try {
        watcher.close()
      } catch {
        // Ignore close error
      }
    }
    this.projectWatchers.clear()
  }
}
