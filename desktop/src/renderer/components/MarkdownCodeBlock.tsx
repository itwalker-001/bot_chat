import { isValidElement, type ComponentPropsWithoutRef, type ReactNode } from 'react'
import { Check, Copy } from 'lucide-react'
import type { Components } from 'react-markdown'
import { useCopy } from '../hooks/useCopy'
import { Tooltip } from './Tooltip'
import { MermaidBlock, type SaveMermaidAsArtifactFn } from './MermaidBlock'
import { extractLanguageFromClassName, isMermaidCodeBlock } from './mermaid-utils'

function extractTextContent(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractTextContent).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractTextContent(node.props.children)
  }
  return ''
}

function extractCodeElementInfo(children: ReactNode): { language: string; code: string } {
  const target = Array.isArray(children) ? children.find((child) => isValidElement(child)) : children
  if (isValidElement<{ className?: string; children?: ReactNode }>(target)) {
    const language = extractLanguageFromClassName(target.props.className)
    const code = extractTextContent(target.props.children).replace(/\n$/, '')
    return { language, code }
  }
  return {
    language: '',
    code: extractTextContent(children).replace(/\n$/, ''),
  }
}

export function MarkdownCodeBlock({
  children,
  onSaveMermaidAsArtifact,
  ...props
}: ComponentPropsWithoutRef<'pre'> & { onSaveMermaidAsArtifact?: SaveMermaidAsArtifactFn }) {
  const { copied, copy } = useCopy()
  const { language, code } = extractCodeElementInfo(children)

  if (isMermaidCodeBlock(language, code)) {
    return <MermaidBlock code={code} onSaveAsArtifact={onSaveMermaidAsArtifact} />
  }

  return (
    <div className="md-code-block">
      <Tooltip content={copied ? '已复制代码' : '复制代码'}>
        <button
          type="button"
          className={`md-code-copy-btn ${copied ? 'is-copied' : ''}`}
          aria-label={copied ? '已复制代码' : '复制代码'}
          onClick={() => void copy(code)}
        >
          {copied ? (
            <>
              <Check size={12} />
              <span>已复制</span>
            </>
          ) : (
            <>
              <Copy size={12} />
              <span>复制</span>
            </>
          )}
        </button>
      </Tooltip>
      <pre {...props}>{children}</pre>
    </div>
  )
}

export const renderMarkdownPre: Components['pre'] = ({ node: _node, ...props }) => (
  <MarkdownCodeBlock {...props} />
)

export function createMarkdownPreRenderer(onSaveMermaidAsArtifact?: SaveMermaidAsArtifactFn): Components['pre'] {
  if (!onSaveMermaidAsArtifact) return renderMarkdownPre
  return ({ node: _node, ...props }) => (
    <MarkdownCodeBlock {...props} onSaveMermaidAsArtifact={onSaveMermaidAsArtifact} />
  )
}
