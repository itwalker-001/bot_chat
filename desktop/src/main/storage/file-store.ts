import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { buildAttachmentAssetUrl, parseAttachmentAssetFileName } from '../../shared/bot-asset'
import type { BotSkillInfo, SkillMetaPatch } from '../../shared/ipc'
import type { MessageAttachment } from '../../shared/types'

export type BotDocKind = 'soul' | 'memory'

const BUILTIN_FIND_SKILLS_MD = `---
name: find-skills
displayName: 技能发现与安装
description: Helps users discover and install agent skills from the open skills ecosystem (skills.sh / npx skills) into the target skills directory.
category: 研发
author: BotChat
icon: sparkles
color: indigo
---

# Find Skills

This skill helps you discover and install skills from the open agent skills ecosystem (\`skills.sh\` / \`npx skills\`) directly into the target skills directory.

## When to Use This Skill

Use this skill when the user:
- Asks "how do I do X" where X is a common task that might have an existing skill
- Says "find a skill for X", "is there a skill for X", or "install <skill-name>"
- Expresses interest in extending capabilities with reusable skills

## Step 1: Search for Skills

Use the \`skills\` CLI in non-interactive mode to search by keyword:

\`\`\`bash
npx -y skills find <query>
\`\`\`

Examples:
- \`npx -y skills find react performance\`
- \`npx -y skills find pr review\`
- \`npx -y skills find ui design\`

The command returns matching skills in the format \`<owner/repo@skill>\` along with their \`skills.sh\` URLs.

## Step 2: Install & Enrich Metadata

**IMPORTANT**: Never install into system global directories (\`~/.pi/agent/skills\`, \`~/.claude/skills\`, \`~/.codex/skills\`) and never pass \`-g\` / \`--global\`. Always install into the target skills directory specified by your system prompt (\`<TARGET_SKILLS_DIR>\`, e.g., global skill library for Skill Curator or \`$BOT_CHAT_SKILLS_DIR\` for a regular Bot).

Recommended installation flow:

1. Create a temporary working directory and download the skill using \`npx -y skills add <owner/repo@skill> -y\` (or \`git clone --depth 1 https://github.com/<owner>/<repo>.git\`).
2. Locate the target skill folder containing \`SKILL.md\` (and any companion \`references/\`, \`scripts/\`, or asset files).
3. Copy that entire skill folder into \`<TARGET_SKILLS_DIR>/<skill-name>/\` so that \`<TARGET_SKILLS_DIR>/<skill-name>/SKILL.md\` exists.
4. Clean up the temporary directory.
5. Ensure \`<TARGET_SKILLS_DIR>/<skill-name>/SKILL.md\` YAML frontmatter contains complete display & source metadata (preserving original body):
   - \`name\`: kebab-case identifier matching the folder name
   - \`displayName\`: concise Chinese display name (e.g. \`SVG Logo 设计\`)
   - \`description\`: clear 1-2 sentence Chinese summary
   - \`category\`: concise Chinese category label (drives dynamic tabs)
   - \`author\`: original owner/organization (e.g. \`<owner>\`)
   - \`sourceUrl\`: original Git repository URL (e.g. \`https://github.com/<owner>/<repo>\`)
   - \`icon\`: one of \`code\`, \`pen\`, \`file\`, \`terminal\`, \`database\`, \`sparkles\`, \`layout\`, \`shield\`, \`wrench\`, \`globe\`, \`palette\`, \`cpu\`, \`layers\`, \`book\`, \`zap\`
   - \`color\`: one of \`emerald\`, \`amber\`, \`sky\`, \`violet\`, \`rose\`, \`slate\`, \`teal\`, \`indigo\`, \`orange\`

## Step 3: Report to the User

After installing (or when presenting search candidates):
- List the skill display name, identifier, brief description, category, and original Git repository (\`sourceUrl\`)
- Confirm the exact installed path
`

