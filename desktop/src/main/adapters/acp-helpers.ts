import type {
  InteractionOption,
  InteractionOptionIntent,
  InteractionQuestion,
} from '../../shared/types'
import type { InteractionReply, ManagedSession } from './base-adapter'

const ACP_OTHER_SUFFIXES = ['_other', '__other', '_custom']
const ACP_OTHER_CONST = 'other'
const ACP_GENERIC_FORM_MESSAGE_RE = /^The agent has (?:a question|\d+ questions)\.$/

export const ACP_TARGET_PARAM_KEYS = [
  'CommandLine',
  'command_line',
  'commandLine',
  'command',
  'cmd',
  'AbsolutePath',
  'TargetFile',
  'file_path',
  'path',
  'dir_path',
  'DirectoryPath',
  'SearchDirectory',
  'SearchPath',
  'Query',
  'query',
  'Pattern',
  'pattern',
  'Url',
  'url',
  'File',
  'file',
  'Title',
  'title',
  'Description',
  'description',
]

export interface AcpFormFieldChoice {
  optionId: string
  value: string | boolean
  label: string
}

export interface AcpFormFieldSpec {
  questionId: string
  key: string
  otherKey?: string
  hasOtherConst?: boolean
  fieldType: 'string' | 'boolean' | 'array'
  choices: AcpFormFieldChoice[]
}

export type PendingAcpInteraction =
  | {
      kind: 'permission'
      rpcId: string | number
      requestId: string
      isQuestion: boolean
      optionIds: string[]
    }
  | {
      kind: 'elicitation-url'
      rpcId: string | number
      requestId: string
    }
  | {
      kind: 'elicitation-form'
      rpcId: string | number
      requestId: string
      fields: AcpFormFieldSpec[]
    }

export function pickAcpParamTarget(obj: unknown): string {
  if (!obj || typeof obj !== 'object') return ''
  const rec = obj as Record<string, unknown>
  for (const key of ACP_TARGET_PARAM_KEYS) {
    if (typeof rec[key] === 'string' && (rec[key] as string).trim()) {
      return (rec[key] as string).trim().slice(0, 140)
    }
  }
  const compact = Object.entries(rec)
    .filter(([, v]) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
    .slice(0, 3)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(' ')
  return compact ? compact.slice(0, 140) : ''
}

export function extractAcpToolContentPreview(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const item of content) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (rec.type === 'content' && rec.content && typeof rec.content === 'object') {
      const inner = rec.content as Record<string, unknown>
      if (typeof inner.text === 'string' && inner.text.trim()) {
        parts.push(inner.text.trim())
      }
    } else if (rec.type === 'diff') {
      const filePath = typeof rec.path === 'string' ? rec.path : ''
      const meta = rec._meta && typeof rec._meta === 'object' ? (rec._meta as Record<string, unknown>) : undefined
      const kind = typeof meta?.kind === 'string' ? meta.kind : 'edit'
      if (filePath) parts.push(`[${kind}] ${filePath}`)
    } else if (typeof rec.text === 'string' && rec.text.trim()) {
      parts.push(rec.text.trim())
    }
  }
  return parts.join('\n')
}

export function extractAcpToolOutput(update: Record<string, unknown>): string {
  const rawOutput = update.rawOutput
  if (typeof rawOutput === 'string') return rawOutput
  if (rawOutput && typeof rawOutput === 'object') {
    const rec = rawOutput as Record<string, unknown>
    const combined = rec.combinedOutput ?? rec.combined_output ?? rec.stdout ?? rec.output ?? rec.error ?? rec.text
    if (typeof combined === 'string') return combined
    try {
      return JSON.stringify(rawOutput, null, 2)
    } catch {
      return String(rawOutput)
    }
  }
  return extractAcpToolContentPreview(update.content)
}

export function mapAcpOptionIntent(kind: unknown): InteractionOptionIntent | undefined {
  switch (kind) {
    case 'allow_once':
      return 'allow_once'
    case 'allow_always':
      return 'allow_always'
    case 'reject_once':
      return 'reject_once'
    case 'reject_always':
      return 'reject_always'
    default:
      return undefined
  }
}

/** ACP `session/prompt` 的正常结束原因；其余取值视为非正常结束。 */
const ACP_NORMAL_STOP_REASONS = new Set(['', 'end_turn'])

