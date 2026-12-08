import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, truncate, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')
function load(relativePath) {
  const { outputFiles } = buildSync({
    entryPoints: [fileURLToPath(new URL(relativePath, import.meta.url))],
    alias: { '@shared': fileURLToPath(new URL('../src/shared', import.meta.url)) },
    bundle: true, packages: 'external', platform: 'node', format: 'cjs', write: false,
    jsx: 'automatic',
  })
  const module = { exports: {} }
  new Function('module', 'exports', 'require', outputFiles[0].text)(module, module.exports, require)
  return module.exports
}
const { isFileLink, parseFileLink } = load('../src/shared/file-links.ts')
const { readFilePreview, MAX_PREVIEW_BYTES } = load('../src/main/runtime/file-preview.ts')
const { SshPool } = load('../src/main/runtime/ssh-pool.ts')
const { documentLinkRenderer, transformDocumentUrl } = load('../src/renderer/components/DocumentLink.tsx')
const { MessageBubble } = load('../src/renderer/components/MessageCards.tsx')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const local = { id: 'local', kind: 'local' }
const input = (href, basePath) => ({ projectId: 'project', href, basePath })

test('file links accept project paths, encoded file URLs and source locations', () => {
  assert.deepEqual(parseFileLink('/home/project/doc.md:12:3'), { path: '/home/project/doc.md', line: 12, column: 3 })
  assert.deepEqual(parseFileLink('./docs/方案%20A.md#L9-L15'), { path: './docs/方案 A.md', line: 9, column: undefined })
  assert.equal(parseFileLink('file:///C:/Project/readme.md').path, 'C:/Project/readme.md')
  assert.equal(parseFileLink('C:\\Project\\readme.md:2').line, 2)
  for (const href of ['https://example.com/doc.md', 'mailto:a@example.com', 'javascript:alert(1)', 'data:text/html,hi', '#heading', '//example.com/file.md']) {
    assert.equal(isFileLink(href), false, href)
    assert.throws(() => parseFileLink(href))
  }
  assert.throws(() => parseFileLink('file://other-host/doc.md'), /网络共享/)
  assert.throws(() => parseFileLink('doc%ZZ.md'), /无效编码/)
  assert.throws(() => parseFileLink('doc%00.md'), /无效/)
})

test('Markdown preserves file links while rejecting executable URL schemes and file images', () => {
  for (const href of ['/repo/doc.md', 'docs/doc.md', 'file:///repo/doc.md', 'C:\\repo\\doc.md']) {
    assert.equal(transformDocumentUrl(href, 'href'), href)
  }
  assert.equal(transformDocumentUrl('javascript:alert(1)', 'href'), '')
  assert.equal(transformDocumentUrl('file:///etc/passwd', 'src'), '')
  const html = renderToStaticMarkup(React.createElement(MessageBubble, {
    message: { id: 'm', sender: 'bot', text: '[方案](file:///repo/docs/plan.md)', time: '10:00' }, people: {}, onOpenFile() {},
  }))
  assert.match(html, /href="file:\/\/\/repo\/docs\/plan.md"/)
})

test('clicking files calls the document opener and web links retain Ctrl/Cmd external behavior', () => {
  const opened = []
  const Link = documentLinkRenderer((...args) => opened.push(['web', ...args]), (href) => opened.push(['file', href]))
  const click = (href, extra = {}) => {
    const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true }, ...extra }
    Link({ href, children: 'link' }).props.onClick(event)
    return event
  }
  assert.equal(click('docs/plan.md').defaultPrevented, true)
  click('https://example.com', { ctrlKey: true })
  click('https://example.com/next', { metaKey: false, ctrlKey: false })
  assert.equal(click('#heading').defaultPrevented, false)
  click('javascript:alert(1)')
  assert.deepEqual(opened, [
    ['file', 'docs/plan.md'], ['web', 'https://example.com', { external: true }],
    ['web', 'https://example.com/next', { external: false }],
  ])
})

test('local preview resolves project paths, file URLs and links relative to the opened document', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bot-chat-preview-'))
  try {
    await mkdir(path.join(root, 'docs'))
    const file = path.join(root, 'docs', '方案 A.md')
    await writeFile(file, '# 方案\n\n正文')
    await writeFile(path.join(root, 'notes.txt'), 'notes')
    for (const href of ['docs/方案%20A.md', file, pathToFileURL(file).href]) {
      const result = await readFilePreview(input(href), root, local, {})
      assert.equal(result.ok, true)
      assert.equal(result.path, file)
      assert.equal(result.markdown, true)
      assert.equal(result.content, '# 方案\n\n正文')
    }
    const sibling = await readFilePreview(input('../notes.txt:1', file), root, local, {})
    assert.equal(sibling.content, 'notes')
    assert.equal(sibling.markdown, false)
    assert.equal(sibling.line, 1)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('missing, oversized, binary and directory targets return visible errors', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bot-chat-preview-errors-'))
  try {
    await writeFile(path.join(root, 'binary'), Buffer.from([0, 1, 2]))
    await writeFile(path.join(root, 'invalid-utf8'), Buffer.from([255]))
    await writeFile(path.join(root, 'large.md'), '')
    await truncate(path.join(root, 'large.md'), MAX_PREVIEW_BYTES + 1)
    for (const [href, expected] of [['missing.md', /不存在/], ['binary', /不是 UTF-8/], ['invalid-utf8', /不是 UTF-8/], ['large.md', /2 MB/], ['.', /不是普通文件/]]) {
      const result = await readFilePreview(input(href), root, local, {})
      assert.equal(result.ok, false)
      assert.match(result.error, expected)
    }
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('remote preview reads the bound host via SFTP and expands its home and document directory', async () => {
  const calls = []
  const ssh = {
    async resolveRemoteHome(id) { assert.equal(id, 'remote'); return '/home/remote' },
    async readFile(...args) { calls.push(args); return Buffer.from('# Remote') },
  }
  const remote = { id: 'remote', kind: 'remote' }
  const result = await readFilePreview(input('./docs/a.md'), '~/project', remote, ssh)
  assert.equal(result.content, '# Remote')
  assert.equal(result.path, '/home/remote/project/docs/a.md')
  await readFilePreview(input('../next.md', result.path), '~/project', remote, ssh)
  assert.deepEqual(calls, [
    ['remote', '/home/remote/project/docs/a.md', MAX_PREVIEW_BYTES],
    ['remote', '/home/remote/project/next.md', MAX_PREVIEW_BYTES],
  ])
  ssh.readFile = async () => { throw Object.assign(new Error('missing'), { code: 2 }) }
  assert.match((await readFilePreview(input('missing.md'), '~/project', remote, ssh)).error, /不存在/)
  ssh.resolveRemoteHome = async () => { throw new Error('SSH connection failed') }
  assert.match((await readFilePreview(input('a.md'), '~/project', remote, ssh)).error, /SSH connection failed/)
})

test('bounded SFTP reads close the session on success and on a file growing past the limit', async () => {
  for (const data of ['# ok', 'a'.repeat(20)]) {
    const pool = Object.create(SshPool.prototype)
    let closed = false
    pool.openSftp = async () => ({
      stat(_path, callback) { callback(null, { isFile: () => true, size: 4 }) },
      createReadStream() {
        const stream = new PassThrough()
        queueMicrotask(() => stream.end(data))
        return stream
      },
      end() { closed = true },
    })
    if (data.length <= 8) assert.equal((await pool.readFile('h', '/a.md', 8)).toString(), data)
    else await assert.rejects(pool.readFile('h', '/a.md', 8), /文件超过.*MB/)
    assert.equal(closed, true)
  }
})
