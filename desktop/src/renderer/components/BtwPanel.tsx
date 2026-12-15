import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Copy, CornerDownLeft, Loader2, MessageCircleDashed, Send, Square, X } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { DirectTab } from '../../shared/types'
import { Tooltip } from './Tooltip'

type Answer = {
  id: string
  question: string
  text: string
  status: 'pending' | 'complete' | 'stopped' | 'error'
  error?: string
}

type Panel = { collapsed: boolean; draft: string; answers: Answer[] }
const emptyPanel: Panel = { collapsed: false, draft: '', answers: [] }
export const btwCommand = /^\/btw(?:\s+|$)/i

/** Keep temporary answers across pane switches, but not in the conversation store. */
export function useBtw(tabs: DirectTab[]) {
  const [panels, setPanels] = useState<Record<string, Panel>>({})
  function update(tabId: string, change: (panel: Panel) => Panel) {
    setPanels((prev) => ({ ...prev, [tabId]: change(prev[tabId] ?? emptyPanel) }))
  }
  function patchAnswer(tabId: string, id: string, patch: (answer: Answer) => Answer) {
    setPanels((prev) => {
      const panel = prev[tabId]
      if (!panel?.answers.some((a) => a.id === id && a.status === 'pending')) return prev
      const answers = panel.answers.map((a) => a.id === id ? patch(a) : a)
      return { ...prev, [tabId]: { ...panel, answers } }
    })
  }
  useEffect(() => {
    // Coalesce token events so the whole workspace doesn't rerender per token.
    const pending = new Map<string, { tabId: string; text: string }>()
    let frame = 0
    const unsubscribe = window.desktopApi.chat.onBtwDelta(({ tabId, requestId, delta }) => {
      pending.set(requestId, { tabId, text: (pending.get(requestId)?.text ?? '') + delta })
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0
        for (const [id, chunk] of pending) {
          patchAnswer(chunk.tabId, id, (a) => ({ ...a, text: a.text + chunk.text }))
        }
        pending.clear()
      })
    })
    return () => { unsubscribe(); cancelAnimationFrame(frame) }
  }, [])
  const previousTabs = useRef(tabs)
  useEffect(() => {
    const open = new Set(tabs.map((tab) => tab.id))
    const closed = previousTabs.current.filter((tab) => !open.has(tab.id)).map((tab) => tab.id)
    previousTabs.current = tabs
    setPanels((prev) => {
      if (!closed.length) return prev
      const next = { ...prev }
      for (const id of closed) delete next[id]
      return next
    })
  }, [tabs])

  function ask(tabId: string, raw: string, fromPanel = false) {
    const question = raw.trim().replace(btwCommand, '').trim()
    if (!question) {
      update(tabId, (panel) => ({ ...panel, collapsed: false }))
      return
    }
    const id = crypto.randomUUID()
    update(tabId, (panel) => ({
      collapsed: false, draft: fromPanel ? '' : panel.draft,
      answers: [...panel.answers, { id, question, text: '', status: 'pending' }],
    }))
    void window.desktopApi.chat.askBtw({ requestId: id, tabId, question }).then(({ text, stopped }) => {
      patchAnswer(tabId, id, (a) => ({ ...a, text, status: stopped ? 'stopped' : 'complete' }))
    }).catch((err) => {
      patchAnswer(tabId, id, (a) => ({ ...a, status: 'error', error: String(err.message ?? err).replace(/^.*?Error: /, '') }))
    })
  }

  function close(tabId: string, answerId?: string) {
    for (const a of panels[tabId]?.answers ?? []) {
      if (a.status === 'pending' && (!answerId || a.id === answerId)) void window.desktopApi.chat.stopBtw(a.id)
    }
    setPanels((prev) => {
      const next = { ...prev }
      if (answerId && prev[tabId]) next[tabId] = { ...prev[tabId], answers: prev[tabId].answers.filter((a) => a.id !== answerId) }
      else delete next[tabId]
      return next
    })
  }
  return { panels, ask, close, update }
}

type BtwProps = { btw: ReturnType<typeof useBtw>; tabId: string }

export function BtwButton({ btw, tabId }: BtwProps) {
  const panel = btw.panels[tabId]
  return (
    <Tooltip content="顺便问一下（/btw）" description="独立只读问答，不打断主任务，不写入聊天记录。">
      <button type="button" aria-label="BTW 顺便问一下" aria-expanded={!!panel && !panel.collapsed}
        className="composer-attach-btn btw-toggle" onClick={() => btw.update(tabId, (p) => ({ ...p, collapsed: !!panel && !p.collapsed }))}>
        <MessageCircleDashed size={14} />BTW
      </button>
    </Tooltip>
  )
}

