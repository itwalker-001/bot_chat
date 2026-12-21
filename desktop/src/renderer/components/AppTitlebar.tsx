import { Copy, Minus, Square, X } from 'lucide-react'
import { Tooltip } from './Tooltip'

export interface AppTitlebarProps {
  isMac: boolean
  winMaximized: boolean
  projectLabel?: string
}

export function AppTitlebar({ isMac, winMaximized, projectLabel }: AppTitlebarProps) {
  return (
    <div
      className={`window-titlebar ${isMac ? 'is-mac' : ''}`}
      onDoubleClick={() => void window.desktopApi.window.toggleMaximize()}
    >
      <div className="window-titlebar-brand">
        <img src="./bot-chat-logo.svg" alt="" className="window-titlebar-logo" />
        <span className="window-titlebar-name">Bot Chat</span>
        {projectLabel && <span className="window-titlebar-context">· {projectLabel}</span>}
      </div>
      {!isMac && (
        <div className="window-controls">
          <Tooltip content="最小化">
            <button
              type="button"
              className="window-ctrl-btn"
              aria-label="最小化"
              onClick={() => void window.desktopApi.window.minimize()}
            >
              <Minus size={14} strokeWidth={1.75} />
            </button>
          </Tooltip>
          <Tooltip content={winMaximized ? '还原窗口' : '最大化'}>
            <button
              type="button"
              className="window-ctrl-btn"
              aria-label={winMaximized ? '还原窗口' : '最大化'}
              onClick={() => void window.desktopApi.window.toggleMaximize()}
            >
              {winMaximized ? <Copy size={12} strokeWidth={1.75} /> : <Square size={12} strokeWidth={1.75} />}
            </button>
          </Tooltip>
          <Tooltip content="关闭">
            <button
              type="button"
              className="window-ctrl-btn is-close"
              aria-label="关闭"
              onClick={() => void window.desktopApi.window.close()}
            >
              <X size={15} strokeWidth={1.75} />
            </button>
          </Tooltip>
        </div>
      )}
    </div>
  )
}
