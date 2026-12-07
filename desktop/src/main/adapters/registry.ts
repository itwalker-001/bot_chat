import type { EngineId } from '../../shared/types'
import type { SshPool } from '../runtime/ssh-pool'
// import { AgyAdapter } from './agy-adapter'
import type { BaseAgentAdapter } from './base-adapter'
import { ClaudeCodeAdapter } from './claude-adapter'
import { CodexAdapter } from './codex-adapter'
import { GeminiAdapter } from './gemini-adapter'
import { PiAdapter } from './pi-adapter'

export class AdapterRegistry {
  private readonly adapters = new Map<EngineId, BaseAgentAdapter>()

  constructor(sshPool?: SshPool) {
    this.register(new PiAdapter(sshPool))
    // Temporarily disabled: restore the import and registration to re-enable agy.
    // this.register(new AgyAdapter(sshPool))
    this.register(new ClaudeCodeAdapter(sshPool))
    this.register(new CodexAdapter(sshPool))
    this.register(new GeminiAdapter(sshPool))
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
      throw new Error(`适配器「${engineId}」尚未启用，当前支持 Pi、Claude Code、Codex CLI 与 Gemini CLI`)
    }
    return adapter
  }

  async disposeHost(hostId: string): Promise<void> {
    await Promise.all(Array.from(this.adapters.values()).map((a) => a.disposeHostSessions(hostId)))
  }

  async disposeBot(hostId: string, botId: string): Promise<void> {
    await Promise.all(Array.from(this.adapters.values()).map((a) => a.disposeBotSessions(hostId, botId)))
  }

  async disposeAll(): Promise<void> {
    await Promise.all(Array.from(this.adapters.values()).map((a) => a.disposeAll()))
  }
}
