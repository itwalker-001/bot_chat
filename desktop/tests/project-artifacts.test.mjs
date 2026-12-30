import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')

function load(relative, customRequire = require) {
  const { outputFiles } = buildSync({
    entryPoints: [fileURLToPath(new URL(relative, import.meta.url))],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    write: false,
    alias: { '@shared': fileURLToPath(new URL('../src/shared', import.meta.url)) },
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', outputFiles[0].text)(mod, mod.exports, customRequire)
  return mod.exports
}

const { deriveSourceNameFromGitUrl } = load('../src/shared/project-artifacts.ts')
const {
  ProjectArtifactsService,
  extractHtmlTitle,
  extractMarkdownTitle,
  inferArtifactFromText,
  inferFormatFromFileExt,
  scanLocalArtifactDirectory,
} = load('../src/main/runtime/project-artifacts.ts')
const { HtmlPreviewService } = load('../src/main/runtime/html-preview.ts')
const { BotFileStore } = load('../src/main/storage/file-store.ts')
const { LocalSqliteHostStore } = load('../src/main/storage/host-store.ts')

const localHost = { id: 'local', name: '本机', kind: 'local', status: 'connected' }

function runGit(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'BotChat Test',
      GIT_AUTHOR_EMAIL: 'test@botchat.local',
      GIT_COMMITTER_NAME: 'BotChat Test',
      GIT_COMMITTER_EMAIL: 'test@botchat.local',
    },
  })
}

async function createSampleDesignBareRepo(root) {
  const bareDir = path.join(root, 'guardian-design.git')
  const workDir = path.join(root, 'seed-work')
  await mkdir(bareDir, { recursive: true })
  await mkdir(workDir, { recursive: true })
  runGit(['init', '--bare', bareDir], root)
  runGit(['init', '-b', 'main'], workDir)
  runGit(['remote', 'add', 'origin', bareDir], workDir)

  await mkdir(path.join(workDir, '集中部署', 'prototype', 'css'), { recursive: true })
  await mkdir(path.join(workDir, '集中部署', 'prototype', 'js'), { recursive: true })
  await writeFile(
    path.join(workDir, 'guardian-consumable-tracking-prototype-v6.html'),
    '<!doctype html><html><head><title>Guardian 耗材追踪原型 &amp; 看板</title></head><body><h1>V6</h1></body></html>',
  )
  await writeFile(
    path.join(workDir, '集中部署', 'Guardian3.0-多节点联邦架构图.html'),
    '<!doctype html><html><head><title>Guardian 3.0 多节点联邦架构图</title></head><body><svg/></body></html>',
  )
  await writeFile(
    path.join(workDir, '集中部署', 'Guardian3.0集中部署-方案与原型说明.md'),
    '# Guardian 3.0 集中部署方案说明\n\n查看 [交互原型](prototype/index.html)。\n',
  )
  await writeFile(
    path.join(workDir, '集中部署', 'prototype', 'index.html'),
    '<!doctype html><html><head><title>Guardian 3.0 集中部署交互原型</title></head><body><a href="index.zh.html">中文</a></body></html>',
  )
  await writeFile(
    path.join(workDir, '集中部署', 'prototype', 'index.zh.html'),
    '<!doctype html><html><head><title>集中部署（中文版）</title><link rel="stylesheet" href="css/app.css"></head><body>中文原型</body></html>',
  )
  await writeFile(
    path.join(workDir, '集中部署', 'prototype', 'index.en.html'),
    '<!doctype html><html><head><title>Centralized Deployment (EN)</title></head><body>EN</body></html>',
  )
  await writeFile(path.join(workDir, '集中部署', 'prototype', 'css', 'app.css'), 'body { color: #333; }')
  await writeFile(path.join(workDir, '集中部署', 'prototype', 'js', 'app.js'), 'console.log("ok")')

  runGit(['add', '.'], workDir)
  runGit(['commit', '-m', 'init design prototype'], workDir)
  runGit(['push', '-u', 'origin', 'main'], workDir)

  // Create a version branch 2.4.12 with an extra prototype file
  runGit(['checkout', '-b', '2.4.12'], workDir)
  await writeFile(
    path.join(workDir, 'release-2.4.12-demo.html'),
    '<!doctype html><html><head><title>2.4.12 专属原型</title></head><body>2.4.12</body></html>',
  )
  runGit(['add', '.'], workDir)
  runGit(['commit', '-m', 'add 2.4.12 prototype'], workDir)
  runGit(['push', '-u', 'origin', '2.4.12'], workDir)
  runGit(['checkout', 'main'], workDir)

  return { bareDir, workDir }
}

