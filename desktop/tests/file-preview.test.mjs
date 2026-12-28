import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, truncate, rm, readdir } from 'node:fs/promises'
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
const { downloadPreviewFile, readFilePreview, MAX_PREVIEW_BYTES, MAX_IMAGE_PREVIEW_BYTES } = load('../src/main/runtime/file-preview.ts')
const { SshPool } = load('../src/main/runtime/ssh-pool.ts')
const { documentLinkRenderer, transformDocumentUrl } = load('../src/renderer/components/DocumentLink.tsx')
const { MessageBubble } = load('../src/renderer/components/MessageCards.tsx')
const { detectCodeLanguage, highlightCodeToLines, splitHighlightedLines } = load('../src/renderer/components/code-highlight.ts')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const TooltipPrimitive = require('@radix-ui/react-tooltip')
const local = { id: 'local', kind: 'local' }
const input = (href, basePath) => ({ projectId: 'project', href, basePath })
const renderWithTooltips = (element) => renderToStaticMarkup(
  React.createElement(TooltipPrimitive.Provider, null, element),
)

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

test('Markdown routes file images through the image reader and rejects executable URL schemes', () => {
  for (const href of ['/repo/doc.md', 'docs/doc.md', 'file:///repo/doc.md', 'C:\\repo\\doc.md']) {
    assert.equal(transformDocumentUrl(href, 'href'), href)
  }
  assert.equal(transformDocumentUrl('javascript:alert(1)', 'href'), '')
  assert.equal(transformDocumentUrl('file:///repo/image.png', 'src'), 'file:///repo/image.png')
  assert.equal(transformDocumentUrl('javascript:alert(1)', 'src'), '')
  assert.equal(transformDocumentUrl('data:text/html,unsafe', 'src'), '')
  const imageHtml = renderWithTooltips(React.createElement(MessageBubble, {
    message: { id: 'm-image', sender: 'bot', text: '![图片](file:///repo/image.png)', time: '10:00' }, people: {}, projectId: 'project',
  }))
  assert.match(imageHtml, /正在读取图片/)
  assert.doesNotMatch(imageHtml, /<img[^>]*src="file:/)
  const html = renderWithTooltips(React.createElement(MessageBubble, {
    message: { id: 'm', sender: 'bot', text: '[方案](file:///repo/docs/plan.md)', time: '10:00' }, people: {}, onOpenFile() {},
  }))
  assert.match(html, /href="file:\/\/\/repo\/docs\/plan.md"/)
})

test('assistant Markdown preserves single line breaks between consecutive replies', () => {
  const html = renderWithTooltips(React.createElement(MessageBubble, {
    message: { id: 'm-lines', sender: 'bot-a', text: '第一条回复\n第二条回复', time: '10:00' }, people: {},
  }))
  assert.match(html, /第一条回复<br\/>\s*第二条回复/)
})

test('image preview preserves binary bytes and SVG content without attempting UTF-8 text decoding', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bot-chat-image-'))
  try {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=', 'base64')
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><text>中文</text></svg>')
    for (const [name, bytes, mime] of [['中文 图片.PNG', png, 'image/png'], ['图.svg', svg, 'image/svg+xml']]) {
      await writeFile(path.join(root, name), bytes)
      const result = await readFilePreview(input(encodeURIComponent(name)), root, local, {})
      assert.equal(result.ok, true)
      assert.equal(result.imageDataUrl, `data:${mime};base64,${bytes.toString('base64')}`)
      assert.equal(result.markdown, false)
      assert.equal(result.content, '')
    }
    await writeFile(path.join(root, 'large.png'), '')
    await truncate(path.join(root, 'large.png'), MAX_PREVIEW_BYTES + 1)
    assert.equal((await readFilePreview(input('large.png'), root, local, {})).ok, true)
    await truncate(path.join(root, 'large.png'), MAX_IMAGE_PREVIEW_BYTES + 1)
    const tooLarge = await readFilePreview(input('large.png'), root, local, {})
    assert.equal(tooLarge.ok, false)
    assert.match(tooLarge.error, /16 MB/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('relative images in remote Markdown read from the document directory on its SSH host', async () => {
  const bytes = Buffer.from([137, 80, 78, 71, 0, 255])
  const calls = []
  const ssh = {
    async resolveRemoteHome() { return '/home/remote' },
    async readFile(...args) { calls.push(args); return bytes },
  }
  const result = await readFilePreview(input('../images/图.png', '/project/docs/plan.md'), '/project', { id: 'remote', kind: 'remote' }, ssh)
  assert.equal(result.ok, true)
  assert.equal(result.imageDataUrl, `data:image/png;base64,${bytes.toString('base64')}`)
  assert.deepEqual(calls, [['remote', '/project/images/图.png', MAX_IMAGE_PREVIEW_BYTES]])
})

test('PDF preview accepts binary local and remote files, validates the header and reports missing or oversized PDFs', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bot-chat-pdf-read-'))
  const bytes = Buffer.from('%PDF-1.7\n\x00\xff\n%%EOF', 'latin1')
  try {
    await writeFile(path.join(root, '报告.pdf'), bytes)
    const localResult = await readFilePreview(input('报告.pdf'), root, local, {})
    assert.equal(localResult.ok, true)
    assert.equal(localResult.content, '')
    const calls = []
    const remoteResult = await readFilePreview(input('报告.pdf', '/project/docs/index.md'), '/project', { id: 'remote', kind: 'remote' }, {
      async resolveRemoteHome() { return '/home/remote' },
      async readFile(...args) { calls.push(args); return bytes },
    })
    assert.equal(remoteResult.ok, true)
    assert.deepEqual(calls, [['remote', '/project/docs/报告.pdf', MAX_IMAGE_PREVIEW_BYTES]])
    await writeFile(path.join(root, 'invalid.pdf'), 'not a PDF')
    assert.match((await readFilePreview(input('invalid.pdf'), root, local, {})).error, /有效的 PDF/)
    assert.match((await readFilePreview(input('missing.pdf'), root, local, {})).error, /不存在/)
    await writeFile(path.join(root, 'large.pdf'), bytes)
    await truncate(path.join(root, 'large.pdf'), MAX_IMAGE_PREVIEW_BYTES + 1)
    assert.match((await readFilePreview(input('large.pdf'), root, local, {})).error, /16 MB/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('clicking files calls the document opener and web links retain Ctrl/Cmd external behavior', () => {
  const opened = []
  const Link = documentLinkRenderer((...args) => opened.push(['web', ...args]), (href) => opened.push(['file', href]))
  const click = (href, extra = {}) => {
    const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true }, ...extra }
    Link({ href, children: 'link' }).props.children.props.onClick(event)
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

test('code preview highlighter detects languages, escapes HTML, and balances multi-line spans', () => {
  assert.deepEqual(detectCodeLanguage('/repo/src/PiRelaySettings.tsx'), { lang: 'typescript', label: 'TSX' })
  assert.deepEqual(detectCodeLanguage('/repo/Makefile'), { lang: 'makefile', label: 'Makefile' })
  assert.deepEqual(detectCodeLanguage('/repo/data.unknownext'), { lang: null, label: 'UNKNOWNEXT' })

  const tsx = highlightCodeToLines('/* multi\nline */\nconst html = "<script>alert(1)</script>"', 'App.tsx')
  assert.equal(tsx.highlighted, true)
  assert.equal(tsx.label, 'TSX')
  assert.equal(tsx.lines.length, 3)
  assert.match(tsx.lines[0], /<span class="hljs-comment">.*<\/span>/)
  assert.match(tsx.lines[1], /^<span class="hljs-comment">.*<\/span>$/)
  assert.doesNotMatch(tsx.lines[2], /<script>/)
  assert.match(tsx.lines[2], /&lt;script&gt;/)

  const balanced = splitHighlightedLines('<span class="hljs-comment">a\nb\nc</span>')
  assert.deepEqual(balanced, [
    '<span class="hljs-comment">a</span>',
    '<span class="hljs-comment">b</span>',
    '<span class="hljs-comment">c</span>',
  ])
})

test('remote file download streams directly to disk without a 100 MB cap and cleans up temp files on error', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bot-chat-sftp-download-'))
  try {
    const dest = path.join(root, 'Bot Chat-Setup.exe')
    const pool = Object.create(SshPool.prototype)
    let closed = false
    pool.openSftp = async () => ({
      stat(_path, callback) { callback(null, { isFile: () => true, size: 250 * 1024 * 1024 }) },
      createReadStream() {
        const stream = new PassThrough()
        queueMicrotask(() => {
          stream.write(Buffer.from('chunk-1-'))
          stream.end(Buffer.from('chunk-2'))
        })
        return stream
      },
      end() { closed = true },
    })
    const res = await downloadPreviewFile('/remote/Bot Chat-Setup.exe', true, { id: 'remote', kind: 'remote' }, pool, dest)
    assert.deepEqual(res, { ok: true, savedPath: dest })
    assert.equal(await readFile(dest, 'utf8'), 'chunk-1-chunk-2')
    assert.equal(closed, true)

    // Failure during streaming must clean up the temporary .part file
    const failDest = path.join(root, 'broken.bin')
    let failClosed = false
    pool.openSftp = async () => ({
      stat(_path, callback) { callback(null, { isFile: () => true, size: 250 * 1024 * 1024 }) },
      createReadStream() {
        const stream = new PassThrough()
        queueMicrotask(() => stream.destroy(new Error('network reset')))
        return stream
      },
      end() { failClosed = true },
    })
    const failRes = await downloadPreviewFile('/remote/broken.bin', true, { id: 'remote', kind: 'remote' }, pool, failDest)
    assert.equal(failRes.ok, false)
    assert.match(failRes.error, /network reset/)
    assert.equal(failClosed, true)
    assert.deepEqual(await readdir(root), ['Bot Chat-Setup.exe'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
