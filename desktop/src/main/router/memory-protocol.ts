import { replaceOutsideMarkdownCode } from '../../shared/memory-protocol'
import type { BotFileStore } from '../storage/file-store'
import { canWriteAssistantMemory, type MemoryWriteScope } from './memory-write-scope'

export interface MemoryProtocolContext {
  storageHostId: string
  projectId?: string
  botId: string
  assistantWriteScope?: MemoryWriteScope
  fileStore: BotFileStore
  onBotDocSynced?: (ev: { hostId: string; botId: string; kind: 'soul' | 'memory'; content: string }) => void
  onProjectMemorySynced?: (ev: { hostId: string; projectId: string; content: string }) => void
}

export function applyBotMemoryProtocolTags(text: string, ctx: MemoryProtocolContext): string {
  const {
    storageHostId,
    projectId,
    botId,
    assistantWriteScope,
    fileStore,
    onBotDocSynced,
    onProjectMemorySynced,
  } = ctx

  let finalText = text
  const canWriteMemory = (scope: MemoryWriteScope): boolean =>
    canWriteAssistantMemory(botId, scope, assistantWriteScope)

  const wikiTag =
    /<bot_chat_wiki_page\s+scope="(bot|project)"\s+file="([a-z0-9-]+\.md|MEMORY\.md)">([\s\S]*?)<\/bot_chat_wiki_page>/gi
  finalText = replaceOutsideMarkdownCode(finalText, wikiTag, (match) => {
    const scope = match[1]
    const file = match[2]
    const body = match[3]
    if (!canWriteMemory(scope as MemoryWriteScope) || (scope === 'project' && !projectId)) {
      return '\n\n> ⚠️ 记忆页面未保存：本轮不允许写入该记忆范围。\n'
    }
    try {
      fileStore.writeMemoryPage(
        storageHostId,
        scope as 'bot' | 'project',
        scope === 'bot' ? botId : projectId!,
        file,
        body.trim(),
      )
      if (file === 'MEMORY.md') {
        if (scope === 'bot') {
          onBotDocSynced?.({ hostId: storageHostId, botId, kind: 'memory', content: body.trim() })
        } else {
          onProjectMemorySynced?.({ hostId: storageHostId, projectId: projectId!, content: body.trim() })
        }
      }
      return '\n\n> ✅ 已更新记忆页面 ' + file + '\n'
    } catch {
      return '\n\n> ⚠️ 记忆页面保存失败：' + file + '\n'
    }
  })

  finalText = replaceOutsideMarkdownCode(
    finalText,
    /<bot_chat_soul>([\s\S]*?)<\/bot_chat_soul>/i,
    (match) => {
      const soulContent = match[1].trim()
      if (soulContent) {
        fileStore.writeDoc(storageHostId, botId, 'soul', soulContent)
        onBotDocSynced?.({ hostId: storageHostId, botId, kind: 'soul', content: soulContent })
      }
      return '\n\n> ✅ 已自动同步更新角色设定（SOUL.md）\n'
    },
    { firstOnly: true },
  ).trim()

  finalText = replaceOutsideMarkdownCode(
    finalText,
    /<bot_chat_project_memory>([\s\S]*?)<\/bot_chat_project_memory>/i,
    (match) => {
      if (!canWriteMemory('project') || !projectId) {
        return '\n\n> ⚠️ 项目记忆未保存：本轮不允许写入项目记忆。\n'
      }
      const memContent = match[1].trim()
      if (memContent) {
        fileStore.writeLegacyMemory(storageHostId, 'project', projectId, memContent)
        onProjectMemorySynced?.({
          hostId: storageHostId,
          projectId,
          content: fileStore.readProjectMemory(storageHostId, projectId),
        })
      }
      return '\n\n> ✅ 已自动同步更新「项目共享记忆」\n'
    },
    { firstOnly: true },
  ).trim()

  finalText = replaceOutsideMarkdownCode(
    finalText,
    /<bot_chat_memory>([\s\S]*?)<\/bot_chat_memory>/i,
    (match) => {
      if (!canWriteMemory('bot')) {
        return '\n\n> ⚠️ 个人记忆未保存：本轮不允许写入个人记忆。\n'
      }
      const memContent = match[1].trim()
      if (memContent) {
        fileStore.writeLegacyMemory(storageHostId, 'bot', botId, memContent)
        onBotDocSynced?.({
          hostId: storageHostId,
          botId,
          kind: 'memory',
          content: fileStore.readDoc(storageHostId, botId, 'memory'),
        })
      }
      return '\n\n> ✅ 已自动同步更新个人长期记忆\n'
    },
    { firstOnly: true },
  ).trim()

  return finalText
}
