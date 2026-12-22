import crypto from 'crypto'
import type Database from 'better-sqlite3'
import {
  DEFAULT_PROJECT_ID,
  DEFAULT_TOOL_POLICY,
  GENERAL_PROJECT_ID,
  INITIAL_MESSAGE_PAGE_SIZE,
  PROJECT_ASSISTANT_NAME,
  PROJECT_ASSISTANT_ROLE,
  defaultTabId,
  directConvId,
  isProjectAssistantId,
  messageBucketKey,
  projectAssistantId,
  type BotPaneState,
  type Conversation,
  type DirectTab,
  type HostConfig,
  type HostDbSnapshot,
  type Message,
  type Person,
  type Project,
  type ThinkingLevel,
  type ToolPermissionPolicy,
} from '../../../shared/types'
import type { CreateProjectInput, UpdateProjectPatch } from '../../../shared/ipc'
import type { BotFileStore } from '../file-store'
import { listFavorites } from './favorites-repo'
import {
  compareMessageRowDesc,
  extractAttachmentPaths,
  hostMePerson,
  loadArtifactsForMessageIds,
  mapMessageRow,
  mergeTopMessageRows,
  pruneUnreferencedAttachments,
  mapTabRow,
} from './mappers'

function ensureProjectAssistantInDb(
  db: Database.Database,
  fileStore: BotFileStore,
  host: HostConfig,
  project: { id: string; name: string; kind: 'general' | 'project' },
): void {
  const paId = projectAssistantId(project.id)
  const now = new Date().toISOString()
  const convId = directConvId(project.id, paId)
  const tabId = defaultTabId(paId, project.id)

  const existingBot = db.prepare('SELECT id FROM bots WHERE id = ?').get(paId)
  const existingConv = db.prepare('SELECT id FROM conversations WHERE id = ?').get(convId)
  const existingTab = db
    .prepare('SELECT id FROM direct_tabs WHERE bot_id = ? AND project_id = ? AND COALESCE(archived, 0) = 0 LIMIT 1')
    .get(paId, project.id)
  const existingLink =
    project.kind === 'project'
      ? db.prepare('SELECT 1 FROM project_bots WHERE project_id = ? AND bot_id = ?').get(project.id, paId)
      : true

  if (!existingBot || !existingConv || !existingTab || !existingLink) {
    const tx = db.transaction(() => {
      if (!existingBot) {
        db.prepare(`
          INSERT INTO bots(id, name, role, color, initials, online, logo, avatar_seed, accessory, engine, model, cwd, scope, owner_project_id, created_at, updated_at)
          VALUES (?, ?, ?, 'indigo', '助', 1, NULL, 'beam:indigo', 'sparkle', 'pi', '', NULL, 'project', ?, ?, ?)
        `).run(paId, PROJECT_ASSISTANT_NAME, PROJECT_ASSISTANT_ROLE, project.id, now, now)
      }
      if (project.kind === 'project' && !existingLink) {
        db.prepare('INSERT OR IGNORE INTO project_bots(project_id, bot_id, sort_order) VALUES (?, ?, -1)').run(
          project.id,
          paId,
        )
      }
      if (!existingConv) {
        db.prepare(`
          INSERT INTO conversations(id, project_id, kind, name, subtitle, logo, pinned, unread, created_at, updated_at)
          VALUES (?, ?, 'direct', ?, ?, NULL, 0, 0, ?, ?)
        `).run(convId, project.id, PROJECT_ASSISTANT_NAME, PROJECT_ASSISTANT_ROLE, now, now)
        db.prepare('INSERT OR IGNORE INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, 0)').run(convId, 'me')
        db.prepare('INSERT OR IGNORE INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, 1)').run(convId, paId)
      }
      if (!existingTab) {
        db.prepare(`
          INSERT OR IGNORE INTO direct_tabs(id, bot_id, project_id, title, kind, engine, model, thinking_level, sort_order, created_at)
          VALUES (?, ?, ?, '新对话', 'chat', 'pi', '', '', 0, ?)
        `).run(tabId, paId, project.id, now)
      }
    })
    tx()
  }

  if (!existingBot) {
    const defaultSoul = `# ${PROJECT_ASSISTANT_NAME}\n\n「${project.kind === 'general' ? '通用对话' : project.name}」的默认项目助手，协助完成日常问答、代码开发与终端任务。`
    fileStore.ensureBotWorkspace(host.id, paId, defaultSoul, '')
  }
}

