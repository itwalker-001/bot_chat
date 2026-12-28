import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  AlertCircle,
  FileUp,
  FolderOpen,
  FolderPlus,
  GitBranch,
  HardDrive,
  Layers,
  Loader2,
  Server,
  Upload,
  X,
} from 'lucide-react'
import { deriveSourceNameFromGitUrl } from '@shared/project-artifacts'
import type { HostConfig, Project } from '@shared/types'
import { toast } from '../ui'

export type ArtifactImportTab = 'git' | 'linked' | 'files'

export interface ArtifactImportDialogProps {
  open: boolean
  initialTab?: ArtifactImportTab
  project: Project
  projectExecHost: HostConfig
  simpleMode?: boolean
  onClose: () => void
  onPickLocalDir: () => Promise<string | null>
  onImported: () => Promise<void>
}

const IMPORT_MODES: Array<{
  id: ArtifactImportTab
  label: string
  desc: string
  icon: typeof GitBranch
}> = [
  {
    id: 'git',
    label: 'Git 仓库',
    desc: '克隆原型/文档仓库，支持切分支与拉取',
    icon: GitBranch,
  },
  {
    id: 'linked',
    label: '关联目录',
    desc: '直连本机或远端目录，实时扫描更新',
    icon: FolderPlus,
  },
  {
    id: 'files',
    label: '导入文件',
    desc: '上传 HTML / MD / PDF 到托管目录',
    icon: Upload,
  },
]

