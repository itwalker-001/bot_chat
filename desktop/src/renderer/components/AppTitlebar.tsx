import { Bot, Copy, MessageSquare, Minus, Square, X } from 'lucide-react'
import type { UiMode } from '../store/ui-mode'
import { Tooltip } from './Tooltip'

export interface AppTitlebarProps {
  isMac: boolean
  winMaximized: boolean
  uiMode?: UiMode
  onToggleUiMode?: () => void
}

export function AppTitlebar({
  isMac,
  winMaximized,
  uiMode,
  onToggleUiMode,
}: AppTitlebarProps) {
  const isSimple = uiMode === 'simple'

  return (
    <div
      className={`window-titlebar ${isMac ? 'is-mac' : ''}`}
      onDoubleClick={() => void window.desktopApi.window.toggleMaximize()}
    >
      <div className="window-titlebar-brand">
        <img src="./bot-chat-logo.svg" alt="" className="window-titlebar-logo" />
        <span className="window-titlebar-name">Bot Chat</span>
        {uiMode && onToggleUiMode && (
          <>
            <span className="window-titlebar-sep" aria-hidden="true" />
            <div
              className="titlebar-mode-switch"
              role="radiogroup"
              aria-label="界面模式"
              onDoubleClick={(e) => e.stopPropagation()}
            >
              <Tooltip
                content={isSimple ? '切换到 Bot 模式' : 'Bot 模式'}
                description="多 Bot 协作、群聊与技能库"
                side="bottom"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={!isSimple}
                  aria-label={isSimple ? '切换到 Bot 模式' : 'Bot 模式'}
                  className={`titlebar-mode-option ${!isSimple ? 'is-active' : ''}`}
                  onClick={() => {
                    if (isSimple) onToggleUiMode()
                  }}
                >
                  <Bot size={12.5} />
                  <span>Bot</span>
                </button>
              </Tooltip>
              <Tooltip
                content={isSimple ? 'Chat 模式' : '切换到 Chat 模式'}
                description="专注单对话与 CLI 终端"
                side="bottom"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={isSimple}
                  aria-label={isSimple ? 'Chat 模式' : '切换到 Chat 模式'}
                  className={`titlebar-mode-option ${isSimple ? 'is-active' : ''}`}
                  onClick={() => {
                    if (!isSimple) onToggleUiMode()
                  }}
                >
                  <MessageSquare size={12.5} />
                  <span>Chat</span>
                </button>
              </Tooltip>
            </div>
          </>
        )}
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
