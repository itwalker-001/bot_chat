const imageTypes: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon',
}

export function imageMimeType(filePath: string): string | undefined {
  return imageTypes[filePath.match(/\.([a-z\d]+)$/i)?.[1].toLowerCase() ?? '']
}

export function isSvgPath(filePath: string): boolean {
  return /\.svg$/i.test(filePath)
}

export function isRasterImagePath(filePath: string): boolean {
  const mime = imageMimeType(filePath)
  return Boolean(mime && mime !== 'image/svg+xml')
}

/** True when preview failed only due to preview limits (size/format), so downloading the file still makes sense. */
export function isDownloadablePreviewError(error: string | undefined): boolean {
  if (!error) return false
  return /文件超过|不是 UTF-8|暂不支持预览|无法在浏览器中预览|不是有效的 PDF/.test(error)
}
