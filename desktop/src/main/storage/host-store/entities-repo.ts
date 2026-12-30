import crypto from 'crypto'
import type Database from 'better-sqlite3'
import {
  DEFAULT_PROJECT_ID,
  DEFAULT_TOOL_POLICY,
  GENERAL_PROJECT_ID,
  SKILL_CURATOR_BOT_ID,
  SKILL_CURATOR_PROJECT_ID,
  defaultTabId,
  directConvId,
  isProjectAssistantId,
  type Conversation,
  type DirectTab,
  type GroupDraft,
  type HostConfig,
  type Person,
  type ThinkingLevel,
  type ToolPermissionPolicy,
} from '../../../shared/types'
import type { CreateBotInput, CreateGroupInput } from '../../../shared/ipc'
import type { BotFileStore } from '../file-store'
import { detachArtifactsForDeletedBot, detachArtifactsForDeletedGroup } from './artifacts-repo'
import {
  extractAttachmentPaths,
  hostMePerson,
  loadProjectMetaRow,
  mapBotRow,
  mapTabRow,
  pruneUnreferencedAttachments,
  type ProjectMeta,
} from './mappers'

export function ensureSkillCurator(
  db: Database.Database,
  host: HostConfig,
  fileStore: BotFileStore,
): { bot: Person; conversation: Conversation; tab: DirectTab } {
  const now = new Date().toISOString()
  const botId = SKILL_CURATOR_BOT_ID
  const convId = directConvId(SKILL_CURATOR_PROJECT_ID, botId)
  const tabId = defaultTabId(botId, SKILL_CURATOR_PROJECT_ID)

  // Older builds reversed directConvId's arguments. Preserve their history under
  // the canonical project::bot ID before the IPC router resolves the recipient.
  const legacyConvId = `${botId}::${SKILL_CURATOR_PROJECT_ID}`
  if (getConversation(db, legacyConvId)) {
    db.transaction(() => {
      db.prepare(`
        INSERT OR IGNORE INTO conversations(id, project_id, kind, name, subtitle, logo, pinned, unread, created_at, updated_at)
        SELECT ?, project_id, kind, name, subtitle, logo, pinned, unread, created_at, updated_at
        FROM conversations WHERE id = ?
      `).run(convId, legacyConvId)
      db.prepare(`
        INSERT OR IGNORE INTO conversation_members(conversation_id, member_id, sort_order)
        SELECT ?, member_id, sort_order FROM conversation_members WHERE conversation_id = ?
      `).run(convId, legacyConvId)
      db.prepare('UPDATE messages SET conversation_id = ? WHERE conversation_id = ?').run(convId, legacyConvId)
      db.prepare('UPDATE artifacts SET conversation_id = ? WHERE conversation_id = ?').run(convId, legacyConvId)
      db.prepare('DELETE FROM conversations WHERE id = ?').run(legacyConvId)
    })()
  }

  let bot = getBot(db, host, botId)
  if (!bot) {
    const defaultPolicy: ToolPermissionPolicy = { ...DEFAULT_TOOL_POLICY }
    db.prepare(
      `INSERT INTO bots(id, name, role, color, initials, online, logo, avatar_seed, accessory, engine, model, thinking_level, cwd, tool_policy_json, scope, owner_project_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, '', '', NULL, ?, 'system', NULL, ?, ?)`,
    ).run(
      botId,
      '技能助手',
      '协助搜索、安装、编写与智能整理全局技能库',
      'purple',
      '技',
      './skills-library.png',
      'beam:purple',
      'sparkle',
      'pi',
      JSON.stringify(defaultPolicy),
      now,
      now,
    )
    const existingSoul = fileStore.readDoc(host.id, botId, 'soul').trim()
    if (!existingSoul) {
      fileStore.writeDoc(
        host.id,
        botId,
        'soul',
        '# 技能助手\n\n我是 Bot Chat 全局技能库的内置助手，负责协助搜索并安装开源 Skill、编写与优化 `SKILL.md`，以及智能补全每个技能的中文显示名、Logo 图标、配色、分类、原始 Git 地址与简介。',
      )
    }
    bot = getBot(db, host, botId)!
  } else if (bot.name === '技能管家' || !bot.logo) {
    db.prepare(
      `UPDATE bots SET name = '技能助手', logo = COALESCE(NULLIF(logo, ''), './skills-library.png'), accessory = COALESCE(NULLIF(accessory, 'none'), 'sparkle'), updated_at = ? WHERE id = ?`,
    ).run(now, botId)
    db.prepare(`UPDATE conversations SET name = '技能助手', updated_at = ? WHERE id = ? AND name = '技能管家'`).run(
      now,
      convId,
    )
    bot = getBot(db, host, botId)!
  }

  let conversation = getConversation(db, convId)
  if (!conversation) {
    db.prepare(
      `INSERT INTO conversations(id, project_id, kind, name, subtitle, logo, pinned, unread, created_at, updated_at)
       VALUES (?, ?, 'direct', ?, ?, NULL, 0, 0, ?, ?)`,
    ).run(convId, SKILL_CURATOR_PROJECT_ID, bot.name, bot.role, now, now)
    db.prepare(
      'INSERT OR IGNORE INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, ?)',
    ).run(convId, 'me', 0)
    db.prepare(
      'INSERT OR IGNORE INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, ?)',
    ).run(convId, botId, 1)
    conversation = getConversation(db, convId)!
  }

  let tabRow = db.prepare('SELECT * FROM direct_tabs WHERE id = ?').get(tabId) as Record<string, unknown> | undefined
  if (!tabRow) {
    db.prepare(
      `INSERT INTO direct_tabs(id, bot_id, project_id, title, kind, engine, model, thinking_level, sort_order, created_at)
       VALUES (?, ?, ?, '技能库助手', 'chat', ?, '', '', 0, ?)`,
    ).run(tabId, botId, SKILL_CURATOR_PROJECT_ID, bot.engine || 'pi', now)
    tabRow = db.prepare('SELECT * FROM direct_tabs WHERE id = ?').get(tabId) as Record<string, unknown>
  }

  const tab: DirectTab = mapTabRow(tabRow!)

  return { bot, conversation, tab }
}

