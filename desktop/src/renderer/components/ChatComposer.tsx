import type { ClipboardEvent, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import { ArrowUp, ArrowUpRight, Compass, ListPlus, Paperclip, Square, X } from 'lucide-react'
import { Tooltip } from './Tooltip'

export interface ChatComposerProps {
  className?: string
  warning?: string
  onDismissWarning?: () => void
  beforeComposer?: ReactNode
  topSlot?: ReactNode
  mentionMenu?: ReactNode
  aboveBottomSlot?: ReactNode
  leftHint?: string | null
  actionsSlot?: ReactNode
  textareaRef?: (el: HTMLTextAreaElement | null) => void
  ariaLabel: string
  placeholder: string
  value: string
  onChange: (value: string) => void
  onKeyDown?: (e: ReactKeyboardEvent<HTMLTextAreaElement>) => void
  onBlur?: () => void
  onPaste?: (e: ClipboardEvent<HTMLTextAreaElement>) => void
  isDragOver?: boolean
  onDragOverChange?: (over: boolean) => void
  onDropFiles?: (files: File[]) => void
  onPickAttachments?: () => void
  planMode?: boolean
  onTogglePlanMode?: () => void
  showStop?: boolean
  stopTooltip?: string
  onStop?: () => void
  sendMode?: 'send' | 'queue' | 'btw'
  sendTooltip?: string
  sendAriaLabel?: string
  sendDisabled?: boolean
  onSend: () => void
}

export function ChatComposer({
  className,
  warning,
  onDismissWarning,
  beforeComposer,
  topSlot,
  mentionMenu,
  aboveBottomSlot,
  leftHint = 'Enter 发送 · Shift + Enter 换行',
  actionsSlot,
  textareaRef,
  ariaLabel,
  placeholder,
  value,
  onChange,
  onKeyDown,
  onBlur,
  onPaste,
  isDragOver = false,
  onDragOverChange,
  onDropFiles,
  onPickAttachments,
  planMode = false,
  onTogglePlanMode,
  showStop = false,
  stopTooltip = '停止生成 (Esc)',
  onStop,
  sendMode = 'send',
  sendTooltip,
  sendAriaLabel,
  sendDisabled = false,
  onSend,
}: ChatComposerProps) {
  const resolvedSendTooltip =
    sendTooltip ??
    (sendMode === 'btw'
      ? '独立提问，不打断主任务（Enter）'
      : sendMode === 'queue'
        ? '加入队列，当前任务完成后执行'
        : '发送消息（Enter）')
  const resolvedSendLabel =
    sendAriaLabel ?? (sendMode === 'btw' ? '旁问' : sendMode === 'queue' ? '加入队列' : '发送')

  return (
    <div className={className ? `composer-area ${className}` : 'composer-area'}>
      {warning && (
        <div className="composer-warning" role="alert">
          <span>{warning}</span>
          {onDismissWarning && (
            <button type="button" aria-label="关闭提示" onClick={onDismissWarning}>
              <X size={13} />
            </button>
          )}
        </div>
      )}
      {beforeComposer}
      <div
        className={`composer ${isDragOver ? 'is-drag-over' : ''} ${planMode ? 'is-plan-mode' : ''}`}
        onDragOver={
          onDropFiles
            ? (e) => {
                e.preventDefault()
                if (!isDragOver) onDragOverChange?.(true)
              }
            : undefined
        }
        onDragLeave={onDropFiles ? () => onDragOverChange?.(false) : undefined}
        onDrop={
          onDropFiles
            ? (e) => {
                e.preventDefault()
                onDragOverChange?.(false)
                const files = Array.from(e.dataTransfer?.files ?? [])
                if (files.length > 0) onDropFiles(files)
              }
            : undefined
        }
      >
        {topSlot}
        <textarea
          ref={textareaRef}
          aria-label={ariaLabel}
          rows={2}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          onPaste={onPaste}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
        />
        {mentionMenu}
        {aboveBottomSlot}
        <div className="composer-bottom">
          <div className="composer-left-tools">
            {onPickAttachments && (
              <Tooltip content="添加照片或文件">
                <button
                  type="button"
                  className="composer-attach-btn"
                  aria-label="添加照片或文件"
                  onClick={onPickAttachments}
                >
                  <Paperclip size={15} />
                </button>
              </Tooltip>
            )}
            {onTogglePlanMode && (
              <Tooltip
                content={planMode ? '已开启计划模式（Shift+Tab 退出）' : '计划模式（Shift+Tab 切换）'}
                description="仅只读调研代码并输出实现方案，拦截写操作；关闭后即可按方案继续执行。"
              >
                <button
                  type="button"
                  className={`composer-plan-btn ${planMode ? 'is-active' : ''}`}
                  aria-label="切换计划模式"
                  aria-pressed={planMode}
                  onClick={onTogglePlanMode}
                >
                  <Compass size={14} />
                  <span>计划</span>
                </button>
              </Tooltip>
            )}
            {leftHint && <span className="composer-hint">{leftHint}</span>}
          </div>
          <div className="composer-actions">
            {actionsSlot}
            {showStop && onStop && (
              <Tooltip content={stopTooltip}>
                <button
                  type="button"
                  className="stop-btn is-icon"
                  aria-label="停止生成"
                  onClick={onStop}
                >
                  <Square size={14} fill="currentColor" />
                </button>
              </Tooltip>
            )}
            <Tooltip content={resolvedSendTooltip}>
              <button
                type="button"
                className={`send-btn is-icon ${sendMode === 'queue' ? 'is-queue' : ''}`}
                aria-label={resolvedSendLabel}
                onClick={onSend}
                disabled={sendDisabled}
              >
                {sendMode === 'btw' ? (
                  <ArrowUpRight size={16} />
                ) : sendMode === 'queue' ? (
                  <ListPlus size={16} />
                ) : (
                  <ArrowUp size={16} />
                )}
              </button>
            </Tooltip>
          </div>
        </div>
      </div>
    </div>
  )
}
