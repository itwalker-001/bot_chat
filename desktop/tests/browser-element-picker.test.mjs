import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')
const sourcePath = fileURLToPath(new URL('../src/renderer/components/browser-element-picker.ts', import.meta.url))
const { outputFiles } = buildSync({ entryPoints: [sourcePath], bundle: true, platform: 'node', format: 'cjs', write: false,
  alias: { '@shared': fileURLToPath(new URL('../src/shared', import.meta.url)) } })
const mod = { exports: {} }
new Function('module', 'exports', 'require', outputFiles[0].text)(mod, mod.exports, require)
const { buildElementPickerScript, isPickedWebElement, formatPickedWebElement } = mod.exports

test('picker script can be injected as a self-contained expression', () => {
  const script = buildElementPickerScript()
  assert.doesNotThrow(() => new Function(`return ${script}`))
  assert.match(script, /new Promise/)
  assert.doesNotMatch(script, /console\.(info|log)/)
})

test('only valid web element results become bounded chat context', () => {
  const element = {
    pageUrl: 'https://example.com/', pageTitle: 'Example', selector: '#heading',
    tagName: 'h1', text: 'Hello', html: '<h1>Hello</h1>',
    style: { color: 'rgb(0, 0, 0)', backgroundColor: 'transparent', fontSize: '24px' },
  }
  assert.equal(isPickedWebElement(element), true)
  assert.equal(isPickedWebElement({ ...element, pageUrl: 'botchat-preview://12345678-1234-1234-1234-123456789abc/docs/plan.html' }), true)
  assert.equal(isPickedWebElement({ ...element, pageUrl: 'file:///etc/passwd' }), false)
  assert.match(formatPickedWebElement(element), /选择器：#heading/)
  assert.match(formatPickedWebElement(element), /HTML：<h1>Hello<\/h1>/)
})
