/// <reference types="vite/client" />
import type { DetailedHTMLProps, HTMLAttributes } from 'react'
import type { DesktopApi } from '../shared/ipc'

export interface ElectronWebviewElement extends HTMLElement {
  src: string
  partition: string
  loadURL(url: string): Promise<void>
  reload(): void
  stop(): void
  goBack(): void
  goForward(): void
  canGoBack(): boolean
  canGoForward(): boolean
  getURL(): string
  getTitle(): string
  getWebContentsId(): number
  executeJavaScript(code: string): Promise<unknown>
}

declare global {
  interface Window {
    desktopApi: DesktopApi
  }
  namespace JSX {
    interface IntrinsicElements {
      webview: DetailedHTMLProps<
        HTMLAttributes<ElectronWebviewElement> & {
          src?: string
          partition?: string
          allowpopups?: string
          plugins?: boolean
        },
        ElectronWebviewElement
      >
    }
  }
}

export {}
