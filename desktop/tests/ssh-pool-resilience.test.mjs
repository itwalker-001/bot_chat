import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')

function loadBundle(relPath, mocks = {}) {
  const { outputFiles } = buildSync({
    entryPoints: [fileURLToPath(new URL(relPath, import.meta.url))],
    alias: { '@shared': fileURLToPath(new URL('../src/shared', import.meta.url)) },
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'cjs',
    write: false,
  })
  const mod = { exports: {} }
  const customRequire = (id) => (Object.prototype.hasOwnProperty.call(mocks, id) ? mocks[id] : require(id))
  new Function('module', 'exports', 'require', outputFiles[0].text)(mod, mod.exports, customRequire)
  return mod.exports
}

const { SshPool } = loadBundle('../src/main/runtime/ssh-pool.ts')
const { formatRemoteReadError, retryRemoteRead } = loadBundle('../src/renderer/store/ssh-retry.ts')

function makeFakeStream() {
  const stream = new EventEmitter()
  stream.stderr = new EventEmitter()
  stream.stderr.setEncoding = () => {}
  stream.setEncoding = () => {}
  stream.closed = false
  stream.destroyed = false
  stream.close = () => { stream.closed = true }
  stream.destroy = () => { stream.destroyed = true }
  return stream
}

function makePoolWithClient(hostId, fakeClient) {
  const pool = new SshPool({ setStatus() {}, getHost() { return undefined } }, () => {})
  pool.connections.set(hostId, { client: fakeClient })
  return pool
}

test('SshPool.execCommand limits concurrent channels per host to at most 4', async () => {
  let active = 0
  let maxActive = 0
  const pending = []
  const fakeClient = {
    exec(_cmd, cb) {
      active += 1
      maxActive = Math.max(maxActive, active)
      const stream = makeFakeStream()
      cb(null, stream)
      pending.push(() => {
        active -= 1
        stream.emit('data', 'ok')
        stream.emit('close', 0)
      })
    },
  }
  const pool = makePoolWithClient('host-1', fakeClient)
  const jobs = Array.from({ length: 10 }, (_, i) => pool.execCommand('host-1', `echo ${i}`, 5000))

  // Drain waves of active commands until all 10 complete.
  let completed = 0
  while (completed < 10) {
    await new Promise((resolve) => setImmediate(resolve))
    while (pending.length > 0) {
      const finish = pending.shift()
      finish()
      completed += 1
    }
  }

  const results = await Promise.all(jobs)
  assert.equal(results.length, 10)
  assert.equal(maxActive, 4)
  assert.equal(pool.execSemaphores.size, 0)
})

test('SshPool.execCommand retries transient channel open failure and succeeds', async () => {
  const previousSetTimeout = globalThis.setTimeout
  const recordedDelays = []
  globalThis.setTimeout = (cb, ms, ...args) => {
    if (ms < 5000) {
      recordedDelays.push(ms)
      return previousSetTimeout(cb, 0, ...args)
    }
    return previousSetTimeout(cb, ms, ...args)
  }
  try {
    let attempts = 0
    const fakeClient = {
      exec(_cmd, cb) {
        attempts += 1
        if (attempts <= 2) {
          cb(new Error('(SSH) Channel open failure: open failed'))
          return
        }
        const stream = makeFakeStream()
        cb(null, stream)
        stream.emit('data', 'recovered')
        stream.emit('close', 0)
      },
    }
    const pool = makePoolWithClient('host-1', fakeClient)
    const res = await pool.execCommand('host-1', 'git status', 10_000)
    assert.deepEqual(res, { stdout: 'recovered', stderr: '', code: 0 })
    assert.equal(attempts, 3)
    assert.equal(recordedDelays.length, 2)
    assert.ok(recordedDelays[0] >= 150 && recordedDelays[0] <= 230)
    assert.ok(recordedDelays[1] >= 400 && recordedDelays[1] <= 480)
  } finally {
    globalThis.setTimeout = previousSetTimeout
  }
})

test('SshPool.execCommand closes and destroys stream when command times out', async () => {
  let leakedStream
  const fakeClient = Object.assign(new EventEmitter(), {
    exec(_cmd, cb) {
      leakedStream = makeFakeStream()
      cb(null, leakedStream)
      // Never emits close -> forces timeout
    },
  })
  const pool = makePoolWithClient('host-1', fakeClient)
  await assert.rejects(() => pool.execCommand('host-1', 'sleep 60', 25), /SSH 命令超时/)
  assert.equal(leakedStream.closed, true)
  assert.equal(leakedStream.destroyed, true)
  assert.equal(pool.execSemaphores.size, 0)
})

