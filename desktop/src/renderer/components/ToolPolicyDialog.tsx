import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Check, ShieldCheck, X } from 'lucide-react'
import {
  DEFAULT_TOOL_POLICY,
  type ToolPermissionMode,
  type ToolPermissionPolicy,
} from '@shared/types'

const MODE_OPTIONS: Array<{ value: ToolPermissionMode; title: string; badge: string; desc: string }> = [
  {
    value: 'ask',
    title: '每次审核',
    badge: '最严格',
    desc: '所有工具调用（读文件、改代码、执行命令）均需人工确认后才能执行。',
  },
  {
    value: 'allow-read-ask-write',
    title: '自动放行非危险操作',
    badge: '推荐',
    desc: '只读与检索操作（read/grep/find/ls）自动放行；修改文件、执行 Shell 等写/高危操作触发审批卡片。',
  },
  {
    value: 'allow-all',
    title: '完全放行',
    badge: '全自动',
    desc: '所有工具直接自动执行，不弹出审批拦截，适合受控沙箱或高度信任任务。',
  },
]

export function formatToolPolicySummary(policy?: ToolPermissionPolicy): string {
  const mode = policy?.mode ?? DEFAULT_TOOL_POLICY.mode
  if (mode === 'ask') return '每次审核'
  if (mode === 'allow-all') return '完全放行'
  return '自动放行非危险'
}

export function ToolPolicyDialog({
  open,
  onOpenChange,
  botName,
  policy,
  onSave,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  botName: string
  policy?: ToolPermissionPolicy
  onSave: (next: ToolPermissionPolicy) => Promise<void>
}) {
  const currentMode = policy?.mode ?? DEFAULT_TOOL_POLICY.mode
  const [mode, setMode] = useState<ToolPermissionMode>(currentMode)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open) {
      setMode(policy?.mode ?? DEFAULT_TOOL_POLICY.mode)
    }
  }, [open, policy])

  const dirty = mode !== currentMode

  const handleSave = async () => {
    setSaving(true)
    try {
      await onSave({
        mode,
        allowTools: mode === 'allow-read-ask-write' ? ['read', 'grep', 'find', 'ls'] : [],
        denyTools: [],
      })
      onOpenChange(false)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog policy-dialog">
          <div className="dialog-head">
            <div>
              <Dialog.Title className="dialog-title-inline">
                <ShieldCheck size={16} />
                {botName} · Tools 权限模式
              </Dialog.Title>
              <Dialog.Description>
                按 Bot 粒度控制工具执行审批级别，保存后立即对下一次聊天生效。
              </Dialog.Description>
            </div>
            <Dialog.Close className="icon-btn" aria-label="关闭">
              <X size={18} />
            </Dialog.Close>
          </div>

          <div className="policy-mode-list">
            {MODE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={mode === opt.value ? 'policy-mode-card active' : 'policy-mode-card'}
                onClick={() => setMode(opt.value)}
              >
                <div className="policy-mode-head">
                  <span className="policy-mode-title">
                    <strong>{opt.title}</strong>
                    <span className="policy-mode-badge">{opt.badge}</span>
                  </span>
                  {mode === opt.value && <Check size={15} />}
                </div>
                <small>{opt.desc}</small>
              </button>
            ))}
          </div>

          <div className="dialog-actions">
            <Dialog.Close asChild>
              <button type="button" className="button-secondary">
                取消
              </button>
            </Dialog.Close>
            {dirty && (
              <button
                type="button"
                className="button-primary"
                disabled={saving}
                onClick={() => void handleSave()}
              >
                {saving ? '保存中…' : '保存'}
              </button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
