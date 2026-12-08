export interface FileLinkTarget {
  path: string
  line?: number
  column?: number
}

/** Keep file links separate from web URLs and executable/custom URL schemes. */
export function isFileLink(href: string): boolean {
  return Boolean(href) && !href.startsWith('#') && !href.startsWith('//') && (
    /^file:\/\//i.test(href) || /^[a-z]:[\\/]/i.test(href) || !/^[a-z][a-z\d+.-]*:/i.test(href)
  )
}

export function parseFileLink(href: string): FileLinkTarget {
  if (!isFileLink(href)) throw new Error('不支持的文件链接')
  let value = href
  if (/^file:\/\//i.test(value)) {
    const url = new URL(value)
    if (url.hostname && url.hostname !== 'localhost') throw new Error('不支持网络共享文件链接')
    value = url.pathname + url.hash
    if (/^\/[a-z]:\//i.test(value)) value = value.slice(1)
  }
  const hashIndex = value.indexOf('#')
  const fragment = hashIndex >= 0 ? value.slice(hashIndex + 1) : ''
  const rawPath = hashIndex >= 0 ? value.slice(0, hashIndex) : value
  let filePath: string
  try {
    filePath = decodeURIComponent(rawPath)
  } catch {
    throw new Error('文件链接包含无效编码')
  }
  if (!filePath || /[\0\r\n]/.test(filePath)) throw new Error('文件路径无效')
  const suffix = filePath.match(/:(\d+)(?::(\d+))?$/)
  const location = fragment.match(/^L(\d+)(?:C(\d+))?(?:-L?\d+)?$/i)
  if (suffix) filePath = filePath.slice(0, suffix.index)
  const line = Number(location?.[1] ?? suffix?.[1]) || undefined
  const column = Number(location?.[2] ?? suffix?.[2]) || undefined
  return { path: filePath, line, column }
}

export function isHtmlFileLink(href: string): boolean {
  try {
    const target = parseFileLink(href)
    return /\.html?$/i.test(target.path) && !target.line
  } catch {
    return false
  }
}

export function isBrowserFileLink(href: string): boolean {
  if (isHtmlFileLink(href)) return true
  try {
    return /\.pdf$/i.test(parseFileLink(href).path)
  } catch {
    return false
  }
}
