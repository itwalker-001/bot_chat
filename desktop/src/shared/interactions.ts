import type { AgentEvent } from './events'
import type {
  ApprovalCard,
  InteractionOption,
  InteractionQuestion,
  InteractionResolution,
} from './types'

export interface ResolveApprovalInput {
  messageId: string
  decision?: 'approved' | 'rejected'
  resolution?: InteractionResolution
}

function normalizeOptions(raw?: Array<InteractionOption | string>): InteractionOption[] | undefined {
  if (!raw?.length) return undefined
  return raw.map((item, idx) =>
    typeof item === 'string'
      ? { id: `option-${idx}`, label: item || '空选项' }
      : item,
  )
}

export function buildApprovalCardFromEvent(
  event: Extract<AgentEvent, { type: 'interaction_request' }>,
  fallbackCwd = '~',
): ApprovalCard {
  const normalizedOptions = normalizeOptions(event.options)

  if (event.kind === 'question' || event.kind === 'select' || event.kind === 'input') {
    let questions: InteractionQuestion[]
    if (event.questions && event.questions.length > 0) {
      questions = event.questions
    } else if (event.kind === 'select') {
      questions = [
        {
          id: event.requestId,
          question: [event.title, event.detail].filter(Boolean).join('\n\n') || '请选择一项',
          multiSelect: false,
          options: normalizedOptions ?? [],
          allowFreeText: false,
        },
      ]
    } else {
      questions = [
        {
          id: event.requestId,
          question: [event.title, event.detail].filter(Boolean).join('\n\n') || '请输入内容',
          multiSelect: false,
          options: [],
          allowFreeText: true,
          freeTextPlaceholder: event.description,
        },
      ]
    }

    return {
      id: event.requestId,
      kind: 'question',
      tool: event.title || '需要选择',
      command: event.detail || event.command || event.title || '',
      cwd: event.cwd || fallbackCwd,
      risk: event.risk ?? 'medium',
      status: 'pending',
      description: event.description,
      options: normalizedOptions,
      questions,
    }
  }

  return {
    id: event.requestId,
    kind: 'approval',
    tool: event.title || '需要确认',
    command: event.command || event.detail || event.title || '',
    cwd: event.cwd || fallbackCwd,
    risk: event.risk ?? 'high',
    status: 'pending',
    description: event.description,
    options: normalizedOptions,
  }
}

export function normalizeResolveInput(input: ResolveApprovalInput): InteractionResolution {
  if (input.resolution) return input.resolution
  if (input.decision === 'approved') return { kind: 'option', optionId: 'allow' }
  if (input.decision === 'rejected') return { kind: 'option', optionId: 'deny' }
  return { kind: 'cancelled' }
}

export function isRejectOption(option?: InteractionOption, optionId?: string): boolean {
  if (option?.intent) {
    return option.intent === 'reject_once' || option.intent === 'reject_always' || option.intent === 'cancel'
  }
  const id = (optionId ?? option?.id ?? '').toLowerCase()
  return id === 'deny' || id === 'no' || id === 'reject' || id === 'reject_once' || id === 'reject_always' || id === 'cancel'
}

export function applyApprovalResolution(
  card: ApprovalCard,
  resolution: InteractionResolution,
): ApprovalCard {
  if (resolution.kind === 'cancelled') {
    return {
      ...card,
      status: 'cancelled',
    }
  }
  if (resolution.kind === 'answers') {
    return {
      ...card,
      status: 'answered',
      answers: resolution.answers,
    }
  }
  const matched = card.options?.find((opt) => opt.id === resolution.optionId)
  const rejected = isRejectOption(matched, resolution.optionId)
  return {
    ...card,
    status: rejected ? 'rejected' : 'approved',
    selectedOptionId: resolution.optionId,
    selectedOptionLabel: matched?.label ?? (rejected ? '拒绝' : '允许'),
  }
}
