export interface CodeSpan {
  start: number
  end: number
}

/**
 * Finds all Markdown fenced code blocks (``` / ~~~) and inline code spans (`...`)
 * so protocol tag parsers never misinterpret documentation examples or inline mentions.
 */
export function findMarkdownCodeSpans(text: string): CodeSpan[] {
  const spans: CodeSpan[] = []
  const len = text.length
  let i = 0

  while (i < len) {
    // 1. Check for fenced code block at start of line (up to 3 leading spaces)
    const atLineStart = i === 0 || text[i - 1] === '\n'
    if (atLineStart) {
      let j = i
      while (j < len && j - i < 3 && text[j] === ' ') j += 1
      const ch = text[j]
      if (ch === '`' || ch === '~') {
        let k = j
        while (k < len && text[k] === ch) k += 1
        const fenceLen = k - j
        if (fenceLen >= 3) {
          // Per CommonMark, backtick fence info strings cannot contain backticks
          const lineEnd = text.indexOf('\n', k)
          const infoStr = lineEnd === -1 ? text.slice(k) : text.slice(k, lineEnd)
          if (ch === '~' || !infoStr.includes('`')) {
            const blockStart = i
            let pos = lineEnd === -1 ? len : lineEnd + 1
            let blockEnd = len
            while (pos < len) {
              const nextNl = text.indexOf('\n', pos)
              const line = nextNl === -1 ? text.slice(pos) : text.slice(pos, nextNl)
              const closeMatch = line.match(/^[ ]{0,3}(`{3,}|~{3,})[ \t]*\r?$/)
              if (closeMatch && closeMatch[1][0] === ch && closeMatch[1].length >= fenceLen) {
                blockEnd = nextNl === -1 ? len : nextNl + 1
                break
              }
              if (nextNl === -1) break
              pos = nextNl + 1
            }
            spans.push({ start: blockStart, end: blockEnd })
            i = blockEnd
            continue
          }
        }
      }
    }

    // 2. Check for inline code span (`...` or ``...``)
    if (text[i] === '`') {
      let tickEnd = i
      while (tickEnd < len && text[tickEnd] === '`') tickEnd += 1
      const tickLen = tickEnd - i
      // Search for a matching closing run of exact length `tickLen`
      let search = tickEnd
      let closedAt = -1
      while (search < len) {
        if (text[search] === '`') {
          let closeEnd = search
          while (closeEnd < len && text[closeEnd] === '`') closeEnd += 1
          if (closeEnd - search === tickLen) {
            closedAt = closeEnd
            break
          }
          search = closeEnd
          continue
        }
        search += 1
      }
      if (closedAt !== -1) {
        spans.push({ start: i, end: closedAt })
        i = closedAt
        continue
      }
      i = tickEnd
      continue
    }

    i += 1
  }

  return spans
}

export function isIndexInsideCodeSpans(index: number, spans: readonly CodeSpan[]): boolean {
  for (const span of spans) {
    if (index < span.start) return false
    if (index >= span.start && index < span.end) return true
  }
  return false
}

/**
 * Replaces regex matches only when the match starts outside any Markdown fenced
 * code block or inline code span.
 */
export function replaceOutsideMarkdownCode(
  text: string,
  pattern: RegExp,
  replacer: (match: RegExpExecArray) => string,
  options?: { firstOnly?: boolean },
): string {
  const spans = findMarkdownCodeSpans(text)
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
  const globalPattern = new RegExp(pattern.source, flags)
  let result = ''
  let cursor = 0
  let match: RegExpExecArray | null

  while ((match = globalPattern.exec(text)) !== null) {
    if (match[0].length === 0) {
      globalPattern.lastIndex += 1
      continue
    }
    if (isIndexInsideCodeSpans(match.index, spans)) {
      continue
    }
    result += text.slice(cursor, match.index) + replacer(match)
    cursor = match.index + match[0].length
    if (options?.firstOnly) break
  }

  return cursor === 0 ? text : result + text.slice(cursor)
}

export type AssistantTextSegment =
  | { kind: 'markdown'; content: string }
  | { kind: 'memory_card'; scope?: string; file?: string; complete: boolean; offset: number }

const COMPLETE_WIKI_TAG_PATTERN =
  /<bot_chat_wiki_page\s+scope="(bot|project)"\s+file="([a-z0-9-]+\.md|MEMORY\.md)">[\s\S]*?<\/bot_chat_wiki_page>/gi
const PARTIAL_WIKI_START_PATTERN = /(?:^|\n)[ \t]*(<bot_chat_wiki_page\b[\s\S]*)$/i

/**
 * Splits assistant reply text into Markdown chunks and MemoryProtocolCard entries:
 * - Ignores any `<bot_chat_wiki_page>` inside Markdown code blocks or inline code spans
 * - Only renders an unclosed "正在整理记忆" card while `streaming === true` and at line start
 */
export function parseAssistantMemoryProtocolSegments(
  text: string,
  options?: { streaming?: boolean },
): AssistantTextSegment[] {
  const spans = findMarkdownCodeSpans(text)
  const segments: AssistantTextSegment[] = []
  let cursor = 0
  let match: RegExpExecArray | null

  const completePattern = new RegExp(COMPLETE_WIKI_TAG_PATTERN.source, COMPLETE_WIKI_TAG_PATTERN.flags)
  while ((match = completePattern.exec(text)) !== null) {
    if (isIndexInsideCodeSpans(match.index, spans)) {
      continue
    }
    const before = text.slice(cursor, match.index)
    if (before) {
      segments.push({ kind: 'markdown', content: before })
    }
    segments.push({
      kind: 'memory_card',
      scope: match[1],
      file: match[2],
      complete: true,
      offset: match.index,
    })
    cursor = match.index + match[0].length
  }

  const remainder = text.slice(cursor)
  if (options?.streaming && remainder) {
    const partial = remainder.match(PARTIAL_WIKI_START_PATTERN)
    if (partial && partial.index !== undefined) {
      const tagRelativeOffset = partial.index + partial[0].indexOf(partial[1])
      const tagAbsOffset = cursor + tagRelativeOffset
      if (!isIndexInsideCodeSpans(tagAbsOffset, spans)) {
        const before = remainder.slice(0, tagRelativeOffset)
        if (before) {
          segments.push({ kind: 'markdown', content: before })
        }
        const protocolText = partial[1]
        segments.push({
          kind: 'memory_card',
          scope: protocolText.match(/scope="(bot|project)"/i)?.[1],
          file: protocolText.match(/file="([a-z0-9-]+\.md|MEMORY\.md)"/i)?.[1],
          complete: false,
          offset: tagAbsOffset,
        })
        return segments
      }
    }
  }

  if (remainder) {
    segments.push({ kind: 'markdown', content: remainder })
  }
  return segments
}
