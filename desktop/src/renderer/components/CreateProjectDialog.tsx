import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowRight, Check, FolderOpen, X } from 'lucide-react'
import type { HostConfig, Person } from '@shared/types'
import { Avatar } from './Avatars'
import { ProjectAvatarInput, ProjectHostPicker, pathBasename } from './ProjectFormFields'
import { RemoteDirectoryDialog } from './RemoteDirectoryDialog'
import { Tooltip } from './Tooltip'

export function CreateProjectDialog({
  open,
  onOpenChange,
  simpleMode = false,
  hosts,
  templateBots,
  onPickLocalDir,
  onAddRemoteHost,
  onEditRemoteHost,
  onRemoveRemoteHost,
  onConnectHost,
  onCreate,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  simpleMode?: boolean
  hosts: HostConfig[]
  templateBots: Person[]
  onPickLocalDir: () => Promise<string | null>
  onAddRemoteHost: () => void
  onEditRemoteHost: (host: HostConfig) => void
  onRemoveRemoteHost: (host: HostConfig) => void
  onConnectHost: (hostId: string) => Promise<void>
  onCreate: (input: { name: string; hostId?: string; rootPath?: string; logo?: string; botIds: string[] }) => Promise<void>
}) {
  const [name, setName] = useState('')
  const [logo, setLogo] = useState('')
  const [hostId, setHostId] = useState('local')
  const [rootPath, setRootPath] = useState('')
  const [selectedBotIds, setSelectedBotIds] = useState<string[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [remoteBrowserOpen, setRemoteBrowserOpen] = useState(false)

  useEffect(() => {
    if (open) {
      setName('')
      setLogo('')
      setHostId('local')
      setRootPath('')
      setSelectedBotIds(simpleMode ? [] : templateBots.map((b) => b.id))
      setRemoteBrowserOpen(false)
    }
  }, [open])

  const selectedHost = hosts.find((h) => h.id === hostId) ?? hosts[0]

  const handleSubmit = async () => {
    if (!name.trim()) return
    setSubmitting(true)
    try {
      await onCreate({
        name: name.trim(),
        hostId,
        rootPath: rootPath.trim() || undefined,
        logo: logo || undefined,
        botIds: selectedBotIds,
      })
      onOpenChange(false)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog">
          <div className="dialog-head">
            <div>
              <Dialog.Title>新建项目空间</Dialog.Title>
              <Dialog.Description>
                项目作为第一层级，绑定代码根目录并从 Bot 库复制一份独立的项目 Bot 团队。
              </Dialog.Description>
            </div>
            <Dialog.Close className="icon-btn" aria-label="关闭">
              <X size={18} />
            </Dialog.Close>
          </div>

          <div className="project-identity-row">
            <ProjectAvatarInput name={name} logo={logo} onChangeLogo={setLogo} />
            <div className="project-identity-name">
              <label className="field-label" htmlFor="new-proj-name">
                项目名称
              </label>
              <input
                id="new-proj-name"
                className="field-input"
                placeholder="例如：支付网关服务"
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && name.trim()) void handleSubmit()
                }}
              />
            </div>
          </div>

          <div className="field-label choose-label">目录来源主机</div>
          <ProjectHostPicker
            hosts={hosts}
            hostId={hostId}
            onHostId={setHostId}
            onAddRemoteHost={onAddRemoteHost}
            onEditRemoteHost={onEditRemoteHost}
            onRemoveRemoteHost={onRemoveRemoteHost}
            onConnectHost={onConnectHost}
          />

          <label className="field-label choose-label" htmlFor="new-proj-path">
            {selectedHost?.kind === 'remote' ? '远程项目目录' : '项目代码根目录'}
            <span className="field-optional">可选</span>
          </label>
          <div className="storage-dir-row">
            <input
              id="new-proj-path"
              className="field-input mono-input"
              placeholder={
                selectedHost?.kind === 'remote' ? '例如：/srv/payment-gateway' : '例如：~/projects/payment-gateway'
              }
              value={rootPath}
              onChange={(e) => setRootPath(e.target.value)}
            />
            {selectedHost?.kind === 'remote' ? (
              <Tooltip content="浏览远程主机目录"><button
                type="button"
                className="button-secondary remote-browse-trigger"
                onClick={() => setRemoteBrowserOpen(true)}
              >
                <FolderOpen size={14} /> 浏览
              </button></Tooltip>
            ) : (
              <Tooltip content="选择本地目录"><button
                type="button"
                className="button-secondary"
                onClick={async () => {
                  const picked = await onPickLocalDir()
                  if (picked) {
                    setRootPath(picked)
                    if (!name.trim()) {
                      const base = pathBasename(picked)
                      if (base) setName(base)
                    }
                  }
                }}
              >
                <FolderOpen size={14} />
              </button></Tooltip>
            )}
          </div>

          {!simpleMode && templateBots.length > 0 && (
            <>
              <div className="field-label choose-label">
                从 Bot 库复制 <span>{selectedBotIds.length} 已选</span>
              </div>
              <div className="choose-members">
                {templateBots.map((b) => {
                  const chosen = selectedBotIds.includes(b.id)
                  return (
                    <button
                      key={b.id}
                      type="button"
                      className={`choose-member ${chosen ? 'chosen' : ''}`}
                      onClick={() =>
                        setSelectedBotIds((ids) =>
                          ids.includes(b.id) ? ids.filter((x) => x !== b.id) : [...ids, b.id],
                        )
                      }
                    >
                      <Avatar id={b.id} />
                      <span>
                        <strong>{b.name}</strong>
                        <small>{b.role} · 复制到新项目</small>
                      </span>
                      <span className="check-square">{chosen && <Check size={14} />}</span>
                    </button>
                  )
                })}
              </div>
            </>
          )}

          <div className="dialog-actions">
            <Dialog.Close asChild>
              <button type="button" className="button-secondary">
                取消
              </button>
            </Dialog.Close>
            <button
              type="button"
              className="button-primary"
              disabled={submitting || !name.trim()}
              onClick={() => void handleSubmit()}
            >
              {submitting ? '创建中…' : '创建项目'}
              <ArrowRight size={15} />
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
      <RemoteDirectoryDialog
        open={remoteBrowserOpen}
        onOpenChange={setRemoteBrowserOpen}
        host={selectedHost}
        initialPath={rootPath}
        onSelect={(picked) => {
          setRootPath(picked)
          if (!name.trim()) {
            const base = pathBasename(picked)
            if (base) setName(base)
          }
        }}
      />
    </Dialog.Root>
  )
}
