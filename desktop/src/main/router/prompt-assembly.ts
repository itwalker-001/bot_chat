import type { Message, MessageAttachment, RoutePreview } from '../../shared/types'
import type { DirectProgressItem } from './group-progress'

export type { DirectProgressItem } from './group-progress'

const DIRECT_HANDOFF_MAX_MESSAGES = 16
const DIRECT_HANDOFF_MAX_MSG_CHARS = 1200
const DIRECT_HANDOFF_MAX_TOTAL_CHARS = 10_000
const DIRECT_HANDOFF_MAX_ATTACHMENTS = 6

export interface NormalizedHandoffMessage {
  senderLabel: string
  time: string
  text: string
  attachments: MessageAttachment[]
}

export function selectDirectHandoffWindow(
  priorMessages: Message[],
  botName: string,
): {
  selected: NormalizedHandoffMessage[]
  omittedCount: number
  recentAttachments: MessageAttachment[]
} {
  const normalized: NormalizedHandoffMessage[] = priorMessages
    .map((m) => ({
      senderLabel: m.sender === 'me' ? '用户' : botName,
      time: m.time,
      text: m.text.trim(),
      attachments: (m.attachments ?? []).filter((a) => Boolean(a.path || a.remotePath)),
    }))
    .filter((m) => m.text.length > 0 || m.attachments.length > 0)

  if (!normalized.length) {
    return { selected: [], omittedCount: 0, recentAttachments: [] }
  }

  const recentWindow = normalized.slice(-DIRECT_HANDOFF_MAX_MESSAGES)
  const selected: NormalizedHandoffMessage[] = []
  let totalChars = 0

  for (let i = recentWindow.length - 1; i >= 0; i--) {
    const item = recentWindow[i]
    const clippedLen = Math.min(item.text.length, DIRECT_HANDOFF_MAX_MSG_CHARS)
    const approxLen = clippedLen + item.attachments.length * 80 + 32
    if (selected.length > 0 && totalChars + approxLen > DIRECT_HANDOFF_MAX_TOTAL_CHARS) {
      break
    }
    selected.push(item)
    totalChars += approxLen
  }

  selected.reverse()
  const omittedCount = normalized.length - selected.length

  // Pick the most recent attachments from the selected window (capped, chronological order)
  const recentAttachmentsReversed: MessageAttachment[] = []
  const seenAttKeys = new Set<string>()
  for (let i = selected.length - 1; i >= 0 && recentAttachmentsReversed.length < DIRECT_HANDOFF_MAX_ATTACHMENTS; i--) {
    const atts = selected[i].attachments
    for (let j = atts.length - 1; j >= 0 && recentAttachmentsReversed.length < DIRECT_HANDOFF_MAX_ATTACHMENTS; j--) {
      const att = atts[j]
      const key = att.id || att.path || att.remotePath || `${i}:${j}`
      if (seenAttKeys.has(key)) continue
      seenAttKeys.add(key)
      recentAttachmentsReversed.push(att)
    }
  }
  recentAttachmentsReversed.reverse()

  return { selected, omittedCount, recentAttachments: recentAttachmentsReversed }
}

export function buildDirectAdapterHandoffPrompt(
  selected: NormalizedHandoffMessage[],
  omittedCount: number,
  userText: string,
  syncedByKey: Map<string, MessageAttachment>,
  isRemoteExec: boolean,
): string {
  if (!selected.length) return userText

  const selectedLines = selected.map((item) => {
    const clippedText =
      item.text.length > DIRECT_HANDOFF_MAX_MSG_CHARS
        ? `${item.text.slice(0, DIRECT_HANDOFF_MAX_MSG_CHARS)}…（已截断）`
        : item.text
    const attParts = item.attachments.map((raw) => {
      const key = raw.id || raw.path || raw.remotePath || ''
      const att = (key ? syncedByKey.get(key) : undefined) ?? raw
      const targetPath = isRemoteExec ? (att.remotePath || att.path) : att.path
      return `[${att.kind === 'image' ? '图片' : '文件'}] ${att.name} -> ${targetPath}`
    })
    const attSuffix = attParts.length > 0 ? `（附带文件，可直接读取：${attParts.join('；')}）` : ''
    const body = clippedText ? (attSuffix ? `${clippedText} ${attSuffix}` : clippedText) : attSuffix
    return `- [${item.senderLabel} · ${item.time}] ${body}`
  })

  const headerLines = [
    '[跨适配器上下文交接 · 仅首轮提供]',
    '该聊天标签页刚刚切换到了当前适配器，以下是切换前本聊天的最近历史记录（含历史附带的图片/文件路径，按需可直接读取）。请自然承接上下文继续回答用户当前消息，无需复述或解释此次交接：',
  ]
  if (omittedCount > 0) {
    headerLines.push(`（更早的 ${omittedCount} 条消息已省略）`)
  }
  return `${headerLines.join('\n')}\n${selectedLines.join('\n')}\n\n[用户当前消息]\n${userText}`
}

export function formatGroupHandoffPrompt(
  groupName: string,
  route: RoutePreview,
  triggerText: string,
  recentDirectProgress?: DirectProgressItem[],
): string {
  const lines: string[] = [
    `[群聊协作交接信封 · ${groupName}]`,
    '你在群聊中被 @ 提及，请结合以下前情、上游产物以及你刚刚在私聊中的最新进展完成任务，并给出简洁清晰的群内结论：',
  ]
  if (recentDirectProgress?.length) {
    lines.push('\n## 你刚刚在私聊中的最新进展（仅你可见，供接续参考）')
    for (const item of recentDirectProgress) {
      const tabLabel = item.tabTitle ? ` · ${item.tabTitle}` : ''
      lines.push(`- [${item.senderName}${tabLabel} · ${item.time}] ${item.text}`)
    }
    lines.push(
      '- 以上私聊进展只用于你理解背景：群内回复不得逐字引用或复述私聊原文与用户原话，只给结论、改动摘要与产物路径。',
    )
  }
  if (route.artifacts?.length) {
    lines.push('\n## 上游产物引用（请按需直接读取文件或查看 Git diff）')
    for (const art of route.artifacts) {
      lines.push(`- [${art.kind} · ${art.access}] ${art.title} -> ${art.ref}（${art.summary}）`)
    }
  }
  if (route.contextItems?.length) {
    lines.push('\n## 群聊前情记录')
    for (const item of route.contextItems) {
      lines.push(`- [${item.senderName}${item.role ? ` · ${item.role}` : ''} · ${item.time}] ${item.text}`)
    }
  }
  lines.push(`\n## 当前触发指令\n${triggerText}`)
  return lines.join('\n')
}

export function appendAttachmentHint(
  text: string,
  attachments: MessageAttachment[] | undefined,
  engineId: string,
  isRemoteExec: boolean,
): string {
  if (!attachments?.length) return text
  const needsAllPaths = engineId === 'agy' || engineId === 'gemini' || isRemoteExec
  const listed = needsAllPaths ? attachments : attachments.filter((a) => a.kind !== 'image')
  if (!listed.length) return text
  const lines = [
    text.trim() ? `${text.trim()}\n` : '',
    '[用户附加文件（可直接读取）]',
    ...listed.map((a) => {
      const targetPath = isRemoteExec ? (a.remotePath || a.path) : a.path
      return `- [${a.kind === 'image' ? '图片' : '文件'}] ${a.name} -> ${targetPath}`
    }),
  ]
  return lines.filter(Boolean).join('\n')
}
