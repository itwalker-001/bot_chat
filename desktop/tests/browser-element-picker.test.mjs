import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire, Module } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const sourcePath = fileURLToPath(new URL('../src/renderer/components/browser-element-picker.ts', import.meta.url))
const mod = new Module(sourcePath)
mod.filename = sourcePath
mod.paths = Module._nodeModulePaths(path.dirname(sourcePath))
mod._compile(ts.transpileModule(readFileSync(sourcePath, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText, sourcePath)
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
  assert.equal(isPickedWebElement({ ...element, pageUrl: 'file:///etc/passwd' }), false)
  assert.match(formatPickedWebElement(element), /选择器：#heading/)
  assert.match(formatPickedWebElement(element), /HTML：<h1>Hello<\/h1>/)
})
