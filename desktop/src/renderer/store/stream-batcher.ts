export interface PendingTextDelta {
  messageId: string
  delta: string
  sessionKey: string
  conversationId: string
  tabId?: string
  botId: string
}

export interface PendingToolUpdate {
  messageId: string
  toolId: string
  output: string
}

export interface StreamBatchPayload {
  textDeltas: PendingTextDelta[]
  toolUpdates: PendingToolUpdate[]
}

export interface StreamBatcherOptions {
  onFlush: (payload: StreamBatchPayload) => void
  schedule?: (cb: () => void) => () => void
}

function defaultSchedule(cb: () => void): () => void {
  if (typeof globalThis.requestAnimationFrame === 'function') {
    const id = globalThis.requestAnimationFrame(cb)
    return () => globalThis.cancelAnimationFrame(id)
  }
  const timer = setTimeout(cb, 33)
  return () => clearTimeout(timer)
}

/**
 * Coalesces high-frequency streaming `text_delta` and `tool_update` events
 * into a single store update per animation frame (~16-33ms).
 */
export class StreamDeltaBatcher {
  private pendingText = new Map<string, PendingTextDelta>()
  private pendingTools = new Map<string, Map<string, string>>()
  private cancelScheduled: (() => void) | null = null
  private readonly onFlush: (payload: StreamBatchPayload) => void
  private readonly scheduleFn: (cb: () => void) => () => void

  constructor(options: StreamBatcherOptions) {
    this.onFlush = options.onFlush
    this.scheduleFn = options.schedule ?? defaultSchedule
  }

  enqueueTextDelta(entry: PendingTextDelta): void {
    const existing = this.pendingText.get(entry.messageId)
    if (existing) {
      existing.delta += entry.delta
      existing.sessionKey = entry.sessionKey
      existing.conversationId = entry.conversationId
      existing.tabId = entry.tabId
      existing.botId = entry.botId
    } else {
      this.pendingText.set(entry.messageId, { ...entry })
    }
    this.ensureScheduled()
  }

  enqueueToolUpdate(entry: PendingToolUpdate): void {
    let toolMap = this.pendingTools.get(entry.messageId)
    if (!toolMap) {
      toolMap = new Map()
      this.pendingTools.set(entry.messageId, toolMap)
    }
    toolMap.set(entry.toolId, entry.output)
    this.ensureScheduled()
  }

  hasPending(): boolean {
    return this.pendingText.size > 0 || this.pendingTools.size > 0
  }

  flush(): void {
    if (this.cancelScheduled) {
      this.cancelScheduled()
      this.cancelScheduled = null
    }
    if (!this.hasPending()) return
    const textDeltas = Array.from(this.pendingText.values())
    const toolUpdates: PendingToolUpdate[] = []
    for (const [messageId, toolMap] of this.pendingTools.entries()) {
      for (const [toolId, output] of toolMap.entries()) {
        toolUpdates.push({ messageId, toolId, output })
      }
    }
    this.pendingText.clear()
    this.pendingTools.clear()
    this.onFlush({ textDeltas, toolUpdates })
  }

  clear(): void {
    if (this.cancelScheduled) {
      this.cancelScheduled()
      this.cancelScheduled = null
    }
    this.pendingText.clear()
    this.pendingTools.clear()
  }

  private ensureScheduled(): void {
    if (this.cancelScheduled) return
    this.cancelScheduled = this.scheduleFn(() => {
      this.cancelScheduled = null
      this.flush()
    })
  }
}
