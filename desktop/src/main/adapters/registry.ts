import type { EngineId } from '../../shared/types'
import type { SshPool } from '../runtime/ssh-pool'
import type { CliRelayStore } from '../storage/cli-relay-store'
import { AgyAdapter } from './agy-adapter'
import type { BaseAgentAdapter } from './base-adapter'
import { ClaudeCodeAdapter } from './claude-adapter'
import { CodexAppServerAdapter } from './codex-app-server-adapter'
import { GeminiAdapter } from './gemini-adapter'
import { PiAdapter } from './pi-adapter'

export class AdapterRegistry {
  private readonly adapters = new Map<EngineId, BaseAgentAdapter>()

  constructor(sshPool?: SshPool, cliRelayStore?: CliRelayStore) {
    this.register(new PiAdapter(sshPool))
    this.register(new AgyAdapter(sshPool, cliRelayStore))
    this.register(new ClaudeCodeAdapter(sshPool, cliRelayStore))
    this.register(new CodexAppServerAdapter(sshPool, cliRelayStore))
    this.register(new GeminiAdapter(sshPool, cliRelayStore))
  }

  register(adapter: BaseAgentAdapter): void {
    this.adapters.set(adapter.id, adapter)
  }

  get(engineId: EngineId): BaseAgentAdapter | undefined {
    return this.adapters.get(engineId)
  }

  require(engineId: EngineId): BaseAgentAdapter {
    const adapter = this.adapters.get(engineId)
    if (!adapter) {
      throw new Error(`适配器「${engineId}」尚未启用，当前支持 Pi、Antigravity、Claude Code、Codex CLI 与 Gemini CLI`)
    }
    return adapter
  }

  async disposeHost(hostId: string): Promise<void> {
    await Promise.all(Array.from(this.adapters.values()).map((a) => a.disposeHostSessions(hostId)))
  }

  async disposeHostEngine(hostId: string, engineId: EngineId): Promise<void> {
    const adapter = this.adapters.get(engineId)
    if (adapter) {
      await adapter.disposeHostSessions(hostId)
    }
  }

  async disposeBot(hostId: string, botId: string): Promise<void> {
    await Promise.all(Array.from(this.adapters.values()).map((a) => a.disposeBotSessions(hostId, botId)))
  }

  async disposeAll(): Promise<void> {
    await Promise.all(Array.from(this.adapters.values()).map((a) => a.disposeAll()))
  }
}