export function loadSnapshot(db: Database.Database, fileStore: BotFileStore, host: HostConfig): HostDbSnapshot {
  const initialProjRows = db
    .prepare('SELECT id, name, kind FROM projects ORDER BY sort_order ASC, created_at ASC')
    .all() as Array<{ id: string; name: string; kind: string }>
  for (const pr of initialProjRows) {
    ensureProjectAssistantInDb(db, fileStore, host, {
      id: String(pr.id),
      name: String(pr.name),
      kind: pr.kind === 'general' ? 'general' : 'project',
    })
  }

  const botRows = db.prepare('SELECT * FROM bots ORDER BY created_at ASC').all() as Array<Record<string, unknown>>
  const people: Record<string, Person> = { me: hostMePerson(host) }
  const botIds: string[] = []
  for (const r of botRows) {
    const id = String(r.id)
    botIds.push(id)
    let toolPolicy: ToolPermissionPolicy | undefined
    if (r.tool_policy_json) {
      try {
        toolPolicy = JSON.parse(String(r.tool_policy_json)) as ToolPermissionPolicy
      } catch {
        toolPolicy = { ...DEFAULT_TOOL_POLICY }
      }
    }
    const ownerProjectId = r.owner_project_id ? String(r.owner_project_id) : undefined
    const isTemplate =
      !id.startsWith('ga-') &&
      !isProjectAssistantId(id) &&
      !id.startsWith('sys-') &&
      !ownerProjectId &&
      (r.scope === 'global' || !r.scope)
    people[id] = {
      id,
      name: String(r.name),
      role: String(r.role ?? ''),
      color: String(r.color ?? 'blue'),
      initials: String(r.initials ?? '?'),
      online: Boolean(r.online),
      logo: r.logo ? String(r.logo) : undefined,
      avatarSeed: r.avatar_seed ? String(r.avatar_seed) : undefined,
      accessory: (r.accessory as Person['accessory']) ?? 'none',
      engine: String(r.engine ?? 'pi'),
      model: String(r.model ?? ''),
      thinkingLevel: (String(r.thinking_level ?? '') as ThinkingLevel) || '',
      cwd: r.cwd ? String(r.cwd) : undefined,
      toolPolicy,
      isTemplate,
      ownerProjectId,
    }
  }

  const projRows = db.prepare('SELECT * FROM projects ORDER BY sort_order ASC, created_at ASC').all() as Array<Record<string, unknown>>
  const projBotStmt = db.prepare('SELECT bot_id FROM project_bots WHERE project_id = ? ORDER BY sort_order ASC')
  let activeProjectId = DEFAULT_PROJECT_ID
  const projects: Project[] = projRows.map((r) => {
    const pid = String(r.id)
    if (Number(r.is_active)) activeProjectId = pid
    const kind = r.kind === 'general' ? 'general' : 'project'
    const paId = projectAssistantId(pid)
    const rawBotIds =
      kind === 'general'
        ? [
            ...(people[paId] ? [paId] : []),
            ...botIds.filter((bid) => Boolean(people[bid]?.isTemplate)),
          ]
        : (projBotStmt.all(pid) as Array<{ bot_id: string }>).map((b) => b.bot_id).filter((bid) => Boolean(people[bid]))
    const pBotIds = people[paId]
      ? [paId, ...rawBotIds.filter((bid) => bid !== paId)]
      : rawBotIds
    return {
      id: pid,
      name: String(r.name),
      kind,
      initials: String(r.initials ?? 'P'),
      logo: r.logo ? String(r.logo) : undefined,
      color: String(r.color ?? 'indigo'),
      hostId: r.host_id ? String(r.host_id) : 'local',
      rootPath: r.root_path ? String(r.root_path) : undefined,
      botIds: pBotIds,
      memory: fileStore.readProjectMemory(host.id, pid),
    }
  })
  if (!projects.some((p) => p.id === activeProjectId) && projects[0]) {
    activeProjectId = projects[0].id
  }

  const convRows = db.prepare('SELECT * FROM conversations ORDER BY pinned DESC, created_at ASC').all() as Array<Record<string, unknown>>
  const memberStmt = db.prepare('SELECT member_id FROM conversation_members WHERE conversation_id = ? ORDER BY sort_order ASC')
  const conversations: Conversation[] = convRows.map((r) => ({
    id: String(r.id),
    projectId: r.project_id ? String(r.project_id) : DEFAULT_PROJECT_ID,
    kind: r.kind as 'group' | 'direct',
    name: String(r.name),
    subtitle: String(r.subtitle ?? ''),
    logo: r.logo ? String(r.logo) : undefined,
    pinned: Boolean(r.pinned),
    unread: Number(r.unread ?? 0),
    members: (memberStmt.all(String(r.id)) as Array<{ member_id: string }>).map((m) => m.member_id),
  }))

  const tabRows = db
    .prepare('SELECT * FROM direct_tabs WHERE COALESCE(archived, 0) = 0 ORDER BY sort_order ASC, created_at ASC')
    .all() as Array<Record<string, unknown>>
  const directTabs = tabRows.map(mapTabRow)

  const paneRows = db.prepare('SELECT * FROM project_bot_panes').all() as Array<Record<string, unknown>>
  const paneState: Record<string, BotPaneState> = {}
  for (const r of paneRows) {
    paneState[String(r.pane_key)] = {
      activeTabId: String(r.active_tab_id),
      splitTabId: r.split_tab_id ? String(r.split_tab_id) : null,
    }
  }

  // Load only the latest page of messages per active conversation/tab via indexed Top-K queries;
  // older history is paginated on demand and legacy direct messages (tab_id IS NULL) are folded
  // into their default tab bucket so the renderer always sees matching pagination state.
  const pageSize = INITIAL_MESSAGE_PAGE_SIZE
  const limitPlusOne = pageSize + 1
  const tabPageStmt = db.prepare(`
    SELECT rowid AS _rowid, * FROM messages
    WHERE conversation_id = ? AND tab_id = ?
    ORDER BY created_at DESC, rowid DESC
    LIMIT ?
  `)
  const convNullPageStmt = db.prepare(`
    SELECT rowid AS _rowid, * FROM messages
    WHERE conversation_id = ? AND tab_id IS NULL
    ORDER BY created_at DESC, rowid DESC
    LIMIT ?
  `)

  const directDefaultTabByConv = new Map<string, string>()
  const directConvByDefaultTab = new Map<string, string>()
  for (const conv of conversations) {
    if (conv.kind !== 'direct') continue
    const botId =
      conv.members.find((m) => m !== 'me') ??
      (conv.id.includes('::') ? conv.id.split('::')[1] : conv.id)
    if (!botId) continue
    const defTid = defaultTabId(botId, conv.projectId)
    directDefaultTabByConv.set(conv.id, defTid)
    directConvByDefaultTab.set(defTid, conv.id)
  }

  const hasMoreMessages: Record<string, boolean> = {}
  const msgRows: Array<Record<string, unknown>> = []
  const seenLegacyDirectConvIds = new Set<string>()

  const appendBucketRows = (bucketKey: string, descRows: Array<Record<string, unknown>>) => {
    if (descRows.length > pageSize) {
      hasMoreMessages[bucketKey] = true
    }
    const pageRows = descRows.length > pageSize ? descRows.slice(0, pageSize) : descRows
    for (let i = pageRows.length - 1; i >= 0; i--) {
      msgRows.push(pageRows[i])
    }
  }

  for (const conv of conversations) {
    if (conv.kind !== 'group') continue
    const rows = convNullPageStmt.all(conv.id, limitPlusOne) as Array<Record<string, unknown>>
    appendBucketRows(messageBucketKey(conv.id), rows)
  }

  for (const tab of directTabs) {
    const convId = directConvId(tab.projectId ?? DEFAULT_PROJECT_ID, tab.botId)
    const tabRowsPage = tabPageStmt.all(convId, tab.id, limitPlusOne) as Array<Record<string, unknown>>
    const legacyConvId = directConvByDefaultTab.get(tab.id)
    let combined = tabRowsPage
    if (legacyConvId) {
      seenLegacyDirectConvIds.add(legacyConvId)
      const nullRows = convNullPageStmt.all(legacyConvId, limitPlusOne) as Array<Record<string, unknown>>
      combined = mergeTopMessageRows(tabRowsPage, nullRows, limitPlusOne)
    }
    appendBucketRows(messageBucketKey(legacyConvId ?? convId, tab.id), combined)
  }

  for (const [convId, defTid] of directDefaultTabByConv) {
    if (seenLegacyDirectConvIds.has(convId)) continue
    const nullRows = convNullPageStmt.all(convId, limitPlusOne) as Array<Record<string, unknown>>
    if (nullRows.length > 0) {
      appendBucketRows(messageBucketKey(convId, defTid), nullRows)
    }
  }

  msgRows.sort((a, b) => compareMessageRowDesc(b, a))

  const artifactsByMsg = loadArtifactsForMessageIds(
    db,
    msgRows.map((r) => String(r.id)),
  )
  const messages: Message[] = msgRows.map((r) => mapMessageRow(fileStore, r, artifactsByMsg.get(String(r.id))))

  const { soul, memory } = fileStore.readAllDocs(host.id, botIds)
  fileStore.watchHostBots(host.id, botIds)
  fileStore.watchHostProjects(
    host.id,
    projects.map((p) => p.id),
  )

  return {
    projects,
    activeProjectId,
    people,
    conversations,
    messages,
    hasMoreMessages,
    soul,
    memory,
    directTabs,
    paneState,
    favorites: listFavorites(db),
  }
}

