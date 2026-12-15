import { useEffect, useRef, useState, type ReactNode } from 'react'
import { FolderOpen, X } from 'lucide-react'
import type { HostConfig } from '@shared/types'
import { RemoteDirectoryDialog } from './RemoteDirectoryDialog'
import { Tooltip } from './Tooltip'

type Props = {
  id: string
  label?: ReactNode
  optional?: boolean
  value: string
  projectRootPath?: string
  host?: HostConfig
  onPickLocalDir: () => Promise<string | null>
  /** Controlled mode (e.g. Create Bot dialog) */
  onChange?: (value: string) => void
  /** Auto-commit mode on blur / Enter / picker selection (e.g. Bot settings panel) */
  onCommit?: (value: string) => Promise<void>
  className?: string
  onSubmitEnter?: () => void
}

export function BotWorkingDirField({
  id,
  label = '工作目录',
  optional = true,
  value,
  projectRootPath,
  host,
  onPickLocalDir,
  onChange,
  onCommit,
  className,
  onSubmitEnter,
}: Props) {
  const isControlled = Boolean(onChange && !onCommit)
  const [draft, setDraft] = useState(value)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [remoteOpen, setRemoteOpen] = useState(false)
  const dirty = useRef(false)
  const composing = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (isControlled || !dirty.current) {
      setDraft(value)
    }
  }, [value, isControlled])

  const currentValue = isControlled ? value : draft
  const pendingEdit = !isControlled && currentValue.trim() !== value.trim()
  const trimmedProjectRoot = projectRootPath?.trim() || ''
  const isRemote = host?.kind === 'remote'
  const placeholder = trimmedProjectRoot
    ? `留空默认使用项目目录：${trimmedProjectRoot}`
    : isRemote
      ? '留空默认使用项目目录，例如 /srv/app'
      : '留空默认使用项目目录，例如 ~/projects/app'

  function commitValue(nextRaw: string) {
    if (!onCommit) return
    const normalized = nextRaw.trim()
    dirty.current = false
    setDraft(normalized)
    if (normalized === value.trim()) return
    setSaving(true)
    setError('')
    void onCommit(normalized).catch(() => {
      setError('保存失败，请重试')
      dirty.current = true
    }).finally(() => setSaving(false))
  }

  function handleBlurCommit() {
    if (composing.current || !dirty.current) return
    commitValue(draft)
  }

  function applyPickedDir(picked: string) {
    const normalized = picked.trim()
    setError('')
    if (isControlled) {
      onChange?.(normalized)
    } else {
      commitValue(normalized)
    }
  }

  return (
    <div className={className ? `bot-cwd-field ${className}` : 'bot-cwd-field'}>
      <label className="field-label" htmlFor={id}>
        {label}
        {optional && <span className="field-optional">可选</span>}
      </label>
      <div className="storage-dir-row">
        <input
          ref={inputRef}
          id={id}
          className="field-input mono-input"
          placeholder={placeholder}
          value={currentValue}
          onChange={(event) => {
            const next = event.target.value
            setError('')
            if (isControlled) {
              onChange?.(next)
            } else {
              dirty.current = true
              setDraft(next)
            }
          }}
          onCompositionStart={() => {
            composing.current = true
          }}
          onCompositionEnd={() => {
            composing.current = false
            if (!isControlled && document.activeElement !== inputRef.current) {
              handleBlurCommit()
            }
          }}
          onBlur={() => {
            if (!isControlled) handleBlurCommit()
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && !composing.current) {
              event.preventDefault()
              if (isControlled) {
                onSubmitEnter?.()
              } else {
                inputRef.current?.blur()
              }
            }
          }}
        />
        {currentValue.trim() && (
          <Tooltip content="恢复默认项目目录"><button
            type="button"
            className="button-secondary bot-cwd-clear"
            aria-label="恢复默认项目目录"
            onClick={() => applyPickedDir('')}
          >
            <X size={14} />
          </button></Tooltip>
        )}
        {isRemote ? (
          <Tooltip content="浏览远程主机目录"><button
            type="button"
            className="button-secondary remote-browse-trigger"
            onClick={() => setRemoteOpen(true)}
          >
            <FolderOpen size={14} /> 浏览
          </button></Tooltip>
        ) : (
          <Tooltip content="选择本地目录"><button
            type="button"
            className="button-secondary"
            aria-label="选择本地目录"
            onClick={async () => {
              const picked = await onPickLocalDir()
              if (picked) applyPickedDir(picked)
            }}
          >
            <FolderOpen size={14} />
          </button></Tooltip>
        )}
      </div>
      {error ? (
        <small className="field-error" role="alert">
          {error}
        </small>
      ) : (
        <small className="bot-cwd-hint">
          {saving ? '正在保存…'
            : pendingEdit ? '按 Enter 或移开焦点保存'
            : currentValue.trim() ? (isControlled ? '使用独立工作目录' : '已保存 · 清空后跟随项目目录')
            : trimmedProjectRoot ? `当前默认使用项目目录：${trimmedProjectRoot}`
            : '未填写时默认跟随所属项目目录。'}
        </small>
      )}
      {isRemote && (
        <RemoteDirectoryDialog
          open={remoteOpen}
          onOpenChange={setRemoteOpen}
          host={host}
          initialPath={currentValue.trim() || trimmedProjectRoot}
          onSelect={(picked) => {
            applyPickedDir(picked)
            setRemoteOpen(false)
          }}
        />
      )}
    </div>
  )
}
