import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ArrowRight, Check, Code2, Eye, FolderOpen, Globe, Pencil, Plug, Plus, Server, Trash2, X } from 'lucide-react'
import { DEFAULT_PROJECT_ID, GENERAL_PROJECT_ID, type HostConfig, type Person, type Project } from '@shared/types'
import { Avatar } from './Avatars'
import { RemoteDirectoryDialog } from './RemoteDirectoryDialog'

function pathBasename(input: string): string {
  const cleaned = input.trim().replace(/[\\/]+$/, '')
  if (!cleaned) return ''
  const parts = cleaned.split(/[\\/]/)
  return parts[parts.length - 1] ?? ''
}

function ProjectHostPicker({
  hosts,
  hostId,
  onHostId,
  onAddRemoteHost,
  onEditRemoteHost,
  onRemoveRemoteHost,
  onConnectHost,
}: {
  hosts: HostConfig[]
  hostId: string
  onHostId: (next: string) => void
  onAddRemoteHost: () => void
  onEditRemoteHost: (host: HostConfig) => void
  onRemoveRemoteHost: (host: HostConfig) => void
  onConnectHost: (hostId: string) => Promise<void>
}) {
  const selected = hosts.find((h) => h.id === hostId) ?? hosts.find((h) => h.id === 'local') ?? hosts[0]
  return (
    <div className="project-host-picker">
      <div className="project-host-pills" role="radiogroup" aria-label="目录来源主机">
        {hosts.map((h) => {
          const active = (selected?.id ?? 'local') === h.id
          return (
            <button
              key={h.id}
              type="button"
              role="radio"
              aria-checked={active}
              className={`project-host-pill ${active ? 'active' : ''}`}
              onClick={() => onHostId(h.id)}
            >
              <span className={`host-live-dot ${h.status}`} />
              <span>{h.kind === 'local' ? '本机' : h.name}</span>
            </button>
          )
        })}
        <button type="button" className="project-host-pill is-add" onClick={onAddRemoteHost}>
          <Plus size={12} /> 远程主机
        </button>
      </div>
      {selected?.kind === 'remote' && (
        <div className="project-host-status-row">
          <span className="project-host-addr">
            <Server size={12} />
            {selected.address} ·{' '}
            {selected.status === 'connected' ? '已连接' : selected.status === 'connecting' ? '连接中…' : '未连接'}
          </span>
          <div className="project-host-row-actions">
            <button
              type="button"
              className={`host-conn-btn ${selected.status === 'connected' ? 'connected' : ''}`}
              disabled={selected.status === 'connecting'}
              onClick={() => void onConnectHost(selected.id)}
            >
              <Plug size={11} />
              {selected.status === 'connected' ? '断开' : selected.status === 'connecting' ? '连接中' : '连接'}
            </button>
            <button
              type="button"
              className="host-mini-btn"
              title="编辑远程主机"
              onClick={() => onEditRemoteHost(selected)}
            >
              <Pencil size={11} /> 编辑
            </button>
            <button
              type="button"
              className="host-mini-btn is-danger"
              title="删除远程主机"
              onClick={() => {
                onRemoveRemoteHost(selected)
                onHostId('local')
              }}
            >
              <Trash2 size={11} /> 删除
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export function CreateProjectDialog({
  open,
  onOpenChange,
  hosts,
  globalBots,
  onPickLocalDir,
  onAddRemoteHost,
  onEditRemoteHost,
  onRemoveRemoteHost,
  onConnectHost,
  onCreate,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  hosts: HostConfig[]
  globalBots: Person[]
  onPickLocalDir: () => Promise<string | null>
  onAddRemoteHost: () => void
  onEditRemoteHost: (host: HostConfig) => void
  onRemoveRemoteHost: (host: HostConfig) => void
  onConnectHost: (hostId: string) => Promise<void>
  onCreate: (input: { name: string; hostId?: string; rootPath?: string; botIds: string[] }) => Promise<void>
}) {
  const [name, setName] = useState('')
  const [hostId, setHostId] = useState('local')
  const [rootPath, setRootPath] = useState('')
  const [selectedBotIds, setSelectedBotIds] = useState<string[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [remoteBrowserOpen, setRemoteBrowserOpen] = useState(false)

  useEffect(() => {
    if (open) {
      setName('')
      setHostId('local')
      setRootPath('')
      setSelectedBotIds(globalBots.map((b) => b.id))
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
                项目作为第一层级，绑定代码根目录并按需引入主机中的跨项目全局 Bot。
              </Dialog.Description>
            </div>
            <Dialog.Close className="icon-btn" aria-label="关闭">
              <X size={18} />
            </Dialog.Close>
          </div>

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
            {selectedHost?.kind === 'remote' ? '远程项目目录（可选）' : '项目代码根目录（可选）'}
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
              <button
                type="button"
                className="button-secondary remote-browse-trigger"
                title="浏览远程主机目录"
                onClick={() => setRemoteBrowserOpen(true)}
              >
                <FolderOpen size={14} /> 浏览
              </button>
            ) : (
              <button
                type="button"
                className="button-secondary"
                title="选择本地目录"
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
              </button>
            )}
          </div>

          {globalBots.length > 0 && (
            <>
              <div className="field-label choose-label">
                引入跨项目全局 Bot <span>{selectedBotIds.length} 已选</span>
              </div>
              <div className="choose-members">
                {globalBots.map((b) => {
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
                        <small>{b.role} · 跨项目复用</small>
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

export function ProjectMemoryDialog({
  open,
  onOpenChange,
  projectName,
  memory,
  onChangeMemory,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectName: string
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
        <Dialog.Content className="dialog doc-dialog">
          <div className="dialog-head doc-dialog-head">
            <div>
              <Dialog.Title className="dialog-title-inline">
                {projectName} · 项目共享记忆（MEMORY.md）
              </Dialog.Title>
              <Dialog.Description>
                该项目下所有 Bot 共享的持久化记忆（支持群助手自动写入并实时同步）
              </Dialog.Description>
            </div>
            <Dialog.Close className="icon-btn" aria-label="关闭">
              <X size={18} />
            </Dialog.Close>
          </div>

          <div className="doc-dialog-toolbar">
            <span className="field-label" style={{ margin: 0 }}>
              projects / MEMORY.md
            </span>
            <div className="markdown-modes" role="group" aria-label="项目记忆视图">
              <button
                type="button"
                className={mode === 'preview' ? 'selected-tool' : ''}
                title="预览"
                aria-label="预览"
                aria-pressed={mode === 'preview'}
                onClick={() => setMode('preview')}
              >
                <Eye size={15} />
              </button>
              <button
                type="button"
                className={mode === 'source' ? 'selected-tool' : ''}
                title="编辑源码"
                aria-label="编辑源码"
                aria-pressed={mode === 'source'}
                onClick={() => setMode('source')}
              >
                <Code2 size={15} />
              </button>
            </div>
          </div>

          <div className="doc-dialog-body">
            {mode === 'preview' ? (
              <div className="markdown-preview doc-dialog-preview">
                {memory.trim() ? (
                  <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{memory}</ReactMarkdown>
                ) : (
                  <span className="markdown-empty">
                    暂无项目共享记忆。点击右上角代码图标编辑，或在群里 @群助手 帮你整理写入。
                  </span>
                )}
              </div>
            ) : (
              <textarea
                className="markdown-textarea doc-dialog-editor"
                value={memory}
                onChange={(e) => onChangeMemory(e.target.value)}
                placeholder="记录本项目的架构、目录、环境变量与团队共识…"
              />
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function ProjectSettingsDialog({
  open,
  onOpenChange,
  project,
  hosts,
  globalBots,
  onPickLocalDir,
  onAddRemoteHost,
  onEditRemoteHost,
  onRemoveRemoteHost,
  onConnectHost,
  onUpdateProject,
  onToggleBot,
  onDeleteProject,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  project: Project | undefined
  hosts: HostConfig[]
  globalBots: Person[]
  onPickLocalDir: () => Promise<string | null>
  onAddRemoteHost: () => void
  onEditRemoteHost: (host: HostConfig) => void
  onRemoveRemoteHost: (host: HostConfig) => void
  onConnectHost: (hostId: string) => Promise<void>
  onUpdateProject: (patch: { name?: string; hostId?: string; rootPath?: string }) => Promise<void>
  onToggleBot: (botId: string) => Promise<void>
  onDeleteProject: () => void
}) {
  const [name, setName] = useState('')
  const [hostId, setHostId] = useState('local')
  const [rootPath, setRootPath] = useState('')
  const [saving, setSaving] = useState(false)
  const [remoteBrowserOpen, setRemoteBrowserOpen] = useState(false)

  useEffect(() => {
    if (open && project) {
      setName(project.name)
      setHostId(project.hostId ?? 'local')
      setRootPath(project.rootPath ?? '')
      setRemoteBrowserOpen(false)
    }
  }, [open, project?.id])

  if (!project || project.kind !== 'project') return null

  const selectedHost = hosts.find((h) => h.id === hostId) ?? hosts[0]
  const dirty =
    name.trim() !== project.name ||
    hostId !== (project.hostId ?? 'local') ||
    rootPath.trim() !== (project.rootPath ?? '')
  const canDelete = project.id !== DEFAULT_PROJECT_ID && project.id !== GENERAL_PROJECT_ID

  const handleSave = async () => {
    setSaving(true)
    try {
      await onUpdateProject({ name: name.trim() || project.name, hostId, rootPath: rootPath.trim() })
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
                管理项目根目录与引入的跨项目全局 Bot。
              </Dialog.Description>
            </div>
            <Dialog.Close className="icon-btn" aria-label="关闭">
              <X size={18} />
            </Dialog.Close>
          </div>

          <div className="bot-fields">
            <label className="field-label" htmlFor="edit-proj-name">
              项目名称
              <input
                id="edit-proj-name"
                className="field-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <div className="field-label">
              目录来源主机
              <ProjectHostPicker
                hosts={hosts}
                hostId={hostId}
                onHostId={setHostId}
                onAddRemoteHost={onAddRemoteHost}
                onEditRemoteHost={onEditRemoteHost}
                onRemoveRemoteHost={onRemoveRemoteHost}
                onConnectHost={onConnectHost}
              />
            </div>
            <div className="field-label">
              {selectedHost?.kind === 'remote' ? '远程项目目录' : '代码根目录'}
              <div className="storage-dir-row">
                <input
                  id="edit-proj-path"
                  className="field-input mono-input"
                  placeholder={selectedHost?.kind === 'remote' ? '例如：/srv/project' : '留空则不绑定项目目录'}
                  value={rootPath}
                  onChange={(e) => setRootPath(e.target.value)}
                />
                {selectedHost?.kind === 'remote' ? (
                  <button
                    type="button"
                    className="button-secondary remote-browse-trigger"
                    title="浏览远程主机目录"
                    onClick={() => setRemoteBrowserOpen(true)}
                  >
                    <FolderOpen size={14} /> 浏览
                  </button>
                ) : (
                  <button
                    type="button"
                    className="button-secondary"
                    title="选择本地目录"
                    onClick={async () => {
                      const picked = await onPickLocalDir()
                      if (picked) setRootPath(picked)
                    }}
                  >
                    <FolderOpen size={14} />
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="group-settings-main">
            <div className="group-settings-label">
              <strong>引入跨项目全局 Bot</strong>
              <span>复用其 SOUL、模型与 Skills</span>
            </div>
            <div className="group-member-list">
              {globalBots.length > 0 ? (
                globalBots.map((b) => {
                  const inProj = project.botIds.includes(b.id)
                  return (
                    <div
                      className={`group-member-row ${inProj ? 'member-selected' : 'member-unselected'}`}
                      key={b.id}
                    >
                      <Avatar id={b.id} size="small" />
                      <span>
                        <strong className="item-name-row">
                          {b.name}
                          <span className="scope-pill is-global">
                            <Globe size={9} /> 全局
                          </span>
                        </strong>
                        <small>{b.role}</small>
                      </span>
                      <button
                        type="button"
                        className={`member-action-btn ${inProj ? 'is-remove' : 'is-add'}`}
                        onClick={() => void onToggleBot(b.id)}
                      >
                        {inProj ? (
                          '移出项目'
                        ) : (
                          <>
                            <Plus size={12} /> 引入
                          </>
                        )}
                      </button>
                    </div>
                  )
                })
              ) : (
                <p className="detail-empty-hint">暂无跨项目全局 Bot，可在「通用空间」或创建 Bot 时设为全局角色。</p>
              )}
            </div>
          </div>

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
