import hljs from 'highlight.js/lib/common'

export interface HighlightedCodeResult {
  language: string | null
  label: string
  lines: string[]
  highlighted: boolean
}

const MAX_HIGHLIGHT_CHARS = 250_000
const MAX_HIGHLIGHT_LINES = 6_000

const EXT_TO_LANG: Record<string, { lang: string; label: string }> = {
  ts: { lang: 'typescript', label: 'TypeScript' },
  mts: { lang: 'typescript', label: 'TypeScript' },
  cts: { lang: 'typescript', label: 'TypeScript' },
  tsx: { lang: 'typescript', label: 'TSX' },
  js: { lang: 'javascript', label: 'JavaScript' },
  mjs: { lang: 'javascript', label: 'JavaScript' },
  cjs: { lang: 'javascript', label: 'JavaScript' },
  jsx: { lang: 'javascript', label: 'JSX' },
  json: { lang: 'json', label: 'JSON' },
  jsonc: { lang: 'json', label: 'JSONC' },
  css: { lang: 'css', label: 'CSS' },
  scss: { lang: 'scss', label: 'SCSS' },
  less: { lang: 'less', label: 'Less' },
  html: { lang: 'xml', label: 'HTML' },
  htm: { lang: 'xml', label: 'HTML' },
  xml: { lang: 'xml', label: 'XML' },
  svg: { lang: 'xml', label: 'SVG' },
  md: { lang: 'markdown', label: 'Markdown' },
  markdown: { lang: 'markdown', label: 'Markdown' },
  mdx: { lang: 'markdown', label: 'MDX' },
  py: { lang: 'python', label: 'Python' },
  pyw: { lang: 'python', label: 'Python' },
  sh: { lang: 'bash', label: 'Shell' },
  bash: { lang: 'bash', label: 'Bash' },
  zsh: { lang: 'bash', label: 'Zsh' },
  yml: { lang: 'yaml', label: 'YAML' },
  yaml: { lang: 'yaml', label: 'YAML' },
  toml: { lang: 'ini', label: 'TOML' },
  ini: { lang: 'ini', label: 'INI' },
  env: { lang: 'ini', label: 'ENV' },
  conf: { lang: 'ini', label: 'Config' },
  cfg: { lang: 'ini', label: 'Config' },
  rs: { lang: 'rust', label: 'Rust' },
  go: { lang: 'go', label: 'Go' },
  java: { lang: 'java', label: 'Java' },
  kt: { lang: 'kotlin', label: 'Kotlin' },
  kts: { lang: 'kotlin', label: 'Kotlin' },
  swift: { lang: 'swift', label: 'Swift' },
  c: { lang: 'c', label: 'C' },
  h: { lang: 'c', label: 'C Header' },
  cc: { lang: 'cpp', label: 'C++' },
  cpp: { lang: 'cpp', label: 'C++' },
  cxx: { lang: 'cpp', label: 'C++' },
  hpp: { lang: 'cpp', label: 'C++ Header' },
  hh: { lang: 'cpp', label: 'C++ Header' },
  cs: { lang: 'csharp', label: 'C#' },
  sql: { lang: 'sql', label: 'SQL' },
  rb: { lang: 'ruby', label: 'Ruby' },
  php: { lang: 'php', label: 'PHP' },
  lua: { lang: 'lua', label: 'Lua' },
  diff: { lang: 'diff', label: 'Diff' },
  patch: { lang: 'diff', label: 'Patch' },
  txt: { lang: 'plaintext', label: 'Plain Text' },
  log: { lang: 'plaintext', label: 'Log' },
}

const FILENAME_TO_LANG: Record<string, { lang: string; label: string }> = {
  makefile: { lang: 'makefile', label: 'Makefile' },
  gnumakefile: { lang: 'makefile', label: 'Makefile' },
  dockerfile: { lang: 'bash', label: 'Dockerfile' },
  '.gitignore': { lang: 'ini', label: 'Gitignore' },
  '.npmrc': { lang: 'ini', label: 'NPMRC' },
  '.env': { lang: 'ini', label: 'ENV' },
}

export function detectCodeLanguage(filePath: string): { lang: string | null; label: string } {
  const base = (filePath.split(/[\\/]/).pop() || filePath).trim().toLowerCase()
  if (FILENAME_TO_LANG[base]) {
    const entry = FILENAME_TO_LANG[base]
    return { lang: hljs.getLanguage(entry.lang) ? entry.lang : null, label: entry.label }
  }
  if (base.startsWith('.env.')) {
    return { lang: hljs.getLanguage('ini') ? 'ini' : null, label: 'ENV' }
  }
  const dotIdx = base.lastIndexOf('.')
  if (dotIdx > 0 && dotIdx < base.length - 1) {
    const ext = base.slice(dotIdx + 1)
    const entry = EXT_TO_LANG[ext]
    if (entry) {
      return { lang: hljs.getLanguage(entry.lang) ? entry.lang : null, label: entry.label }
    }
    return { lang: null, label: ext.toUpperCase() }
  }
  return { lang: null, label: 'Text' }
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Splits highlight.js HTML into per-line HTML strings while balancing any
 * multi-line <span class="hljs-..."> tags across line breaks.
 */
export function splitHighlightedLines(html: string): string[] {
  const rawLines = html.split('\n')
  const result: string[] = []
  const openTags: string[] = []
  const tagRegex = /<(\/?)span([^>]*)>/g

  for (const rawLine of rawLines) {
    const prefix = openTags.join('')
    tagRegex.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = tagRegex.exec(rawLine)) !== null) {
      if (match[1] === '/') {
        openTags.pop()
      } else {
        openTags.push(`<span${match[2]}>`)
      }
    }
    const suffix = '</span>'.repeat(openTags.length)
    result.push(`${prefix}${rawLine}${suffix}`)
  }

  return result
}

export function highlightCodeToLines(content: string, filePath: string): HighlightedCodeResult {
  const normalized = content.replace(/\r\n/g, '\n')
  const detected = detectCodeLanguage(filePath)
  const rawLines = normalized.split('\n')

  if (
    !detected.lang ||
    detected.lang === 'plaintext' ||
    normalized.length > MAX_HIGHLIGHT_CHARS ||
    rawLines.length > MAX_HIGHLIGHT_LINES
  ) {
    return {
      language: detected.lang,
      label: detected.label,
      lines: rawLines.map(escapeHtml),
      highlighted: false,
    }
  }

  try {
    const rendered = hljs.highlight(normalized, { language: detected.lang, ignoreIllegals: true }).value
    return {
      language: detected.lang,
      label: detected.label,
      lines: splitHighlightedLines(rendered),
      highlighted: true,
    }
  } catch {
    return {
      language: detected.lang,
      label: detected.label,
      lines: rawLines.map(escapeHtml),
      highlighted: false,
    }
  }
}
