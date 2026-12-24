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
  const [baseBranches, setBaseBranches] = useState<{ locals: string[]; remotes: string[] }>({ locals: [], remotes: [] })
  const [baseRef, setBaseRef] = useState('')
  const [inspecting, setInspecting] = useState(false)
  const [newBranch, setNewBranch] = useState('')
  const [creating, setCreating] = useState(false)
  const [wtError, setWtError] = useState('')
  const [removingPath, setRemovingPath] = useState<string | null>(null)
  const [remoteBrowserOpen, setRemoteBrowserOpen] = useState(false)

  const inspectRepo = async (cwd: string) => {
    if (!cwd.trim()) {
      setRepoInfo(null)
      setBaseBranches({ locals: [], remotes: [] })
      setBaseRef('')
      return
    }
    setInspecting(true)
    setWtError('')
    try {
      const [info, branchRes] = await Promise.all([
        window.desktopApi.git.inspect(cwd),
        window.desktopApi.git.listBranches(cwd).catch(() => null),
      ])
      setRepoInfo(info)
      if (info.isGitRepo) {
        const localSet = new Set<string>()
        const currentName = branchRes?.current || (info.currentBranch && info.currentBranch !== 'HEAD' ? info.currentBranch : '')
        if (currentName) localSet.add(currentName)
        for (const b of branchRes?.branches ?? []) {
          if (!b.isRemote) localSet.add(b.name)
        }
        for (const name of branchRes?.occupiedLocalBranches ?? []) {
          localSet.add(name)
        }
        const remotes = (branchRes?.branches ?? []).filter((b) => b.isRemote).map((b) => b.name)
        const locals = Array.from(localSet)
        setBaseBranches({ locals, remotes })
        setBaseRef((prev) => {
          if (prev && (localSet.has(prev) || remotes.includes(prev))) return prev
          return currentName || locals[0] || ''
        })
      } else {
        setBaseBranches({ locals: [], remotes: [] })
        setBaseRef('')
      }
      if (info.isGitRepo && info.currentBranch && info.currentBranch !== 'HEAD' && !tab.branch) {
        await onUpdateTab({ ...tab, cwd, branch: info.currentBranch })
      }
    } catch {
      setRepoInfo(null)
      setBaseBranches({ locals: [], remotes: [] })
      setBaseRef('')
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
    const branchName = newBranch.trim()
    if (!boundCwd || !branchName) return
    setCreating(true)
    setWtError('')
    try {
      const res = await window.desktopApi.git.createWorktree({
        repoCwd: boundCwd,
        branchName,
        baseRef: baseRef || undefined,
      })
      if (!res.ok || !res.worktreePath) {
        setWtError(res.error || '创建 Worktree 失败')
        return
      }
      setNewBranch('')
      const createdBranch = res.branch || branchName
      if (openInNewTab) {
        await onOpenWorktreeInNewTab(res.worktreePath, createdBranch)
        setOpen(false)
      } else {
        await onUpdateTab({ ...tab, cwd: res.worktreePath, branch: createdBranch })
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
                  <label className="worktree-base-row">
                    <span>基于分支</span>
                    <select
                      className="field-input mono-input worktree-base-select"
                      aria-label="基准分支"
                      value={baseRef}
                      disabled={creating}
                      onChange={(e) => setBaseRef(e.target.value)}
                    >
                      {baseBranches.locals.length === 0 && baseBranches.remotes.length === 0 && (
                        <option value="">当前提交 (HEAD)</option>
                      )}
                      {baseBranches.locals.map((name) => (
                        <option key={name} value={name}>
                          {name}{name === repoInfo.currentBranch ? '（当前）' : ''}
                        </option>
                      ))}
                      {baseBranches.remotes.length > 0 && (
                        <optgroup label="远端分支">
                          {baseBranches.remotes.map((name) => (
                            <option key={name} value={name}>{name}</option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                  </label>
                  <div className="worktree-create-row">
                    <input
                      className="field-input mono-input"
                      placeholder="新建分支名，如 feat/login"
                      aria-label="新分支名称"
                      value={newBranch}
                      onChange={(e) => setNewBranch(e.target.value)}
                    />
                  </div>
                  <small className="worktree-hint">基于所选分支同步创建新分支与隔离 Worktree。</small>
                  <div className="worktree-create-actions">
                    <button
                      type="button"
                      className="button-primary worktree-btn"
                      disabled={creating || !newBranch.trim()}
                      onClick={() => void handleCreateWorktree(true)}
                    >
                      <Plus size={12} />
                      {creating ? '创建中…' : '新标签开启 Worktree'}
                    </button>
                    <button
                      type="button"
                      className="button-secondary worktree-btn"
                      disabled={creating || !newBranch.trim()}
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
