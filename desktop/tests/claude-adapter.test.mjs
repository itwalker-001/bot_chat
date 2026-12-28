import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')
const sourcePath = fileURLToPath(new URL('../src/main/adapters/claude-adapter.ts', import.meta.url))
const { outputFiles } = buildSync({
  entryPoints: [sourcePath],
  bundle: true,
  packages: 'external',
  platform: 'node',
  format: 'cjs',
  write: false,
})
const adapterModule = { exports: {} }
new Function('module', 'exports', 'require', outputFiles[0].text)(adapterModule, adapterModule.exports, require)
const { ClaudeCodeAdapter, mapClaudeDisallowedTools, parseClaudeSettingsModels } = adapterModule.exports

class TestClaudeAdapter extends ClaudeCodeAdapter {
  spec(input) {
    return this.buildSpawnSpec(input)
  }
  feed(session, line) {
    this.handleProtocolLine(session, typeof line === 'string' ? line : JSON.stringify(line))
  }
}

test('parseClaudeSettingsModels extracts modelPicker, availableModels, env models and deduplicates', () => {
  const fromPicker = parseClaudeSettingsModels(JSON.stringify({
    modelPicker: {
      options: [
        { model: 'claude-opus-4-6', label: 'Claude Opus 4.6 · Gateway' },
        { model: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' },
      ],
    },
  }))
  assert.deepEqual(fromPicker.map((m) => [m.id, m.label, m.supportedEfforts]), [
    ['claude-opus-4-6', 'Claude Opus 4.6', ['low', 'medium', 'high', 'xhigh']],
    ['claude-haiku-4-5', 'Claude Haiku 4.5', ['low', 'medium', 'high']],
  ])

  const fromEnvAndAvailable = parseClaudeSettingsModels(JSON.stringify({
    model: 'claude-sonnet-4-6',
    availableModels: ['claude-opus-4-6', 'claude-sonnet-4-6'],
    env: {
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-4-5',
    },
  }))
  assert.deepEqual(
    fromEnvAndAvailable.map((m) => m.id),
    ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5', 'sonnet', 'opus', 'haiku'],
  )

  const fallback = parseClaudeSettingsModels('{invalid')
  assert.deepEqual(fallback.map((m) => m.id), ['sonnet', 'opus', 'haiku'])
})

test('mapClaudeDisallowedTools maps BotChat tool names to Claude Code tool names', () => {
  assert.deepEqual(
    mapClaudeDisallowedTools(['read', 'grep', 'find', 'ls', 'edit', 'write', 'bash', 'WebFetch']),
    ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'NotebookEdit', 'Bash', 'WebFetch'],
  )
})

test('buildSpawnSpec configures flags for model, effort, resume, policy, and disallowedTools', async () => {
  const adapter = new TestClaudeAdapter()
  try {
    const remoteSpec = await adapter.spec({
      sessionKey: 'remote:dev',
      host: { id: 'remote-1', name: 'Remote', kind: 'remote', status: 'connected' },
      botId: 'dev',
      cwd: '/srv/app',
      model: 'sonnet',
      thinkingLevel: 'high',
      externalSessionId: 'c39bf97c-f916-4ae8-8952-0ce90e4a9020',
      systemPrompt: 'You are dev',
      promptText: 'hello',
      toolPolicy: { mode: 'allow-all', allowTools: [], denyTools: ['bash', 'write'] },
    })
    assert.equal(remoteSpec.command, 'claude')
    assert.equal(remoteSpec.cwd, '/srv/app')
    assert.ok(remoteSpec.args.includes('--model') && remoteSpec.args.includes('sonnet'))
    assert.ok(remoteSpec.args.includes('--effort') && remoteSpec.args.includes('high'))
    assert.ok(remoteSpec.args.includes('--resume') && remoteSpec.args.includes('c39bf97c-f916-4ae8-8952-0ce90e4a9020'))
    assert.ok(remoteSpec.args.includes('--dangerously-skip-permissions'))
    assert.ok(remoteSpec.args.includes('--disallowedTools') && remoteSpec.args.includes('Bash,Write,NotebookEdit'))

    const readAskWriteSpec = await adapter.spec({
      sessionKey: 'remote:dev-rw',
      host: { id: 'remote-1', name: 'Remote', kind: 'remote', status: 'connected' },
      botId: 'dev',
      cwd: '/srv/app',
      promptText: 'hello',
      toolPolicy: { mode: 'allow-read-ask-write', allowTools: ['read'], denyTools: [] },
    })
    const permIdx = readAskWriteSpec.args.indexOf('--permission-mode')
    assert.notEqual(permIdx, -1)
    assert.equal(readAskWriteSpec.args[permIdx + 1], 'default')
    assert.ok(!readAskWriteSpec.args.includes('acceptEdits'))
  } finally {
    await adapter.disposeAll()
  }
})