function cloneTemplateRowInTx(
  db: Database.Database,
  templateRow: Record<string, unknown>,
  projectId: string,
  sortOrder: number,
  now: string,
): {
  sourceBotId: string
  bot: Person
  conversation: Conversation
  defaultTab: DirectTab
} {
  const sourceBotId = String(templateRow.id)
  const newId = crypto.randomUUID()
  const name = String(templateRow.name)
  const role = String(templateRow.role ?? '')
  const color = String(templateRow.color ?? 'blue')
  const initials = String(templateRow.initials ?? (Array.from(name)[0] ?? '?'))
  const logo = templateRow.logo ? String(templateRow.logo) : undefined
  const avatarSeed = templateRow.avatar_seed ? String(templateRow.avatar_seed) : undefined
  const accessory = (templateRow.accessory as Person['accessory']) ?? 'none'
  const engine = String(templateRow.engine ?? 'pi')
  const model = String(templateRow.model ?? '')
  const thinkingLevel = (String(templateRow.thinking_level ?? '') as ThinkingLevel) || ''
  const cwd = templateRow.cwd ? String(templateRow.cwd) : undefined
  const toolPolicyJson = templateRow.tool_policy_json ? String(templateRow.tool_policy_json) : null
  let toolPolicy: ToolPermissionPolicy | undefined
  if (toolPolicyJson) {
    try {
      toolPolicy = JSON.parse(toolPolicyJson) as ToolPermissionPolicy
    } catch {
      toolPolicy = undefined
    }
  }

  const bot: Person = {
    id: newId,
    name,
    role,
    color,
    initials,
    online: true,
    logo,
    avatarSeed,
    accessory,
    engine,
    model,
    thinkingLevel,
    cwd,
    toolPolicy,
    isTemplate: false,
    ownerProjectId: projectId,
  }
  const convId = directConvId(projectId, newId)
  const conversation: Conversation = {
    id: convId,
    projectId,
    name,
    kind: 'direct',
    subtitle: role,
    members: ['me', newId],
    pinned: false,
    unread: 0,
  }
  const defaultTab: DirectTab = {
    id: defaultTabId(newId, projectId),
    botId: newId,
    projectId,
    title: '主会话',
    kind: 'chat',
    engine,
    model,
    thinkingLevel,
  }

  db.prepare(`
    INSERT INTO bots(id, name, role, color, initials, online, logo, avatar_seed, accessory, engine, model, thinking_level, cwd, tool_policy_json, scope, owner_project_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, 'project', ?, ?, ?)
  `).run(
    newId,
    name,
    role,
    color,
    initials,
    logo ?? null,
    avatarSeed ?? null,
    accessory,
    engine,
    model,
    thinkingLevel,
    cwd ?? null,
    toolPolicyJson,
    projectId,
    now,
    now,
  )

  db.prepare('INSERT OR IGNORE INTO project_bots(project_id, bot_id, sort_order) VALUES (?, ?, ?)').run(
    projectId,
    newId,
    sortOrder,
  )

  db.prepare(`
    INSERT OR IGNORE INTO conversations(id, project_id, kind, name, subtitle, logo, pinned, unread, created_at, updated_at)
    VALUES (?, ?, 'direct', ?, ?, NULL, 0, 0, ?, ?)
  `).run(convId, projectId, name, role, now, now)
  db.prepare('INSERT OR IGNORE INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, ?)').run(
    convId,
    'me',
    0,
  )
  db.prepare('INSERT OR IGNORE INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, ?)').run(
    convId,
    newId,
    1,
  )

  db.prepare(`
    INSERT INTO direct_tabs(id, bot_id, project_id, title, kind, engine, model, thinking_level, sort_order, created_at)
    VALUES (?, ?, ?, '主会话', 'chat', ?, ?, ?, 0, ?)
  `).run(defaultTab.id, newId, projectId, engine, model, thinkingLevel, now)

  return { sourceBotId, bot, conversation, defaultTab }
}

