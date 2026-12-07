import type { GroupHandoff } from '../../shared/types'

const GROUP_TO_DIRECT_MAX_REPLY_CHARS = 4000

export function buildGroupToDirectHandoffPrompt(
  handoff: GroupHandoff,
  botName: string,
  userText: string,
): string {
  const lines: string[] = [
    `[群聊接续上下文 · ${handoff.sourceGroupName}]`,
    `用户从群聊「${handoff.sourceGroupName}」进入当前私聊标签页，希望基于以下群聊上下文与你（${botName}）刚刚在群里的回复结果继续沟通。请自然承接上下文回答用户当前消息，无需复述或解释交接过程：`,
  ]
  if (handoff.artifacts?.length) {
    lines.push('\n## 上游产物引用')
    for (const art of handoff.artifacts) {
      lines.push(`- [${art.kind} · ${art.access}] ${art.title} -> ${art.ref}（${art.summary}）`)
    }
  }
  if (handoff.items?.length) {
    lines.push('\n## 群聊前情记录')
    for (const item of handoff.items) {
      lines.push(`- [${item.senderName}${item.role ? ` · ${item.role}` : ''} · ${item.time}] ${item.text}`)
    }
  }
  lines.push(`\n## 群聊触发指令（${handoff.triggerTime}）\n${handoff.triggerText}`)
  const replyText = handoff.replyText?.trim()
  if (replyText) {
    const clippedReply =
      replyText.length > GROUP_TO_DIRECT_MAX_REPLY_CHARS
        ? `${replyText.slice(0, GROUP_TO_DIRECT_MAX_REPLY_CHARS)}…（已截断）`
        : replyText
    const timeSuffix = handoff.replyTime ? `（${handoff.replyTime}）` : ''
    lines.push(`\n## 你刚刚在群里的回复结果${timeSuffix}\n${clippedReply}`)
  }
  return `${lines.join('\n')}\n\n[用户当前消息]\n${userText}`
}