export function getActiveProjectId(db: Database.Database): string {
  const active = db.prepare('SELECT id FROM projects WHERE is_active = 1 LIMIT 1').get() as { id: string } | undefined
  if (active?.id) return active.id
  const first = db.prepare('SELECT id FROM projects ORDER BY sort_order ASC, created_at ASC LIMIT 1').get() as { id: string } | undefined
  return first?.id ?? DEFAULT_PROJECT_ID
}

export function getProject(db: Database.Database, projectId?: string): ProjectMeta | undefined {
  const targetId = projectId ?? getActiveProjectId(db)
  const row = db.prepare('SELECT * FROM projects WHERE id = ?').get(targetId) as Record<string, unknown> | undefined
  return row ? loadProjectMetaRow(db, row) : undefined
}

export function listProjectMetas(db: Database.Database): { activeProjectId: string; projects: ProjectMeta[] } {
  const rows = db.prepare('SELECT * FROM projects ORDER BY sort_order ASC, created_at ASC').all() as Array<Record<string, unknown>>
  let activeProjectId = DEFAULT_PROJECT_ID
  const projects: ProjectMeta[] = rows.map((r) => {
    if (Number(r.is_active)) activeProjectId = String(r.id)
    return loadProjectMetaRow(db, r)
  })
  if (!projects.some((p) => p.id === activeProjectId) && projects[0]) {
    activeProjectId = projects[0].id
  }
  return { activeProjectId, projects }
}

export function getBot(db: Database.Database, host: HostConfig, botId: string): Person | undefined {
  if (botId === 'me') return hostMePerson(host)
  const row = db.prepare('SELECT * FROM bots WHERE id = ?').get(botId) as Record<string, unknown> | undefined
  return row ? mapBotRow(row) : undefined
}

