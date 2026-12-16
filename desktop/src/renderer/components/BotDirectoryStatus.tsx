import { useEffect, useState } from 'react'
import type { DirectTab, HostConfig } from '@shared/types'
import { useWorkspaceStore } from '../store/useWorkspaceStore'

export function BotDirectoryStatus({ host, cwd, tabs, focusedTab, onFollowBot }: {
  host?: HostConfig
  cwd: string
  tabs: DirectTab[]
  focusedTab?: DirectTab
  onFollowBot: (tab: DirectTab) => Promise<void>
}) {
  const ready = host?.kind === 'local' || host?.status === 'connected'
  const branch = useWorkspaceStore((s) => s.gitBranchByKey[`${host?.id}:${cwd}`])
  const refresh = useWorkspaceStore((s) => s.refreshGitBranch)
  const [error, setError] = useState('')
  const fixedCount = tabs.filter((t) => t.cwd?.trim()).length
  const hostId = host?.id
  // A following chat already refreshes the same store entry in its status bar.
  const needsCheck = Boolean(focusedTab?.cwd) || focusedTab?.kind !== 'chat'
  useEffect(() => {
    if (ready && hostId && needsCheck) void refresh(cwd, hostId)
  }, [ready, hostId, cwd, refresh, needsCheck])
  useEffect(() => setError(''), [focusedTab?.id, focusedTab?.cwd])

  return (
    <div className="bot-cwd-status">
      <div title={cwd} className={ready && (branch?.directoryError || branch?.refreshError) ? 'field-error' : ''}>
        {!ready ? '主机未连接，目录待验证' : !branch ? '正在检查工作目录…' : branch.directoryError ||
          (branch.isGitRepo
            ? `Git 仓库 · ${branch.branch}${branch.refreshError ? `（${branch.refreshError}）` : ''}`
            : branch.refreshError || '未检测到 Git 分支')}
      </div>
      <div>{tabs.length - fixedCount} 个标签页跟随 Bot · {fixedCount} 个使用独立目录</div>
      {focusedTab?.cwd && (
        <div>
          当前标签页独立目录：<code>{focusedTab.cwd}</code>
          <button type="button" onClick={() => void onFollowBot(focusedTab).catch((err) => setError(String(err)))}>
            恢复跟随 Bot
          </button>
        </div>
      )}
      {error && <div role="alert" className="field-error">{error}</div>}
    </div>
  )
}