test('title extraction and Git URL name derivation handle entities, headings, and edge cases', () => {
  assert.equal(
    deriveSourceNameFromGitUrl('http://gitlab.baicome.cn/software/prod/guardian/guardian-design.git'),
    'guardian-design',
  )
  assert.equal(deriveSourceNameFromGitUrl('git@github.com:org/ui-kit.git/'), 'ui-kit')
  assert.equal(extractHtmlTitle('<head><title>  A &amp; B &#39;Demo&#39;  </title></head>'), "A & B 'Demo'")
  assert.equal(extractHtmlTitle('<title>Document</title>'), '')
  assert.equal(extractMarkdownTitle('\n# **Guardian** 3.0 架构说明 ##\n\n正文'), 'Guardian 3.0 架构说明')
})

test('local scanner aggregates index.html bundles, extracts titles, and skips ignored directories', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bot-chat-art-scan-'))
  try {
    await mkdir(path.join(root, '集中部署', 'prototype', 'css'), { recursive: true })
    await mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true })
    await mkdir(path.join(root, '.git'), { recursive: true })
    await writeFile(path.join(root, 'node_modules', 'pkg', 'ignored.html'), '<title>Ignored</title>')
    await writeFile(path.join(root, '.git', 'ignored.html'), '<title>Ignored</title>')
    await writeFile(
      path.join(root, 'standalone.html'),
      '<!doctype html><title>单文件原型</title><h1>Hi</h1>',
    )
    await writeFile(
      path.join(root, '集中部署', 'prototype', 'index.html'),
      '<!doctype html><title>集中部署原型</title>',
    )
    await writeFile(
      path.join(root, '集中部署', 'prototype', 'index.zh.html'),
      '<!doctype html><title>中文版</title>',
    )
    await writeFile(
      path.join(root, '集中部署', 'prototype', 'index.en.html'),
      '<!doctype html><title>English</title>',
    )
    await writeFile(path.join(root, '集中部署', 'spec.md'), '# 方案说明\n内容')

    const entries = await scanLocalArtifactDirectory('src-1', root)
    assert.equal(entries.length, 3)

    const standalone = entries.find((e) => e.relPath === 'standalone.html')
    assert.equal(standalone?.kind, 'html-file')
    assert.equal(standalone?.title, '单文件原型')
    assert.equal(standalone?.group, '')

    const bundle = entries.find((e) => e.relPath === '集中部署/prototype/index.html')
    assert.equal(bundle?.kind, 'html-bundle')
    assert.equal(bundle?.title, '集中部署原型')
    assert.equal(bundle?.group, '集中部署')
    assert.deepEqual(
      bundle?.subPages?.map((s) => s.fileName),
      ['index.en.html', 'index.zh.html'],
    )

    const spec = entries.find((e) => e.relPath === '集中部署/spec.md')
    assert.equal(spec?.kind, 'markdown')
    assert.equal(spec?.title, '方案说明')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('ProjectArtifactsService supports Git clone, branch switch, pull sync, browser preview, linked dir, and file import', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'bot-chat-art-e2e-'))
  const dataDir = path.join(tempRoot, 'data')
  const fileStore = new BotFileStore(dataDir)
  const hostStore = new LocalSqliteHostStore(dataDir, fileStore)
  const htmlPreview = new HtmlPreviewService({})
  const service = new ProjectArtifactsService({
    hostStore,
    fileStore,
    sshPool: {},
    htmlPreview,
    getStorageHost: () => localHost,
    resolveHost: (id) => (id === 'local' ? localHost : undefined),
  })

  try {
    const { project } = await hostStore.createProject(localHost, {
      name: 'Guardian',
      hostId: 'local',
      rootPath: tempRoot,
      botIds: [],
    })

    // 1. Add Git repo source
    const { bareDir, workDir } = await createSampleDesignBareRepo(tempRoot)
    const addedGit = await service.addGitSource({
      projectId: project.id,
      gitUrl: bareDir,
    })
    assert.equal(addedGit.ok, true)
    assert.equal(addedGit.item.source.name, 'guardian-design')
    assert.equal(addedGit.item.source.branch, 'main')
    assert.equal(addedGit.item.entries.length, 4)

    const bundle = addedGit.item.entries.find((e) => e.kind === 'html-bundle')
    assert.equal(bundle?.relPath, '集中部署/prototype/index.html')
    assert.equal(bundle?.subPages?.length, 2)

    // 2. Open HTML bundle & verify Chinese path + relative subpage + relative CSS via HtmlPreviewService
    const previewRes = await service.openPreview({
      projectId: project.id,
      sourceId: addedGit.item.source.id,
      relPath: '集中部署/prototype/index.html',
    })
    assert.equal(previewRes.ok, true)
    assert.equal(previewRes.mode, 'browser')
    assert.match(previewRes.previewUrl, /^botchat-preview:\/\//)
    const indexResp = await htmlPreview.handle({ url: previewRes.previewUrl, method: 'GET' })
    assert.equal(indexResp.status, 200)
    assert.match(await indexResp.text(), /index\.zh\.html/)

    const zhUrl = new URL('index.zh.html', previewRes.previewUrl).toString()
    const zhResp = await htmlPreview.handle({ url: zhUrl, method: 'GET' })
    assert.equal(zhResp.status, 200)
    assert.match(await zhResp.text(), /中文原型/)

    const cssUrl = new URL('css/app.css', previewRes.previewUrl).toString()
    const cssResp = await htmlPreview.handle({ url: cssUrl, method: 'GET' })
    assert.equal(cssResp.status, 200)
    assert.match(await cssResp.text(), /color: #333/)

    // 3. Open Markdown spec -> returns file preview input bound to artifactSourceId
    const mdPreview = await service.openPreview({
      projectId: project.id,
      sourceId: addedGit.item.source.id,
      relPath: '集中部署/Guardian3.0集中部署-方案与原型说明.md',
    })
    assert.equal(mdPreview.ok, true)
    assert.equal(mdPreview.mode, 'file')
    assert.equal(mdPreview.fileInput.artifactSourceId, addedGit.item.source.id)

    // 4. Reject path traversal
    const escaped = await service.openPreview({
      projectId: project.id,
      sourceId: addedGit.item.source.id,
      relPath: '../../etc/passwd',
    })
    assert.equal(escaped.ok, false)

    // 5. List branches & switch to 2.4.12
    const branchList = await service.listBranches(project.id, addedGit.item.source.id)
    assert.equal(branchList.ok, true)
    assert.equal(branchList.currentBranch, 'main')
    assert.ok(branchList.branches.includes('main'))
    assert.ok(branchList.branches.includes('2.4.12'))

    const switched = await service.switchBranch(project.id, addedGit.item.source.id, '2.4.12')
    assert.equal(switched.ok, true)
    assert.equal(switched.item.source.branch, '2.4.12')
    assert.ok(switched.item.entries.some((e) => e.relPath === 'release-2.4.12-demo.html'))

    // 6. Push a new commit to upstream 2.4.12 and sync
    runGit(['checkout', '2.4.12'], workDir)
    await writeFile(
      path.join(workDir, 'synced-update.html'),
      '<!doctype html><title>同步新增原型</title>',
    )
    runGit(['add', '.'], workDir)
    runGit(['commit', '-m', 'add synced prototype'], workDir)
    runGit(['push', 'origin', '2.4.12'], workDir)

    const synced = await service.syncSource(project.id, addedGit.item.source.id)
    assert.equal(synced.ok, true)
    assert.ok(synced.item.entries.some((e) => e.relPath === 'synced-update.html'))

    // 7. Linked local directory — removing must NOT delete user's directory
    const userDir = path.join(tempRoot, 'my-local-prototypes')
    await mkdir(userDir, { recursive: true })
    await writeFile(path.join(userDir, 'demo.html'), '<title>本地挂载原型</title>')
    const linked = await service.addLinkedDirSource({
      projectId: project.id,
      dirPath: userDir,
    })
    assert.equal(linked.ok, true)
    assert.equal(linked.item.entries.length, 1)
    assert.equal((await service.removeSource(project.id, linked.item.source.id)).ok, true)
    assert.equal((await stat(path.join(userDir, 'demo.html'))).isFile(), true)

    // 8. Import standalone files — removing MUST clean managed directory
    const imported = await service.importFilesSource({
      projectId: project.id,
      filePaths: [path.join(userDir, 'demo.html')],
    })
    assert.equal(imported.ok, true)
    assert.equal(imported.item.source.kind, 'managed')
    assert.equal(imported.item.entries.length, 1)
    const managedDir = imported.item.source.localPath
    assert.equal((await stat(managedDir)).isDirectory(), true)
    await service.removeSource(project.id, imported.item.source.id)
    await assert.rejects(() => stat(managedDir))

    // 9. Prepare attachment from Git source entry (cross-Bot quoting)
    const gitAtt = await service.prepareAttachment({
      projectId: project.id,
      sourceId: addedGit.item.source.id,
      relPath: 'synced-update.html',
    })
    assert.equal(gitAtt.ok, true)
    assert.equal(gitAtt.attachment.name, 'synced-update.html')
    assert.equal(gitAtt.attachment.mimeType, 'text/html')
    assert.ok(gitAtt.attachment.path)

    // 10. Removing git source cleans cloned copy
    const gitCloneDir = addedGit.item.source.localPath
    await service.removeSource(project.id, addedGit.item.source.id)
    await assert.rejects(() => stat(gitCloneDir))
    assert.deepEqual(await service.list(project.id), [])

    // 11. Four-tier manual chat artifact lifecycle (L1 message -> L2 bot -> L3 group -> L4 project)
    const { bot: pmBot } = await hostStore.createBot(localHost, {
      projectId: project.id,
      name: '产品经理',
      role: 'PRD',
      engine: 'pi',
    })
    const { bot: devBot } = await hostStore.createBot(localHost, {
      projectId: project.id,
      name: '前端开发',
      role: 'Dev',
      engine: 'pi',
    })
    const { group } = await hostStore.createGroup(localHost, {
      projectId: project.id,
      name: '研发协作群',
      members: [pmBot.id, devBot.id],
    })
    const groupMsg = await hostStore.sendMessage(localHost, {
      conversationId: group.id,
      text: '请起草需求说明',
    })

    // Format inference check
    const htmlInferred = inferArtifactFromText('```html\n<!doctype html><title>登录页原型</title><body>hi</body>\n```')
    assert.equal(htmlInferred.format, 'html')
    assert.equal(htmlInferred.title, '登录页原型')

    // Save Markdown message as L1 artifact
    const createdMd = await service.createFromMessage({
      projectId: project.id,
      conversationId: group.id,
      messageId: groupMsg.id,
      producerBotId: pmBot.id,
      content: '# 集中部署 PRD\n\n支持跨节点编排。',
    })
    assert.equal(createdMd.ok, true)
    assert.equal(createdMd.artifact.shareScope, 'message')
    assert.equal(createdMd.artifact.format, 'markdown')
    assert.equal(createdMd.artifact.title, '集中部署 PRD')
    assert.ok(createdMd.artifact.filePath)

    // L1 must NOT auto-aggregate into L2/L3/L4 shared lists when conversationId is omitted
    assert.deepEqual(
      await service.listItems({ projectId: project.id, botId: pmBot.id, groupId: group.id }),
      [],
    )
    // Current conversation view DOES list manually saved message-scoped artifacts (isolated per conversation)
    const convItems = await service.listItems({
      projectId: project.id,
      conversationId: group.id,
      groupId: group.id,
    })
    assert.equal(convItems.length, 1)
    assert.equal(convItems[0].id, createdMd.artifact.id)
    assert.deepEqual(
      await service.listItems({
        projectId: project.id,
        conversationId: 'other-conv',
        scope: 'message',
      }),
      [],
    )

    // Group handoff must NOT auto-attach message artifacts unless explicitly pinned
    const handoffWithoutPin = await hostStore.sendMessage(localHost, {
      conversationId: group.id,
      text: `@${devBot.name} 看一下`,
    })
    assert.deepEqual(handoffWithoutPin.routes?.[0]?.artifacts ?? [], [])

    // Promote manually to L2 (Bot all messages shared)
    const promotedL2 = await service.updateShare({
      projectId: project.id,
      artifactId: createdMd.artifact.id,
      shareScope: 'bot',
      sharedBotId: pmBot.id,
    })
    assert.equal(promotedL2.ok, true)
    assert.equal(promotedL2.artifact.shareScope, 'bot')
    assert.equal(promotedL2.artifact.sharedBotId, pmBot.id)
    assert.equal(
      (await service.listItems({ projectId: project.id, botId: pmBot.id, scope: 'bot' })).length,
      1,
    )
    assert.equal(
      (await service.listItems({ projectId: project.id, botId: devBot.id, scope: 'bot' })).length,
      0,
    )

    // Promote manually to L3 (Group shared)
    const promotedL3 = await service.updateShare({
      projectId: project.id,
      artifactId: createdMd.artifact.id,
      shareScope: 'group',
      sharedGroupId: group.id,
    })
    assert.equal(promotedL3.ok, true)
    assert.equal(promotedL3.artifact.shareScope, 'group')
    assert.equal(promotedL3.artifact.sharedGroupId, group.id)
    assert.equal(
      (await service.listItems({ projectId: project.id, botId: pmBot.id, scope: 'bot' })).length,
      0,
    )
    assert.equal(
      (await service.listItems({ projectId: project.id, groupId: group.id, scope: 'group' })).length,
      1,
    )

    // Promote manually to L4 (Project shared — highest tier, visible to all Bots & groups)
    const promotedL4 = await service.updateShare({
      projectId: project.id,
      artifactId: createdMd.artifact.id,
      shareScope: 'project',
    })
    assert.equal(promotedL4.ok, true)
    assert.equal(promotedL4.artifact.shareScope, 'project')
    assert.equal(
      (await service.listItems({ projectId: project.id, botId: devBot.id })).length,
      1,
    )

    // Rename artifact item (valid + empty guard)
    const emptyRename = await service.renameItem({
      projectId: project.id,
      artifactId: createdMd.artifact.id,
      title: '   ',
    })
    assert.equal(emptyRename.ok, false)

    const renamedMd = await service.renameItem({
      projectId: project.id,
      artifactId: createdMd.artifact.id,
      title: '集中部署 PRD（评审版）',
    })
    assert.equal(renamedMd.ok, true)
    assert.equal(renamedMd.artifact.title, '集中部署 PRD（评审版）')
    const listedAfterRename = await service.listItems({ projectId: project.id, botId: devBot.id })
    assert.equal(listedAfterRename[0]?.title, '集中部署 PRD（评审版）')

    // Preview & prepareAttachment for single artifact
    const itemMdPreview = await service.openItemPreview({
      projectId: project.id,
      artifactId: createdMd.artifact.id,
    })
    assert.equal(itemMdPreview.ok, true)
    assert.equal(itemMdPreview.mode, 'file')
    assert.equal(itemMdPreview.fileInput.artifactId, createdMd.artifact.id)

    const itemAtt = await service.prepareAttachment({
      projectId: project.id,
      artifactId: createdMd.artifact.id,
    })
    assert.equal(itemAtt.ok, true)
    assert.equal(itemAtt.attachment.mimeType, 'text/markdown')
    assert.equal(itemAtt.attachment.path, createdMd.artifact.filePath)

    // Save HTML artifact and verify browser preview
    const createdHtml = await service.createFromMessage({
      projectId: project.id,
      conversationId: group.id,
      messageId: groupMsg.id,
      producerBotId: devBot.id,
      content: '<!doctype html><html><head><title>交互草稿</title></head><body><h1>Hello</h1></body></html>',
    })
    assert.equal(createdHtml.ok, true)
    assert.equal(createdHtml.artifact.format, 'html')
    const itemHtmlPreview = await service.openItemPreview({
      projectId: project.id,
      artifactId: createdHtml.artifact.id,
    })
    assert.equal(itemHtmlPreview.ok, true)
    assert.equal(itemHtmlPreview.mode, 'browser')
    const htmlItemResp = await htmlPreview.handle({ url: itemHtmlPreview.previewUrl, method: 'GET' })
    assert.equal(htmlItemResp.status, 200)
    assert.match(await htmlItemResp.text(), /交互草稿/)

    // Demote back to message scope preserves underlying file and stays visible in current conversation
    const demoted = await service.updateShare({
      projectId: project.id,
      artifactId: createdMd.artifact.id,
      shareScope: 'message',
    })
    assert.equal(demoted.ok, true)
    assert.equal(
      (await service.listItems({ projectId: project.id, botId: devBot.id })).length,
      0,
    )
    assert.equal(
      (
        await service.listItems({
          projectId: project.id,
          conversationId: group.id,
          scope: 'message',
        })
      ).some((a) => a.id === createdMd.artifact.id),
      true,
    )
    assert.equal((await stat(createdMd.artifact.filePath)).isFile(), true)

    // Deleting item cleans managed directory
    const itemDir = path.dirname(createdMd.artifact.filePath)
    assert.equal((await service.deleteItem(project.id, createdMd.artifact.id)).ok, true)
    await assert.rejects(() => stat(itemDir))

    // 12. Direct conversation multi-tab isolation: switching tabs under the same Bot syncs "current conversation" artifacts
    const directConv = `${project.id}::${pmBot.id}`
    const defaultDirectTabId = `tab-${project.id}-${pmBot.id}-main`
    const secondTabId = 'tab-direct-session-2'
    await hostStore.upsertTab(localHost, {
      id: defaultDirectTabId,
      botId: pmBot.id,
      projectId: project.id,
      title: '主聊天',
      kind: 'chat',
    })
    await hostStore.upsertTab(localHost, {
      id: secondTabId,
      botId: pmBot.id,
      projectId: project.id,
      title: '对话 2',
      kind: 'chat',
    })
    const tab1Msg = await hostStore.sendMessage(localHost, {
      conversationId: directConv,
      tabId: defaultDirectTabId,
      text: '主聊天消息',
    })
    const tab2Msg = await hostStore.sendMessage(localHost, {
      conversationId: directConv,
      tabId: secondTabId,
      text: '对话 2 消息',
    })

    const tab1Art = await service.createFromMessage({
      projectId: project.id,
      conversationId: directConv,
      tabId: defaultDirectTabId,
      messageId: tab1Msg.id,
      producerBotId: pmBot.id,
      content: '# 主聊天构建物\n内容 1',
    })
    assert.equal(tab1Art.ok, true)
    assert.equal(tab1Art.artifact.tabId, defaultDirectTabId)

    // Even if tabId is omitted on createFromMessage, insertArtifactItem resolves it from messages.tab_id
    const tab2Art = await service.createFromMessage({
      projectId: project.id,
      conversationId: directConv,
      messageId: tab2Msg.id,
      producerBotId: pmBot.id,
      content: '# 对话 2 构建物\n内容 2',
    })
    assert.equal(tab2Art.ok, true)
    assert.equal(tab2Art.artifact.tabId, secondTabId)

    const visibleInTab1 = await service.listItems({
      projectId: project.id,
      conversationId: directConv,
      tabId: defaultDirectTabId,
      defaultTabId: defaultDirectTabId,
      botId: pmBot.id,
    })
    assert.deepEqual(
      visibleInTab1.map((a) => a.id),
      [tab1Art.artifact.id],
    )

    const visibleInTab2 = await service.listItems({
      projectId: project.id,
      conversationId: directConv,
      tabId: secondTabId,
      defaultTabId: defaultDirectTabId,
      botId: pmBot.id,
    })
    assert.deepEqual(
      visibleInTab2.map((a) => a.id),
      [tab2Art.artifact.id],
    )

    // Promoting tab2 artifact to Bot-wide sharing makes it visible when switching back to tab1
    const promotedTab2 = await service.updateShare({
      projectId: project.id,
      artifactId: tab2Art.artifact.id,
      shareScope: 'bot',
      sharedBotId: pmBot.id,
    })
    assert.equal(promotedTab2.ok, true)
    const visibleInTab1AfterBotShare = await service.listItems({
      projectId: project.id,
      conversationId: directConv,
      tabId: defaultDirectTabId,
      defaultTabId: defaultDirectTabId,
      botId: pmBot.id,
    })
    assert.equal(visibleInTab1AfterBotShare.length, 2)
    assert.ok(visibleInTab1AfterBotShare.some((a) => a.id === tab1Art.artifact.id))
    assert.ok(visibleInTab1AfterBotShare.some((a) => a.id === tab2Art.artifact.id))
  } finally {
    hostStore.checkpointAndCloseAll()
    await rm(tempRoot, { recursive: true, force: true })
  }
})

