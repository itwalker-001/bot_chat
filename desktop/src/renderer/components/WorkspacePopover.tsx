import { useEffect, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import {
  ChevronDown,
  FolderGit2,
  FolderOpen,
  GitBranch,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import type { GitRepoInfo } from '@shared/ipc'
import type { DirectTab, HostConfig } from '@shared/types'
import { RemoteDirectoryDialog } from './RemoteDirectoryDialog'
import { Tooltip } from './Tooltip'

export function WorkspacePopover({
  tab,
  boundCwd,
  activeHost,
  onPickLocalDir,
  onUpdateTab,
  onOpenWorktreeInNewTab,
}: {
  tab: DirectTab
  boundCwd: string
  activeHost: HostConfig
  onPickLocalDir: () => Promise<string | null>
  onUpdateTab: (next: DirectTab) => Promise<void>
  onOpenWorktreeInNewTab: (worktreePath: string, branch: string) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [repoInfo, setRepoInfo] = useState<GitRepoInfo | null>(null)
  const [inspecting, setInspecting] = useState(false)
  const [newDirectory, setNewDirectory] = useState('')
  const [creating, setCreating] = useState(false)
  const [wtError, setWtError] = useState('')
  const [removingPath, setRemovingPath] = useState<string | null>(null)
  const [remoteBrowserOpen, setRemoteBrowserOpen] = useState(false)

  const inspectRepo = async (cwd: string) => {
    if (!cwd.trim()) {
      setRepoInfo(null)
      return
    }
    setInspecting(true)
    setWtError('')
    try {
      const info = await window.desktopApi.git.inspect(cwd)
      setRepoInfo(info)
      if (info.isGitRepo && info.currentBranch && info.currentBranch !== 'HEAD' && !tab.branch) {
        await onUpdateTab({ ...tab, cwd, branch: info.currentBranch })
      }
    } catch {
      setRepoInfo(null)
    } finally {
      setInspecting(false)
    }
  }

  useEffect(() => {
    if (open && boundCwd) {
      void inspectRepo(boundCwd)
    } else if (!boundCwd) {
      setRepoInfo(null)
    }
  }, [open, boundCwd])

  const handleCreateWorktree = async (openInNewTab: boolean) => {
    if (!boundCwd || !newDirectory.trim()) return
    setCreating(true)
    setWtError('')
    try {
      const res = await window.desktopApi.git.createWorktree({
        repoCwd: boundCwd,
        directoryName: newDirectory.trim(),
      })
      if (!res.ok || !res.worktreePath) {
        setWtError(res.error || '创建 Worktree 失败')
        return
      }
      setNewDirectory('')
      if (openInNewTab) {
        await onOpenWorktreeInNewTab(res.worktreePath, '')
        setOpen(false)
      } else {
        await onUpdateTab({ ...tab, cwd: res.worktreePath, branch: undefined })
        await inspectRepo(res.worktreePath)
      }
    } finally {
      setCreating(false)
    }
  }

  const handleRemoveWorktree = async (worktreePath: string) => {
    if (!repoInfo?.repoRoot) return
    setRemovingPath(worktreePath)
    setWtError('')
    try {
      const res = await window.desktopApi.git.removeWorktree({
        repoCwd: repoInfo.repoRoot,
        worktreePath,
        force: true,
      })
      if (!res.ok) {
        setWtError(res.error || '清理 Worktree 失败')
        return
      }
      // If current tab was bound to the removed worktree, fall back to main repo root
      if (boundCwd && worktreePath.endsWith(boundCwd.replace(/^~/, ''))) {
        await onUpdateTab({ ...tab, cwd: repoInfo.repoRoot, branch: repoInfo.currentBranch || '' })
      }
      await inspectRepo(repoInfo.repoRoot)
    } finally {
      setRemovingPath(null)
    }
  }

  const isCurrentManagedWorktree = Boolean(boundCwd && boundCwd.includes('.bot-chat-worktrees'))

  return (
    <>
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tooltip content="按需为当前会话绑定项目工作目录与 Git Worktree">
        <Popover.Trigger asChild>
          <button type="button" className="workspace-pill">
            <FolderGit2 size={13} />
            <code>{boundCwd || '未绑定工作目录'}</code>
            {tab.branch && (
              <span className={isCurrentManagedWorktree ? 'branch-tag worktree-tag' : 'branch-tag'}>
                <GitBranch size={11} />
                {tab.branch}
              </span>
            )}
            <ChevronDown size={12} />
          </button>
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content className="workspace-popover worktree-popover" align="start" sideOffset={6}>
          <div className="model-popover-head">
            <strong>会话工作目录 / Git Worktree</strong>
            <span>{isCurrentManagedWorktree ? '隔离 Worktree' : '仅当前标签'}</span>
          </div>

          <label className="field-label" htmlFor={`cwd-${tab.id}`}>
            项目目录<span className="field-optional">可选</span>
          </label>
          <div className="storage-dir-row">
            <input
              id={`cwd-${tab.id}`}
              className="field-input mono-input"
              placeholder="留空则不绑定项目目录"
              value={tab.cwd ?? ''}
              onChange={(e) => void onUpdateTab({ ...tab, cwd: e.target.value })}
            />
            {activeHost.kind === 'remote' ? (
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
                    await onUpdateTab({ ...tab, cwd: picked })
                    await inspectRepo(picked)
                  }
                }}
              >
                <FolderOpen size={14} />
              </button></Tooltip>
            )}
          </div>

          <label className="field-label choose-label" htmlFor={`branch-${tab.id}`}>
            Git 分支标识<span className="field-optional">可选</span>
            <input
              id={`branch-${tab.id}`}
              className="field-input mono-input"
              placeholder="例如：feat/login-flow"
              value={tab.branch ?? ''}
              onChange={(e) => void onUpdateTab({ ...tab, branch: e.target.value })}
            />
          </label>

          {boundCwd && (
            <div className="worktree-section">
              <div className="worktree-section-head">
                <strong>Git Worktree 并行隔离</strong>
                <Tooltip content="刷新 Git 状态"><button
                  type="button"
                  className="icon-btn worktree-refresh-btn"
                  disabled={inspecting}
                  onClick={() => void inspectRepo(boundCwd)}
                >
                  <RefreshCw size={12} className={inspecting ? 'spin-icon' : ''} />
                </button></Tooltip>
              </div>

              {inspecting ? (
                <small className="worktree-hint">正在检测 Git 仓库…</small>
              ) : repoInfo?.isGitRepo ? (
                <>
                  <div className="worktree-create-row">
                    <input
                      className="field-input mono-input"
                      placeholder="工作目录后缀"
                      aria-label="工作目录后缀"
                      value={newDirectory}
                      onChange={(e) => setNewDirectory(e.target.value)}
                    />
                  </div>
                  <small className="worktree-hint">从当前提交创建，目录格式为「主目录-当前分支名-自定义后缀」。</small>
                  <div className="worktree-create-actions">
                    <button
                      type="button"
                      className="button-primary worktree-btn"
                      disabled={creating || !newDirectory.trim()}
                      onClick={() => void handleCreateWorktree(true)}
                    >
                      <Plus size={12} />
                      {creating ? '创建中…' : '新标签开启 Worktree'}
                    </button>
                    <button
                      type="button"
                      className="button-secondary worktree-btn"
                      disabled={creating || !newDirectory.trim()}
                      onClick={() => void handleCreateWorktree(false)}
                    >
                      切换到当前标签
                    </button>
                  </div>

                  {wtError && <div className="worktree-error">{wtError}</div>}

                  {repoInfo.worktrees.length > 0 && (
                    <div className="worktree-list">
                      {repoInfo.worktrees.map((wt) => (
                        <div key={wt.path} className="worktree-item">
                          <button
                            type="button"
                            className="worktree-item-select"
                            onClick={() => {
                              void onUpdateTab({ ...tab, cwd: wt.path, branch: wt.branch })
                              setOpen(false)
                            }}
                          >
                            <GitBranch size={12} />
                            <span>{wt.branch}</span>
                            {wt.isMain && <small>主仓库</small>}
                            {wt.isManaged && <small className="managed-tag">隔离</small>}
                          </button>
                          {wt.isManaged && (
                            <Tooltip content="清理此 Worktree"><button
                              type="button"
                              className="icon-btn worktree-remove-btn"
                              disabled={removingPath === wt.path}
                              onClick={() => void handleRemoveWorktree(wt.path)}
                            >
                              <Trash2 size={12} />
                            </button></Tooltip>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <small className="worktree-hint">当前目录不是 Git 仓库，绑定 Git 仓库后可一键创建隔离 Worktree。</small>
              )}
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
    <RemoteDirectoryDialog
      open={remoteBrowserOpen}
      onOpenChange={setRemoteBrowserOpen}
      host={activeHost}
      initialPath={tab.cwd ?? ''}
      onSelect={(picked) => {
        void (async () => {
          await onUpdateTab({ ...tab, cwd: picked })
          await inspectRepo(picked)
        })()
      }}
    />
    </>
  )
}
