import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')

function loadTsModule(relPath) {
  const entry = fileURLToPath(new URL(relPath, import.meta.url))
  const { outputFiles } = buildSync({
    entryPoints: [entry],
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

const {
  DEFAULT_WINDOW_HEIGHT,
  DEFAULT_WINDOW_WIDTH,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  WindowStateStore,
  sanitizeWindowState,
} = loadTsModule('../src/main/storage/window-state.ts')

const PRIMARY_DISPLAY = [{ x: 0, y: 0, width: 1920, height: 1040 }]

test('returns default window state when no state file exists', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-win-state-'))
  try {
    const store = new WindowStateStore(tmpDir)
    const state = store.load(PRIMARY_DISPLAY)
    assert.deepEqual(state, {
      width: DEFAULT_WINDOW_WIDTH,
      height: DEFAULT_WINDOW_HEIGHT,
      isMaximized: false,
      isFullScreen: false,
    })
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('persists and restores maximized and fullscreen window states with normal bounds', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-win-state-'))
  try {
    const store = new WindowStateStore(tmpDir)
    store.save({
      x: 120,
      y: 80,
      width: 1440,
      height: 900,
      isMaximized: true,
      isFullScreen: false,
    })
    assert.deepEqual(store.load(PRIMARY_DISPLAY), {
      x: 120,
      y: 80,
      width: 1440,
      height: 900,
      isMaximized: true,
      isFullScreen: false,
    })

    store.save({
      x: 120,
      y: 80,
      width: 1440,
      height: 900,
      isMaximized: true,
      isFullScreen: true,
    })
    assert.deepEqual(store.load(PRIMARY_DISPLAY), {
      x: 120,
      y: 80,
      width: 1440,
      height: 900,
      isMaximized: false,
      isFullScreen: true,
    })
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('drops off-screen coordinates and clamps size when display configuration changes', () => {
  const sanitized = sanitizeWindowState(
    {
      x: 2400,
      y: 100,
      width: 2560,
      height: 1400,
      isMaximized: true,
      isFullScreen: false,
    },
    PRIMARY_DISPLAY,
  )
  assert.deepEqual(sanitized, {
    width: 1920,
    height: 1040,
    isMaximized: true,
    isFullScreen: false,
  })

  const tooSmall = sanitizeWindowState(
    {
      x: 50,
      y: 50,
      width: 200,
      height: 100,
      isMaximized: false,
      isFullScreen: false,
    },
    PRIMARY_DISPLAY,
  )
  assert.deepEqual(tooSmall, {
    x: 50,
    y: 50,
    width: MIN_WINDOW_WIDTH,
    height: MIN_WINDOW_HEIGHT,
    isMaximized: false,
    isFullScreen: false,
  })
})

test('falls back safely when window-state.json is corrupted', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-win-state-'))
  try {
    fs.writeFileSync(path.join(tmpDir, 'window-state.json'), '{broken json', 'utf-8')
    const store = new WindowStateStore(tmpDir)
    assert.deepEqual(store.load(PRIMARY_DISPLAY), {
      width: DEFAULT_WINDOW_WIDTH,
      height: DEFAULT_WINDOW_HEIGHT,
      isMaximized: false,
      isFullScreen: false,
    })
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
