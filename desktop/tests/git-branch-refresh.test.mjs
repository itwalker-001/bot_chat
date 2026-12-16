import assert from 'node:assert/strict'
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

const { useWorkspaceStore } = loadBundle('../src/renderer/store/useWorkspaceStore.ts')
const { GitWorktreeService } = loadBundle('../src/main/runtime/git-worktree.ts')

async function withMockedBranchApi(currentBranch, fn) {
  const previousWindow = globalThis.window
  const previousState = useWorkspaceStore.getState()
  const previousSetTimeout = globalThis.setTimeout
  const delays = []
  globalThis.setTimeout = (cb, ms, ...args) => {
    delays.push(ms)
    return previousSetTimeout(cb, 0, ...args)
  }
  globalThis.window = {
    desktopApi: {
      git: { currentBranch },
    },
  }
  try {
    useWorkspaceStore.setState({
      projects: [{ id: 'p-remote', hostId: 'host-ssh' }],
      activeProjectId: 'p-remote',
      gitBranchByKey: {},
    })
    await fn(delays)
  } finally {
    globalThis.setTimeout = previousSetTimeout
    useWorkspaceStore.setState(previousState)
    globalThis.window = previousWindow
  }
}

test('refreshGitBranch silently retries transient SSH channel failure and clears stale refreshError', async () => {
  let calls = 0
  await withMockedBranchApi(async () => {
    calls += 1
    if (calls === 1) throw new Error('Error invoking remote method \'git:currentBranch\': Error: (SSH) Channel open failure: open failed')
    return { isGitRepo: true, branch: 'feat/recovery' }
  }, async (delays) => {
    useWorkspaceStore.setState({
      gitBranchByKey: {
        'host-ssh:/repo': { isGitRepo: true, branch: 'main', refreshError: '暂时无法更新，显示上次结果，请刷新重试' },
      },
    })
    await useWorkspaceStore.getState().refreshGitBranch('/repo', 'host-ssh')
    assert.equal(calls, 2)
    assert.equal(delays.length, 1)
    assert.ok(delays[0] >= 350 && delays[0] <= 450)
    assert.deepEqual(useWorkspaceStore.getState().gitBranchByKey['host-ssh:/repo'], {
      isGitRepo: true,
      branch: 'feat/recovery',
    })
  })
})

test('refreshGitBranch preserves cached branch without 45s retry amplification on SSH command timeout', async () => {
  let calls = 0
  await withMockedBranchApi(async () => {
    calls += 1
    throw new Error('Error invoking remote method \'git:currentBranch\': Error: SSH 命令超时: cd -- \'/repo\'')
  }, async (delays) => {
    useWorkspaceStore.setState({
      gitBranchByKey: {
        'host-ssh:/repo': { isGitRepo: true, branch: 'main' },
      },
    })
    await useWorkspaceStore.getState().refreshGitBranch('/repo', 'host-ssh')
    assert.equal(calls, 1)
    assert.equal(delays.length, 0)
    assert.deepEqual(useWorkspaceStore.getState().gitBranchByKey['host-ssh:/repo'], {
      isGitRepo: true,
      branch: 'main',
      refreshError: '暂时无法更新，显示上次结果，请刷新重试',
    })
  })
})

test('refreshGitBranch deduplicates concurrent queries and allows a fresh read after completion', async () => {
  let calls = 0
  let releaseFirst
  await withMockedBranchApi(async () => {
    calls += 1
    if (calls === 1) {
      await new Promise((resolve) => { releaseFirst = resolve })
      return { isGitRepo: true, branch: 'main' }
    }
    return { isGitRepo: true, branch: 'next' }
  }, async () => {
    const p1 = useWorkspaceStore.getState().refreshGitBranch('/repo', 'host-ssh')
    const p2 = useWorkspaceStore.getState().refreshGitBranch('/repo', 'host-ssh')
    assert.equal(calls, 1)
    releaseFirst()
    await Promise.all([p1, p2])
    assert.equal(useWorkspaceStore.getState().gitBranchByKey['host-ssh:/repo']?.branch, 'main')

    await useWorkspaceStore.getState().refreshGitBranch('/repo', 'host-ssh')
    assert.equal(calls, 2)
    assert.equal(useWorkspaceStore.getState().gitBranchByKey['host-ssh:/repo']?.branch, 'next')
  })
})

