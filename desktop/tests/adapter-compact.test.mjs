import assert from 'node:assert/strict'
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

const { PiAdapter } = loadTsModule('../src/main/adapters/pi-adapter.ts')
const { ClaudeCodeAdapter } = loadTsModule('../src/main/adapters/claude-adapter.ts')
const { AgyAdapter } = loadTsModule('../src/main/adapters/agy-adapter.ts')
const { GeminiAdapter } = loadTsModule('../src/main/adapters/gemini-adapter.ts')
const { CodexAppServerAdapter } = loadTsModule('../src/main/adapters/codex-app-server-adapter.ts')

const LOCAL_HOST = { id: 'local', name: 'Local', kind: 'local', status: 'connected' }

function makeIdleSession(sessionKey, extra = {}) {
  const written = []
  const events = []
  const exitHandlers = new Set()
  const session = {
    sessionKey,
    hostId: 'local',
    botId: 'dev',
    cwd: '/workspace',
    model: 'default-model',
    routeKey: '',
    thinkingLevel: '',
    policySignature: 'null',
    activeRunId: null,
    busy: false,
    lastUsedAt: Date.now(),
    pendingRequests: new Map(),
    stderrTail: [],
    transport: {
      isAlive: () => true,
      writeLine: (line) => written.push(JSON.parse(line)),
      kill: () => {},
      onLine: () => {},
      onStderr: () => {},
      onExit: (cb) => {
        exitHandlers.add(cb)
        return () => exitHandlers.delete(cb)
      },
    },
    emit: (ev) => events.push(ev),
    ...extra,
  }
  return { session, written, events }
}

test('GeminiAdapter reports unsupported compact without spawning process', async () => {
  const adapter = new GeminiAdapter()
  const res = await adapter.compactSession(
    {
      sessionKey: 'local:proj:tab-gemini',
      host: LOCAL_HOST,
      botId: 'dev',
      cwd: '/workspace',
      externalSessionId: 'gem-1',
    },
    () => {},
  )
  assert.equal(res.ok, false)
  assert.equal(res.unsupported, true)
  assert.match(res.message, /Gemini CLI.*暂不支持手动压缩/)
})

test('BaseAgentAdapter rejects compact when busy or session not established', async () => {
  const adapter = new PiAdapter()
  const noSessionRes = await adapter.compactSession(
    {
      sessionKey: 'local:proj:tab-empty',
      host: LOCAL_HOST,
      botId: 'dev',
      cwd: '/workspace',
    },
    () => {},
  )
  assert.equal(noSessionRes.ok, false)
  assert.match(noSessionRes.message, /尚未建立底层会话/)

  const { session } = makeIdleSession('local:proj:tab-busy', { busy: true })
  adapter.sessions.set(session.sessionKey, session)
  const busyRes = await adapter.compactSession(
    {
      sessionKey: session.sessionKey,
      host: LOCAL_HOST,
      botId: 'dev',
      cwd: '/workspace',
      model: session.model,
    },
    () => {},
  )
  assert.equal(busyRes.ok, false)
  assert.match(busyRes.message, /仍在处理任务/)
})

test('PiAdapter compactSession sends compact RPC and returns tokensBefore', async () => {
  const adapter = new PiAdapter()
  const { session, written } = makeIdleSession('local:proj:tab-pi')
  adapter.sessions.set(session.sessionKey, session)

  const promise = adapter.compactSession(
    {
      sessionKey: session.sessionKey,
      host: LOCAL_HOST,
      botId: 'dev',
      cwd: '/workspace',
      model: session.model,
      customInstructions: 'keep decisions',
    },
    () => {},
  )

  await new Promise((r) => setTimeout(r, 10))
  assert.equal(written.length, 1)
  assert.equal(written[0].type, 'compact')
  assert.equal(written[0].customInstructions, 'keep decisions')

  adapter.handleProtocolLine(
    session,
    JSON.stringify({
      type: 'response',
      id: written[0].id,
      success: true,
      data: { tokensBefore: 84200, summary: 'done' },
    }),
  )

  const res = await promise
  assert.equal(res.ok, true)
  assert.equal(res.tokensBefore, 84200)
  assert.match(res.message, /84k tokens/)
  assert.equal(session.busy, false)
})