export function createProject(
  db: Database.Database,
  fileStore: BotFileStore,
  host: HostConfig,
  input: CreateProjectInput,
): {
  project: Project
  group?: Conversation
  assistantBot?: Person
  clonedBots: Person[]
  conversations: Conversation[]
  defaultTabs: DirectTab[]
  soul: Record<string, string>
  memory: Record<string, string>
} {
  const id = `proj-${crypto.randomUUID().slice(0, 8)}`
  const now = new Date().toISOString()
  const name = input.name.trim()
  const initials = Array.from(name.replace(/\s+/g, '')).slice(0, 2).join('').toUpperCase() || 'P'
  const hostId = input.hostId?.trim() || 'local'
  const rootPath = input.rootPath?.trim() || undefined
  const templateIds = Array.from(new Set(input.botIds))
  const maxSortOrder = (
    db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS maxOrder FROM projects').get() as { maxOrder: number }
  ).maxOrder
  const sortOrder = maxSortOrder + 1

  const groupId = `${id}-group`
  const groupName = `${name} 项目群`
  const gaId = `ga-${groupId}`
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
    ownerProjectId: id,
  }

  const paId = projectAssistantId(id)
  const paConvId = directConvId(id, paId)
  const paTabId = defaultTabId(paId, id)
  const projectAssistantBot: Person = {
    id: paId,
    name: PROJECT_ASSISTANT_NAME,
    role: PROJECT_ASSISTANT_ROLE,
    color: 'indigo',
    initials: '助',
    online: true,
    avatarSeed: 'beam:indigo',
    accessory: 'sparkle',
    engine: 'pi',
    model: '',
    isTemplate: false,
    ownerProjectId: id,
  }
  const paConversation: Conversation = {
    id: paConvId,
    projectId: id,
    kind: 'direct',
    name: PROJECT_ASSISTANT_NAME,
    subtitle: PROJECT_ASSISTANT_ROLE,
    members: ['me', paId],
    unread: 0,
  }
  const paDefaultTab: DirectTab = {
    id: paTabId,
    botId: paId,
    projectId: id,
    title: '新对话',
    kind: 'chat',
    engine: 'pi',
    model: '',
    thinkingLevel: '',
  }

  const clonedEntries: Array<{
    sourceBotId: string
    bot: Person
    conversation: Conversation
    defaultTab: DirectTab
  }> = []

  const tx = db.transaction(() => {
    db.prepare('UPDATE projects SET is_active = 0').run()
    db.prepare(`
      INSERT INTO projects(id, name, kind, initials, logo, color, host_id, root_path, is_active, sort_order, created_at, updated_at)
      VALUES (?, ?, 'project', ?, ?, 'indigo', ?, ?, 1, ?, ?, ?)
    `).run(id, name, initials, input.logo || null, hostId, rootPath ?? null, sortOrder, now, now)

    db.prepare(`
      INSERT INTO bots(id, name, role, color, initials, online, logo, avatar_seed, accessory, engine, model, cwd, scope, owner_project_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, NULL, ?, ?, 'pi', '', NULL, 'project', ?, ?, ?)
    `).run(gaId, assistantBot.name, assistantBot.role, assistantBot.color, assistantBot.initials, assistantBot.avatarSeed, assistantBot.accessory, id, now, now)

    db.prepare(`
      INSERT INTO bots(id, name, role, color, initials, online, logo, avatar_seed, accessory, engine, model, cwd, scope, owner_project_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, NULL, ?, ?, 'pi', '', NULL, 'project', ?, ?, ?)
    `).run(paId, projectAssistantBot.name, projectAssistantBot.role, projectAssistantBot.color, projectAssistantBot.initials, projectAssistantBot.avatarSeed, projectAssistantBot.accessory, id, now, now)

    db.prepare('INSERT INTO project_bots(project_id, bot_id, sort_order) VALUES (?, ?, -1)').run(id, paId)

    db.prepare(`
      INSERT INTO conversations(id, project_id, kind, name, subtitle, logo, pinned, unread, created_at, updated_at)
      VALUES (?, ?, 'direct', ?, ?, NULL, 0, 0, ?, ?)
    `).run(paConvId, id, PROJECT_ASSISTANT_NAME, PROJECT_ASSISTANT_ROLE, now, now)
    db.prepare('INSERT INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, 0)').run(paConvId, 'me')
    db.prepare('INSERT INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, 1)').run(paConvId, paId)

    db.prepare(`
      INSERT INTO direct_tabs(id, bot_id, project_id, title, kind, engine, model, thinking_level, sort_order, created_at)
      VALUES (?, ?, ?, '新对话', 'chat', 'pi', '', '', 0, ?)
    `).run(paTabId, paId, id, now)

    const selectBot = db.prepare('SELECT * FROM bots WHERE id = ?')
    templateIds.forEach((tplId) => {
      const tplRow = selectBot.get(tplId) as Record<string, unknown> | undefined
      if (!tplRow) return
      const entry = cloneTemplateRowInTx(db, tplRow, id, clonedEntries.length, now)
      clonedEntries.push(entry)
    })

    const clonedBotIds = clonedEntries.map((e) => e.bot.id)
    const groupMembers = ['me', gaId, ...clonedBotIds]
    const groupSubtitle = `${groupMembers.length - 1} 个 bot · 1 位成员`

    db.prepare(`
      INSERT INTO conversations(id, project_id, kind, name, subtitle, logo, pinned, unread, created_at, updated_at)
      VALUES (?, ?, 'group', ?, ?, NULL, 1, 0, ?, ?)
    `).run(groupId, id, groupName, groupSubtitle, now, now)

    groupMembers.forEach((m, idx) => {
      db.prepare('INSERT INTO conversation_members(conversation_id, member_id, sort_order) VALUES (?, ?, ?)').run(groupId, m, idx)
    })
  })
  tx()

  const clonedBotIds = clonedEntries.map((e) => e.bot.id)
  const groupMembers = ['me', gaId, ...clonedBotIds]
  const group: Conversation = {
    id: groupId,
    projectId: id,
    name: groupName,
    kind: 'group',
    subtitle: `${groupMembers.length - 1} 个 bot · 1 位成员`,
    members: groupMembers,
    pinned: true,
    unread: 0,
  }

  const defaultMemory = `# ${name} 项目记忆\n\n${rootPath ? `- 仓库根目录：\`${rootPath}\`\n` : ''}- 在此记录本项目独有的架构、端口与开发约定。`
  fileStore.writeProjectMemory(host.id, id, defaultMemory)
  const assistantSoul = `# 群助手\n\n负责「${groupName}」的讨论整理、每日汇报、待办追踪，以及维护当前项目的共享记忆（MEMORY.md）与群产物。回复简洁、结构化，不直接修改业务源码。`
  fileStore.ensureBotWorkspace(host.id, gaId, assistantSoul, '')
  const paSoul = `# ${PROJECT_ASSISTANT_NAME}\n\n「${name}」的默认项目助手，协助完成日常问答、代码开发与终端任务。`
  fileStore.ensureBotWorkspace(host.id, paId, paSoul, '')

  const soul: Record<string, string> = { [gaId]: assistantSoul, [paId]: paSoul }
  const memory: Record<string, string> = { [gaId]: '', [paId]: '' }
  for (const entry of clonedEntries) {
    const docs = fileStore.cloneBotWorkspace(
      host.id,
      entry.sourceBotId,
      entry.bot.id,
      `# ${entry.bot.name}\n\n${entry.bot.role}`,
      '',
    )
    soul[entry.bot.id] = docs.soul
    memory[entry.bot.id] = docs.memory
  }

  const project: Project = {
    id,
    name,
    kind: 'project',
    initials,
    logo: input.logo || undefined,
    color: 'indigo',
    hostId,
    rootPath,
    botIds: [paId, ...clonedBotIds],
    memory: defaultMemory,
  }
  return {
    project,
    group,
    assistantBot,
    clonedBots: [projectAssistantBot, ...clonedEntries.map((e) => e.bot)],
    conversations: [paConversation, ...clonedEntries.map((e) => e.conversation)],
    defaultTabs: [paDefaultTab, ...clonedEntries.map((e) => e.defaultTab)],
    soul,
    memory,
  }
}

