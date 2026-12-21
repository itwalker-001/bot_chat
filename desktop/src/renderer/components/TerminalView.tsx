import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { RotateCw, TerminalSquare } from 'lucide-react'
import type { HostConfig } from '@shared/types'
import { workingDirLabels, type WorkingDirSource } from '@shared/bot-cwd'
import type { ConfirmDialogState } from './BotSkillsDialog'
import { Tooltip } from './Tooltip'

export function TerminalView({
  host,
  botId,
  botName,
  tabId,
  tabTitle,
  engineLabel,
  cwd,
  source,
  onFollowBot,
  onRequestConfirm,
  branch,
  visible = true,
}: {
  host: HostConfig
  botId: string
  botName: string
  tabId: string
  tabTitle: string
  engineLabel: string
  cwd: string
  source: WorkingDirSource
  onFollowBot: () => Promise<void>
  onRequestConfirm: (dialog: ConfirmDialogState) => void
  branch?: string
  visible?: boolean
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const roRef = useRef<ResizeObserver | null>(null)
  const fitRef = useRef<(() => void) | null>(null)
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const [status, setStatus] = useState<'connecting' | 'connected' | 'disconnected' | 'error'>('connecting')
  const [errorMsg, setErrorMsg] = useState('')
  const [pasteNotice, setPasteNotice] = useState<{ text: string; title?: string; isError?: boolean } | null>(null)
  const [retrySeq, setRetrySeq] = useState(0)
  const [startedCwd, setStartedCwd] = useState(cwd)
  const pendingDirectory = status === 'connected' && startedCwd !== cwd
  const restart = () => onRequestConfirm({
    title: '在新目录重启终端？',
    description: `将结束当前终端及其中正在执行的命令，重新进入 ${cwd}。`,
    confirmLabel: '重启终端',
    onConfirm: async () => {
      await window.desktopApi.terminal.detach({ tabId })
      setRetrySeq((n) => n + 1)
    },
  })
  const pasteTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (pasteTimerRef.current) window.clearTimeout(pasteTimerRef.current)
    }
  }, [])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    let disposed = false
    let pasting = false
    setStatus('connecting')
    setErrorMsg('')

    const showNotice = (text: string, options?: { title?: string; isError?: boolean }) => {
      if (disposed) return
      setPasteNotice({ text, title: options?.title, isError: options?.isError })
      if (pasteTimerRef.current) window.clearTimeout(pasteTimerRef.current)
      pasteTimerRef.current = window.setTimeout(() => {
        if (!disposed) setPasteNotice(null)
      }, 3200)
    }

    const term = new Terminal({
      cursorBlink: visibleRef.current,
      scrollback: 1500,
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
    termRef.current = term

    const handleClipboardPaste = async () => {
      if (disposed || pasting) return
      pasting = true
      try {
        const res = await window.desktopApi.terminal.pasteClipboard({ hostId: host.id, tabId })
        if (disposed) return
        if (res.kind === 'image') {
          const formatted = /\s/.test(res.path) ? `"${res.path}"` : res.path
          term.paste(formatted)
          showNotice(`已上传截图：${res.fileName}`, {
            title: `已填入并复制路径：${res.path}`,
          })
        } else if (res.kind === 'text') {
          term.paste(res.text)
        } else if (res.kind === 'error') {
          showNotice(`截图上传失败：${res.error}`, { isError: true })
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        showNotice(`截图上传失败：${msg}`, { isError: true })
      } finally {
        pasting = false
      }
    }

    const copySelection = async () => {
      const text = term.getSelection()
      if (!text) return
      try {
        await navigator.clipboard.writeText(text)
        if (disposed) return
        term.clearSelection()
        showNotice(`已复制 ${text.length} 个字符`)
      } catch (err) {
        if (disposed) return
        const msg = err instanceof Error ? err.message : String(err)
        showNotice(`复制失败：${msg}`, { isError: true })
      }
    }

    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== 'keydown') return true
      const key = ev.key.toLowerCase()

      // 桌面端约定：Ctrl+C / Cmd+C 只用于复制选区，绝不把 ^C 发给远端；
      // 需要中断远端命令时用标题栏的「发送 ^C」按钮。
      const isCopyShortcut =
        key === 'c' &&
        ((ev.metaKey && !ev.ctrlKey && !ev.altKey) ||
          (ev.ctrlKey && !ev.altKey && !ev.metaKey))
      if (isCopyShortcut) {
        ev.preventDefault()
        if (!ev.repeat) {
          void copySelection()
        }
        return false
      }

      const isPasteShortcut =
        key === 'v' &&
        ((ev.ctrlKey && !ev.altKey && !ev.metaKey) || (ev.metaKey && !ev.ctrlKey && !ev.altKey))
      if (!isPasteShortcut) return true
      ev.preventDefault()
      if (!ev.repeat) {
        void handleClipboardPaste()
      }
      return false
    })

    const onDomPaste = (ev: ClipboardEvent) => {
      const items = Array.from(ev.clipboardData?.items ?? [])
      const hasImage = items.some((item) => item.kind === 'file' && item.type.startsWith('image/'))
      if (!hasImage) return
      ev.preventDefault()
      ev.stopPropagation()
      void handleClipboardPaste()
    }
    el.addEventListener('paste', onDomPaste, true)

    const unsubData = window.desktopApi.terminal.onData((ev) => {
      if (!disposed && ev.tabId === tabId) {
        term.write(ev.data)
      }
    })

    let connected = false
    const unsubExit = window.desktopApi.terminal.onExit((ev) => {
      if (!disposed && ev.tabId === tabId) {
        connected = false
        setStatus('disconnected')
        term.writeln(`\r\n\x1b[90m[终端进程已退出 code=${ev.code ?? 0}]\x1b[0m`)
      }
    })

    const dataDisp = term.onData((data) => {
      window.desktopApi.terminal.write({ tabId, data })
    })

    let sentCols = term.cols
    let sentRows = term.rows
    const fit = () => {
      if (disposed || !el.isConnected || !el.clientWidth || !el.clientHeight) return
      fitAddon.fit()
      if (connected && (sentCols !== term.cols || sentRows !== term.rows)) {
        sentCols = term.cols
        sentRows = term.rows
        window.desktopApi.terminal.resize({ tabId, cols: sentCols, rows: sentRows })
      }
    }
    const ro = new ResizeObserver(fit)
    roRef.current = ro
    fitRef.current = fit
    if (visibleRef.current) {
      ro.observe(el)
    }

    // Skip the discarded setup pass under React StrictMode.
    void Promise.resolve()
      .then(() => {
        if (disposed) return
        sentCols = term.cols
        sentRows = term.rows
        // The main process resolves the current persisted tab/Bot/project settings.
        return window.desktopApi.terminal.attach({ botId, tabId, cols: sentCols, rows: sentRows })
      })
      .then((res) => {
        if (disposed || !res) return
        if (res.connected) {
          connected = true
          setStartedCwd(res.cwd)
          setStatus('connected')
          fit()
          if (el.isConnected && el.clientWidth && el.clientHeight) term.focus()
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
      el.removeEventListener('paste', onDomPaste, true)
      ro.disconnect()
      roRef.current = null
      fitRef.current = null
      dataDisp.dispose()
      unsubData()
      unsubExit()
      termRef.current = null
      term.dispose()
    }
  }, [host.id, botId, tabId, retrySeq])

  // Pause cursor blink & ResizeObserver while the terminal tab is parked off-DOM.
  useEffect(() => {
    const term = termRef.current
    const el = containerRef.current
    const ro = roRef.current
    if (!term) return
    term.options.cursorBlink = visible
    if (!visible) {
      ro?.disconnect()
      return
    }
    if (ro && el) ro.observe(el)
    const raf = requestAnimationFrame(() => fitRef.current?.())
    return () => cancelAnimationFrame(raf)
  }, [visible])

  return (
    <div className="terminal-surface">
      <div className="terminal-bar">
        <TerminalSquare size={15} />
        <span>
          {host.name} · {botName} · {tabTitle} · {engineLabel}
        </span>
        <span className="terminal-cwd" title={pendingDirectory ? `启动目录：${startedCwd} · 下次启动：${cwd}` : `启动目录：${cwd}`}>
          {pendingDirectory ? `启动目录：${startedCwd}` : `${workingDirLabels[source]}：${cwd}`}
          {!pendingDirectory && branch ? ` (${branch})` : ''}
        </span>
        {source === 'tab' && <button type="button" className="terminal-reconnect-btn"
          onClick={() => void onFollowBot().catch((err) => setPasteNotice({ text: String(err), isError: true }))}>
          恢复跟随 Bot
        </button>}
        {pendingDirectory && <button type="button" className="terminal-reconnect-btn" title={cwd} onClick={restart}>
          目录已变更 · 重启
        </button>}
        {pasteNotice && (
          <Tooltip content={pasteNotice.title || pasteNotice.text}><span
            className={`terminal-paste-notice${pasteNotice.isError ? ' error' : ''}`}

          >
            {pasteNotice.text}
          </span></Tooltip>
        )}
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
        {status === 'connected' && (
          <Tooltip content="向终端发送 Ctrl+C，中断远端当前命令"><button
            type="button"
            className="terminal-reconnect-btn"
            onClick={() => {
              window.desktopApi.terminal.write({ tabId, data: '\x03' })
              termRef.current?.focus()
            }}

          >
            发送 ^C
          </button></Tooltip>
        )}
        {(status === 'disconnected' || status === 'error') && (
          <Tooltip content="重新连接终端"><button
            type="button"
            className="terminal-reconnect-btn"
            onClick={() => setRetrySeq((n) => n + 1)}

          >
            <RotateCw size={12} /> 重连
          </button></Tooltip>
        )}
      </div>
      <div ref={containerRef} className="xterm-host" />
    </div>
  )
}
