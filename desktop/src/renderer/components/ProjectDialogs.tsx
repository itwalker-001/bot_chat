import { useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  ArrowRight,
  Camera,
  Check,
  ChevronDown,
  Code2,
  Copy,
  Eye,
  FolderOpen,
  Laptop,
  Pencil,
  Plug,
  Plus,
  RotateCcw,
  Server,
  Trash2,
  X,
} from 'lucide-react'
import { DEFAULT_PROJECT_ID, GENERAL_PROJECT_ID, type HostConfig, type Person, type Project } from '@shared/types'
import { Avatar } from './Avatars'
import { RemoteDirectoryDialog } from './RemoteDirectoryDialog'

function pathBasename(input: string): string {
  const cleaned = input.trim().replace(/[\\/]+$/, '')
  if (!cleaned) return ''
  const parts = cleaned.split(/[\\/]/)
  return parts[parts.length - 1] ?? ''
}

function computeInitials(name: string): string {
  const cleaned = name.trim().replace(/\s+/g, '')
  return Array.from(cleaned).slice(0, 2).join('').toUpperCase() || 'P'
}

function readLogoAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.onload = () => {
      const rawUrl = String(reader.result ?? '')
      if (!rawUrl || file.type === 'image/svg+xml') {
        resolve(rawUrl)
        return
      }
      const img = new Image()
      img.onload = () => {
        const maxDim = 160
        const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1))
        const w = Math.max(1, Math.round(img.width * scale))
        const h = Math.max(1, Math.round(img.height * scale))
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          resolve(rawUrl)
          return
        }
        ctx.drawImage(img, 0, 0, w, h)
        resolve(canvas.toDataURL('image/png'))
      }
      img.onerror = () => resolve(rawUrl)
      img.src = rawUrl
    }
    reader.readAsDataURL(file)
  })
}

function ProjectAvatarInput({
  name,
  logo,
  onChangeLogo,
}: {
  name: string
  logo: string
  onChangeLogo: (next: string) => void
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const initials = computeInitials(name)

  const handleFile = async (file?: File) => {
    if (!file) return
    try {
      const dataUrl = await readLogoAsDataUrl(file)
      if (dataUrl) onChangeLogo(dataUrl)
    } catch {
      // ignore invalid image
    }
  }

  return (
    <div className="project-avatar-field">
      <button
        type="button"
        className={`project-avatar-trigger ${logo ? 'has-logo' : ''}`}
        title="点击上传项目头像"
        aria-label="上传项目头像"
        onClick={() => fileRef.current?.click()}
      >
        {logo ? <img src={logo} alt="" /> : <span>{initials}</span>}
        <span className="project-avatar-overlay">
          <Camera size={14} />
        </span>
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/svg+xml"
        style={{ display: 'none' }}
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          void handleFile(file)
        }}
      />
      {logo && (
        <button
          type="button"
          className="project-avatar-reset"
          title="恢复文字头像"
          onClick={() => onChangeLogo('')}
        >
          <RotateCcw size={10} /> 恢复默认
        </button>
      )}
    </div>
  )
}

