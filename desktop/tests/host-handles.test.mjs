import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { extractMentionedHostNames, resolveTargetHosts } from '../src/main/router/host-mention.ts'
import { HostHandleManager, formatHostHandlesPromptHint } from '../src/main/runtime/host-handle-manager.ts'

const sampleHosts = [
  { id: 'local', name: '本机', kind: 'local', status: 'connected' },
  {
    id: 'h-dev',
    name: '开发机',
    kind: 'remote',
    host: '10.0.0.1',
    port: '22',
    username: 'dev',
    authMethod: 'password',
    status: 'connected',
  },
  {
    id: 'h-test',
    name: '测试机',
    kind: 'remote',
    host: '10.0.0.2',
    port: '2222',
    username: 'deploy',
    address: 'deploy@10.0.0.2:2222',
    authMethod: 'password',
    proxyJump: 'jump@10.0.0.9',
    status: 'disconnected',
  },
]

test('extractMentionedHostNames parses inline @主机:名称 markers with deduplication', () => {
  assert.deepEqual(
    extractMentionedHostNames('帮我看下 @主机:测试机 和 @主机：prod-1，再核对 @主机:测试机'),
    ['测试机', 'prod-1'],
  )
  assert.deepEqual(extractMentionedHostNames('普通消息没有主机声明'), [])
})

test('resolveTargetHosts merges chip hostIds and inline mentions while categorizing self/local/remote', () => {
  const resolved = resolveTargetHosts({
    userText: '检查 @主机:测试机 和 @主机:开发机 以及 @主机:本机',
    targetHostIds: ['h-test'],
    execHost: sampleHosts[1],
    hosts: sampleHosts,
  })
  assert.deepEqual(resolved.remoteTargets.map((h) => h.id), ['h-test'])
  assert.deepEqual(resolved.selfTargets.map((h) => h.id), ['h-dev'])
  assert.deepEqual(resolved.unreachableLocalTargets.map((h) => h.id), ['local'])
})

test('HostHandleManager provisions turn-scoped wrappers without leaking secrets and cleans up on turn end', async () => {
  const secretPwd = 'S3cr3t!Pass#999'
  const fakeRegistry = { getDecryptedCredentials: () => ({ password: secretPwd }) }
  const mgr = new HostHandleManager(fakeRegistry, {})

  const prov = await mgr.provisionTurnHandles({
    execHost: sampleHosts[0],
    turnId: 'msg-test-001',
    targets: [sampleHosts[2]],
  })

  try {
    assert.equal(prov.handles.length, 1)
    const handle = prov.handles[0]
    assert.ok(fs.existsSync(handle.sshCmd), 'ssh wrapper should exist')
    assert.ok(fs.existsSync(handle.scpCmd), 'scp wrapper should exist')
    assert.ok(handle.sudoCmd && fs.existsSync(handle.sudoCmd), 'sudo wrapper should exist for non-root password host')

    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(prov.baseDir).mode & 0o777, 0o700)
      assert.equal(fs.statSync(handle.sshCmd).mode & 0o777, 0o700)
      assert.equal(fs.statSync(handle.scpCmd).mode & 0o777, 0o700)
      assert.equal(fs.statSync(handle.sudoCmd).mode & 0o777, 0o700)
      const secretFile = fs.readdirSync(prov.baseDir).find((f) => f.startsWith('secret-'))
      assert.ok(secretFile, 'secret file should exist')
      assert.equal(fs.statSync(path.join(prov.baseDir, secretFile)).mode & 0o777, 0o600)

      // Syntax check generated POSIX shell scripts
      execFileSync('sh', ['-n', handle.sshCmd])
      execFileSync('sh', ['-n', handle.scpCmd])
      execFileSync('sh', ['-n', handle.sudoCmd])
      const sudoContent = fs.readFileSync(handle.sudoCmd, 'utf8')
      assert.equal(sudoContent.includes(secretPwd), false, 'sudo script must not inline raw password')
      assert.ok(sudoContent.includes("sudo -S -p '' sh -c"))
    }

    const hint = formatHostHandlesPromptHint({ handles: prov.handles })
    assert.equal(hint.includes(secretPwd), false, 'prompt hint must never include raw password')
    assert.ok(hint.includes(handle.sshCmd))
    assert.ok(hint.includes(handle.sudoCmd))
    assert.ok(hint.includes(handle.scpCmd))
    assert.ok(hint.includes('跳板机 jump@10.0.0.9'))
  } finally {
    await prov.cleanup()
  }

  assert.equal(fs.existsSync(prov.baseDir), false, 'temporary handle dir must be removed after cleanup')

  // Root password host should not generate redundant sudo wrapper
  const rootProv = await mgr.provisionTurnHandles({
    execHost: sampleHosts[0],
    turnId: 'msg-test-root',
    targets: [{ ...sampleHosts[2], id: 'h-root', username: 'root' }],
  })
  try {
    assert.equal(rootProv.handles[0].sudoCmd, undefined)
  } finally {
    await rootProv.cleanup()
  }
})
