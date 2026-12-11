export function buildWorktreeName(primaryDirectory: string, currentBranch: string | undefined, customSuffix: string): string {
  const suffix = customSuffix.trim()
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .slice(0, 48)
    .replace(/[\uD800-\uDBFF]$/, '')
    .replace(/^[.-]+|[.-]+$/g, '')
  if (!suffix) return ''

  const branch = currentBranch && currentBranch !== 'HEAD'
    ? currentBranch.replace(/[<>:"/\\|?*]+/g, '-')
    : 'detached'
  return `${primaryDirectory}-${branch}-${suffix}`
}
