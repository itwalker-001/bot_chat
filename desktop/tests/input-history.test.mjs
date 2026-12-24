import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')

function loadTs(relativePath) {
  const { outputFiles } = buildSync({
    entryPoints: [fileURLToPath(new URL(relativePath, import.meta.url))],
    bundle: true,
    alias: { '@shared': fileURLToPath(new URL('../src/shared', import.meta.url)) },
    platform: 'node',
    format: 'cjs',
    write: false,
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', outputFiles[0].text)(mod, mod.exports, require)
  return mod.exports
}

const { collectChatInputHistory, stepInputHistory } = loadTs('../src/renderer/store/input-history.ts')

test('collectChatInputHistory keeps only user texts, collapses consecutive duplicates, and includes queued inputs', () => {
  const history = collectChatInputHistory(
    [
      { sender: 'me', text: '第一条' },
      { sender: 'bot-dev', text: '机器人回复' },
      { sender: 'me', text: '  第一条  ' },
      { sender: 'me', text: '   ' },
      { sender: 'me', text: '第二条' },
      { sender: 'me', text: '第一条' },
    ],
    ['第一条', '排队消息'],
  )
  assert.deepEqual(history, ['第一条', '第二条', '第一条', '排队消息'])
})

test('ArrowUp and ArrowDown navigate history and restore original draft', () => {
  const history = ['old', 'mid', 'latest']

  const step1 = stepInputHistory({
    direction: 'up',
    value: '未发完的草稿',
    selectionStart: 6,
    selectionEnd: 6,
    history,
  })
  assert.equal(step1.handled, true)
  assert.equal(step1.nextValue, 'latest')
  assert.equal(step1.cursorPos, 'latest'.length)

  const step2 = stepInputHistory({
    direction: 'up',
    value: step1.nextValue,
    selectionStart: step1.cursorPos,
    selectionEnd: step1.cursorPos,
    history,
    cursor: step1.nextCursor,
  })
  assert.equal(step2.nextValue, 'mid')

  const step3 = stepInputHistory({
    direction: 'up',
    value: step2.nextValue,
    selectionStart: step2.cursorPos,
    selectionEnd: step2.cursorPos,
    history,
    cursor: step2.nextCursor,
  })
  assert.equal(step3.nextValue, 'old')

  // Clamps at oldest entry
  const step4 = stepInputHistory({
    direction: 'up',
    value: step3.nextValue,
    selectionStart: step3.cursorPos,
    selectionEnd: step3.cursorPos,
    history,
    cursor: step3.nextCursor,
  })
  assert.equal(step4.handled, true)
  assert.equal(step4.nextValue, 'old')

  // Step down back to draft
  const down1 = stepInputHistory({
    direction: 'down',
    value: step4.nextValue,
    selectionStart: step4.cursorPos,
    selectionEnd: step4.cursorPos,
    history,
    cursor: step4.nextCursor,
  })
  assert.equal(down1.nextValue, 'mid')

  const down2 = stepInputHistory({
    direction: 'down',
    value: down1.nextValue,
    selectionStart: down1.cursorPos,
    selectionEnd: down1.cursorPos,
    history,
    cursor: down1.nextCursor,
  })
  assert.equal(down2.nextValue, 'latest')

  const down3 = stepInputHistory({
    direction: 'down',
    value: down2.nextValue,
    selectionStart: down2.cursorPos,
    selectionEnd: down2.cursorPos,
    history,
    cursor: down2.nextCursor,
  })
  assert.equal(down3.handled, true)
  assert.equal(down3.nextValue, '未发完的草稿')
  assert.equal(down3.nextCursor, undefined)
})

test('respects multiline cursor position and keeps continuous ArrowUp smooth on multiline history', () => {
  const history = ['第一条', '多行一\n多行二']

  // Cursor on second line: ArrowUp should let textarea move cursor instead of triggering history
  const ignored = stepInputHistory({
    direction: 'up',
    value: '草稿一\n草稿二',
    selectionStart: 5,
    selectionEnd: 5,
    history,
  })
  assert.equal(ignored.handled, false)

  // Cursor on first line: ArrowUp recalls multiline history and places caret at 0 so another ArrowUp continues
  const up1 = stepInputHistory({
    direction: 'up',
    value: '草稿一\n草稿二',
    selectionStart: 2,
    selectionEnd: 2,
    history,
  })
  assert.equal(up1.handled, true)
  assert.equal(up1.nextValue, '多行一\n多行二')
  assert.equal(up1.cursorPos, 0)

  const up2 = stepInputHistory({
    direction: 'up',
    value: up1.nextValue,
    selectionStart: up1.cursorPos,
    selectionEnd: up1.cursorPos,
    history,
    cursor: up1.nextCursor,
  })
  assert.equal(up2.handled, true)
  assert.equal(up2.nextValue, '第一条')

  // ArrowDown into multiline history places caret at end so another ArrowDown continues
  const down1 = stepInputHistory({
    direction: 'down',
    value: up2.nextValue,
    selectionStart: up2.cursorPos,
    selectionEnd: up2.cursorPos,
    history,
    cursor: up2.nextCursor,
  })
  assert.equal(down1.handled, true)
  assert.equal(down1.nextValue, '多行一\n多行二')
  assert.equal(down1.cursorPos, '多行一\n多行二'.length)
})

test('does not intercept when selection is non-empty, history is empty, or ArrowDown outside history mode', () => {
  const withSelection = stepInputHistory({
    direction: 'up',
    value: 'hello',
    selectionStart: 0,
    selectionEnd: 3,
    history: ['prev'],
  })
  assert.equal(withSelection.handled, false)

  const emptyHistory = stepInputHistory({
    direction: 'up',
    value: '',
    selectionStart: 0,
    selectionEnd: 0,
    history: [],
  })
  assert.equal(emptyHistory.handled, false)

  const downIdle = stepInputHistory({
    direction: 'down',
    value: 'hello',
    selectionStart: 5,
    selectionEnd: 5,
    history: ['prev'],
  })
  assert.equal(downIdle.handled, false)
})

test('ignores key-repeat events so holding ArrowUp/ArrowDown does not rapidly cycle history', () => {
  const history = ['old', 'mid', 'latest']
  const cursor = { index: 0, draft: '草稿' }

  const repeatedUp = stepInputHistory({
    direction: 'up',
    value: 'latest',
    selectionStart: 6,
    selectionEnd: 6,
    history,
    cursor,
    repeat: true,
  })
  assert.equal(repeatedUp.handled, false)
  assert.equal(repeatedUp.nextValue, 'latest')
  assert.deepEqual(repeatedUp.nextCursor, cursor)

  const repeatedDown = stepInputHistory({
    direction: 'down',
    value: 'latest',
    selectionStart: 6,
    selectionEnd: 6,
    history,
    cursor,
    repeat: true,
  })
  assert.equal(repeatedDown.handled, false)
  assert.equal(repeatedDown.nextValue, 'latest')
  assert.deepEqual(repeatedDown.nextCursor, cursor)
})