const ACP_STOP_REASON_LABELS: Record<string, string> = {
  max_tokens: '回复达到模型输出上限，内容可能被截断',
  max_turn_requests: '本轮工具调用次数已达上限，任务可能未完成',
  refusal: '模型拒绝了本次请求，回复可能不完整',
}

/**
 * 把 ACP 的异常 stopReason 转成给用户看的一句话。
 * 未在已知表里的取值也返回提示（带上原始取值），避免新增结束原因时静默丢信息。
 */
export function describeAbnormalAcpStopReason(stopReason: unknown): string | undefined {
  const reason = typeof stopReason === 'string' ? stopReason.trim() : ''
  if (ACP_NORMAL_STOP_REASONS.has(reason) || reason === 'cancelled') return undefined
  const label = ACP_STOP_REASON_LABELS[reason]
  return label ? `${label}（stopReason: ${reason}）` : `本轮以非正常原因结束，回复可能不完整（stopReason: ${reason}）`
}

export function extractAgySecurityWarning(options: Array<Record<string, unknown>>): string | undefined {
  for (const opt of options) {
    const meta = opt._meta
    if (!meta || typeof meta !== 'object') continue
    const warning = (meta as Record<string, unknown>)['agy.security.warning']
    if (!warning || typeof warning !== 'object') continue
    const rec = warning as Record<string, unknown>
    const msg = typeof rec.message === 'string' && rec.message.trim() ? rec.message.trim() : ''
    const title = typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : ''
    const text = msg || title
    if (text) return text.slice(0, 512)
  }
  return undefined
}

function extractSchemaChoices(
  prop: Record<string, unknown>,
  skipOtherConst: boolean,
): Array<{ value: string | boolean; label: string; description?: string }> {
  const type = String(prop.type ?? 'string')
  if (type === 'boolean') {
    return [
      { value: true, label: '是' },
      { value: false, label: '否' },
    ]
  }
  const oneOf =
    type === 'array'
      ? ((prop.items && typeof prop.items === 'object' ? (prop.items as Record<string, unknown>).anyOf : undefined) as
          | Array<Record<string, unknown>>
          | undefined)
      : (prop.oneOf as Array<Record<string, unknown>> | undefined)

  if (Array.isArray(oneOf) && oneOf.length > 0) {
    return oneOf
      .filter((entry) => entry && typeof entry === 'object' && typeof entry.const === 'string')
      .filter((entry) => !(skipOtherConst && entry.const === ACP_OTHER_CONST))
      .map((entry) => ({
        value: String(entry.const),
        label: typeof entry.title === 'string' && entry.title.trim() ? entry.title.trim() : String(entry.const),
        description:
          typeof entry.description === 'string' && entry.description.trim() ? entry.description.trim() : undefined,
      }))
  }

  const rawEnum =
    type === 'array'
      ? ((prop.items && typeof prop.items === 'object' ? (prop.items as Record<string, unknown>).enum : undefined) as
          | unknown[]
          | undefined)
      : (prop.enum as unknown[] | undefined)

  if (Array.isArray(rawEnum) && rawEnum.length > 0) {
    return rawEnum
      .filter((v): v is string => typeof v === 'string')
      .filter((v) => !(skipOtherConst && v === ACP_OTHER_CONST))
      .map((v) => ({ value: v, label: v }))
  }

  return []
}

