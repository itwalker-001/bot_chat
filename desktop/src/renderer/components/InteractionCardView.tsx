import { useEffect, useState } from 'react'
import { Check, HelpCircle, ShieldAlert } from 'lucide-react'
import type {
  ApprovalCard,
  InteractionOption,
  InteractionQuestionAnswer,
  InteractionResolution,
} from '../../shared/types'
import { Tooltip } from './Tooltip'

function approvalOptionClass(option: InteractionOption): string {
  switch (option.intent) {
    case 'reject_once':
    case 'reject_always':
    case 'cancel':
      return 'approval-reject'
    case 'allow_session':
    case 'allow_always':
      return 'approval-allow-session'
    case 'allow_once':
      return 'approval-allow'
    default:
      return 'approval-neutral'
  }
}

export function InteractionCardView({
  messageId,
  approval,
  onResolve,
}: {
  messageId: string
  approval: ApprovalCard
  onResolve: (messageId: string, resolution: 'approved' | 'rejected' | InteractionResolution) => void
}) {
  const isQuestion = approval.kind === 'question' && (approval.questions?.length ?? 0) > 0
  const questions = approval.questions ?? []

  const [selectedByQ, setSelectedByQ] = useState<Record<string, string[]>>({})
  const [otherByQ, setOtherByQ] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {}
    for (const q of questions) {
      if (q.initialValue) init[q.id] = q.initialValue
    }
    return init
  })

  useEffect(() => {
    setSelectedByQ({})
    const init: Record<string, string> = {}
    for (const q of approval.questions ?? []) {
      if (q.initialValue) init[q.id] = q.initialValue
    }
    setOtherByQ(init)
  }, [approval.id])

  if (isQuestion) {
    const singleInstantSelect =
      questions.length === 1 &&
      !questions[0].multiSelect &&
      questions[0].options.length > 0 &&
      !questions[0].allowFreeText

    const toggleOption = (qId: string, optId: string, multiSelect?: boolean) => {
      if (singleInstantSelect) {
        onResolve(messageId, {
          kind: 'answers',
          answers: [{ questionId: qId, optionIds: [optId] }],
        })
        return
      }
      setSelectedByQ((prev) => {
        const current = prev[qId] ?? []
        if (multiSelect) {
          return {
            ...prev,
            [qId]: current.includes(optId) ? current.filter((x) => x !== optId) : [...current, optId],
          }
        }
        return { ...prev, [qId]: [optId] }
      })
    }

    const canSubmit = questions.every((q) => {
      if (q.skippable) return true
      const picks = selectedByQ[q.id] ?? []
      const text = (otherByQ[q.id] ?? '').trim()
      if (q.options.length === 0) return q.allowFreeText ? text.length > 0 : true
      return picks.length > 0 || (Boolean(q.allowFreeText) && text.length > 0)
    })

    const handleSubmit = () => {
      const answers: InteractionQuestionAnswer[] = questions.map((q) => {
        const optionIds = selectedByQ[q.id] ?? []
        const rawOther = otherByQ[q.id]
        const other = rawOther !== undefined && (q.options.length === 0 || rawOther.trim().length > 0)
          ? rawOther
          : undefined
        return {
          questionId: q.id,
          optionIds,
          ...(other !== undefined ? { other } : {}),
        }
      })
      onResolve(messageId, { kind: 'answers', answers })
    }

    const pillText =
      approval.status === 'pending'
        ? '待选择'
        : approval.status === 'answered'
          ? '已提交'
          : '已取消'

    return (
      <div className={`approval-card question-card approval-${approval.status}`}>
        <div className="approval-head">
          <span className="approval-title">
            <HelpCircle size={14} />
            <strong>{approval.tool || '需要你的选择'}</strong>
          </span>
          <span className={`approval-pill ${approval.status}`}>{pillText}</span>
        </div>

        {approval.description ? <div className="approval-desc">{approval.description}</div> : null}

        {approval.status === 'pending' ? (
          <>
            <div className="question-list">
              {questions.map((q, idx) => {
                const picked = selectedByQ[q.id] ?? []
                const otherVal = otherByQ[q.id] ?? ''
                return (
                  <div className="question-block" key={q.id}>
                    <div className="question-prompt">
                      {questions.length > 1 ? <span className="question-index">{idx + 1}.</span> : null}
                      {q.header && q.header !== q.question ? (
                        <span className="question-header-tag">{q.header}</span>
                      ) : null}
                      <span>{q.question}</span>
                      {q.multiSelect ? <span className="question-hint">可多选</span> : null}
                    </div>
                    {q.options.length > 0 ? (
                      <div className="question-options">
                        {q.options.map((opt) => {
                          const active = picked.includes(opt.id)
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              className={`question-option ${active ? 'selected' : ''}`}
                              onClick={() => toggleOption(q.id, opt.id, q.multiSelect)}
                            >
                              <span className="question-option-label">{opt.label}</span>
                              {opt.description ? (
                                <span className="question-option-desc">{opt.description}</span>
                              ) : null}
                            </button>
                          )
                        })}
                      </div>
                    ) : null}
                    {q.allowFreeText ? (
                      q.multiline ? (
                        <textarea
                          className="question-textarea"
                          rows={4}
                          placeholder={q.freeTextPlaceholder || (q.options.length ? '其他 / 补充说明（可选）' : '请输入内容…')}
                          value={otherVal}
                          onChange={(e) => setOtherByQ((prev) => ({ ...prev, [q.id]: e.target.value }))}
                        />
                      ) : (
                        <input
                          type="text"
                          className="question-input"
                          placeholder={q.freeTextPlaceholder || (q.options.length ? '其他 / 补充说明（可选）' : '请输入内容…')}
                          value={otherVal}
                          onChange={(e) => setOtherByQ((prev) => ({ ...prev, [q.id]: e.target.value }))}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.shiftKey && questions.length === 1 && canSubmit) {
                              e.preventDefault()
                              handleSubmit()
                            }
                          }}
                        />
                      )
                    ) : null}
                  </div>
                )
              })}
            </div>
            <div className="approval-actions">
              <button
                type="button"
                className="approval-reject"
                onClick={() => onResolve(messageId, { kind: 'cancelled' })}
              >
                取消
              </button>
              {!singleInstantSelect ? (
                <button
                  type="button"
                  className="approval-allow"
                  disabled={!canSubmit}
                  onClick={handleSubmit}
                >
                  <Check size={13} /> 提交选择
                </button>
              ) : null}
            </div>
          </>
        ) : approval.status === 'answered' ? (
          <div className="question-summary">
            {questions.map((q) => {
              const ans = approval.answers?.find((a) => a.questionId === q.id)
              const labels = (ans?.optionIds ?? []).map(
                (oid) => q.options.find((o) => o.id === oid)?.label ?? oid,
              )
              if (ans?.other?.trim()) labels.push(ans.other.trim())
              return (
                <div className="question-summary-row" key={q.id}>
                  <span className="question-summary-q">{q.header || q.question}：</span>
                  <strong>{labels.length ? labels.join('、') : '已跳过'}</strong>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="approval-result">已取消该选择。</div>
        )}
      </div>
    )
  }

  const dynamicOptions = approval.options && approval.options.length > 0 ? approval.options : null
  const pillText =
    approval.status === 'pending'
      ? approval.risk === 'high'
        ? '高危操作'
        : '待确认'
      : approval.status === 'approved'
        ? '已允许'
        : approval.status === 'cancelled'
          ? '已取消'
          : '已拒绝'

  return (
    <div className={`approval-card approval-${approval.status}`}>
      <div className="approval-head">
        <span className="approval-title">
          <ShieldAlert size={14} />
          <strong>需要人工审批 · {approval.tool}</strong>
        </span>
        <span className={`approval-pill ${approval.status}`}>{pillText}</span>
      </div>
      {approval.description ? <div className="approval-desc">{approval.description}</div> : null}
      {approval.cwd ? (
        <div className="approval-meta">
          <span>
            工作目录：<code>{approval.cwd}</code>
          </span>
        </div>
      ) : null}
      {approval.command ? <pre className="approval-cmd">{approval.command}</pre> : null}
      {approval.status === 'pending' ? (
        <div className="approval-actions">
          {dynamicOptions ? (
            dynamicOptions.map((opt) => (
              <Tooltip key={opt.id} content={opt.description}><button
                type="button"
                className={approvalOptionClass(opt)}
                onClick={() => onResolve(messageId, { kind: 'option', optionId: opt.id })}
              >
                {opt.intent === 'allow_once' || opt.intent === 'allow_session' || opt.intent === 'allow_always' ? (
                  <Check size={13} />
                ) : null}
                {opt.label}
              </button></Tooltip>
            ))
          ) : (
            <>
              <button
                type="button"
                className="approval-reject"
                onClick={() => onResolve(messageId, 'rejected')}
              >
                拒绝
              </button>
              <button
                type="button"
                className="approval-allow"
                onClick={() => onResolve(messageId, 'approved')}
              >
                <Check size={13} /> 允许执行
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="approval-result">
          {approval.status === 'cancelled'
            ? '已取消该审批。'
            : approval.selectedOptionLabel
              ? `已选择：${approval.selectedOptionLabel}`
              : approval.status === 'approved'
                ? '已人工放行。'
                : '已拒绝该操作。'}
        </div>
      )}
    </div>
  )
}
