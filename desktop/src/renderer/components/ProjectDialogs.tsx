import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Code2, Eye, X } from 'lucide-react'
import { WikiPages } from './WikiPages'
import { Tooltip } from './Tooltip'

export { CreateProjectDialog } from './CreateProjectDialog'
export { ProjectSettingsDialog } from './ProjectSettingsDialog'

export function ProjectMemoryDialog({
  open,
  onOpenChange,
  projectName,
  projectId,
  memory: _memory,
  onChangeMemory,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectName: string
  projectId: string
  memory: string
  onChangeMemory: (content: string) => void
}) {
  const [mode, setMode] = useState<'preview' | 'source'>('preview')

  useEffect(() => {
    if (open) setMode('preview')
  }, [open])

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog doc-dialog wiki-dialog">
          <div className="dialog-head doc-dialog-head">
            <div>
              <Dialog.Title className="dialog-title-inline">
                {projectName} · 项目共享记忆
              </Dialog.Title>
              <Dialog.Description>
                供当前项目 Bot 共享的长期记忆
              </Dialog.Description>
            </div>
            <Dialog.Close className="icon-btn" aria-label="关闭">
              <X size={18} />
            </Dialog.Close>
          </div>

          <div className="doc-dialog-toolbar">
            <span className="field-label" style={{ margin: 0 }}>
              项目 Wiki
            </span>
            <div className="markdown-modes" role="group" aria-label="项目记忆视图">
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
            <WikiPages open={open} scope="project" id={projectId} mode={mode} onIndexChange={onChangeMemory} />
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