test('createFromFile copies local binary and markdown files into managed artifacts with inferred format', async () => {
  assert.equal(inferFormatFromFileExt('.exe'), 'file')
  assert.equal(inferFormatFromFileExt('.deb'), 'file')
  assert.equal(inferFormatFromFileExt('.md'), 'markdown')
  assert.equal(inferFormatFromFileExt('.html'), 'html')
  assert.equal(inferFormatFromFileExt('.pdf'), 'pdf')
  assert.equal(inferFormatFromFileExt('.svg'), 'svg')
  assert.equal(inferFormatFromFileExt('.ts'), 'code')

  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'bot-chat-art-file-'))
  const dataDir = path.join(tempRoot, 'data')
  const projectDir = path.join(tempRoot, 'workspace')
  await mkdir(dataDir, { recursive: true })
  await mkdir(path.join(projectDir, 'release'), { recursive: true })

  const exePath = path.join(projectDir, 'release', 'Bot Chat-Setup-0.11.3-x64.exe')
  const mdPath = path.join(projectDir, 'release', 'notes.md')
  const imgPath = path.join(projectDir, 'release', 'diagram.png')
  const attachImgPath = path.join(tempRoot, 'local-attach-1234.png')
  await writeFile(exePath, Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]))
  await writeFile(mdPath, '# 发布说明\n\n修复了放大模糊问题。\n', 'utf-8')
  await writeFile(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  await writeFile(attachImgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]))

  const fileStore = new BotFileStore(dataDir)
  const hostStore = new LocalSqliteHostStore(dataDir, fileStore)
  const htmlPreview = new HtmlPreviewService({})
  const service = new ProjectArtifactsService({
    hostStore,
    fileStore,
    sshPool: {},
    htmlPreview,
    getStorageHost: () => localHost,
    resolveHost: (id) => (id === 'local' ? localHost : undefined),
  })

  try {
    const { project } = await hostStore.createProject(localHost, {
      name: 'FileArtifactProj',
      rootPath: projectDir,
      hostId: 'local',
      botIds: [],
    })
    const { bot: devBot } = await hostStore.createBot(localHost, {
      projectId: project.id,
      name: '开发',
      role: '开发',
      engine: 'pi',
    })
    const { group: groupConv } = await hostStore.createGroup(localHost, {
      projectId: project.id,
      name: '发布群',
      members: [devBot.id],
    })
    const directConv = `${project.id}::${devBot.id}`
    const directTabId = `tab-${project.id}-${devBot.id}-main`
    await hostStore.upsertTab(localHost, {
      id: directTabId,
      botId: devBot.id,
      projectId: project.id,
      title: '主聊天',
      kind: 'chat',
    })

    const binaryRes = await service.createFromFile({
      projectId: project.id,
      href: `file://${exePath}`,
      conversationId: groupConv.id,
      producerBotId: devBot.id,
      shareScope: 'group',
      sharedGroupId: groupConv.id,
    })
    assert.equal(binaryRes.ok, true, binaryRes.ok ? '' : binaryRes.error)
    assert.equal(binaryRes.artifact.format, 'file')
    assert.equal(binaryRes.artifact.kind, 'file')
    assert.equal(binaryRes.artifact.title, 'Bot Chat-Setup-0.11.3-x64.exe')
    assert.equal(binaryRes.artifact.shareScope, 'group')
    assert.equal(binaryRes.artifact.sharedGroupId, groupConv.id)
    assert.equal(binaryRes.artifact.preview, undefined)
    const copiedExeStat = await stat(binaryRes.artifact.filePath)
    assert.equal(copiedExeStat.size, 6)

    const mdRes = await service.createFromFile({
      projectId: project.id,
      href: 'release/notes.md',
      conversationId: directConv,
      tabId: directTabId,
      producerBotId: devBot.id,
      shareScope: 'message',
    })
    assert.equal(mdRes.ok, true, mdRes.ok ? '' : mdRes.error)
    assert.equal(mdRes.artifact.format, 'markdown')
    assert.equal(mdRes.artifact.kind, 'doc')
    assert.equal(mdRes.artifact.shareScope, 'message')
    assert.match(mdRes.artifact.preview, /发布说明/)

    // Relative image resolved via basePath (DocumentImage)
    const relImgRes = await service.createFromFile({
      projectId: project.id,
      href: './diagram.png',
      basePath: mdPath,
      conversationId: directConv,
      tabId: directTabId,
      producerBotId: devBot.id,
      shareScope: 'message',
    })
    assert.equal(relImgRes.ok, true, relImgRes.ok ? '' : relImgRes.error)
    assert.equal(relImgRes.artifact.format, 'file')
    assert.equal(relImgRes.artifact.title, 'diagram.png')
    assert.equal((await stat(relImgRes.artifact.filePath)).size, 8)

    // Local attachment image via forceLocal with original filename preserved
    const attachImgRes = await service.createFromFile({
      projectId: project.id,
      href: attachImgPath,
      title: '架构截图.png',
      forceLocal: true,
      conversationId: groupConv.id,
      producerBotId: devBot.id,
      shareScope: 'group',
      sharedGroupId: groupConv.id,
    })
    assert.equal(attachImgRes.ok, true, attachImgRes.ok ? '' : attachImgRes.error)
    assert.equal(attachImgRes.artifact.format, 'file')
    assert.equal(attachImgRes.artifact.title, '架构截图.png')
    assert.equal((await stat(attachImgRes.artifact.filePath)).size, 9)
  } finally {
    hostStore.checkpointAndCloseAll()
    await rm(tempRoot, { recursive: true, force: true })
  }
})

