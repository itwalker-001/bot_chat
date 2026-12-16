const TRANSIENT_SSH_ERROR_RE =
  /channel open failure: open failed|\b(?:ECONNRESET|ETIMEDOUT|EPIPE)\b|not connected|connection (?:lost|closed|reset)|SSH\s*命令超时|timed out|远程主机未连接/i

const CHANNEL_OPEN_FAILURE_RE = /channel open failure: open failed/i
const FAST_RETRYABLE_SSH_ERROR_RE =
  /\b(?:ECONNRESET|EPIPE)\b|not connected|connection (?:lost|closed|reset)/i

const AUTH_SSH_ERROR_RE =
  /authentication failed|all configured authentication methods failed/i

const IPC_ERROR_PREFIX_RE = /^Error invoking remote method .*?: Error: /

export const REMOTE_READ_RETRY_DELAYS_MS = [300, 800]
export const CHANNEL_OPEN_RENDERER_RETRY_DELAYS_MS = [350]

export function isTransientRemoteError(hostId: string, message: string): boolean {
  return hostId !== 'local' && TRANSIENT_SSH_ERROR_RE.test(message)
}

export function isRemoteAuthError(hostId: string, message: string): boolean {
  return hostId !== 'local' && AUTH_SSH_ERROR_RE.test(message)
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError'
}

export function stripIpcErrorPrefix(message: string): string {
  return message.replace(IPC_ERROR_PREFIX_RE, '')
}

function createAbortError(): Error {
  const err = new Error('Aborted')
  err.name = 'AbortError'
  return err
}

function getRetryDelays(hostId: string, message: string, customDelays?: number[]): number[] {
  if (hostId === 'local') return []
  // SshPool already retries channel-open failures internally; allow at most one renderer retry to avoid 3x3 storms.
  if (CHANNEL_OPEN_FAILURE_RE.test(message)) {
    return customDelays ? customDelays.slice(0, 1) : CHANNEL_OPEN_RENDERER_RETRY_DELAYS_MS
  }
  // Do not re-fire 15s command/handshake timeouts 3 times in a row; fail fast and preserve cached UI state.
  if (FAST_RETRYABLE_SSH_ERROR_RE.test(message)) {
    return customDelays ?? REMOTE_READ_RETRY_DELAYS_MS
  }
  return []
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(createAbortError())
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(createAbortError())
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function formatRemoteReadError(
  hostId: string,
  err: unknown,
  opts: { hasCache: boolean; fallbackPrefix?: string; fallbackMessage?: string },
): { transient: boolean; message: string } {
  const raw = err instanceof Error ? err.message : String(err)
  const transient = isTransientRemoteError(hostId, raw)
  if (transient) {
    return {
      transient: true,
      message: opts.hasCache
        ? '暂时无法更新，显示上次结果，请刷新重试'
        : '远程连接暂时不可用，请刷新重试',
    }
  }
  if (isRemoteAuthError(hostId, raw)) {
    return { transient: false, message: '远程认证失败，请检查主机配置' }
  }
  const clean = stripIpcErrorPrefix(raw).trim()
  if (!clean && opts.fallbackMessage) {
    return { transient: false, message: opts.fallbackMessage }
  }
  return {
    transient: false,
    message: opts.fallbackPrefix ? `${opts.fallbackPrefix}${clean}` : clean || opts.fallbackMessage || '操作失败',
  }
}

/** Retry idempotent remote read queries on fast transient SSH failures with jittered backoff and AbortSignal support. */
export async function retryRemoteRead<T>(
  hostId: string,
  label: string,
  task: () => Promise<T>,
  opts?: { delays?: number[]; signal?: AbortSignal },
): Promise<T> {
  const started = Date.now()
  for (let attempt = 0; ; attempt++) {
    if (opts?.signal?.aborted) throw createAbortError()
    try {
      const result = await task()
      if (attempt) console.info(`${label} recovered`, hostId, attempt, Date.now() - started)
      return result
    } catch (err) {
      if (isAbortError(err) || opts?.signal?.aborted) throw createAbortError()
      const message = err instanceof Error ? err.message : String(err)
      const delays = getRetryDelays(hostId, message, opts?.delays)
      console.warn(`${label} failed`, hostId, attempt + 1, Date.now() - started, err)
      if (attempt < delays.length) {
        await sleepWithAbort(delays[attempt] + Math.random() * 100, opts?.signal)
        continue
      }
      throw err
    }
  }
}