export function ArtifactImportDialog({
  open,
  initialTab = 'git',
  project,
  projectExecHost,
  simpleMode = false,
  onClose,
  onPickLocalDir,
  onImported,
}: ArtifactImportDialogProps) {
  const [tab, setTab] = useState<ArtifactImportTab>(initialTab)
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState('')

  const [gitUrl, setGitUrl] = useState('')
  const [gitName, setGitName] = useState('')
  const [gitNameEdited, setGitNameEdited] = useState(false)
  const [gitBranch, setGitBranch] = useState('')

  const [linkedDir, setLinkedDir] = useState('')
  const [linkedName, setLinkedName] = useState('')
  const [linkedHostId, setLinkedHostId] = useState<string>('local')

  const [importName, setImportName] = useState('')
  const [isDragOver, setIsDragOver] = useState(false)

  const hasRemoteHost = projectExecHost.kind === 'remote'

  useEffect(() => {
    if (!open) return
    setTab(initialTab)
    setFormError('')
    setGitUrl('')
    setGitName('')
    setGitNameEdited(false)
    setGitBranch('')
    setLinkedDir('')
    setLinkedName('')
    setLinkedHostId('local')
    setImportName('')
    setIsDragOver(false)
  }, [open, initialTab, project.id])

  function switchTab(next: ArtifactImportTab) {
    if (submitting) return
    setTab(next)
    setFormError('')
  }

  async function handleAddGit(e: React.FormEvent) {
    e.preventDefault()
    if (!gitUrl.trim()) {
      setFormError('请输入 Git 仓库地址')
      return
    }
    setSubmitting(true)
    setFormError('')
    try {
      const res = await window.desktopApi.artifacts.addGit({
        projectId: project.id,
        gitUrl: gitUrl.trim(),
        name: gitName.trim() || undefined,
        branch: gitBranch.trim() || undefined,
      })
      if (!res.ok) {
        setFormError(res.error)
        return
      }
      if (!res.canceled) {
        toast.success(`已克隆「${res.item.source.name}」（扫描到 ${res.item.entries.length} 个产物）`)
        onClose()
        await onImported()
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  async function handleAddLinked(e: React.FormEvent) {
    e.preventDefault()
    if (!linkedDir.trim()) {
      setFormError('请选择或填写目录路径')
      return
    }
    setSubmitting(true)
    setFormError('')
    try {
      const res = await window.desktopApi.artifacts.addLinked({
        projectId: project.id,
        dirPath: linkedDir.trim(),
        hostId: linkedHostId,
        name: linkedName.trim() || undefined,
      })
      if (!res.ok) {
        setFormError(res.error)
        return
      }
      if (!res.canceled) {
        toast.success(`已关联目录「${res.item.source.name}」（扫描到 ${res.item.entries.length} 个产物）`)
        onClose()
        await onImported()
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  async function handleImportFiles(filePaths?: string[]) {
    setSubmitting(true)
    setFormError('')
    try {
      const res = await window.desktopApi.artifacts.importFiles({
        projectId: project.id,
        name: importName.trim() || undefined,
        filePaths: filePaths && filePaths.length > 0 ? filePaths : undefined,
      })
      if (!res.ok) {
        setFormError(res.error)
        return
      }
      if (!res.canceled) {
        toast.success(`已导入「${res.item.source.name}」`)
        onClose()
        await onImported()
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  function handleDropFiles(e: React.DragEvent<HTMLButtonElement>) {
    e.preventDefault()
    e.stopPropagation()
    setIsDragOver(false)
    if (submitting) return
    const files = Array.from(e.dataTransfer?.files ?? [])
    if (files.length === 0) return
    const paths: string[] = []
    for (const file of files) {
      try {
        const p = window.desktopApi.files.getPathForFile(file)
        if (p) paths.push(p)
      } catch {
        // ignore unreadable entries
      }
    }
    if (paths.length === 0) {
      setFormError('未能读取拖拽文件的本地路径，请点击按钮选择文件')
      return
    }
    void handleImportFiles(paths)
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && !submitting) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog artifact-import-dialog">
          <div className="dialog-head">
            <div className="artifact-import-head-main">
              <div className="artifact-import-head-title">
                <Layers size={16} />
                <Dialog.Title>导入外部资料源</Dialog.Title>
              </div>
              <Dialog.Description>
                {simpleMode
                  ? `导入到项目「${project.name}」，本项目所有会话均可直接预览、引用或生成网页外链。`
                  : `导入到项目「${project.name}」，所有项目会话与 Bot 均可直接预览、引用或生成网页外链。`}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button type="button" className="icon-btn" aria-label="关闭" disabled={submitting}>
                <X size={16} />
              </button>
            </Dialog.Close>
          </div>

          <div className="artifact-import-body">
            <div className="artifact-import-modes" role="tablist" aria-label="选择导入方式">
              {IMPORT_MODES.map((mode) => {
                const Icon = mode.icon
                const active = tab === mode.id
                return (
                  <button
                    key={mode.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`artifact-import-mode-card ${active ? 'is-active' : ''}`}
                    disabled={submitting}
                    onClick={() => switchTab(mode.id)}
                  >
                    <span className="artifact-import-mode-icon">
                      <Icon size={15} />
                    </span>
                    <strong>{mode.label}</strong>
                    <small>{mode.desc}</small>
                  </button>
                )
              })}
            </div>

            {tab === 'git' && (
              <form className="artifact-import-form" onSubmit={(e) => void handleAddGit(e)}>
                <div className="artifact-import-field">
                  <label className="field-label" htmlFor="import-git-url">
                    Git 仓库地址
                  </label>
                  <input
                    id="import-git-url"
                    className="field-input"
                    type="text"
                    autoFocus
                    value={gitUrl}
                    placeholder="https://gitlab.example.com/team/design-prototypes.git"
                    disabled={submitting}
                    onChange={(e) => {
                      const nextUrl = e.target.value
                      setGitUrl(nextUrl)
                      if (!gitNameEdited) {
                        setGitName(deriveSourceNameFromGitUrl(nextUrl))
                      }
                    }}
                  />
                </div>

                <div className="artifact-import-grid">
                  <div className="artifact-import-field">
                    <label className="field-label" htmlFor="import-git-name">
                      显示名称 <span className="field-optional">可选</span>
                    </label>
                    <input
                      id="import-git-name"
                      className="field-input"
                      type="text"
                      value={gitName}
                      placeholder="自动从仓库名推导"
                      disabled={submitting}
                      onChange={(e) => {
                        setGitName(e.target.value)
                        setGitNameEdited(e.target.value.trim().length > 0)
                      }}
                    />
                  </div>
                  <div className="artifact-import-field">
                    <label className="field-label" htmlFor="import-git-branch">
                      初始分支 <span className="field-optional">可选</span>
                    </label>
                    <input
                      id="import-git-branch"
                      className="field-input"
                      type="text"
                      value={gitBranch}
                      placeholder="留空使用默认分支"
                      disabled={submitting}
                      onChange={(e) => setGitBranch(e.target.value)}
                    />
                  </div>
                </div>

                <p className="artifact-import-tip">
                  将克隆到应用本地托管目录并自动识别 HTML 原型套件、Markdown 文档与 PDF；后续可在面板内一键拉取或切换分支。
                </p>

                {formError && (
                  <div className="artifact-import-error" role="alert">
                    <AlertCircle size={14} />
                    <span>{formError}</span>
                  </div>
                )}

                <div className="artifact-import-footer">
                  <button type="button" className="button-secondary" disabled={submitting} onClick={onClose}>
                    取消
                  </button>
                  <button type="submit" className="button-primary" disabled={submitting || !gitUrl.trim()}>
                    {submitting ? (
                      <>
                        <Loader2 size={14} className="spin-icon" /> 正在克隆并扫描…
                      </>
                    ) : (
                      <>
                        <GitBranch size={14} /> 克隆并扫描
                      </>
                    )}
                  </button>
                </div>
              </form>
            )}

            {tab === 'linked' && (
              <form className="artifact-import-form" onSubmit={(e) => void handleAddLinked(e)}>
                {hasRemoteHost && (
                  <div className="artifact-import-field">
                    <label className="field-label">目录所在主机</label>
                    <div className="artifact-import-host-pills">
                      <button
                        type="button"
                        className={linkedHostId === 'local' ? 'is-active' : ''}
                        disabled={submitting}
                        onClick={() => setLinkedHostId('local')}
                      >
                        <HardDrive size={13} />
                        <span>本机</span>
                      </button>
                      <button
                        type="button"
                        className={linkedHostId === projectExecHost.id ? 'is-active' : ''}
                        disabled={submitting}
                        onClick={() => setLinkedHostId(projectExecHost.id)}
                      >
                        <Server size={13} />
                        <span>{projectExecHost.name}</span>
                      </button>
                    </div>
                  </div>
                )}

                <div className="artifact-import-field">
                  <label className="field-label" htmlFor="import-linked-dir">
                    目录路径
                  </label>
                  <div className="input-with-btn">
                    <input
                      id="import-linked-dir"
                      className="field-input"
                      type="text"
                      autoFocus
                      value={linkedDir}
                      placeholder={linkedHostId === 'local' ? '选择或粘贴本地原型/文档目录' : '/home/user/docs'}
                      disabled={submitting}
                      onChange={(e) => setLinkedDir(e.target.value)}
                    />
                    {linkedHostId === 'local' && (
                      <button
                        type="button"
                        className="button-secondary"
                        disabled={submitting}
                        onClick={async () => {
                          const picked = await onPickLocalDir()
                          if (picked) setLinkedDir(picked)
                        }}
                      >
                        <FolderOpen size={13} />
                        <span>浏览</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="artifact-import-field">
                  <label className="field-label" htmlFor="import-linked-name">
                    显示名称 <span className="field-optional">可选</span>
                  </label>
                  <input
                    id="import-linked-name"
                    className="field-input"
                    type="text"
                    value={linkedName}
                    placeholder="留空默认使用目录名"
                    disabled={submitting}
                    onChange={(e) => setLinkedName(e.target.value)}
                  />
                </div>

                <p className="artifact-import-tip">
                  仅建立只读扫描关联，不会移动或修改原始目录中的文件；移除关联时也不会删除磁盘上的源文件。
                </p>

                {formError && (
                  <div className="artifact-import-error" role="alert">
                    <AlertCircle size={14} />
                    <span>{formError}</span>
                  </div>
                )}

                <div className="artifact-import-footer">
                  <button type="button" className="button-secondary" disabled={submitting} onClick={onClose}>
                    取消
                  </button>
                  <button type="submit" className="button-primary" disabled={submitting || !linkedDir.trim()}>
                    {submitting ? (
                      <>
                        <Loader2 size={14} className="spin-icon" /> 正在扫描目录…
                      </>
                    ) : (
                      <>
                        <FolderPlus size={14} /> 关联并扫描
                      </>
                    )}
                  </button>
                </div>
              </form>
            )}

            {tab === 'files' && (
              <div className="artifact-import-form">
                <div className="artifact-import-field">
                  <label className="field-label" htmlFor="import-files-name">
                    分组名称 <span className="field-optional">可选</span>
                  </label>
                  <input
                    id="import-files-name"
                    className="field-input"
                    type="text"
                    autoFocus
                    value={importName}
                    placeholder="例如：需求规格书 PDF / V2.0 评审原型"
                    disabled={submitting}
                    onChange={(e) => setImportName(e.target.value)}
                  />
                </div>

                <button
                  type="button"
                  className={`artifact-import-dropcard ${isDragOver ? 'is-drag-over' : ''}`}
                  disabled={submitting}
                  onClick={() => void handleImportFiles()}
                  onDragOver={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    if (!submitting && !isDragOver) setIsDragOver(true)
                  }}
                  onDragLeave={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    setIsDragOver(false)
                  }}
                  onDrop={handleDropFiles}
                >
                  <span className="artifact-import-dropcard-icon">
                    {submitting ? <Loader2 size={20} className="spin-icon" /> : <FileUp size={20} />}
                  </span>
                  <strong>
                    {submitting
                      ? '正在导入所选文件…'
                      : isDragOver
                        ? '松开鼠标立即导入文件'
                        : '点击选择或拖拽文件到此处'}
                  </strong>
                  <small>
                    {simpleMode
                      ? '将复制到项目托管目录，供本项目所有会话随时预览和引用'
                      : '将复制到项目托管目录，供全项目成员与 Bot 随时预览和引用'}
                  </small>
                  <span className="artifact-import-format-tags">
                    <span>.html</span>
                    <span>.md</span>
                    <span>.pdf</span>
                  </span>
                </button>

                {formError && (
                  <div className="artifact-import-error" role="alert">
                    <AlertCircle size={14} />
                    <span>{formError}</span>
                  </div>
                )}

                <div className="artifact-import-footer">
                  <button type="button" className="button-secondary" disabled={submitting} onClick={onClose}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="button-primary"
                    disabled={submitting}
                    onClick={() => void handleImportFiles()}
                  >
                    {submitting ? (
                      <>
                        <Loader2 size={14} className="spin-icon" /> 导入中…
                      </>
                    ) : (
                      <>
                        <Upload size={14} /> 选择文件导入
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