export function updateProject(
  db: Database.Database,
  fileStore: BotFileStore,
  host: HostConfig,
  projectId: string,
  patch: UpdateProjectPatch,
): Project {
  const row = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as Record<string, unknown> | undefined
  if (!row) throw new Error(`Project not found: ${projectId}`)
  const nextName = patch.name !== undefined ? patch.name.trim() || String(row.name) : String(row.name)
  const nextInitials = patch.name !== undefined ? (Array.from(nextName.replace(/\s+/g, '')).slice(0, 2).join('').toUpperCase() || 'P') : String(row.initials)
  const nextHostId = patch.hostId !== undefined ? (patch.hostId.trim() || 'local') : String(row.host_id ?? 'local')
  const nextRootPath = patch.rootPath !== undefined ? (patch.rootPath.trim() || null) : (row.root_path as string | null)
  const nextLogo = patch.logo !== undefined ? (patch.logo || null) : (row.logo as string | null)
  const now = new Date().toISOString()

  db.prepare(`
    UPDATE projects SET name = ?, initials = ?, host_id = ?, root_path = ?, logo = ?, updated_at = ?
    WHERE id = ?
  `).run(nextName, nextInitials, nextHostId, nextRootPath, nextLogo, now, projectId)

  const botIds = (db.prepare('SELECT bot_id FROM project_bots WHERE project_id = ? ORDER BY sort_order ASC').all(projectId) as Array<{ bot_id: string }>).map((b) => b.bot_id)
  return {
    id: projectId,
    name: nextName,
    kind: row.kind === 'general' ? 'general' : 'project',
    initials: nextInitials,
    logo: nextLogo ?? undefined,
    color: String(row.color ?? 'indigo'),
    hostId: nextHostId,
    rootPath: nextRootPath ?? undefined,
    botIds,
    memory: fileStore.readProjectMemory(host.id, projectId),
  }
}

