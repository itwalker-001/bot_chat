import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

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

const { PiAdapter, DEFAULT_PI_PACKAGES, findMissingDefaultPiPackages } = loadTsModule('../src/main/adapters/pi-adapter.ts')
const { ClaudeCodeAdapter } = loadTsModule('../src/main/adapters/claude-adapter.ts')
const { AgyAdapter, parseAcpElicitationForm } = loadTsModule('../src/main/adapters/agy-adapter.ts')
const { GeminiAdapter } = loadTsModule('../src/main/adapters/gemini-adapter.ts')
const { BotFileStore } = loadTsModule('../src/main/storage/file-store.ts')

function makeMockSession(sessionKey = 'local:dev', cwd = '/workspace') {
  const written = []
  const events = []
  const session = {
    sessionKey,
    hostId: 'local',
    botId: 'dev',
    cwd,
    policySignature: '',
    activeRunId: 'run-1',
    busy: true,
    lastUsedAt: Date.now(),
    pendingRequests: new Map(),
    stderrTail: [],
    transport: {
      isAlive: () => true,
      writeLine: (line) => written.push(JSON.parse(line)),
      kill: () => {},
      onLine: () => {},
      onStderr: () => {},
      onExit: () => {},
    },
    emit: (ev) => events.push(ev),
  }
  return { session, written, events }
}

class TestPiAdapter extends PiAdapter {
  feed(session, obj) {
    this.handleProtocolLine(session, JSON.stringify(obj))
  }
  reply(session, r) {
    return this.dispatchInteractionReply(session, r)
  }
}

class TestClaudeAdapter extends ClaudeCodeAdapter {
  spec(input) {
    return this.buildSpawnSpec(input)
  }
  feed(session, obj) {
    this.handleProtocolLine(session, JSON.stringify(obj))
  }
  reply(session, r) {
    return this.dispatchInteractionReply(session, r)
  }
}

class TestAgyAdapter extends AgyAdapter {
  spec(input) {
    return this.buildSpawnSpec(input)
  }
  feed(session, obj) {
    this.handleProtocolLine(session, JSON.stringify(obj))
  }
  reply(session, r) {
    return this.dispatchInteractionReply(session, r)
  }
}

class TestGeminiAdapter extends GeminiAdapter {
  spec(input) {
    return this.buildSpawnSpec(input)
  }
  feed(session, obj) {
    this.handleProtocolLine(session, JSON.stringify(obj))
  }
  reply(session, r) {
    return this.dispatchInteractionReply(session, r)
  }
}

test('PiAdapter handles guard 3-option approval, select, input, editor, notify, and unknown auto-cancel', async () => {
  const adapter = new TestPiAdapter()
  const { session, written, events } = makeMockSession()
  try {
    assert.equal(adapter.getCapabilities().toolApproval, true)

    // 1. Guard approval encoded in select
    adapter.feed(session, {
      type: 'extension_ui_request',
      id: 'ui-1',
      method: 'select',
      title: '[BOT_CHAT_APPROVAL]' + JSON.stringify({ tool: 'bash', command: 'rm -rf dist', cwd: '/workspace' }),
      options: ['allow_once', 'allow_session', 'reject_once'],
    })
    assert.equal(events.length, 1)
    assert.equal(events[0].type, 'interaction_request')
    assert.equal(events[0].kind, 'approval')
    assert.equal(events[0].title, 'bash')
    assert.equal(events[0].command, 'rm -rf dist')
    assert.deepEqual(events[0].options.map((o) => o.id), ['reject_once', 'allow_session', 'allow_once'])

    await adapter.reply(session, { requestId: 'ui-1', optionId: 'allow_session' })
    assert.deepEqual(written.at(-1), { type: 'extension_ui_response', id: 'ui-1', value: 'allow_session' })

    // 2. Generic select -> question
    adapter.feed(session, {
      type: 'extension_ui_request',
      id: 'ui-2',
      method: 'select',
      title: '选择数据库',
      options: ['SQLite', 'PostgreSQL'],
    })
    assert.equal(events.at(-1).kind, 'question')
    assert.deepEqual(events.at(-1).questions[0].options.map((o) => o.label), ['SQLite', 'PostgreSQL'])
    await adapter.reply(session, {
      requestId: 'ui-2',
      answers: [{ questionId: 'ui-2', optionIds: ['option-1'] }],
    })
    assert.deepEqual(written.at(-1), { type: 'extension_ui_response', id: 'ui-2', value: 'PostgreSQL' })

    // 3. Editor -> multiline free-text question
    adapter.feed(session, {
      type: 'extension_ui_request',
      id: 'ui-3',
      method: 'editor',
      title: '编辑提交信息',
      prefill: 'feat: init',
    })
    assert.equal(events.at(-1).kind, 'question')
    assert.equal(events.at(-1).questions[0].multiline, true)
    assert.equal(events.at(-1).questions[0].initialValue, 'feat: init')
    await adapter.reply(session, {
      requestId: 'ui-3',
      answers: [{ questionId: 'ui-3', optionIds: [], other: 'feat: done' }],
    })
    assert.deepEqual(written.at(-1), { type: 'extension_ui_response', id: 'ui-3', value: 'feat: done' })

    // 4. Non-blocking notify ignored; unknown method auto-cancelled
    const beforeCount = events.length
    adapter.feed(session, { type: 'extension_ui_request', id: 'ui-4', method: 'notify', message: 'hi' })
    assert.equal(events.length, beforeCount)

    adapter.feed(session, { type: 'extension_ui_request', id: 'ui-5', method: 'custom_unknown_modal' })
    assert.deepEqual(written.at(-1), { type: 'extension_ui_response', id: 'ui-5', cancelled: true })
  } finally {
    await adapter.disposeAll()
  }
})