export function parseAcpElicitationForm(params: Record<string, unknown>): {
  questions: InteractionQuestion[]
  fields: AcpFormFieldSpec[]
  title: string
} | null {
  if (params.mode !== 'form') return null
  const requestedSchema =
    params.requestedSchema && typeof params.requestedSchema === 'object'
      ? (params.requestedSchema as Record<string, unknown>)
      : null
  const properties =
    requestedSchema?.properties && typeof requestedSchema.properties === 'object'
      ? (requestedSchema.properties as Record<string, Record<string, unknown>>)
      : null
  if (!properties) return null

  const requiredSet = new Set(
    Array.isArray(requestedSchema?.required)
      ? requestedSchema!.required.filter((r): r is string => typeof r === 'string')
      : [],
  )

  const isPlainOptionalString = (key: string): boolean => {
    const p = properties[key]
    return Boolean(
      p &&
        p.type === 'string' &&
        !Array.isArray(p.enum) &&
        !Array.isArray(p.oneOf) &&
        p.format === undefined &&
        !requiredSet.has(key),
    )
  }

  const otherFieldByKey = new Map<string, string>()
  const hasOtherConstKeys = new Set<string>()
  for (const [key, prop] of Object.entries(properties)) {
    const rawChoices = extractSchemaChoices(prop, false)
    if (rawChoices.some((c) => c.value === ACP_OTHER_CONST) && isPlainOptionalString(`${key}_other`)) {
      otherFieldByKey.set(key, `${key}_other`)
      hasOtherConstKeys.add(key)
      continue
    }
    if (requiredSet.has(key)) continue
    if (prop.type !== 'string' && prop.type !== 'array') continue
    if (!Array.isArray(prop.enum) && !Array.isArray(prop.oneOf) && prop.type !== 'array') continue
    const companion = ACP_OTHER_SUFFIXES.map((sfx) => `${key}${sfx}`).find(isPlainOptionalString)
    if (companion) {
      otherFieldByKey.set(key, companion)
    }
  }

  const consumedOtherKeys = new Set(otherFieldByKey.values())
  const primaryKeys = Object.keys(properties).filter((k) => !consumedOtherKeys.has(k))
  if (primaryKeys.length === 0) return null

  const rawMessage = typeof params.message === 'string' ? params.message.trim() : ''
  const topMessage = ACP_GENERIC_FORM_MESSAGE_RE.test(rawMessage) ? '' : rawMessage

  const questions: InteractionQuestion[] = []
  const fields: AcpFormFieldSpec[] = []

  primaryKeys.forEach((key, idx) => {
    const prop = properties[key] ?? {}
    const fieldType =
      prop.type === 'array' ? 'array' : prop.type === 'boolean' ? 'boolean' : ('string' as const)
    const otherKey = otherFieldByKey.get(key)
    const hasOtherConst = hasOtherConstKeys.has(key)
    const rawChoices = extractSchemaChoices(prop, hasOtherConst)
    const questionId = `q${idx + 1}`

    const title = typeof prop.title === 'string' && prop.title.trim() ? prop.title.trim() : undefined
    const desc = typeof prop.description === 'string' && prop.description.trim() ? prop.description.trim() : undefined
    const promptParts = [
      ...(topMessage && (idx === 0 || (!title && !desc)) ? [topMessage] : []),
      ...(title ? [title] : []),
      ...(desc ? [desc] : []),
    ]
    const dedupPrompt = Array.from(new Set(promptParts)).join('\n\n') || key

    const fieldChoices: AcpFormFieldChoice[] = rawChoices.map((c, ci) => ({
      optionId: `o${ci + 1}`,
      value: c.value,
      label: prop.default !== undefined && c.value === prop.default ? `${c.label} (推荐)` : c.label,
    }))

    const options: InteractionOption[] = fieldChoices.map((fc, ci) => ({
      id: fc.optionId,
      label: fc.label,
      description: rawChoices[ci]?.description,
    }))

    const isFreeTextOnly = fieldChoices.length === 0
    questions.push({
      id: questionId,
      header: title,
      question: dedupPrompt,
      multiSelect: fieldType === 'array',
      options,
      allowFreeText: isFreeTextOnly || Boolean(otherKey),
      multiline: isFreeTextOnly && typeof prop.default === 'string',
      initialValue: isFreeTextOnly && typeof prop.default === 'string' ? prop.default : undefined,
      freeTextPlaceholder: isFreeTextOnly ? desc : undefined,
      skippable: !requiredSet.has(key),
    })

    fields.push({
      questionId,
      key,
      otherKey,
      hasOtherConst,
      fieldType,
      choices: fieldChoices,
    })
  })

  return {
    questions,
    fields,
    title: topMessage || questions[0]?.header || '需要你的选择',
  }
}

export function sendAcpServerResult(
  session: ManagedSession,
  rpcId: string | number,
  result: Record<string, unknown>,
): void {
  session.transport?.writeLine(
    JSON.stringify({
      jsonrpc: '2.0',
      id: rpcId,
      result,
    }),
  )
}