export function resetProjectsHost(db: Database.Database, removedHostId: string): void {
  db.prepare("UPDATE projects SET host_id = 'local', updated_at = ? WHERE host_id = ?").run(
    new Date().toISOString(),
    removedHostId,
  )
}

export function deleteProject(
  db: Database.Database,
  fileStore: BotFileStore,
  host: HostConfig,
  projectId: string,
): void {
  if (projectId === GENERAL_PROJECT_ID || projectId === DEFAULT_PROJECT_ID) return
  const ownedBots = (
    db.prepare('SELECT id FROM bots WHERE owner_project_id = ?').all(projectId) as Array<{ id: string }>
  ).map((b) => b.id)
  const candidateRows = db
    .prepare(`
      SELECT m.attachments_json FROM messages m
      INNER JOIN conversations c ON c.id = m.conversation_id
      WHERE c.project_id = ? AND m.attachments_json IS NOT NULL
    `)
    .all(projectId) as Array<{ attachments_json: string | null }>
  const candidatePaths = extractAttachmentPaths(candidateRows)
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM conversations WHERE project_id = ?').run(projectId)
    db.prepare('DELETE FROM direct_tabs WHERE project_id = ?').run(projectId)
    if (ownedBots.length > 0) {
      const delBot = db.prepare('DELETE FROM bots WHERE id = ?')
      for (const bid of ownedBots) {
        delBot.run(bid)
      }
    }
    db.prepare('DELETE FROM projects WHERE id = ?').run(projectId)
    db.prepare('UPDATE projects SET is_active = 1 WHERE id = ?').run(DEFAULT_PROJECT_ID)
  })
  tx()
  for (const bid of ownedBots) {
    fileStore.removeBotWorkspace(host.id, bid)
  }
  pruneUnreferencedAttachments(db, fileStore, candidatePaths)
}

