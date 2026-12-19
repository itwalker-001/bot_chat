import type { InteractionOption, InteractionQuestion, SessionContextUsage, ThinkingLevel } from './types'

export interface AdapterCapabilities {
  streaming: boolean
  sessionResume: boolean
  terminalAttach: boolean
  customModelId: boolean
  toolApproval: boolean
  hotModelSwitch: boolean
}

export interface AdapterHealth {
  available: boolean
  version?: string
  binaryPath?: string
  reason?: string
}

export interface ModelOption {
  /** Format: `${provider}:${modelId}` so providers and model IDs containing `/` stay unambiguous */
  id: string
  provider: string
  modelId: string
  label: string
  reasoning?: boolean
  isDefault?: boolean
  /** Supported thinking/effort levels for this base model (e.g. ['low', 'medium', 'high', 'xhigh']) */
  supportedEfforts?: ThinkingLevel[]
  /** Maps a thinking level to a concrete CLI model ID when the adapter encodes effort in the model ID (e.g. agy) */
  effortModelMap?: Partial<Record<ThinkingLevel, string>>
}

export type AgentEvent =
  | { type: 'session_ready'; externalSessionId: string }
  | { type: 'turn_start'; runId: string }
  | { type: 'remote_agent_proxy_applied'; runId: string; url: string }
  | { type: 'text_delta'; runId: string; delta: string }
  | { type: 'thinking_delta'; runId: string; delta: string }
  | { type: 'tool_start'; runId: string; toolId: string; name: string; target: string }
  | { type: 'tool_update'; runId: string; toolId: string; output: string }
  | { type: 'tool_end'; runId: string; toolId: string; output: string; ok: boolean; status?: 'done' | 'error' | 'notice' }
  | {
      type: 'interaction_request'
      runId: string
      requestId: string
      kind: 'approval' | 'question' | 'confirm' | 'select' | 'input'
      title: string
      detail?: string
      description?: string
      command?: string
      cwd?: string
      risk?: 'medium' | 'high'
      options?: Array<InteractionOption | string>
      questions?: InteractionQuestion[]
    }
  | {
      type: 'interaction_cancelled'
      runId: string
      requestId: string
      reason?: string
    }
  | { type: 'status_notice'; runId?: string; text: string }
  | { type: 'context_usage'; runId?: string; usage: SessionContextUsage }
  | { type: 'turn_end'; runId: string; aborted?: boolean; finalText?: string; failed?: boolean }
  | { type: 'error'; runId?: string; message: string }

export interface ScopedAgentEvent {
  hostId: string
  conversationId: string
  tabId?: string
  botId: string
  messageId: string
  sessionKey: string
  event: AgentEvent
}