export function getPeopleByIds(db: Database.Database, host: HostConfig, ids: string[]): Record<string, Person> {
  const people: Record<string, Person> = { me: hostMePerson(host) }
  const uniqueBotIds = Array.from(new Set(ids.filter((id) => id && id !== 'me')))
  if (uniqueBotIds.length === 0) return people
  const placeholders = uniqueBotIds.map(() => '?').join(', ')
  const rows = db.prepare(`SELECT * FROM bots WHERE id IN (${placeholders})`).all(...uniqueBotIds) as Array<Record<string, unknown>>
  for (const r of rows) {
    const p = mapBotRow(r)
    people[p.id] = p
  }
  return people
}

export function listBotIds(db: Database.Database): string[] {
  const rows = db.prepare('SELECT id FROM bots ORDER BY created_at ASC').all() as Array<{ id: string }>
  return rows.map((r) => r.id)
}

export function getConversation(db: Database.Database, conversationId: string): Conversation | undefined {
  const r = db.prepare('SELECT * FROM conversations WHERE id = ?').get(conversationId) as Record<string, unknown> | undefined
  if (!r) return undefined
  const members = (
    db.prepare('SELECT member_id FROM conversation_members WHERE conversation_id = ? ORDER BY sort_order ASC').all(conversationId) as Array<{ member_id: string }>
  ).map((m) => m.member_id)
  return {
    id: String(r.id),
    projectId: r.project_id ? String(r.project_id) : DEFAULT_PROJECT_ID,
    kind: r.kind as 'group' | 'direct',
    name: String(r.name),
    subtitle: String(r.subtitle ?? ''),
    logo: r.logo ? String(r.logo) : undefined,
    pinned: Boolean(r.pinned),
    unread: Number(r.unread ?? 0),
    members,
  }
}

