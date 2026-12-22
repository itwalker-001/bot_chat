import fs from 'fs'
import path from 'path'
import type { BotSkillInfo, SkillMetaPatch } from '../../shared/ipc'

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

export class SkillsStore {
  constructor(private readonly getDataDir: () => string) {}

  ensureBuiltinBotSkills(botDir: string, skillsDir: string): void {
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

  getGlobalSkillsDir(): string {
    const dir = path.join(this.getDataDir(), 'skills')
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  parseSkillInfo(skillMdPath: string, fallbackName: string): BotSkillInfo {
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

  listSkillsInDir(dir: string): BotSkillInfo[] {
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

  removeSkillInDir(rootDir: string, skillPath: string, outsideError: string, rootError: string): string {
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
      throw new Error(rootError)
    }
    const relTarget = path.relative(resolvedRoot, target).split(path.sep).join('/')
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true })
    }
    return relTarget
  }

  listGlobalSkills(): BotSkillInfo[] {
    return this.listSkillsInDir(this.getGlobalSkillsDir())
  }

  removeGlobalSkill(skillPath: string): string {
    return this.removeSkillInDir(
      this.getGlobalSkillsDir(),
      skillPath,
      '仅允许删除全局技能库目录内的技能',
      '不能删除全局技能库根目录',
    )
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

  installGlobalSkillToDir(
    destSkillsDir: string,
    globalSkillPath: string,
  ): { relTarget: string; skill: BotSkillInfo } {
    const globalDir = this.getGlobalSkillsDir()
    const { target, isDir, entryName, relTarget } = this.resolveSkillEntry(
      globalDir,
      globalSkillPath,
      '仅允许从全局技能库安装技能',
    )
    const skill = this.copySkillEntry(target, isDir, destSkillsDir, entryName)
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
}
