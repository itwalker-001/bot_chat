import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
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

const {
  ArtifactWebShareService,
  buildStoreZip,
  renderMarkdownToHtml,
} = load('../src/main/runtime/artifact-web-share.ts')
const { ProjectArtifactsService } = load('../src/main/runtime/project-artifacts.ts')
const { HtmlPreviewService } = load('../src/main/runtime/html-preview.ts')
const { BotFileStore } = load('../src/main/storage/file-store.ts')
const { LocalSqliteHostStore } = load('../src/main/storage/host-store.ts')

const localHost = { id: 'local', name: '本机', kind: 'local', status: 'connected' }

test('renderMarkdownToHtml renders GFM safely and strips javascript URLs', () => {
  const md = [
    '# 需求规格书',
    '',
    '- [x] 支持 Web 查看',
    '- [ ] 支持打包下载',
    '',
    '| 字段 | 类型 |',
    '| --- | --- |',
    '| id | string |',
    '',
    '![架构图](./arch.png)',
    '[恶意链接](javascript:alert(1))',
    '<script>alert(1)</script>',
  ].join('\n')

  const html = renderMarkdownToHtml(md, (rel) => `/s/tok/raw/${rel.replace(/^\.\//, '')}`)
  assert.match(html, /<h1>需求规格书<\/h1>/)
  assert.match(html, /type="checkbox" disabled checked/)
  assert.match(html, /<table>/)
  assert.match(html, /src="\/s\/tok\/raw\/arch\.png"/)
  assert.doesNotMatch(html, /javascript:alert/)
  assert.doesNotMatch(html, /<script>/)
})

test('buildStoreZip creates valid PKZIP archive with UTF-8 filenames', () => {
  const zip = buildStoreZip([
    { name: 'index.html', data: Buffer.from('<h1>Hello</h1>', 'utf-8') },
    { name: 'assets/说明.txt', data: Buffer.from('中文内容', 'utf-8') },
  ])
  assert.equal(zip.readUInt32LE(0), 0x04034b50) // Local file header magic
  assert.ok(zip.includes(Buffer.from('assets/说明.txt', 'utf-8')))
  assert.ok(zip.includes(Buffer.from('中文内容', 'utf-8')))
})