test('Pi guard extension caches allow_session per tool and blocks reject_once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-guard-opts-'))
  try {
    const source = fs.readFileSync(new BotFileStore(dir).ensurePiGuardExtension(), 'utf8')
    let onToolCall
    const context = {
      process: {
        env: {
          BOT_CHAT_TOOL_POLICY: JSON.stringify({ mode: 'allow-read-ask-write', allowTools: ['read'], denyTools: [] }),
        },
        cwd: () => '/repo',
      },
      console,
    }
    vm.runInNewContext(source.replace('export default function (pi)', 'globalThis.register = function (pi)'), context)
    context.register({ on(_name, cb) { onToolCall = cb } })

    let promptCount = 0
    const selectMock = async (_title, opts) => {
      promptCount += 1
      assert.deepEqual(Array.from(opts), ['allow_once', 'allow_session', 'reject_once'])
      return promptCount === 1 ? 'allow_session' : 'reject_once'
    }

    // First bash prompts and chooses allow_session
    assert.equal(await onToolCall({ toolName: 'bash', input: { command: 'ls' } }, { ui: { select: selectMock } }), undefined)
    assert.equal(promptCount, 1)
    // Second bash skips prompt due to sessionAllowedTools
    assert.equal(await onToolCall({ toolName: 'bash', input: { command: 'pwd' } }, { ui: { select: selectMock } }), undefined)
    assert.equal(promptCount, 1)
    // Different write tool prompts and gets rejected
    const res = await onToolCall({ toolName: 'write', input: { path: 'a.txt' } }, { ui: { select: selectMock } })
    assert.equal(res.block, true)
    assert.equal(promptCount, 2)

    // Interactive question tools (e.g. @juicesharp/rpiv-ask-user-question) bypass approval prompt
    assert.equal(
      await onToolCall({ toolName: 'ask_user_question', input: { questions: [] } }, { ui: { select: selectMock } }),
      undefined,
    )
    assert.equal(promptCount, 2)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('PiAdapter natively parses and replies to @juicesharp/rpiv-ask-user-question single-select and multi-select RPC dialogs', async () => {
  const adapter = new TestPiAdapter()
  const { session, written, events } = makeMockSession()
  try {
    // 1. Single-select with header, descriptions, and localized "Type something." sentinel
    adapter.feed(session, {
      type: 'extension_ui_request',
      id: 'rpiv-1',
      method: 'select',
      title: '[认证方案] 你希望采用哪种登录方式？',
      options: [
        '1. JWT — 无状态 Token，适合前后端分离',
        '2. Session + Redis — 服务端会话，易于随时吊销',
        '3. 输入内容',
      ],
    })
    const q1 = events.at(-1)
    assert.equal(q1.kind, 'question')
    assert.equal(q1.title, '认证方案')
    assert.equal(q1.questions[0].header, '认证方案')
    assert.equal(q1.questions[0].question, '你希望采用哪种登录方式？')
    assert.equal(q1.questions[0].allowFreeText, true)
    assert.deepEqual(q1.questions[0].options, [
      { id: 'option-0', label: 'JWT', description: '无状态 Token，适合前后端分离' },
      { id: 'option-1', label: 'Session + Redis', description: '服务端会话，易于随时吊销' },
    ])

    await adapter.reply(session, {
      requestId: 'rpiv-1',
      answers: [{ questionId: 'rpiv-1', optionIds: ['option-1'] }],
    })
    assert.deepEqual(written.at(-1), {
      type: 'extension_ui_response',
      id: 'rpiv-1',
      value: '2. Session + Redis — 服务端会话，易于随时吊销',
    })

    // 2. Single-select answered via inline custom text (direct return without second input dialog)
    adapter.feed(session, {
      type: 'extension_ui_request',
      id: 'rpiv-2',
      method: 'select',
      title: '[Auth] Pick auth strategy',
      options: ['1. JWT — Stateless', '2. Session — Stateful', '3. Type something.'],
    })
    await adapter.reply(session, {
      requestId: 'rpiv-2',
      answers: [{ questionId: 'rpiv-2', optionIds: [], other: 'OAuth2 + PKCE' }],
    })
    assert.deepEqual(written.at(-1), {
      type: 'extension_ui_response',
      id: 'rpiv-2',
      value: 'OAuth2 + PKCE',
    })

    // 3. Multi-select input parsed into real multiSelect checkbox question
    adapter.feed(session, {
      type: 'extension_ui_request',
      id: 'rpiv-3',
      method: 'input',
      title:
        '[功能模块] 需要启用哪些功能？\n\n1. 记住登录 — 7 天免登录\n2. 刷新令牌 — 自动续期\n3. 审计日志 — 记录登录 IP\n\n输入所有适用选项的编号，用逗号分隔（例如 "1,3"）。',
      placeholder: '1,3; custom answer',
    })
    const q3 = events.at(-1)
    assert.equal(q3.kind, 'question')
    assert.equal(q3.questions[0].multiSelect, true)
    assert.equal(q3.questions[0].header, '功能模块')
    assert.equal(q3.questions[0].question, '需要启用哪些功能？')
    assert.deepEqual(q3.questions[0].options.map((o) => o.label), ['记住登录', '刷新令牌', '审计日志'])

    await adapter.reply(session, {
      requestId: 'rpiv-3',
      answers: [{ questionId: 'rpiv-3', optionIds: ['option-0', 'option-2'], other: '支持 SSO' }],
    })
    assert.deepEqual(written.at(-1), {
      type: 'extension_ui_response',
      id: 'rpiv-3',
      value: '1,3; 支持 SSO',
    })
  } finally {
    await adapter.disposeAll()
  }
})

test('PiAdapter ensures the 3 default packages are installed once per host', async () => {
  assert.deepEqual(DEFAULT_PI_PACKAGES, [
    'npm:pi-markdown-preview',
    'npm:pi-web-access',
    'npm:@juicesharp/rpiv-ask-user-question',
  ])

  assert.deepEqual(findMissingDefaultPiPackages(''), [...DEFAULT_PI_PACKAGES])
  assert.deepEqual(
    findMissingDefaultPiPackages(
      JSON.stringify({
        packages: [
          'npm:pi-web-access@0.48.0',
          { source: 'npm:@juicesharp/rpiv-ask-user-question@2.16.0' },
        ],
      }),
    ),
    ['npm:pi-markdown-preview'],
  )
  assert.deepEqual(
    findMissingDefaultPiPackages(
      JSON.stringify({
        packages: [
          'npm:pi-markdown-preview',
          'npm:pi-web-access',
          'npm:@juicesharp/rpiv-ask-user-question',
        ],
      }),
    ),
    [],
  )

  const commands = []
  const fakeSsh = {
    isConnected: () => true,
    resolveRemotePath: async () => '/usr/local/bin:/usr/bin',
    resolveRemoteHome: async () => '/home/dev',
    execCommand: async (_hostId, cmd) => {
      commands.push(cmd)
      if (cmd.includes('cat ~/.pi/agent/settings.json')) {
        return {
          code: 0,
          stdout: JSON.stringify({ packages: ['npm:pi-web-access'] }),
          stderr: '',
        }
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  }

  class SpecPiAdapter extends PiAdapter {
    spec(input) {
      return this.buildSpawnSpec(input)
    }
  }

  const adapter = new SpecPiAdapter(fakeSsh)
  try {
    const input = {
      sessionKey: 'remote:dev',
      host: { id: 'ssh-1', name: 'Remote', kind: 'remote', status: 'connected' },
      botId: 'dev',
      cwd: '/srv/app',
      promptText: 'hi',
    }
    await adapter.spec(input)
    // Second spawn on same host should reuse memoized ensureDefaultPackages without re-running pi install
    await adapter.spec(input)

    const installCmds = commands.filter((c) => c.includes('pi install'))
    assert.equal(installCmds.length, 2)
    assert.ok(installCmds[0].includes('npm:pi-markdown-preview'))
    assert.ok(installCmds[1].includes('npm:@juicesharp/rpiv-ask-user-question'))
  } finally {
    await adapter.disposeAll()
  }
})

test('ClaudeCodeAdapter integrates --permission-prompt-tool=stdio, approvals, AskUserQuestion, and cancel', async () => {
  const adapter = new TestClaudeAdapter()
  const { session, written, events } = makeMockSession()
  try {
    assert.equal(adapter.getCapabilities().toolApproval, true)

    const spec = await adapter.spec({
      sessionKey: 'remote:dev',
      host: { id: 'r1', name: 'R', kind: 'remote', status: 'connected' },
      botId: 'dev',
      cwd: '/srv/app',
      promptText: 'hi',
      toolPolicy: { mode: 'ask', allowTools: [], denyTools: [] },
    })
    assert.ok(spec.args.includes('--permission-prompt-tool=stdio'))
    assert.ok(spec.args.includes('--permission-mode') && spec.args.includes('default'))

    // 1. Tool approval with suggestions -> allowForSession
    adapter.feed(session, {
      type: 'control_request',
      request_id: 'req-bash',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'Bash',
        tool_use_id: 'tu-1',
        input: { command: 'npm test' },
        decision_reason: 'Run shell command',
        permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash' }] }],
      },
    })
    assert.equal(events.at(-1).type, 'interaction_request')
    assert.equal(events.at(-1).kind, 'approval')
    assert.deepEqual(events.at(-1).options.map((o) => o.id), ['deny', 'allowForSession', 'allow'])

    await adapter.reply(session, { requestId: 'req-bash', optionId: 'allowForSession' })
    assert.deepEqual(written.at(-1), {
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: 'req-bash',
        response: {
          behavior: 'allow',
          updatedInput: { command: 'npm test' },
          toolUseID: 'tu-1',
          updatedPermissions: [{ type: 'addRules', rules: [{ toolName: 'Bash' }], destination: 'session' }],
        },
      },
    })

    // 2. AskUserQuestion -> multi-question single + multi-select
    adapter.feed(session, {
      type: 'control_request',
      request_id: 'req-ask',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'AskUserQuestion',
        tool_use_id: 'tu-2',
        input: {
          questions: [
            {
              header: '框架',
              question: '选哪个框架？',
              multiSelect: false,
              options: [
                { label: 'React', description: '现有技术栈' },
                { label: 'Vue' },
              ],
            },
            {
              header: '功能',
              question: '启用哪些模块？',
              multiSelect: true,
              options: [{ label: 'Auth' }, { label: 'Logs' }],
            },
          ],
        },
      },
    })
    assert.equal(events.at(-1).kind, 'question')
    assert.equal(events.at(-1).questions.length, 2)

    await adapter.reply(session, {
      requestId: 'req-ask',
      answers: [
        { questionId: 'q1', optionIds: ['choice-1'] },
        { questionId: 'q2', optionIds: ['choice-1'], other: 'Metrics' },
      ],
    })
    assert.deepEqual(written.at(-1).response.response, {
      behavior: 'allow',
      updatedInput: {
        questions: [
          {
            header: '框架',
            question: '选哪个框架？',
            multiSelect: false,
            options: [
              { label: 'React', description: '现有技术栈' },
              { label: 'Vue' },
            ],
          },
          {
            header: '功能',
            question: '启用哪些模块？',
            multiSelect: true,
            options: [{ label: 'Auth' }, { label: 'Logs' }],
          },
        ],
        answers: {
          '选哪个框架？': 'React',
          '启用哪些模块？': ['Auth', 'Metrics'],
        },
      },
      toolUseID: 'tu-2',
    })

    // 3. control_cancel_request cancels pending
    adapter.feed(session, {
      type: 'control_request',
      request_id: 'req-cancel',
      request: { subtype: 'can_use_tool', tool_name: 'Write', tool_use_id: 'tu-3', input: { file_path: 'x.ts' } },
    })
    adapter.feed(session, { type: 'control_cancel_request', request_id: 'req-cancel' })
    assert.deepEqual(events.at(-1), { type: 'interaction_cancelled', runId: 'run-1', requestId: 'req-cancel' })

    // 4. Unsupported elicitation declines immediately
    adapter.feed(session, {
      type: 'control_request',
      request_id: 'req-elicit',
      request: { subtype: 'elicitation' },
    })
    assert.deepEqual(written.at(-1).response.response, { action: 'decline' })
  } finally {
    await adapter.disposeAll()
  }
})