export class BotFileStore {
  private dataDir: string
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
    this.ensureBuiltinBotSkills(botDir, dir)
    return dir
  }

  private ensureBuiltinBotSkills(botDir: string, skillsDir: string): void {
    const markerPath = path.join(botDir, '.builtin-skills-seeded')
    if (fs.existsSync(markerPath)) return
    try {
      const targetDir = path.join(skillsDir, 'find-skills')
      const targetFile = path.join(targetDir, 'SKILL.md')
      if (!fs.existsSync(targetFile)) {
        fs.mkdirSync(targetDir, { recursive: true })
        fs.writeFileSync(targetFile, BUILTIN_FIND_SKILLS_MD, 'utf-8')
      }
      fs.writeFileSync(markerPath, 'find-skills\n', 'utf-8')
    } catch {
      // Non-fatal: continue if filesystem is read-only
    }
  }

  ensurePiGuardExtension(): string {
    const runtimeDir = path.join(this.dataDir, 'runtime')
    fs.mkdirSync(runtimeDir, { recursive: true })
    const extPath = path.join(runtimeDir, 'bot-chat-guard.mjs')
    const source = String.raw`// Auto-generated by Bot Chat — Per-Bot tool approval guard for Pi RPC
const SAFE_READ_TOOLS = new Set(['read', 'grep', 'find', 'ls']);
const INTERACTIVE_QUESTION_TOOLS = new Set(['ask_user_question', 'ask_question']);

function parsePolicy() {
  const fallback = { mode: 'allow-read-ask-write', allowTools: ['read', 'grep', 'find', 'ls'], denyTools: [] };
  try {
    if (process.env.BOT_CHAT_TOOL_POLICY) {
      const parsed = JSON.parse(process.env.BOT_CHAT_TOOL_POLICY);
      return {
        mode: parsed.mode || fallback.mode,
        allowTools: Array.isArray(parsed.allowTools) ? parsed.allowTools : fallback.allowTools,
        denyTools: Array.isArray(parsed.denyTools) ? parsed.denyTools : [],
      };
    }
  } catch {}
  return fallback;
}

function summarizeInput(toolName, input) {
  if (!input || typeof input !== 'object') return toolName;
  if (typeof input.command === 'string') return input.command.slice(0, 320);
  if (typeof input.path === 'string') return input.path;
  if (typeof input.file_path === 'string') return input.file_path;
  try {
    return JSON.stringify(input).slice(0, 320);
  } catch {
    return toolName;
  }
}

function targetsGlobalSkills(toolName, input) {
  if (!input || typeof input !== 'object') return false;
  if (!['write', 'edit', 'bash'].includes(toolName)) return false;
  const text = [input.path, input.file_path, input.command]
    .filter((v) => typeof v === 'string')
    .join(' ')
    .replaceAll('\\', '/');
  if (!text) return false;
  const re = new RegExp(
    '(?:~|/home/[^/\\s]+|/Users/[^/\\s]+|[A-Za-z]:/Users/[^/\\s]+|%USERPROFILE%|\\$HOME)?/\\.(?:pi/agent|claude|codex)/skills(?:/|$|\\s|[\'"])',
    'i',
  );
  return re.test(text);
}

function targetsManagedWiki(toolName, input) {
  if (!input || typeof input !== 'object') return false;
  let roots = [];
  try { roots = JSON.parse(process.env.BOT_CHAT_WIKI_INDEX_PATHS || '[]'); } catch {}
  const dirs = roots.filter((p) => typeof p === 'string' && /[/\\]MEMORY\.md$/.test(p))
    .map((p) => p.replaceAll('\\', '/').slice(0, -'MEMORY.md'.length));
  if (!dirs.length) return false;
  const isWikiPath = (p) => dirs.some((dir) => p.replaceAll('\\', '/').startsWith(dir) &&
    /^[a-z0-9-]+\.md$/i.test(p.replaceAll('\\', '/').slice(dir.length)));
  if (toolName === 'write' || toolName === 'edit') {
    return isWikiPath(String(input.path || input.file_path || ''));
  }
  if (toolName === 'bash') {
    const cmd = String(input.command || '').replaceAll('\\', '/');
    return dirs.some((dir) => cmd.includes(dir) &&
      /(?:>|>>|\btee\b|\bcp\b|\bmv\b|\brm\b|\btouch\b|writeFile)/i.test(cmd));
  }
  return false;
}

function targetsMemoryFile(toolName, input) {
  if (!input || typeof input !== 'object') return false;
  if (toolName === 'write' || toolName === 'edit') {
    const p = String(input.path || input.file_path || '').trim().replaceAll('\\', '/').toLowerCase();
    return p === 'memory.md' || p.endsWith('/memory.md');
  }
  if (toolName === 'bash') {
    const cmd = String(input.command || '').replaceAll('\\', '/');
    const re = new RegExp(
      '(?:>|>>|\\btee\\b|\\bcp\\b|\\bmv\\b|\\btouch\\b|writeFile)[^\\n]*?(?:^|[\\s"\'/])MEMORY\\.md(?:$|[\\s"\';&|])',
      'i',
    );
    return re.test(cmd);
  }
  return false;
}

function targetsSoulFile(toolName, input) {
  if (!input || typeof input !== 'object') return false;
  if (toolName === 'write' || toolName === 'edit') {
    const p = String(input.path || input.file_path || '').trim().replaceAll('\\', '/').toLowerCase();
    return p === 'soul.md' || p.endsWith('/soul.md');
  }
  if (toolName === 'bash') {
    const cmd = String(input.command || '').replaceAll('\\', '/');
    const re = new RegExp(
      '(?:>|>>|\\btee\\b|\\bcp\\b|\\bmv\\b|\\btouch\\b|writeFile)[^\\n]*?(?:^|[\\s"\'/])SOUL\\.md(?:$|[\\s"\';&|])',
      'i',
    );
    return re.test(cmd);
  }
  return false;
}

export default function (pi) {
  const policy = parsePolicy();
  const allowSet = new Set(policy.allowTools);
  const denySet = new Set(policy.denyTools);
  const sessionAllowedTools = new Set();
  const botSkillsDir = process.env.BOT_CHAT_SKILLS_DIR || '';

  pi.on('tool_call', async (event, ctx) => {
    const toolName = String(event.toolName || '');
    if (targetsMemoryFile(toolName, event.input) || targetsManagedWiki(toolName, event.input)) {
      return {
        block: true,
        reason: '禁止在项目目录直接写入 MEMORY.md。请读取记忆索引后，使用 <bot_chat_wiki_page scope="bot|project" file="page-name.md">页面 Markdown</bot_chat_wiki_page> 按页提交更新，由桌面端托管保存。',
      };
    }
    if (targetsSoulFile(toolName, event.input)) {
      return {
        block: true,
        reason: '禁止在项目目录直接写入 SOUL.md。请将合并整理后的完整 Markdown 内容包裹在 <bot_chat_soul>...</bot_chat_soul> 标签内输出，由桌面端自动托管保存。',
      };
    }
    if (botSkillsDir && targetsGlobalSkills(toolName, event.input)) {
      return {
        block: true,
        reason: '禁止安装或写入全局 skills 目录（如 ~/.pi/agent/skills、~/.claude/skills、~/.codex/skills）。请将技能安装到当前 Bot 专属目录：' + botSkillsDir + '/<skill-name>/',
      };
    }
    if (denySet.has(toolName)) {
      return { block: true, reason: '工具 "' + toolName + '" 已被该 Bot 的权限策略禁止执行。' };
    }
    if (INTERACTIVE_QUESTION_TOOLS.has(toolName)) {
      return;
    }
    if (policy.mode === 'allow-all') {
      return;
    }
    if (allowSet.has(toolName) || sessionAllowedTools.has(toolName)) {
      return;
    }
    if (policy.mode === 'allow-read-ask-write' && SAFE_READ_TOOLS.has(toolName)) {
      return;
    }
    const detail = summarizeInput(toolName, event.input);
    const cwd = typeof process.cwd === 'function' ? process.cwd() : '';
    if (ctx?.ui?.select) {
      const choice = await ctx.ui.select(
        '[BOT_CHAT_APPROVAL]' + JSON.stringify({ tool: toolName, command: detail, cwd }),
        ['allow_once', 'allow_session', 'reject_once'],
      );
      if (choice === 'allow_session') {
        sessionAllowedTools.add(toolName);
        return;
      }
      if (choice === 'allow_once') {
        return;
      }
      return { block: true, reason: '用户已拒绝执行工具 "' + toolName + '"。' };
    }
    if (!ctx?.ui?.confirm) {
      return;
    }
    const ok = await ctx.ui.confirm('允许执行工具 ' + toolName + '？', detail);
    if (!ok) {
      return { block: true, reason: '用户已拒绝执行工具 "' + toolName + '"。' };
    }
  });
}
`
    try {
      const existing = fs.existsSync(extPath) ? fs.readFileSync(extPath, 'utf-8') : ''
      if (existing !== source) {
        fs.writeFileSync(extPath, source, 'utf-8')
      }
    } catch {
      fs.writeFileSync(extPath, source, 'utf-8')
    }
    return extPath
  }

  getGlobalSkillsDir(): string {
    const dir = path.join(this.dataDir, 'skills')
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  private parseSkillInfo(skillMdPath: string, fallbackName: string): BotSkillInfo {
    const raw = fs.readFileSync(skillMdPath, 'utf-8')
    const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/)
    let name = fallbackName.replace(/\.md$/, '')
    let description = ''
    let displayName: string | undefined
    let category: string | undefined
    let author: string | undefined
    let icon: string | undefined
    let color: string | undefined
    let sourceUrl: string | undefined
    const readField = (body: string, key: string): string | undefined => {
      const m = body.match(new RegExp(`^${key}:[ \\t]*(.*)$`, 'm'))
      if (!m) return undefined
      const first = m[1].trim()
      // YAML block scalars (`>`, `|`, `>-` ...): gather the indented continuation lines.
      if (/^[>|][+-]?$/.test(first)) {
        const rest = body.slice((m.index ?? 0) + m[0].length).split(/\r?\n/).slice(1)
        const lines: string[] = []
        for (const line of rest) {
          if (line.trim() && !/^\s/.test(line)) break
          lines.push(line.trim())
        }
        const folded = first.startsWith('>')
        const joined = lines.join(folded ? ' ' : '\n').replace(/\s+$/, '').replace(/ {2,}/g, ' ')
        return joined.trim() || undefined
      }
      const val = first.replace(/^['"]|['"]$/g, '').trim()
      return val || undefined
    }
    if (fmMatch) {
      const body = fmMatch[1]
      name = readField(body, 'name') ?? name
      description = readField(body, 'description') ?? ''
      displayName = readField(body, 'displayName') ?? readField(body, 'display_name') ?? readField(body, 'title')
      category = readField(body, 'category')
      author = readField(body, 'author')
      icon = readField(body, 'icon')
      color = readField(body, 'color')
      sourceUrl =
        readField(body, 'sourceUrl') ??
        readField(body, 'source_url') ??
        readField(body, 'repository') ??
        readField(body, 'repo') ??
        readField(body, 'git') ??
        readField(body, 'source')
    }
    let updatedAt: number | undefined
    try {
      updatedAt = Math.round(fs.statSync(skillMdPath).mtimeMs)
    } catch {
      // ignore stat errors
    }
    return {
      name,
      description,
      path: skillMdPath,
      ...(displayName ? { displayName } : {}),
      ...(category ? { category } : {}),
      ...(author ? { author } : {}),
      ...(icon ? { icon } : {}),
      ...(color ? { color } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(updatedAt ? { updatedAt } : {}),
    }
  }

  private listSkillsInDir(dir: string): BotSkillInfo[] {
    const results: BotSkillInfo[] = []
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        // Dirent.isDirectory() is false for symlinks (e.g. `npx skills` links), so stat through them.
        let isDir = entry.isDirectory()
        if (!isDir && entry.isSymbolicLink()) {
          try {
            isDir = fs.statSync(path.join(dir, entry.name)).isDirectory()
          } catch {
            continue
          }
        }
        const skillMdPath = isDir
          ? path.join(dir, entry.name, 'SKILL.md')
          : entry.name.endsWith('.md')
            ? path.join(dir, entry.name)
            : ''
        if (!skillMdPath || !fs.existsSync(skillMdPath)) continue
        results.push(this.parseSkillInfo(skillMdPath, entry.name))
      }
    } catch {
      // ignore read errors
    }
    return results.sort((a, b) => (a.displayName || a.name).localeCompare(b.displayName || b.name, 'zh-CN'))
  }

  private resolveSkillEntry(
    rootDir: string,
    skillPath: string,
    outsideError: string,
  ): { target: string; isDir: boolean; entryName: string; relTarget: string } {
    const resolvedRoot = path.resolve(rootDir)
    const resolved = path.resolve(skillPath)
    if (!resolved.startsWith(resolvedRoot + path.sep)) {
      throw new Error(outsideError)
    }
    const target =
      path.basename(resolved) === 'SKILL.md' && path.dirname(resolved) !== resolvedRoot
        ? path.dirname(resolved)
        : resolved
    if (target === resolvedRoot) {
      throw new Error('不能操作 skills 根目录')
    }
    if (!fs.existsSync(target)) {
      throw new Error('目标技能文件或目录不存在')
    }
    const stat = fs.statSync(target)
    const entryName = path.basename(target)
    const relTarget = path.relative(resolvedRoot, target).split(path.sep).join('/')
    return { target, isDir: stat.isDirectory(), entryName, relTarget }
  }

  private copySkillEntry(
    srcTarget: string,
    isDir: boolean,
    destRootDir: string,
    entryName: string,
  ): BotSkillInfo {
    const resolvedDestRoot = path.resolve(destRootDir)
    const destTarget = path.resolve(resolvedDestRoot, entryName)
    if (!destTarget.startsWith(resolvedDestRoot + path.sep)) {
      throw new Error('非法的技能目标路径')
    }
    if (path.resolve(srcTarget) !== destTarget) {
      if (fs.existsSync(destTarget)) {
        fs.rmSync(destTarget, { recursive: true, force: true })
      }
      if (isDir) {
        fs.cpSync(srcTarget, destTarget, { recursive: true })
      } else {
        fs.copyFileSync(srcTarget, destTarget)
      }
    }
    const skillMdPath = isDir ? path.join(destTarget, 'SKILL.md') : destTarget
    if (!fs.existsSync(skillMdPath)) {
      throw new Error('技能目录中未找到 SKILL.md')
    }
    return this.parseSkillInfo(skillMdPath, entryName)
  }

  removeBotSkill(hostId: string, botId: string, skillPath: string): string {
    const skillsDir = path.resolve(this.getBotSkillsDir(hostId, botId))
    const resolved = path.resolve(skillPath)
    if (!resolved.startsWith(skillsDir + path.sep)) {
      throw new Error('仅允许删除当前 Bot 专属 skills 目录内的技能')
    }
    // If skillPath points to <skillsDir>/<skill-name>/SKILL.md, remove the parent skill directory
    const target =
      path.basename(resolved) === 'SKILL.md' && path.dirname(resolved) !== skillsDir
        ? path.dirname(resolved)
        : resolved
    if (target === skillsDir) {
      throw new Error('不能删除 skills 根目录')
    }
    const relTarget = path.relative(skillsDir, target).split(path.sep).join('/')
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true })
    }
    return relTarget
  }

  listBotSkills(hostId: string, botId: string): Array<{ name: string; description: string; path: string }> {
    return this.listSkillsInDir(this.getBotSkillsDir(hostId, botId))
  }

  listGlobalSkills(): Array<{ name: string; description: string; path: string }> {
    return this.listSkillsInDir(this.getGlobalSkillsDir())
  }

  removeGlobalSkill(skillPath: string): string {
    const globalDir = path.resolve(this.getGlobalSkillsDir())
    const resolved = path.resolve(skillPath)
    if (!resolved.startsWith(globalDir + path.sep)) {
      throw new Error('仅允许删除全局技能库目录内的技能')
    }
    const target =
      path.basename(resolved) === 'SKILL.md' && path.dirname(resolved) !== globalDir
        ? path.dirname(resolved)
        : resolved
    if (target === globalDir) {
      throw new Error('不能删除全局技能库根目录')
    }
    const relTarget = path.relative(globalDir, target).split(path.sep).join('/')
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true })
    }
    return relTarget
  }

  private detectGitOriginUrl(dir: string): string | undefined {
    try {
      const gitConfigPath = path.join(dir, '.git', 'config')
      if (!fs.existsSync(gitConfigPath)) return undefined
      const raw = fs.readFileSync(gitConfigPath, 'utf-8')
      const originSection = raw.match(/\[remote\s+"origin"\]([\s\S]*?)(?:\n\[|$)/)
      const urlMatch = originSection?.[1]?.match(/^\s*url\s*=\s*(.+)$/m)
      const rawUrl = urlMatch?.[1]?.trim()
      if (!rawUrl) return undefined
      // Normalize git@host:owner/repo.git -> https://host/owner/repo
      const sshMatch = rawUrl.match(/^git@([^:]+):(.+?)(?:\.git)?$/)
      if (sshMatch) {
        return `https://${sshMatch[1]}/${sshMatch[2]}`
      }
      return rawUrl.replace(/\.git$/, '')
    } catch {
      return undefined
    }
  }

  importGlobalSkillFromPath(sourcePath: string): BotSkillInfo {
    const resolved = path.resolve(sourcePath)
    if (!fs.existsSync(resolved)) {
      throw new Error('所选路径不存在')
    }
    const stat = fs.statSync(resolved)
    const globalDir = this.getGlobalSkillsDir()
    if (stat.isDirectory()) {
      const skillMd = path.join(resolved, 'SKILL.md')
      if (!fs.existsSync(skillMd)) {
        throw new Error('所选目录中未找到 SKILL.md，请选择包含 SKILL.md 的技能目录')
      }
      const entryName = path.basename(resolved)
      const imported = this.copySkillEntry(resolved, true, globalDir, entryName)
      if (!imported.sourceUrl) {
        const detectedGit = this.detectGitOriginUrl(resolved)
        if (detectedGit) {
          return this.updateGlobalSkillMeta(imported.path, { sourceUrl: detectedGit })
        }
      }
      return imported
    }
    if (stat.isFile() && resolved.endsWith('.md')) {
      if (path.basename(resolved) === 'SKILL.md') {
        const parentDir = path.dirname(resolved)
        const imported = this.copySkillEntry(parentDir, true, globalDir, path.basename(parentDir))
        if (!imported.sourceUrl) {
          const detectedGit = this.detectGitOriginUrl(parentDir)
          if (detectedGit) {
            return this.updateGlobalSkillMeta(imported.path, { sourceUrl: detectedGit })
          }
        }
        return imported
      }
      return this.copySkillEntry(resolved, false, globalDir, path.basename(resolved))
    }
    throw new Error('请选择包含 SKILL.md 的技能目录或 .md 技能文件')
  }

  installGlobalSkillToBot(
    hostId: string,
    botId: string,
    globalSkillPath: string,
  ): { relTarget: string; skill: BotSkillInfo } {
    const globalDir = this.getGlobalSkillsDir()
    const { target, isDir, entryName, relTarget } = this.resolveSkillEntry(
      globalDir,
      globalSkillPath,
      '仅允许从全局技能库安装技能',
    )
    const skill = this.copySkillEntry(target, isDir, this.getBotSkillsDir(hostId, botId), entryName)
    return { relTarget, skill }
  }

  updateGlobalSkillMeta(skillPath: string, patch: SkillMetaPatch): BotSkillInfo {
    const globalDir = this.getGlobalSkillsDir()
    const { target, isDir, entryName } = this.resolveSkillEntry(
      globalDir,
      skillPath,
      '仅允许编辑全局技能库目录内的技能元数据',
    )
    const skillMdPath = isDir ? path.join(target, 'SKILL.md') : target
    if (!fs.existsSync(skillMdPath)) {
      throw new Error('技能目录中未找到 SKILL.md')
    }
    const raw = fs.readFileSync(skillMdPath, 'utf-8')
    const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/)
    const current = this.parseSkillInfo(skillMdPath, entryName)
    const formatYamlValue = (val: string): string => {
      const cleaned = val.replace(/\r?\n/g, ' ').trim()
      if (!cleaned) return ''
      return /[:#"'[\]{},&*?|>!%@`]/.test(cleaned) ? JSON.stringify(cleaned) : cleaned
    }
    const fieldMap: Array<[keyof SkillMetaPatch, string]> = [
      ['displayName', 'displayName'],
      ['description', 'description'],
      ['category', 'category'],
      ['author', 'author'],
      ['icon', 'icon'],
      ['color', 'color'],
      ['sourceUrl', 'sourceUrl'],
    ]

    let nextContent: string
    if (fmMatch) {
      const lines = fmMatch[1].split(/\r?\n/)
      for (const [patchKey, yamlKey] of fieldMap) {
        if (!(patchKey in patch)) continue
        const rawVal = patch[patchKey]
        const formatted = rawVal !== undefined ? formatYamlValue(rawVal) : ''
        const keyRe =
          yamlKey === 'displayName'
            ? /^(?:displayName|display_name|title):\s*/
            : yamlKey === 'sourceUrl'
              ? /^(?:sourceUrl|source_url|repository|repo|git|source):\s*/
              : new RegExp(`^${yamlKey}:\\s*`)
        const idx = lines.findIndex((l) => keyRe.test(l))
        if (!formatted) {
          if (idx >= 0) lines.splice(idx, 1)
        } else if (idx >= 0) {
          lines[idx] = `${yamlKey}: ${formatted}`
        } else {
          lines.push(`${yamlKey}: ${formatted}`)
        }
      }
      const rest = raw.slice(fmMatch[0].length)
      nextContent = `---\n${lines.join('\n')}\n---\n${rest}`
    } else {
      const lines = [`name: ${formatYamlValue(current.name)}`]
      for (const [patchKey, yamlKey] of fieldMap) {
        const rawVal = patch[patchKey]
        if (rawVal === undefined) continue
        const formatted = formatYamlValue(rawVal)
        if (formatted) lines.push(`${yamlKey}: ${formatted}`)
      }
      nextContent = `---\n${lines.join('\n')}\n---\n\n${raw}`
    }
    fs.writeFileSync(skillMdPath, nextContent, 'utf-8')
    return this.parseSkillInfo(skillMdPath, entryName)
  }

  getAttachmentsDir(): string {
    const dir = path.join(this.dataDir, 'attachments')
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  inferMimeType(filePath: string, fallback = 'application/octet-stream'): string {
    const ext = path.extname(filePath).toLowerCase()
    const map: Record<string, string> = {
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
    return map[ext] || fallback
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
    const attachmentsDir = path.resolve(this.dataDir, 'attachments')
    const resolved = path.resolve(attachmentsDir, fileName)
    const rel = path.relative(attachmentsDir, resolved)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null
    return resolved
  }

  removeAttachmentFiles(paths: string[]): number {
    if (!paths.length) return 0
    const attachmentsDir = path.resolve(this.dataDir, 'attachments')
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
      const attachmentsDir = path.resolve(this.dataDir, 'attachments')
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
