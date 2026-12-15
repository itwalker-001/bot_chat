import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { HostConfig, Message, MessageAttachment } from '../../shared/types'
import type { SshPool } from '../runtime/ssh-pool'
import type { BotFileStore } from '../storage/file-store'
import { buildDirectAdapterHandoffPrompt, selectDirectHandoffWindow, type NormalizedHandoffMessage } from './prompt-assembly'

interface Scope {
  storageHostId: string
  execHost: HostConfig
  botId: string
  projectId: string
  tabId: string
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const scopeKey = (s: Scope) => digest(JSON.stringify([s.storageHostId, s.botId, s.projectId, s.tabId]))
const snapshotName = /^[a-f0-9]{64}\.md$/

function markdown(history: NormalizedHandoffMessage[], remote: boolean, synced: Map<string, MessageAttachment>): string {
  const sections = history.map((m, i) => {
    const files = m.attachments.map((a) => {
      const att = synced.get(a.id || a.path || a.remotePath || '') ?? a
      const file = remote ? att.remotePath : att.path
      return `- 附件：${a.name}${file ? ` → ${file}` : '（未同步）'}`
    })
    return [`## #${i + 1} ${m.senderLabel} · ${m.time}`, m.text, ...files].join('\n\n')
  })
  return `# 主会话历史 · 共 ${history.length} 条（按时间正序，仅供参考）\n\n${sections.join('\n\n---\n\n')}\n`
}

/** Only completed messages go on disk. A live answer is private to the asking turn. */
export class ContextSnapshotService {
  private readonly pending = new Map<string, Promise<string>>()

  constructor(
    private readonly files: BotFileStore,
    private readonly ssh?: Pick<SshPool, 'resolveRemoteHome' | 'publishHistorySnapshot' | 'removeRemoteSubpath' | 'isConnected'>,
    private readonly upload?: (hostId: string, attachments: MessageAttachment[]) => Promise<MessageAttachment[]>,
  ) {}

  async prepare(scope: Scope, history: Message[], botName: string, question: string,
    options: { changedCwd?: string; btw?: boolean; partial?: string } = {}) {
    const window = selectDirectHandoffWindow(history, botName)
    const remote = scope.execHost.kind === 'remote'
    let attachments = window.recentAttachments
    if (remote && attachments.length && this.upload) {
      // A stale attachment must not prevent the text handoff.
      attachments = await this.upload(scope.execHost.id, attachments).catch(() => [])
    }
    const synced = new Map<string, MessageAttachment>()
    for (const a of attachments) synced.set(a.id || a.path || a.remotePath || '', a)
    let historyPath: string | undefined
    if (window.omittedCount) {
      const content = markdown(window.history, remote, synced)
      const name = `${digest(content)}.md`
      const key = `${scope.execHost.id}:${scopeKey(scope)}:${name}`
      let task = this.pending.get(key)
      if (!task) {
        task = this.publish(scope, name, content).finally(() => this.pending.delete(key))
        this.pending.set(key, task)
      }
      // A missing snapshot must not prevent delivering the latest six messages.
      historyPath = await task.catch(() => undefined)
    }
    const promptText = buildDirectAdapterHandoffPrompt(window.selected, window.omittedCount, question, synced, remote,
      { ...options, historyPath })
    return { promptText, attachments, historyPath }
  }

  private async root(scope: Scope): Promise<string> {
    const localBot = this.files.getBotDir(scope.storageHostId, scope.botId)
    if (scope.execHost.kind === 'local') return path.join(localBot, 'history')
    if (!this.ssh) throw new Error('远程历史存储不可用')
    const home = await this.ssh.resolveRemoteHome(scope.execHost.id)
    return path.posix.join(home, '.bot_chat_remote', 'bots', scope.botId, 'history')
  }

  private async publish(scope: Scope, name: string, content: string): Promise<string> {
    const root = await this.root(scope)
    if (scope.execHost.kind === 'remote') {
      const target = path.posix.join(root, scopeKey(scope), name)
      await this.ssh!.publishHistorySnapshot(scope.execHost.id, target, content)
      return target
    }
    const dir = path.join(root, scopeKey(scope))
    const target = path.join(dir, name)
    await fs.mkdir(dir, { recursive: true, mode: 0o700 })
    const existing = await fs.lstat(target).catch(() => undefined)
    if (existing?.isFile()) {
      const now = new Date()
      await fs.utimes(target, now, now).catch(() => {})
      return target
    }
    const tmp = `${target}.${randomUUID()}.tmp`
    try {
      await fs.writeFile(tmp, content, { mode: 0o400, flag: 'wx' })
      await fs.rename(tmp, target)
    } finally {
      await fs.rm(tmp, { force: true }).catch(() => {})
    }
    // Keep concurrent readers' versions; collect stale snapshots lazily.
    void this.prune(dir, name).catch(() => {})
    return target
  }

  private async prune(dir: string, current: string) {
    const cutoff = Date.now() - 7 * 86400_000
    for (const file of await fs.readdir(dir)) {
      if (file === current || !snapshotName.test(file)) continue
      const candidate = path.join(dir, file)
      if ((await fs.stat(candidate)).mtimeMs < cutoff) await fs.unlink(candidate)
    }
  }

  async remove(scope: Scope) {
    const key = scopeKey(scope)
    await Promise.allSettled([...this.pending].filter(([id]) => id.includes(`:${key}:`)).map(([, task]) => task))
    await fs.rm(path.join(this.files.getBotDir(scope.storageHostId, scope.botId), 'history', key), { recursive: true, force: true })
    if (scope.execHost.kind === 'remote' && this.ssh?.isConnected(scope.execHost.id)) {
      await this.ssh.removeRemoteSubpath(scope.execHost.id, await this.root(scope), key)
    }
  }
}