test('AgyAdapter ACP handles request_permission (approval + interaction_*), elicitation/create form, and updates', async () => {
  const adapter = new TestAgyAdapter()
  const { session, written, events } = makeMockSession()
  try {
    assert.equal(adapter.getCapabilities().toolApproval, true)

    // 1. Tool approval with agy.security.warning
    adapter.feed(session, {
      jsonrpc: '2.0',
      id: 101,
      method: 'session/request_permission',
      params: {
        sessionId: 'sess-1',
        toolCall: {
          toolCallId: 'call-1',
          title: 'Run shell command',
          kind: 'execute',
          rawInput: { CommandLine: 'rm -rf build' },
        },
        options: [
          { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
          {
            optionId: 'allow_once',
            name: 'Allow once',
            kind: 'allow_once',
            _meta: { 'agy.security.warning': { message: 'Destructive command detected' } },
          },
          { optionId: 'allow_always', name: 'Always allow', kind: 'allow_always' },
        ],
      },
    })
    assert.equal(events.at(-1).kind, 'approval')
    assert.equal(events.at(-1).description, 'Destructive command detected')
    assert.equal(events.at(-1).command, 'rm -rf build')

    await adapter.reply(session, { requestId: 'acp-101', optionId: 'allow_always' })
    assert.deepEqual(written.at(-1), {
      jsonrpc: '2.0',
      id: 101,
      result: { outcome: { outcome: 'selected', optionId: 'allow_always' } },
    })

    // 2. interaction_* single-choice question over request_permission
    adapter.feed(session, {
      jsonrpc: '2.0',
      id: 102,
      method: 'session/request_permission',
      params: {
        sessionId: 'sess-1',
        toolCall: { toolCallId: 'interaction_step_4', title: '是否继续部署？' },
        options: [
          { optionId: 'yes', name: '继续' },
          { optionId: 'no', name: '暂停' },
        ],
      },
    })
    assert.equal(events.at(-1).kind, 'question')
    await adapter.reply(session, {
      requestId: 'acp-102',
      answers: [{ questionId: 'acp-102', optionIds: ['yes'] }],
    })
    assert.deepEqual(written.at(-1), {
      jsonrpc: '2.0',
      id: 102,
      result: { outcome: { outcome: 'selected', optionId: 'yes' } },
    })

    // 3. elicitation/create form with paired *_other + multi-select
    const formParams = {
      mode: 'form',
      message: 'The agent has 2 questions.',
      requestedSchema: {
        required: ['env'],
        properties: {
          env: {
            type: 'string',
            title: '部署环境',
            default: 'staging',
            oneOf: [
              { const: 'staging', title: '预发环境' },
              { const: 'prod', title: '生产环境' },
              { const: 'other', title: '其他' },
            ],
          },
          env_other: { type: 'string' },
          checks: {
            type: 'array',
            title: '发布前检查',
            items: { enum: ['lint', 'test', 'e2e'] },
          },
        },
      },
    }
    const parsed = parseAcpElicitationForm(formParams)
    assert.equal(parsed.questions.length, 2)
    assert.equal(parsed.questions[0].allowFreeText, true)
    assert.equal(parsed.questions[0].options.length, 2)
    assert.equal(parsed.questions[0].options[0].label, '预发环境 (推荐)')

    adapter.feed(session, {
      jsonrpc: '2.0',
      id: 103,
      method: 'elicitation/create',
      params: formParams,
    })
    assert.equal(events.at(-1).kind, 'question')
    await adapter.reply(session, {
      requestId: 'acp-103',
      answers: [
        { questionId: 'q1', optionIds: [], other: 'qa-cluster' },
        { questionId: 'q2', optionIds: ['o1', 'o2'] },
      ],
    })
    assert.deepEqual(written.at(-1), {
      jsonrpc: '2.0',
      id: 103,
      result: {
        action: 'accept',
        content: {
          env: 'other',
          env_other: 'qa-cluster',
          checks: ['lint', 'test'],
        },
      },
    })

    // 4. session/update streaming & tool lifecycle (replays skipped)
    const beforeUpdates = events.length
    adapter.feed(session, {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess-1',
        _meta: { isReplay: true },
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old' } },
      },
    })
    assert.equal(events.length, beforeUpdates)

    adapter.feed(session, {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess-1',
        update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking...' } },
      },
    })
    adapter.feed(session, {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess-1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello' } },
      },
    })
    adapter.feed(session, {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess-1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tc-1',
          title: 'read_file',
          status: 'in_progress',
          rawInput: { path: 'README.md' },
        },
      },
    })
    adapter.feed(session, {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess-1',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-1',
          title: 'read_file',
          status: 'completed',
          rawOutput: { stdout: 'file body' },
        },
      },
    })

    assert.deepEqual(events.slice(beforeUpdates), [
      { type: 'thinking_delta', runId: 'run-1', delta: 'thinking...' },
      { type: 'text_delta', runId: 'run-1', delta: 'hello' },
      { type: 'tool_start', runId: 'run-1', toolId: 'tc-1', name: 'read_file', target: 'README.md' },
      { type: 'tool_end', runId: 'run-1', toolId: 'tc-1', output: 'file body', ok: true },
    ])
  } finally {
    await adapter.disposeAll()
  }
})

