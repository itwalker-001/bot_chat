const MERMAID_LANG_SET = new Set(['mermaid', 'mmd'])

const MERMAID_HEADER_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /^erDiagram(?:\s|$)/, label: 'ER 图' },
  { re: /^flowchart(?:\s|$)/, label: '流程图' },
  { re: /^graph\s+(?:TB|TD|BT|RL|LR)(?:\s|$)/, label: '流程图' },
  { re: /^sequenceDiagram(?:\s|$)/, label: '时序图' },
  { re: /^classDiagram(?:-v2)?(?:\s|$)/, label: '类图' },
  { re: /^stateDiagram(?:-v2)?(?:\s|$)/, label: '状态图' },
  { re: /^gantt(?:\s|$)/, label: '甘特图' },
  { re: /^pie(?:\s|$)/, label: '饼图' },
  { re: /^mindmap(?:\s|$)/, label: '思维导图' },
  { re: /^timeline(?:\s|$)/, label: '时间线' },
  { re: /^gitGraph(?:\s|$)/, label: 'Git 图' },
  { re: /^journey(?:\s|$)/, label: '用户旅程图' },
  { re: /^quadrantChart(?:\s|$)/, label: '象限图' },
  { re: /^requirementDiagram(?:\s|$)/, label: '需求图' },
  { re: /^C4(?:Context|Container|Component|Dynamic|Deployment)(?:\s|$)/, label: 'C4 架构图' },
  { re: /^xychart-beta(?:\s|$)/, label: 'XY 图表' },
  { re: /^sankey-beta(?:\s|$)/, label: '桑基图' },
  { re: /^block-beta(?:\s|$)/, label: '框图' },
  { re: /^packet-beta(?:\s|$)/, label: '数据包图' },
  { re: /^kanban(?:\s|$)/, label: '看板图' },
  { re: /^architecture-beta(?:\s|$)/, label: '架构图' },
  { re: /^zenuml(?:\s|$)/, label: '时序图' },
]

function firstMeaningfulMermaidLine(source: string): string {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  let idx = 0
  // Skip leading blank lines and %% comments / %%{init: ...}%% directives
  while (idx < lines.length) {
    const trimmed = lines[idx].trim()
    if (!trimmed || trimmed.startsWith('%%')) {
      idx += 1
      continue
    }
    // Skip optional YAML frontmatter block: --- ... ---
    if (trimmed === '---') {
      const endIdx = lines.findIndex((line, i) => i > idx && line.trim() === '---')
      if (endIdx !== -1) {
        idx = endIdx + 1
        continue
      }
    }
    return trimmed
  }
  return ''
}

export function extractLanguageFromClassName(className?: string): string {
  if (!className) return ''
  const match = className.match(/\blanguage-([a-zA-Z0-9_+-]+)\b/)
  return match ? match[1].toLowerCase() : ''
}

export function isMermaidCodeBlock(language: string, code: string): boolean {
  const normalizedLang = language.trim().toLowerCase()
  if (MERMAID_LANG_SET.has(normalizedLang)) return true
  if (normalizedLang && normalizedLang !== 'text' && normalizedLang !== 'plaintext') {
    return false
  }
  const firstLine = firstMeaningfulMermaidLine(code)
  if (!firstLine) return false
  return MERMAID_HEADER_PATTERNS.some((item) => item.re.test(firstLine))
}

export function getMermaidDiagramLabel(code: string): string {
  const firstLine = firstMeaningfulMermaidLine(code)
  if (!firstLine) return 'Mermaid 图表'
  const matched = MERMAID_HEADER_PATTERNS.find((item) => item.re.test(firstLine))
  return matched ? matched.label : 'Mermaid 图表'
}

export type MermaidDocTheme = 'light' | 'dark'

export interface MermaidRenderConfig {
  theme: 'default' | 'dark'
  background: string
}

export function resolveMermaidRenderConfig(docTheme: MermaidDocTheme): MermaidRenderConfig {
  if (docTheme === 'dark') {
    return {
      theme: 'dark',
      background: '#141820',
    }
  }
  return {
    theme: 'default',
    background: '#ffffff',
  }
}

export interface MermaidSvgImageOptions {
  background?: string
  padding?: number
}

export function normalizeMermaidSvgForImage(svg: string, options: MermaidSvgImageOptions = {}): string {
  const trimmed = svg.trim()
  if (!trimmed) return ''
  const openTagMatch = trimmed.match(/<svg\b[^>]*>/i)
  if (!openTagMatch) return trimmed

  const background = options.background ?? '#ffffff'
  const padding = Math.max(0, options.padding ?? 24)

  let openTag = openTagMatch[0]
  if (!/\bxmlns=/.test(openTag)) {
    openTag = openTag.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"')
  }

  let bgRect = `<rect width="100%" height="100%" fill="${background}" />`
  const viewBoxMatch = openTag.match(/\bviewBox\s*=\s*["']\s*([+-]?\d*\.?\d+)[\s,]+([+-]?\d*\.?\d+)[\s,]+([+-]?\d*\.?\d+)[\s,]+([+-]?\d*\.?\d+)\s*["']/i)
  if (viewBoxMatch) {
    const minX = Number(viewBoxMatch[1])
    const minY = Number(viewBoxMatch[2])
    const width = Number(viewBoxMatch[3])
    const height = Number(viewBoxMatch[4])
    if (Number.isFinite(minX) && Number.isFinite(minY) && width > 0 && height > 0) {
      const nextMinX = minX - padding
      const nextMinY = minY - padding
      const nextWidth = Math.ceil(width + padding * 2)
      const nextHeight = Math.ceil(height + padding * 2)
      openTag = openTag.replace(
        viewBoxMatch[0],
        `viewBox="${nextMinX} ${nextMinY} ${nextWidth} ${nextHeight}"`,
      )
      if (/\bwidth\s*=\s*["'][^"']*["']/i.test(openTag)) {
        openTag = openTag.replace(/\bwidth\s*=\s*["'][^"']*["']/i, `width="${nextWidth}"`)
      } else {
        openTag = openTag.replace(/>$/, ` width="${nextWidth}">`)
      }
      if (/\bheight\s*=\s*["'][^"']*["']/i.test(openTag)) {
        openTag = openTag.replace(/\bheight\s*=\s*["'][^"']*["']/i, `height="${nextHeight}"`)
      } else {
        openTag = openTag.replace(/>$/, ` height="${nextHeight}">`)
      }
      bgRect = `<rect x="${nextMinX}" y="${nextMinY}" width="${nextWidth}" height="${nextHeight}" rx="12" fill="${background}" />`
    }
  }

  // Ensure background is also applied on the SVG root style and strip restrictive max-width
  if (/\bstyle\s*=\s*["']([^"']*)["']/i.test(openTag)) {
    openTag = openTag.replace(/\bstyle\s*=\s*["']([^"']*)["']/i, (_full, styleVal: string) => {
      const cleaned = styleVal
        .split(';')
        .map((part) => part.trim())
        .filter((part) => part && !/^max-width\s*:/i.test(part) && !/^background(?:-color)?\s*:/i.test(part))
      cleaned.push(`background-color: ${background}`)
      return `style="${cleaned.join('; ')}"`
    })
  } else {
    openTag = openTag.replace(/>$/, ` style="background-color: ${background}">`)
  }

  const afterOpenIdx = (openTagMatch.index ?? 0) + openTagMatch[0].length
  return `${trimmed.slice(0, openTagMatch.index ?? 0)}${openTag}${bgRect}${trimmed.slice(afterOpenIdx)}`
}
