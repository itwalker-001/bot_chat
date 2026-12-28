import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')
function load(relative, customRequire = require) {
  const { outputFiles } = buildSync({ entryPoints: [fileURLToPath(new URL(relative, import.meta.url))],
    bundle: true, platform: 'node', format: 'cjs', packages: 'external', jsx: 'automatic', write: false,
    alias: { '@shared': fileURLToPath(new URL('../src/shared', import.meta.url)) } })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', outputFiles[0].text)(mod, mod.exports, customRequire)
  return mod.exports
}
const { HtmlPreviewService } = load('../src/main/runtime/html-preview.ts')
const { normalizeBrowserUrl, fallbackTabTitle } = load('../src/renderer/components/browser-preview-utils.ts')
const { isHtmlFileLink, isBrowserFileLink } = load('../src/shared/file-links.ts')
const local = { id: 'local', kind: 'local' }
const request = (url, method = 'GET') => ({ url: String(url), method })

test('HTML links route directly to browser tabs while Markdown and explicit line links retain source preview', () => {
  for (const href of ['docs/plan.html', '/project/plan.HTM#diagram', 'file:///project/plan.html', 'docs/plan%2Ehtml']) {
    assert.equal(isHtmlFileLink(href), true, href)
  }
  for (const href of ['docs/plan.md', '/project/plan.html:12', 'docs/plan.html#L5', 'https://example.com/plan.html', 'invalid%ZZ.html']) {
    assert.equal(isHtmlFileLink(href), false, href)
  }
})

test('PDF links route to the existing browser pane including encoded names and page fragments', () => {
  for (const href of ['docs/中文报告.pdf', 'file:///project/report.PDF#page=2', 'docs/report%2Epdf', 'C:\\docs\\report.pdf']) {
    assert.equal(isBrowserFileLink(href), true, href)
  }
  for (const href of ['docs/report.md', 'https://example.com/report.pdf', 'bad%ZZ.pdf', 'javascript:report.pdf']) {
    assert.equal(isBrowserFileLink(href), false, href)
  }
})