export function sendAcpServerError(
  session: ManagedSession,
  rpcId: string | number,
  code: number,
  message: string,
): void {
  session.transport?.writeLine(
    JSON.stringify({
      jsonrpc: '2.0',
      id: rpcId,
      error: { code, message },
    }),
  )
}

export function cancelPendingAcpInteractions(
  session: ManagedSession,
  pendingMap: Map<string, Map<string, PendingAcpInteraction>>,
): void {
  const map = pendingMap.get(session.sessionKey)
  if (!map || map.size === 0) return
  const runId = session.activeRunId ?? 'unknown'
  for (const pending of map.values()) {
    try {
      if (session.transport?.isAlive()) {
        if (pending.kind === 'permission') {
          sendAcpServerResult(session, pending.rpcId, { outcome: { outcome: 'cancelled' } })
        } else {
          sendAcpServerResult(session, pending.rpcId, { action: 'cancel' })
        }
      }
    } catch {
      // Ignore write errors during cancellation
    }
    session.emit({ type: 'interaction_cancelled', runId, requestId: pending.requestId })
  }
  map.clear()
  pendingMap.delete(session.sessionKey)
}

export function handleAcpIncomingRequest(
  session: ManagedSession,
  pendingMap: Map<string, Map<string, PendingAcpInteraction>>,
  rpcId: string | number,
  method: string,
  params: Record<string, unknown>,
): void {
  const runId = session.activeRunId ?? 'unknown'
  const requestId = `acp-${String(rpcId)}`

  let map = pendingMap.get(session.sessionKey)
  if (!map) {
    map = new Map()
    pendingMap.set(session.sessionKey, map)
  }

  if (method === 'session/request_permission') {
    const toolCall =
      params.toolCall && typeof params.toolCall === 'object'
        ? (params.toolCall as Record<string, unknown>)
        : {}
    const rawOptions = Array.isArray(params.options)
      ? params.options.filter((o): o is Record<string, unknown> => Boolean(o && typeof o === 'object'))
      : []

    const toolCallId = typeof toolCall.toolCallId === 'string' ? toolCall.toolCallId : ''
    const title =
      (typeof toolCall.title === 'string' && toolCall.title.trim()) ||
      (typeof toolCall.kind === 'string' && toolCall.kind.trim()) ||
      '需要确认'

    const optionIds = rawOptions
      .map((o) => (typeof o.optionId === 'string' ? o.optionId : ''))
      .filter(Boolean)

    if (optionIds.length === 0) {
      sendAcpServerResult(session, rpcId, { outcome: { outcome: 'cancelled' } })
      return
    }

    if (toolCallId.startsWith('interaction_')) {
      const questionOptions: InteractionOption[] = rawOptions
        .filter((o) => typeof o.optionId === 'string' && o.optionId)
        .map((o) => ({
          id: String(o.optionId),
          label: typeof o.name === 'string' && o.name.trim() ? o.name.trim() : String(o.optionId),
        }))

      map.set(requestId, {
        kind: 'permission',
        rpcId,
        requestId,
        isQuestion: true,
        optionIds,
      })

      session.emit({
        type: 'interaction_request',
        runId,
        requestId,
        kind: 'question',
        title,
        cwd: session.cwd,
        risk: 'medium',
        questions: [
          {
            id: requestId,
            question: title,
            multiSelect: false,
            options: questionOptions,
            allowFreeText: false,
          },
        ],
      })
      return
    }

    const securityWarning = extractAgySecurityWarning(rawOptions)
    const contentPreview = extractAcpToolContentPreview(toolCall.content)
    const options: InteractionOption[] = rawOptions
      .filter((o) => typeof o.optionId === 'string' && o.optionId)
      .map((o) => ({
        id: String(o.optionId),
        label: typeof o.name === 'string' && o.name.trim() ? o.name.trim() : String(o.optionId),
        intent: mapAcpOptionIntent(o.kind),
      }))

    const rawInput = toolCall.rawInput
    const locations = Array.isArray(toolCall.locations)
      ? toolCall.locations
          .map((loc) => (loc && typeof loc === 'object' && typeof (loc as Record<string, unknown>).path === 'string' ? String((loc as Record<string, unknown>).path) : ''))
          .filter(Boolean)
          .join(', ')
      : ''
    const commandPreview =
      pickAcpParamTarget(rawInput) ||
      contentPreview ||
      locations ||
      (rawInput && typeof rawInput === 'object' ? JSON.stringify(rawInput, null, 2).slice(0, 1200) : '') ||
      title

    map.set(requestId, {
      kind: 'permission',
      rpcId,
      requestId,
      isQuestion: false,
      optionIds,
    })

    session.emit({
      type: 'interaction_request',
      runId,
      requestId,
      kind: 'approval',
      title,
      description: securityWarning || (contentPreview && contentPreview !== commandPreview ? contentPreview : undefined),
      command: commandPreview,
      cwd: session.cwd,
      risk: 'high',
      options,
    })
    return
  }

  if (method === 'elicitation/create') {
    if (params.mode === 'url' && typeof params.url === 'string' && params.url.trim()) {
      map.set(requestId, {
        kind: 'elicitation-url',
        rpcId,
        requestId,
      })
      session.emit({
        type: 'interaction_request',
        runId,
        requestId,
        kind: 'approval',
        title: '需要登录授权',
        description: typeof params.message === 'string' ? params.message : undefined,
        command: params.url.trim(),
        cwd: session.cwd,
        risk: 'medium',
        options: [
          { id: 'decline', label: '拒绝', intent: 'reject_once' },
          { id: 'accept', label: '允许打开', intent: 'allow_once' },
        ],
      })
      return
    }

    const parsed = parseAcpElicitationForm(params)
    if (parsed) {
      map.set(requestId, {
        kind: 'elicitation-form',
        rpcId,
        requestId,
        fields: parsed.fields,
      })
      session.emit({
        type: 'interaction_request',
        runId,
        requestId,
        kind: 'question',
        title: parsed.title,
        cwd: session.cwd,
        risk: 'medium',
        questions: parsed.questions,
      })
      return
    }

    sendAcpServerError(session, rpcId, -32602, 'Unsupported ACP elicitation request')
    return
  }

  sendAcpServerError(session, rpcId, -32601, `Unknown ACP client method: ${method}`)
}