test('CodexAppServerAdapter compactSession calls thread/compact/start and waits for turn/completed', async () => {
  const adapter = new CodexAppServerAdapter()
  const { session, written } = makeIdleSession('local:proj:tab-codex')
  adapter.sessions.set(session.sessionKey, session)
  adapter.states.set(session.sessionKey, {
    nextId: 1,
    threadId: 'thread-123',
    pending: new Map(),
    prompts: new Map(),
    started: new Set(),
    textItems: new Set(),
    systemInjected: true,
    policy: undefined,
  })

  const promise = adapter.compactSession(
    {
      sessionKey: session.sessionKey,
      host: LOCAL_HOST,
      botId: 'dev',
      cwd: '/workspace',
      model: session.model,
    },
    () => {},
  )

  await new Promise((r) => setTimeout(r, 10))
  assert.equal(written.length, 1)
  assert.equal(written[0].method, 'thread/compact/start')
  assert.deepEqual(written[0].params, { threadId: 'thread-123' })

  adapter.handleProtocolLine(session, JSON.stringify({ id: written[0].id, result: {} }))
  await new Promise((r) => setTimeout(r, 10))
  adapter.handleProtocolLine(
    session,
    JSON.stringify({ method: 'turn/completed', params: { turn: { status: 'completed' } } }),
  )

  const res = await promise
  assert.equal(res.ok, true)
  assert.match(res.message, /上下文压缩完成/)
  assert.equal(session.busy, false)
})

test('ClaudeCodeAdapter compactSession sends /compact, captures compact_boundary and suppresses chat text', async () => {
  const adapter = new ClaudeCodeAdapter()
  const { session, written } = makeIdleSession('local:proj:tab-claude')
  adapter.sessions.set(session.sessionKey, session)
  const emitted = []

  const promise = adapter.compactSession(
    {
      sessionKey: session.sessionKey,
      host: LOCAL_HOST,
      botId: 'dev',
      cwd: '/workspace',
      model: session.model,
    },
    (ev) => emitted.push(ev),
  )

  await new Promise((r) => setTimeout(r, 10))
  assert.equal(written.length, 1)
  assert.equal(written[0].type, 'user')
  assert.equal(written[0].message.content, '/compact')

  adapter.handleProtocolLine(
    session,
    JSON.stringify({ type: 'system', subtype: 'compact_boundary', compact_metadata: { pre_tokens: 120000 } }),
  )
  adapter.handleProtocolLine(
    session,
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'internal summary' }] } }),
  )
  adapter.handleProtocolLine(
    session,
    JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      usage: { input_tokens: 18000, output_tokens: 400 },
    }),
  )

  const res = await promise
  assert.equal(res.ok, true)
  assert.equal(res.tokensBefore, 120000)
  assert.equal(emitted.some((e) => e.type === 'text_delta'), false)
  assert.equal(emitted.some((e) => e.type === 'context_usage'), true)
  assert.equal(session.busy, false)
})

test('AgyAdapter compactSession sends /compact via ACP session/prompt and emits post-compaction context_usage', async () => {
  const adapter = new AgyAdapter()
  const { session, written } = makeIdleSession('local:proj:tab-agy', { lastContextTokens: 950_000 })
  adapter.sessions.set(session.sessionKey, session)
  adapter.acpStates.set(session.sessionKey, {
    nextRpcId: 1,
    sessionId: 'acp-sess-1',
    systemInjected: true,
    supportsSystemPromptAppend: true,
    pendingClientRpc: new Map(),
  })
  const emitted = []

  const promise = adapter.compactSession(
    {
      sessionKey: session.sessionKey,
      host: LOCAL_HOST,
      botId: 'dev',
      cwd: '/workspace',
      model: session.model,
    },
    (ev) => emitted.push(ev),
  )

  await new Promise((r) => setTimeout(r, 10))
  assert.equal(written.length, 1)
  assert.equal(written[0].method, 'session/prompt')
  assert.deepEqual(written[0].params, {
    sessionId: 'acp-sess-1',
    prompt: [{ type: 'text', text: '/compact' }],
  })

  // Agent text chunks and pre-compaction usage_update during compact should be suppressed
  adapter.handleProtocolLine(
    session,
    JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-sess-1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Compacted!' } },
      },
    }),
  )
  adapter.handleProtocolLine(
    session,
    JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-sess-1',
        update: { sessionUpdate: 'usage_update', used: 960_000, size: 1048576 },
      },
    }),
  )
  adapter.handleProtocolLine(
    session,
    JSON.stringify({
      jsonrpc: '2.0',
      id: written[0].id,
      result: { stopReason: 'end_turn', usage: { inputTokens: 950_000, outputTokens: 1_500 } },
    }),
  )

  const res = await promise
  assert.equal(res.ok, true)
  assert.match(res.message, /上下文压缩完成/)
  assert.equal(emitted.some((e) => e.type === 'text_delta'), false)
  const ctxEvent = emitted.find((e) => e.type === 'context_usage')
  assert.ok(ctxEvent)
  assert.ok(ctxEvent.usage.contextTokens < 10_000)
  assert.equal(ctxEvent.usage.source, 'estimated')
  assert.equal(session.busy, false)
})
