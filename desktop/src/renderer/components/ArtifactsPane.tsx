import { useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import {
  AlertCircle,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  CornerDownLeft,
  CornerUpLeft,
  FileCode2,
  FileText,
  FolderKanban,
  FolderOpen,
  GitBranch,
  Globe,
  Info,
  Layers,
  Link2,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  PanelRightClose,
  Paperclip,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Users,
  X,
} from 'lucide-react'
import {
  type ProjectArtifactEntry,
  type ProjectArtifactSourceWithEntries,
} from '@shared/project-artifacts'
import type {
  ArtifactRef,
  ArtifactShareScope,
  Conversation,
  HostConfig,
  Person,
  Project,
} from '@shared/types'
import type { ActiveArtifactDocPreview, ArtifactsPaneTab } from '../hooks/useArtifactsWorkspace'
import type { WebShareDialogTarget } from './ArtifactWebShareDialog'
import { ArtifactFileViewer } from './ArtifactFileViewer'
import { ArtifactImportDialog, type ArtifactImportTab } from './ArtifactImportDialog'
import { ArtifactShareControl } from './ArtifactShareControl'
import { Tooltip } from './Tooltip'
import { confirmAction, toast } from '../ui'

export interface ArtifactsPaneProps {
  project: Project
  projectExecHost: HostConfig
  conversation: Conversation | undefined
  activeBotId: string
  projectBots: Person[]
  projectGroups: Conversation[]
  simpleMode?: boolean
  themeMode: 'light' | 'dark'
  width: number
  isResizing: boolean
  onStartResize: (e: ReactMouseEvent<HTMLDivElement>) => void
  onClose: () => void
  activeTab: ArtifactsPaneTab
  onTabChange: (tab: ArtifactsPaneTab) => void
  loading: boolean
  busyId: string | null
  recentlyCreatedId?: string | null
  searchQuery: string
  onSearchQueryChange: (query: string) => void
  expandedSourceIds: Set<string>
  onToggleSourceExpanded: (sourceId: string) => void
  conversationArtifacts: ArtifactRef[]
  botArtifacts: ArtifactRef[]
  groupArtifacts: ArtifactRef[]
  projectSharedArtifacts: ArtifactRef[]
  sources: ProjectArtifactSourceWithEntries[]
  activeDoc: ActiveArtifactDocPreview | null
  onCloseDoc: () => void
  onRefresh: () => Promise<void>
  onPickLocalDir: () => Promise<string | null>
  onOpenUrl: (url: string, opts?: { external?: boolean; title?: string }) => void
  onOpenArtifactItem: (artifact: ArtifactRef) => Promise<void>
  onOpenSourceEntry: (sourceId: string, relPath: string) => Promise<void>
  onUpdateShare: (
    artifact: ArtifactRef,
    next: {
      shareScope: ArtifactShareScope
      sharedBotId?: string | null
      sharedGroupId?: string | null
    },
  ) => Promise<void>
  onRenameItem: (artifact: ArtifactRef, title: string) => Promise<boolean>
  onDeleteItem: (artifact: ArtifactRef) => Promise<void>
  onQuoteToComposer: (target: {
    artifact?: ArtifactRef
    sourceId?: string
    relPath?: string
    title?: string
  }) => Promise<void>
  onInsertTextToComposer?: (text: string) => void
  onLocateMessage?: (conversationId: string, messageId: string, tabId?: string) => void
  pinnedArtifacts?: ArtifactRef[]
  onPinArtifact?: (artifact: ArtifactRef) => void
  onUnpinArtifact?: (artifactId: string) => void
  activeWebShareCount: number
  activeWebShareTargetKeys: Set<string>
  onOpenWebShare: (target: WebShareDialogTarget | null) => void
}

function formatEntryBadge(kind: ProjectArtifactEntry['kind']): { label: string; cls: string } {
  switch (kind) {
    case 'html-bundle':
      return { label: '原型套件', cls: 'is-bundle' }
    case 'html-file':
      return { label: 'HTML', cls: 'is-html' }
    case 'markdown':
      return { label: 'MD', cls: 'is-md' }
    case 'pdf':
      return { label: 'PDF', cls: 'is-pdf' }
  }
}

function formatArtifactBadge(format: ArtifactRef['format']): { label: string; cls: string } {
  switch (format) {
    case 'html':
      return { label: 'HTML', cls: 'is-html' }
    case 'pdf':
      return { label: 'PDF', cls: 'is-pdf' }
    case 'svg':
      return { label: 'SVG', cls: 'is-bundle' }
    case 'code':
      return { label: 'CODE', cls: 'is-html' }
    case 'markdown':
    default:
      return { label: 'MD', cls: 'is-md' }
  }
}

function formatSyncTime(iso?: string): string {
  if (!iso) return ''
  try {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

export function ArtifactsPane({
  project,
  projectExecHost,
  conversation,
  activeBotId,
  projectBots,
  projectGroups,
  simpleMode = false,
  themeMode,
  width,
  isResizing,
  onStartResize,
  onClose,
  activeTab,
  onTabChange,
  loading,
  busyId,
  recentlyCreatedId,
  searchQuery,
  onSearchQueryChange,
  expandedSourceIds,
  onToggleSourceExpanded,
  conversationArtifacts,
  botArtifacts,
  groupArtifacts,
  projectSharedArtifacts,
  sources,
  activeDoc,
  onCloseDoc,
  onRefresh,
  onPickLocalDir,
  onOpenUrl,
  onOpenArtifactItem,
  onOpenSourceEntry,
  onUpdateShare,
  onRenameItem,
  onDeleteItem,
  onQuoteToComposer,
  onInsertTextToComposer,
  onLocateMessage,
  pinnedArtifacts,
  onPinArtifact,
  onUnpinArtifact,
  activeWebShareCount,
  activeWebShareTargetKeys,
  onOpenWebShare,
}: ArtifactsPaneProps) {
  const query = searchQuery
  const setQuery = onSearchQueryChange
  const toggleSourceExpanded = onToggleSourceExpanded
  const [importDialogOpen, setImportDialogOpen] = useState(false)
  const [importDialogTab, setImportDialogTab] = useState<ArtifactImportTab>('git')
  const [sourceBusyId, setSourceBusyId] = useState<string | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renamingTitle, setRenamingTitle] = useState('')
  const [migrationNoticeDismissed, setMigrationNoticeDismissed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(`botchat.favMigrationNoticeDismissed:${project.id}`) === '1'
    } catch {
      return false
    }
  })
  const [branchMenuBySource, setBranchMenuBySource] = useState<
    Record<string, { loading: boolean; branches: string[]; current?: string; error?: string }>
  >({})

  useEffect(() => {
    setImportDialogOpen(false)
    setRenamingId(null)
    try {
      setMigrationNoticeDismissed(
        window.localStorage.getItem(`botchat.favMigrationNoticeDismissed:${project.id}`) === '1',
      )
    } catch {
      setMigrationNoticeDismissed(false)
    }
  }, [project.id])

  const migratedFavoritesCount = useMemo(
    () => projectSharedArtifacts.filter((a) => a.id.startsWith('art-fav-')).length,
    [projectSharedArtifacts],
  )

  function dismissMigrationNotice() {
    setMigrationNoticeDismissed(true)
    try {
      window.localStorage.setItem(`botchat.favMigrationNoticeDismissed:${project.id}`, '1')
    } catch {
      // ignore storage quota errors
    }
  }

  function startRenameArtifact(artifact: ArtifactRef) {
    setRenamingId(artifact.id)
    setRenamingTitle(artifact.title)
  }

  async function commitRenameArtifact(artifact: ArtifactRef) {
    const next = renamingTitle.trim()
    if (!next || next === artifact.title) {
      setRenamingId(null)
      return
    }
    const ok = await onRenameItem(artifact, next)
    if (ok) {
      setRenamingId(null)
    }
  }

  const isGroupConv = conversation?.kind === 'group'
  const currentGroupId = isGroupConv ? conversation.id : undefined
  const currentBotId = !isGroupConv ? activeBotId : undefined
  const botMap = useMemo(() => Object.fromEntries(projectBots.map((b) => [b.id, b])), [projectBots])
  const currentBotName = currentBotId ? botMap[currentBotId]?.name : undefined

  const normalizedQuery = query.trim().toLowerCase()

  const filterArtifactList = (list: ArtifactRef[]) => {
    if (!normalizedQuery) return list
    return list.filter(
      (a) =>
        a.title.toLowerCase().includes(normalizedQuery) ||
        a.ref.toLowerCase().includes(normalizedQuery) ||
        a.summary.toLowerCase().includes(normalizedQuery),
    )
  }

  const contextArtifacts = isGroupConv ? groupArtifacts : botArtifacts

  const filteredConversationArtifacts = useMemo(
    () => filterArtifactList(conversationArtifacts),
    [conversationArtifacts, normalizedQuery],
  )
  const filteredContextArtifacts = useMemo(
    () => filterArtifactList(contextArtifacts),
    [contextArtifacts, normalizedQuery],
  )
  const filteredProjectArtifacts = useMemo(
    () => filterArtifactList(projectSharedArtifacts),
    [projectSharedArtifacts, normalizedQuery],
  )

  const filteredSources = useMemo(() => {
    if (!normalizedQuery) return sources
    return sources
      .map((item) => {
        const sourceMatched =
          item.source.name.toLowerCase().includes(normalizedQuery) ||
          (item.source.gitUrl ?? '').toLowerCase().includes(normalizedQuery)
        if (sourceMatched) return item
        const entries = item.entries.filter(
          (entry) =>
            entry.title.toLowerCase().includes(normalizedQuery) ||
            entry.relPath.toLowerCase().includes(normalizedQuery) ||
            entry.group.toLowerCase().includes(normalizedQuery) ||
            entry.subPages?.some(
              (sub) =>
                sub.title.toLowerCase().includes(normalizedQuery) ||
                sub.relPath.toLowerCase().includes(normalizedQuery),
            ),
        )
        return entries.length > 0 ? { ...item, entries } : null
      })
      .filter((x): x is ProjectArtifactSourceWithEntries => Boolean(x))
  }, [sources, normalizedQuery])

  const effectiveTab: ArtifactsPaneTab = simpleMode && activeTab === 'context' ? 'all' : activeTab

  const totalProjectEntries = useMemo(
    () => projectSharedArtifacts.length + sources.reduce((sum, s) => sum + s.entries.length, 0),
    [projectSharedArtifacts.length, sources],
  )
  const totalAllCount =
    conversationArtifacts.length + (simpleMode ? 0 : contextArtifacts.length) + totalProjectEntries

  function openImportDialog(tab: ArtifactImportTab = 'git') {
    setImportDialogTab(tab)
    setImportDialogOpen(true)
  }

  async function handleInsertArtifactText(artifact: ArtifactRef) {
    if (!onInsertTextToComposer) return
    let content = ''
    if (artifact.filePath) {
      try {
        const res = await window.desktopApi.files.readPreview({
          projectId: artifact.projectId || project.id,
          href: artifact.filePath,
          artifactId: artifact.id,
        })
        if (res.ok && !res.imageDataUrl && res.content.trim()) {
          content = res.content
        }
      } catch {
        // fall through to preview fallback
      }
    }
    if (!content && artifact.preview?.trim()) {
      content = artifact.preview
    }
    if (!content) {
      toast.error('该产物暂无可插入的文本内容')
      return
    }
    onInsertTextToComposer(content)
    toast.success(`已插入「${artifact.title}」正文到输入框`)
  }

  async function handleSyncSource(sourceId: string) {
    setSourceBusyId(sourceId)
    try {
      const res = await window.desktopApi.artifacts.sync(project.id, sourceId)
      if (!res.ok) {
        toast.error(res.error)
      } else if (!res.canceled) {
        toast.success(`已同步「${res.item.source.name}」（${res.item.entries.length} 项）`)
        await onRefresh()
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setSourceBusyId(null)
    }
  }

  async function handleLoadBranches(sourceId: string) {
    setBranchMenuBySource((prev) => ({
      ...prev,
      [sourceId]: { loading: true, branches: prev[sourceId]?.branches ?? [] },
    }))
    try {
      const res = await window.desktopApi.artifacts.listBranches(project.id, sourceId)
      setBranchMenuBySource((prev) => ({
        ...prev,
        [sourceId]: {
          loading: false,
          branches: res.branches,
          current: res.currentBranch,
          error: res.ok ? undefined : res.error,
        },
      }))
    } catch (err) {
      setBranchMenuBySource((prev) => ({
        ...prev,
        [sourceId]: {
          loading: false,
          branches: [],
          error: err instanceof Error ? err.message : String(err),
        },
      }))
    }
  }

  async function handleSwitchBranch(sourceId: string, branch: string) {
    setSourceBusyId(sourceId)
    try {
      const res = await window.desktopApi.artifacts.switchBranch(project.id, sourceId, branch)
      if (!res.ok) {
        toast.error(res.error)
      } else if (!res.canceled) {
        toast.success(`已切换到分支「${res.item.source.branch || branch}」`)
        await onRefresh()
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setSourceBusyId(null)
    }
  }

  async function handleRemoveSource(item: ProjectArtifactSourceWithEntries) {
    const isLinked = item.source.kind === 'linked'
    const ok = await confirmAction({
      title: `移除外部资料源「${item.source.name}」？`,
      description: isLinked
        ? '仅解除与当前项目的关联，不会删除磁盘上的原始目录。'
        : '将移除该外部资料源并清理应用托管目录中的克隆/导入副本。',
      confirmLabel: '确认移除',
      onConfirm: async () => {
        setSourceBusyId(item.source.id)
        try {
          const res = await window.desktopApi.artifacts.remove(project.id, item.source.id)
          if (!res.ok) {
            toast.error(res.error || '移除失败')
          } else {
            toast.success(`已移除「${item.source.name}」`)
            await onRefresh()
          }
        } finally {
          setSourceBusyId(null)
        }
      },
    })
    return ok
  }

  function renderArtifactCard(artifact: ArtifactRef) {
    const badge = formatArtifactBadge(artifact.format)
    const producer = botMap[artifact.producerBotId]
    const isBusy = busyId === artifact.id
    const isRecent = recentlyCreatedId === artifact.id
    const isWebShared = activeWebShareTargetKeys.has(`item:${artifact.id}`)
    const isPinned = Boolean(isGroupConv && pinnedArtifacts?.some((a) => a.id === artifact.id))
    const canLocate = Boolean(artifact.messageId && artifact.conversationId && onLocateMessage)
    const isRenaming = renamingId === artifact.id

    if (isRenaming) {
      return (
        <div className="artifacts-shared-item is-renaming" key={artifact.id}>
          <span className={`artifacts-kind-badge ${badge.cls}`}>{badge.label}</span>
          <input
            type="text"
            className="artifacts-rename-input"
            value={renamingTitle}
            maxLength={160}
            autoFocus
            disabled={isBusy}
            aria-label="重命名产物"
            onChange={(e) => setRenamingTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void commitRenameArtifact(artifact)
              } else if (e.key === 'Escape') {
                e.preventDefault()
                setRenamingId(null)
              }
            }}
          />
          <div className="artifacts-shared-item-actions">
            <Tooltip content="保存名称">
              <button
                type="button"
                className="icon-btn"
                aria-label="保存名称"
                disabled={isBusy || !renamingTitle.trim()}
                onClick={() => void commitRenameArtifact(artifact)}
              >
                <Check size={13} />
              </button>
            </Tooltip>
            <Tooltip content="取消">
              <button
                type="button"
                className="icon-btn"
                aria-label="取消重命名"
                disabled={isBusy}
                onClick={() => setRenamingId(null)}
              >
                <X size={13} />
              </button>
            </Tooltip>
          </div>
        </div>
      )
    }

    return (
      <div className={`artifacts-shared-item ${isRecent ? 'is-recent' : ''}`} key={artifact.id}>
        <button
          type="button"
          className="artifacts-shared-item-main"
          disabled={isBusy}
          onClick={() => void onOpenArtifactItem(artifact)}
        >
          <span className={`artifacts-kind-badge ${badge.cls}`}>{badge.label}</span>
          <span className="artifacts-shared-item-info">
            <strong title={artifact.title}>{artifact.title}</strong>
            <small>
              {producer ? `${producer.name} · ` : ''}
              {artifact.ref}
            </small>
          </span>
        </button>
        <div className="artifacts-shared-item-actions">
          {isPinned && onUnpinArtifact && (
            <Tooltip content="已添加到群交接（点击取消）">
              <button
                type="button"
                className="artifacts-pinned-chip"
                onClick={() => onUnpinArtifact(artifact.id)}
              >
                <Pin size={10} />
                <span>已交接</span>
              </button>
            </Tooltip>
          )}
          {isWebShared && artifact.filePath && (
            <Tooltip content="网页外链已开启（点击管理链接）">
              <button
                type="button"
                className="artifacts-live-link-chip"
                onClick={() =>
                  onOpenWebShare({
                    projectId: artifact.projectId || project.id,
                    artifactId: artifact.id,
                    title: artifact.title,
                    subtitle: artifact.ref,
                    artifact,
                  })
                }
              >
                <span className="web-share-live-dot" />
                <span>外链</span>
              </button>
            </Tooltip>
          )}
          <ArtifactShareControl
            artifact={artifact}
            projectBots={projectBots}
            projectGroups={projectGroups}
            defaultBotId={currentBotId}
            defaultGroupId={currentGroupId}
            simpleMode={simpleMode}
            busy={isBusy}
            compact
            onChangeShare={onUpdateShare}
          />
          {artifact.filePath && (
            <Tooltip content={simpleMode ? '引用到输入框' : '引用到输入框（支持跨 Bot 与远端主机）'}>
              <button
                type="button"
                className="icon-btn artifacts-hover-action"
                aria-label={`引用「${artifact.title}」`}
                onClick={() => void onQuoteToComposer({ artifact })}
              >
                <Paperclip size={13} />
              </button>
            </Tooltip>
          )}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                className="icon-btn"
                aria-label={`更多操作「${artifact.title}」`}
                onClick={(e) => e.stopPropagation()}
              >
                <MoreHorizontal size={14} />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="popup artifact-popup" align="end" sideOffset={4}>
                {artifact.filePath && (
                  <DropdownMenu.Item
                    className="popup-item"
                    onSelect={() =>
                      onOpenWebShare({
                        projectId: artifact.projectId || project.id,
                        artifactId: artifact.id,
                        title: artifact.title,
                        subtitle: artifact.ref,
                        artifact,
                      })
                    }
                  >
                    <Link2 size={13} />
                    <span>{isWebShared ? '管理网页外链' : '生成网页外链'}</span>
                  </DropdownMenu.Item>
                )}
                {artifact.filePath && (
                  <DropdownMenu.Item
                    className="popup-item"
                    onSelect={() => void onQuoteToComposer({ artifact })}
                  >
                    <Paperclip size={13} />
                    <span>引用到输入框</span>
                  </DropdownMenu.Item>
                )}
                {onInsertTextToComposer && artifact.format !== 'pdf' && (artifact.filePath || artifact.preview) && (
                  <DropdownMenu.Item
                    className="popup-item"
                    onSelect={() => void handleInsertArtifactText(artifact)}
                  >
                    <CornerDownLeft size={13} />
                    <span>插入正文到输入框</span>
                  </DropdownMenu.Item>
                )}
                {isGroupConv && onPinArtifact && onUnpinArtifact && (
                  <DropdownMenu.Item
                    className="popup-item"
                    onSelect={() => (isPinned ? onUnpinArtifact(artifact.id) : onPinArtifact(artifact))}
                  >
                    <Pin size={13} />
                    <span>{isPinned ? '取消群交接' : '添加到群交接'}</span>
                  </DropdownMenu.Item>
                )}
                <DropdownMenu.Item
                  className="popup-item"
                  onSelect={() => startRenameArtifact(artifact)}
                >
                  <Pencil size={13} />
                  <span>重命名</span>
                </DropdownMenu.Item>
                {canLocate && (
                  <DropdownMenu.Item
                    className="popup-item"
                    onSelect={() => onLocateMessage?.(artifact.conversationId!, artifact.messageId!, artifact.tabId)}
                  >
                    <CornerUpLeft size={13} />
                    <span>定位到原消息</span>
                  </DropdownMenu.Item>
                )}
                <DropdownMenu.Separator className="popup-separator" />
                <DropdownMenu.Item
                  className="popup-item is-danger"
                  onSelect={() => {
                    void confirmAction({
                      title: `删除产物「${artifact.title}」？`,
                      description:
                        '删除后将同时移除该产物及其托管文件。如果只是想取消跨会话共享，可将可见范围改回「仅本对话」。',
                      confirmLabel: '确认删除',
                      onConfirm: async () => {
                        await onDeleteItem(artifact)
                      },
                    })
                  }}
                >
                  <Trash2 size={13} />
                  <span>删除产物</span>
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
      </div>
    )
  }

  function renderSourcesBlock() {
    if (filteredSources.length === 0) return null
    return (
      <div className="artifacts-pane-group-block">
        <div className="artifacts-pane-group-title">
          <span className="artifacts-pane-group-heading">
            <GitBranch size={12} />
            <span>外部资料源 · 全项目只读</span>
          </span>
          <em>{filteredSources.length}</em>
        </div>
        {filteredSources.map((item) => {
          const { source, entries, scanError } = item
          const isBusy = sourceBusyId === source.id
          const isExpanded = Boolean(normalizedQuery) || expandedSourceIds.has(source.id)
          const hasError = Boolean(scanError || source.lastError)
          const branchState = branchMenuBySource[source.id]
          const grouped = new Map<string, ProjectArtifactEntry[]>()
          for (const entry of entries) {
            const key = entry.group || ''
            const list = grouped.get(key) ?? []
            list.push(entry)
            grouped.set(key, list)
          }
          return (
            <section
              className={`artifacts-source-card ${isExpanded || hasError ? 'is-expanded' : 'is-collapsed'}`}
              key={source.id}
            >
              <div className="artifacts-source-head">
                <div
                  className="artifacts-source-title is-clickable"
                  role="button"
                  tabIndex={0}
                  aria-expanded={isExpanded}
                  onClick={() => toggleSourceExpanded(source.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      toggleSourceExpanded(source.id)
                    }
                  }}
                >
                  <span className="artifacts-source-chevron" aria-hidden="true">
                    {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  </span>
                  <span className={`artifacts-source-icon kind-${source.kind}`}>
                    {source.kind === 'git' ? (
                      <GitBranch size={13} />
                    ) : source.kind === 'linked' ? (
                      <FolderOpen size={13} />
                    ) : (
                      <FileText size={13} />
                    )}
                  </span>
                  <div className="artifacts-source-meta">
                    <div className="artifacts-source-name-row">
                      <strong>{source.name}</strong>
                      {source.kind === 'git' && (
                        <DropdownMenu.Root
                          onOpenChange={(isOpen) => {
                            if (isOpen) void handleLoadBranches(source.id)
                          }}
                        >
                          <DropdownMenu.Trigger asChild>
                            <button
                              type="button"
                              className="artifacts-branch-btn"
                              disabled={isBusy}
                              onClick={(e) => e.stopPropagation()}
                              onKeyDown={(e) => e.stopPropagation()}
                            >
                              <GitBranch size={11} />
                              <span>{source.branch || 'HEAD'}</span>
                              <ChevronDown size={11} />
                            </button>
                          </DropdownMenu.Trigger>
                          <DropdownMenu.Portal>
                            <DropdownMenu.Content
                              className="popup artifact-popup artifacts-branch-menu"
                              align="start"
                              sideOffset={4}
                            >
                              {branchState?.loading ? (
                                <div className="artifacts-branch-status">
                                  <Loader2 size={12} className="spin-icon" /> 读取分支…
                                </div>
                              ) : branchState?.error ? (
                                <div className="artifacts-branch-status is-error">{branchState.error}</div>
                              ) : (branchState?.branches.length ?? 0) === 0 ? (
                                <div className="artifacts-branch-status">暂无可切换分支</div>
                              ) : (
                                branchState!.branches.map((br) => (
                                  <DropdownMenu.Item
                                    key={br}
                                    className={`popup-item artifacts-branch-item ${br === (branchState.current || source.branch) ? 'is-selected' : ''}`}
                                    onSelect={() => {
                                      if (br !== (branchState.current || source.branch)) {
                                        void handleSwitchBranch(source.id, br)
                                      }
                                    }}
                                  >
                                    <GitBranch size={12} />
                                    <span>{br}</span>
                                  </DropdownMenu.Item>
                                ))
                              )}
                            </DropdownMenu.Content>
                          </DropdownMenu.Portal>
                        </DropdownMenu.Root>
                      )}
                    </div>
                    <div className="artifacts-source-sub">
                      {source.lastSyncedAt && <span>{formatSyncTime(source.lastSyncedAt)}</span>}
                      <span>{entries.length} 项</span>
                    </div>
                  </div>
                </div>
                <div className="artifacts-source-actions">
                  <Tooltip content={source.kind === 'git' ? '拉取更新' : '重新扫描'}>
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={isBusy}
                      onClick={() => void handleSyncSource(source.id)}
                    >
                      <RefreshCw size={13} className={isBusy ? 'spin-icon' : ''} />
                    </button>
                  </Tooltip>
                  {source.hostId === 'local' && (
                    <Tooltip content="打开目录">
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => void window.desktopApi.artifacts.openFolder(project.id, source.id)}
                      >
                        <FolderOpen size={13} />
                      </button>
                    </Tooltip>
                  )}
                  <Tooltip content="移除来源">
                    <button
                      type="button"
                      className="icon-btn is-danger"
                      disabled={isBusy}
                      onClick={() => void handleRemoveSource(item)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </Tooltip>
                </div>
              </div>

              {(scanError || source.lastError) && (
                <div className="artifacts-source-alert" role="alert">
                  <AlertCircle size={13} />
                  <span>{scanError || source.lastError}</span>
                </div>
              )}

              {isExpanded && entries.length > 0 && (
                <div className="artifacts-entry-groups">
                  {Array.from(grouped.entries()).map(([groupName, list]) => (
                    <div className="artifacts-entry-group" key={groupName || '__root__'}>
                      {groupName && (
                        <div className="artifacts-group-heading">
                          <span>{groupName}</span>
                          <em>{list.length}</em>
                        </div>
                      )}
                      <div className="artifacts-entry-list">
                        {list.map((entry) => {
                          const badge = formatEntryBadge(entry.kind)
                          const key = `${source.id}:${entry.relPath}`
                          const isOpening = busyId === key
                          const isEntryShared = activeWebShareTargetKeys.has(`source:${source.id}:${entry.relPath}`)
                          return (
                            <div className="artifacts-entry-row" key={entry.id}>
                              <div className="artifacts-entry-line">
                                <button
                                  type="button"
                                  className="artifacts-entry-main"
                                  disabled={isOpening}
                                  onClick={() => void onOpenSourceEntry(source.id, entry.relPath)}
                                >
                                  <span className={`artifacts-kind-badge ${badge.cls}`}>
                                    {isOpening ? <Loader2 size={11} className="spin-icon" /> : badge.label}
                                  </span>
                                  <span className="artifacts-entry-info">
                                    <strong title={entry.title}>{entry.title}</strong>
                                    <small title={entry.relPath}>{entry.relPath}</small>
                                  </span>
                                </button>
                                <div className="artifacts-shared-item-actions artifacts-entry-actions">
                                  {isEntryShared ? (
                                    <Tooltip content="网页外链已开启（点击管理链接）">
                                      <button
                                        type="button"
                                        className="artifacts-live-link-chip"
                                        onClick={() =>
                                          onOpenWebShare({
                                            projectId: project.id,
                                            sourceId: source.id,
                                            relPath: entry.relPath,
                                            title: entry.title,
                                            subtitle: `${source.name} / ${entry.relPath}`,
                                          })
                                        }
                                      >
                                        <span className="web-share-live-dot" />
                                        <span>外链</span>
                                      </button>
                                    </Tooltip>
                                  ) : (
                                    <Tooltip content="生成网页外链供查看或下载">
                                      <button
                                        type="button"
                                        className="icon-btn artifacts-hover-action"
                                        aria-label={`网页外链 ${entry.title}`}
                                        onClick={() =>
                                          onOpenWebShare({
                                            projectId: project.id,
                                            sourceId: source.id,
                                            relPath: entry.relPath,
                                            title: entry.title,
                                            subtitle: `${source.name} / ${entry.relPath}`,
                                          })
                                        }
                                      >
                                        <Link2 size={13} />
                                      </button>
                                    </Tooltip>
                                  )}
                                  <Tooltip content="引用到输入框">
                                    <button
                                      type="button"
                                      className="icon-btn artifacts-hover-action"
                                      aria-label={`引用 ${entry.title}`}
                                      onClick={() =>
                                        void onQuoteToComposer({
                                          sourceId: source.id,
                                          relPath: entry.relPath,
                                          title: entry.title,
                                        })
                                      }
                                    >
                                      <Paperclip size={13} />
                                    </button>
                                  </Tooltip>
                                </div>
                              </div>
                              {entry.subPages && entry.subPages.length > 0 && (
                                <div className="artifacts-subpages">
                                  {entry.subPages.map((sub) => (
                                    <button
                                      key={sub.relPath}
                                      type="button"
                                      className="artifacts-subpage-chip"
                                      onClick={() => void onOpenSourceEntry(source.id, sub.relPath)}
                                    >
                                      {sub.fileName.endsWith('.html') ? <Globe size={11} /> : <FileCode2 size={11} />}
                                      <span>{sub.title}</span>
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )
        })}
      </div>
    )
  }

  const showConversationGroup =
    effectiveTab === 'conversation' || (effectiveTab === 'all' && filteredConversationArtifacts.length > 0)
  const showContextGroup =
    !simpleMode &&
    (effectiveTab === 'context' || (effectiveTab === 'all' && filteredContextArtifacts.length > 0))
  const showProjectArtifactsGroup =
    (effectiveTab === 'project' || effectiveTab === 'all') && filteredProjectArtifacts.length > 0
  const showSourcesGroup = (effectiveTab === 'project' || effectiveTab === 'all') && filteredSources.length > 0

  const allViewEmpty =
    effectiveTab === 'all' &&
    filteredConversationArtifacts.length === 0 &&
    (simpleMode || filteredContextArtifacts.length === 0) &&
    filteredProjectArtifacts.length === 0 &&
    filteredSources.length === 0

  return (
    <aside
      className={`artifacts-pane ${isResizing ? 'is-resizing' : ''}`}
      style={{ width }}
      aria-label="产物工作区"
    >
      <div
        className={`browser-resize-handle ${isResizing ? 'is-dragging' : ''}`}
        onMouseDown={onStartResize}
        role="separator"
        aria-orientation="vertical"
      />

      {activeDoc ? (
        <ArtifactFileViewer
          title={activeDoc.title}
          fileInput={activeDoc.fileInput}
          themeMode={themeMode}
          simpleMode={simpleMode}
          artifact={activeDoc.artifact}
          projectBots={projectBots}
          projectGroups={projectGroups}
          defaultBotId={currentBotId}
          defaultGroupId={currentGroupId}
          onBack={onCloseDoc}
          onOpenUrl={onOpenUrl}
          onChangeShare={activeDoc.artifact ? onUpdateShare : undefined}
          onRename={activeDoc.artifact ? onRenameItem : undefined}
          onQuoteToComposer={() =>
            onQuoteToComposer({
              artifact: activeDoc.artifact,
              sourceId: activeDoc.sourceId,
              relPath: activeDoc.relPath,
              title: activeDoc.title,
            })
          }
          isWebShared={
            activeDoc.artifact
              ? activeWebShareTargetKeys.has(`item:${activeDoc.artifact.id}`)
              : activeDoc.sourceId && activeDoc.relPath
                ? activeWebShareTargetKeys.has(`source:${activeDoc.sourceId}:${activeDoc.relPath}`)
                : false
          }
          onOpenWebShare={
            activeDoc.artifact?.filePath || (activeDoc.sourceId && activeDoc.relPath)
              ? () =>
                  onOpenWebShare({
                    projectId: activeDoc.artifact?.projectId || project.id,
                    artifactId: activeDoc.artifact?.id,
                    sourceId: activeDoc.sourceId,
                    relPath: activeDoc.relPath,
                    title: activeDoc.title,
                    subtitle: activeDoc.artifact?.ref || activeDoc.relPath,
                    artifact: activeDoc.artifact,
                  })
              : undefined
          }
          onInsertTextToComposer={onInsertTextToComposer}
        />
      ) : (
        <>
          <div className="artifacts-pane-head">
            <div className="artifacts-pane-title">
              <Layers size={15} />
              <strong>产物</strong>
              <span className="artifacts-pane-project">{project.name}</span>
            </div>
            <div className="artifacts-pane-head-actions">
              {activeWebShareCount > 0 && (
                <Tooltip content="查看或管理全部活跃网页外链">
                  <button
                    type="button"
                    className="web-share-live-pill"
                    onClick={() => onOpenWebShare(null)}
                  >
                    <span className="web-share-live-dot" />
                    <span>外链中 {activeWebShareCount}</span>
                  </button>
                </Tooltip>
              )}
              <Tooltip content="导入 Git 仓库 / 关联目录 / 文档文件到全项目共享">
                <button
                  type="button"
                  className="artifacts-pane-add-btn"
                  onClick={() => openImportDialog('git')}
                >
                  <Plus size={13} />
                  <span>导入</span>
                </button>
              </Tooltip>
              <Tooltip content="刷新">
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="刷新产物"
                  disabled={loading}
                  onClick={() => void onRefresh()}
                >
                  <RefreshCw size={14} className={loading ? 'spin-icon' : ''} />
                </button>
              </Tooltip>
              <Tooltip content="关闭产物面板">
                <button type="button" className="icon-btn" aria-label="关闭产物面板" onClick={onClose}>
                  <PanelRightClose size={15} />
                </button>
              </Tooltip>
            </div>
          </div>

          <div className="artifacts-filter-pills" role="tablist" aria-label="筛选产物范围">
            <button
              type="button"
              role="tab"
              aria-selected={effectiveTab === 'all'}
              className={effectiveTab === 'all' ? 'is-active' : ''}
              onClick={() => onTabChange('all')}
            >
              <span>全部</span>
              <em>{totalAllCount}</em>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={effectiveTab === 'conversation'}
              className={effectiveTab === 'conversation' ? 'is-active' : ''}
              onClick={() => onTabChange('conversation')}
            >
              <span>当前对话</span>
              <em>{conversationArtifacts.length}</em>
            </button>
            {!simpleMode && (
              <button
                type="button"
                role="tab"
                aria-selected={effectiveTab === 'context'}
                className={effectiveTab === 'context' ? 'is-active' : ''}
                onClick={() => onTabChange('context')}
              >
                <span>{isGroupConv ? '本群' : '此 Bot'}</span>
                <em>{contextArtifacts.length}</em>
              </button>
            )}
            <button
              type="button"
              role="tab"
              aria-selected={effectiveTab === 'project'}
              className={effectiveTab === 'project' ? 'is-active' : ''}
              onClick={() => onTabChange('project')}
            >
              <span>全项目</span>
              <em>{totalProjectEntries}</em>
            </button>
          </div>

          <div className="artifacts-pane-search">
            <Search size={13} />
            <input
              type="text"
              value={query}
              placeholder="搜索产物、文档、PDF、原型…"
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button type="button" aria-label="清空搜索" onClick={() => setQuery('')}>
                <X size={12} />
              </button>
            )}
          </div>

          <div className="artifacts-pane-body">
            {migratedFavoritesCount > 0 && !migrationNoticeDismissed && (
              <div className="artifacts-migration-banner" role="status">
                <Info size={13} className="artifacts-migration-banner-icon" />
                <span className="artifacts-migration-banner-text">
                  已将 {migratedFavoritesCount} 条历史收藏自动迁移至「产物 → 全项目」
                </span>
                {effectiveTab !== 'project' && (
                  <button
                    type="button"
                    className="artifacts-migration-banner-link"
                    onClick={() => onTabChange('project')}
                  >
                    去查看
                  </button>
                )}
                <button
                  type="button"
                  className="icon-btn artifacts-migration-banner-close"
                  aria-label="关闭迁移提示"
                  onClick={dismissMigrationNotice}
                >
                  <X size={12} />
                </button>
              </div>
            )}
            {allViewEmpty ? (
              <div className="artifacts-pane-empty">
                <Layers size={24} />
                <strong>{normalizedQuery ? '未找到匹配的产物' : '当前暂无可用产物'}</strong>
                <p>
                  {normalizedQuery
                    ? `没有找到包含「${query.trim()}」的文档或原型。`
                    : '在聊天消息下方点击「存为产物」，即可将其收入当前对话并按需扩大可见范围；也可导入 Git 仓库、本地目录或 PDF/MD 文档。'}
                </p>
                {!normalizedQuery && (
                  <button
                    type="button"
                    className="button-primary"
                    onClick={() => openImportDialog('git')}
                  >
                    <Plus size={13} /> 导入外部资料源
                  </button>
                )}
              </div>
            ) : (
              <div className="artifacts-pane-section">
                {showConversationGroup && (
                  <div className="artifacts-pane-group-block">
                    <div className="artifacts-pane-group-title">
                      <span className="artifacts-pane-group-heading">
                        <MessageSquare size={12} />
                        <span>当前对话</span>
                      </span>
                      <em>{filteredConversationArtifacts.length}</em>
                    </div>
                    {filteredConversationArtifacts.length > 0 ? (
                      <div className="artifacts-shared-list">
                        {filteredConversationArtifacts.map(renderArtifactCard)}
                      </div>
                    ) : (
                      <div className="artifacts-pane-empty is-compact">
                        <MessageSquare size={22} />
                        <strong>{normalizedQuery ? '当前对话无匹配结果' : '暂无当前对话产物'}</strong>
                        <p>
                          在聊天消息下方点击「存为产物」后，会立即出现在这里（仅本对话可见，不自动汇总）。需要跨会话使用时，可随时调整可见范围。
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {showContextGroup && (
                  <div className="artifacts-pane-group-block">
                    <div className="artifacts-pane-group-title">
                      <span className="artifacts-pane-group-heading">
                        {isGroupConv ? <Users size={12} /> : <Bot size={12} />}
                        <span>
                          {isGroupConv
                            ? '本群共享'
                            : currentBotName
                              ? `${currentBotName} · 通用`
                              : '此 Bot 通用'}
                        </span>
                      </span>
                      <em>{filteredContextArtifacts.length}</em>
                    </div>
                    {filteredContextArtifacts.length > 0 ? (
                      <div className="artifacts-shared-list">
                        {filteredContextArtifacts.map(renderArtifactCard)}
                      </div>
                    ) : (
                      <div className="artifacts-pane-empty is-compact">
                        {isGroupConv ? <Users size={22} /> : <Bot size={22} />}
                        <strong>
                          {normalizedQuery
                            ? '无匹配结果'
                            : isGroupConv
                              ? '暂无本群共享产物'
                              : '暂无此 Bot 通用产物'}
                        </strong>
                        <p>
                          {isGroupConv
                            ? '在任意产物卡片上将可见范围设为「本群共享」后，会出现在这里供全群成员与 Bot 引用交接。'
                            : '在任意产物卡片上将可见范围设为「Bot 通用」后，该 Bot 的所有会话均可查看和引用。'}
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {showProjectArtifactsGroup && (
                  <div className="artifacts-pane-group-block">
                    <div className="artifacts-pane-group-title">
                      <span className="artifacts-pane-group-heading">
                        <FolderKanban size={12} />
                        <span>全项目共享</span>
                      </span>
                      <em>{filteredProjectArtifacts.length}</em>
                    </div>
                    <div className="artifacts-shared-list">
                      {filteredProjectArtifacts.map(renderArtifactCard)}
                    </div>
                  </div>
                )}

                {showSourcesGroup && renderSourcesBlock()}

                {effectiveTab === 'project' &&
                  filteredProjectArtifacts.length === 0 &&
                  filteredSources.length === 0 && (
                    <div className="artifacts-pane-empty">
                      <FolderKanban size={24} />
                      <strong>{normalizedQuery ? '全项目无匹配结果' : '暂无全项目共享产物'}</strong>
                      <p>
                        可以在任意产物卡片上将可见范围设为「全项目」，或点击上方「导入」接入 Git 原型仓库、目录或 PDF/MD 文档。
                      </p>
                      {!normalizedQuery && (
                        <button
                          type="button"
                          className="button-primary"
                          onClick={() => openImportDialog('git')}
                        >
                          <Plus size={13} /> 导入外部资料源
                        </button>
                      )}
                    </div>
                  )}
              </div>
            )}
          </div>
        </>
      )}

      <ArtifactImportDialog
        open={importDialogOpen}
        initialTab={importDialogTab}
        project={project}
        projectExecHost={projectExecHost}
        simpleMode={simpleMode}
        onClose={() => setImportDialogOpen(false)}
        onPickLocalDir={onPickLocalDir}
        onImported={async () => {
          onTabChange('project')
          await onRefresh()
        }}
      />
    </aside>
  )
}