export function replyToAcpInteraction(
  session: ManagedSession,
  pendingMap: Map<string, Map<string, PendingAcpInteraction>>,
  reply: InteractionReply,
): void {
  const map = pendingMap.get(session.sessionKey)
  const pending = map?.get(reply.requestId)
  if (!pending) return
  map!.delete(reply.requestId)

  if (pending.kind === 'permission') {
    if (reply.cancelled) {
      sendAcpServerResult(session, pending.rpcId, { outcome: { outcome: 'cancelled' } })
      return
    }
    const chosenOptionId = pending.isQuestion
      ? reply.answers?.[0]?.optionIds?.[0] ?? reply.optionId
      : reply.optionId
    if (chosenOptionId && pending.optionIds.includes(chosenOptionId)) {
      sendAcpServerResult(session, pending.rpcId, {
        outcome: { outcome: 'selected', optionId: chosenOptionId },
      })
      return
    }
    if (!pending.isQuestion && reply.confirmed !== undefined && pending.optionIds.length > 0) {
      const fallbackId = reply.confirmed ? pending.optionIds[pending.optionIds.length - 1] : pending.optionIds[0]
      sendAcpServerResult(session, pending.rpcId, {
        outcome: { outcome: 'selected', optionId: fallbackId },
      })
      return
    }
    sendAcpServerResult(session, pending.rpcId, { outcome: { outcome: 'cancelled' } })
    return
  }

  if (pending.kind === 'elicitation-url') {
    if (reply.cancelled) {
      sendAcpServerResult(session, pending.rpcId, { action: 'cancel' })
    } else if (reply.optionId === 'accept' || reply.confirmed === true) {
      sendAcpServerResult(session, pending.rpcId, { action: 'accept' })
    } else {
      sendAcpServerResult(session, pending.rpcId, { action: 'decline' })
    }
    return
  }

  if (reply.cancelled || !reply.answers?.length) {
    sendAcpServerResult(session, pending.rpcId, { action: 'cancel' })
    return
  }

  const content: Record<string, unknown> = {}
  for (const field of pending.fields) {
    const answer = reply.answers.find((a) => a.questionId === field.questionId)
    if (!answer) continue
    const otherText = answer.other?.trim()

    if (field.choices.length === 0) {
      if (answer.other !== undefined) {
        content[field.key] = answer.other
      }
      continue
    }

    const selectedValues = answer.optionIds
      .map((oid) => field.choices.find((c) => c.optionId === oid)?.value)
      .filter((v): v is string | boolean => v !== undefined)

    if (field.fieldType === 'boolean') {
      if (typeof selectedValues[0] === 'boolean') {
        content[field.key] = selectedValues[0]
      }
      continue
    }

    if (field.fieldType === 'array') {
      const arr = selectedValues.map(String)
      if (otherText) {
        if (field.otherKey) {
          if (field.hasOtherConst && !arr.includes(ACP_OTHER_CONST)) arr.push(ACP_OTHER_CONST)
          content[field.otherKey] = otherText
        } else {
          arr.push(otherText)
        }
      }
      if (arr.length > 0) content[field.key] = arr
      continue
    }

    if (otherText) {
      if (field.otherKey) {
        if (field.hasOtherConst) {
          content[field.key] = ACP_OTHER_CONST
        } else if (selectedValues[0] !== undefined) {
          content[field.key] = String(selectedValues[0])
        }
        content[field.otherKey] = otherText
      } else {
        content[field.key] = otherText
      }
    } else if (selectedValues[0] !== undefined) {
      content[field.key] = String(selectedValues[0])
    }
  }

  sendAcpServerResult(session, pending.rpcId, {
    action: 'accept',
    content,
  })
}

