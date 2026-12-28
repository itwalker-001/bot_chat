import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { FileText, Plus, Trash2 } from 'lucide-react'
import { confirmAction } from '../ui'
import { Tooltip } from './Tooltip'
import { renderMarkdownPre } from './MarkdownCodeBlock'

export function WikiPages({
  open, scope, id, mode, onIndexChange,
}: {
  open: boolean
  scope: 'bot' | 'project'
  id: string
  mode: 'preview' | 'source'
  onIndexChange: (content: string) => void
}) {
  const [pages, setPages] = useState<string[]>([])
  const [selected, setSelected] = useState('MEMORY.md')
  const [content, setContent] = useState('')
  const [error, setError] = useState('')
  const writes = useRef<Promise<void>>(Promise.resolve())

  function save(name: string, text: string): Promise<void> {
    const next = writes.current.catch(() => undefined).then(() => window.desktopApi.workspace.writeWikiPage(scope, id, name, text))
    writes.current = next
    void next.catch((err: unknown) => setError(String(err)))
    return next
  }

  useEffect(() => {
    if (!open || !id) return
    let cancelled = false
    setSelected('MEMORY.md')
    void Promise.all([
      window.desktopApi.workspace.listWikiPages(scope, id),
      window.desktopApi.workspace.readWikiPage(scope, id, 'MEMORY.md'),
    ]).then(([names, text]) => {
      if (cancelled) return
      setPages(names)
      setContent(text)
      onIndexChange(text)
      setError('')
    }).catch((err: unknown) => { if (!cancelled) setError(String(err)) })
    return () => { cancelled = true }
  }, [open, scope, id])

  useEffect(() => {
    if (!open || !id || mode !== 'preview') return
    let cancelled = false
    const unsubscribe = window.desktopApi.chat.onAgentEvent(({ event }) => {
      if (event.type !== 'turn_end') return
      void writes.current.then(() => Promise.all([
        window.desktopApi.workspace.listWikiPages(scope, id),
        window.desktopApi.workspace.readWikiPage(scope, id, selected),
      ])).then(([names, text]) => {
        if (cancelled) return
        setPages(names)
        setContent(text)
        setError('')
      }).catch((err: unknown) => { if (!cancelled) setError(String(err)) })
    })
    return () => { cancelled = true; unsubscribe() }
  }, [open, scope, id, mode, selected])

  async function selectPage(name: string) {
    try {
      await writes.current
      const text = await window.desktopApi.workspace.readWikiPage(scope, id, name)
      setSelected(name)
      setContent(text)
      setError('')
    } catch (err) { setError(String(err)) }
  }

  function update(text: string) {
    setContent(text)
    void save(selected, text)
    if (selected === 'MEMORY.md') onIndexChange(text)
  }

  async function addPage() {
    const slug = window.prompt('新页面文件名（小写字母、数字、连字符）')?.trim().replace(/\.md$/, '')
    if (!slug) return
    const name = `${slug}.md`
    if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(slug) || pages.includes(name)) {
      setError('文件名无效或已存在')
      return
    }
    try {
      await save(name, `# ${slug}\n`)
      const index = await window.desktopApi.workspace.readWikiPage(scope, id, 'MEMORY.md')
      const updated = `${index.trimEnd()}\n\n- [${slug}](${name})：${slug}\n`
      await save('MEMORY.md', updated)
      onIndexChange(updated)
      setPages((current) => [...current, name])
      await selectPage(name)
    } catch (err) { setError(String(err)) }
  }

  async function removePage() {
    if (selected === 'MEMORY.md') return
    const ok = await confirmAction({
      title: `删除记忆页面「${selected}」？`,
      description: '删除后该页面内容及 MEMORY.md 中的对应索引条目将被移除，无法恢复。',
      confirmLabel: '确认删除',
      confirmTone: 'danger',
    })
    if (!ok) return
    try {
      const index = await window.desktopApi.workspace.readWikiPage(scope, id, 'MEMORY.md')
      const updated = index.split('\n').filter((line) => !line.includes(`](${selected})`)).join('\n')
      await save('MEMORY.md', updated)
      onIndexChange(updated)
      await window.desktopApi.workspace.deleteWikiPage(scope, id, selected)
      setPages((current) => current.filter((name) => name !== selected))
      await selectPage('MEMORY.md')
    } catch (err) { setError(String(err)) }
  }

  return (
    <div className="wiki-pages">
      <nav aria-label="记忆页面" className="wiki-pages-nav">
        <div className="wiki-pages-nav-head">
          <span>文件</span>
          <Tooltip content="新增页面"><button type="button" className="icon-btn"  aria-label="新增页面" onClick={() => void addPage()}><Plus size={15} /></button></Tooltip>
        </div>
        <div className="wiki-pages-list">
          {pages.map((name) => (
            <Tooltip key={name} content={name}><button type="button" className={`wiki-page-item${selected === name ? ' is-active' : ''}`}
               onClick={() => void selectPage(name)} aria-current={selected === name ? 'page' : undefined}>
              <FileText size={14} aria-hidden="true" />
              <span>{name}</span>
            </button></Tooltip>
          ))}
        </div>
      </nav>
      <section className="wiki-pages-content" aria-label={selected}>
        <div className="wiki-pages-content-head">
          <Tooltip content={selected}><span className="wiki-pages-filename" >{selected}</span></Tooltip>
          {selected !== 'MEMORY.md' && <Tooltip content="删除页面"><button type="button" className="icon-btn"  aria-label="删除页面" onClick={() => void removePage()}><Trash2 size={15} /></button></Tooltip>}
        </div>
        {error && <p role="alert" className="wiki-pages-error">{error}</p>}
        {mode === 'source' ? (
          <textarea className="wiki-pages-editor mono-input" aria-label={`${selected} 源码`} value={content} onChange={(e) => update(e.target.value)} />
        ) : (
          <div className="markdown-preview wiki-pages-preview">
            <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{
              pre: renderMarkdownPre,
              a: ({ href, children }) => {
                const name = href?.replace(/^\.\//, '')
                return name && pages.includes(name) ? (
                  <a href={href} onClick={(event) => { event.preventDefault(); void selectPage(name) }}>{children}</a>
                ) : <span>{children}</span>
              },
            }}>{content}</ReactMarkdown>
          </div>
        )}
      </section>
    </div>
  )
}