test('handleProtocolLine handles streaming text, tools, api error deduplication, and result fallback', async () => {
  const adapter = new TestClaudeAdapter()
  const events = []
  const session = {
    sessionKey: 'local:dev',
    activeRunId: 'run-1',
    busy: true,
    stderrTail: [],
    emit: (ev) => events.push(ev),
  }

  try {
    adapter.feed(session, { type: 'system', subtype: 'init', session_id: 'sid-1' })
    adapter.feed(session, {
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'plan' } },
    })
    adapter.feed(session, {
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '我先检查文件' } },
    })
    adapter.feed(session, {
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: '我先检查文件' },
          { type: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: 'README.md' } },
        ],
      },
    })
    adapter.feed(session, {
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'ok', is_error: false }],
      },
    })
    assert.equal(events.some((ev) => ev.type === 'text_delta'), false)
    adapter.feed(session, {
      type: 'assistant',
      message: { stop_reason: 'end_turn', content: [{ type: 'text', text: '已检查文件' }] },
    })
    adapter.feed(session, { type: 'result', subtype: 'success', is_error: false, result: '已检查文件' })

    assert.deepEqual(events, [
      { type: 'session_ready', externalSessionId: 'sid-1' },
      { type: 'thinking_delta', runId: 'run-1', delta: 'plan' },
      { type: 'tool_start', runId: 'run-1', toolId: 'tool-1', name: 'Read', target: 'README.md' },
      { type: 'tool_end', runId: 'run-1', toolId: 'tool-1', output: 'ok', ok: true },
      { type: 'text_delta', runId: 'run-1', delta: '已检查文件' },
      { type: 'turn_end', runId: 'run-1' },
    ])

    // Official auth errors should tell the user where to log in, not appear as reply text.
    events.length = 0
    session.activeRunId = 'run-2'
    session.routeKey = 'official'
    session.busy = true
    adapter.feed(session, {
      type: 'assistant',
      is_api_error_message: true,
      error: 'authentication_failed',
      message: { content: [{ type: 'text', text: 'Not logged in · Please run /login' }] },
    })
    adapter.feed(session, {
      type: 'result',
      subtype: 'success',
      is_error: true,
      result: 'Not logged in · Please run /login',
    })
    assert.deepEqual(events, [
      { type: 'error', runId: 'run-2', code: 'auth_expired', message: 'Claude Code 官方线路认证失败。请在 Bot 执行主机上用同一系统账号运行 `claude auth status` 检查，必要时运行 `claude auth login`，然后重试。' },
      { type: 'turn_end', runId: 'run-2' },
    ])

    // A relay auth failure must not ask the user to sign in to an official account.
    events.length = 0
    session.activeRunId = 'run-relay'
    session.routeKey = 'relay-micu'
    session.busy = true
    adapter.feed(session, {
      type: 'assistant', error: 'authentication_failed', message: { content: [] },
    })
    adapter.feed(session, { type: 'result', subtype: 'success', is_error: true })
    assert.deepEqual(events.map((ev) => ev.type), ['error', 'turn_end'])
    assert.match(events[0].message, /中转.*API Key.*认证头/)
    assert.doesNotMatch(events[0].message, /claude auth login|\/login/)

    // Non-streamed result text fallback
    events.length = 0
    session.activeRunId = 'run-3'
    session.busy = true
    adapter.feed(session, {
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'final answer',
    })
    assert.deepEqual(events, [
      { type: 'text_delta', runId: 'run-3', delta: 'final answer' },
      { type: 'turn_end', runId: 'run-3' },
    ])
  } finally {
    await adapter.disposeAll()
  }
})