export function handleAcpSessionUpdateNotification(
  session: ManagedSession,
  startedTools: Map<string, Set<string>>,
  params: Record<string, unknown>,
): void {
  const meta = params._meta && typeof params._meta === 'object' ? (params._meta as Record<string, unknown>) : undefined
  if (meta?.isReplay === true) return

  const update = params.update && typeof params.update === 'object' ? (params.update as Record<string, unknown>) : null
  if (!update) return

  const runId = session.activeRunId ?? 'unknown'
  const kind = String(update.sessionUpdate ?? '')

  if (kind === 'agent_message_chunk') {
    const content = update.content && typeof update.content === 'object' ? (update.content as Record<string, unknown>) : null
    if (content?.type === 'text' && typeof content.text === 'string' && content.text.length > 0) {
      session.emit({ type: 'text_delta', runId, delta: content.text })
    }
    return
  }

  if (kind === 'agent_thought_chunk') {
    const content = update.content && typeof update.content === 'object' ? (update.content as Record<string, unknown>) : null
    if (content?.type === 'text' && typeof content.text === 'string' && content.text.length > 0) {
      session.emit({ type: 'thinking_delta', runId, delta: content.text })
    }
    return
  }

  if (kind === 'tool_call' || kind === 'tool_call_update') {
    const toolId = typeof update.toolCallId === 'string' && update.toolCallId ? update.toolCallId : ''
    if (!toolId) return
    const status = typeof update.status === 'string' ? update.status : ''
    const name =
      (typeof update.title === 'string' && update.title.trim()) ||
      (typeof update.kind === 'string' && update.kind.trim()) ||
      'tool'
    const locations = Array.isArray(update.locations)
      ? update.locations
          .map((loc) => (loc && typeof loc === 'object' && typeof (loc as Record<string, unknown>).path === 'string' ? String((loc as Record<string, unknown>).path) : ''))
          .filter(Boolean)
          .join(', ')
      : ''
    const target = pickAcpParamTarget(update.rawInput) || locations

    let seen = startedTools.get(session.sessionKey)
    if (!seen) {
      seen = new Set()
      startedTools.set(session.sessionKey, seen)
    }
    if (!seen.has(toolId)) {
      seen.add(toolId)
      session.emit({ type: 'tool_start', runId, toolId, name, target })
    }

    const output = extractAcpToolOutput(update)
    if (status === 'completed' || status === 'failed') {
      session.emit({
        type: 'tool_end',
        runId,
        toolId,
        output: output.slice(0, 1200),
        ok: status === 'completed',
      })
    } else if (output) {
      session.emit({
        type: 'tool_update',
        runId,
        toolId,
        output: output.slice(0, 1200),
      })
    }
  }
}
