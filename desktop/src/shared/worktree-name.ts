export function buildWorktreeName(primaryDirectory: string, branchName: string): string {
  const sanitized = branchName.trim()
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/-+/g, '-')
    .slice(0, 64)
    .replace(/[\uD800-\uDBFF]$/, '')
    .replace(/^[.-]+|[.-]+$/g, '')
  if (!sanitized) return ''
  return `${primaryDirectory}-${sanitized}`
}