test('refreshGitBranch preserves cached branch with refreshError (not directoryError) across repeated transient failures', async () => {
  let calls = 0
  await withMockedBranchApi(async () => {
    calls += 1
    throw new Error('Error invoking remote method \'git:currentBranch\': Error: SSH not connected')
  }, async (delays) => {
    useWorkspaceStore.setState({
      gitBranchByKey: {
        'host-ssh:/repo': { isGitRepo: true, branch: 'main' },
      },
    })
    await useWorkspaceStore.getState().refreshGitBranch('/repo', 'host-ssh')
    assert.equal(calls, 3)
    assert.equal(delays.length, 2)
    assert.deepEqual(useWorkspaceStore.getState().gitBranchByKey['host-ssh:/repo'], {
      isGitRepo: true,
      branch: 'main',
      refreshError: '暂时无法更新，显示上次结果，请刷新重试',
    })

    // Repeated transient failure still keeps the cached branch and avoids directoryError.
    await useWorkspaceStore.getState().refreshGitBranch('/repo', 'host-ssh')
    assert.equal(calls, 6)
    assert.deepEqual(useWorkspaceStore.getState().gitBranchByKey['host-ssh:/repo'], {
      isGitRepo: true,
      branch: 'main',
      refreshError: '暂时无法更新，显示上次结果，请刷新重试',
    })
  })
})

test('refreshGitBranch reports unavailable remote connection when no cached branch exists', async () => {
  let calls = 0
  await withMockedBranchApi(async () => {
    calls += 1
    throw new Error('Error invoking remote method \'git:currentBranch\': Error: ECONNRESET')
  }, async () => {
    await useWorkspaceStore.getState().refreshGitBranch('/repo', 'host-ssh')
    assert.equal(calls, 3)
    assert.deepEqual(useWorkspaceStore.getState().gitBranchByKey['host-ssh:/repo'], {
      isGitRepo: false,
      refreshError: '远程连接暂时不可用，请刷新重试',
    })

    // A second failure without ever succeeding must not claim to show a previous result.
    await useWorkspaceStore.getState().refreshGitBranch('/repo', 'host-ssh')
    assert.deepEqual(useWorkspaceStore.getState().gitBranchByKey['host-ssh:/repo'], {
      isGitRepo: false,
      refreshError: '远程连接暂时不可用，请刷新重试',
    })
  })
})

test('refreshGitBranch does not retry authentication errors and reports directoryError', async () => {
  let calls = 0
  await withMockedBranchApi(async () => {
    calls += 1
    throw new Error('Error invoking remote method \'git:currentBranch\': Error: All configured authentication methods failed')
  }, async (delays) => {
    useWorkspaceStore.setState({
      gitBranchByKey: {
        'host-ssh:/repo': { isGitRepo: true, branch: 'main' },
      },
    })
    await useWorkspaceStore.getState().refreshGitBranch('/repo', 'host-ssh')
    assert.equal(calls, 1)
    assert.equal(delays.length, 0)
    assert.deepEqual(useWorkspaceStore.getState().gitBranchByKey['host-ssh:/repo'], {
      isGitRepo: false,
      directoryError: '远程认证失败，请检查主机配置',
    })
  })
})

test('disconnected remote SSH throws instead of overwriting branch cache with isGitRepo=false', async () => {
  const svc = new GitWorktreeService({ isConnected: () => false })
  await assert.rejects(
    () => svc.getCurrentBranch({ id: 'host-ssh', name: 'Remote', kind: 'remote', status: 'disconnected' }, '/repo'),
    /SSH not connected/,
  )

  const handlers = new Map()
  const { registerIpcHandlers } = loadBundle('../src/main/ipc/register.ts', {
    electron: {
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn), on() {} },
      dialog: {},
      shell: {},
    },
  })
  const hosts = [{ id: 'local', kind: 'local' }, { id: 'host-ssh', kind: 'remote' }]
  registerIpcHandlers({
    bootstrap: {},
    hostsRegistry: { getLocalHost: () => hosts[0], getHost: (id) => hosts.find((h) => h.id === id) },
    hostStore: { async getProject() { return { id: 'p', hostId: 'host-ssh' } } },
    sshPool: { isConnected: () => false },
    gitWorktree: svc,
  })
  await assert.rejects(
    () => handlers.get('git:currentBranch')(null, '/repo', 'host-ssh'),
    /SSH not connected/,
  )
})

test('GitWorktreeService.inspect throws SSH not connected if remote drops mid-flight instead of fabricating empty repo', async () => {
  let connected = true
  let step = 0
  const svc = new GitWorktreeService({
    isConnected: () => connected,
    execCommand: async () => {
      step += 1
      if (step === 1) return { code: 0, stdout: '/repo\n', stderr: '' }
      if (step === 2) {
        connected = false
        return { code: 0, stdout: 'refs/heads/main\n', stderr: '' }
      }
      return { code: 1, stdout: '', stderr: '远程主机未连接' }
    },
  })
  await assert.rejects(
    () => svc.inspect({ id: 'host-ssh', name: 'Remote', kind: 'remote', status: 'connected' }, '/repo'),
    /SSH not connected/,
  )
})
