import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')
const sourcePath = fileURLToPath(new URL('../src/renderer/components/browser-preview-utils.ts', import.meta.url))
const { outputFiles } = buildSync({
  entryPoints: [sourcePath],
  bundle: true,
  packages: 'external',
  platform: 'node',
  format: 'cjs',
  write: false,
  alias: { '@shared': fileURLToPath(new URL('../src/shared', import.meta.url)) },
})
const mod = { exports: {} }
new Function('module', 'exports', 'require', outputFiles[0].text)(mod, mod.exports, require)
const {
  BROWSER_VIEWPORT_STORAGE_KEY,
  clampViewportDimension,
  loadBrowserViewportState,
  saveBrowserViewportState,
} = mod.exports

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem(key) { return map.has(key) ? map.get(key) : null },
    setItem(key, value) { map.set(key, String(value)) },
  }
}

test('browser viewport state saves and restores custom presets, selection, and zoom', () => {
  const storage = createMemoryStorage()
  const initial = loadBrowserViewportState(storage)
  assert.deepEqual(initial, {
    viewport: 'auto',
    zoom: 75,
    customSize: { width: 393, height: 852 },
    savedPresets: [],
  })

  saveBrowserViewportState({
    viewport: 'saved:hd',
    zoom: 100,
    customSize: { width: 1440, height: 900 },
    savedPresets: [{ id: 'hd', label: '宽屏原型', width: 1440, height: 900 }],
  }, storage)

  const restored = loadBrowserViewportState(storage)
  assert.deepEqual(restored, {
    viewport: 'saved:hd',
    zoom: 100,
    customSize: { width: 1440, height: 900 },
    savedPresets: [{ id: 'hd', label: '宽屏原型', width: 1440, height: 900 }],
  })
})

test('browser viewport loader sanitizes invalid JSON, out-of-range dimensions, and stale preset ids', () => {
  const storage = createMemoryStorage()
  storage.setItem(BROWSER_VIEWPORT_STORAGE_KEY, '{broken json')
  assert.equal(loadBrowserViewportState(storage).viewport, 'auto')

  storage.setItem(BROWSER_VIEWPORT_STORAGE_KEY, JSON.stringify({
    viewport: 'saved:missing',
    zoom: 999,
    customSize: { width: 50, height: 99999 },
    savedPresets: [{ id: 'p1', label: '  ', width: 100, height: 5000 }],
  }))
  const sanitized = loadBrowserViewportState(storage)
  assert.equal(sanitized.viewport, 'auto')
  assert.equal(sanitized.zoom, 75)
  assert.deepEqual(sanitized.customSize, { width: 240, height: 3840 })
  assert.deepEqual(sanitized.savedPresets, [{ id: 'p1', label: '240 × 3840', width: 240, height: 3840 }])
  assert.equal(clampViewportDimension('1920', 800), 1920)
  assert.equal(clampViewportDimension('', 800), 800)
})