export function reorderProjects(db: Database.Database, projectIds: string[]): void {
  const existingRows = db
    .prepare("SELECT id FROM projects WHERE kind = 'project' ORDER BY sort_order ASC, created_at ASC")
    .all() as Array<{ id: string }>
  const existingSet = new Set(existingRows.map((r) => r.id))
  const ordered: string[] = []
  const seen = new Set<string>()
  for (const id of projectIds) {
    if (existingSet.has(id) && !seen.has(id)) {
      ordered.push(id)
      seen.add(id)
    }
  }
  for (const row of existingRows) {
    if (!seen.has(row.id)) {
      ordered.push(row.id)
    }
  }
  const now = new Date().toISOString()
  const updateGeneral = db.prepare("UPDATE projects SET sort_order = 0 WHERE kind = 'general'")
  const updateProject = db.prepare('UPDATE projects SET sort_order = ?, updated_at = ? WHERE id = ?')
  const tx = db.transaction(() => {
    updateGeneral.run()
    ordered.forEach((id, idx) => {
      updateProject.run(idx + 1, now, id)
    })
  })
  tx()
}

export function toggleProjectBot(
  db: Database.Database,
  fileStore: BotFileStore,
  host: HostConfig,
  projectId: string,
  botId: string,
): Project {
  const exists = db.prepare('SELECT 1 FROM project_bots WHERE project_id = ? AND bot_id = ?').get(projectId, botId)
  if (exists) {
    db.prepare('DELETE FROM project_bots WHERE project_id = ? AND bot_id = ?').run(projectId, botId)
  } else {
    const cnt = (db.prepare('SELECT COUNT(*) AS cnt FROM project_bots WHERE project_id = ?').get(projectId) as { cnt: number }).cnt
    db.prepare('INSERT INTO project_bots(project_id, bot_id, sort_order) VALUES (?, ?, ?)').run(projectId, botId, cnt)
  }
  return updateProject(db, fileStore, host, projectId, {})
}