export function BtwPanel({ btw, tabId, onInsert }: BtwProps & { onInsert: (text: string) => void }) {
  const panel = btw.panels[tabId]
  const input = useRef<HTMLTextAreaElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const [copied, setCopied] = useState('')
  const [copyError, setCopyError] = useState(false)
  const collapse = () => btw.update(tabId, (p) => ({ ...p, collapsed: !p.collapsed }))
  useEffect(() => {
    if (panel && !panel.collapsed) input.current?.focus()
  }, [panel?.collapsed])
  useEffect(() => { follow.current = true }, [panel?.answers.length, panel?.collapsed])
  useEffect(() => {
    if (list.current && follow.current) list.current.scrollTop = list.current.scrollHeight
  }, [panel?.answers, panel?.collapsed])
  if (!panel) return null
  const pending = panel.answers.filter((a) => a.status === 'pending').length
  const send = () => {
    if (!panel.draft.trim()) return
    btw.ask(tabId, panel.draft, true)
    input.current?.focus()
  }
  return (
    <section className="btw-panel" aria-label="BTW 独立问答" onKeyDown={(e) => {
      if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
        e.preventDefault()
        if (!panel.collapsed) collapse()
      }
    }}>
      <header>
        <button type="button" className="btw-heading" aria-expanded={!panel.collapsed} onClick={collapse}>
          {panel.collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />} BTW · 顺便问一下
          {pending > 0 && <Loader2 size={13} className="memory-protocol-spinner" />}
          <span>{pending ? `${pending} 个回答中` : panel.collapsed ? `${panel.answers.length} 条临时问答` : '只读 · 不写入主会话'}</span>
        </button>
        <button type="button" aria-label="关闭并清空临时问答" title="关闭并清空临时问答" onClick={() => btw.close(tabId)}><X size={14} /></button>
      </header>
      {!panel.collapsed && <>
        <div className="btw-list" ref={list} onScroll={({ currentTarget: el }) => {
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 36
        }}>
          {panel.answers.map((a) => (
            <article key={a.id}>
              <div className="btw-question"><strong>{a.question}</strong>
                {a.status === 'pending'
                  ? <button type="button" onClick={() => void window.desktopApi.chat.stopBtw(a.id)}><Square size={11} />停止旁问</button>
                  : <button type="button" aria-label="移除这条旁问" onClick={() => btw.close(tabId, a.id)}><X size={13} /></button>}
              </div>
              <div className="bubble-md">
                {a.text && <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{ a: ({ children }) => <span>{children}</span>, img: () => null }}>{a.text}</ReactMarkdown>}
                {a.status === 'pending' && !a.text && <span role="status">正在回答…</span>}
                {a.status === 'stopped' && <span>已停止</span>}
                {a.error && <span role="alert">{a.error}</span>}
              </div>
              <footer>
                {a.status === 'complete' && <>
                  <button type="button" onClick={() => {
                    void navigator.clipboard.writeText(a.text).then(() => { setCopied(a.id); setCopyError(false) }, () => setCopyError(true))
                  }}>{copied === a.id ? <Check size={12} /> : <Copy size={12} />} {copied === a.id ? '已复制' : '复制'}</button>
                  <button type="button" title="插入主输入框，确认后再发送" onClick={() => {
                    onInsert(`【BTW 问答】\n问题：${a.question}\n回答：${a.text}`)
                    collapse()
                  }}><CornerDownLeft size={12} />加入主会话草稿</button>
                </>}
                {(a.status === 'error' || a.status === 'stopped') && <button type="button" onClick={() => btw.ask(tabId, a.question)}>重试</button>}
              </footer>
            </article>
          ))}
        </div>
        {copyError && <span role="alert">复制失败，请手动复制</span>}
        <div className="btw-input">
          <textarea ref={input} rows={2} aria-label="BTW 临时问题" placeholder="独立提问，不打断主任务…" value={panel.draft}
            onChange={(e) => { const draft = e.target.value; btw.update(tabId, (p) => ({ ...p, draft })) }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() }
            }} />
          <button type="button" disabled={!panel.draft.trim()} onClick={send}><Send size={13} />提问</button>
        </div>
      </>}
    </section>
  )
}
