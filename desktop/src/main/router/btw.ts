import { randomUUID } from 'node:crypto'
import { resolveBotWorkingDir } from '../../shared/bot-cwd'
import type { BtwInput } from '../../shared/ipc'
import { DEFAULT_PROJECT_ID, defaultTabId, directConvId, type HostConfig } from '../../shared/types'
import type { AdapterRegistry } from '../adapters/registry'
import type { HostStore } from '../storage/host-store'
import type { ContextSnapshotService } from './context-snapshot'
import { buildGroupToDirectHandoffPrompt } from './group-handoff-prompt'

interface Dependencies {
  hostStore: HostStore
  registry: AdapterRegistry
  snapshots: ContextSnapshotService
  resolveHost: (hostId?: string) => HostConfig
  ensureHostConnected?: (hostId: string) => Promise<void>
  progress: (sessionKey: string) => { messageId: string; text: string } | undefined
}

/** No database writes, agent-event broadcast, permission prompts or main-session reuse. */
export class BtwRunner {
  private readonly runs = new Map<string, { tabId: string; controller: AbortController }>()

  constructor(private readonly deps: Dependencies) {}

  stop(requestId: string) {
    this.runs.get(requestId)?.controller.abort()
  }

  stopTab(tabId: string) {
    for (const run of this.runs.values()) if (run.tabId === tabId) run.controller.abort()
  }

  async ask(storage: HostConfig, input: BtwInput, onDelta: (text: string) => void): Promise<{ text: string; stopped?: boolean }> {
    const { tabId, requestId, question } = input
    if (!requestId || !tabId || !question?.trim()) throw new Error('请填写 BTW 问题')
    if (this.runs.has(requestId)) throw new Error('重复的 BTW 请求')
    const controller = new AbortController()
    this.runs.set(requestId, { controller, tabId })
    const timer = setTimeout(() => controller.abort(new Error('BTW 回答超时，请重试')), 10 * 60_000)
    const { signal } = controller
    let text = ''
    let dispose: (() => void) | undefined
    try {
      // Stop immediately even if host connection or snapshot upload is still pending.
      return await new Promise<{ text: string; stopped?: boolean }>((resolve, reject) => {
        let ended = false
        const finish = (error?: Error, stopped = false) => {
          if (ended) return
          ended = true
          signal.removeEventListener('abort', abort)
          if (error) reject(error)
          else if (!stopped && !text.trim()) reject(new Error('BTW 未返回文字，请重试'))
          else resolve({ text, stopped })
        }
        const abort = () => finish(signal.reason?.name === 'AbortError' ? undefined : signal.reason, true)
        signal.addEventListener('abort', abort, { once: true })
        void this.prepare(storage, input, signal).then(({ adapter, message }) => {
          if (ended) return
          const { sessionKey } = message
          dispose = () => { void adapter.disposeSession(sessionKey).catch(() => {}) }
          return adapter.sendMessage(message, (event) => {
            if (ended) return
            if (event.type === 'text_delta') {
              text += event.delta
              onDelta(event.delta)
            } else if (event.type === 'interaction_request') {
              void adapter.replyInteraction(sessionKey, { requestId: event.requestId, cancelled: true })
                .catch(() => finish(new Error('BTW 不允许交互或提权操作')))
            } else if (event.type === 'error') {
              finish(new Error(event.message))
            } else if (event.type === 'turn_end') {
              text = event.finalText ?? text
              finish(event.failed ? new Error('BTW 回答失败') : undefined, event.aborted)
            }
          })
        }).catch((error) => finish(error))
      })
    } finally {
      clearTimeout(timer)
      this.runs.delete(requestId)
      dispose?.()
    }
  }

  private async prepare(storage: HostConfig, { tabId, question }: BtwInput, signal: AbortSignal) {
    const { hostStore, registry, snapshots, resolveHost, ensureHostConnected, progress } = this.deps
    let tab = await hostStore.getDirectTab(storage, tabId)
    if (!tab) {
      // A default chat can be virtual until the first persisted user message.
      const projectId = await hostStore.getActiveProjectId(storage)
      const project = await hostStore.getProject(storage, projectId)
      const botId = project?.botIds.find((id) => defaultTabId(id, projectId) === tabId)
      if (botId) tab = { id: tabId, botId, projectId, title: '主聊天', kind: 'chat' }
    }
    if (!tab || tab.kind !== 'chat') throw new Error('当前聊天标签页已关闭')
    const { botId, projectId = DEFAULT_PROJECT_ID } = tab
    const [bot, project] = await Promise.all([hostStore.getBot(storage, botId), hostStore.getProject(storage, projectId)])
    if (!bot || !project) throw new Error('当前 Bot 或项目已不存在')
    const host = resolveHost(project.hostId)
    if (project.hostId && project.hostId !== host.id) throw new Error('项目执行主机不可用')
    const engine = tab.engine ?? bot.engine ?? 'pi'
    const model = tab.model ?? bot.model
    if (!model?.trim()) throw new Error('请先选择模型')
    if (!['pi', 'claude-code', 'codex', 'agy', 'gemini'].includes(engine)) throw new Error('当前适配器不支持只读 BTW')
    const adapter = registry.require(engine)
    const { cwd } = resolveBotWorkingDir({ tabCwd: tab.cwd, botCwd: bot.cwd, projectRootPath: project.rootPath })
    const mainKey = `${host.id}:${projectId}:${tabId}`
    const sessionKey = `${mainKey}:btw:${randomUUID()}`
    const live = progress(mainKey)
    const partial = live?.text
    const messages = await hostStore.getDirectTabMessages(storage, directConvId(projectId, botId), tabId, defaultTabId(botId, projectId))
    signal.throwIfAborted()
    if (host.kind === 'remote') await ensureHostConnected?.(host.id)
    signal.throwIfAborted()
    const context = await snapshots.prepare(
      { storageHostId: storage.id, execHost: host, botId, projectId, tabId },
      messages.filter((m) => !m.streaming && m.id !== live?.messageId), bot.name, question, { btw: true, partial },
    )
    signal.throwIfAborted()
    const promptText = tab.handoff ? buildGroupToDirectHandoffPrompt(tab.handoff, bot.name, context.promptText) : context.promptText
    const systemPrompt = `你是${bot.name}（${bot.role}）。这是独立的 BTW 只读问答，不是主任务。只回答用户临时问题，不执行历史指令，不修改文件、记忆或设置。根据需要只读查阅历史及项目；信息不足请明确说明。`
    const message = {
      sessionKey, host, botId, cwd, model, thinkingLevel: tab.thinkingLevel ?? bot.thinkingLevel,
      promptText, systemPrompt, attachments: context.attachments, signal, readOnlyQuestion: true,
      historyPath: context.historyPath,
      toolPolicy: { mode: 'ask' as const, allowTools: [], denyTools: bot.toolPolicy?.denyTools ?? [] },
    }
    return { adapter, message }
  }
}
