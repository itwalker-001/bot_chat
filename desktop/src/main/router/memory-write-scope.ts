export type MemoryWriteScope = 'bot' | 'project'

const PROJECT_MEMORY_MARKER = /(?:^|[\s，,])@项目记忆(?=$|[\s，。,.!?！？;；:：])/u
const BOT_MEMORY_MARKER = /(?:^|[\s，,])@个人记忆(?=$|[\s，。,.!?！？;；:：])/u

/** Only the current user's message can authorize one memory destination. Model output cannot grant itself access. */
export function memoryWriteScope(userText: string, projectId?: string): MemoryWriteScope | undefined {
  const project = PROJECT_MEMORY_MARKER.test(userText)
  const bot = BOT_MEMORY_MARKER.test(userText)
  if (project && bot) return undefined
  if (project) return projectId ? 'project' : undefined
  return bot ? 'bot' : undefined
}

export function canWriteAssistantMemory(
  _botId: string,
  scope: MemoryWriteScope,
  allowedScope?: MemoryWriteScope,
): boolean {
  return allowedScope === scope
}
