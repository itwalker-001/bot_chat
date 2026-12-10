import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')

function loadTs(relPath) {
  const { outputFiles } = buildSync({
    entryPoints: [fileURLToPath(new URL(relPath, import.meta.url))],
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'cjs',
    write: false,
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', outputFiles[0].text)(mod, mod.exports, require)
  return mod.exports
}

const { BotFileStore } = loadTs('../src/main/storage/file-store.ts')
const { LocalSqliteHostStore } = loadTs('../src/main/storage/host-store.ts')
const { ChatOrchestrator } = loadTs('../src/main/router/chat-orchestrator.ts')
const Database = require('better-sqlite3')

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

test('BotFileStore global skills library supports one-way copy to bot, isolation, and delete', () => {
  const dataDir = makeTempDir('bot-chat-global-skills-')
  const externalDir = makeTempDir('bot-chat-ext-skill-')
  try {
    const store = new BotFileStore(dataDir)

    // 1. Prepare an external skill folder with companion file and .git/config
    const extSkillDir = path.join(externalDir, 'code-review')
    fs.mkdirSync(path.join(extSkillDir, 'references'), { recursive: true })
    fs.mkdirSync(path.join(extSkillDir, '.git'), { recursive: true })
    fs.writeFileSync(
      path.join(extSkillDir, '.git', 'config'),
      '[remote "origin"]\n\turl = git@github.com:acme/code-review-skill.git\n',
      'utf-8',
    )
    fs.writeFileSync(
      path.join(extSkillDir, 'SKILL.md'),
      '---\nname: code-review\ndescription: Review PRs carefully\n---\n# Code Review\n',
      'utf-8',
    )
    fs.writeFileSync(path.join(extSkillDir, 'references', 'checklist.md'), '- Check tests\n', 'utf-8')

    // 2. Import into global skills library (auto-detects sourceUrl from .git/config)
    const imported = store.importGlobalSkillFromPath(extSkillDir)
    assert.equal(imported.name, 'code-review')
    assert.equal(imported.description, 'Review PRs carefully')
    assert.equal(imported.sourceUrl, 'https://github.com/acme/code-review-skill')

    // 2b. Update display metadata (displayName, logo icon/color, category, author, sourceUrl) and preserve body
    const updated = store.updateGlobalSkillMeta(imported.path, {
      displayName: '代码审查助手',
      category: '研发',
      author: 'z.ai',
      icon: 'shield',
      color: 'emerald',
      sourceUrl: 'https://github.com/z-ai/code-review',
    })
    assert.equal(updated.displayName, '代码审查助手')
    assert.equal(updated.category, '研发')
    assert.equal(updated.author, 'z.ai')
    assert.equal(updated.icon, 'shield')
    assert.equal(updated.color, 'emerald')
    assert.equal(updated.sourceUrl, 'https://github.com/z-ai/code-review')
    const rawAfterUpdate = fs.readFileSync(imported.path, 'utf-8')
    assert.match(rawAfterUpdate, /# Code Review/)

    const globalList = store.listGlobalSkills()
    assert.equal(globalList.length, 1)
    assert.equal(globalList[0].name, 'code-review')
    assert.ok(fs.existsSync(path.join(store.getGlobalSkillsDir(), 'code-review', 'references', 'checklist.md')))

    // 3. Install a copy from global library into bot-a
    const installed = store.installGlobalSkillToBot('host-1', 'bot-a', globalList[0].path)
    assert.equal(installed.skill.name, 'code-review')
    assert.equal(installed.relTarget, 'code-review')
    const botASkills = store.listBotSkills('host-1', 'bot-a')
    assert.ok(botASkills.some((s) => s.name === 'code-review'))

    // 4. Verify copy isolation: editing bot-a copy does NOT change global library
    const botACopyMd = path.join(store.getBotSkillsDir('host-1', 'bot-a'), 'code-review', 'SKILL.md')
    fs.writeFileSync(
      botACopyMd,
      '---\nname: code-review\ndescription: Customized for Bot A\n---\n# Bot A Custom\n',
      'utf-8',
    )
    assert.equal(store.listGlobalSkills()[0].description, 'Review PRs carefully')

    // 5. Remove from global library does NOT remove bot copies
    store.removeGlobalSkill(globalList[0].path)
    assert.equal(store.listGlobalSkills().length, 0)
    assert.ok(fs.existsSync(botACopyMd))

    // 6. Security guard: reject outside paths and invalid directories
    assert.throws(() => store.removeGlobalSkill(botACopyMd), /仅允许删除全局技能库目录内的技能/)
    assert.throws(() => store.importGlobalSkillFromPath(externalDir), /未找到 SKILL\.md/)
    assert.equal('saveBotSkillToGlobal' in store, false)
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
    fs.rmSync(externalDir, { recursive: true, force: true })
  }
})

test('SqliteHostStore.ensureSkillCurator creates isolated curator bot, conversation, tab and accepts messages', async () => {
  const dataDir = makeTempDir('bot-chat-curator-db-')
  const fileStore = new BotFileStore(dataDir)
  const hostStore = new LocalSqliteHostStore(dataDir, fileStore)
  const host = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }
  try {
    const first = await hostStore.ensureSkillCurator(host)
    assert.equal(first.bot.id, 'sys-skill-curator')
    assert.equal(first.bot.isTemplate, false)
    assert.equal(first.conversation.id, 'system-skills::sys-skill-curator')
    assert.equal(first.conversation.projectId, 'system-skills')
    // IPC resolves the recipient from the second segment of a direct conversation ID.
    const routedBotId = first.conversation.id.split('::')[1]
    assert.equal(routedBotId, first.bot.id)
    assert.equal((await hostStore.getBot(host, routedBotId))?.id, first.bot.id)
    assert.equal(first.tab.botId, 'sys-skill-curator')

    // Calling twice is idempotent
    const second = await hostStore.ensureSkillCurator(host)
    assert.equal(second.conversation.id, first.conversation.id)
    assert.equal(second.tab.id, first.tab.id)

    // Sending a direct message to the curator succeeds in SQLite
    const msg = await hostStore.sendMessage(host, {
      conversationId: first.conversation.id,
      projectId: first.conversation.projectId,
      tabId: first.tab.id,
      text: '帮我搜索并安装 SVG Logo Designer skill',
    })
    assert.equal(msg.sender, 'me')
    assert.equal(msg.text, '帮我搜索并安装 SVG Logo Designer skill')

    await hostStore.upsertTab(host, { ...first.tab, model: 'test-model' })
    const adapterCalls = []
    const adapter = {
      id: 'pi',
      getSessionRouteKey: () => 'official',
      sendMessage: async (input, onEvent) => {
        adapterCalls.push(input)
        onEvent({ type: 'text_delta', delta: '已收到技能安装请求' })
        onEvent({ type: 'turn_end', runId: 'curator-test' })
      },
    }
    const emitted = []
    const orchestrator = new ChatOrchestrator({
      hostStore,
      fileStore,
      registry: { get: () => adapter, require: () => adapter },
      emitScoped: (event) => emitted.push(event),
      resolveHost: () => host,
    })
    await orchestrator.runDirectTurn({
      host,
      conversationId: first.conversation.id,
      projectId: first.conversation.projectId,
      botId: routedBotId,
      tabId: first.tab.id,
      userMessageId: msg.id,
      userText: msg.text,
    })
    const deadline = Date.now() + 3000
    while (!emitted.some(({ event }) => event.type === 'turn_end' && event.runId === 'curator-test')) {
      assert.ok(Date.now() < deadline, 'Timed out waiting for curator reply')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.equal(adapterCalls.length, 1)
    const history = await hostStore.getDirectTabMessages(host, first.conversation.id, first.tab.id, first.tab.id)
    assert.ok(history.some((message) => message.sender === first.bot.id && message.text === '已收到技能安装请求'))
  } finally {
    hostStore.checkpointAndCloseAll()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

for (const canonicalExists of [false, true]) {
  test(`ensureSkillCurator migrates reversed conversation IDs without losing history (canonical exists: ${canonicalExists})`, async () => {
    const dataDir = makeTempDir('bot-chat-curator-migration-')
    const fileStore = new BotFileStore(dataDir)
    const hostStore = new LocalSqliteHostStore(dataDir, fileStore)
    const host = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }
    const canonicalId = 'system-skills::sys-skill-curator'
    const legacyId = 'sys-skill-curator::system-skills'
    try {
      const first = await hostStore.ensureSkillCurator(host)
      const message = await hostStore.sendMessage(host, {
        conversationId: first.conversation.id,
        projectId: 'system-skills',
        tabId: first.tab.id,
        text: '保留原来的技能安装请求',
      })
      await hostStore.updateTabSessionId(host, first.tab.id, 'existing-session')
      hostStore.checkpointAndCloseAll()

      const db = new Database(path.join(fileStore.getHostDir(host.id), 'bot-chat.sqlite'))
      db.pragma('foreign_keys = ON')
      try {
        db.transaction(() => {
          db.prepare(`
            INSERT INTO conversations(id, project_id, kind, name, subtitle, pinned, unread, created_at, updated_at)
            SELECT ?, project_id, kind, name, subtitle, pinned, unread, created_at, updated_at
            FROM conversations WHERE id = ?
          `).run(legacyId, canonicalId)
          db.prepare(`
            INSERT INTO conversation_members(conversation_id, member_id, sort_order)
            SELECT ?, member_id, sort_order FROM conversation_members WHERE conversation_id = ?
          `).run(legacyId, canonicalId)
          db.prepare('UPDATE messages SET conversation_id = ? WHERE id = ?').run(legacyId, message.id)
          db.prepare(`
            INSERT INTO artifacts(id, conversation_id, message_id, producer_bot_id, kind, title, ref, access, created_at)
            VALUES ('legacy-artifact', ?, ?, 'sys-skill-curator', 'doc', '技能说明', 'skill.md', 'read-only', ?)
          `).run(legacyId, message.id, new Date().toISOString())
          if (!canonicalExists) db.prepare('DELETE FROM conversations WHERE id = ?').run(canonicalId)
        })()
      } finally {
        db.close()
      }

      const migrated = await hostStore.ensureSkillCurator(host)
      assert.equal(migrated.conversation.id, canonicalId)
      assert.deepEqual(migrated.conversation.members, ['me', 'sys-skill-curator'])
      assert.equal(await hostStore.getConversation(host, legacyId), undefined)
      const preserved = await hostStore.getMessageById(host, message.id)
      assert.equal(preserved.conversationId, canonicalId)
      assert.equal(preserved.text, message.text)
      assert.equal(preserved.tabId, first.tab.id)
      assert.equal(migrated.tab.externalSessionId, 'existing-session')
      assert.equal((await hostStore.ensureSkillCurator(host)).conversation.id, canonicalId)
      hostStore.checkpointAndCloseAll()

      const checkDb = new Database(path.join(fileStore.getHostDir(host.id), 'bot-chat.sqlite'))
      try {
        assert.equal(checkDb.prepare('SELECT conversation_id FROM artifacts WHERE id = ?').get('legacy-artifact').conversation_id, canonicalId)
        assert.deepEqual(checkDb.pragma('foreign_key_check'), [])
      } finally {
        checkDb.close()
      }
    } finally {
      hostStore.checkpointAndCloseAll()
      fs.rmSync(dataDir, { recursive: true, force: true })
    }
  })
}

test('BotFileStore lists symlinked skill folders and folded YAML descriptions', () => {
  const dataDir = makeTempDir('bot-chat-global-skills-link-')
  const realDir = makeTempDir('bot-chat-real-skill-')
  try {
    const store = new BotFileStore(dataDir)
    const real = path.join(realDir, 'foo')
    fs.mkdirSync(real, { recursive: true })
    fs.writeFileSync(
      path.join(real, 'SKILL.md'),
      '---\nname: foo\ndescription: >\n  Long folded\n  description here\n---\n# Foo\n',
      'utf-8',
    )
    fs.symlinkSync(real, path.join(store.getGlobalSkillsDir(), 'foo'))
    const skills = store.listGlobalSkills()
    assert.equal(skills.length, 1)
    assert.equal(skills[0].name, 'foo')
    assert.equal(skills[0].description, 'Long folded description here')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
    fs.rmSync(realDir, { recursive: true, force: true })
  }
})
