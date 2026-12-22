import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Check, Copy, FolderOpen, Trash2, X } from 'lucide-react'
import { DEFAULT_PROJECT_ID, GENERAL_PROJECT_ID, type HostConfig, type Person, type Project } from '@shared/types'
import { Avatar } from './Avatars'
import { ProjectAvatarInput, ProjectHostPicker } from './ProjectFormFields'
import { RemoteDirectoryDialog } from './RemoteDirectoryDialog'
import { Tooltip } from './Tooltip'

export function ProjectSettingsDialog({
  open,
  onOpenChange,
  simpleMode = false,
  project,
  hosts,
  templateBots,
  onPickLocalDir,
  onAddRemoteHost,
  onEditRemoteHost,
  onRemoveRemoteHost,
  onConnectHost,
  onUpdateProject,
  onCloneTemplate,
  onDeleteProject,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  simpleMode?: boolean
  project: Project | undefined
  hosts: HostConfig[]
  templateBots: Person[]
  onPickLocalDir: () => Promise<string | null>
  onAddRemoteHost: () => void
  onEditRemoteHost: (host: HostConfig) => void
  onRemoveRemoteHost: (host: HostConfig) => void
  onConnectHost: (hostId: string) => Promise<void>
  onUpdateProject: (patch: { name?: string; hostId?: string; rootPath?: string; logo?: string }) => Promise<void>
  onCloneTemplate: (templateBotId: string) => Promise<void>
  onDeleteProject: () => void
}) {
  const [name, setName] = useState('')
  const [logo, setLogo] = useState('')
  const [hostId, setHostId] = useState('local')
  const [rootPath, setRootPath] = useState('')
  const [saving, setSaving] = useState(false)
  const [cloningId, setCloningId] = useState<string | null>(null)
  const [clonedIds, setClonedIds] = useState<Record<string, boolean>>({})
  const [remoteBrowserOpen, setRemoteBrowserOpen] = useState(false)

  useEffect(() => {
    if (open && project) {
      setName(project.name)
      setLogo(project.logo ?? '')
      setHostId(project.hostId ?? 'local')
      setRootPath(project.rootPath ?? '')
      setCloningId(null)
      setClonedIds({})
      setRemoteBrowserOpen(false)
    }
  }, [open, project?.id])

  if (!project || project.kind !== 'project') return null

  const selectedHost = hosts.find((h) => h.id === hostId) ?? hosts[0]
  const dirty =
    name.trim() !== project.name ||
    logo !== (project.logo ?? '') ||
    hostId !== (project.hostId ?? 'local') ||
    rootPath.trim() !== (project.rootPath ?? '')
  const canDelete = project.id !== DEFAULT_PROJECT_ID && project.id !== GENERAL_PROJECT_ID

  const handleSave = async () => {
    setSaving(true)
    try {
      await onUpdateProject({
        name: name.trim() || project.name,
        logo,
        hostId,
        rootPath: rootPath.trim(),
      })
      onOpenChange(false)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog project-settings-dialog">
          <div className="dialog-head">
            <div>
              <Dialog.Title>{project.name} · 项目设置</Dialog.Title>
              <Dialog.Description>
                {simpleMode
                  ? '管理项目头像、名称与代码根目录。'
                  : '管理项目头像、根目录，并可从 Bot 库复制独立 Bot 到本项目。'}
              </Dialog.Description>
            </div>
            <Dialog.Close className="icon-btn" aria-label="关闭">
              <X size={18} />
            </Dialog.Close>
          </div>

          <div className="project-settings-form">
            <div className="project-identity-row">
              <ProjectAvatarInput name={name || project.name} logo={logo} onChangeLogo={setLogo} />
              <div className="project-identity-name">
                <label className="field-label" htmlFor="edit-proj-name">
                  项目名称
                </label>
                <input
                  id="edit-proj-name"
                  className="field-input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
            </div>

            <div className="project-settings-field">
              <div className="field-label">目录来源主机</div>
              <ProjectHostPicker
                hosts={hosts}
                hostId={hostId}
                initialHostId={project.hostId ?? 'local'}
                locked
                onHostId={setHostId}
                onAddRemoteHost={onAddRemoteHost}
                onEditRemoteHost={onEditRemoteHost}
                onRemoveRemoteHost={onRemoveRemoteHost}
                onConnectHost={onConnectHost}
              />
            </div>

            <div className="project-settings-field">
              <label className="field-label" htmlFor="edit-proj-path">
                {selectedHost?.kind === 'remote' ? '远程项目目录' : '代码根目录'}
              </label>
              <div className="storage-dir-row">
                <input
                  id="edit-proj-path"
                  className="field-input mono-input"
                  placeholder={selectedHost?.kind === 'remote' ? '例如：/srv/project' : '留空则不绑定项目目录'}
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
                      if (picked) setRootPath(picked)
                    }}
                  >
                    <FolderOpen size={14} />
                  </button></Tooltip>
                )}
              </div>
            </div>
          </div>

          {!simpleMode && (
            <div className="group-settings-main">
              <div className="group-settings-label">
                <strong>从 Bot 库复制</strong>
                <span>复制其 SOUL、记忆、模型与 Skills 为本项目独立 Bot</span>
              </div>
              <div className="group-member-list">
                {templateBots.length > 0 ? (
                  templateBots.map((b) => {
                    const isCloning = cloningId === b.id
                    const justCloned = Boolean(clonedIds[b.id])
                    return (
                      <div className="group-member-row member-unselected" key={b.id}>
                        <Avatar id={b.id} size="small" />
                        <span>
                          <strong className="item-name-row">{b.name}</strong>
                          <small>{b.role}</small>
                        </span>
                        <button
                          type="button"
                          className="member-action-btn is-add"
                          disabled={isCloning}
                          onClick={async () => {
                            setCloningId(b.id)
                            try {
                              await onCloneTemplate(b.id)
                              setClonedIds((prev) => ({ ...prev, [b.id]: true }))
                            } finally {
                              setCloningId(null)
                            }
                          }}
                        >
                          {isCloning ? (
                            '复制中…'
                          ) : justCloned ? (
                            <>
                              <Check size={12} /> 已复制
                            </>
                          ) : (
                            <>
                              <Copy size={12} /> 复制到项目
                            </>
                          )}
                        </button>
                      </div>
                    )
                  })
                ) : (
                  <p className="detail-empty-hint">暂无 Bot，可在左侧「Bot 库」中创建。</p>
                )}
              </div>
            </div>
          )}

          <div className="group-settings-footer group-settings-footer-between">
            {canDelete ? (
              <button type="button" className="button-danger" onClick={onDeleteProject}>
                <Trash2 size={13} /> 删除项目
              </button>
            ) : (
              <span />
            )}
            <div className="group-settings-footer-actions">
              <Dialog.Close asChild>
                <button type="button" className="button-secondary">
                  关闭
                </button>
              </Dialog.Close>
              {dirty && (
                <button
                  type="button"
                  className="button-primary"
                  disabled={saving}
                  onClick={() => void handleSave()}
                >
                  {saving ? '保存中…' : '保存'}
                </button>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
      <RemoteDirectoryDialog
        open={remoteBrowserOpen}
        onOpenChange={setRemoteBrowserOpen}
        host={selectedHost}
        initialPath={rootPath}
        onSelect={(picked) => setRootPath(picked)}
      />
    </Dialog.Root>
  )
}
