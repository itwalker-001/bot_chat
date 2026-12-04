// Run with: ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron scripts/test-project-templates.cjs
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { build } = require('esbuild')

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-template-test-'))
const bundleHostStore = path.join(tempDir, 'host-store.cjs')
const bundleFileStore = path.join(tempDir, 'file-store.cjs')

async function main() {
  const betterSqlitePath = require.resolve('better-sqlite3')
  await build({
    entryPoints: [path.join(__dirname, '../src/main/storage/host-store.ts')],
    outfile: bundleHostStore,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    plugins: [
      {
        name: 'external-better-sqlite3',
        setup(b) {
          b.onResolve({ filter: /^better-sqlite3$/ }, () => ({ path: betterSqlitePath, external: true }))
        },
      },
    ],
  })
  await build({
    entryPoints: [path.join(__dirname, '../src/main/storage/file-store.ts')],
    outfile: bundleFileStore,
    bundle: true,
    platform: 'node',
    format: 'cjs',
  })

  const { LocalSqliteHostStore } = require(bundleHostStore)
  const { BotFileStore } = require(bundleFileStore)
  const dataDir = path.join(tempDir, 'data')
  const fileStore = new BotFileStore(dataDir)
  const store = new LocalSqliteHostStore(dataDir, fileStore)
  const host = { id: 'local', kind: 'local', name: '本机', status: 'connected' }

  try {
    // 1. Load initial snapshot & verify general project is named 'Bot 库'
    const initial = await store.loadSnapshot(host)
    const generalProj = initial.projects.find((p) => p.kind === 'general')
    assert.ok(generalProj, 'general template library project should exist')
    assert.equal(generalProj.name, 'Bot 库')

    // 2. Create a template Bot in 'general' with SOUL, MEMORY, and a custom skill
    const createdTpl = await store.createBot(host, {
      name: '架构师模板',
      role: '系统架构设计',
      engine: 'agy',
      model: 'claude-sonnet',
      projectId: 'general',
    })
    assert.equal(createdTpl.bot.isTemplate, true)
    assert.equal(createdTpl.bot.ownerProjectId, undefined)

    fileStore.writeDoc(host.id, createdTpl.bot.id, 'soul', '# 架构师\n\n专注系统架构设计')
    fileStore.writeDoc(host.id, createdTpl.bot.id, 'memory', '- 偏好简洁分层架构')
    const customSkillDir = path.join(fileStore.getBotSkillsDir(host.id, createdTpl.bot.id), 'arch-review')
    fs.mkdirSync(customSkillDir, { recursive: true })
    fs.writeFileSync(path.join(customSkillDir, 'SKILL.md'), '---\nname: arch-review\ndescription: Arch review\n---\n')

    // 3. Create a new project selecting the template Bot
    const createdProj = await store.createProject(host, {
      name: '支付网关',
      hostId: 'local',
      rootPath: '/tmp/payment',
      botIds: [createdTpl.bot.id],
    })
    assert.equal(createdProj.clonedBots.length, 1)
    const cloned = createdProj.clonedBots[0]
    assert.notEqual(cloned.id, createdTpl.bot.id, 'cloned bot must have its own independent ID')
    assert.equal(cloned.isTemplate, false)
    assert.equal(cloned.ownerProjectId, createdProj.project.id)
    assert.equal(cloned.name, '架构师模板')
    assert.equal(cloned.engine, 'agy')
    assert.equal(cloned.model, 'claude-sonnet')
    assert.deepEqual(createdProj.project.botIds, [cloned.id])
    assert.ok(createdProj.group.members.includes(cloned.id), 'project group should contain cloned bot')
    assert.ok(!createdProj.group.members.includes(createdTpl.bot.id), 'project group must NOT reference template bot directly')

    // Verify SOUL, MEMORY, and custom skill were copied to cloned bot workspace
    assert.equal(fileStore.readDoc(host.id, cloned.id, 'soul'), '# 架构师\n\n专注系统架构设计')
    assert.equal(fileStore.readDoc(host.id, cloned.id, 'memory'), '- 偏好简洁分层架构')
    assert.ok(
      fs.existsSync(path.join(fileStore.getBotSkillsDir(host.id, cloned.id), 'arch-review', 'SKILL.md')),
      'custom skill should be copied to cloned bot',
    )

    // 4. Editing cloned bot does not mutate template bot
    await store.updateBot(host, cloned.id, { name: '支付架构师', model: 'gemini-pro' })
    const afterEdit = await store.loadSnapshot(host)
    assert.equal(afterEdit.people[cloned.id].name, '支付架构师')
    assert.equal(afterEdit.people[createdTpl.bot.id].name, '架构师模板')
    assert.equal(afterEdit.people[createdTpl.bot.id].model, 'claude-sonnet')

    // 5. Clone template bot into an existing project
    const clonedAgain = await store.cloneTemplateBot(host, createdProj.project.id, createdTpl.bot.id)
    assert.notEqual(clonedAgain.bot.id, createdTpl.bot.id)
    assert.notEqual(clonedAgain.bot.id, cloned.id)
    assert.equal(clonedAgain.bot.ownerProjectId, createdProj.project.id)
    assert.equal(clonedAgain.soul, '# 架构师\n\n专注系统架构设计')
    assert.equal(clonedAgain.project.botIds.length, 2)

    // 6. Delete project cleans up cloned bots and group assistant, preserving template bot
    await store.deleteProject(host, createdProj.project.id)
    const afterDelete = await store.loadSnapshot(host)
    assert.ok(afterDelete.people[createdTpl.bot.id], 'template bot must survive project deletion')
    assert.equal(afterDelete.people[cloned.id], undefined, 'project cloned bot should be deleted')
    assert.equal(afterDelete.people[clonedAgain.bot.id], undefined, 'second cloned bot should be deleted')
    assert.equal(afterDelete.people[createdProj.assistantBot.id], undefined, 'project group assistant should be deleted')

    console.log('project templates & cloning: OK')
  } finally {
    store.checkpointAndCloseAll()
    fileStore.closeAllWatchers()
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