function ProjectHostPicker({
  hosts,
  hostId,
  initialHostId,
  locked = false,
  onHostId,
  onAddRemoteHost,
  onEditRemoteHost,
  onRemoveRemoteHost,
  onConnectHost,
}: {
  hosts: HostConfig[]
  hostId: string
  initialHostId?: string
  locked?: boolean
  onHostId: (next: string) => void
  onAddRemoteHost: () => void
  onEditRemoteHost: (host: HostConfig) => void
  onRemoveRemoteHost: (host: HostConfig) => void
  onConnectHost: (hostId: string) => Promise<void>
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const selected = hosts.find((h) => h.id === hostId) ?? hosts.find((h) => h.id === 'local') ?? hosts[0]
  const hostChanged = locked && initialHostId !== undefined && hostId !== initialHostId

  useEffect(() => {
    if (!menuOpen) return
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [menuOpen])

  return (
    <div className="project-host-picker" ref={wrapRef}>
      <div className="project-host-card">
        <div className="project-host-card-main">
          <span className={`host-live-dot ${selected?.status ?? 'connected'}`} />
          <div className="project-host-card-info">
            <span className="project-host-card-name">
              {selected?.kind === 'remote' ? <Server size={12} /> : <Laptop size={12} />}
              <strong>{selected?.kind === 'local' ? '本机' : selected?.name}</strong>
              <span className="project-host-card-state">
                {selected?.kind === 'local'
                  ? '本地文件系统'
                  : selected?.status === 'connected'
                    ? '已连接'
                    : selected?.status === 'connecting'
                      ? '连接中…'
                      : '未连接'}
              </span>
            </span>
            {selected?.kind === 'remote' && selected.address && (
              <span className="project-host-addr">{selected.address}</span>
            )}
          </div>
        </div>

        <div className="project-host-row-actions">
          {selected?.kind === 'remote' && (
            <button
              type="button"
              className={`host-conn-btn ${selected.status === 'connected' ? 'connected' : ''}`}
              disabled={selected.status === 'connecting'}
              onClick={() => void onConnectHost(selected.id)}
            >
              <Plug size={11} />
              {selected.status === 'connected' ? '断开' : selected.status === 'connecting' ? '连接中' : '连接'}
            </button>
          )}
          <button
            type="button"
            className={`host-mini-btn host-switch-trigger ${menuOpen ? 'open' : ''}`}
            aria-expanded={menuOpen}
            aria-haspopup="listbox"
            title={locked ? '切换目录来源主机' : '选择目录来源主机'}
            onClick={() => setMenuOpen((v) => !v)}
          >
            <span>{locked ? '更改' : '选择主机'}</span>
            <ChevronDown size={12} />
          </button>
        </div>
      </div>

      {menuOpen && (
        <div className="project-host-dropdown" role="listbox" aria-label="选择目录来源主机">
          {hosts.map((h) => {
            const active = (selected?.id ?? 'local') === h.id
            return (
              <div
                key={h.id}
                role="option"
                aria-selected={active}
                className={`project-host-option ${active ? 'active' : ''}`}
                onClick={() => {
                  onHostId(h.id)
                  setMenuOpen(false)
                }}
              >
                <span className={`host-live-dot ${h.status}`} />
                <div className="project-host-option-text">
                  <strong>{h.kind === 'local' ? '本机' : h.name}</strong>
                  <small>
                    {h.kind === 'local'
                      ? '本地目录'
                      : `${h.address ?? ''} · ${h.status === 'connected' ? '已连接' : h.status === 'connecting' ? '连接中' : '未连接'}`}
                  </small>
                </div>
                {h.kind === 'remote' && (
                  <div className="project-host-option-ops" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className="icon-btn-xs"
                      title="编辑远程主机"
                      onClick={() => {
                        setMenuOpen(false)
                        onEditRemoteHost(h)
                      }}
                    >
                      <Pencil size={11} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn-xs is-danger"
                      title="删除远程主机"
                      onClick={() => {
                        setMenuOpen(false)
                        onRemoveRemoteHost(h)
                        if (h.id === hostId) onHostId('local')
                      }}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                )}
                {active && <Check size={13} className="project-host-option-check" />}
              </div>
            )
          })}
          <button
            type="button"
            className="project-host-option is-add"
            onClick={() => {
              setMenuOpen(false)
              onAddRemoteHost()
            }}
          >
            <Plus size={12} />
            <span>新增远程 SSH 主机…</span>
          </button>
        </div>
      )}

      {hostChanged && (
        <span className="project-host-change-hint">已更改目录来源主机，保存后生效，请确认下方项目目录有效。</span>
      )}
    </div>
  )
}

export function CreateProjectDialog({
  open,
  onOpenChange,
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
      setSelectedBotIds(templateBots.map((b) => b.id))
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

          {templateBots.length > 0 && (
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
                管理项目头像、根目录，并可从 Bot 库复制独立 Bot 到本项目。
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
