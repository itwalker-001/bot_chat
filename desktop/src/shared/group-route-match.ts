import type { Message, RoutePreview } from './types'

export interface MatchedGroupRoute {
  source: Message
  route: RoutePreview
}

export interface GroupRouteMatchResult {
  byReplyId: Map<string, MatchedGroupRoute>
  unmatchedBySourceId: Map<string, RoutePreview[]>
}

export function matchGroupRouteCards(visible: Message[]): GroupRouteMatchResult {
  const byReplyId = new Map<string, MatchedGroupRoute>()
  const unmatchedBySourceId = new Map<string, RoutePreview[]>()

  for (let i = 0; i < visible.length; i++) {
    const source = visible[i]
    if (source.sender !== 'me' || !source.routes?.length) continue

    for (const route of source.routes) {
      let matchedReply: Message | undefined

      // 1. Exact match by sourceMessageId (take latest reply in case of retries)
      for (let j = visible.length - 1; j >= 0; j--) {
        const candidate = visible[j]
        if (candidate.sourceMessageId === source.id && candidate.sender === route.botId) {
          matchedReply = candidate
          break
        }
      }

      // 2. Legacy fallback for historical replies saved before source_message_id existed
      if (!matchedReply) {
        for (let j = i + 1; j < visible.length; j++) {
          const candidate = visible[j]
          if (candidate.sender === 'me' && candidate.routes?.some((r) => r.botId === route.botId)) {
            break
          }
          if (
            candidate.sender === route.botId &&
            !candidate.sourceMessageId &&
            !byReplyId.has(candidate.id)
          ) {
            matchedReply = candidate
            break
          }
        }
      }

      if (matchedReply) {
        byReplyId.set(matchedReply.id, { source, route })
      } else {
        const list = unmatchedBySourceId.get(source.id) ?? []
        list.push(route)
        unmatchedBySourceId.set(source.id, list)
      }
    }
  }

  return { byReplyId, unmatchedBySourceId }
}
