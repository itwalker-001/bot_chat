export type WorkingDirSource = 'tab' | 'bot' | 'project' | 'fallback'

export const workingDirLabels: Record<WorkingDirSource, string> = {
  tab: '独立目录', bot: 'Bot 目录', project: '项目目录', fallback: '用户主目录',
}

/** An absent override is a live reference to Bot/project defaults, not a snapshot. */
export function tabDirectory(cwd?: string, branch?: string) {
  const path = cwd?.trim() || undefined
  return { cwd: path, branch: path ? branch?.trim() || undefined : undefined }
}

export interface ResolvedWorkingDir {
  cwd: string
  hasBoundRoot: boolean
  source: WorkingDirSource
}

/**
 * Resolves the effective working directory for a Bot execution context.
 * Priority: explicit tab override > Bot working directory > project rootPath > fallback ('~').
 */
export function resolveBotWorkingDir(options: {
  tabCwd?: string | null
  botCwd?: string | null
  projectRootPath?: string | null
  fallback?: string
}): ResolvedWorkingDir {
  const tabCwd = options.tabCwd?.trim()
  if (tabCwd) {
    return { cwd: tabCwd, hasBoundRoot: true, source: 'tab' }
  }
  const botCwd = options.botCwd?.trim()
  if (botCwd) {
    return { cwd: botCwd, hasBoundRoot: true, source: 'bot' }
  }
  const projectRoot = options.projectRootPath?.trim()
  if (projectRoot) {
    return { cwd: projectRoot, hasBoundRoot: true, source: 'project' }
  }
  return {
    cwd: options.fallback ?? '~',
    hasBoundRoot: false,
    source: 'fallback',
  }
}
