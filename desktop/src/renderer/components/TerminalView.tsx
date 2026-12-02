import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { RotateCw, TerminalSquare } from 'lucide-react'
import type { HostConfig } from '@shared/types'

export function TerminalView({
  host,
  botId,
  botName,
  tabId,
  tabTitle,
  engineLabel,
  cwd,
  branch,
}: {
  host: HostConfig
  botId: string
  botName: string
  tabId: string
  tabTitle: string
  engineLabel: string
  cwd: string
  branch?: string
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<'connecting' | 'connected' | 'disconnected' | 'error'>('connecting')
  const [errorMsg, setErrorMsg] = useState('')
  const [retrySeq, setRetrySeq] = useState(0)

  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    let disposed = false
    setStatus('connecting')
    setErrorMsg('')

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 12.5,
      lineHeight: 1.35,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
      theme: {
        background: '#0c0c0f',
        foreground: '#e4e4e7',
        cursor: '#7380ec',
        selectionBackground: 'rgba(115, 128, 236, 0.28)',
      },
    })
    const fitAddon = new FitAddon()
    term.loadAddon(fitAddon)
    term.open(el)
    fitAddon.fit()

    const unsubData = window.desktopApi.terminal.onData((ev) => {
      if (!disposed && ev.tabId === tabId) {
        term.write(ev.data)
      }
    })

    const unsubExit = window.desktopApi.terminal.onExit((ev) => {
      if (!disposed && ev.tabId === tabId) {
        setStatus('disconnected')
        term.writeln(`\r\n\x1b[90m[终端进程已退出 code=${ev.code ?? 0}]\x1b[0m`)
      }
    })

    const dataDisp = term.onData((data) => {
      window.desktopApi.terminal.write({ tabId, data })
    })

    const ro = new ResizeObserver(() => {
      if (disposed) return
      try {
        fitAddon.fit()
        window.desktopApi.terminal.resize({ tabId, cols: term.cols, rows: term.rows })
      } catch {
        // ignore resize during unmount
      }
    })
    ro.observe(el)

    void window.desktopApi.terminal
      .attach({ botId, tabId, cwd, cols: term.cols, rows: term.rows })
      .then((res) => {
        if (disposed) return
        if (res.connected) {
          setStatus('connected')
          term.focus()
        } else {
          setStatus('error')
          setErrorMsg(res.error || '无法连接终端')
          term.writeln(`\x1b[31m无法挂载终端：${res.error || '未知错误'}\x1b[0m`)
        }
      })
      .catch((err) => {
        if (disposed) return
        const msg = err instanceof Error ? err.message : String(err)
        setStatus('error')
        setErrorMsg(msg)
        term.writeln(`\x1b[31m终端初始化失败：${msg}\x1b[0m`)
      })

    return () => {
      disposed = true
      ro.disconnect()
      dataDisp.dispose()
      unsubData()
      unsubExit()
      term.dispose()
    }
  }, [host.id, botId, tabId, cwd, retrySeq])

  return (
    <div className="terminal-surface">
      <div className="terminal-bar">
        <TerminalSquare size={15} />
        <span>
          {host.name} · {botName} · {tabTitle} · {engineLabel}
        </span>
        <span className="terminal-cwd">
          {cwd}
          {branch ? ` (${branch})` : ''}
        </span>
        <span className={`terminal-status ${status}`}>
          {status === 'connected'
            ? host.kind === 'remote'
              ? 'SSH PTY 已连接'
              : '本地 PTY 已连接'
            : status === 'connecting'
              ? '正在连接…'
              : status === 'error'
                ? errorMsg || '连接失败'
                : '已断开'}
        </span>
        {(status === 'disconnected' || status === 'error') && (
          <button
            type="button"
            className="terminal-reconnect-btn"
            onClick={() => setRetrySeq((n) => n + 1)}
            title="重新连接终端"
          >
            <RotateCw size={12} /> 重连
          </button>
        )}
      </div>
      <div ref={containerRef} className="xterm-host" />
    </div>
  )
}
