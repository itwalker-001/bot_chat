import { useEffect, useRef, useState } from 'react'

type Props = {
  id: string
  label: string
  value: string
  onCommit: (value: string) => Promise<void>
}

/** Keep IME composition and typing local; persist only after editing finishes. */
export function BotProfileTextField({ id, label, value, onCommit }: Props) {
  const [draft, setDraft] = useState(value)
  const [error, setError] = useState('')
  const dirty = useRef(false)
  const composing = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!dirty.current) setDraft(value)
  }, [value])

  function commit() {
    if (composing.current || !dirty.current) return
    dirty.current = false
    if (draft === value) return
    void onCommit(draft).catch(() => {
      setError('保存失败，请重试')
      dirty.current = true
    })
  }

  return <label className="field-label" htmlFor={id}>
    {label}
    <input
      ref={inputRef}
      id={id}
      className="field-input"
      value={draft}
      onChange={(event) => { dirty.current = true; setError(''); setDraft(event.target.value) }}
      onCompositionStart={() => { composing.current = true }}
      onCompositionEnd={() => { composing.current = false; if (document.activeElement !== inputRef.current) commit() }}
      onBlur={commit}
      onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing && !composing.current) { event.preventDefault(); inputRef.current?.blur() } }}
    />
    {error && <small role="alert">{error}</small>}
  </label>
}
