import type { EngineId } from './types'

export type AdapterErrorCode =
  | 'auth_expired'
  | 'quota_exceeded'
  | 'rate_limited'
  | 'context_overflow'
  | 'network_proxy'
  | 'binary_missing'
  | 'permission_denied'
  | 'timeout'
  | 'process_crashed'
  | 'cancelled'
  | 'unknown'

export type AdapterSuggestedAction =
  | 'retry'
  | 'compact'
  | 'reauth'
  | 'switch_route'
  | 'check_network'
  | 'install_cli'
  | 'view_logs'

export interface ClassifiedAdapterError {
  code: AdapterErrorCode
  label: string
  hint: string
  retryable: boolean
  suggestedAction: AdapterSuggestedAction
}

export interface DiagnosticLogEntry {
  ts: number
  level: 'info' | 'warn' | 'error'
  kind: 'lifecycle' | 'rpc_out' | 'rpc_in' | 'stderr' | 'error'
  summary: string
  detail?: string
}

export interface AdapterSessionDiagnosticSummary {
  sessionKey: string
  engine: EngineId
  hostId: string
  hostKind: 'local' | 'remote'
  botId: string
  cwd: string
  model?: string
  routeKey?: string
  externalSessionId?: string
  phase: 'initializing' | 'ready' | 'disposing' | 'closed'
  busy: boolean
  alive: boolean
  createdAt: number
  lastUsedAt: number
  closedAt?: number
  closeReason?: string
  lastErrorCode?: AdapterErrorCode
  lastErrorLabel?: string
  lastErrorMessage?: string
  logCount: number
}

export interface HostPoolStatus {
  hostId: string
  hostKind: 'local' | 'remote'
  activeCount: number
  busyCount: number
  idleCount: number
  limit: number
}

export interface AdapterDiagnosticsSnapshot {
  generatedAt: number
  hosts: HostPoolStatus[]
  activeSessions: AdapterSessionDiagnosticSummary[]
  recentClosedSessions: AdapterSessionDiagnosticSummary[]
}

export interface AdapterSessionLogsResult {
  session: AdapterSessionDiagnosticSummary | null
  logs: DiagnosticLogEntry[]
}

const ERROR_META: Record<AdapterErrorCode, Omit<ClassifiedAdapterError, 'code'>> = {
  auth_expired: {
    label: '凭据失效',
    hint: '请检查登录状态、API Key 或中转线路配置',
    retryable: false,
    suggestedAction: 'reauth',
  },
  quota_exceeded: {
    label: '额度不足',
    hint: '当前账号或中转余额已用尽，可切换线路/模型后重试',
    retryable: false,
    suggestedAction: 'switch_route',
  },
  rate_limited: {
    label: '触发限流',
    hint: '上游接口繁忙或触发频率限制，稍后重试或切换线路',
    retryable: true,
    suggestedAction: 'retry',
  },
  context_overflow: {
    label: '上下文超限',
    hint: '当前对话上下文已超出模型窗口，建议先压缩上下文再重试',
    retryable: false,
    suggestedAction: 'compact',
  },
  network_proxy: {
    label: '网络 / 代理异常',
    hint: '请检查网络连接、SSH 主机连接状态或代理配置',
    retryable: true,
    suggestedAction: 'check_network',
  },
  binary_missing: {
    label: 'CLI 未就绪',
    hint: '目标主机未找到对应 CLI 可执行文件，请检查安装与 PATH',
    retryable: false,
    suggestedAction: 'install_cli',
  },
  permission_denied: {
    label: '权限受限',
    hint: '目录访问或工具执行被权限策略/系统拦截，请检查路径与工具策略',
    retryable: false,
    suggestedAction: 'view_logs',
  },
  timeout: {
    label: '执行超时',
    hint: '底层 CLI 握手或响应超时，可重试或查看诊断日志定位卡点',
    retryable: true,
    suggestedAction: 'retry',
  },
  process_crashed: {
    label: '进程异常退出',
    hint: '底层 Agent 进程意外退出或连接断开，重新发送会自动重建连接',
    retryable: true,
    suggestedAction: 'retry',
  },
  cancelled: {
    label: '已中断',
    hint: '本次回复已被用户取消或中止',
    retryable: true,
    suggestedAction: 'retry',
  },
  unknown: {
    label: '执行异常',
    hint: '按 Ctrl/Cmd+Shift+L 查看底层协议与 stderr 诊断日志',
    retryable: true,
    suggestedAction: 'view_logs',
  },
}

