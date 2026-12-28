import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Code2, Eye, FileText, X } from 'lucide-react'
import { WikiPages } from './WikiPages'
import { Tooltip } from './Tooltip'
import { renderMarkdownPre } from './MarkdownCodeBlock'

export function BotDocDialog({
  open,
  onOpenChange,
  botName,
  botId,
  activeKind,
  onChangeKind,
  soul,
  memory,
  onChangeDoc,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  botName: string
  botId: string
  activeKind: 'soul' | 'memory'
  onChangeKind: (kind: 'soul' | 'memory') => void
  soul: string
  memory: string
  onChangeDoc: (kind: 'soul' | 'memory', content: string) => void
}) {
  const [mode, setMode] = useState<'preview' | 'source'>('preview')

  useEffect(() => {
    if (open) setMode('preview')
  }, [open, activeKind])

  const value = activeKind === 'soul' ? soul : memory
  const fileName = activeKind === 'soul' ? 'SOUL.md' : 'MEMORY.md'

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className={`dialog doc-dialog${activeKind === 'memory' ? ' wiki-dialog' : ''}`}>
          <div className="dialog-head doc-dialog-head">
            <div>
              <Dialog.Title className="dialog-title-inline">
                <FileText size={16} />
                {botName} · {activeKind === 'soul' ? '角色设定' : '个人记忆'}
              </Dialog.Title>
              <Dialog.Description>
                {activeKind === 'soul' ? '角色设定文件' : '按主题保存的个人长期记忆'}
              </Dialog.Description>
            </div>
            <Dialog.Close className="icon-btn" aria-label="关闭">
              <X size={18} />
            </Dialog.Close>
          </div>

          <div className="doc-dialog-toolbar">
            <div className="doc-kind-tabs" role="tablist" aria-label="切换文档">
              <button
                type="button"
                role="tab"
                aria-selected={activeKind === 'soul'}
                className={activeKind === 'soul' ? 'active' : ''}
                onClick={() => onChangeKind('soul')}
              >
                SOUL.md
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeKind === 'memory'}
                className={activeKind === 'memory' ? 'active' : ''}
                onClick={() => onChangeKind('memory')}
              >
                MEMORY.md
              </button>
            </div>

            <div className="markdown-modes" role="group" aria-label="文档视图">
              <Tooltip content="预览"><button
                type="button"
                className={mode === 'preview' ? 'selected-tool' : ''}
                aria-label="预览"
                aria-pressed={mode === 'preview'}
                onClick={() => setMode('preview')}
              >
                <Eye size={15} />
              </button></Tooltip>
              <Tooltip content="编辑源码"><button
                type="button"
                className={mode === 'source' ? 'selected-tool' : ''}
                aria-label="编辑源码"
                aria-pressed={mode === 'source'}
                onClick={() => setMode('source')}
              >
                <Code2 size={15} />
              </button></Tooltip>
            </div>
          </div>

          <div className="doc-dialog-body">
            {activeKind === 'memory' ? (
              <WikiPages open={open} scope="bot" id={botId} mode={mode} onIndexChange={(text) => onChangeDoc('memory', text)} />
            ) : mode === 'preview' ? (
              <div className="markdown-preview doc-dialog-preview">
                {value.trim() ? (
                  <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{ pre: renderMarkdownPre }}>{value}</ReactMarkdown>
                ) : (
                  <span className="markdown-empty">暂无内容，点击右上角 &lt;/&gt; 编辑，或在聊天中让 Bot 写入记忆。</span>
                )}
              </div>
            ) : (
              <textarea
                className="field-textarea doc-dialog-editor mono-input"
                aria-label={`${fileName} 源码`}
                value={value}
                placeholder={`在此编写 ${fileName}，支持 Markdown...`}
                onChange={(e) => onChangeDoc(activeKind, e.target.value)}
              />
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
