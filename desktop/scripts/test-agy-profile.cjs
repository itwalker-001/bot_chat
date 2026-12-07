// Run: node scripts/test-agy-profile.cjs
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { buildSync } = require('esbuild')

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-agy-test-'))
const bundlePath = path.join(tempDir, 'adapter.cjs')
buildSync({
  entryPoints: [path.join(__dirname, '../src/main/adapters/agy-adapter.ts')],
  outfile: bundlePath, bundle: true, platform: 'node', format: 'cjs',
})
const { AgyAdapter } = require(bundlePath)
const host = { id: 'ssh-test', kind: 'remote' }
const settingsPath = '/home/test user/.gemini/antigravity-cli/magpie-settings.json'
const input = { host, botId: 'bot-a', sessionKey: 'group-a', cwd: '/workspace', model: 'magpie/micu/gpt-6-sol', promptText: 'hello' }

class TestAdapter extends AgyAdapter {
  spec(input) { return this.buildSpawnSpec(input) }
}

async function main() {
  const commands = []
  const ssh = {
    isConnected: () => true,
    resolveRemotePath: async () => '/custom/bin:/usr/bin',
    execCommand: async (_id, command) => {
      commands.push(command)
      if (command.includes('cat "$HOME/.gemini/.env"')) {
        return { code: 0, stdout: `BOT_CHAT_AGY_PROFILE:${settingsPath}\nGOOGLE_GEMINI_BASE_URL=http://127.0.0.1:3425\nGEMINI_API_KEY=magpie-agy\n`, stderr: '' }
      }
      return { code: 0, stdout: 'gemini-4-neon-high\tGemini 4 Neon (High)\nmagpie/micu/gpt-6-sol\tmagpie/micu/gpt-6-sol\n', stderr: '' }
    },
  }
  const adapter = new TestAdapter(ssh)
  try {
    const models = await adapter.listModels(host)
    assert.equal(models.some((m) => m.id === 'magpie/micu/gpt-6-sol'), true)
    assert.deepEqual(models.find((m) => m.id === 'gemini-4-neon').supportedEfforts, ['high'])
    assert.equal(commands[1].includes("'--settings'"), true)
    assert.equal(commands[1].includes('magpie-agy'), true)
    assert.equal(commands[1].includes('export PATH='), true)
    const spec = await adapter.spec(input)
    assert.deepEqual(spec.args, ['--settings', settingsPath, 'acp'])
    assert.deepEqual(spec.env, {
      GOOGLE_GEMINI_BASE_URL: 'http://127.0.0.1:3425',
      GEMINI_API_KEY: 'magpie-agy',
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    })
  } finally {
    await adapter.disposeAll()
  }

  const plain = new TestAdapter({
    ...ssh,
    execCommand: async (_id, command) => command.includes('cat "$HOME/.gemini/.env"')
      ? { code: 0, stdout: 'GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:3425\nGEMINI_API_KEY=magpie-agy\n', stderr: '' }
      : { code: 0, stdout: 'gemini-4-neon-high\tGemini 4 Neon (High)\n', stderr: '' },
  })
  try {
    assert.deepEqual((await plain.spec(input)).env, { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' })
    assert.equal((await plain.spec(input)).args.includes('--settings'), false)
    assert.deepEqual((await plain.spec(input)).args, ['acp'])
    assert.equal((await plain.listModels(host))[0].id, 'gemini-4-neon')
  } finally {
    await plain.disposeAll()
  }

  let catalog = 'gemini-4-neon-high\tGemini 4 Neon (High)\n'
  let failing = false
  const refreshing = new TestAdapter({
    ...ssh,
    execCommand: async (_id, command) => command.includes('cat "$HOME/.gemini/.env"')
      ? { code: 0, stdout: '', stderr: '' }
      : failing
        ? { code: 1, stdout: '', stderr: 'not signed in' }
        : { code: 0, stdout: catalog, stderr: '' },
  })
  try {
    assert.deepEqual((await refreshing.listModels(host)).map((m) => m.id), ['gemini-4-neon'])
    failing = true
    assert.deepEqual(await refreshing.listModels(host), [])
    failing = false
    catalog = 'magpie/micu/gpt-6-sol\tmagpie/micu/gpt-6-sol\n'
    assert.deepEqual((await refreshing.listModels(host)).map((m) => m.id), ['magpie/micu/gpt-6-sol'])
  } finally {
    await refreshing.disposeAll()
  }
  console.log('Agy profile tests passed (SSH discovery, launch, fallback, refresh).')
}
main().catch((err) => { console.error(err); process.exitCode = 1 }).finally(() => {
  fs.rmSync(tempDir, { recursive: true, force: true })
})
