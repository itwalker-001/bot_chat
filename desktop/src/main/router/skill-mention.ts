import path from 'node:path'

const SKILL_MENTION_REGEX = /(?:^|[\s，,])@skill[:：]([^\s@，。,.!?！？;；:：]+)/giu

export interface InstalledBotSkill {
  name: string
  description: string
  path: string
}

export interface ResolvedSkillMention {
  name: string
  description: string
  /** Path usable in the Bot's execution environment (local absolute path or remote ~/.bot_chat_remote/... path). */
  promptPath: string
}

export interface ResolvedMentionedSkills {
  matched: ResolvedSkillMention[]
  unmatched: string[]
}

/**
 * Extracts explicit `@skill:name` declarations from the current user's message text.
 */
export function extractMentionedSkillNames(userText: string): string[] {
  const names: string[] = []
  const seen = new Set<string>()
  for (const match of userText.matchAll(SKILL_MENTION_REGEX)) {
    const raw = match[1]?.trim()
    if (!raw) continue
    const key = raw.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    names.push(raw)
  }
  return names
}

function toPromptSkillPath(skillLocalPath: string, localSkillsDir: string, promptSkillsDir: string): string {
  if (!localSkillsDir || !promptSkillsDir || localSkillsDir === promptSkillsDir) {
    return skillLocalPath
  }
  const rel = path.relative(localSkillsDir, skillLocalPath)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return skillLocalPath
  }
  const posixRel = rel.split(path.sep).join('/')
  const normalizedBase = promptSkillsDir.replace(/\/+$/, '')
  return `${normalizedBase}/${posixRel}`
}

/**
 * Resolves `@skill:name` mentions strictly within the target Bot's own installed skills.
 */
export function resolveMentionedSkills(input: {
  userText: string
  installedSkills: InstalledBotSkill[]
  localSkillsDir: string
  promptSkillsDir: string
}): ResolvedMentionedSkills {
  const requested = extractMentionedSkillNames(input.userText)
  if (requested.length === 0) {
    return { matched: [], unmatched: [] }
  }

  const byExact = new Map<string, InstalledBotSkill>()
  const byLower = new Map<string, InstalledBotSkill>()
  for (const skill of input.installedSkills) {
    const trimmed = skill.name.trim()
    if (!trimmed) continue
    if (!byExact.has(trimmed)) byExact.set(trimmed, skill)
    const lower = trimmed.toLowerCase()
    if (!byLower.has(lower)) byLower.set(lower, skill)
  }

  const matched: ResolvedSkillMention[] = []
  const unmatched: string[] = []
  const matchedKeys = new Set<string>()

  for (const name of requested) {
    const found = byExact.get(name) ?? byLower.get(name.toLowerCase())
    if (found) {
      const dedupeKey = found.name.toLowerCase()
      if (matchedKeys.has(dedupeKey)) continue
      matchedKeys.add(dedupeKey)
      matched.push({
        name: found.name,
        description: found.description,
        promptPath: toPromptSkillPath(found.path, input.localSkillsDir, input.promptSkillsDir),
      })
    } else {
      unmatched.push(name)
    }
  }

  return { matched, unmatched }
}

/**
 * Formats an explicit per-turn prompt directive for `@skill:name` mentions,
 * strictly scoped to the current Bot's own skills directory.
 */
export function formatSkillMentionPromptHint(
  resolved: ResolvedMentionedSkills,
  promptSkillsDir: string,
): string {
  if (resolved.matched.length === 0 && resolved.unmatched.length === 0) {
    return ''
  }

  const lines: string[] = [
    '[本轮显式指定专属技能（仅限当前 Bot 专属技能范围）]',
  ]

  if (resolved.matched.length > 0) {
    lines.push('用户本轮通过 `@skill:...` 显式要求调用以下当前 Bot 已安装的专属技能，请先读取对应 `SKILL.md` 并严格按照其流程与约束执行：')
    for (const skill of resolved.matched) {
      const desc = skill.description ? ` — ${skill.description}` : ''
      lines.push(`- \`${skill.name}\`${desc}（技能文件：\`${skill.promptPath}\`）`)
    }
  }

  if (resolved.unmatched.length > 0) {
    const base = promptSkillsDir.replace(/\/+$/, '')
    lines.push(
      `以下技能名称未在当前 Bot 的本地技能索引中找到：${resolved.unmatched.map((n) => `\`${n}\``).join('、')}。` +
      `请仅在当前 Bot 专属技能目录 \`${base}\` 下核查是否存在对应 \`<skill-name>/SKILL.md\`；` +
      '严禁读取或借用全局技能目录或其他 Bot 的技能目录。若当前 Bot 确实未安装，请直接告知用户。',
    )
  }

  return lines.join('\n')
}
