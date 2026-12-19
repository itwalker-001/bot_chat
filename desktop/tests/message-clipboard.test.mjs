import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTs } from './helpers/load-ts.mjs'

const { encodeMessageClipboardHtml, decodeMessageClipboardHtml } = loadTs(
  '../src/shared/message-clipboard.ts',
)

test('encodes and decodes message text with image and file attachments', () => {
  const html = encodeMessageClipboardHtml({
    text: '请看这两张图和日志\n第二行',
    attachments: [
      {
        id: 'att-1',
        kind: 'image',
        name: '截图.png',
        mimeType: 'image/png',
        size: 10240,
        path: '/tmp/attachments/att-1-截图.png',
        previewDataUrl: 'botchat-asset://attachments/att-1.png',
      },
      {
        id: 'att-2',
        kind: 'file',
        name: 'error.log',
        mimeType: 'text/plain',
        size: 2048,
        path: '/tmp/attachments/att-2-error.log',
      },
      {
        id: 'att-3',
        kind: 'image',
        name: 'inline.png',
        mimeType: 'image/png',
        size: 512,
        path: '/tmp/attachments/att-3.png',
        previewDataUrl: 'data:image/png;base64,AAAA',
      },
    ],
  })

  assert.match(html, /<div>请看这两张图和日志<br>第二行<\/div>/)
  const decoded = decodeMessageClipboardHtml(html)
  assert.ok(decoded)
  assert.equal(decoded.text, '请看这两张图和日志\n第二行')
  assert.equal(decoded.attachments.length, 3)
  assert.equal(decoded.attachments[0].previewDataUrl, 'botchat-asset://attachments/att-1.png')
  assert.equal(decoded.attachments[1].name, 'error.log')
  assert.equal(decoded.attachments[2].previewDataUrl, undefined)
})

test('returns null for normal or malformed HTML without BotChat clipboard marker', () => {
  assert.equal(decodeMessageClipboardHtml('<p>hello</p>'), null)
  assert.equal(decodeMessageClipboardHtml('<!--botchat-clipboard:not-valid-base64!!! -->'), null)
})