export function createBot(
  db: Database.Database,
  fileStore: BotFileStore,
  host: HostConfig,
  input: CreateBotInput,
): { bot: Person; conversation: Conversation; defaultTab: DirectTab } {
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  const name = input.name.trim()
  const role = input.role.trim() || '自定义 Bot'
  const initials = Array.from(name)[0] ?? '?'
  const projId = input.projectId || DEFAULT_PROJECT_ID
  const isTemplate = projId === GENERAL_PROJECT_ID
  const dbScope = isTemplate ? 'global' : 'project'
  const ownerProjectId = isTemplate ? undefined : projId
  const convId = directConvId(projId, id)

  const bot: Person = {
    id,
    name,
    role,
    color: 'blue',
    initials,
    online: true,
    logo: input.logo || undefined,
    avatarSeed: input.avatarSeed || 'beam:moss',
    accessory: input.accessory ?? 'none',
    engine: input.engine ?? 'pi',
    model: input.model?.trim() ?? '',
    cwd: input.cwd?.trim() || undefined,
    isTemplate,
    ownerProjectId,
  }
  const conversation: Conversation = {
    id: convId,
    projectId: projId,
    name,
    kind: 'direct',
    subtitle: role,
    members: ['me', id],
    pinned: false,
    unread: 0,
  }
  const defaultTab: DirectTab = {
    id: defaultTabId(id, projId),
    botId: id,
    projectId: projId,
    title: '主会话',
    kind: 'chat',
    engine: bot.engine ?? 'pi',
    model: bot.model ?? '',
    thinkingLevel: bot.thinkingLevel ?? '',
  }

  const tx = db.transaction(() => {
    db.prepare(`
      INSERT INTO bots(id, name, role, color, initials, online, logo, avatar_seed, accessory, engine, model, cwd, scope, owner_project_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, name, role, bot.color, initials, 1, bot.logo ?? null, bot.avatarSeed ?? null, bot.accessory ?? 'none', bot.engine ?? 'pi', bot.model ?? '', bot.cwd ?? null, dbScope, ownerProjectId ?? null, now, now)

    if (projId !== GENERAL_PROJECT_ID) {
      const cnt = (db.prepare('SELECT COUNT(*) AS cnt FROM project_bots WHERE project_id = ?').get(projId) as { cnt: number }).cnt
      db.prepare('INSERT OR IGNORE INTO project_bots(project_id, bot_id, sort_order) VALUES (?, ?, ?)').run(projId, id, cnt)
    }

    db.prepare(`
      INSERT OR IGNORE INTO conversations(id, project_id, kind, name, subtitle, logo, pinned, unread, created_at, updated_at)
      VALUES (?, ?, 'direct', ?, ?, NULL, 0, 0, ?, ?)
    `).run(convId, projId, name, role, now, now)
    db.prepare('INSERT OR IGNORE INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, ?)').run(convId, 'me', 0)
    db.prepare('INSERT OR IGNORE INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, ?)').run(convId, id, 1)

    db.prepare(`
      INSERT INTO direct_tabs(id, bot_id, project_id, title, kind, engine, model, thinking_level, sort_order, created_at)
      VALUES (?, ?, ?, '主会话', 'chat', ?, ?, ?, 0, ?)
    `).run(defaultTab.id, id, projId, defaultTab.engine ?? 'pi', defaultTab.model ?? '', defaultTab.thinkingLevel ?? '', now)
  })
  tx()

  fileStore.ensureBotWorkspace(host.id, id, `# ${name}\n\n${role}`, '')
  return { bot, conversation, defaultTab }
}

export function updateBot(db: Database.Database, botId: string, patch: Partial<Person>): Person {
  const existing = db.prepare('SELECT * FROM bots WHERE id = ?').get(botId) as Record<string, unknown> | undefined
  if (!existing) throw new Error(`Bot not found: ${botId}`)

  const nextName = patch.name !== undefined ? patch.name : String(existing.name)
  const nextRole = patch.role !== undefined ? patch.role : String(existing.role ?? '')
  const nextInitials = patch.name !== undefined ? (Array.from(nextName)[0] ?? '?') : String(existing.initials)
  const nextLogo = patch.logo !== undefined ? (patch.logo || null) : (existing.logo as string | null)
  const nextAvatarSeed = patch.avatarSeed !== undefined ? (patch.avatarSeed || null) : (existing.avatar_seed as string | null)
  const nextAccessory = patch.accessory !== undefined ? patch.accessory : String(existing.accessory ?? 'none')
  const nextEngine = patch.engine !== undefined ? patch.engine : String(existing.engine ?? 'pi')
  const nextModel = patch.model !== undefined ? patch.model : String(existing.model ?? '')
  const nextThinkingLevel: ThinkingLevel =
    patch.thinkingLevel !== undefined
      ? patch.thinkingLevel
      : ((String(existing.thinking_level ?? '') as ThinkingLevel) || '')
  const nextCwd = patch.cwd !== undefined ? (patch.cwd.trim() || null) : (existing.cwd as string | null)
  let existingToolPolicy: ToolPermissionPolicy | undefined
  if (existing.tool_policy_json) {
    try {
      existingToolPolicy = JSON.parse(String(existing.tool_policy_json)) as ToolPermissionPolicy
    } catch {
      existingToolPolicy = undefined
    }
  }
  const nextToolPolicy = patch.toolPolicy !== undefined ? patch.toolPolicy : existingToolPolicy
  const nextToolPolicyJson = nextToolPolicy ? JSON.stringify(nextToolPolicy) : null
  const now = new Date().toISOString()

  const tx = db.transaction(() => {
    db.prepare(`
      UPDATE bots SET name = ?, role = ?, initials = ?, logo = ?, avatar_seed = ?, accessory = ?, engine = ?, model = ?, thinking_level = ?, cwd = ?, tool_policy_json = ?, updated_at = ?
      WHERE id = ?
    `).run(nextName, nextRole, nextInitials, nextLogo, nextAvatarSeed, nextAccessory, nextEngine, nextModel, nextThinkingLevel, nextCwd, nextToolPolicyJson, now, botId)

    db.prepare(`
      UPDATE conversations SET name = ?, subtitle = ?, updated_at = ?
      WHERE kind = 'direct' AND id IN (
        SELECT conversation_id FROM conversation_members WHERE member_id = ?
      )
    `).run(nextName, nextRole, now, botId)
  })
  tx()

  const existingOwnerProjectId = existing.owner_project_id ? String(existing.owner_project_id) : undefined
  const existingIsTemplate =
    !botId.startsWith('ga-') &&
    !isProjectAssistantId(botId) &&
    !existingOwnerProjectId &&
    (existing.scope === 'global' || !existing.scope)

  return {
    id: botId,
    name: nextName,
    role: nextRole,
    color: String(existing.color ?? 'blue'),
    initials: nextInitials,
    online: Boolean(existing.online),
    logo: nextLogo ?? undefined,
    avatarSeed: nextAvatarSeed ?? undefined,
    accessory: nextAccessory as Person['accessory'],
    engine: nextEngine,
    model: nextModel,
    thinkingLevel: nextThinkingLevel,
    cwd: nextCwd ?? undefined,
    toolPolicy: nextToolPolicy,
    isTemplate: existingIsTemplate,
    ownerProjectId: existingOwnerProjectId,
  }
}

export function deleteBot(db: Database.Database, fileStore: BotFileStore, host: HostConfig, botId: string): void {
  if (isProjectAssistantId(botId)) {
    throw new Error('内置「项目助手」不可删除')
  }
  const candidateRows = db
    .prepare(`
      SELECT attachments_json FROM messages
      WHERE attachments_json IS NOT NULL
        AND (
          sender = ?
          OR conversation_id = ?
          OR conversation_id IN (
            SELECT id FROM conversations WHERE kind = 'direct' AND (id = ? OR id LIKE ?)
          )
        )
    `)
    .all(botId, botId, botId, `%::${botId}`) as Array<{ attachments_json: string | null }>
  const candidatePaths = extractAttachmentPaths(candidateRows)
  const tx = db.transaction(() => {
    detachArtifactsForDeletedBot(db, botId)
    db.prepare("DELETE FROM conversations WHERE kind = 'direct' AND (id = ? OR id LIKE ?)").run(botId, `%::${botId}`)
    db.prepare('DELETE FROM direct_tabs WHERE bot_id = ?').run(botId)
    db.prepare('DELETE FROM conversation_members WHERE member_id = ?').run(botId)
    db.prepare('DELETE FROM messages WHERE sender = ? OR conversation_id = ?').run(botId, botId)
    db.prepare('DELETE FROM bots WHERE id = ?').run(botId)

    const groups = db.prepare("SELECT id FROM conversations WHERE kind = 'group'").all() as Array<{ id: string }>
    const countStmt = db.prepare("SELECT COUNT(*) AS cnt FROM conversation_members WHERE conversation_id = ? AND member_id != 'me'")
    const updateSub = db.prepare('UPDATE conversations SET subtitle = ? WHERE id = ?')
    for (const g of groups) {
      const row = countStmt.get(g.id) as { cnt: number }
      updateSub.run(`${row.cnt} 个 bot · 1 位成员`, g.id)
    }
  })
  tx()
  fileStore.removeBotWorkspace(host.id, botId)
  pruneUnreferencedAttachments(db, fileStore, candidatePaths)
}

export function createGroup(
  db: Database.Database,
  fileStore: BotFileStore,
  host: HostConfig,
  input: CreateGroupInput,
): { group: Conversation; assistantBot: Person } {
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  const projId = input.projectId || DEFAULT_PROJECT_ID
  const groupName = input.name.trim()
  const gaId = `ga-${id}`
  const assistantBot: Person = {
    id: gaId,
    name: '群助手',
    role: '整理讨论 · 维护项目记忆',
    color: 'green',
    initials: '助',
    online: true,
    avatarSeed: 'beam:mint',
    accessory: 'sparkle',
    engine: 'pi',
    model: '',
    isTemplate: false,
    ownerProjectId: projId,
  }
  const rawBots = input.members.filter((m) => m !== 'me' && m !== gaId)
  const members = ['me', gaId, ...Array.from(new Set(rawBots))]
  const subtitle = `${members.length - 1} 个 bot · 1 位成员`
  const tx = db.transaction(() => {
    db.prepare(`
      INSERT INTO bots(id, name, role, color, initials, online, logo, avatar_seed, accessory, engine, model, cwd, scope, owner_project_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, NULL, ?, ?, 'pi', '', NULL, 'project', ?, ?, ?)
    `).run(gaId, assistantBot.name, assistantBot.role, assistantBot.color, assistantBot.initials, assistantBot.avatarSeed, assistantBot.accessory, projId, now, now)

    db.prepare(`
      INSERT INTO conversations(id, project_id, kind, name, subtitle, logo, pinned, unread, created_at, updated_at)
      VALUES (?, ?, 'group', ?, ?, ?, 0, 0, ?, ?)
    `).run(id, projId, groupName, subtitle, input.logo || null, now, now)
    members.forEach((m, idx) => {
      db.prepare('INSERT INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, ?)').run(id, m, idx)
    })
  })
  tx()
  fileStore.getGroupArtifactsDir(host.id, id)
  fileStore.ensureBotWorkspace(
    host.id,
    gaId,
    `# 群助手\n\n负责「${groupName}」的讨论整理、每日汇报、待办追踪，以及维护当前项目的共享记忆（MEMORY.md）与群产物。回复简洁、结构化，不直接修改业务源码。`,
    '',
  )
  const group: Conversation = {
    id,
    projectId: projId,
    kind: 'group',
    name: groupName,
    subtitle,
    logo: input.logo || undefined,
    members,
    pinned: false,
    unread: 0,
  }
  return { group, assistantBot }
}

export function updateGroup(db: Database.Database, groupId: string, patch: GroupDraft): Conversation {
  const now = new Date().toISOString()
  const gaId = `ga-${groupId}`
  const others = patch.members.filter((m) => m !== 'me' && m !== gaId)
  const hasGa = patch.members.includes(gaId)
  const members = hasGa ? ['me', gaId, ...others] : ['me', ...others]
  const subtitle = `${members.length - 1} 个 bot · 1 位成员`
  const tx = db.transaction(() => {
    db.prepare(`
      UPDATE conversations SET name = ?, logo = ?, subtitle = ?, updated_at = ?
      WHERE id = ? AND kind = 'group'
    `).run(patch.name.trim(), patch.logo || null, subtitle, now, groupId)
    db.prepare('DELETE FROM conversation_members WHERE conversation_id = ?').run(groupId)
    members.forEach((m, idx) => {
      db.prepare('INSERT INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, ?)').run(groupId, m, idx)
    })
  })
  tx()
  const row = db.prepare('SELECT project_id, pinned, unread FROM conversations WHERE id = ?').get(groupId) as {
    project_id: string | null
    pinned: number
    unread: number
  } | undefined
  return {
    id: groupId,
    projectId: row?.project_id ?? DEFAULT_PROJECT_ID,
    kind: 'group',
    name: patch.name.trim(),
    subtitle,
    logo: patch.logo || undefined,
    members,
    pinned: Boolean(row?.pinned),
    unread: Number(row?.unread ?? 0),
  }
}

export function deleteGroup(db: Database.Database, fileStore: BotFileStore, host: HostConfig, groupId: string): void {
  const gaId = `ga-${groupId}`
  const candidateRows = db
    .prepare('SELECT attachments_json FROM messages WHERE conversation_id = ? AND attachments_json IS NOT NULL')
    .all(groupId) as Array<{ attachments_json: string | null }>
  const candidatePaths = extractAttachmentPaths(candidateRows)
  const tx = db.transaction(() => {
    detachArtifactsForDeletedGroup(db, groupId)
    db.prepare("DELETE FROM conversations WHERE id = ? AND kind = 'group'").run(groupId)
    db.prepare('DELETE FROM bots WHERE id = ?').run(gaId)
  })
  tx()
  fileStore.removeBotWorkspace(host.id, gaId)
  pruneUnreferencedAttachments(db, fileStore, candidatePaths)
}

export function deleteArtifact(db: Database.Database, artifactId: string): void {
  db.prepare('DELETE FROM artifacts WHERE id = ?').run(artifactId)
}

export function markRead(db: Database.Database, conversationId: string): void {
  db.prepare('UPDATE conversations SET unread = 0 WHERE id = ?').run(conversationId)
}
