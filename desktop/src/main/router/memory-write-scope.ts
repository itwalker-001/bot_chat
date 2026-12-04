export type MemoryWriteScope = 'bot' | 'project'

const PROJECT_MEMORY_MARKER = /(?:^|[\s，,])@项目记忆(?=$|[\s，。,.!?！？;；:：])/u

export function canWriteAssistantMemory(
  botId: string,
  scope: MemoryWriteScope,
  allowedScope?: MemoryWriteScope,
): boolean {
  return !botId.startsWith('ga-') || allowedScope === scope
}

export function groupAssistantWriteScope(
  scene: 'direct' | 'group',
  userText: string,
  projectId?: string,
): MemoryWriteScope | undefined {
  if (scene === 'group') return projectId ? 'project' : undefined
  if (PROJECT_MEMORY_MARKER.test(userText)) return projectId ? 'project' : undefined
  return 'bot'
}
