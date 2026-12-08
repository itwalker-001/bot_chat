export const HTML_PREVIEW_SCHEME = 'botchat-preview'

export function isHtmlPreviewUrl(value: string): boolean {
  return /^botchat-preview:\/\/[a-f\d-]+\//i.test(value)
}
