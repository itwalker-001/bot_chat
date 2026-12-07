import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')
const sourcePath = fileURLToPath(new URL('../src/main/adapters/pi-adapter.ts', import.meta.url))
const { outputFiles } = buildSync({ entryPoints: [sourcePath], bundle: true, platform: 'node', format: 'cjs', write: false })
const adapterModule = { exports: {} }
new Function('module', 'exports', 'require', outputFiles[0].text)(adapterModule, adapterModule.exports, require)
const { PiAdapter } = adapterModule.exports

class TestAdapter extends PiAdapter {
  requests = []
  async sendRpcRequest(_session, payload) {
    this.requests.push(payload)
    if (this.failure) throw new Error('Model not found')
  }
  async select(model) { return this.dispatchSetModel({}, model) }
}

test('Pi selects the explicit provider/model before the first prompt', async () => {
  const adapter = new TestAdapter()
  try {
    await adapter.select('magpie:micu/gpt-6-sol')
    assert.deepEqual(adapter.requests, [{ type: 'set_model', provider: 'magpie', modelId: 'micu/gpt-6-sol' }])
    adapter.failure = true
    await assert.rejects(adapter.select('magpie:micu/gpt-6-sol'), /Pi 无法选中模型.*Model not found/)
    assert.equal(adapter.requests.length, 2)
  } finally { await adapter.disposeAll() }
})