test('GeminiAdapter ACP handles tool approval options (proceed_once/proceed_always/cancel) and elicitation forms', async () => {
  const adapter = new TestGeminiAdapter()
  const { session, written, events } = makeMockSession()
  try {
    assert.equal(adapter.getCapabilities().toolApproval, true)

    const spec = await adapter.spec({
      sessionKey: 'remote:gemini',
      host: { id: 'r1', name: 'R', kind: 'remote', status: 'connected' },
      botId: 'dev',
      cwd: '/srv/app',
      model: 'gemini-2.5-pro',
      promptText: 'hi',
      toolPolicy: { mode: 'allow-read-ask-write', allowTools: [], denyTools: [] },
    })
    assert.deepEqual(spec.args, ['--acp', '--model', 'gemini-2.5-pro', '--approval-mode', 'default'])

    adapter.feed(session, {
      jsonrpc: '2.0',
      id: 201,
      method: 'session/request_permission',
      params: {
        sessionId: 'gem-sess-1',
        toolCall: {
          toolCallId: 'call-exec-1',
          title: 'Run shell command',
          kind: 'execute',
          content: [{ type: 'content', content: { type: 'text', text: 'npm run build' } }],
        },
        options: [
          { optionId: 'proceed_always', name: 'Allow for this session', kind: 'allow_always' },
          { optionId: 'proceed_once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'cancel', name: 'Cancel', kind: 'reject_once' },
        ],
      },
    })
    assert.equal(events.at(-1).type, 'interaction_request')
    assert.equal(events.at(-1).kind, 'approval')
    assert.equal(events.at(-1).command, 'npm run build')
    assert.deepEqual(events.at(-1).options.map((o) => o.id), ['proceed_always', 'proceed_once', 'cancel'])

    await adapter.reply(session, { requestId: 'acp-201', optionId: 'proceed_once' })
    assert.deepEqual(written.at(-1), {
      jsonrpc: '2.0',
      id: 201,
      result: { outcome: { outcome: 'selected', optionId: 'proceed_once' } },
    })

    // Cancelled approval replies with cancelled outcome
    adapter.feed(session, {
      jsonrpc: '2.0',
      id: 202,
      method: 'session/request_permission',
      params: {
        sessionId: 'gem-sess-1',
        toolCall: { toolCallId: 'call-edit-2', title: 'Write file', kind: 'edit' },
        options: [
          { optionId: 'proceed_once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'cancel', name: 'Cancel', kind: 'reject_once' },
        ],
      },
    })
    await adapter.reply(session, { requestId: 'acp-202', cancelled: true })
    assert.deepEqual(written.at(-1), {
      jsonrpc: '2.0',
      id: 202,
      result: { outcome: { outcome: 'cancelled' } },
    })
  } finally {
    await adapter.disposeAll()
  }
})
