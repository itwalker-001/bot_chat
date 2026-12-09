import { defaultUrlTransform, type Components, type UrlTransform } from 'react-markdown'
import { isFileLink } from '@shared/file-links'
import { Tooltip } from './Tooltip'

export const transformDocumentUrl: UrlTransform = (url, key) =>
  (key === 'href' || key === 'src') && isFileLink(url) ? url : defaultUrlTransform(url)

export function documentLinkRenderer(
  onOpenUrl?: (url: string, opts?: { external?: boolean }) => void,
  onOpenFile?: (href: string) => void,
): Components['a'] {
  return function DocumentLink({ node: _node, href, children, onClick, ...props }) {
    const isWeb = Boolean(href && /^https?:\/\//i.test(href))
    return (
      <Tooltip content={isWeb ? `${href}\n点击在内置浏览器预览 · Ctrl/Cmd+点击在系统浏览器打开` : href}><a {...props} href={href}
        onClick={(event) => {
          onClick?.(event)
          if (event.defaultPrevented || !href || href.startsWith('#')) return
          event.preventDefault()
          if (isWeb) {
            if (onOpenUrl) onOpenUrl(href, { external: event.metaKey || event.ctrlKey })
            else void window.desktopApi.window.openExternal(href)
          } else if (/^mailto:/i.test(href)) {
            void window.desktopApi.window.openExternal(href)
          } else if (isFileLink(href)) {
            onOpenFile?.(href)
          }
        }}
      >{children}</a></Tooltip>
    )
  }
}
