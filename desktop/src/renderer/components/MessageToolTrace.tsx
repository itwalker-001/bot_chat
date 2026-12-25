import { memo, useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  FileText,
  FolderOpen,
  Info,
  Loader2,
  Pencil,
  Search,
  Terminal,
  Wrench,
} from 'lucide-react'
import type { Message } from '../../shared/types'

function ToolSemanticIcon({ name }: { name: string }) {
  const n = name.toLowerCase()
  if (n.includes('bash') || n.includes('shell') || n.includes('exec') || n.includes('command')) {
    return <Terminal size={12} />
  }
  if (n.includes('read') || n.includes('cat') || n.includes('view')) {
    return <FileText size={12} />
  }
  if (n.includes('edit') || n.includes('write') || n.includes('patch') || n.includes('replace')) {
    return <Pencil size={12} />
  }
  if (n.includes('grep') || n.includes('find') || n.includes('search') || n.includes('web')) {
    return <Search size={12} />
  }
  if (n === 'ls' || n.includes('dir') || n.includes('list')) {
    return <FolderOpen size={12} />
  }
  if (n.includes('code') || n.includes('mcp')) {
    return <Code2 size={12} />
  }
  return <Wrench size={12} />
}

export const MessageToolTrace = memo(function MessageToolTrace({
  message,
  expandedToolIds,
  onToggleTool,
}: {
  message: Message
  expandedToolIds: Record<string, boolean>
  onToggleTool: (toolId: string) => void
}) {
  const tools = message.tools
  const isRunning = Boolean(message.streaming)
  const [manualOpen, setManualOpen] = useState<boolean | null>(null)
  const prevRunningRef = useRef(isRunning)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (prevRunningRef.current && !isRunning) {
      setManualOpen(null)
    }
    prevRunningRef.current = isRunning
  }, [isRunning])

  const expanded = manualOpen ?? isRunning

  useEffect(() => {
    if (isRunning && expanded && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight
    }
  }, [isRunning, expanded, tools?.length])

  if (!tools?.length) return null

  const counts = new Map<string, number>()
  for (const t of tools) {
    counts.set(t.name, (counts.get(t.name) ?? 0) + 1)
  }
  const breakdown = Array.from(counts.entries())
    .slice(0, 3)
    .map(([name, cnt]) => (cnt > 1 ? `${name} ×${cnt}` : name))
    .join(' · ')
  const activeTool = [...tools].reverse().find((t) => t.status === 'running') ?? tools[tools.length - 1]
  const hasError = tools.some((t) => t.status === 'error')

  return (
    <div className={`trace-root ${isRunning ? 'is-running' : hasError ? 'is-done has-error' : 'is-done'}`}>
      <button
        type="button"
        className="trace-trigger"
        aria-expanded={expanded}
        onClick={() => setManualOpen((prev) => !(prev ?? isRunning))}
      >
        <span className="trace-trigger-icon">
          {isRunning ? (
            <Loader2 size={12} className="spin-icon" />
          ) : hasError ? (
            <AlertCircle size={12} />
          ) : (
            <Check size={12} />
          )}
        </span>
        <span className="trace-trigger-label">
          {isRunning ? (
            <>
              <span className="trace-shimmer">正在执行第 {tools.length} 步</span>
              <span className="trace-trigger-meta">
                <code>{activeTool.name}</code>
                {activeTool.target}
              </span>
            </>
          ) : (
            <>
              <span>{hasError ? `已执行 ${tools.length} 个步骤（含失败）` : `已执行 ${tools.length} 个步骤`}</span>
              {breakdown && <span className="trace-trigger-meta">{breakdown}</span>}
            </>
          )}
        </span>
        <span className="trace-trigger-chevron">
          {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </span>
      </button>

      {expanded && (
        <div ref={listRef} className={`trace-timeline ${isRunning ? 'is-capped' : ''}`}>
          {tools.map((tool) => {
            const isOpen = Boolean(expandedToolIds[tool.id])
            const stepRunning = isRunning && tool.status === 'running'
            const stepError = tool.status === 'error'
            const stepNotice = tool.status === 'notice'
            return (
              <div
                className={`trace-step ${stepRunning ? 'is-running' : ''} ${stepError ? 'is-error' : ''} ${stepNotice ? 'is-notice' : ''} ${isOpen ? 'is-open' : ''}`}
                key={tool.id}
              >
                <button type="button" className="trace-step-head" onClick={() => onToggleTool(tool.id)}>
                  <span className="trace-step-icon">
                    {stepRunning ? (
                      <Loader2 size={11} className="spin-icon" />
                    ) : stepError ? (
                      <AlertCircle size={11} />
                    ) : stepNotice ? (
                      <Info size={11} />
                    ) : (
                      <ToolSemanticIcon name={tool.name} />
                    )}
                  </span>
                  <code className="trace-step-name">{tool.name}</code>
                  <span className="trace-step-target">{tool.target}</span>
                  <span className="trace-step-chevron">
                    {isOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                  </span>
                </button>
                {isOpen && (
                  <>
                    <pre className="trace-step-output">{tool.output || '（无输出）'}</pre>
                    {stepError && (tool.errorHint || tool.name === '错误') && (
                      <div className="trace-step-error-footer">
                        {tool.errorHint && <span>{tool.errorHint}</span>}
                        <button
                          type="button"
                          className="trace-diag-link"
                          onClick={() => window.dispatchEvent(new CustomEvent('botchat:open-diagnostics'))}
                        >
                          查看诊断
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
})
