const imageTypes: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon',
}

export function imageMimeType(filePath: string): string | undefined {
  return imageTypes[filePath.match(/\.([a-z\d]+)$/i)?.[1].toLowerCase() ?? '']
}