export function getAdapterErrorMeta(code: AdapterErrorCode): ClassifiedAdapterError {
  return { code, ...ERROR_META[code] }
}

export function classifyAdapterError(
  message: string,
  explicitCode?: AdapterErrorCode,
): ClassifiedAdapterError {
  if (explicitCode && explicitCode in ERROR_META) {
    return getAdapterErrorMeta(explicitCode)
  }

  const text = (message || '').trim()
  if (!text) return getAdapterErrorMeta('unknown')

  if (/(?:^|\b)(?:cancel(?:led|ed)?|aborted|user aborted)(?:\b|$)|用户已取消|已取消本次|会话已中止/i.test(text)) {
    return getAdapterErrorMeta('cancelled')
  }

  if (
    /authentication_failed|invalid[_ ]api[_ ]key|unauthorized|unauthenticated|forbidden|not logged in|please login|oauth.*expired|token.*expired|invalid.*credentials|\b401\b|\b403\b|凭据|认证失败|登录已过期|未登录|鉴权失败/i.test(
      text,
    )
  ) {
    return getAdapterErrorMeta('auth_expired')
  }

  if (
    /insufficient[_ ]quota|quota[_ ]exceeded|billing|credit balance|out of credits|payment required|\b402\b|余额不足|额度不足|额度已用尽|配额用尽/i.test(
      text,
    )
  ) {
    return getAdapterErrorMeta('quota_exceeded')
  }

  if (
    /rate[_ ]?limit|too many requests|overloaded_error|capacity|resource_exhausted|\b429\b|\b529\b|限流|请求过于频繁|服务繁忙/i.test(
      text,
    )
  ) {
    return getAdapterErrorMeta('rate_limited')
  }

  if (
    /context[_ ]length[_ ]exceeded|maximum context length|prompt is too long|too many tokens|context window|input exceeds.*limit|token limit|上下文过长|上下文超限|超出上下文/i.test(
      text,
    )
  ) {
    return getAdapterErrorMeta('context_overflow')
  }

  if (
    /找不到可执行文件|command not found|not recognized as an internal or external command|spawn .* ENOENT|\bENOENT\b.*(?:claude|codex|gemini|agy|pi)/i.test(
      text,
    )
  ) {
    return getAdapterErrorMeta('binary_missing')
  }

  if (
    /RPC 请求超时|timed?\s*out|\bETIMEDOUT\b|timeout exceeded|超时/i.test(text)
  ) {
    return getAdapterErrorMeta('timeout')
  }

  if (
    /ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|EAI_AGAIN|socket hang up|fetch failed|network error|proxy|TLS|CERT_|SSL|SSH.*未连接|远程.*未连接|SSH 连接/i.test(
      text,
    )
  ) {
    return getAdapterErrorMeta('network_proxy')
  }

  if (
    /进程异常退出|进程意外退出|进程已退出|进程已提前退出|进程不可写|会话尚未就绪|会话已关闭|broken pipe|\bEPIPE\b|stream destroyed|write after end|SIGKILL|SIGTERM/i.test(
      text,
    )
  ) {
    return getAdapterErrorMeta('process_crashed')
  }

  if (/EACCES|EPERM|permission denied|路径超出工作目录|暂不支持按工具禁用|权限不足/i.test(text)) {
    return getAdapterErrorMeta('permission_denied')
  }

  return getAdapterErrorMeta('unknown')
}