export function cloneTemplateBot(
  db: Database.Database,
  fileStore: BotFileStore,
  host: HostConfig,
  projectId: string,
  templateBotId: string,
): {
  project: Project
  bot: Person
  conversation: Conversation
  defaultTab: DirectTab
  soul: string
  memory: string
} {
  const tplRow = db.prepare('SELECT * FROM bots WHERE id = ?').get(templateBotId) as Record<string, unknown> | undefined
  if (!tplRow) throw new Error(`Template bot not found: ${templateBotId}`)
  const now = new Date().toISOString()
  let cloned!: {
    sourceBotId: string
    bot: Person
    conversation: Conversation
    defaultTab: DirectTab
  }
  const tx = db.transaction(() => {
    const cnt = (
      db.prepare('SELECT COUNT(*) AS cnt FROM project_bots WHERE project_id = ?').get(projectId) as { cnt: number }
    ).cnt
    cloned = cloneTemplateRowInTx(db, tplRow, projectId, cnt, now)
  })
  tx()

  const docs = fileStore.cloneBotWorkspace(
    host.id,
    cloned.sourceBotId,
    cloned.bot.id,
    `# ${cloned.bot.name}\n\n${cloned.bot.role}`,
    '',
  )
  const project = updateProject(db, fileStore, host, projectId, {})
  return {
    project,
    bot: cloned.bot,
    conversation: cloned.conversation,
    defaultTab: cloned.defaultTab,
    soul: docs.soul,
    memory: docs.memory,
  }
}

export function setActiveProject(db: Database.Database, projectId: string): void {
  const tx = db.transaction(() => {
    db.prepare('UPDATE projects SET is_active = 0').run()
    db.prepare('UPDATE projects SET is_active = 1 WHERE id = ?').run(projectId)
  })
  tx()
}