test('PDF resources retain binary content and provide length, inline disposition and valid byte ranges', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bot-chat-pdf-'))
  try {
    const bytes = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from([255, 0, 128]), Buffer.from('\n%%EOF')])
    const file = path.join(root, '报告.pdf')
    await writeFile(file, bytes)
    const service = new HtmlPreviewService({})
    const url = await service.open(local, file, root)
    const full = await service.handle(request(url))
    assert.equal(full.headers.get('content-type'), 'application/pdf')
    assert.equal(full.headers.get('content-disposition'), 'inline')
    assert.equal(full.headers.get('content-length'), String(bytes.length))
    assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes)
    for (const [range, start, end] of [['bytes=0-7', 0, 7], ['bytes=9-', 9, bytes.length - 1], ['bytes=-6', bytes.length - 6, bytes.length - 1]]) {
      const partial = await service.handle({ ...request(url), headers: new Headers({ range }) })
      assert.equal(partial.status, 206)
      assert.equal(partial.headers.get('content-range'), `bytes ${start}-${end}/${bytes.length}`)
      assert.deepEqual(Buffer.from(await partial.arrayBuffer()), bytes.subarray(start, end + 1))
    }
    for (const range of ['bytes=1000-', 'bytes=8-2', 'invalid', 'bytes=-0']) {
      const invalid = await service.handle({ ...request(url), headers: new Headers({ range }) })
      assert.equal(invalid.status, 416, range)
      assert.equal(invalid.headers.get('content-range'), `bytes */${bytes.length}`)
    }
    const head = await service.handle(request(url, 'HEAD'))
    assert.equal(head.headers.get('content-length'), String(bytes.length))
    assert.equal(await head.text(), '')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('HTML preview serves styles, scripts, binary images, relative pages and fresh file changes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bot-chat-html-'))
  try {
    await mkdir(path.join(root, 'docs'))
    await mkdir(path.join(root, 'assets'))
    const page = path.join(root, 'docs/架构 图.html')
    await writeFile(page, '<!doctype html><h1>Architecture</h1>')
    await writeFile(path.join(root, 'assets/style.css'), 'h1 { color: red }')
    await writeFile(path.join(root, 'docs/app.mjs'), 'document.title = "Rendered"')
    await writeFile(path.join(root, 'docs/next.htm'), '<h1>Next</h1>')
    const png = Buffer.from([137, 80, 78, 71, 0, 255])
    await writeFile(path.join(root, 'assets/image.png'), png)
    const service = new HtmlPreviewService({})
    const url = await service.open(local, page, root)
    assert.equal(normalizeBrowserUrl(url), url)
    assert.equal(fallbackTabTitle(url), '架构 图.html')
    assert.equal(await service.open(local, page, root), url, 'reopening a file reuses its preview origin')
    const response = await service.handle(request(url))
    assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8')
    assert.match(await response.text(), /Architecture/)
    const css = await service.handle(request(new URL('../assets/style.css?v=2', url)))
    assert.equal(css.headers.get('content-type'), 'text/css; charset=utf-8')
    assert.match(await css.text(), /color: red/)
    const js = await service.handle(request(new URL('app.mjs', url)))
    assert.equal(js.headers.get('content-type'), 'text/javascript; charset=utf-8')
    const image = await service.handle(request(new URL('../assets/image.png', url)))
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), png)
    assert.match(await (await service.handle(request(new URL('next.htm#section', url)))).text(), /Next/)
    await writeFile(page, '<h1>Updated</h1>')
    assert.match(await (await service.handle(request(url))).text(), /Updated/)
    assert.equal(await (await service.handle(request(url, 'HEAD'))).text(), '')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('HTML resources stay within their preview root and missing assets return useful errors', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bot-chat-html-scope-'))
  try {
    const project = path.join(root, 'project')
    await mkdir(project)
    await writeFile(path.join(project, 'index.html'), '<h1>Home</h1>')
    await writeFile(path.join(root, 'secret.txt'), 'private')
    await symlink(path.join(root, 'secret.txt'), path.join(project, 'outside.txt'))
    const service = new HtmlPreviewService({})
    const url = await service.open(local, path.join(project, 'index.html'), project)
    assert.equal((await service.handle(request(new URL('outside.txt', url)))).status, 403)
    assert.equal((await service.handle(request(new URL('%2e%2e%2fsecret.txt', url)))).status, 403)
    const missing = await service.handle(request(new URL('missing.css', url)))
    assert.equal(missing.status, 404)
    assert.match(await missing.text(), /文件不存在/)
    assert.equal((await service.handle(request(url.replace(/:\/\/[^/]+/, '://unknown')))).status, 404)
    assert.equal((await service.handle(request(url, 'POST'))).status, 405)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('remote HTML and assets resolve on the bound SSH host without treating its path as a local file', async () => {
  const calls = []
  const files = new Map([
    ['/home/remote/project/docs/index.html', Buffer.from('<h1>Remote</h1>')],
    ['/home/remote/project/style.css', Buffer.from('body { color: blue }')],
  ])
  const ssh = {
    async resolveRemoteHome() { return '/home/remote' },
    async realpath(id, value) { assert.equal(id, 'remote'); return value },
    async readFile(id, value, limit) { calls.push([id, value, limit]); return files.get(value) },
  }
  const service = new HtmlPreviewService(ssh)
  const url = await service.open({ id: 'remote', kind: 'remote' }, '/home/remote/project/docs/index.html', '~/project')
  assert.match(await (await service.handle(request(url))).text(), /Remote/)
  const css = await service.handle(request(new URL('../style.css', url)))
  assert.match(await css.text(), /color: blue/)
  assert.deepEqual(calls.map(([id, file]) => [id, file]), [
    ['remote', '/home/remote/project/docs/index.html'], ['remote', '/home/remote/project/style.css'],
  ])
  ssh.realpath = async (_id, value) => value.endsWith('escape.css') ? '/etc/private' : value
  assert.equal((await service.handle(request(new URL('escape.css', url)))).status, 403)
})

test('file preview IPC sends HTML to WebView while Markdown and explicit source locations keep their document view', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bot-chat-html-ipc-'))
  try {
    await writeFile(path.join(root, 'index.HTML'), '<h1>HTML</h1>')
    await writeFile(path.join(root, 'plan.md'), '# Plan')
    await writeFile(path.join(root, 'report.pdf'), Buffer.from('%PDF-1.7\n\x00\xff\n%%EOF', 'latin1'))
    const handlers = new Map()
    const { registerIpcHandlers } = load('../src/main/ipc/register.ts', (id) => id === 'electron'
      ? { ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} } } : require(id))
    registerIpcHandlers({ bootstrap: {}, hostsRegistry: { getLocalHost: () => local, getHost: () => local },
      hostStore: { async getProject(_host, pid) { return pid === 'p' ? { id: 'p', rootPath: root } : undefined } },
      htmlPreview: new HtmlPreviewService({}),
    })
    const read = (href) => handlers.get('files:readPreview')(null, { projectId: 'p', href })
    assert.match((await read('index.HTML#diagram')).previewUrl, /^botchat-preview:.*#diagram$/)
    assert.equal((await read('index.HTML:1')).previewUrl, undefined)
    const markdown = await read('plan.md')
    assert.equal(markdown.markdown, true)
    assert.equal(markdown.previewUrl, undefined)
    assert.equal((await read('missing.html')).ok, false)
    const pdf = await read('report.pdf#page=2&zoom=150')
    assert.equal(pdf.ok, true)
    assert.equal(pdf.content, '')
    assert.match(pdf.previewUrl, /^botchat-preview:.*report\.pdf#page=2&zoom=150$/)
  } finally { await rm(root, { recursive: true, force: true }) }
})
