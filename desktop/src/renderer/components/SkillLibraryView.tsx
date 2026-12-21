import { useEffect, useMemo, useRef, useState, type ClipboardEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import * as Popover from '@radix-ui/react-popover'
import {
  Check,
  ChevronDown,
  ExternalLink,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Pencil,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react'
import { MAX_ATTACHMENT_BYTES, formatAttachmentSize } from '@shared/attachment-limits'
import type { ModelOption } from '../../shared/events'
import type { BotSkillInfo, GlobalSkillsResult, SkillMetaPatch } from '../../shared/ipc'
import {
  SKILL_CURATOR_BOT_ID,
  SKILL_CURATOR_PROJECT_ID,
  defaultTabId,
  directConvId,
  engineNames,
  type ArtifactRef,
  type Conversation,
  type DirectTab,
  type EngineId,
  type InteractionResolution,
  type Message,
  type MessageAttachment,
  type Person,
  type ThinkingLevel,
} from '../../shared/types'
import { Avatar } from './Avatars'
import type { ConfirmDialogState } from './BotSkillsDialog'
import { ChatComposer } from './ChatComposer'
import { ComposerAttachmentsStrip } from './ComposerAttachmentsStrip'
import { readFileAsBase64 } from './ComposerParts'
import { ComposerStatusBar } from './ComposerStatusBar'
import { ImageLightbox, MessageBubble, MessageExtras, MessageToolTrace } from './MessageCards'
import { customThinkingLabel, displayModel, EngineIcon, ModelFields } from './ModelFields'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import { toast } from '../ui'
import {
  SKILL_COLOR_OPTIONS,
  SKILL_ICON_OPTIONS,
  SUGGESTED_SKILL_CATEGORIES,
  SkillBadgeIcon,
  getSkillCategory,
  resolveSkillColorId,
  resolveSkillIconId,
} from './SkillBadgeIcon'
import { Tooltip } from './Tooltip'

const EMPTY_ARTIFACTS: ArtifactRef[] = []

export interface SkillLibraryViewProps {
  people: Record<string, Person>
  curatorConversation: Conversation | undefined
  curatorTab: DirectTab | undefined
  curatorMessages: Message[]
  curatorStreamKey: string | undefined
  availableEngines: EngineId[]
  modelsByEngine: Record<string, ModelOption[]>
  onRequestConfirm: (dialog: ConfirmDialogState) => void
  onEnsureCurator: () => Promise<{ bot: Person; conversationId: string; tabId: string } | null>
  onSendCuratorMessage: (
    conversationId: string,
    tabId: string,
    text: string,
    attachments?: MessageAttachment[],
  ) => Promise<void>
  onStopCurator: (streamKey: string) => Promise<void>
  onUpdateCuratorConfig: (
    botId: string,
    tabId: string,
    patch: { engine: EngineId; model: string; thinkingLevel: ThinkingLevel },
  ) => Promise<void>
  onRefreshModels: (engine: EngineId) => Promise<void>
  onPickAttachments: () => Promise<MessageAttachment[]>
  onResolveApproval: (
    messageId: string,
    decision: 'approved' | 'rejected' | InteractionResolution,
  ) => Promise<void>
  onOpenUrl: (url: string, opts?: { external?: boolean }) => void
}

export function SkillLibraryView({
  people,
  curatorConversation,
  curatorTab,
  curatorMessages,
  curatorStreamKey,
  availableEngines,
  modelsByEngine,
  onRequestConfirm,
  onEnsureCurator,
  onSendCuratorMessage,
  onStopCurator,
  onUpdateCuratorConfig,
  onRefreshModels,
  onPickAttachments,
  onResolveApproval,
  onOpenUrl,
}: SkillLibraryViewProps) {
  const [globalSkills, setGlobalSkills] = useState<GlobalSkillsResult>({ skillsDir: '', skills: [] })
  const [loading, setLoading] = useState(false)
  const [query, setQuery] = useState('')
  const [sortBy, setSortBy] = useState<'default' | 'latest'>('default')
  const [selectedCategory, setSelectedCategory] = useState<string>('全部')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  // Edit metadata modal
  const [editingSkill, setEditingSkill] = useState<BotSkillInfo | null>(null)
  const [editDraft, setEditDraft] = useState<SkillMetaPatch>({})
  const [savingMeta, setSavingMeta] = useState(false)

  // Built-in Skill Curator Assistant drawer
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [curatorIds, setCuratorIds] = useState<{ conversationId: string; tabId: string } | null>(null)
  const [curatorDraft, setCuratorDraft] = useState('')
  const [curatorAttachments, setCuratorAttachments] = useState<MessageAttachment[]>([])
  const [curatorDragOver, setCuratorDragOver] = useState(false)
  const [curatorLightbox, setCuratorLightbox] = useState<{ src: string; name: string } | null>(null)
  const [expandedToolIds, setExpandedToolIds] = useState<Record<string, boolean>>({})
  const [expandedArtifactIds, setExpandedArtifactIds] = useState<Record<string, boolean>>({})
  const [curatorReady, setCuratorReady] = useState(false)
  const curatorScrollRef = useRef<HTMLDivElement | null>(null)
  const prevStreamingRef = useRef(false)

  const curatorConvId = curatorIds?.conversationId ?? curatorConversation?.id ?? directConvId(SKILL_CURATOR_PROJECT_ID, SKILL_CURATOR_BOT_ID)
  const curatorTabId = curatorIds?.tabId ?? curatorTab?.id ?? defaultTabId(SKILL_CURATOR_BOT_ID, SKILL_CURATOR_PROJECT_ID)
  const curatorBot = people[SKILL_CURATOR_BOT_ID]
  const curatorStreaming = Boolean(curatorStreamKey)
  const curatorEngine = (curatorTab?.engine ?? curatorBot?.engine ?? availableEngines[0] ?? 'pi') as EngineId
  const curatorModel = curatorTab?.model !== undefined ? curatorTab.model : (curatorBot?.model ?? '')
  const curatorThinkingLevel = (
    curatorTab?.thinkingLevel !== undefined ? curatorTab.thinkingLevel : (curatorBot?.thinkingLevel ?? '')
  ) as ThinkingLevel
  const curatorThinkingText = customThinkingLabel(
    curatorEngine,
    curatorModel,
    curatorThinkingLevel,
    modelsByEngine[curatorEngine],
  )

  async function addCuratorFiles(files: File[]) {
    const store = useWorkspaceStore.getState()
    const saved: MessageAttachment[] = []
    const tooLarge: string[] = []
    const failed: string[] = []
    for (const file of files) {
      const displayName = file.name || '未命名文件'
      if (file.size > MAX_ATTACHMENT_BYTES) {
        tooLarge.push(`${displayName}（${formatAttachmentSize(file.size)}）`)
        continue
      }
      try {
        const base64 = await readFileAsBase64(file)
        const att = await store.saveAttachment({
          name: file.name || `pasted-${Date.now()}.${file.type.split('/')[1] || 'bin'}`,
          mimeType: file.type || 'application/octet-stream',
          base64,
        })
        saved.push(att)
      } catch {
        failed.push(displayName)
      }
    }
    const notices: string[] = []
    if (tooLarge.length) {
      notices.push(`拖拽或粘贴时，单个文件不能超过 ${formatAttachmentSize(MAX_ATTACHMENT_BYTES)}。已跳过：${tooLarge.join('、')}`)
    }
    if (failed.length) notices.push(`读取失败：${failed.join('、')}`)
    if (notices.length) toast.warning(notices.join('；'), { duration: 6000 })
    if (saved.length > 0) {
      setCuratorAttachments((prev) => [...prev, ...saved])
    }
  }

  function handleCuratorPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const items = Array.from(e.clipboardData?.items ?? [])
    const files = items
      .filter((it) => it.kind === 'file')
      .map((it) => it.getAsFile())
      .filter((f): f is File => Boolean(f))
    if (files.length > 0) {
      e.preventDefault()
      void addCuratorFiles(files)
    }
  }

  async function refreshSkills() {
    setLoading(true)
    try {
      const res = await window.desktopApi.workspace.listGlobalSkills()
      setGlobalSkills(res)
    } catch {
      setGlobalSkills({ skillsDir: '', skills: [] })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void refreshSkills()
  }, [])

  // Auto-refresh skills grid whenever the built-in Skill Curator finishes a turn
  useEffect(() => {
    if (prevStreamingRef.current && !curatorStreaming) {
      void refreshSkills()
    }
    prevStreamingRef.current = curatorStreaming
  }, [curatorStreaming])

  // Auto-scroll assistant chat
  useEffect(() => {
    if (!assistantOpen) return
    const el = curatorScrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [assistantOpen, curatorMessages.length, curatorStreaming])

  async function openAssistant(prefillPrompt?: string, autoSend = false) {
    setAssistantOpen(true)
    setError('')
    try {
      let ids = curatorIds
      if (!ids || !curatorReady) {
        const ensured = await onEnsureCurator()
        if (ensured) {
          ids = { conversationId: ensured.conversationId, tabId: ensured.tabId }
          setCuratorIds(ids)
          setCuratorReady(true)
        }
      }
      if (prefillPrompt) {
        if (autoSend && ids && !curatorStreaming) {
          setCuratorDraft('')
          await onSendCuratorMessage(ids.conversationId, ids.tabId, prefillPrompt)
        } else {
          setCuratorDraft(prefillPrompt)
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '启动技能助手失败')
    }
  }

  async function handleImportSkill() {
    setError('')
    setNotice('')
    try {
      const res = await window.desktopApi.workspace.importGlobalSkill()
      setGlobalSkills({ skillsDir: res.skillsDir, skills: res.skills })
      if (!res.canceled && res.imported) {
        setNotice(`已导入「${res.imported.displayName || res.imported.name}」到全局技能库`)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入技能失败')
    }
  }

  function handleRequestDelete(skill: BotSkillInfo) {
    onRequestConfirm({
      title: `删除全局技能「${skill.displayName || skill.name}」`,
      description: '将从全局技能库中移除该技能文件，已复制到各 Bot 专属目录的副本不受影响。',
      confirmLabel: '确认删除',
      onConfirm: async () => {
        setError('')
        setNotice('')
        try {
          const res = await window.desktopApi.workspace.removeGlobalSkill(skill.path)
          setGlobalSkills(res)
          setNotice(`已从全局技能库删除「${skill.displayName || skill.name}」`)
        } catch (err) {
          setError(err instanceof Error ? err.message : '删除失败')
        }
      },
    })
  }

  function openEditDialog(skill: BotSkillInfo) {
    setEditingSkill(skill)
    setEditDraft({
      displayName: skill.displayName ?? skill.name,
      description: skill.description ?? '',
      category: getSkillCategory(skill),
      author: skill.author ?? '',
      sourceUrl: skill.sourceUrl ?? '',
      icon: resolveSkillIconId(skill),
      color: resolveSkillColorId(skill),
    })
  }

  async function handleSaveMeta() {
    if (!editingSkill) return
    setSavingMeta(true)
    setError('')
    try {
      const res = await window.desktopApi.workspace.updateGlobalSkillMeta(editingSkill.path, editDraft)
      setGlobalSkills(res)
      setNotice(`已更新「${editDraft.displayName || editingSkill.name}」的展示信息`)
      setEditingSkill(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存技能信息失败')
    } finally {
      setSavingMeta(false)
    }
  }

  // Dynamically build category tabs from currently installed/imported skills
  const dynamicCategories = useMemo(() => {
    const named = new Set<string>()
    let hasUncategorized = false
    for (const skill of globalSkills.skills) {
      const cat = getSkillCategory(skill)
      if (cat) named.add(cat)
      else hasUncategorized = true
    }
    const sorted = Array.from(named).sort((a, b) => a.localeCompare(b, 'zh-CN'))
    const tabs = ['全部', ...sorted]
    if (hasUncategorized && sorted.length > 0) {
      tabs.push('未分类')
    }
    return tabs
  }, [globalSkills.skills])

  const categorySuggestions = useMemo(() => {
    const set = new Set<string>(SUGGESTED_SKILL_CATEGORIES)
    for (const skill of globalSkills.skills) {
      const cat = getSkillCategory(skill)
      if (cat) set.add(cat)
    }
    return Array.from(set)
  }, [globalSkills.skills])

  useEffect(() => {
    if (!dynamicCategories.includes(selectedCategory)) {
      setSelectedCategory('全部')
    }
  }, [dynamicCategories, selectedCategory])

  const filteredSkills = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = globalSkills.skills.filter((skill) => {
      const cat = getSkillCategory(skill)
      if (selectedCategory === '未分类') {
        if (cat) return false
      } else if (selectedCategory !== '全部' && cat !== selectedCategory) {
        return false
      }
      if (!q) return true
      return (
        (skill.displayName ?? '').toLowerCase().includes(q) ||
        skill.name.toLowerCase().includes(q) ||
        skill.description.toLowerCase().includes(q) ||
        (skill.author ?? '').toLowerCase().includes(q) ||
        cat.toLowerCase().includes(q)
      )
    })
    if (sortBy === 'latest') {
      return [...list].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    }
    return list
  }, [globalSkills.skills, query, selectedCategory, sortBy])

  async function handleSendCurator() {
    const text = curatorDraft.trim()
    if ((!text && curatorAttachments.length === 0) || curatorStreaming) return
    setError('')
    try {
      let ids = curatorIds
      if (!ids) {
        const ensured = await onEnsureCurator()
        if (!ensured) return
        ids = { conversationId: ensured.conversationId, tabId: ensured.tabId }
        setCuratorIds(ids)
        setCuratorReady(true)
      }
      const atts = curatorAttachments.length > 0 ? curatorAttachments : undefined
      setCuratorDraft('')
      setCuratorAttachments([])
      await onSendCuratorMessage(ids.conversationId, ids.tabId, text, atts)
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送消息给技能助手失败')
    }
  }

  return (
    <div className="skill-library-shell">
      <div className="skill-library-main">
        <header className="skill-library-header">
          <div className="skill-library-title-group">
            <h1>技能库</h1>
            <span className="skill-library-count">{globalSkills.skills.length}</span>
            <Tooltip content={globalSkills.skillsDir}>
              <span className="skill-library-dir-chip">{globalSkills.skillsDir || '全局可复用技能目录'}</span>
            </Tooltip>
          </div>
          <div className="skill-library-header-actions">
            <button type="button" className="button-secondary" onClick={() => void handleImportSkill()}>
              <FolderPlus size={14} /> 导入 Skill
            </button>
            <button
              type="button"
              className="button-secondary"
              onClick={() => void window.desktopApi.workspace.openGlobalSkillsDir()}
            >
              <FolderOpen size={14} /> 打开目录
            </button>
            <button
              type="button"
              className="button-secondary"
              disabled={loading}
              onClick={() => void refreshSkills()}
            >
              <RefreshCw size={14} className={loading ? 'spin-icon' : ''} /> 刷新
            </button>
            <Tooltip content="让内置技能助手自动补全所有技能的中文显示名、Logo、分类与简介">
              <button
                type="button"
                className="button-secondary"
                onClick={() =>
                  void openAssistant(
                    '请检查当前全局技能库中的所有技能，帮我为缺少或不够清晰的技能自动补全/优化 SKILL.md frontmatter 中的 displayName（简洁中文显示名）、description（清晰中文简介）、category（分类）、author（作者）、sourceUrl（原始 Git 地址，如有来源）、icon（Logo图标）和 color（配色）。',
                    true,
                  )
                }
              >
                <Wand2 size={14} /> 智能整理显示名/Logo
              </button>
            </Tooltip>
            <button
              type="button"
              className={assistantOpen ? 'button-primary' : 'button-secondary'}
              onClick={() => {
                if (assistantOpen) setAssistantOpen(false)
                else void openAssistant()
              }}
            >
              <Sparkles size={14} /> 技能助手
            </button>
          </div>
        </header>

        <div className="skill-library-toolbar">
          <div className="skill-library-search-row">
            <div className="skill-library-search-input">
              <Search size={14} />
              <input
                type="text"
                placeholder="搜索技能名称、描述或作者…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <button type="button" className="icon-btn" aria-label="清除搜索" onClick={() => setQuery('')}>
                  <X size={13} />
                </button>
              )}
            </div>
            <div className="skill-library-sort-pills" role="group" aria-label="排序方式">
              <button
                type="button"
                className={sortBy === 'default' ? 'is-active' : ''}
                onClick={() => setSortBy('default')}
              >
                默认
              </button>
              <button
                type="button"
                className={sortBy === 'latest' ? 'is-active' : ''}
                onClick={() => setSortBy('latest')}
              >
                最新
              </button>
            </div>
          </div>

          {dynamicCategories.length > 1 && (
            <div className="skill-library-categories" role="tablist" aria-label="技能分类">
              {dynamicCategories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  role="tab"
                  aria-selected={selectedCategory === cat}
                  className={`skill-category-pill ${selectedCategory === cat ? 'is-active' : ''}`}
                  onClick={() => setSelectedCategory(cat)}
                >
                  {cat}
                </button>
              ))}
            </div>
          )}
        </div>

        {notice && <div className="skills-inline-notice skill-library-banner">{notice}</div>}
        {error && <div className="skills-inline-error skill-library-banner">{error}</div>}

        <div className="skill-library-grid-scroll">
          {filteredSkills.length > 0 ? (
            <div className="skill-library-grid">
              {filteredSkills.map((skill) => {
                const displayTitle = skill.displayName || skill.name
                const cat = getSkillCategory(skill)
                return (
                  <article key={skill.path} className="skill-market-card">
                    <div className="skill-market-card-head">
                      <SkillBadgeIcon skill={skill} size={18} />
                      <Tooltip content={`${displayTitle}${skill.displayName && skill.displayName !== skill.name ? ` (${skill.name})` : ''}`}>
                        <h3 className="skill-market-card-title">{displayTitle}</h3>
                      </Tooltip>
                    </div>

                    <Tooltip content={skill.description || '暂无描述'}>
                      <p className="skill-market-card-desc">
                        {skill.description || '暂无技能描述，可点击右下角编辑或让技能助手自动整理。'}
                      </p>
                    </Tooltip>

                    <div className="skill-market-card-foot">
                      <span className="skill-market-card-author">
                        {skill.author ? `by ${skill.author}` : skill.name}
                      </span>
                      <div className="skill-market-card-foot-right">
                        {cat && <span className="skill-market-cat-tag">{cat}</span>}
                        {skill.sourceUrl && (
                          <Tooltip content={`原始 Git：${skill.sourceUrl}`}>
                            <button
                              type="button"
                              className="icon-btn skill-card-mini-btn"
                              aria-label="打开原始 Git 仓库"
                              onClick={() => onOpenUrl(skill.sourceUrl!, { external: true })}
                            >
                              <GitBranch size={12} />
                            </button>
                          </Tooltip>
                        )}
                        <Tooltip content="编辑显示名、Logo、分类与原始 Git">
                          <button
                            type="button"
                            className="icon-btn skill-card-mini-btn"
                            onClick={() => openEditDialog(skill)}
                          >
                            <Pencil size={12} />
                          </button>
                        </Tooltip>
                        <Tooltip content="从全局技能库删除">
                          <button
                            type="button"
                            className="icon-btn skill-card-mini-btn skill-delete-btn"
                            onClick={() => handleRequestDelete(skill)}
                          >
                            <Trash2 size={12} />
                          </button>
                        </Tooltip>
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
          ) : globalSkills.skills.length > 0 ? (
            <div className="skill-library-empty">
              <p>未找到匹配的技能</p>
              <small>试试切换分类或清空搜索关键词。</small>
            </div>
          ) : (
            <div className="skill-library-empty">
              <p>全局技能库暂为空</p>
              <small>
                点击上方「导入 Skill」选择本地技能目录，或唤起内置「技能助手」帮你搜索、安装并自动整理技能的显示名与 Logo。
              </small>
              <div className="skill-library-empty-actions">
                <button type="button" className="button-secondary" onClick={() => void handleImportSkill()}>
                  <FolderPlus size={14} /> 导入本地 Skill
                </button>
                <button
                  type="button"
                  className="button-primary"
                  onClick={() => void openAssistant('帮我搜索并安装几个常用的开发与文档效率 Skill 到全局技能库，并整理好中文显示名和 Logo。')}
                >
                  <Sparkles size={14} /> 让技能助手帮忙安装
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {assistantOpen && (
        <aside className="skill-curator-drawer">
          <div className="skill-curator-head">
            <div className="skill-curator-title">
              <Avatar id={SKILL_CURATOR_BOT_ID} size="small" />
              <div>
                <strong>技能助手</strong>
                <small>内置助手 · 专属维护全局技能库</small>
              </div>
            </div>
            <button type="button" className="icon-btn" aria-label="收起技能助手" onClick={() => setAssistantOpen(false)}>
              <X size={16} />
            </button>
          </div>

          <div className="skill-curator-quick-prompts">
            <button
              type="button"
              disabled={curatorStreaming}
              onClick={() =>
                void openAssistant(
                  '请整理当前全局技能库里所有技能的 displayName（中文显示名）、description、category、author、icon 和 color。',
                  true,
                )
              }
            >
              <Wand2 size={12} /> 整理显示名/Logo
            </button>
            <button
              type="button"
              disabled={curatorStreaming}
              onClick={() => setCuratorDraft('帮我搜索并安装一个关于「」的 skill 到全局技能库，并补全中文显示名和 Logo。')}
            >
              <Search size={12} /> 搜索安装 Skill
            </button>
            <button
              type="button"
              disabled={curatorStreaming}
              onClick={() => setCuratorDraft('帮我在全局技能库新建一个 skill，用途是：')}
            >
              <Sparkles size={12} /> 新建 Skill
            </button>
          </div>

          <div className="messages skill-curator-messages" ref={curatorScrollRef}>
            <div className="timeline">
              {curatorMessages.length === 0 ? (
                <div className="skill-curator-welcome">
                  <p>你好！我是内置的<strong>技能助手</strong>。</p>
                  <small>
                    我的工作目录锁定在全局技能库，已内置 <code>find-skills</code>，可以帮你搜索安装开源 Skill、编写自定义 Skill，或一键智能整理所有 Skill 的中文显示名、Logo 图标和分类。
                  </small>
                </div>
              ) : (
                curatorMessages.map((m) => {
                  const isMe = m.sender === 'me'
                  const sender = people[m.sender]
                  const fallbackConv: Conversation = curatorConversation ?? {
                    id: curatorConvId,
                    projectId: SKILL_CURATOR_PROJECT_ID,
                    kind: 'direct',
                    name: '技能助手',
                    subtitle: '',
                    members: ['me', SKILL_CURATOR_BOT_ID],
                    pinned: false,
                    unread: 0,
                  }
                  return (
                    <div key={m.id} className={`message-row ${isMe ? 'mine' : ''}`}>
                      {!isMe && <Avatar id={m.sender} size="small" />}
                      <div className="message-body">
                        <div className="message-meta">
                          <strong>{isMe ? '我' : (sender?.name ?? '技能助手')}</strong>
                          <span>{m.time}</span>
                        </div>
                        <MessageBubble
                          message={m}
                          people={people}
                          onOpenUrl={onOpenUrl}
                          projectId={SKILL_CURATOR_PROJECT_ID}
                        />
                        <MessageToolTrace
                          message={m}
                          expandedToolIds={expandedToolIds}
                          onToggleTool={(id) =>
                            setExpandedToolIds((prev) => ({ ...prev, [id]: !prev[id] }))
                          }
                        />
                        <MessageExtras
                          message={m}
                          conversation={fallbackConv}
                          expandedToolIds={expandedToolIds}
                          expandedArtifactIds={expandedArtifactIds}
                          pinnedArtifacts={EMPTY_ARTIFACTS}
                          onToggleTool={(id) =>
                            setExpandedToolIds((prev) => ({ ...prev, [id]: !prev[id] }))
                          }
                          onToggleArtifact={(id) =>
                            setExpandedArtifactIds((prev) => ({ ...prev, [id]: !prev[id] }))
                          }
                          onPinArtifact={() => {}}
                          onUnpinArtifact={() => {}}
                          onResolveApproval={(msgId, decision) => void onResolveApproval(msgId, decision)}
                        />
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </div>

          <ChatComposer
            className="skill-curator-composer-area"
            beforeComposer={
              <ComposerStatusBar
                execHostId="local"
                hostReady={true}
                cwd={globalSkills.skillsDir}
                engine={curatorEngine}
                model={curatorModel}
                compact={true}
              />
            }
            topSlot={
              <ComposerAttachmentsStrip
                attachments={curatorAttachments}
                onRemove={(attId) =>
                  setCuratorAttachments((prev) => prev.filter((item) => item.id !== attId))
                }
                onPreviewImage={setCuratorLightbox}
              />
            }
            ariaLabel="发送消息给技能助手"
            placeholder="发送消息给技能助手，例如：帮我搜索并安装 SVG Logo Designer skill…"
            value={curatorDraft}
            onChange={setCuratorDraft}
            onPaste={handleCuratorPaste}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void handleSendCurator()
              }
            }}
            isDragOver={curatorDragOver}
            onDragOverChange={setCuratorDragOver}
            onDropFiles={(files) => void addCuratorFiles(files)}
            leftHint={null}
            onPickAttachments={async () => {
              const picked = await onPickAttachments()
              if (picked.length > 0) {
                setCuratorAttachments((prev) => [...prev, ...picked])
              }
            }}
            actionsSlot={
              <Popover.Root>
                <Tooltip
                  content={`${engineNames[curatorEngine] ?? curatorEngine} · 切换适配器、模型与思考等级${curatorThinkingText ? `（当前：${curatorThinkingText}）` : ''}`}
                >
                  <Popover.Trigger asChild>
                    <button
                      type="button"
                      className={`composer-model ${!curatorModel.trim() ? 'is-unset' : ''}`}
                      aria-label="选择适配器和模型"
                    >
                      <EngineIcon engine={curatorEngine} />
                      <span>{displayModel(curatorEngine, curatorModel, modelsByEngine[curatorEngine])}</span>
                      {curatorThinkingText && <em className="composer-model-effort">{curatorThinkingText}</em>}
                      <ChevronDown size={14} />
                    </button>
                  </Popover.Trigger>
                </Tooltip>
                <Popover.Portal>
                  <Popover.Content className="model-popover" align="end" side="top" sideOffset={10}>
                    <ModelFields
                      prefix="skill-curator"
                      engine={curatorEngine}
                      model={curatorModel}
                      thinkingLevel={curatorThinkingLevel}
                      availableEngines={availableEngines}
                      dynamicModels={modelsByEngine[curatorEngine]}
                      onEngine={(engine) => {
                        void onUpdateCuratorConfig(SKILL_CURATOR_BOT_ID, curatorTabId, {
                          engine,
                          model: '',
                          thinkingLevel: '',
                        })
                        void onRefreshModels(engine)
                      }}
                      onModel={(model) => {
                        void onUpdateCuratorConfig(SKILL_CURATOR_BOT_ID, curatorTabId, {
                          engine: curatorEngine,
                          model,
                          thinkingLevel: curatorThinkingLevel,
                        })
                      }}
                      onThinkingLevel={(thinkingLevel) => {
                        void onUpdateCuratorConfig(SKILL_CURATOR_BOT_ID, curatorTabId, {
                          engine: curatorEngine,
                          model: curatorModel,
                          thinkingLevel,
                        })
                      }}
                      onRefreshModels={onRefreshModels}
                    />
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            }
            showStop={Boolean(curatorStreaming && curatorStreamKey)}
            stopTooltip="停止生成"
            onStop={() => {
              if (curatorStreamKey) void onStopCurator(curatorStreamKey)
            }}
            sendDisabled={curatorStreaming || (!curatorDraft.trim() && curatorAttachments.length === 0)}
            onSend={() => void handleSendCurator()}
          />
        </aside>
      )}

      {/* Edit Display Name / Logo / Metadata Dialog */}
      <Dialog.Root
        open={Boolean(editingSkill)}
        onOpenChange={(open) => {
          if (!open && !savingMeta) setEditingSkill(null)
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog skill-meta-dialog">
            <div className="dialog-head">
              <div>
                <Dialog.Title>编辑技能展示信息</Dialog.Title>
                <Dialog.Description>
                  自定义卡片的显示名、Logo 图标、配色、分类与简介（写入 SKILL.md frontmatter）。
                </Dialog.Description>
              </div>
              <Dialog.Close className="icon-btn" aria-label="关闭" disabled={savingMeta}>
                <X size={18} />
              </Dialog.Close>
            </div>

            {editingSkill && (
              <div className="skill-meta-form">
                <div className="skill-meta-preview">
                  <SkillBadgeIcon
                    skill={{
                      ...editingSkill,
                      icon: editDraft.icon,
                      color: editDraft.color,
                      category: editDraft.category,
                    }}
                    size={20}
                  />
                  <div>
                    <strong>{editDraft.displayName || editingSkill.name}</strong>
                    <small>{editDraft.author ? `by ${editDraft.author}` : editingSkill.name}</small>
                  </div>
                </div>

                <div className="skill-meta-row-2">
                  <div>
                    <label className="field-label" htmlFor="skill-display-name">显示名</label>
                    <input
                      id="skill-display-name"
                      className="field-input"
                      value={editDraft.displayName ?? ''}
                      placeholder={editingSkill.name}
                      onChange={(e) => setEditDraft((d) => ({ ...d, displayName: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label className="field-label" htmlFor="skill-author">作者 / 来源</label>
                    <input
                      id="skill-author"
                      className="field-input"
                      value={editDraft.author ?? ''}
                      placeholder="例如：z.ai"
                      onChange={(e) => setEditDraft((d) => ({ ...d, author: e.target.value }))}
                    />
                  </div>
                </div>

                <div>
                  <label className="field-label" htmlFor="skill-category">分类（决定技能库动态 Tab）</label>
                  <input
                    id="skill-category"
                    className="field-input"
                    list="skill-category-suggestions"
                    value={editDraft.category ?? ''}
                    placeholder="输入自定义分类，例如：研发、文档办公、设计…"
                    onChange={(e) => setEditDraft((d) => ({ ...d, category: e.target.value }))}
                  />
                  <datalist id="skill-category-suggestions">
                    {categorySuggestions.map((c) => (
                      <option key={c} value={c} />
                    ))}
                  </datalist>
                </div>

                <div>
                  <label className="field-label" htmlFor="skill-source-url">原始 Git 仓库地址</label>
                  <div className="skill-source-input-row">
                    <input
                      id="skill-source-url"
                      className="field-input mono-input"
                      value={editDraft.sourceUrl ?? ''}
                      placeholder="例如：https://github.com/owner/repo"
                      onChange={(e) => setEditDraft((d) => ({ ...d, sourceUrl: e.target.value }))}
                    />
                    {editDraft.sourceUrl?.trim() && (
                      <Tooltip content="在浏览器打开原始仓库">
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={() => onOpenUrl(editDraft.sourceUrl!.trim(), { external: true })}
                        >
                          <ExternalLink size={14} />
                        </button>
                      </Tooltip>
                    )}
                  </div>
                </div>

                <div>
                  <label className="field-label" htmlFor="skill-desc">简介</label>
                  <textarea
                    id="skill-desc"
                    className="field-input"
                    rows={3}
                    value={editDraft.description ?? ''}
                    placeholder="简明描述这个技能的用途…"
                    onChange={(e) => setEditDraft((d) => ({ ...d, description: e.target.value }))}
                  />
                </div>

                <div>
                  <span className="field-label">Logo 图标</span>
                  <div className="skill-icon-picker">
                    {SKILL_ICON_OPTIONS.map(({ id, label, Icon }) => (
                      <Tooltip key={id} content={label}>
                        <button
                          type="button"
                          className={`skill-icon-choice ${editDraft.icon === id ? 'is-selected' : ''}`}
                          onClick={() => setEditDraft((d) => ({ ...d, icon: id }))}
                        >
                          <Icon size={15} />
                        </button>
                      </Tooltip>
                    ))}
                  </div>
                </div>

                <div>
                  <span className="field-label">Logo 配色</span>
                  <div className="skill-color-picker">
                    {SKILL_COLOR_OPTIONS.map(({ id, label }) => (
                      <Tooltip key={id} content={label}>
                        <button
                          type="button"
                          className={`skill-color-choice skill-logo-${id} ${editDraft.color === id ? 'is-selected' : ''}`}
                          onClick={() => setEditDraft((d) => ({ ...d, color: id }))}
                        >
                          {editDraft.color === id && <Check size={12} />}
                        </button>
                      </Tooltip>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <div className="dialog-actions">
              <Dialog.Close asChild>
                <button type="button" className="button-secondary" disabled={savingMeta}>
                  取消
                </button>
              </Dialog.Close>
              <button
                type="button"
                className="button-primary"
                disabled={savingMeta}
                onClick={() => void handleSaveMeta()}
              >
                {savingMeta ? '保存中…' : '保存'}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {curatorLightbox && (
        <ImageLightbox
          src={curatorLightbox.src}
          name={curatorLightbox.name}
          onClose={() => setCuratorLightbox(null)}
        />
      )}
    </div>
  )
}
