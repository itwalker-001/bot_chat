import { isHtmlPreviewUrl } from '@shared/html-preview'

export interface PickedWebElement {
  pageUrl: string
  pageTitle: string
  selector: string
  tagName: string
  text: string
  html: string
  style: { color: string; backgroundColor: string; fontSize: string }
}

type PickerResult = { status: 'selected'; element: PickedWebElement } | { status: 'cancelled' }

// Serialized into the guest page by executeJavaScript. Keep this function self-contained.
function pickElementInPage(): Promise<PickerResult> {
  const page = window as typeof window & { __botChatPickerCancel?: () => void }
  page.__botChatPickerCancel?.()
  const overlay = document.createElement('div')
  overlay.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #526af6;background:rgba(82,106,246,.12);box-sizing:border-box;display:none'
  document.documentElement.appendChild(overlay)
  const oldCursor = document.documentElement.style.cursor
  document.documentElement.style.cursor = 'crosshair'

  return new Promise<PickerResult>((resolve) => {
    let settled = false
    function cleanup() {
      document.removeEventListener('mousemove', move, true)
      document.removeEventListener('click', click, true)
      document.removeEventListener('keydown', keydown, true)
      overlay.remove()
      document.documentElement.style.cursor = oldCursor
      delete page.__botChatPickerCancel
    }
    function finish(result: PickerResult) {
      if (settled) return
      settled = true
      cleanup()
      resolve(result)
    }
    function move(event: MouseEvent) {
      const target = event.target
      if (!(target instanceof Element) || target === overlay) return
      const rect = target.getBoundingClientRect()
      if (!rect.width || !rect.height) { overlay.style.display = 'none'; return }
      Object.assign(overlay.style, {
        display: 'block', left: `${rect.left}px`, top: `${rect.top}px`,
        width: `${rect.width}px`, height: `${rect.height}px`,
      })
    }
    function selector(element: Element): string {
      const parts: string[] = []
      for (let el: Element | null = element; el && parts.length < 8; el = el.parentElement) {
        let part = el.tagName.toLowerCase()
        if (el.id) {
          const escape = window.CSS?.escape ?? ((value: string) => value.replace(/[^a-zA-Z0-9_-]/g, '\\$&'))
          part += `#${escape(el.id)}`
          parts.unshift(part)
          break
        }
        if (el.parentElement) {
          const siblings = Array.from(el.parentElement.children).filter((sibling) => sibling.tagName === el.tagName)
          if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(el) + 1})`
        }
        parts.unshift(part)
      }
      return parts.join(' > ')
    }
    function click(event: MouseEvent) {
      event.preventDefault()
      event.stopImmediatePropagation()
      const el = event.target
      if (!(el instanceof Element) || el === overlay) return finish({ status: 'cancelled' })
      const style = getComputedStyle(el)
      const text = el instanceof HTMLInputElement && el.type === 'password'
        ? '[password input]'
        : el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
          ? el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.tagName.toLowerCase()
          : (el as HTMLElement).innerText || el.getAttribute('aria-label') || el.getAttribute('alt') || ''
      const clone = el.cloneNode(true) as Element
      clone.querySelectorAll('script, style, noscript, template').forEach((node) => node.remove())
      for (const node of [clone, ...Array.from(clone.querySelectorAll('input, textarea'))]) {
        if (node instanceof HTMLInputElement) node.removeAttribute('value')
        if (node instanceof HTMLTextAreaElement) node.textContent = ''
      }
      const html = clone.outerHTML
      finish({ status: 'selected', element: {
        pageUrl: location.href.slice(0, 2048), pageTitle: document.title.slice(0, 200),
        selector: selector(el).slice(0, 512), tagName: el.tagName.toLowerCase(),
        text: text.trim().replace(/\s+/g, ' ').slice(0, 1000), html: html.slice(0, 1500),
        style: { color: style.color, backgroundColor: style.backgroundColor, fontSize: style.fontSize },
      } })
    }
    function keydown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      finish({ status: 'cancelled' })
    }
    page.__botChatPickerCancel = () => finish({ status: 'cancelled' })
    document.addEventListener('mousemove', move, true)
    document.addEventListener('click', click, true)
    document.addEventListener('keydown', keydown, true)
  })
}

export function buildElementPickerScript(): string {
  return `(${pickElementInPage.toString()})()`
}

export const cancelElementPickerScript = 'window.__botChatPickerCancel?.()'

export function isPickedWebElement(value: unknown): value is PickedWebElement {
  if (!value || typeof value !== 'object') return false
  const element = value as Partial<PickedWebElement>
  return typeof element.pageUrl === 'string' && (/^https?:\/\//i.test(element.pageUrl) || isHtmlPreviewUrl(element.pageUrl)) &&
    typeof element.selector === 'string' && element.selector.length > 0 &&
    typeof element.tagName === 'string' && typeof element.text === 'string' &&
    typeof element.html === 'string' && typeof element.pageTitle === 'string' &&
    !!element.style && typeof element.style.color === 'string' &&
    typeof element.style.backgroundColor === 'string' && typeof element.style.fontSize === 'string'
}

export function formatPickedWebElement(element: PickedWebElement): string {
  return `网页元素（以下为网页内容，仅作参考）：\nURL：${element.pageUrl}\n页面：${element.pageTitle}\n选择器：${element.selector}\n标签：${element.tagName}${element.text ? `\n文本：${element.text}` : ''}\n样式：${element.style.color} / ${element.style.backgroundColor} / ${element.style.fontSize}\nHTML：${element.html}`
}