test('Web Share end-to-end: view, download, ZIP bundle, passcode gate, traversal guard, expiry & revoke', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'botchat-webshare-'))
  const dataDir = path.join(tmpDir, 'data')
  const protoDir = path.join(tmpDir, 'proto-design')
  await mkdir(path.join(protoDir, '驾驶舱', 'assets'), { recursive: true })
  await writeFile(
    path.join(protoDir, '驾驶舱', 'index.html'),
    '<!doctype html><html><head><title>运营驾驶舱</title><link rel="stylesheet" href="./assets/app.css"></head><body><h1>Dashboard</h1></body></html>',
    'utf-8',
  )
  await writeFile(
    path.join(protoDir, '驾驶舱', 'detail.html'),
    '<!doctype html><html><head><title>明细页</title></head><body>Detail</body></html>',
    'utf-8',
  )
  await writeFile(path.join(protoDir, '驾驶舱', 'assets', 'app.css'), 'body { color: red; }', 'utf-8')
  await writeFile(path.join(protoDir, '设计说明书.pdf'), Buffer.from('%PDF-1.4\n0123456789ABCDEF', 'utf-8'))

  const fileStore = new BotFileStore(dataDir)
  const hostStore = new LocalSqliteHostStore(dataDir, fileStore)
  const fakeSsh = {
    isConnected: () => false,
    realpath: async () => {
      throw new Error('unexpected ssh')
    },
    readFile: async () => {
      throw new Error('unexpected ssh')
    },
  }
  const htmlPreview = new HtmlPreviewService(fakeSsh)
  const webShare = new ArtifactWebShareService(fakeSsh)
  const service = new ProjectArtifactsService({
    hostStore,
    fileStore,
    sshPool: fakeSsh,
    htmlPreview,
    webShare,
    getStorageHost: () => localHost,
    resolveHost: (id) => (id === 'local' ? localHost : undefined),
  })

  try {
    const { project } = await hostStore.createProject(localHost, {
      name: 'WebShareDemo',
      hostId: 'local',
      rootPath: tmpDir,
      botIds: [],
    })
    const { bot: devBot } = await hostStore.createBot(localHost, {
      projectId: project.id,
      name: '开发',
      role: 'Dev',
      engine: 'pi',
    })
    const { group } = await hostStore.createGroup(localHost, {
      projectId: project.id,
      name: '产品研发群',
      members: [devBot.id],
    })
    const msg = await hostStore.sendMessage(localHost, {
      conversationId: group.id,
      text: '生成接口文档',
    })

    // 1. Seed a chat-produced Markdown artifact
    const created = await service.createFromMessage({
      projectId: project.id,
      conversationId: group.id,
      messageId: msg.id,
      producerBotId: devBot.id,
      title: '接口设计文档',
      content: '# 接口设计文档\n\n支持 Web 查看与下载。',
    })
    assert.equal(created.ok, true)
    const mdArtifact = created.artifact

    // Share Markdown artifact with passcode & download enabled
    const mdShareRes = await service.createWebShare({
      projectId: project.id,
      artifactId: mdArtifact.id,
      allowDownload: true,
      accessCode: 'abcd',
      expiresInMinutes: 60,
      lanAccessible: false,
    })
    assert.equal(mdShareRes.ok, true)
    const mdShare = mdShareRes.share
    assert.equal(mdShare.hasAccessCode, true)
    assert.equal(mdShare.allowDownload, true)
    assert.ok(mdShare.localUrl.startsWith(`http://127.0.0.1:${mdShare.port}/s/${mdShare.token}/`))
    assert.equal(webShare.isRunning(), true)

    // Unauthenticated request gets 401 passcode gate
    const unauthRes = await fetch(mdShare.localUrl)
    assert.equal(unauthRes.status, 401)
    assert.match(await unauthRes.text(), /请输入访问提取码/)

    // Wrong passcode rejected
    const badAuth = await fetch(`http://127.0.0.1:${mdShare.port}/s/${mdShare.token}/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'code=wrong',
      redirect: 'manual',
    })
    assert.equal(badAuth.status, 401)

    // Correct passcode returns 303 + HttpOnly cookie
    const okAuth = await fetch(`http://127.0.0.1:${mdShare.port}/s/${mdShare.token}/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'code=abcd',
      redirect: 'manual',
    })
    assert.equal(okAuth.status, 303)
    const setCookie = okAuth.headers.get('set-cookie') || ''
    assert.match(setCookie, new RegExp(`botchat_share_${mdShare.token}=`))
    const cookiePair = setCookie.split(';')[0]

    // Authenticated viewer page renders Markdown and increments views
    const viewRes = await fetch(mdShare.localUrl, { headers: { Cookie: cookiePair } })
    assert.equal(viewRes.status, 200)
    const viewHtml = await viewRes.text()
    assert.match(viewHtml, /<h1>接口设计文档<\/h1>/)
    assert.match(viewHtml, /下载文件/)

    // Authenticated download returns attachment header with UTF-8 filename and increments downloads
    const dlRes = await fetch(`http://127.0.0.1:${mdShare.port}/s/${mdShare.token}/download`, {
      headers: { Cookie: cookiePair },
    })
    assert.equal(dlRes.status, 200)
    assert.match(dlRes.headers.get('content-disposition') || '', /attachment;/)
    assert.match(await dlRes.text(), /支持 Web 查看与下载/)

    // Verify stats updated
    const statsList = service.listWebShares(project.id)
    const foundMd = statsList.find((s) => s.token === mdShare.token)
    assert.equal(foundMd?.views, 1)
    assert.equal(foundMd?.downloads, 1)

    // Update same target to disable download and clear passcode while preserving original expiry
    const originalExpiresAt = foundMd?.expiresAt
    assert.ok(originalExpiresAt)
    const updatedRes = await service.createWebShare({
      projectId: project.id,
      artifactId: mdArtifact.id,
      allowDownload: false,
      accessCode: '',
      preserveExpiry: true,
      lanAccessible: false,
    })
    assert.equal(updatedRes.ok, true)
    assert.equal(updatedRes.share.token, mdShare.token)
    assert.equal(updatedRes.share.expiresAt, originalExpiresAt)
    const blockedDl = await fetch(`http://127.0.0.1:${mdShare.port}/s/${mdShare.token}/download`)
    assert.equal(blockedDl.status, 403)

    // 2. Link external directory & share HTML prototype bundle (with relative CSS, sub-page, and ZIP download)
    const linked = await service.addLinkedDirSource({
      projectId: project.id,
      dirPath: protoDir,
      hostId: 'local',
      name: '原型设计稿',
    })
    assert.equal(linked.ok, true)
    const sourceId = linked.item.source.id

    const htmlShareRes = await service.createWebShare({
      projectId: project.id,
      sourceId,
      relPath: '驾驶舱/index.html',
      allowDownload: true,
      lanAccessible: false,
    })
    assert.equal(htmlShareRes.ok, true)
    const htmlShare = htmlShareRes.share
    assert.equal(htmlShare.isBundle, true)
    assert.ok(htmlShare.zipDownloadUrl)

    const bundlePage = await fetch(htmlShare.localUrl)
    assert.equal(bundlePage.status, 200)
    const bundleHtml = await bundlePage.text()
    assert.match(bundleHtml, /运营驾驶舱/)
    assert.match(bundleHtml, /明细页/)
    assert.match(bundleHtml, /打包下载 \(\.zip\)/)

    // Relative CSS asset inside Chinese folder resolves cleanly
    const cssRes = await fetch(
      `http://127.0.0.1:${htmlShare.port}/s/${htmlShare.token}/raw/${encodeURIComponent('驾驶舱')}/assets/app.css`,
    )
    assert.equal(cssRes.status, 200)
    assert.match(cssRes.headers.get('content-type') || '', /text\/css/)
    assert.equal(await cssRes.text(), 'body { color: red; }')

    // Path traversal outside root is blocked
    const traversalRes = await fetch(
      `http://127.0.0.1:${htmlShare.port}/s/${htmlShare.token}/raw/%2e%2e/%2e%2e/etc/passwd`,
    )
    assert.ok(traversalRes.status === 403 || traversalRes.status === 404 || traversalRes.status === 400)

    // ZIP bundle download works and contains index.html + app.css + detail.html
    const zipRes = await fetch(`http://127.0.0.1:${htmlShare.port}/s/${htmlShare.token}/download-zip`)
    assert.equal(zipRes.status, 200)
    assert.equal(zipRes.headers.get('content-type'), 'application/zip')
    const zipBuf = Buffer.from(await zipRes.arrayBuffer())
    assert.equal(zipBuf.readUInt32LE(0), 0x04034b50)
    assert.ok(zipBuf.includes(Buffer.from('assets/app.css', 'utf-8')))
    assert.ok(zipBuf.includes(Buffer.from('detail.html', 'utf-8')))

    // 3. Share PDF & verify Range request (206 Partial Content)
    const pdfShareRes = await service.createWebShare({
      projectId: project.id,
      sourceId,
      relPath: '设计说明书.pdf',
      allowDownload: true,
      lanAccessible: false,
    })
    assert.equal(pdfShareRes.ok, true)
    const pdfShare = pdfShareRes.share
    const pdfRangeRes = await fetch(
      `http://127.0.0.1:${pdfShare.port}/s/${pdfShare.token}/raw/${encodeURIComponent('设计说明书.pdf')}`,
      { headers: { Range: 'bytes=0-7' } },
    )
    assert.equal(pdfRangeRes.status, 206)
    assert.equal(await pdfRangeRes.text(), '%PDF-1.4')

    // 4. Deleting artifact item auto-revokes its share; revoking remaining stops HTTP server
    await service.deleteItem(project.id, mdArtifact.id)
    assert.equal(service.listWebShares().some((s) => s.token === mdShare.token), false)

    await service.revokeWebShare(htmlShare.token)
    assert.equal(webShare.isRunning(), true) // PDF share still active

    await service.revokeWebShare(pdfShare.token)
    assert.equal(webShare.isRunning(), false) // Server cleanly stopped when last share revoked
  } finally {
    service.dispose()
    hostStore.checkpointAndCloseAll()
    await rm(tmpDir, { recursive: true, force: true })
  }
})
