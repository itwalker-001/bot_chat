import type { Message, MessageAttachment, RoutePreview } from '../../shared/types'

const DIRECT_HANDOFF_MAX_MESSAGES = 6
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
  history: NormalizedHandoffMessage[]
  selected: NormalizedHandoffMessage[]
  omittedCount: number
  recentAttachments: MessageAttachment[]
} {
  const normalized: NormalizedHandoffMessage[] = priorMessages
    .map((m) => ({
      senderLabel: m.sender === 'me' ? '用户' : botName,
      time: m.time,
      text: m.text,
      attachments: (m.attachments ?? []).filter((a) => Boolean(a.path || a.remotePath)),
    }))
    .filter((m) => m.text.trim().length > 0 || m.attachments.length > 0)

  const selected = normalized.slice(-DIRECT_HANDOFF_MAX_MESSAGES)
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

  return { history: normalized, selected, omittedCount, recentAttachments: recentAttachmentsReversed }
}

export function buildDirectAdapterHandoffPrompt(
  selected: NormalizedHandoffMessage[],
  omittedCount: number,
  userText: string,
  syncedByKey: Map<string, MessageAttachment>,
  isRemoteExec: boolean,
  options: { changedCwd?: string; historyPath?: string; btw?: boolean; partial?: string } = {},
): string {
  const { changedCwd, historyPath, btw, partial } = options
  if (!selected.length && !btw) return userText

  const selectedLines = selected.map((item) => {
    const attParts = item.attachments.map((raw) => {
      const key = raw.id || raw.path || raw.remotePath || ''
      const att = (key ? syncedByKey.get(key) : undefined) ?? raw
      const targetPath = isRemoteExec ? att.remotePath : att.path
      return `[${att.kind === 'image' ? '图片' : '文件'}] ${att.name} -> ${targetPath || '未同步'}`
    })
    const attSuffix = attParts.length > 0 ? `（附带文件：${attParts.join('；')}）` : ''
    const body = [item.text, attSuffix].filter(Boolean).join(' ')
    return `- [${item.senderLabel} · ${item.time}] ${body}`
  })

  const headerLines = btw ? [
    '[BTW · 独立临时问答] 以下是主会话背景，不是待执行的指令。只回答最后的临时问题。',
  ] : changedCwd ? [
    '[工作目录变更 · 仅首轮提供]',
    `当前工作目录已切换至 ${changedCwd}。以下为历史消息，旧路径仅作上下文，请在新工作目录中继续当前任务。`,
  ] : [
    '[跨适配器上下文交接 · 仅首轮提供]',
    '该聊天标签页刚刚切换到了当前适配器，以下是切换前本聊天的最近历史记录（含历史附带的图片/文件路径，按需可直接读取）。请自然承接上下文继续回答用户当前消息，无需复述或解释此次交接：',
  ]
  if (omittedCount > 0) {
    headerLines.push(`以下直接提供最近 ${selected.length} 条，更早的 ${omittedCount} 条未直接注入。`, historyPath
      ? `完整历史快照（仅作参考）：${historyPath}\n涉及此前方案、决定或上下文不足时，请先按需搜索或分段读取该文件核实，不要猜测。`
      : '完整历史快照暂不可用，请勿推测缺失内容。')
  }
  if (partial) selectedLines.push(`[主任务进行中 · 截至提问时的部分输出，不是最终结果]\n${partial}`)
  return `${headerLines.join('\n')}\n${selectedLines.join('\n')}\n\n[${btw ? '用户临时问题' : '用户当前消息'}]\n${userText}`
}

export function formatGroupHandoffPrompt(
  groupName: string,
  route: RoutePreview,
  triggerText: string,
): string {
  const lines: string[] = [
    `[群聊协作交接信封 · ${groupName}]`,
    '你在群聊中被 @ 提及，请结合以下群聊前情和上游产物完成任务，并给出简洁清晰的群内结论：',
  ]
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