test('deleting AI chat sessions, empty tabs, bots, or groups preserves artifacts in project scope', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'bot-chat-art-delete-'))
  const dataDir = path.join(tempRoot, 'data')
  await mkdir(dataDir, { recursive: true })
  const fileStore = new BotFileStore(dataDir)
  const hostStore = new LocalSqliteHostStore(dataDir, fileStore)
  const htmlPreview = new HtmlPreviewService({})
  const service = new ProjectArtifactsService({
    hostStore,
    fileStore,
    sshPool: {},
    htmlPreview,
    getStorageHost: () => localHost,
    resolveHost: (id) => (id === 'local' ? localHost : undefined),
  })

  try {
    const { project } = await hostStore.createProject(localHost, {
      name: 'Orphan Rescue Project',
      rootPath: tempRoot,
      hostId: 'local',
      botIds: [],
    })
    const { bot: devBot } = await hostStore.createBot(localHost, {
      projectId: project.id,
      name: '开发',
      role: 'dev',
      engine: 'pi',
    })
    const { group: groupConv } = await hostStore.createGroup(localHost, {
      projectId: project.id,
      name: '研发群',
      members: [devBot.id],
    })
    const directConv = `${project.id}::${devBot.id}`

    // 1. Session with a message-linked artifact and a detached-file artifact -> deleteSession
    const chatTabId = `tab-${project.id}-${devBot.id}-chat-1`
    await hostStore.upsertTab(localHost, {
      id: chatTabId,
      botId: devBot.id,
      projectId: project.id,
      title: 'AI 聊天 1',
      kind: 'chat',
    })
    const savedMsg = await hostStore.insertAssistantMessage(localHost, {
      conversationId: directConv,
      tabId: chatTabId,
      sender: devBot.id,
      text: '# 接口设计文档\n\n详情内容',
    })
    const msgArt = await service.createFromMessage({
      projectId: project.id,
      conversationId: directConv,
      tabId: chatTabId,
      messageId: savedMsg.id,
      producerBotId: devBot.id,
      title: '接口设计文档',
      content: '# 接口设计文档\n\n详情内容',
      shareScope: 'message',
    })
    assert.equal(msgArt.ok, true)

    const standaloneArt = await service.createFromMessage({
      projectId: project.id,
      conversationId: directConv,
      tabId: chatTabId,
      messageId: null,
      producerBotId: devBot.id,
      title: '独立产物',
      content: '# 独立产物',
      shareScope: 'message',
    })
    assert.equal(standaloneArt.ok, true)

    await hostStore.deleteSession(localHost, devBot.id, chatTabId)

    const afterDeleteSessionBotScope = await hostStore.listScopedArtifacts(localHost, {
      projectId: project.id,
      scope: 'bot',
      botId: devBot.id,
    })
    const afterDeleteSessionProjectScope = await hostStore.listScopedArtifacts(localHost, {
      projectId: project.id,
      scope: 'project',
    })
    const rescuedMsgArt = afterDeleteSessionBotScope.find((a) => a.id === msgArt.artifact.id)
    const rescuedStandaloneArt = afterDeleteSessionBotScope.find((a) => a.id === standaloneArt.artifact.id)
    assert.ok(rescuedMsgArt, 'message-linked artifact should survive deleteSession and move up to bot scope')
    assert.equal(rescuedMsgArt.shareScope, 'bot')
    assert.equal(rescuedMsgArt.sharedBotId, devBot.id)
    assert.equal(rescuedMsgArt.messageId, undefined)
    assert.equal(rescuedMsgArt.tabId, undefined)
    assert.ok(rescuedStandaloneArt, 'standalone chat artifact should survive deleteSession and move up to bot scope')
    assert.equal(rescuedStandaloneArt.shareScope, 'bot')
    assert.equal(rescuedStandaloneArt.sharedBotId, devBot.id)
    assert.equal(
      afterDeleteSessionProjectScope.some((a) => a.id === msgArt.artifact.id || a.id === standaloneArt.artifact.id),
      false,
      'deleting a chat should not over-promote artifacts straight to project scope while Bot still exists',
    )

    // 2. Empty tab physically deleted by closeTab -> artifact moves up one level to bot scope
    const emptyTabId = `tab-${project.id}-${devBot.id}-empty`
    await hostStore.upsertTab(localHost, {
      id: emptyTabId,
      botId: devBot.id,
      projectId: project.id,
      title: '空聊天',
      kind: 'chat',
    })
    const emptyTabArt = await service.createFromMessage({
      projectId: project.id,
      conversationId: directConv,
      tabId: emptyTabId,
      producerBotId: devBot.id,
      title: '空聊天产物',
      content: '# 空聊天产物',
      shareScope: 'message',
    })
    assert.equal(emptyTabArt.ok, true)

    await hostStore.closeTab(localHost, devBot.id, emptyTabId)

    const afterCloseEmptyTab = await hostStore.listScopedArtifacts(localHost, {
      projectId: project.id,
      scope: 'bot',
      botId: devBot.id,
    })
    assert.ok(
      afterCloseEmptyTab.some(
        (a) => a.id === emptyTabArt.artifact.id && a.shareScope === 'bot' && a.sharedBotId === devBot.id,
      ),
      'artifact from closed empty tab should move up to bot scope',
    )

    // 3. Deleting the Bot promotes both original bot-scoped artifacts and previously promoted chat artifacts up to project scope;
    //    deleting a Group promotes group-scoped artifacts up to project scope.
    const botArt = await service.createFromMessage({
      projectId: project.id,
      conversationId: directConv,
      producerBotId: devBot.id,
      title: 'Bot 通用规范',
      content: '# Bot 通用规范',
      shareScope: 'bot',
      sharedBotId: devBot.id,
    })
    assert.equal(botArt.ok, true)

    const groupArt = await service.createFromMessage({
      projectId: project.id,
      conversationId: groupConv.id,
      producerBotId: devBot.id,
      title: '群共享方案',
      content: '# 群共享方案',
      shareScope: 'group',
      sharedGroupId: groupConv.id,
    })
    assert.equal(groupArt.ok, true)

    await hostStore.deleteBot(localHost, devBot.id)
    await hostStore.deleteGroup(localHost, groupConv.id)

    const afterDeleteEntities = await hostStore.listScopedArtifacts(localHost, {
      projectId: project.id,
      scope: 'project',
    })
    assert.ok(
      afterDeleteEntities.some((a) => a.id === msgArt.artifact.id && a.shareScope === 'project'),
      'chat artifact promoted to bot scope should move up to project scope when Bot is deleted',
    )
    assert.ok(
      afterDeleteEntities.some((a) => a.id === emptyTabArt.artifact.id && a.shareScope === 'project'),
      'empty-tab artifact promoted to bot scope should move up to project scope when Bot is deleted',
    )
    assert.ok(
      afterDeleteEntities.some((a) => a.id === botArt.artifact.id && a.shareScope === 'project'),
      'bot-scoped artifact should survive deleteBot and move to project scope',
    )
    assert.ok(
      afterDeleteEntities.some((a) => a.id === groupArt.artifact.id && a.shareScope === 'project'),
      'group-scoped artifact should survive deleteGroup and move to project scope',
    )
  } finally {
    hostStore.checkpointAndCloseAll()
    await rm(tempRoot, { recursive: true, force: true })
  }
})