test('SshPool.execCommand times out queued waiters without waiting for slow active commands', async () => {
  const streams = []
  const fakeClient = Object.assign(new EventEmitter(), {
    exec(_cmd, cb) {
      const stream = makeFakeStream()
      streams.push(stream)
      cb(null, stream)
    },
  })
  const pool = makePoolWithClient('host-1', fakeClient)
  const slowJobs = Array.from({ length: 4 }, (_, i) => pool.execCommand('host-1', `slow ${i}`, 5000))
  await new Promise((resolve) => setImmediate(resolve))

  const started = Date.now()
  await assert.rejects(() => pool.execCommand('host-1', 'fast-check', 30), /SSH 命令超时/)
  assert.ok(Date.now() - started < 500)
  assert.equal(pool.execSemaphores.get('host-1')?.waiters.length, 0)

  for (const stream of streams) stream.emit('close', 0)
  await Promise.all(slowJobs)
  assert.equal(pool.execSemaphores.size, 0)
})

test('SshPool.execCommand never retries post-start stream errors even if message mentions channel open failure', async () => {
  let attempts = 0
  const fakeClient = Object.assign(new EventEmitter(), {
    exec(_cmd, cb) {
      attempts += 1
      const stream = makeFakeStream()
      cb(null, stream)
      stream.emit('error', new Error('channel open failure after command started'))
    },
  })
  const pool = makePoolWithClient('host-1', fakeClient)
  await assert.rejects(() => pool.execCommand('host-1', 'rm -rf /tmp/x', 5000), /channel open failure/)
  assert.equal(attempts, 1)
})

test('SshPool.execCommand fails fast when SSH client closes mid-exec', async () => {
  let streamRef
  const fakeClient = Object.assign(new EventEmitter(), {
    exec(_cmd, cb) {
      streamRef = makeFakeStream()
      cb(null, streamRef)
      setTimeout(() => fakeClient.emit('close'), 15)
    },
  })
  const pool = makePoolWithClient('host-1', fakeClient)
  const started = Date.now()
  await assert.rejects(() => pool.execCommand('host-1', 'git status', 5000), /SSH connection closed/)
  assert.ok(Date.now() - started < 500)
  assert.equal(streamRef.closed, true)
  assert.equal(pool.execSemaphores.size, 0)
})

test('formatRemoteReadError classifies transient, auth, and strips Electron IPC prefix', () => {
  assert.deepEqual(
    formatRemoteReadError('host-1', new Error("Error invoking remote method 'git:inspect': Error: (SSH) Channel open failure: open failed"), {
      hasCache: true,
      fallbackMessage: '读取失败',
    }),
    { transient: true, message: '暂时无法更新，显示上次结果，请刷新重试' },
  )
  assert.deepEqual(
    formatRemoteReadError('host-1', new Error('SSH 命令超时: git worktree list'), {
      hasCache: false,
      fallbackMessage: '读取失败',
    }),
    { transient: true, message: '远程连接暂时不可用，请刷新重试' },
  )
  assert.deepEqual(
    formatRemoteReadError('host-1', new Error('远程主机未连接'), {
      hasCache: true,
      fallbackMessage: '读取失败',
    }),
    { transient: true, message: '暂时无法更新，显示上次结果，请刷新重试' },
  )
  assert.deepEqual(
    formatRemoteReadError('host-1', new Error('All configured authentication methods failed'), {
      hasCache: true,
      fallbackMessage: '读取失败',
    }),
    { transient: false, message: '远程认证失败，请检查主机配置' },
  )
  assert.deepEqual(
    formatRemoteReadError('host-1', new Error("Error invoking remote method 'git:inspect': Error: permission denied"), {
      hasCache: true,
      fallbackMessage: '读取失败',
    }),
    { transient: false, message: 'permission denied' },
  )
})

test('retryRemoteRead honors AbortSignal, caps channel-open retries, and skips long timeouts', async () => {
  let localCalls = 0
  await assert.rejects(
    () => retryRemoteRead('local', 'git:inspect', async () => {
      localCalls += 1
      throw new Error('ECONNRESET')
    }, { delays: [1, 2] }),
    /ECONNRESET/,
  )
  assert.equal(localCalls, 1)

  let timeoutCalls = 0
  await assert.rejects(
    () => retryRemoteRead('host-1', 'git:inspect', async () => {
      timeoutCalls += 1
      throw new Error('SSH 命令超时: git inspect')
    }, { delays: [1, 2] }),
    /SSH 命令超时/,
  )
  assert.equal(timeoutCalls, 1)

  let channelCalls = 0
  await assert.rejects(
    () => retryRemoteRead('host-1', 'git:inspect', async () => {
      channelCalls += 1
      throw new Error('Channel open failure: open failed')
    }, { delays: [1, 2] }),
    /Channel open failure/,
  )
  assert.equal(channelCalls, 2)

  const controller = new AbortController()
  let abortCalls = 0
  await assert.rejects(
    () => retryRemoteRead('host-1', 'git:inspect', async () => {
      abortCalls += 1
      setTimeout(() => controller.abort(), 10)
      throw new Error('ECONNRESET')
    }, { delays: [5000], signal: controller.signal }),
    (err) => err instanceof Error && err.name === 'AbortError',
  )
  assert.equal(abortCalls, 1)
})
