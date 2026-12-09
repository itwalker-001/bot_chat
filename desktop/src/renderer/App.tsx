import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import * as Popover from '@radix-ui/react-popover'
import {
  ArrowRight,
  BookOpen,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Columns2,
  Copy,
  Eye,
  EyeOff,
  FileText,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  Globe,
  HardDrive,
  History,
  Laptop,
  LockKeyhole,
  MessageCircle,
  MousePointer2,
  Minus,
  Moon,
  Paperclip,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Send,
  Server,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  Sun,
  TerminalSquare,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react'
import type { BotSkillInfo, FilePreviewInput } from '@shared/ipc'
import {
  DEFAULT_PROJECT_ID,
  defaultTabId,
  directConvId,
  directPaneKey,
  engineNames,
  formatContextScopeLabel,
  groupHandoffTabId,
  messageBucketKey,
  type Accessory,
  type ArtifactRef,
  type AuthMethod,
  type ContextScope,
  type Conversation,
  type DirectTab,
  type DirectTabKind,
  type EngineId,
  type GroupDraft,
  type GroupHandoff,
  type HostConfig,
  type InteractionResolution,
  type Message,
  type MessageAttachment,
  type Person,
  type RoutePreview,
} from '@shared/types'
import { resolveBotWorkingDir } from '@shared/bot-cwd'
import { matchGroupRouteCards } from '@shared/group-route-match'
import { isBrowserFileLink, parseFileLink } from '@shared/file-links'
import { collectChatInputHistory, stepInputHistory, type InputHistoryCursor } from './store/input-history'
import {
  accessories,
  ActivitySpinner,
  ActivityWave,
  Avatar,
  AvatarChoices,
  GeneratedAvatar,
  GroupAvatar,
  HostAvatar,
  PeopleContext,
} from './components/Avatars'
import { displayModel, EngineIcon, ModelFields, ThinkingLevelPicker } from './components/ModelFields'
import { BotDocDialog } from './components/BotDocDialog'
import { BotWorkingDirField } from './components/BotWorkingDirField'
import { FilePreviewDialog } from './components/FilePreviewDialog'
import { CreateProjectDialog, ProjectMemoryDialog, ProjectSettingsDialog } from './components/ProjectDialogs'
import { ProjectRailList } from './components/ProjectRailList'
import { ToolPolicyDialog, formatToolPolicySummary } from './components/ToolPolicyDialog'
import { ImageLightbox, MessageBubble, MessageExtras, MessageToolTrace } from './components/MessageCards'
import {
  BrowserPreviewPane,
  fallbackTabTitle,
  normalizeBrowserUrl,
  type BrowserPreviewTab,
} from './components/BrowserPreviewPane'
import { formatPickedWebElement, type PickedWebElement } from './components/browser-element-picker'
import { SessionHistoryView } from './components/SessionHistoryView'
import { TerminalView } from './components/TerminalView'
import { PiRelaySettings } from './components/PiRelaySettings'
import { BotProfileTextField } from './components/BotProfileTextField'
import { ComposerStatusBar } from './components/ComposerStatusBar'
import { useWorkspaceStore } from './store/useWorkspaceStore'

const hostSqliteDisplayPath = (hostId: string, dataDir: string) =>
  `${dataDir.replace(/[\\/]+$/, '')}/hosts/${hostId}/bot-chat.sqlite`

function ConversationItem({
  c,
  active,
  streaming,
  last,
  lastTime,
  onClick,
}: {
  c: Conversation
  active: boolean
  streaming?: boolean
  last?: Message
  lastTime?: string
  onClick: () => void
}) {
  return (
    <button className={`conversation-item ${active ? 'selected' : ''} ${streaming ? 'is-streaming' : ''}`} onClick={onClick}>
      <span className="item-avatar">
        {c.kind === 'group' ? <GroupAvatar group={c} /> : <Avatar id={c.members[1]} />}
      </span>
      <span className="item-content">
        <span className="item-top">
          <strong className="item-name-row">
            <span className="item-name-text">{c.name}</span>
          </strong>
          <small>{lastTime ?? last?.time ?? ''}</small>
        </span>
        <span className="item-bottom">
          <span>{last ? (last.sender === 'me' ? '我: ' : '') + last.text : c.subtitle}</span>
          {streaming ? <ActivityWave size={12} className="item-stream-wave" /> : Boolean(c.unread) && <b>{c.unread}</b>}
        </span>
      </span>
    </button>
  )
}

export default function App() {
  const store = useWorkspaceStore()
  const {
    ready,
    dataDir,
    defaultDataDir,
    appVersion,
    proxy,
    hosts,
    activeHostId,
    projects,
    activeProjectId,
    people,
    conversations,
    messages,
    hasMoreMessages,
    loadingOlderMessages,
    soul,
    memory,
    directTabs,
    paneState,
    selectedConversationId,
    activeBotId,
    modelsByEngine,
    availableEngines,
    activeStreams,
    sendQueue,
  } = store

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem('bot-chat-theme') === 'dark' ? 'dark' : 'light'
    } catch {
      return 'light'
    }
  })

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try {
      localStorage.setItem('bot-chat-theme', theme)
    } catch {
      // ignore
    }
  }, [theme])

  useEffect(() => {
    void store.init()
    void window.desktopApi.window.getState().then((st) => {
      setWinMaximized(st.maximized)
      setWinPlatform(st.platform)
    })
    return window.desktopApi.window.onStateChange((st) => setWinMaximized(st.maximized))
  }, [])

  // UI transient states
  const [query, setQuery] = useState('')
  const [sessionHistoryOpen, setSessionHistoryOpen] = useState(false)
  const [winMaximized, setWinMaximized] = useState(false)
  const [winPlatform, setWinPlatform] = useState('')
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [pickedElements, setPickedElements] = useState<Record<string, Array<PickedWebElement & { id: string }>>>({})
  const [pendingAttachments, setPendingAttachments] = useState<Record<string, MessageAttachment[]>>({})
  const [composerLightbox, setComposerLightbox] = useState<{ src: string; name: string } | null>(null)
  const [dragOverKey, setDragOverKey] = useState<string | null>(null)
  const [showMembers, setShowMembers] = useState(true)
  const [browserState, setBrowserState] = useState<{
    open: boolean
    tabs: BrowserPreviewTab[]
    activeTabId: string
  }>({ open: false, tabs: [], activeTabId: '' })
  const [browserWidth, setBrowserWidth] = useState(520)
  const [isResizingBrowser, setIsResizingBrowser] = useState(false)
  const [botDetailTab, setBotDetailTab] = useState<'info' | 'appearance'>('info')
  const [focusedPane, setFocusedPane] = useState<'primary' | 'secondary'>('primary')
  const [editingTabId, setEditingTabId] = useState<string | null>(null)
  const [editingTabTitle, setEditingTabTitle] = useState('')
  const [contextScope, setContextScope] = useState<ContextScope>('recent1')
  const [selectedContextMessageIds, setSelectedContextMessageIds] = useState<Record<string, string[]>>({})
  const [mentionOpen, setMentionOpen] = useState(false)
  const [directMentionTabId, setDirectMentionTabId] = useState<string | null>(null)
  const [directMentionIndex, setDirectMentionIndex] = useState(0)
  const [selectedTargetHosts, setSelectedTargetHosts] = useState<Record<string, string[]>>({})
  const directInputRefs = useRef<Record<string, HTMLTextAreaElement | null>>({})
  const inputHistoryCursorsRef = useRef<Record<string, InputHistoryCursor>>({})
  const [mentionIndex, setMentionIndex] = useState(0)
  const [expandedRouteMsgId, setExpandedRouteMsgId] = useState<string | null>(null)
  const [expandedToolIds, setExpandedToolIds] = useState<Record<string, boolean>>({})
  const [expandedArtifactIds, setExpandedArtifactIds] = useState<Record<string, boolean>>({})
  const [pinnedArtifacts, setPinnedArtifacts] = useState<Record<string, ArtifactRef[]>>({})
  const [sendWarning, setSendWarning] = useState('')
  const [retryingGroupBots, setRetryingGroupBots] = useState<Record<string, boolean>>({})
  const [retryError, setRetryError] = useState('')
  const [syncedMsgIds, setSyncedMsgIds] = useState<Record<string, boolean>>({})

  // Dialog states
  const [profileOpen, setProfileOpen] = useState(false)
  const [hostsOpen, setHostsOpen] = useState(false)
  const [relayOpen, setRelayOpen] = useState(false)
  const [profileTab, setProfileTab] = useState<'identity' | 'storage' | 'proxy'>('identity')
  const [proxyEnabled, setProxyEnabled] = useState(false)
  const [proxyUrlDraft, setProxyUrlDraft] = useState('')
  const [proxyNoProxyDraft, setProxyNoProxyDraft] = useState('localhost,127.0.0.1,::1')
  const [proxyNotice, setProxyNotice] = useState('')
  const [proxySaving, setProxySaving] = useState(false)
  const [dataDirDraft, setDataDirDraft] = useState('')
  const [migrateMode, setMigrateMode] = useState<'move' | 'switch'>('move')
  const [storageSaving, setStorageSaving] = useState(false)
  const [storageNotice, setStorageNotice] = useState('')
  const [storageError, setStorageError] = useState('')
  const hasPendingStorageChange = Boolean(dataDirDraft.trim()) && dataDirDraft.trim() !== dataDir

  const [connectOpen, setConnectOpen] = useState(false)
  const [editingHostId, setEditingHostId] = useState<string | null>(null)
  const [connHost, setConnHost] = useState('')
  const [connPort, setConnPort] = useState('22')
  const [connUser, setConnUser] = useState('root')
  const [connAuth, setConnAuth] = useState<AuthMethod>('password')
  const [connPassword, setConnPassword] = useState('')
  const [showConnPassword, setShowConnPassword] = useState(false)
  const [connKeyPath, setConnKeyPath] = useState('~/.ssh/id_ed25519')
  const [pickingKeyFile, setPickingKeyFile] = useState(false)
  const [connPassphrase, setConnPassphrase] = useState('')
  const [showConnPassphrase, setShowConnPassphrase] = useState(false)
  const [connAdvancedOpen, setConnAdvancedOpen] = useState(false)
  const [connAlias, setConnAlias] = useState('')
  const [connProxyJump, setConnProxyJump] = useState('')
  const [connKeepAlive, setConnKeepAlive] = useState('30')

  const [createOpen, setCreateOpen] = useState(false)
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string
    description: string
    confirmLabel: string
    onConfirm: () => Promise<void>
  } | null>(null)
  const [docModalOpen, setDocModalOpen] = useState(false)
  const [filePreview, setFilePreview] = useState<FilePreviewInput | null>(null)
  const [docModalKind, setDocModalKind] = useState<'soul' | 'memory'>('soul')
  const [skillsModalOpen, setSkillsModalOpen] = useState(false)
  const [toolPolicyModalOpen, setToolPolicyModalOpen] = useState(false)
  const [createProjectOpen, setCreateProjectOpen] = useState(false)
  const [projectSettingsOpen, setProjectSettingsOpen] = useState(false)
  const [projectMemoryOpen, setProjectMemoryOpen] = useState(false)
  const [botSkills, setBotSkills] = useState<{ skillsDir: string; remoteSkillsDir?: string; skills: BotSkillInfo[] }>({
    skillsDir: '',
    skills: [],
  })
  const [skillsLoading, setSkillsLoading] = useState(false)

  const openUrlInPreview = useCallback((rawUrl: string, opts?: { external?: boolean }) => {
    const url = normalizeBrowserUrl(rawUrl)
    if (!url) return
    if (opts?.external) {
      void window.desktopApi.window.openExternal(url)
      return
    }
    setShowMembers(false)
    setBrowserState((prev) => {
      const existing = prev.tabs.find((t) => t.url === url)
      if (existing) {
        return { open: true, tabs: prev.tabs, activeTabId: existing.id }
      }
      const blank = prev.tabs.find((t) => t.id === prev.activeTabId && !t.url && !t.fileInput) ?? prev.tabs.find((t) => !t.url && !t.fileInput)
      if (blank) {
        return {
          open: true,
          activeTabId: blank.id,
          tabs: prev.tabs.map((t) =>
            t.id === blank.id ? { ...t, url, title: fallbackTabTitle(url), loading: true, errorText: '' } : t,
          ),
        }
      }
      const id = crypto.randomUUID()
      return {
        open: true,
        activeTabId: id,
        tabs: [...prev.tabs, { id, url, title: fallbackTabTitle(url), loading: true }],
      }
    })
  }, [])

  const openFileInPreview = useCallback((input: FilePreviewInput) => {
    if (!isBrowserFileLink(input.href)) {
      setFilePreview(input)
      return
    }
    setFilePreview(null)
    setShowMembers(false)
    setBrowserState((prev) => {
      const existing = prev.tabs.find((tab) => tab.fileInput &&
        tab.fileInput.projectId === input.projectId && tab.fileInput.href === input.href && tab.fileInput.basePath === input.basePath)
      if (existing) return { ...prev, open: true, activeTabId: existing.id }
      const id = crypto.randomUUID()
      const title = parseFileLink(input.href).path.split(/[\\/]/).pop() || '文件预览'
      return { open: true, activeTabId: id, tabs: [...prev.tabs, { id, url: '', title, fileInput: input, loading: true }] }
    })
  }, [])

  const handleOpenBubbleFile = useCallback((href: string, projectId?: string) => {
    if (projectId) openFileInPreview({ projectId, href })
  }, [openFileInPreview])

  const handleToggleTool = useCallback((tid: string) => {
    setExpandedToolIds((p) => ({ ...p, [tid]: !p[tid] }))
  }, [])

  const handleToggleArtifact = useCallback((aid: string) => {
    setExpandedArtifactIds((p) => ({ ...p, [aid]: !p[aid] }))
  }, [])

  const handleResolveApproval = useCallback((mid: string, dec: 'approved' | 'rejected' | InteractionResolution) => {
    void useWorkspaceStore.getState().resolveApproval(mid, dec)
  }, [])

  const handleNoopPinArtifact = useCallback(() => {}, [])
  const handleNoopUnpinArtifact = useCallback(() => {}, [])
  const emptyArtifacts = useMemo<ArtifactRef[]>(() => [], [])

  const toggleBrowserPane = () => {
    if (!browserState.open) setShowMembers(false)
    setBrowserState((prev) => {
      if (prev.open) {
        return { ...prev, open: false }
      }
      if (prev.tabs.length > 0) {
        return { ...prev, open: true }
      }
      const id = crypto.randomUUID()
      return {
        open: true,
        activeTabId: id,
        tabs: [{ id, url: '', title: '新标签页' }],
      }
    })
  }

  const handleAddBrowserTab = () => {
    const id = crypto.randomUUID()
    setBrowserState((prev) => ({
      ...prev,
      open: true,
      activeTabId: id,
      tabs: [...prev.tabs, { id, url: '', title: '新标签页' }],
    }))
  }

  const handleCloseBrowserTab = (tabId: string) => {
    setBrowserState((prev) => {
      const nextTabs = prev.tabs.filter((t) => t.id !== tabId)
      if (nextTabs.length === 0) {
        return { open: false, tabs: [], activeTabId: '' }
      }
      if (prev.activeTabId === tabId) {
        const closedIdx = prev.tabs.findIndex((t) => t.id === tabId)
        const fallback = nextTabs[Math.min(closedIdx, nextTabs.length - 1)] ?? nextTabs[0]
        return { ...prev, tabs: nextTabs, activeTabId: fallback.id }
      }
      return { ...prev, tabs: nextTabs }
    })
  }

  const handleUpdateBrowserTab = useCallback((tabId: string, patch: Partial<BrowserPreviewTab>) => {
    setBrowserState((prev) => ({
      ...prev,
      tabs: prev.tabs.map((t) => (t.id === tabId ? { ...t, ...patch } : t)),
    }))
  }, [])

  const handleNavigateBrowserTab = useCallback((tabId: string, url: string) => {
    setBrowserState((prev) => ({
      ...prev,
      tabs: prev.tabs.map((t) =>
        t.id === tabId
          ? {
              ...t,
              url,
              fileInput: undefined,
              title: t.url === url ? t.title : fallbackTabTitle(url),
              loading: true,
              errorText: '',
            }
          : t,
      ),
    }))
  }, [])

  const startResizeBrowser = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault()
    const startX = e.clientX
    const startWidth = browserWidth
    setIsResizingBrowser(true)

    const onMove = (ev: MouseEvent) => {
      const maxWidth = Math.max(420, window.innerWidth - 520)
      const nextWidth = Math.min(maxWidth, Math.max(320, startWidth + (startX - ev.clientX)))
      setBrowserWidth(nextWidth)
    }
    const onUp = () => {
      setIsResizingBrowser(false)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const refreshBotSkills = async (botId: string) => {
    if (!botId) return
    setSkillsLoading(true)
    try {
      const res = await window.desktopApi.workspace.listBotSkills(botId)
      setBotSkills(res)
    } catch {
      setBotSkills({ skillsDir: '', skills: [] })
    } finally {
      setSkillsLoading(false)
    }
  }

  useEffect(() => {
    if ((showMembers || skillsModalOpen) && activeBotId && people[activeBotId]) {
      void refreshBotSkills(activeBotId)
    }
  }, [showMembers, skillsModalOpen, activeBotId, activeHostId])
  const [newName, setNewName] = useState('')
  const [newGroupLogo, setNewGroupLogo] = useState('')
  const [newMembers, setNewMembers] = useState<string[]>([])
  const [groupSettingsOpen, setGroupSettingsOpen] = useState(false)
  const [groupDraft, setGroupDraft] = useState<GroupDraft | null>(null)
  const [directOpen, setDirectOpen] = useState(false)

  const [botOpen, setBotOpen] = useState(false)
  const [newBotName, setNewBotName] = useState('')
  const [newBotRole, setNewBotRole] = useState('')
  const [newBotCwd, setNewBotCwd] = useState('')
  const [newBotLogo, setNewBotLogo] = useState('')
  const [newBotAccessory, setNewBotAccessory] = useState<Accessory>('none')
  const [newBotSeed, setNewBotSeed] = useState('beam:moss')
  const [newBotEngine, setNewBotEngine] = useState<EngineId>('pi')
  const [newBotModel, setNewBotModel] = useState('')
  const [logoError, setLogoError] = useState('')

  const bottomRef = useRef<HTMLDivElement>(null)
  const groupScrollRef = useRef<HTMLDivElement>(null)
  const directScrollRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const groupInputRef = useRef<HTMLTextAreaElement>(null)
  const groupLogoInputRef = useRef<HTMLInputElement>(null)

  const activeHost = hosts.find((h) => h.id === activeHostId) ?? hosts[0]
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? projects[0]
  const projectExecHost = hosts.find((h) => h.id === (activeProject?.hostId ?? 'local')) ?? activeHost
  const effectiveProjectId = activeProject?.id ?? DEFAULT_PROJECT_ID
  const templateBots = useMemo(
    () => Object.values(people).filter((p) => p.id !== 'me' && Boolean(p.isTemplate)),
    [people],
  )
  const newBotNameError = useMemo(() => {
    const trimmed = newBotName.trim()
    if (!trimmed) return ''
    if (people.me?.name === trimmed) {
      return `名称不能与当前用户「${trimmed}」重名`
    }
    if (trimmed === '群助手') {
      return '「群助手」为群聊内置助手保留名称，请换一个名称'
    }
    if (activeProject?.kind === 'general') {
      const templateConflict = templateBots.find((p) => p.name === trimmed)
      if (templateConflict) {
        return `Bot 库中已存在「${trimmed}」，请换一个名称`
      }
      return ''
    }
    const currentProjectBotSet = new Set(activeProject?.botIds ?? [])
    const projectConflict = Object.values(people).find(
      (p) =>
        p.id !== 'me' &&
        !p.id.startsWith('ga-') &&
        (currentProjectBotSet.has(p.id) || p.ownerProjectId === activeProject?.id) &&
        p.name === trimmed,
    )
    if (projectConflict) {
      return `当前项目已存在名为「${trimmed}」的 Bot，请换一个名称`
    }
    return ''
  }, [newBotName, people, activeProject, templateBots])
  const projectBotIds = useMemo(() => {
    if (!activeProject) return Object.keys(people).filter((id) => id !== 'me')
    if (activeProject.kind === 'general') return templateBots.map((b) => b.id)
    const groupAssistantIds = conversations
      .filter((c) => c.kind === 'group' && (c.projectId ?? DEFAULT_PROJECT_ID) === activeProject.id)
      .map((g) => `ga-${g.id}`)
      .filter((id) => Boolean(people[id]))
    return Array.from(new Set([...groupAssistantIds, ...activeProject.botIds.filter((id) => Boolean(people[id]))]))
  }, [activeProject, templateBots, people, conversations])
  const projectBotIdSet = useMemo(() => new Set(projectBotIds), [projectBotIds])
  const projectConversations = useMemo(() => {
    const groups = conversations.filter(
      (c) => c.kind === 'group' && (c.projectId ?? DEFAULT_PROJECT_ID) === effectiveProjectId,
    )
    const directs: Conversation[] = projectBotIds.map((botId) => {
      const cid = directConvId(effectiveProjectId, botId)
      const existing = conversations.find((c) => c.id === cid)
      const p = people[botId]
      if (existing) return { ...existing, name: p?.name ?? existing.name, subtitle: p?.role ?? existing.subtitle }
      return {
        id: cid,
        projectId: effectiveProjectId,
        name: p?.name ?? botId,
        kind: 'direct',
        subtitle: p?.role ?? '',
        members: ['me', botId],
      }
    })
    return [...groups, ...directs]
  }, [conversations, effectiveProjectId, projectBotIds, people])

  const { streamingConvIds, streamingTabIds, streamingProjectIds } = useMemo(() => {
    const convIds = new Set<string>()
    const tabIds = new Set<string>()
    const projIds = new Set<string>()
    const convProjectMap = new Map(conversations.map((c) => [c.id, c.projectId ?? DEFAULT_PROJECT_ID]))
    const tabProjectMap = new Map(directTabs.map((t) => [t.id, t.projectId ?? DEFAULT_PROJECT_ID]))

    const record = (convId?: string, tabId?: string) => {
      if (convId) convIds.add(convId)
      if (tabId) tabIds.add(tabId)
      const pid =
        (tabId ? tabProjectMap.get(tabId) : undefined) ??
        (convId ? convProjectMap.get(convId) : undefined) ??
        (convId?.includes('::') ? convId.split('::')[0] : DEFAULT_PROJECT_ID)
      if (pid) projIds.add(pid)
    }

    for (const s of Object.values(activeStreams)) {
      record(s.conversationId, s.tabId)
    }
    for (const m of messages) {
      if (m.streaming) {
        record(m.conversationId, m.tabId)
      }
    }
    return { streamingConvIds: convIds, streamingTabIds: tabIds, streamingProjectIds: projIds }
  }, [activeStreams, messages, conversations, directTabs])

  const lastMessageSummaryByConv = useMemo(() => {
    const map = new Map<string, { preview?: Message; time?: string }>()
    for (const m of messages) {
      const prev = map.get(m.conversationId)
      const hasText = m.text.trim().length > 0
      map.set(m.conversationId, {
        preview: hasText ? m : prev?.preview,
        time: m.time || prev?.time,
      })
    }
    return map
  }, [messages])

  const conversation = useMemo(() => {
    const found = projectConversations.find((c) => c.id === selectedConversationId)
    if (found) return found
    // Allow opening direct chat with a per-group assistant (ga-*) clicked from Group Details
    const candidateBotId = selectedConversationId.includes('::')
      ? selectedConversationId.split('::')[1]
      : selectedConversationId
    const assistant = people[candidateBotId]
    if (assistant && candidateBotId.startsWith('ga-')) {
      return {
        id: selectedConversationId,
        projectId: effectiveProjectId,
        name: assistant.name,
        kind: 'direct' as const,
        subtitle: assistant.role,
        members: ['me', assistant.id],
      }
    }
    return projectConversations[0]
  }, [projectConversations, selectedConversationId, people, effectiveProjectId])
  const visible = useMemo(
    () => messages.filter((m) => m.conversationId === conversation?.id),
    [messages, conversation?.id],
  )
  const filtered = projectConversations.filter((c) => c.name.toLowerCase().includes(query.toLowerCase()))
  const directBotId = conversation?.kind === 'direct' ? conversation.members[1] : ''
  const activePaneKey = directBotId ? directPaneKey(effectiveProjectId, directBotId) : ''

  const getBotTabs = (botId: string, projId = effectiveProjectId): DirectTab[] => {
    const tabs = directTabs.filter(
      (t) => t.botId === botId && (t.projectId ?? DEFAULT_PROJECT_ID) === projId,
    )
    return tabs.length
      ? tabs
      : [{ id: defaultTabId(botId, projId), botId, projectId: projId, title: '主聊天', kind: 'chat' }]
  }

  const currentBotTabs = directBotId ? getBotTabs(directBotId) : []
  const currentPane = activePaneKey ? paneState[activePaneKey] : undefined
  const primaryTab = currentBotTabs.find((t) => t.id === currentPane?.activeTabId) ?? currentBotTabs[0]
  const secondaryTab = currentPane?.splitTabId
    ? currentBotTabs.find((t) => t.id === currentPane.splitTabId && t.id !== primaryTab?.id)
    : undefined
  const isSplit = Boolean(secondaryTab)

  const resolveGroupModel = (bot: Person) => ({
    engine: bot.engine ?? 'pi', model: bot.model ?? '', thinkingLevel: bot.thinkingLevel ?? '',
  })

  const pinArtifactForHandoff = useCallback((groupId: string, artifact: ArtifactRef) => {
    setPinnedArtifacts((prev) => {
      const cur = prev[groupId] ?? []
      if (cur.some((a) => a.id === artifact.id)) return prev
      return { ...prev, [groupId]: [...cur, artifact] }
    })
    groupInputRef.current?.focus()
  }, [])

  const unpinArtifact = useCallback((groupId: string, artifactId: string) => {
    setPinnedArtifacts((prev) => ({
      ...prev,
      [groupId]: (prev[groupId] ?? []).filter((a) => a.id !== artifactId),
    }))
  }, [])

  const handlePinCurrentGroupArtifact = useCallback(
    (art: ArtifactRef) => {
      if (conversation?.id) pinArtifactForHandoff(conversation.id, art)
    },
    [conversation?.id, pinArtifactForHandoff],
  )

  const handleUnpinCurrentGroupArtifact = useCallback(
    (aid: string) => {
      if (conversation?.id) unpinArtifact(conversation.id, aid)
    },
    [conversation?.id, unpinArtifact],
  )

  const handlePickBrowserElement = useCallback((element: PickedWebElement) => {
    if (!conversation) return
    const tab = isSplit && focusedPane === 'secondary' ? secondaryTab : primaryTab
    const key = conversation.kind === 'direct' ? tab?.kind === 'chat' ? tab.id : null : conversation.id
    if (!key) return
    setPickedElements((items) => ({
      ...items,
      [key]: [...(items[key] ?? []), { ...element, id: crypto.randomUUID() }],
    }))
    requestAnimationFrame(() => {
      if (conversation.kind === 'direct') directInputRefs.current[key]?.focus()
      else groupInputRef.current?.focus()
    })
  }, [conversation, focusedPane, isSplit, primaryTab, secondaryTab])

  const handleLoadOlderForContainer = useCallback(
    async (
      container: HTMLDivElement | null,
      input: { conversationId: string; tabId?: string; defaultTabId?: string; beforeMessageId: string },
    ) => {
      const prevHeight = container?.scrollHeight ?? 0
      const prevTop = container?.scrollTop ?? 0
      const added = await useWorkspaceStore.getState().loadOlderMessages(input)
      if (added > 0 && container) {
        requestAnimationFrame(() => {
          const delta = container.scrollHeight - prevHeight
          if (delta > 0) container.scrollTop = prevTop + delta
        })
      }
    },
    [],
  )

  // Instant jump to bottom when opening a conversation, switching tabs, or sending/receiving a new message
  const lastVisibleMessageId = visible.at(-1)?.id ?? ''
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      if (conversation?.kind === 'direct') {
        for (const tid of [primaryTab?.id, secondaryTab?.id]) {
          if (!tid) continue
          const el = directScrollRefs.current[tid]
          if (el) el.scrollTop = el.scrollHeight
        }
      } else if (groupScrollRef.current) {
        groupScrollRef.current.scrollTop = groupScrollRef.current.scrollHeight
      } else {
        bottomRef.current?.scrollIntoView({ behavior: 'auto' })
      }
    })
    return () => cancelAnimationFrame(raf)
  }, [conversation?.id, primaryTab?.id, secondaryTab?.id, lastVisibleMessageId])

  // Follow streaming output smoothly when user is already near the bottom
  const lastVisibleMsg = visible.at(-1)
  const streamingTick = lastVisibleMsg ? `${lastVisibleMsg.id}:${lastVisibleMsg.text.length}:${lastVisibleMsg.tools?.length ?? 0}` : ''
  useEffect(() => {
    if (!streamingTick) return
    const followIfNearBottom = (el: HTMLDivElement | null | undefined) => {
      if (!el) return
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
      if (distanceFromBottom < 140) {
        el.scrollTop = el.scrollHeight
      }
    }
    if (conversation?.kind === 'direct') {
      followIfNearBottom(primaryTab?.id ? directScrollRefs.current[primaryTab.id] : null)
      followIfNearBottom(secondaryTab?.id ? directScrollRefs.current[secondaryTab.id] : null)
    } else {
      followIfNearBottom(groupScrollRef.current)
    }
  }, [streamingTick, conversation?.kind, primaryTab?.id, secondaryTab?.id])

  useEffect(() => {
    setSessionHistoryOpen(false)
  }, [selectedConversationId, activeProjectId])

  // Press Esc to close session history or abort the currently active streaming session
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return
      if (!conversation) return
      if (
        document.querySelector(
          '[role="dialog"], [role="alertdialog"], [data-radix-popper-content-wrapper], .lightbox-overlay',
        )
      ) {
        return
      }
      if (sessionHistoryOpen) {
        e.preventDefault()
        setSessionHistoryOpen(false)
        return
      }
      const activeEl = document.activeElement as HTMLElement | null
      if (activeEl?.closest('.xterm, .terminal-pane')) return

      const entries = Object.entries(activeStreams)
      if (entries.length === 0) return

      if (conversation.kind === 'direct') {
        const focusedTabId = (isSplit && focusedPane === 'secondary' ? secondaryTab?.id : primaryTab?.id) ?? primaryTab?.id
        const focusedMatch = focusedTabId
          ? entries.filter(([, info]) => info.conversationId === conversation.id && info.tabId === focusedTabId)
          : []
        const targets =
          focusedMatch.length > 0
            ? focusedMatch
            : entries.filter(([, info]) => info.conversationId === conversation.id)
        if (targets.length === 0) return
        e.preventDefault()
        for (const [key] of targets) {
          void store.abortStream(key)
        }
      } else {
        const targets = entries.filter(([, info]) => info.conversationId === conversation.id && !info.tabId)
        if (targets.length === 0) return
        e.preventDefault()
        for (const [key] of targets) {
          void store.abortStream(key)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeStreams, conversation, focusedPane, isSplit, primaryTab?.id, secondaryTab?.id, sessionHistoryOpen, store])

  const isMac = winPlatform === 'darwin'
  const renderTitlebar = (projectLabel?: string) => (
    <div
      className={`window-titlebar ${isMac ? 'is-mac' : ''}`}
      onDoubleClick={() => void window.desktopApi.window.toggleMaximize()}
    >
      <div className="window-titlebar-brand">
        <img src="./bot-chat-logo.svg" alt="" className="window-titlebar-logo" />
        <span className="window-titlebar-name">Bot Chat</span>
        {projectLabel && <span className="window-titlebar-context">· {projectLabel}</span>}
      </div>
      {!isMac && (
        <div className="window-controls">
          <button
            type="button"
            className="window-ctrl-btn"
            title="最小化"
            aria-label="最小化"
            onClick={() => void window.desktopApi.window.minimize()}
          >
            <Minus size={14} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            className="window-ctrl-btn"
            title={winMaximized ? '还原窗口' : '最大化'}
            aria-label={winMaximized ? '还原窗口' : '最大化'}
            onClick={() => void window.desktopApi.window.toggleMaximize()}
          >
            {winMaximized ? <Copy size={12} strokeWidth={1.75} /> : <Square size={12} strokeWidth={1.75} />}
          </button>
          <button
            type="button"
            className="window-ctrl-btn is-close"
            title="关闭"
            aria-label="关闭"
            onClick={() => void window.desktopApi.window.close()}
          >
            <X size={15} strokeWidth={1.75} />
          </button>
        </div>
      )}
    </div>
  )

  if (!ready || !activeHost) {
    return (
      <div className="app-shell">
        {renderTitlebar()}
        <div className="app" style={{ alignItems: 'center', justifyContent: 'center' }}>
          <div className="empty-chat" style={{ paddingTop: 0 }}>
            <Sparkles size={24} />
            <p>正在加载 Bot Chat 工作空间…</p>
          </div>
        </div>
      </div>
    )
  }

  function readLogo(file: File | undefined, onRead: (value: string) => void) {
    if (!file) return
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 180_000) {
      setLogoError('仅支持 180 KB 以内的 PNG、JPEG 或 WebP 图片')
      return
    }
    setLogoError('')
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') onRead(reader.result)
    }
    reader.readAsDataURL(file)
  }

  function handleSelectConversation(id: string) {
    store.selectConversation(id)
    setSessionHistoryOpen(false)
    setShowMembers(true)
    setBotDetailTab('info')
    setFocusedPane('primary')
    setEditingTabId(null)
    setMentionOpen(false)
    setMentionIndex(0)
    setSendWarning('')
  }

  function openConnectModal() {
    setEditingHostId(null)
    setConnHost('')
    setConnPort('22')
    setConnUser('root')
    setConnAuth('password')
    setConnPassword('')
    setShowConnPassword(false)
    setConnKeyPath('~/.ssh/id_ed25519')
    setConnPassphrase('')
    setShowConnPassphrase(false)
    setConnAlias('')
    setConnProxyJump('')
    setConnKeepAlive('30')
    setConnAdvancedOpen(false)
    setConnectOpen(true)
  }

  function openEditHostModal(host: HostConfig) {
    setEditingHostId(host.id)
    setConnHost(host.host ?? '')
    setConnPort(host.port ?? '22')
    setConnUser(host.username ?? 'root')
    setConnAuth(host.authMethod ?? 'key')
    setConnPassword('')
    setShowConnPassword(false)
    setConnKeyPath(host.keyPath ?? '~/.ssh/id_ed25519')
    setConnPassphrase('')
    setShowConnPassphrase(false)
    setConnAlias(host.name !== host.host ? host.name : '')
    setConnProxyJump(host.proxyJump ?? '')
    setConnKeepAlive(host.keepAliveSec ?? '30')
    setConnAdvancedOpen(Boolean(host.proxyJump || host.name !== host.host))
    setConnectOpen(true)
  }

  const connPreview = `${connUser.trim() || 'user'}@${connHost.trim() || 'host'}:${connPort.trim() || '22'}`
  const canSubmitConnection = Boolean(
    connHost.trim() &&
      connUser.trim() &&
      (connAuth === 'password' ? Boolean(editingHostId) || Boolean(connPassword.trim()) : connKeyPath.trim()),
  )

  async function submitConnection() {
    if (!canSubmitConnection) return
    await store.upsertHost({
      id: editingHostId ?? undefined,
      name: connAlias.trim() || connHost.trim(),
      host: connHost.trim(),
      port: connPort.trim() || '22',
      username: connUser.trim(),
      authMethod: connAuth,
      password: connAuth === 'password' ? connPassword.trim() || undefined : undefined,
      keyPath: connAuth === 'key' ? connKeyPath.trim() : undefined,
      passphrase: connAuth === 'key' ? connPassphrase.trim() || undefined : undefined,
      proxyJump: connProxyJump.trim() || undefined,
      keepAliveSec: connKeepAlive.trim() || undefined,
    })
    setConnectOpen(false)
    setEditingHostId(null)
  }

  async function handlePickDataDir() {
    const picked = await store.pickDataDir()
    if (picked) {
      setDataDirDraft(picked)
      setStorageNotice('')
      setStorageError('')
    }
  }

  async function handleApplyDataDir(opts?: { closeOnSuccess?: boolean }): Promise<boolean> {
    const next = dataDirDraft.trim() || defaultDataDir
    if (storageSaving) return false
    setStorageSaving(true)
    setStorageError('')
    setStorageNotice('')
    try {
      const res = await store.changeDataDir(next, migrateMode)
      if (res.ok) {
        setDataDirDraft(res.dataDir)
        setStorageNotice(
          migrateMode === 'move'
            ? `已完成 SQLite WAL 检查点并迁移数据至 ${res.dataDir}`
            : `已切换数据目录至 ${res.dataDir}`,
        )
        if (opts?.closeOnSuccess) {
          setProfileOpen(false)
        }
        return true
      } else {
        setStorageError(res.error ?? '切换数据目录失败')
        setProfileTab('storage')
        return false
      }
    } finally {
      setStorageSaving(false)
    }
  }

  async function openNewTab(
    botId: string,
    kind: DirectTabKind,
    targetPane?: 'primary' | 'secondary',
    overrides?: { title?: string; cwd?: string; branch?: string },
  ): Promise<string> {
    const existing = getBotTabs(botId, effectiveProjectId)
    const pKey = directPaneKey(effectiveProjectId, botId)
    const sourceTab =
      (botId === directBotId ? (isSplit && focusedPane === 'secondary' ? secondaryTab : primaryTab) : undefined) ??
      existing[0]
    const inheritedCwd = overrides?.cwd ?? (sourceTab?.cwd?.trim() || undefined)
    const inheritedBranch = overrides?.branch ?? (sourceTab?.branch?.trim() || undefined)
    const inheritedEngine = sourceTab?.engine ?? people[botId]?.engine ?? 'pi'
    const inheritedModel = sourceTab?.model !== undefined ? sourceTab.model : (people[botId]?.model ?? '')
    const inheritedThinkingLevel =
      sourceTab?.thinkingLevel !== undefined ? sourceTab.thinkingLevel : (people[botId]?.thinkingLevel ?? '')
    const newTab: DirectTab = {
      id: crypto.randomUUID(),
      botId,
      projectId: effectiveProjectId,
      title: overrides?.title ?? (kind === 'chat' ? 'AI 聊天' : 'CLI'),
      kind,
      ...(kind === 'chat'
        ? {
            engine: inheritedEngine,
            model: inheritedModel,
            thinkingLevel: inheritedThinkingLevel,
          }
        : {}),
      ...(inheritedCwd ? { cwd: inheritedCwd } : {}),
      ...(inheritedBranch ? { branch: inheritedBranch } : {}),
    }
    await store.upsertTab(newTab)
    const pane = targetPane ?? (isSplit ? focusedPane : 'primary')
    const cur = useWorkspaceStore.getState().paneState[pKey] ?? { activeTabId: defaultTabId(botId, effectiveProjectId), splitTabId: null }
    await store.updatePaneState(
      pKey,
      pane === 'secondary'
        ? { ...cur, splitTabId: newTab.id }
        : { ...cur, activeTabId: newTab.id, splitTabId: targetPane === 'primary' ? null : cur.splitTabId },
    )
    if (pane === 'secondary') setFocusedPane('secondary')
    return newTab.id
  }

  async function selectTab(botId: string, tabId: string) {
    const pKey = directPaneKey(effectiveProjectId, botId)
    const cur = paneState[pKey] ?? { activeTabId: primaryTab?.id ?? defaultTabId(botId, effectiveProjectId), splitTabId: null }
    if (cur.splitTabId && cur.splitTabId === tabId) {
      setFocusedPane('secondary')
      return
    }
    if (cur.activeTabId === tabId) {
      setFocusedPane('primary')
      return
    }
    const next =
      cur.splitTabId && focusedPane === 'secondary'
        ? { ...cur, splitTabId: tabId }
        : { ...cur, activeTabId: tabId }
    await store.updatePaneState(pKey, next)
  }

  async function handleCloseTab(botId: string, tabId: string) {
    const visibleTabs = getBotTabs(botId, effectiveProjectId)
    if (visibleTabs.length <= 1) return
    const pKey = directPaneKey(effectiveProjectId, botId)
    const remaining = visibleTabs.filter((t) => t.id !== tabId)
    const cur = paneState[pKey] ?? { activeTabId: remaining[0].id, splitTabId: null }
    let nextActive =
      cur.activeTabId === tabId
        ? cur.splitTabId && cur.splitTabId !== tabId
          ? cur.splitTabId
          : remaining[0].id
        : cur.activeTabId
    let nextSplit = cur.splitTabId === tabId || cur.splitTabId === nextActive ? null : cur.splitTabId
    if (nextSplit && !remaining.some((t) => t.id === nextSplit)) nextSplit = null
    if (!remaining.some((t) => t.id === nextActive)) nextActive = remaining[0].id
    if (!nextSplit) setFocusedPane('primary')
    setDrafts((ds) => {
      const next = { ...ds }
      delete next[tabId]
      return next
    })
    resetInputHistory(tabId)
    await store.closeTab(botId, tabId, pKey, { activeTabId: nextActive, splitTabId: nextSplit })
  }

  async function toggleSplit(botId: string) {
    const pKey = directPaneKey(effectiveProjectId, botId)
    if (isSplit) {
      await store.updatePaneState(pKey, { activeTabId: primaryTab?.id ?? defaultTabId(botId, effectiveProjectId), splitTabId: null })
      setFocusedPane('primary')
      return
    }
    const other = currentBotTabs.find((t) => t.id !== primaryTab?.id)
    if (other) {
      await store.updatePaneState(pKey, { activeTabId: primaryTab?.id ?? defaultTabId(botId, effectiveProjectId), splitTabId: other.id })
      setFocusedPane('secondary')
    } else {
      await openNewTab(botId, 'chat', 'secondary')
    }
  }

  async function commitRenameTab() {
    if (!editingTabId || !directBotId) {
      setEditingTabId(null)
      return
    }
    const nextTitle = editingTabTitle.trim()
    const target = currentBotTabs.find((t) => t.id === editingTabId)
    if (nextTitle && target) {
      await store.upsertTab({ ...target, title: nextTitle })
    }
    setEditingTabId(null)
  }

  async function openHandoffTab(route: RoutePreview, msg: Message, replyMsg?: Message) {
    if (!conversation) return
    const bot = people[route.botId]
    if (!bot) return
    const pKey = directPaneKey(effectiveProjectId, route.botId)
    // A group message and target Bot identify one handoff session; never reuse another message's session.
    const tabId = groupHandoffTabId(conversation.id, msg.id, route.botId)
    const replyText = replyMsg?.text?.trim() ? replyMsg.text : undefined
    const handoff: GroupHandoff = {
      sourceGroupId: conversation.id,
      sourceGroupName: conversation.name,
      scope: route.scope ?? 'sinceLast',
      triggerText: msg.text,
      triggerTime: msg.time,
      items: route.contextItems ?? [],
      artifacts: route.artifacts ?? [],
      replyMessageId: replyText ? replyMsg?.id : undefined,
      replyText,
      replyTime: replyText ? replyMsg?.time : undefined,
    }
    const existingTab = useWorkspaceStore.getState().directTabs.find((tab) => tab.id === tabId)
    if (!existingTab) {
      // A closed handoff may still have messages in session history. Restore it instead of overwriting it.
      const restored = await store.restoreSession(route.botId, tabId, pKey)
      if (!restored) {
        await store.upsertTab({
          id: tabId,
          botId: route.botId,
          projectId: effectiveProjectId,
          title: `群接续 · ${conversation.name}`,
          kind: 'chat',
          handoff,
        })
      } else if (handoff.replyText) {
        const restoredTab = useWorkspaceStore.getState().directTabs.find((tab) => tab.id === tabId)
        if (
          restoredTab &&
          (restoredTab.handoff?.replyMessageId !== handoff.replyMessageId ||
            restoredTab.handoff?.replyText !== handoff.replyText)
        ) {
          await store.upsertTab({ ...restoredTab, handoff })
        }
      }
    } else if (
      handoff.replyText &&
      (existingTab.handoff?.replyMessageId !== handoff.replyMessageId ||
        existingTab.handoff?.replyText !== handoff.replyText)
    ) {
      await store.upsertTab({ ...existingTab, handoff })
    }
    await store.updatePaneState(pKey, { activeTabId: tabId, splitTabId: null })
    handleSelectConversation(directConvId(effectiveProjectId, route.botId))
  }

  function readFileAsBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result ?? ''))
      reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'))
      reader.readAsDataURL(file)
    })
  }

  async function addFilesToComposer(key: string, files: File[]) {
    const saved: MessageAttachment[] = []
    for (const file of files) {
      if (file.size > 20 * 1024 * 1024) continue
      try {
        const base64 = await readFileAsBase64(file)
        const att = await store.saveAttachment({
          name: file.name || (file.type.startsWith('image/') ? `screenshot-${Date.now()}.png` : `file-${Date.now()}`),
          mimeType: file.type || 'application/octet-stream',
          base64,
        })
        saved.push(att)
      } catch {
        // ignore individual file read errors
      }
    }
    if (saved.length > 0) {
      setPendingAttachments((prev) => ({
        ...prev,
        [key]: [...(prev[key] ?? []), ...saved],
      }))
    }
  }

  async function handlePickComposerAttachments(key: string) {
    const picked = await store.pickAttachments()
    if (picked.length > 0) {
      setPendingAttachments((prev) => ({
        ...prev,
        [key]: [...(prev[key] ?? []), ...picked],
      }))
    }
  }

  function removePendingAttachment(key: string, attachmentId: string) {
    setPendingAttachments((prev) => ({
      ...prev,
      [key]: (prev[key] ?? []).filter((a) => a.id !== attachmentId),
    }))
  }

  function handleComposerPaste(key: string, e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const items = Array.from(e.clipboardData?.items ?? [])
    const files = items
      .filter((it) => it.kind === 'file')
      .map((it) => it.getAsFile())
      .filter((f): f is File => Boolean(f))
    if (files.length > 0) {
      e.preventDefault()
      void addFilesToComposer(key, files)
    }
  }

  function renderPendingAttachments(key: string) {
    const list = pendingAttachments[key]
    if (!list?.length) return null
    return (
      <div className="composer-attachments">
        {list.map((att) => (
          <div className={`composer-attach-item ${att.kind === 'image' ? 'is-image' : ''}`} key={att.id}>
            {att.kind === 'image' && att.previewDataUrl ? (
              <button
                type="button"
                className="composer-attach-img-btn"
                title={`点击查看大图：${att.name}`}
                onClick={() => setComposerLightbox({ src: att.previewDataUrl!, name: att.name })}
              >
                <img src={att.previewDataUrl} alt={att.name} />
              </button>
            ) : (
              <span className="composer-attach-file" title={att.name}>
                <FileText size={13} />
                <span>{att.name}</span>
              </span>
            )}
            <button
              type="button"
              className="composer-attach-remove"
              aria-label={`移除附件 ${att.name}`}
              onClick={() => removePendingAttachment(key, att.id)}
            >
              <X size={11} />
            </button>
          </div>
        ))}
      </div>
    )
  }

  function renderPickedElements(key: string) {
    const elements = pickedElements[key]
    if (!elements?.length) return null
    return (
      <div className="composer-elements" aria-label="待发送网页元素">
        {elements.map((element) => (
          <span className="composer-element-chip" key={element.id} title={`${element.pageUrl}\n${element.selector}`}>
            <MousePointer2 size={12} />
            <span>{element.tagName} · {element.text || element.selector}</span>
            <button type="button" aria-label={`移除网页元素 ${element.tagName}`}
              onClick={() => setPickedElements((items) => ({ ...items, [key]: (items[key] ?? []).filter((item) => item.id !== element.id) }))}>
              <X size={12} />
            </button>
          </span>
        ))}
      </div>
    )
  }

  function matchHostMentionQuery(host: { name: string; host?: string; address?: string }, rawQuery: string): boolean {
    const stripped = rawQuery.replace(/^主机[:：]?/u, '').trim().toLowerCase()
    if (!stripped) return true
    return (
      host.name.toLowerCase().includes(stripped) ||
      (host.host?.toLowerCase().includes(stripped) ?? false) ||
      (host.address?.toLowerCase().includes(stripped) ?? false)
    )
  }

  function attachTargetHost(key: string, hostId: string, isGroup: boolean) {
    setSelectedTargetHosts((prev) => {
      const current = prev[key] ?? []
      if (current.includes(hostId)) return prev
      return { ...prev, [key]: [...current, hostId] }
    })
    setDrafts((ds) => ({
      ...ds,
      [key]: (ds[key] ?? '').replace(/@[^@\s]*$/u, ''),
    }))
    resetInputHistory(key)
    if (isGroup) {
      setMentionOpen(false)
      setMentionIndex(0)
      requestAnimationFrame(() => groupInputRef.current?.focus())
    } else {
      setDirectMentionTabId(null)
      setDirectMentionIndex(0)
      requestAnimationFrame(() => directInputRefs.current[key]?.focus())
    }
  }

  function removeTargetHost(key: string, hostId: string) {
    setSelectedTargetHosts((prev) => {
      const next = (prev[key] ?? []).filter((id) => id !== hostId)
      if (next.length === 0) {
        const copy = { ...prev }
        delete copy[key]
        return copy
      }
      return { ...prev, [key]: next }
    })
  }

  function renderTargetHosts(key: string) {
    const ids = selectedTargetHosts[key]
    if (!ids?.length) return null
    const targetHosts = ids
      .map((id) => hosts.find((h) => h.id === id))
      .filter((h): h is (typeof hosts)[number] => Boolean(h))
    if (!targetHosts.length) return null
    return (
      <div className="composer-target-hosts" aria-label="临时授权目标主机">
        {targetHosts.map((host) => (
          <span
            className="composer-host-chip"
            key={host.id}
            title={`本轮临时授权目标主机：${host.name} (${host.address || host.host || ''})\n发送时生成临时 SSH/SCP 句柄并在本轮结束后自动销毁，点击 × 解除关联`}
          >
            <Server size={12} />
            <span className="composer-host-chip-label">@主机:{host.name}</span>
            {host.host && <span className="composer-host-chip-addr">{host.host}</span>}
            <button
              type="button"
              aria-label={`移除临时授权主机 ${host.name}`}
              onClick={() => removeTargetHost(key, host.id)}
            >
              <X size={12} />
            </button>
          </span>
        ))}
      </div>
    )
  }

  function renderSendQueue(conversationId: string, tabId?: string) {
    const queue = sendQueue.filter((q) => q.hostId === activeHostId &&
      q.input.conversationId === conversationId && q.input.tabId === tabId)
    if (!queue.length) return null
    return (
      <div className="composer-queue" role="region" aria-label="待发送消息">
        <div className="composer-queue-head">
          <ActivitySpinner size={12} />
          <span>待发送 {queue.length} 条 · 当前回复结束后按顺序发送</span>
        </div>
        <div className="composer-queue-list">
          {queue.map((item, index) => (
            <div className="composer-queue-item" key={item.id}>
              <span className="composer-queue-index">{index + 1}</span>
              <span className="composer-queue-text" title={item.error || item.input.text}>
                {item.input.text || '附件消息'}
                {item.input.attachments?.length ? `（${item.input.attachments.length} 个附件）` : ''}
              </span>
              <span className="composer-queue-badge" title={item.error}>
                {item.status === 'error' ? '发送失败' : item.status === 'sending' ? '发送中' : '等待中'}
              </span>
              {item.status !== 'sending' && (
                <span className="composer-queue-item-actions">
                  {item.status === 'error' && (
                    <button className="queue-item-btn is-primary" onClick={() => store.retryQueuedMessage(item.id)}>重试</button>
                  )}
                  <button className="queue-item-btn is-danger" aria-label="移除待发送消息"
                    onClick={() => store.cancelQueuedMessage(item.id)}><X size={12} /></button>
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
    )
  }

  function resetInputHistory(key: string) {
    delete inputHistoryCursorsRef.current[key]
  }

  function handleComposerHistoryKeyDown(
    e: ReactKeyboardEvent<HTMLTextAreaElement>,
    key: string,
    value: string,
    history: string[],
    onApply?: (nextValue: string) => void,
  ): boolean {
    if (
      e.nativeEvent.isComposing ||
      e.shiftKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')
    ) {
      return false
    }
    const target = e.currentTarget
    const result = stepInputHistory({
      direction: e.key === 'ArrowUp' ? 'up' : 'down',
      value,
      selectionStart: target.selectionStart ?? value.length,
      selectionEnd: target.selectionEnd ?? value.length,
      history,
      cursor: inputHistoryCursorsRef.current[key],
    })
    if (!result.handled) return false
    e.preventDefault()
    if (result.nextCursor) {
      inputHistoryCursorsRef.current[key] = result.nextCursor
    } else {
      delete inputHistoryCursorsRef.current[key]
    }
    setDrafts((ds) => ({ ...ds, [key]: result.nextValue }))
    onApply?.(result.nextValue)
    requestAnimationFrame(() => {
      target.setSelectionRange(result.cursorPos, result.cursorPos)
    })
    return true
  }

  async function handleSend(tabId?: string) {
    if (!conversation) return
    const key = tabId ?? conversation.id
    const draft = (drafts[key] ?? '').trim()
    const elements = pickedElements[key] ?? []
    const text = [draft, ...elements.map((element) => formatPickedWebElement(element).replace(/@/g, '@\u200b'))].filter(Boolean).join('\n\n')
    const attachments = pendingAttachments[key] ?? []
    if (!text && attachments.length === 0) return

    if (conversation.kind === 'direct' && directBotId) {
      const targetBot = people[directBotId]
      const targetTab = tabId ? getBotTabs(directBotId).find((t) => t.id === tabId) : undefined
      const effectiveModel = targetTab?.model !== undefined ? targetTab.model : targetBot?.model
      if (!effectiveModel?.trim()) {
        setSendWarning(`请先点击右下角「未选模型」为「${targetBot?.name ?? '当前 Bot'}」选择运行模型后再发送。`)
        return
      }
    } else if (conversation.kind === 'group') {
      const mentionedNames = new Set(Array.from(draft.matchAll(/@([^\s@，。！、]+)/g), (m) => m[1]))
      const targets = conversation.members
        .filter((id) => id !== 'me' && people[id] && mentionedNames.has(people[id].name))
        .map((id) => ({ bot: people[id], config: resolveGroupModel(people[id]) }))
      const invalid = targets.filter(({ config }) => !config.model?.trim() || !availableEngines.includes(config.engine) ||
        (config.engine === 'pi' && Boolean(modelsByEngine.pi?.length) && !modelsByEngine.pi.some((model) => model.id === config.model)))
      if (invalid.length) {
        setSendWarning(`请先检查被 @ Bot 的模型配置：${invalid.map(({ bot }) => bot.name).join('、')}。可在输入框右下角直接调整。`)
        return
      }
      if (targets.length > 0 && contextScope === 'selected') {
        const picked = selectedContextMessageIds[conversation.id] ?? []
        if (picked.length === 0) {
          setSendWarning('请先在上方勾选要带入的聊天记录，或切换其他上下文范围。')
          return
        }
      }
    }

    const targetHostIds = (selectedTargetHosts[key] ?? []).filter((id) => hosts.some((h) => h.id === id))
    const selectedMsgIds =
      conversation.kind === 'group' && contextScope === 'selected'
        ? selectedContextMessageIds[conversation.id]
        : undefined
    setSendWarning('')
    store.enqueueMessage({
      conversationId: conversation.id,
      projectId: effectiveProjectId,
      tabId,
      text,
      scope: conversation.kind === 'group' ? contextScope : undefined,
      selectedMessageIds: selectedMsgIds?.length ? selectedMsgIds : undefined,
      pinnedArtifacts: conversation.kind === 'group' ? pinnedArtifacts[conversation.id] : undefined,
      attachments: attachments.length ? attachments : undefined,
      targetHostIds: targetHostIds.length ? targetHostIds : undefined,
    })
    if (conversation.kind === 'group') {
      setPinnedArtifacts((prev) => ({ ...prev, [conversation.id]: [] }))
      if (contextScope === 'selected') {
        setSelectedContextMessageIds((prev) => ({ ...prev, [conversation.id]: [] }))
        setContextScope('recent1')
      }
    }
    setDrafts((ds) => ({ ...ds, [key]: '' }))
    resetInputHistory(key)
    setPickedElements((items) => ({ ...items, [key]: [] }))
    setPendingAttachments((prev) => ({ ...prev, [key]: [] }))
    setMentionOpen(false)
    setMentionIndex(0)
    if (!tabId) groupInputRef.current?.focus()
  }

  function appendMention(id: string) {
    if (!conversation) return
    setDrafts((ds) => ({
      ...ds,
      [conversation.id]: (ds[conversation.id] ?? '').replace(/@[^@\s]*$/, '') + `@${people[id].name} `,
    }))
    resetInputHistory(conversation.id)
    setMentionOpen(false)
    setMentionIndex(0)
    groupInputRef.current?.focus()
  }

  async function startDirect(botId: string) {
    setDirectOpen(false)
    const tabId = await openNewTab(botId, 'chat', 'primary')
    // Select the newly created session, not the Bot's previously active chat.
    if (tabId) handleSelectConversation(directConvId(effectiveProjectId, botId))
  }

  async function handleCreateGroup() {
    const name = newName.trim()
    if (!name || !newMembers.length) return
    await store.createGroup({
      name,
      logo: newGroupLogo || undefined,
      members: newMembers,
      projectId: effectiveProjectId,
    })
    setCreateOpen(false)
    setNewName('')
    setNewGroupLogo('')
    setNewMembers([])
  }

  async function handleSaveGroupSettings() {
    if (!conversation || !groupDraft?.name.trim() || groupDraft.members.length < 2) return
    await store.updateGroup(conversation.id, groupDraft)
    setGroupSettingsOpen(false)
  }

  function handleDeleteGroup() {
    if (!conversation || conversation.kind !== 'group') return
    const targetId = conversation.id
    const targetName = conversation.name
    setConfirmDialog({
      title: `解散群聊「${targetName}」？`,
      description: '解散后该群的聊天记录与路由快照将被永久清除，无法恢复。',
      confirmLabel: '确认解散',
      onConfirm: async () => {
        await store.deleteGroup(targetId)
        setGroupSettingsOpen(false)
      },
    })
  }

  async function handleCreateBot() {
    const name = newBotName.trim()
    if (!name || newBotNameError) return
    await store.createBot({
      name,
      role: newBotRole.trim() || '自定义 Bot',
      cwd: newBotCwd.trim() || undefined,
      logo: newBotLogo || undefined,
      avatarSeed: newBotSeed,
      accessory: newBotAccessory,
      engine: newBotEngine,
      model: newBotModel.trim(),
      projectId: effectiveProjectId,
    })
    setBotOpen(false)
    setNewBotName('')
    setNewBotRole('')
    setNewBotCwd('')
    setNewBotLogo('')
    setNewBotAccessory('none')
    setNewBotEngine('pi')
    setNewBotModel('')
  }

  function handleDeleteBot() {
    if (!people[activeBotId]) return
    const targetId = activeBotId
    const targetName = people[activeBotId].name
    setConfirmDialog({
      title: `删除 Bot「${targetName}」？`,
      description: '删除后该 Bot 的私聊记录、多开标签、SOUL.md / MEMORY.md 与群成员关系都会一并移除。',
      confirmLabel: '确认删除',
      onConfirm: async () => {
        await store.deleteBot(targetId)
        setShowMembers(false)
      },
    })
  }

  async function syncDirectReplyToGroup(targetGroupId: string, botName: string, message: Message) {
    const cleanBody = message.text.trim().replace(/@/g, '@\u200b')
    if (!cleanBody) return
    await store.sendMessage({
      conversationId: targetGroupId,
      projectId: effectiveProjectId,
      text: `【同步自与 ${botName} 的私聊结论】\n\n${cleanBody}`,
    })
    setSyncedMsgIds((prev) => ({ ...prev, [message.id]: true }))
    window.setTimeout(() => {
      setSyncedMsgIds((prev) => {
        const next = { ...prev }
        delete next[message.id]
        return next
      })
    }, 2500)
  }

  async function retryGroupBot(userMessageId: string, botId: string) {
    const key = `${userMessageId}:${botId}`
    if (retryingGroupBots[key]) return
    setRetryError('')
    setRetryingGroupBots((state) => ({ ...state, [key]: true }))
    try {
      await store.retryGroupBot(userMessageId, botId)
    } catch (err) {
      setRetryError(err instanceof Error ? err.message : String(err))
    } finally {
      setRetryingGroupBots((state) => ({ ...state, [key]: false }))
    }
  }

  function renderDirectPane(botId: string, tab: DirectTab, pane: 'primary' | 'secondary') {
    const bot = people[botId]
    if (!bot) return null
    const convId = directConvId(effectiveProjectId, botId)
    const defaultTid = defaultTabId(botId, effectiveProjectId)
    const tabMessages = messages.filter(
      (m) => m.conversationId === convId && (m.tabId ?? defaultTid) === tab.id,
    )
    const tabQueuedTexts = sendQueue
      .filter(
        (item) =>
          item.hostId === activeHost.id &&
          item.input.conversationId === convId &&
          (item.input.tabId ?? defaultTabId(botId, effectiveProjectId)) === tab.id,
      )
      .map((item) => item.input.text)
    const tabInputHistory = collectChatInputHistory(tabMessages, tabQueuedTexts)
    const tabDraft = drafts[tab.id] ?? ''
    const memoryMentionQuery = tabDraft.match(/(?:^|[\s，,])@([^\s@]*)$/u)?.[1]
    const memoryOptions = [
      { name: '个人记忆', detail: bot.name },
      ...(activeProject?.kind === 'project' && (!bot.id.startsWith('ga-') || activeProject.id === bot.ownerProjectId)
        ? [{ name: '项目记忆', detail: activeProject.name }] : []),
    ].filter((option) => directMentionTabId === tab.id && memoryMentionQuery !== undefined && option.name.includes(memoryMentionQuery))
    const tabSelectedHostIds = selectedTargetHosts[tab.id] ?? []
    const directHostOptions = directMentionTabId === tab.id && memoryMentionQuery !== undefined
      ? hosts.filter(
          (h) =>
            h.kind === 'remote' &&
            h.id !== projectExecHost.id &&
            !tabSelectedHostIds.includes(h.id) &&
            matchHostMentionQuery(h, memoryMentionQuery),
        )
      : []
    const directMentionItems: Array<
      | { kind: 'memory'; name: string; detail: string }
      | { kind: 'host'; host: (typeof hosts)[number] }
    > = [
      ...memoryOptions.map((option) => ({ kind: 'memory' as const, name: option.name, detail: option.detail })),
      ...directHostOptions.map((host) => ({ kind: 'host' as const, host })),
    ]
    const insertMemoryMention = (name: string) => {
      const next = tabDraft.replace(/@[^@\s]*$/u, `@${name} `)
      setDrafts((ds) => ({ ...ds, [tab.id]: next }))
      resetInputHistory(tab.id)
      setDirectMentionTabId(null)
      setDirectMentionIndex(0)
      requestAnimationFrame(() => {
        const input = directInputRefs.current[tab.id]
        input?.focus()
        input?.setSelectionRange(next.length, next.length)
      })
    }
    const selectDirectMention = (item: (typeof directMentionItems)[number]) => {
      if (item.kind === 'memory') {
        insertMemoryMention(item.name)
      } else {
        attachTargetHost(tab.id, item.host.id, false)
      }
    }
    const { cwd: effectiveCwd } = resolveBotWorkingDir({
      tabCwd: tab.cwd,
      botCwd: bot.cwd,
      projectRootPath: activeProject?.rootPath,
    })
    const activeTabStream = Object.entries(activeStreams).find(([, s]) => s.tabId === tab.id)
    const tabSessionKey = activeTabStream?.[0] ?? `${activeHost.id}:${effectiveProjectId}:${tab.id}`
    const isTabStreaming = Boolean(activeTabStream) || tabMessages.some((m) => m.streaming)
    const tabEngine = tab.engine ?? bot.engine ?? 'pi'
    const tabModel = tab.model !== undefined ? tab.model : (bot.model ?? '')
    const tabThinkingLevel = tab.thinkingLevel !== undefined ? tab.thinkingLevel : (bot.thinkingLevel ?? '')

    return (
      <div
        key={`${pane}-${tab.id}`}
        className={`chat-pane ${isSplit && focusedPane === pane ? 'pane-focused' : ''}`}
        onMouseDown={() => {
          if (isSplit) setFocusedPane(pane)
        }}
      >
        {isSplit && (
          <div className="pane-header">
            <span className="pane-title">
              {tab.kind === 'terminal' ? <TerminalSquare size={13} /> : <MessageCircle size={13} />}
              {tab.title}
            </span>
            {pane === 'secondary' && (
              <button
                type="button"
                className="pane-close"
                title="关闭分屏"
                aria-label="关闭分屏"
                onClick={(e) => {
                  e.stopPropagation()
                  void toggleSplit(botId)
                }}
              >
                <X size={13} />
              </button>
            )}
          </div>
        )}
        {tab.kind === 'terminal' ? (
          <TerminalView
            host={activeHost}
            botId={botId}
            botName={bot.name}
            tabId={tab.id}
            tabTitle={tab.title}
            engineLabel={engineNames[bot.engine ?? 'pi'] ?? (bot.engine ?? 'pi')}
            cwd={effectiveCwd}
            branch={tab.branch}
          />
        ) : (
          <>
            <div
              className="messages"
              ref={(el) => {
                directScrollRefs.current[tab.id] = el
              }}
              onScroll={(e) => {
                const el = e.currentTarget
                if (el.scrollTop > 80) return
                const bucket = messageBucketKey(conversation.id, tab.id)
                const firstMsg = tabMessages[0]
                if (!firstMsg || !hasMoreMessages[bucket] || loadingOlderMessages[bucket]) return
                void handleLoadOlderForContainer(el, {
                  conversationId: conversation.id,
                  tabId: tab.id,
                  defaultTabId: defaultTid,
                  beforeMessageId: firstMsg.id,
                })
              }}
            >
              <div className="timeline">
                <div className="date-divider">
                  <span>{tab.title}</span>
                </div>
                {(() => {
                  const bucket = messageBucketKey(conversation.id, tab.id)
                  const firstMsg = tabMessages[0]
                  if (!firstMsg || !hasMoreMessages[bucket]) return null
                  const isLoading = Boolean(loadingOlderMessages[bucket])
                  return (
                    <div className="load-older-bar">
                      <button
                        type="button"
                        className="load-older-btn"
                        disabled={isLoading}
                        onClick={() =>
                          void handleLoadOlderForContainer(directScrollRefs.current[tab.id] ?? null, {
                            conversationId: conversation.id,
                            tabId: tab.id,
                            defaultTabId: defaultTid,
                            beforeMessageId: firstMsg.id,
                          })
                        }
                      >
                        <History size={12} />
                        {isLoading ? '加载更早消息中…' : '加载更早消息'}
                      </button>
                    </div>
                  )
                })()}
                {tab.handoff && (
                  <div className="handoff-card">
                    <div className="handoff-head">
                      <div className="handoff-title">
                        <Users size={14} />
                        <strong>群聊上下文接续 · {tab.handoff.sourceGroupName}</strong>
                        <span className="handoff-badge">
                          {formatContextScopeLabel(tab.handoff.scope)} · {tab.handoff.items.length} 条
                          {tab.handoff.artifacts?.length ? ` · ${tab.handoff.artifacts.length} 个产物` : ''}
                          {tab.handoff.replyText ? ' · 含本次回复' : ''}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => handleSelectConversation(tab.handoff!.sourceGroupId)}
                      >
                        返回群聊
                      </button>
                    </div>
                    <div className="handoff-trigger">
                      <span>触发指令（{tab.handoff.triggerTime}）：</span>
                      {tab.handoff.triggerText}
                    </div>
                    {tab.handoff.replyText && (
                      <div className="handoff-reply">
                        <span>本次群聊回复{tab.handoff.replyTime ? `（${tab.handoff.replyTime}）` : ''}：</span>
                        <div className="handoff-reply-body">{tab.handoff.replyText}</div>
                      </div>
                    )}
                    {tab.handoff.artifacts && tab.handoff.artifacts.length > 0 && (
                      <div className="handoff-artifacts">
                        {tab.handoff.artifacts.map((art) => (
                          <div className="handoff-artifact-chip" key={art.id}>
                            {art.kind === 'commit' || art.kind === 'worktree' ? (
                              <GitCommitHorizontal size={12} />
                            ) : (
                              <FileText size={12} />
                            )}
                            <strong>{art.title}</strong>
                            <code>{art.ref}</code>
                            <span>{art.access === 'read-only' ? '只读' : '拉分支'}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {tab.handoff.items.length > 0 && (
                      <div className="handoff-items">
                        {tab.handoff.items.map((item, idx) => (
                          <div className="handoff-item" key={idx}>
                            <strong>{item.senderName}</strong>
                            <small>{item.time}</small>
                            <span>{item.text}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {tabMessages.map((m) => {
                  const projectGroups = projectConversations.filter((c) => c.kind === 'group')
                  const defaultTargetGroup =
                    (tab.handoff?.sourceGroupId
                      ? projectGroups.find((g) => g.id === tab.handoff?.sourceGroupId)
                      : undefined) ?? projectGroups[0]
                  const canSyncToGroup =
                    m.sender !== 'me' && !m.streaming && Boolean(m.text.trim()) && projectGroups.length > 0
                  const isSynced = Boolean(syncedMsgIds[m.id])

                  return (
                    <div className={`message-row ${m.sender === 'me' ? 'mine' : ''}`} key={m.id}>
                      <Avatar id={m.sender} size="small" />
                      <div className="message-content">
                        <div className="message-meta">
                          <strong>{people[m.sender]?.name ?? '已移除的 Bot'}</strong>
                          <span>{m.time}</span>
                          {canSyncToGroup &&
                            (projectGroups.length === 1 && defaultTargetGroup ? (
                              <button
                                type="button"
                                className={`sync-group-btn ${isSynced ? 'is-synced' : ''}`}
                                onClick={() => void syncDirectReplyToGroup(defaultTargetGroup.id, bot.name, m)}
                              >
                                {isSynced ? (
                                  <>
                                    <Check size={11} /> 已同步到「{defaultTargetGroup.name}」
                                  </>
                                ) : (
                                  <>
                                    同步到「{defaultTargetGroup.name}」 <ArrowRight size={11} />
                                  </>
                                )}
                              </button>
                            ) : (
                              <DropdownMenu.Root>
                                <DropdownMenu.Trigger asChild>
                                  <button type="button" className={`sync-group-btn ${isSynced ? 'is-synced' : ''}`}>
                                    {isSynced ? (
                                      <>
                                        <Check size={11} /> 已同步到群聊
                                      </>
                                    ) : (
                                      <>
                                        同步到群聊 <ChevronDown size={11} />
                                      </>
                                    )}
                                  </button>
                                </DropdownMenu.Trigger>
                                <DropdownMenu.Portal>
                                  <DropdownMenu.Content className="popup" sideOffset={4} align="start">
                                    {projectGroups.map((g) => (
                                      <DropdownMenu.Item
                                        key={g.id}
                                        className="popup-item"
                                        onSelect={() => void syncDirectReplyToGroup(g.id, bot.name, m)}
                                      >
                                        <Users size={14} /> {g.name}
                                      </DropdownMenu.Item>
                                    ))}
                                  </DropdownMenu.Content>
                                </DropdownMenu.Portal>
                              </DropdownMenu.Root>
                            ))}
                        </div>
                        <MessageBubble
                          message={m}
                          people={people}
                          onOpenUrl={openUrlInPreview}
                          projectId={tab.projectId ?? effectiveProjectId}
                          onOpenFile={handleOpenBubbleFile}
                        />
                        <MessageToolTrace
                          message={m}
                          expandedToolIds={expandedToolIds}
                          onToggleTool={handleToggleTool}
                        />
                        <MessageExtras
                          message={m}
                          conversation={conversation}
                          expandedToolIds={expandedToolIds}
                          expandedArtifactIds={expandedArtifactIds}
                          pinnedArtifacts={emptyArtifacts}
                          onToggleTool={handleToggleTool}
                          onToggleArtifact={handleToggleArtifact}
                          onPinArtifact={handleNoopPinArtifact}
                          onUnpinArtifact={handleNoopUnpinArtifact}
                          onResolveApproval={handleResolveApproval}
                        />
                      </div>
                    </div>
                  )
                })}
                {!tabMessages.length && !tab.handoff && (
                  <div className="empty-chat">
                    <MessageCircle size={24} />
                    <p>在「{tab.title}」中开始新聊天</p>
                  </div>
                )}
              </div>
            </div>
            <div className="composer-area">
              {sendWarning && (
                <div className="composer-warning" role="alert">
                  <span>{sendWarning}</span>
                  <button type="button" aria-label="关闭提示" onClick={() => setSendWarning('')}>
                    <X size={13} />
                  </button>
                </div>
              )}
              <ComposerStatusBar
                execHostId={projectExecHost.id}
                hostReady={projectExecHost.kind === 'local' || projectExecHost.status === 'connected'}
                cwd={effectiveCwd}
                engine={tabEngine}
                model={tabModel}
                compact={isSplit}
                onBranchChanged={async (nextBranch) => {
                  if (tab.branch || tab.cwd) {
                    await store.upsertTab({ ...tab, branch: nextBranch })
                  }
                }}
                onSelectWorktree={async (worktreePath, branch) => {
                  await store.upsertTab({ ...tab, cwd: worktreePath, branch })
                }}
                onOpenWorktreeInNewTab={async (worktreePath, branch) => {
                  await openNewTab(directBotId, 'chat', undefined, {
                    title: branch,
                    cwd: worktreePath,
                    branch,
                  })
                }}
              />
              <div
                className={`composer ${dragOverKey === tab.id ? 'is-drag-over' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault()
                  if (dragOverKey !== tab.id) setDragOverKey(tab.id)
                }}
                onDragLeave={() => setDragOverKey((k) => (k === tab.id ? null : k))}
                onDrop={(e) => {
                  e.preventDefault()
                  setDragOverKey(null)
                  const files = Array.from(e.dataTransfer?.files ?? [])
                  if (files.length > 0) void addFilesToComposer(tab.id, files)
                }}
              >
                {renderSendQueue(convId, tab.id)}
                {renderPendingAttachments(tab.id)}
                {renderPickedElements(tab.id)}
                {renderTargetHosts(tab.id)}
                <textarea
                  ref={(el) => { directInputRefs.current[tab.id] = el }}
                  aria-label={`在 ${tab.title} 输入消息`}
                  rows={2}
                  value={tabDraft}
                  onChange={(e) => {
                    const value = e.target.value
                    resetInputHistory(tab.id)
                    setDrafts((ds) => ({ ...ds, [tab.id]: value }))
                    setDirectMentionTabId(/(?:^|[\s，,])@[^\s@]*$/u.test(value) ? tab.id : null)
                    setDirectMentionIndex(0)
                  }}
                  onBlur={() => {
                    setDirectMentionTabId(null)
                    setDirectMentionIndex(0)
                  }}
                  onPaste={(e) => handleComposerPaste(tab.id, e)}
                  onKeyDown={(e) => {
                    if (directMentionItems.length > 0 && !e.nativeEvent.isComposing) {
                      if (e.key === 'ArrowDown') {
                        e.preventDefault()
                        setDirectMentionIndex((i) => (i + 1) % directMentionItems.length)
                        return
                      }
                      if (e.key === 'ArrowUp') {
                        e.preventDefault()
                        setDirectMentionIndex((i) => (i - 1 + directMentionItems.length) % directMentionItems.length)
                        return
                      }
                      if (!e.shiftKey && (e.key === 'Enter' || e.key === 'Tab')) {
                        e.preventDefault()
                        selectDirectMention(directMentionItems[Math.min(directMentionIndex, directMentionItems.length - 1)])
                        return
                      }
                    }
                    if (directMentionItems.length === 0 && handleComposerHistoryKeyDown(e, tab.id, tabDraft, tabInputHistory, () => {
                      setDirectMentionTabId(null)
                      setDirectMentionIndex(0)
                    })) {
                      return
                    }
                    if (e.key === 'Escape') {
                      setDirectMentionTabId(null)
                      setDirectMentionIndex(0)
                      return
                    }
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      void handleSend(tab.id)
                    }
                  }}
                  placeholder={`在「${tab.title}」发送消息给${bot.name}...（输入 @ 可关联主机或记忆）`}
                />
                {directMentionItems.length > 0 && (
                  <div className="mention-menu" role="listbox" aria-label="快捷提及">
                    {memoryOptions.length > 0 && (
                      <>
                        <div className="mention-title">记忆目标</div>
                        {memoryOptions.map((option, index) => {
                          const active = index === Math.min(directMentionIndex, directMentionItems.length - 1)
                          return (
                            <button
                              key={`mem:${option.name}`}
                              type="button"
                              role="option"
                              aria-selected={active}
                              className={active ? 'mention-active' : ''}
                              onMouseEnter={() => setDirectMentionIndex(index)}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => insertMemoryMention(option.name)}
                            >
                              <BookOpen size={15} />
                              <span>{option.name}</span>
                              <span className="mention-role">{option.detail}</span>
                            </button>
                          )
                        })}
                      </>
                    )}
                    {directHostOptions.length > 0 && (
                      <>
                        <div className="mention-title">临时授权主机</div>
                        {directHostOptions.map((host, hIndex) => {
                          const flatIndex = memoryOptions.length + hIndex
                          const active = flatIndex === Math.min(directMentionIndex, directMentionItems.length - 1)
                          return (
                            <button
                              key={`host:${host.id}`}
                              type="button"
                              role="option"
                              aria-selected={active}
                              className={active ? 'mention-active' : ''}
                              onMouseEnter={() => setDirectMentionIndex(flatIndex)}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => attachTargetHost(tab.id, host.id, false)}
                            >
                              <Server size={15} />
                              <span>@主机:{host.name}</span>
                              <span className="mention-role">{host.address || host.host || ''}</span>
                            </button>
                          )
                        })}
                      </>
                    )}
                  </div>
                )}
                <div className="composer-bottom">
                  <div className="composer-left-tools">
                    <button
                      type="button"
                      className="composer-attach-btn"
                      title="添加照片或文件"
                      aria-label="添加照片或文件"
                      onClick={() => void handlePickComposerAttachments(tab.id)}
                    >
                      <Paperclip size={15} />
                    </button>
                    <span className="composer-hint">Enter 发送 · Shift + Enter 换行</span>
                  </div>
                  <div className="composer-actions">
                    <Popover.Root key={`${botId}-${tab.id}`}>
                      <Popover.Trigger asChild>
                        <button
                          type="button"
                          className={`composer-model ${!tabModel.trim() ? 'is-unset' : ''}`}
                          title={`${engineNames[tabEngine] ?? tabEngine} · 切换当前聊天的适配器与模型`}
                          aria-label="选择适配器和模型"
                        >
                          <EngineIcon engine={tabEngine} />
                          <span>
                            {displayModel(tabEngine, tabModel, modelsByEngine[tabEngine])}
                          </span>
                          <ChevronDown size={14} />
                        </button>
                      </Popover.Trigger>
                      <Popover.Portal>
                        <Popover.Content className="model-popover" align="end" side="top" sideOffset={10}>
                          <ModelFields
                            key={`${effectiveProjectId}:${activeProject?.hostId ?? 'local'}`}
                            prefix={`composer-${tab.id}`}
                            engine={tabEngine}
                            model={tabModel}
                            thinkingLevel={tabThinkingLevel}
                            availableEngines={availableEngines}
                            dynamicModels={modelsByEngine[tabEngine]}
                            onEngine={(engine) => {
                              const latestTab = useWorkspaceStore.getState().directTabs.find((t) => t.id === tab.id) ?? tab
                              void store.upsertTab({ ...latestTab, engine, model: '', thinkingLevel: '' })
                              void store.updateBot(botId, { engine, model: '', thinkingLevel: '' })
                              void store.refreshModels(engine)
                            }}
                            onModel={(model) => {
                              setSendWarning('')
                              const latestTab = useWorkspaceStore.getState().directTabs.find((t) => t.id === tab.id) ?? tab
                              const latestEngine = latestTab.engine ?? tabEngine
                              const latestThinkingLevel = latestTab.thinkingLevel ?? tabThinkingLevel
                              void store.upsertTab({ ...latestTab, engine: latestEngine, model, thinkingLevel: latestThinkingLevel })
                              void store.updateBot(botId, { engine: latestEngine, model, thinkingLevel: latestThinkingLevel })
                            }}
                            onThinkingLevel={(thinkingLevel) => {
                              const latestTab = useWorkspaceStore.getState().directTabs.find((t) => t.id === tab.id) ?? tab
                              const latestEngine = latestTab.engine ?? tabEngine
                              const latestModel = latestTab.model !== undefined ? latestTab.model : tabModel
                              void store.upsertTab({ ...latestTab, engine: latestEngine, model: latestModel, thinkingLevel })
                              void store.updateBot(botId, { engine: latestEngine, model: latestModel, thinkingLevel })
                            }}
                            onRefreshModels={async (eng) => {
                              await store.refreshAvailableEngines()
                              await store.refreshModels(eng)
                            }}
                          />
                        </Popover.Content>
                      </Popover.Portal>
                    </Popover.Root>
                    <ThinkingLevelPicker
                      engine={tabEngine}
                      model={tabModel}
                      thinkingLevel={tabThinkingLevel}
                      dynamicModels={modelsByEngine[tabEngine]}
                      onChange={(thinkingLevel) => {
                        void store.upsertTab({ ...tab, engine: tabEngine, model: tabModel, thinkingLevel })
                        void store.updateBot(botId, { engine: tabEngine, model: tabModel, thinkingLevel })
                      }}
                    />
                    {isTabStreaming && (
                      <button
                        type="button"
                        className="stop-btn"
                        onClick={() => void store.abortStream(tabSessionKey)}
                        title="停止生成 (Esc)"
                      >
                        <Square size={13} />
                        <span>停止</span>
                      </button>
                    )}
                    <button
                      className={`send-btn ${isTabStreaming ? 'is-queue' : ''}`}
                      onClick={() => void handleSend(tab.id)}
                      disabled={!tabDraft.trim() && !(pendingAttachments[tab.id]?.length) && !(pickedElements[tab.id]?.length)}
                      title={isTabStreaming ? '加入队列，当前回复结束后自动发送' : '发送消息'}
                    >
                      <Send size={17} />
                      <span>{isTabStreaming ? '入队' : '发送'}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    )
  }

  return (
    <PeopleContext.Provider value={people}>
      <div className="app-shell">
        {renderTitlebar(activeProject?.name)}
        <div className="app">
        <aside className="rail">
          {projects
            .filter((p) => p.kind === 'general')
            .map((p) => {
              const isStreaming = streamingProjectIds.has(p.id)
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`rail-project-btn has-logo is-general ${activeProject?.id === p.id ? 'active' : ''} ${isStreaming ? 'is-streaming' : ''}`}
                  title={`${p.name}（新建项目时可复制的基础 Bot 模板）`}
                  aria-label={p.name}
                  onClick={() => void store.switchProject(p.id)}
                >
                  <img src="./bot-library.svg" alt="" draggable={false} />
                  {isStreaming && <span className="rail-project-stream-dot" aria-hidden="true" />}
                </button>
              )
            })}
          <div className="rail-divider" />
          <ProjectRailList
            projects={projects.filter((p) => p.kind === 'project')}
            activeProjectId={activeProject?.id}
            streamingProjectIds={streamingProjectIds}
            onSelectProject={(projectId) => void store.switchProject(projectId)}
            onReorderProjects={(projectIds) => void store.reorderProjects(projectIds)}
            onCreateProject={() => setCreateProjectOpen(true)}
          />
          <div className="rail-spacer" />
          <button
            type="button"
            className="rail-button"
            title="远程主机"
            aria-label="远程主机"
            onClick={() => setHostsOpen(true)}
          >
            <Server size={19} />
          </button>
          <button
            type="button"
            className="rail-button"
            title="适配器设置"
            aria-label="适配器设置"
            onClick={() => setRelayOpen(true)}
          >
            <Plug size={19} />
          </button>
          <button
            className="rail-button"
            title={theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
            aria-label="切换浅色或深色主题"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          >
            {theme === 'dark' ? <Sun size={19} /> : <Moon size={19} />}
          </button>
          <button
            className="rail-button"
            title={appVersion ? `应用设置 · v${appVersion}` : '应用设置'}
            aria-label="应用设置"
            onClick={() => {
              setProfileTab('identity')
              setDataDirDraft(dataDir)
              setProxyEnabled(proxy.enabled)
              setProxyUrlDraft(proxy.url)
              setProxyNoProxyDraft(proxy.noProxy || 'localhost,127.0.0.1,::1')
              setProxyNotice('')
              setStorageNotice('')
              setStorageError('')
              setProfileOpen(true)
            }}
          >
            <Settings2 size={19} />
          </button>
        </aside>

        <aside className="sidebar">
          <div className="sidebar-top">
            <div className="section-title">
              <div className="project-header-meta">
                <span className="app-name">{activeProject?.name ?? 'Bot Chat'}</span>
                <span
                  className="app-caption project-path-caption"
                  title={(() => {
                    if (activeProject?.kind === 'general') return 'Bot 库'
                    const pHost = hosts.find((h) => h.id === (activeProject?.hostId ?? 'local'))
                    if (pHost?.kind === 'remote') {
                      return `${pHost.name} (${pHost.address}) · ${activeProject?.rootPath || '~'}`
                    }
                    return activeProject?.rootPath || '未绑定项目目录'
                  })()}
                >
                  {(() => {
                    if (activeProject?.kind === 'general') return 'Bot 库'
                    const pHost = hosts.find((h) => h.id === (activeProject?.hostId ?? 'local'))
                    if (pHost?.kind === 'remote') {
                      return (
                        <span className="project-remote-caption">
                          <span className={`host-live-dot ${pHost.status}`} />
                          {pHost.name}:{activeProject?.rootPath || '~'}
                        </span>
                      )
                    }
                    return activeProject?.rootPath || '未绑定项目目录'
                  })()}
                </span>
              </div>
              <div className="sidebar-top-actions">
                {activeProject?.kind === 'project' && (
                  <button
                    type="button"
                    className="icon-btn"
                    title="项目设置、从模板复制 Bot 与项目共享记忆"
                    aria-label="项目设置"
                    onClick={() => setProjectSettingsOpen(true)}
                  >
                    <Settings2 size={17} />
                  </button>
                )}
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger asChild>
                    <button className="icon-btn" title="新建聊天或 Bot" aria-label="新建聊天">
                      <Plus size={19} />
                    </button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content className="popup" sideOffset={6} align="end">
                      <DropdownMenu.Item
                        className="popup-item"
                        onSelect={() => {
                          setNewMembers([])
                          setCreateOpen(true)
                        }}
                      >
                        <Users size={16} /> 新建群聊
                      </DropdownMenu.Item>
                      {activeProject?.kind === 'project' && (
                        <DropdownMenu.Item className="popup-item" onSelect={() => setProjectSettingsOpen(true)}>
                          <Copy size={16} /> 从模板复制 Bot
                        </DropdownMenu.Item>
                      )}
                      <DropdownMenu.Separator className="popup-separator" />
                      <DropdownMenu.Item
                        className="popup-item"
                        onSelect={() => {
                          setBotOpen(true)
                        }}
                      >
                        <Bot size={16} /> {activeProject?.kind === 'general' ? '创建 Bot' : '创建 Bot'}
                      </DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              </div>
            </div>
            {activeProject?.kind === 'project' && (
              <button
                type="button"
                className="project-memory-pill"
                onClick={() => setProjectMemoryOpen(true)}
              >
                <FileText size={13} />
                <span>项目共享记忆 · MEMORY.md</span>
                <small>查看</small>
              </button>
            )}
            <div className="search">
              <Search size={17} />
              <input
                aria-label="搜索聊天"
                placeholder={`在「${activeProject?.name ?? '项目'}」内搜索`}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <button title="清除搜索" onClick={() => setQuery('')}>
                  <X size={14} />
                </button>
              )}
            </div>
          </div>

          <div className="conversation-list">
            {filtered.some((c) => c.kind === 'group') && (
              <>
                <div className="list-heading">
                  项目群聊 <span>{filtered.filter((c) => c.kind === 'group').length}</span>
                </div>
                {filtered
                  .filter((c) => c.kind === 'group')
                  .map((c) => {
                    const summary = lastMessageSummaryByConv.get(c.id)
                    return (
                      <ConversationItem
                        key={c.id}
                        c={c}
                        active={conversation?.id === c.id}
                        streaming={streamingConvIds.has(c.id)}
                        onClick={() => handleSelectConversation(c.id)}
                        last={summary?.preview}
                        lastTime={summary?.time}
                      />
                    )
                  })}
              </>
            )}
            <div className={`list-heading ${filtered.some((c) => c.kind === 'group') ? 'space-top' : ''}`}>
              {activeProject?.kind === 'general' ? 'Bot 库' : '项目 Bot 团队'}{' '}
              <span>{filtered.filter((c) => c.kind === 'direct').length}</span>
            </div>
            {filtered
              .filter((c) => c.kind === 'direct')
              .map((c) => {
                const summary = lastMessageSummaryByConv.get(c.id)
                return (
                  <ConversationItem
                    key={c.id}
                    c={c}
                    active={conversation?.id === c.id}
                    streaming={streamingConvIds.has(c.id)}
                    onClick={() => handleSelectConversation(c.id)}
                    last={summary?.preview}
                    lastTime={summary?.time}
                  />
                )
              })}
            {!filtered.length && <p className="empty-search">当前空间没有匹配的聊天</p>}
          </div>
        </aside>

        <main className="chat">
          {conversation ? (
            <>
              <header className="chat-header">
                <div className="header-avatar">
                  {conversation.kind === 'group' ? (
                    <GroupAvatar group={conversation} />
                  ) : (
                    <Avatar id={conversation.members[1]} />
                  )}
                </div>
                <div className="header-details">
                  <h1>{conversation.name}</h1>
                  <span>
                    {conversation.kind === 'group' ? (
                      conversation.subtitle
                    ) : (
                      (() => {
                        const headerTab = isSplit && focusedPane === 'secondary' ? secondaryTab : primaryTab
                        const headerBot = people[conversation.members[1]]
                        const headerEngine = headerTab?.engine ?? headerBot?.engine ?? 'pi'
                        const headerModel = headerTab?.model !== undefined ? headerTab.model : headerBot?.model
                        return (
                          <>
                            {displayModel(headerEngine, headerModel, modelsByEngine[headerEngine])} · {currentBotTabs.length} 个聊天
                            {activeHost.status !== 'connected' ? ' · 主机未连接' : ''}
                          </>
                        )
                      })()
                    )}
                  </span>
                </div>
                <div className="header-actions">
                  <button
                    type="button"
                    className={browserState.open ? 'icon-btn selected-tool' : 'icon-btn'}
                    title={browserState.open ? '收起内置浏览器预览' : '打开内置浏览器预览'}
                    aria-label={browserState.open ? '收起内置浏览器预览' : '打开内置浏览器预览'}
                    aria-pressed={browserState.open}
                    onClick={toggleBrowserPane}
                  >
                    <Globe size={18} />
                  </button>
                  {conversation.kind === 'direct' && directBotId ? (
                    <button
                      className={showMembers ? 'icon-btn selected-tool' : 'icon-btn'}
                      title="Bot 详情"
                      aria-label="Bot 详情"
                      onClick={() =>
                        setShowMembers((x) => {
                          const next = !x
                          if (next) setBrowserState((b) => (b.open ? { ...b, open: false } : b))
                          return next
                        })
                      }
                    >
                      <Settings2 size={19} />
                    </button>
                  ) : (
                    <>
                      <button
                        className={showMembers ? 'icon-btn selected-tool' : 'icon-btn'}
                        title="群成员与详情"
                        aria-label="群成员与详情"
                        onClick={() =>
                          setShowMembers((x) => {
                            const next = !x
                            if (next) setBrowserState((b) => (b.open ? { ...b, open: false } : b))
                            return next
                          })
                        }
                      >
                        <Users size={19} />
                      </button>
                      <button
                        className="icon-btn"
                        title="群设置"
                        aria-label="群设置"
                        onClick={() => {
                          setGroupDraft({
                            name: conversation.name,
                            logo: conversation.logo ?? '',
                            members: [...conversation.members],
                          })
                          setLogoError('')
                          setGroupSettingsOpen(true)
                        }}
                      >
                        <Settings2 size={19} />
                      </button>
                    </>
                  )}
                  <input
                    ref={groupLogoInputRef}
                    className="visually-hidden"
                    aria-label="上传群 Logo"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(e) => {
                      readLogo(e.target.files?.[0], (logo) => setGroupDraft((d) => (d ? { ...d, logo } : d)))
                      e.target.value = ''
                    }}
                  />
                </div>
              </header>

              {conversation.kind === 'direct' && directBotId && (
                <div className="direct-tabbar" role="tablist" aria-label="Bot 聊天标签页">
                  <div className="direct-tabs">
                    {currentBotTabs.map((tab) => {
                      const isPrimary = primaryTab?.id === tab.id
                      const isSecondary = secondaryTab?.id === tab.id
                      const isCurrentFocused =
                        (isPrimary && (!isSplit || focusedPane === 'primary')) ||
                        (isSecondary && focusedPane === 'secondary')
                      const isTabBusy = streamingTabIds.has(tab.id)
                      return (
                        <div
                          key={tab.id}
                          role="tab"
                          aria-selected={isPrimary || isSecondary}
                          className={`direct-tab ${isCurrentFocused ? 'tab-active' : isPrimary || isSecondary ? 'tab-visible' : ''} ${isTabBusy ? 'is-streaming' : ''}`}
                          onClick={() => {
                            setSessionHistoryOpen(false)
                            void selectTab(directBotId, tab.id)
                          }}
                          onDoubleClick={() => {
                            setEditingTabId(tab.id)
                            setEditingTabTitle(tab.title)
                          }}
                          title="双击重命名聊天"
                        >
                          {isTabBusy ? (
                            <ActivityWave size={11} className="tab-stream-wave" />
                          ) : tab.kind === 'terminal' ? (
                            <TerminalSquare size={13} />
                          ) : (
                            <MessageCircle size={13} />
                          )}
                          {editingTabId === tab.id ? (
                            <input
                              className="tab-rename-input"
                              autoFocus
                              value={editingTabTitle}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => setEditingTabTitle(e.target.value)}
                              onBlur={() => void commitRenameTab()}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void commitRenameTab()
                                else if (e.key === 'Escape') setEditingTabId(null)
                              }}
                            />
                          ) : (
                            <span className="direct-tab-title">{tab.title}</span>
                          )}
                          {isSplit && (isPrimary || isSecondary) && (
                            <span className="pane-badge">{isPrimary ? '左' : '右'}</span>
                          )}
                          {currentBotTabs.length > 1 && (
                            <button
                              type="button"
                              className="direct-tab-close"
                              title="关闭标签页（聊天保留在历史中）"
                              aria-label={`关闭标签页 ${tab.title}`}
                              onClick={(e) => {
                                e.stopPropagation()
                                void handleCloseTab(directBotId, tab.id)
                              }}
                            >
                              <X size={12} />
                            </button>
                          )}
                        </div>
                      )
                    })}
                  </div>
                  <div className="direct-tab-actions">
                    <button
                      type="button"
                      className={`tab-history-btn ${sessionHistoryOpen ? 'active' : ''}`}
                      title="查看与搜索历史聊天"
                      aria-label="历史聊天"
                      aria-pressed={sessionHistoryOpen}
                      onClick={() => setSessionHistoryOpen((v) => !v)}
                    >
                      <History size={13} />
                      <span>历史</span>
                    </button>
                    {currentBotTabs.length > 1 && (
                      <button
                        type="button"
                        className={isSplit ? 'icon-btn selected-tool' : 'icon-btn'}
                        title={isSplit ? '关闭分屏' : '分屏并排查看'}
                        aria-label={isSplit ? '关闭分屏' : '分屏并排查看'}
                        aria-pressed={isSplit}
                        onClick={() => void toggleSplit(directBotId)}
                      >
                        <Columns2 size={15} />
                      </button>
                    )}
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger asChild>
                        <button type="button" className="tab-add-btn" title="新建 AI 聊天或 CLI 终端" aria-label="新建聊天">
                          <Plus size={14} />
                          <span>新聊天</span>
                          <ChevronDown size={12} />
                        </button>
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.Content className="popup tab-add-popup" sideOffset={6} align="end">
                          <DropdownMenu.Item
                            className="popup-item popup-item-stack"
                            onSelect={() => void openNewTab(directBotId, 'chat')}
                          >
                            <MessageCircle size={15} />
                            <span>
                              <strong>AI 聊天</strong>
                              <small>结构化聊天 · 独立上下文</small>
                            </span>
                          </DropdownMenu.Item>
                          <DropdownMenu.Item
                            className="popup-item popup-item-stack"
                            onSelect={() => void openNewTab(directBotId, 'terminal')}
                          >
                            <TerminalSquare size={15} />
                            <span>
                              <strong>CLI</strong>
                              <small>打开交互式 CLI 终端</small>
                            </span>
                          </DropdownMenu.Item>
                        </DropdownMenu.Content>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Root>
                  </div>
                </div>
              )}

              <div className="chat-body">
                {conversation.kind === 'direct' && directBotId && sessionHistoryOpen ? (
                  <SessionHistoryView
                    projectId={effectiveProjectId}
                    botId={directBotId}
                    botName={people[directBotId]?.name ?? 'Bot'}
                    projectName={activeProject?.kind === 'project' ? activeProject.name : undefined}
                    activeTabId={primaryTab?.id}
                    splitTabId={secondaryTab?.id}
                    activeStreamTabIds={
                      new Set(
                        Object.values(activeStreams)
                          .filter((s) => s.conversationId === conversation.id && s.tabId)
                          .map((s) => s.tabId!),
                      )
                    }
                    onLoadHistory={store.listSessionHistory}
                    onSelectSession={async (tabId) => {
                      const pKey = directPaneKey(effectiveProjectId, directBotId)
                      const alreadyOpen = currentBotTabs.some((t) => t.id === tabId)
                      if (alreadyOpen) {
                        await selectTab(directBotId, tabId)
                      } else {
                        await store.restoreSession(directBotId, tabId, pKey)
                      }
                      setSessionHistoryOpen(false)
                    }}
                    onNewChat={() => {
                      setSessionHistoryOpen(false)
                      void openNewTab(directBotId, 'chat')
                    }}
                    onDeleteSession={async (tabId) => {
                      const isOpen = currentBotTabs.some((t) => t.id === tabId)
                      if (isOpen && currentBotTabs.length > 1) {
                        await handleCloseTab(directBotId, tabId)
                      }
                      await store.deleteSession(directBotId, tabId)
                    }}
                  />
                ) : conversation.kind === 'direct' && directBotId && primaryTab ? (
                  <div className={`chat-panes ${isSplit ? 'split' : ''}`}>
                    {renderDirectPane(directBotId, primaryTab, 'primary')}
                    {secondaryTab && renderDirectPane(directBotId, secondaryTab, 'secondary')}
                  </div>
                ) : (
                  (() => {
                    const groupDraftText = drafts[conversation.id] ?? ''
                    const groupQueuedTexts = sendQueue
                      .filter(
                        (item) =>
                          item.hostId === activeHost.id &&
                          item.input.conversationId === conversation.id &&
                          !item.input.tabId,
                      )
                      .map((item) => item.input.text)
                    const groupInputHistory = collectChatInputHistory(visible, groupQueuedTexts)
                    const draftMentionNames = new Set(
                      Array.from(groupDraftText.matchAll(/@([^\s@，。！、]+)/g), (m) => m[1]),
                    )
                    const draftMentionedBots = conversation.members.filter(
                      (id) => id !== 'me' && people[id] && draftMentionNames.has(people[id].name),
                    )
                    const mentionQuery = groupDraftText.split('@').at(-1) ?? ''
                    const mentionCandidates = conversation.members.filter(
                      (id) => id !== 'me' && people[id]?.name.includes(mentionQuery),
                    )
                    const groupSelectedHostIds = selectedTargetHosts[conversation.id] ?? []
                    const groupHostCandidates = hosts.filter(
                      (h) =>
                        h.kind === 'remote' &&
                        h.id !== projectExecHost.id &&
                        !groupSelectedHostIds.includes(h.id) &&
                        matchHostMentionQuery(h, mentionQuery),
                    )
                    const groupMentionItems: Array<
                      | { kind: 'member'; id: string }
                      | { kind: 'host'; host: (typeof hosts)[number] }
                    > = [
                      ...mentionCandidates.map((id) => ({ kind: 'member' as const, id })),
                      ...groupHostCandidates.map((host) => ({ kind: 'host' as const, host })),
                    ]
                    const selectGroupMention = (item: (typeof groupMentionItems)[number]) => {
                      if (item.kind === 'member') {
                        appendMention(item.id)
                      } else {
                        attachTargetHost(conversation.id, item.host.id, true)
                      }
                    }
                    const currentPinned = pinnedArtifacts[conversation.id] ?? []
                    const currentSelectedMsgIds = selectedContextMessageIds[conversation.id] ?? []
                    const currentSelectedMsgSet = new Set(currentSelectedMsgIds)
                    const isGroupSelectingMessages = draftMentionedBots.length > 0 && contextScope === 'selected'
                    const toggleGroupContextMessage = (messageId: string) => {
                      setSelectedContextMessageIds((prev) => {
                        const existing = prev[conversation.id] ?? []
                        const next = existing.includes(messageId)
                          ? existing.filter((id) => id !== messageId)
                          : [...existing, messageId]
                        return { ...prev, [conversation.id]: next }
                      })
                      setSendWarning('')
                    }
                    const activeGroupStreams = Object.entries(activeStreams).filter(
                      ([, info]) => info.conversationId === conversation.id && !info.tabId,
                    )

                    return (
                      <>
                        <div
                          className="messages"
                          ref={groupScrollRef}
                          onScroll={(e) => {
                            const el = e.currentTarget
                            if (el.scrollTop > 80) return
                            const bucket = messageBucketKey(conversation.id)
                            const firstMsg = visible[0]
                            if (!firstMsg || !hasMoreMessages[bucket] || loadingOlderMessages[bucket]) return
                            void handleLoadOlderForContainer(el, {
                              conversationId: conversation.id,
                              beforeMessageId: firstMsg.id,
                            })
                          }}
                        >
                          <div className="timeline">
                            <div className="date-divider">
                              <span>今天</span>
                            </div>
                            <div className="conversation-note">
                              <div className="note-icon">
                                <Users size={19} />
                              </div>
                              <div>
                                <strong>{conversation.name}</strong>
                                <span>
                                  你和 {conversation.members.length - 1} 位 bot 在这里协作。@ 提及成员时会自动带入群聊上下文与上游产物引用。
                                </span>
                              </div>
                            </div>
                            {(() => {
                              const bucket = messageBucketKey(conversation.id)
                              const firstMsg = visible[0]
                              if (!firstMsg || !hasMoreMessages[bucket]) return null
                              const isLoading = Boolean(loadingOlderMessages[bucket])
                              return (
                                <div className="load-older-bar">
                                  <button
                                    type="button"
                                    className="load-older-btn"
                                    disabled={isLoading}
                                    onClick={() =>
                                      void handleLoadOlderForContainer(groupScrollRef.current, {
                                        conversationId: conversation.id,
                                        beforeMessageId: firstMsg.id,
                                      })
                                    }
                                  >
                                    <History size={12} />
                                    {isLoading ? '加载更早消息中…' : '加载更早消息'}
                                  </button>
                                </div>
                              )
                            })()}
                            {(() => {
                              const { byReplyId, unmatchedBySourceId } = matchGroupRouteCards(visible)
                              const visibleById = new Map<string, Message>()
                              const latestReplyBySourceBot = new Map<string, string>()
                              for (const item of visible) {
                                visibleById.set(item.id, item)
                                if (item.sourceMessageId && item.sender !== 'me') {
                                  latestReplyBySourceBot.set(`${item.sourceMessageId}:${item.sender}`, item.id)
                                }
                              }
                              const busyGroupBotIds = new Set<string>()
                              for (const stream of Object.values(activeStreams)) {
                                if (stream.conversationId === conversation.id) {
                                  busyGroupBotIds.add(stream.botId)
                                }
                              }
                              return visible.map((m) => {
                                const matchedRoute = m.sender !== 'me' ? byReplyId.get(m.id) : undefined
                                const unmatchedRoutes = m.sender === 'me' ? unmatchedBySourceId.get(m.id) : undefined
                                const isMsgSelected = isGroupSelectingMessages && currentSelectedMsgSet.has(m.id)
                                return (
                              <div
                                className={`message-row ${m.sender === 'me' ? 'mine' : ''} ${isGroupSelectingMessages ? 'is-selectable' : ''} ${isMsgSelected ? 'is-context-selected' : ''}`}
                                key={m.id}
                                onClick={(e) => {
                                  if (!isGroupSelectingMessages) return
                                  const target = e.target as HTMLElement | null
                                  if (target?.closest('a, button, input, textarea, select, pre, code')) return
                                  toggleGroupContextMessage(m.id)
                                }}
                              >
                                {isGroupSelectingMessages && (
                                  <button
                                    type="button"
                                    className={`msg-select-checkbox ${isMsgSelected ? 'checked' : ''}`}
                                    aria-label={isMsgSelected ? '取消选择此条消息' : '选择此条消息作为上下文'}
                                    aria-pressed={isMsgSelected}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      toggleGroupContextMessage(m.id)
                                    }}
                                  >
                                    {isMsgSelected && <Check size={11} strokeWidth={3} />}
                                  </button>
                                )}
                                <Avatar id={m.sender} size="small" />
                                <div className="message-content">
                                  <div className="message-meta">
                                    <strong>{people[m.sender]?.name ?? '已移除的 Bot'}</strong>
                                    <span>{m.time}</span>
                                  </div>
                                  <MessageBubble
                                    message={m}
                                    people={people}
                                    onOpenUrl={openUrlInPreview}
                                    projectId={conversation.projectId ?? effectiveProjectId}
                                    onOpenFile={handleOpenBubbleFile}
                                  />
                                  {m.sender !== 'me' && !m.streaming && m.failed && m.sourceMessageId && (() => {
                                    const source = visibleById.get(m.sourceMessageId)
                                    if (!source?.routes?.some((route) => route.botId === m.sender)) return null
                                    const key = `${source.id}:${m.sender}`
                                    if (latestReplyBySourceBot.get(key) !== m.id) return null
                                    const busy = busyGroupBotIds.has(m.sender)
                                    return <button type="button" className="group-retry-btn" disabled={busy || retryingGroupBots[key]}
                                      onClick={() => void retryGroupBot(source.id, m.sender)}>
                                      <RotateCw size={12} /> {busy || retryingGroupBots[key] ? '处理中' : '重试此 Bot'}
                                    </button>
                                  })()}
                                  <MessageToolTrace
                                    message={m}
                                    expandedToolIds={expandedToolIds}
                                    onToggleTool={handleToggleTool}
                                  />
                                  <MessageExtras
                                    message={m}
                                    conversation={conversation}
                                    expandedToolIds={expandedToolIds}
                                    expandedArtifactIds={expandedArtifactIds}
                                    pinnedArtifacts={currentPinned}
                                    onToggleTool={handleToggleTool}
                                    onToggleArtifact={handleToggleArtifact}
                                    onPinArtifact={handlePinCurrentGroupArtifact}
                                    onUnpinArtifact={handleUnpinCurrentGroupArtifact}
                                    onResolveApproval={handleResolveApproval}
                                  />
                                  {matchedRoute && (() => {
                                    const { source, route } = matchedRoute
                                    const hasReply = !m.streaming && Boolean(m.text.trim())
                                    return (
                                      <div className="route-card">
                                        <div className="route-card-inline">
                                          <div className="route-target">
                                            <small>
                                              <strong>@{route.name}</strong> · {route.model} · 带入{' '}
                                              {route.contextItems?.length ?? 0} 条前情
                                              {route.artifacts?.length ? ` + ${route.artifacts.length} 个产物` : ''}（
                                              {formatContextScopeLabel(route.scope ?? 'sinceLast')}）
                                            </small>
                                            <button
                                              type="button"
                                              className="route-toggle"
                                              onClick={() => setExpandedRouteMsgId((id) => (id === m.id ? null : m.id))}
                                            >
                                              {expandedRouteMsgId === m.id ? '收起带入内容' : '查看带入内容'}
                                            </button>
                                          </div>
                                          <button
                                            type="button"
                                            className="route-handoff-btn"
                                            disabled={Boolean(m.streaming)}
                                            title={
                                              m.streaming
                                                ? '等待本次回复完成后即可接续'
                                                : `带着本次群聊前情与 @${route.name} 的回复结果进入私聊继续`
                                            }
                                            onClick={() => void openHandoffTab(route, source, m)}
                                          >
                                            {m.streaming ? (
                                              '回复中…'
                                            ) : (
                                              <>
                                                私聊标签接续 <ArrowRight size={12} />
                                              </>
                                            )}
                                          </button>
                                        </div>
                                        {expandedRouteMsgId === m.id && (
                                          <div className="route-context-box">
                                            <div className="route-context-group">
                                              <div className="route-context-title">
                                                注入给 @{route.name} 的交接信封（{route.contextItems?.length ?? 0} 条前情
                                                {route.artifacts?.length ? ` · ${route.artifacts.length} 个产物` : ''}
                                                {hasReply ? ' · 接续将含上方本次回复' : ''}）
                                              </div>
                                              {route.artifacts && route.artifacts.length > 0 && (
                                                <div className="handoff-artifacts">
                                                  {route.artifacts.map((art) => (
                                                    <div className="handoff-artifact-chip" key={art.id}>
                                                      {art.kind === 'commit' || art.kind === 'worktree' ? (
                                                        <GitCommitHorizontal size={12} />
                                                      ) : (
                                                        <FileText size={12} />
                                                      )}
                                                      <strong>{art.title}</strong>
                                                      <code>{art.ref}</code>
                                                      <span>{art.access === 'read-only' ? '只读' : '拉分支'}</span>
                                                    </div>
                                                  ))}
                                                </div>
                                              )}
                                              {route.contextItems?.length ? (
                                                route.contextItems.map((item, idx) => (
                                                  <div className="handoff-item" key={idx}>
                                                    <strong>{item.senderName}</strong>
                                                    <small>{item.time}</small>
                                                    <span>{item.text}</span>
                                                  </div>
                                                ))
                                              ) : (
                                                <div className="route-context-empty">暂无历史群消息，仅发送当前指令。</div>
                                              )}
                                            </div>
                                          </div>
                                        )}
                                      </div>
                                    )
                                  })()}
                                  {unmatchedRoutes?.length ? (
                                    <div className="route-card">
                                      {unmatchedRoutes.map((route) => (
                                        <div className="route-card-inline" key={route.botId}>
                                          <div className="route-target">
                                            <small>
                                              <strong>@{route.name}</strong> · {route.model} · 带入{' '}
                                              {route.contextItems?.length ?? 0} 条前情（
                                              {formatContextScopeLabel(route.scope ?? 'sinceLast')}）
                                            </small>
                                          </div>
                                          <button
                                            type="button"
                                            className="route-handoff-btn"
                                            onClick={() => void openHandoffTab(route, m)}
                                          >
                                            私聊标签接续 <ArrowRight size={12} />
                                          </button>
                                        </div>
                                      ))}
                                    </div>
                                  ) : null}
                                </div>
                              </div>
                                )
                              })
                            })()}
                            {!visible.length && (
                              <div className="empty-chat">
                                <MessageCircle size={24} />
                                <p>开始这段聊天</p>
                              </div>
                            )}
                            <div ref={bottomRef} />
                          </div>
                        </div>

                        <div className="composer-area">
                          {sendWarning && (
                            <div className="composer-warning" role="alert">
                              <span>{sendWarning}</span>
                              <button type="button" aria-label="关闭提示" onClick={() => setSendWarning('')}>
                                <X size={13} />
                              </button>
                            </div>
                          )}
                          {activeGroupStreams.length > 0 && (
                            <div className="group-stream-bar">
                              {activeGroupStreams.map(([key, info]) => (
                                <span className="group-stream-pill" key={key}>
                                  <span>{people[info.botId]?.name ?? 'Bot'} 正在回复…</span>
                                  <button
                                    type="button"
                                    onClick={() => void store.abortStream(key)}
                                    title="中止该 Bot 输出 (Esc)"
                                  >
                                    <Square size={10} /> 停止
                                  </button>
                                </span>
                              ))}
                            </div>
                          )}
                          {(() => {
                            const groupBots = draftMentionedBots.length
                              ? draftMentionedBots
                              : conversation.members.filter((id) => id !== 'me' && Boolean(people[id]))
                            const resolvedList = groupBots.map((id) => resolveGroupModel(people[id]))
                            const primaryResolved = resolvedList[0]
                            const primaryGroupBot = groupBots.length === 1 ? people[groupBots[0]] : undefined
                            const groupBarCwd = primaryGroupBot?.cwd?.trim() || activeProject?.rootPath?.trim() || ''
                            return (
                              <ComposerStatusBar
                                execHostId={projectExecHost.id}
                                hostReady={projectExecHost.kind === 'local' || projectExecHost.status === 'connected'}
                                cwd={groupBarCwd}
                                engine={primaryResolved?.engine}
                                model={primaryResolved?.model}
                              />
                            )
                          })()}
                          <div
                            className={`composer ${dragOverKey === conversation.id ? 'is-drag-over' : ''}`}
                            onDragOver={(e) => {
                              e.preventDefault()
                              if (dragOverKey !== conversation.id) setDragOverKey(conversation.id)
                            }}
                            onDragLeave={() => setDragOverKey((k) => (k === conversation.id ? null : k))}
                            onDrop={(e) => {
                              e.preventDefault()
                              setDragOverKey(null)
                              const files = Array.from(e.dataTransfer?.files ?? [])
                              if (files.length > 0) void addFilesToComposer(conversation.id, files)
                            }}
                          >
                            {renderSendQueue(conversation.id)}
                            {renderPendingAttachments(conversation.id)}
                            {renderPickedElements(conversation.id)}
                            {renderTargetHosts(conversation.id)}
                            {currentPinned.length > 0 && (
                              <div className="pinned-artifacts-bar">
                                <span className="pinned-label">
                                  <Paperclip size={11} /> 将随本次 @ 交接的产物：
                                </span>
                                {currentPinned.map((art) => (
                                  <span className="pinned-chip" key={art.id}>
                                    <strong>{art.title}</strong>
                                    <button
                                      type="button"
                                      aria-label={`移除产物 ${art.title}`}
                                      onClick={() => unpinArtifact(conversation.id, art.id)}
                                    >
                                      <X size={11} />
                                    </button>
                                  </span>
                                ))}
                              </div>
                            )}
                            <textarea
                              ref={groupInputRef}
                              aria-label="输入消息"
                              rows={2}
                              value={groupDraftText}
                              onPaste={(e) => handleComposerPaste(conversation.id, e)}
                              onChange={(e) => {
                                const val = e.target.value
                                resetInputHistory(conversation.id)
                                setDrafts((ds) => ({ ...ds, [conversation.id]: val }))
                                setMentionOpen(/@[^@\s]*$/.test(val))
                                setMentionIndex(0)
                              }}
                              onKeyDown={(e) => {
                                if (mentionOpen && groupMentionItems.length > 0) {
                                  if (e.key === 'ArrowDown') {
                                    e.preventDefault()
                                    setMentionIndex((i) => (i + 1) % groupMentionItems.length)
                                    return
                                  }
                                  if (e.key === 'ArrowUp') {
                                    e.preventDefault()
                                    setMentionIndex((i) => (i - 1 + groupMentionItems.length) % groupMentionItems.length)
                                    return
                                  }
                                  if ((e.key === 'Enter' || e.key === 'Tab') && !e.nativeEvent.isComposing) {
                                    e.preventDefault()
                                    selectGroupMention(groupMentionItems[Math.min(mentionIndex, groupMentionItems.length - 1)])
                                    return
                                  }
                                }
                                if (
                                  handleComposerHistoryKeyDown(e, conversation.id, groupDraftText, groupInputHistory, () => {
                                    setMentionOpen(false)
                                    setMentionIndex(0)
                                  })
                                ) {
                                  return
                                }
                                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                  e.preventDefault()
                                  void handleSend()
                                } else if (e.key === 'Escape') {
                                  setMentionOpen(false)
                                }
                              }}
                              placeholder="发送消息到群聊，输入 @ 提及 bot 或主机..."
                            />
                            {mentionOpen && groupMentionItems.length > 0 && (
                              <div className="mention-menu">
                                {mentionCandidates.length > 0 && (
                                  <>
                                    <div className="mention-title">提及成员</div>
                                    {mentionCandidates.map((id, idx) => (
                                      <button
                                        key={id}
                                        type="button"
                                        className={idx === Math.min(mentionIndex, groupMentionItems.length - 1) ? 'mention-active' : ''}
                                        onMouseEnter={() => setMentionIndex(idx)}
                                        onMouseDown={(e) => e.preventDefault()}
                                        onClick={() => appendMention(id)}
                                      >
                                        <Avatar id={id} size="small" />
                                        <span>{people[id].name}</span>
                                        <span className="mention-role">{people[id]?.role}</span>
                                      </button>
                                    ))}
                                  </>
                                )}
                                {groupHostCandidates.length > 0 && (
                                  <>
                                    <div className="mention-title">临时授权主机</div>
                                    {groupHostCandidates.map((host, hIdx) => {
                                      const flatIdx = mentionCandidates.length + hIdx
                                      return (
                                        <button
                                          key={`host:${host.id}`}
                                          type="button"
                                          className={flatIdx === Math.min(mentionIndex, groupMentionItems.length - 1) ? 'mention-active' : ''}
                                          onMouseEnter={() => setMentionIndex(flatIdx)}
                                          onMouseDown={(e) => e.preventDefault()}
                                          onClick={() => attachTargetHost(conversation.id, host.id, true)}
                                        >
                                          <Server size={15} />
                                          <span>@主机:{host.name}</span>
                                          <span className="mention-role">{host.address || host.host || ''}</span>
                                        </button>
                                      )
                                    })}
                                  </>
                                )}
                              </div>
                            )}
                            {retryError && <div className="composer-warning" role="alert">{retryError}
                              <button type="button" aria-label="关闭重试提示" onClick={() => setRetryError('')}><X size={13} /></button>
                            </div>}
                            {draftMentionedBots.length > 0 && (
                              <div className="composer-context-bar">
                                <span className="context-bar-label">
                                  {contextScope === 'selected' ? (
                                    currentSelectedMsgIds.length > 0 ? (
                                      <>
                                        已选 {currentSelectedMsgIds.length} 条群消息给{' '}
                                        {draftMentionedBots.map((id) => `@${people[id].name}`).join('、')}
                                        <button
                                          type="button"
                                          className="context-clear-btn"
                                          onClick={() =>
                                            setSelectedContextMessageIds((prev) => ({ ...prev, [conversation.id]: [] }))
                                          }
                                        >
                                          清空
                                        </button>
                                      </>
                                    ) : (
                                      <>
                                        请在上方勾选聊天记录带给{' '}
                                        {draftMentionedBots.map((id) => `@${people[id].name}`).join('、')}
                                      </>
                                    )
                                  ) : (
                                    <>
                                      将带入群聊上下文给{' '}
                                      {draftMentionedBots.map((id) => `@${people[id].name}`).join('、')}
                                    </>
                                  )}
                                </span>
                                <div className="context-scope-pills" role="group" aria-label="上下文带入范围">
                                  {(['recent1', 'recent6', 'sinceLast', 'selected', 'all'] as const).map((scope) => (
                                    <button
                                      key={scope}
                                      type="button"
                                      className={contextScope === scope ? 'scope-active' : ''}
                                      onClick={() => {
                                        setContextScope(scope)
                                        setSendWarning('')
                                      }}
                                    >
                                      {scope === 'selected' && currentSelectedMsgIds.length > 0
                                        ? `自选消息 (${currentSelectedMsgIds.length})`
                                        : formatContextScopeLabel(scope)}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}
                            <div className="composer-bottom">
                              <div className="composer-left-tools">
                                <button
                                  type="button"
                                  className="composer-attach-btn"
                                  title="添加照片或文件"
                                  aria-label="添加照片或文件"
                                  onClick={() => void handlePickComposerAttachments(conversation.id)}
                                >
                                  <Paperclip size={15} />
                                </button>
                                <span className="composer-hint">Enter 发送 · Shift + Enter 换行</span>
                              </div>
                              <div className="composer-actions">
                                {draftMentionedBots.map((id) => {
                                  const bot = people[id]
                                  const { engine, model, thinkingLevel } = resolveGroupModel(bot)
                                  const available = availableEngines.includes(engine)
                                  const known = engine !== 'pi' || !modelsByEngine.pi?.length || modelsByEngine.pi.some((item) => item.id === model)
                                  const ready = available && Boolean(model.trim()) && known
                                  return (
                                    <Popover.Root key={id}>
                                      <Popover.Trigger asChild>
                                        <button type="button" className={`composer-model group-composer-model ${ready ? '' : 'is-unset'}`}
                                          title={`@${bot.name} · ${ready ? `${engineNames[engine] ?? engine} · ${model}` : '模型未就绪'} · 选择模型`}
                                          aria-label={`为 ${bot.name} 选择适配器和模型`}>
                                          <EngineIcon engine={engine} />
                                          <span>@{bot.name} · {ready ? displayModel(engine, model, modelsByEngine[engine]) : '未选模型'}</span>
                                          <ChevronDown size={14} />
                                        </button>
                                      </Popover.Trigger>
                                      <Popover.Portal>
                                        <Popover.Content className="model-popover" align="end" side="top" sideOffset={10}>
                                          <ModelFields key={`${effectiveProjectId}:${activeProject?.hostId ?? 'local'}`}
                                            prefix={`group-${id}`} engine={engine} model={model} thinkingLevel={thinkingLevel}
                                            availableEngines={availableEngines} dynamicModels={modelsByEngine[engine]}
                                            onEngine={(next) => {
                                              void store.updateBot(id, { engine: next, model: '', thinkingLevel: '' })
                                              void store.refreshModels(next)
                                            }}
                                            onModel={(next) => { void store.updateBot(id, { engine, model: next }); setSendWarning('') }}
                                            onThinkingLevel={(next) => { void store.updateBot(id, { thinkingLevel: next }) }}
                                            onRefreshModels={async (next) => { await store.refreshAvailableEngines(); await store.refreshModels(next) }} />
                                        </Popover.Content>
                                      </Popover.Portal>
                                    </Popover.Root>
                                  )
                                })}
                                <button
                                  className={`send-btn ${activeGroupStreams.length ? 'is-queue' : ''}`}
                                  onClick={() => void handleSend()}
                                  disabled={!groupDraftText.trim() && !(pendingAttachments[conversation.id]?.length) && !(pickedElements[conversation.id]?.length)}
                                  title={activeGroupStreams.length ? '加入队列，当前回复结束后自动发送' : '发送消息'}
                                >
                                  <Send size={17} />
                                  <span>{activeGroupStreams.length ? '入队' : '发送'}</span>
                                </button>
                              </div>
                            </div>
                          </div>
                        </div>
                      </>
                    )
                  })()
                )}
              </div>
            </>
          ) : (
            <div className="empty-chat">
              <MessageCircle size={28} />
              <p>当前主机下暂无聊天，点击左上角 + 新建群聊或创建 Bot。</p>
            </div>
          )}
        </main>

        {/* Right Built-in Browser Preview Pane */}
        {browserState.tabs.length > 0 && (
          <BrowserPreviewPane
            visible={browserState.open}
            tabs={browserState.tabs}
            activeTabId={browserState.activeTabId}
            width={browserWidth}
            isResizing={isResizingBrowser}
            onStartResize={startResizeBrowser}
            onSelectTab={(tabId) => setBrowserState((prev) => ({ ...prev, activeTabId: tabId }))}
            onAddTab={handleAddBrowserTab}
            onCloseTab={handleCloseBrowserTab}
            onUpdateTab={handleUpdateBrowserTab}
            onNavigateTab={handleNavigateBrowserTab}
            onClosePane={() => setBrowserState((prev) => ({ ...prev, open: false }))}
            onPickElement={handlePickBrowserElement}
          />
        )}

        {/* Right Details: Group */}
        {conversation?.kind === 'group' &&
          showMembers &&
          (() => {
            const groupArtifacts = visible.flatMap((m) => m.artifacts ?? [])
            return (
              <aside className="details group-details">
                <div className="details-header">
                  <span>群详情</span>
                  <button className="icon-btn" title="关闭详情" onClick={() => setShowMembers(false)}>
                    <X size={17} />
                  </button>
                </div>
                <div className="details-scroll">
                  <div className="group-identity">
                    <GroupAvatar group={conversation} />
                    <div className="group-identity-meta">
                      <strong>{conversation.name}</strong>
                      <span>{conversation.subtitle}</span>
                    </div>
                    <button
                      type="button"
                      className="group-edit-pill"
                      onClick={() => {
                        setGroupDraft({
                          name: conversation.name,
                          logo: conversation.logo ?? '',
                          members: [...conversation.members],
                        })
                        setLogoError('')
                        setGroupSettingsOpen(true)
                      }}
                    >
                      管理
                    </button>
                  </div>
                  <div className="detail-group">
                    <div className="detail-label">
                      <span>协作成员 · {conversation.members.length}</span>
                    </div>
                    <div className="group-member-feed">
                      {conversation.members.map((id) => {
                        const p = people[id]
                        const isMe = id === 'me'
                        const isStreaming =
                          !isMe &&
                          Object.values(activeStreams).some(
                            (s) => s.conversationId === conversation.id && s.botId === id,
                          )
                        const content = (
                          <>
                            <Avatar id={id} size="small" />
                            <div className="group-member-info">
                              <span className="group-member-name-row">
                                <strong>{p?.name ?? (isMe ? '我' : '已移除')}</strong>
                              </span>
                              <small>
                                {isMe
                                  ? activeHost.kind === 'remote'
                                    ? activeHost.address
                                    : '本地主机'
                                  : (p?.role ?? '')}
                              </small>
                            </div>
                            {isStreaming && <ActivityWave size={11} className="member-stream-wave" />}
                            {isMe && <span className="member-tag-host">主机</span>}
                          </>
                        )
                        return isMe ? (
                          <div className="group-member-card is-self" key={id}>
                            {content}
                          </div>
                        ) : (
                          <button
                            type="button"
                            className={`group-member-card ${isStreaming ? 'is-streaming' : ''}`}
                            key={id}
                            title={`进入 ${p?.name ?? 'Bot'} 私聊`}
                            onClick={() => void startDirect(id)}
                          >
                            {content}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                  <div className="detail-group">
                    <div className="detail-label">
                      <span>群产物 · {groupArtifacts.length}</span>
                    </div>
                    {groupArtifacts.length > 0 ? (
                      <div className="group-artifact-feed">
                        {groupArtifacts.map((art) => {
                          const isPinned = (pinnedArtifacts[conversation.id] ?? []).some((a) => a.id === art.id)
                          return (
                            <div className={`group-artifact-row ${isPinned ? 'pinned' : ''}`} key={art.id}>
                              <button
                                type="button"
                                className="group-artifact-select"
                                title={isPinned ? '点击取消引用' : '点击附加到输入框以引用交接'}
                                onClick={() =>
                                  isPinned
                                    ? unpinArtifact(conversation.id, art.id)
                                    : pinArtifactForHandoff(conversation.id, art)
                                }
                              >
                                <span className={`artifact-icon kind-${art.kind}`}>
                                  {art.kind === 'commit' || art.kind === 'worktree' ? (
                                    <GitCommitHorizontal size={13} />
                                  ) : (
                                    <FileText size={13} />
                                  )}
                                </span>
                                <span className="group-artifact-meta">
                                  <strong>{art.title}</strong>
                                  <small>{art.ref}</small>
                                </span>
                                {isPinned && <span className="group-artifact-pinned-tag">已引用</span>}
                              </button>
                              <div className="group-artifact-actions">
                                <button
                                  type="button"
                                  className={`group-artifact-action-btn ${isPinned ? 'is-active' : ''}`}
                                  title={isPinned ? '取消引用' : '引用到输入框'}
                                  aria-label={isPinned ? '取消引用' : '引用到输入框'}
                                  onClick={() =>
                                    isPinned
                                      ? unpinArtifact(conversation.id, art.id)
                                      : pinArtifactForHandoff(conversation.id, art)
                                  }
                                >
                                  <Paperclip size={12} />
                                </button>
                                <button
                                  type="button"
                                  className="group-artifact-action-btn is-danger"
                                  title={`移除群产物「${art.title}」`}
                                  aria-label={`移除群产物 ${art.title}`}
                                  onClick={() => {
                                    setConfirmDialog({
                                      title: `移除群产物「${art.title}」？`,
                                      description: '移除后该产物将从当前群产物列表中清除，不影响底层代码或文件。',
                                      confirmLabel: '确认移除',
                                      onConfirm: async () => {
                                        unpinArtifact(conversation.id, art.id)
                                        await store.deleteArtifact(art.id)
                                      },
                                    })
                                  }}
                                >
                                  <Trash2 size={12} />
                                </button>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    ) : (
                      <p className="detail-empty-hint">Bot 产出的文档或 Git commit 将汇总于此，便于一键引用交接。</p>
                    )}
                  </div>
                </div>
              </aside>
            )
          })()}

        {/* Right Details: Bot */}
        {conversation?.kind === 'direct' && showMembers && people[activeBotId] && (
          <aside className="details bot-details">
            <div className="details-header">
              <span>Bot 详情</span>
              <button className="icon-btn" title="关闭详情" onClick={() => setShowMembers(false)}>
                <X size={17} />
              </button>
            </div>
            <div className="bot-identity">
              <Avatar id={activeBotId} />
              <div>
                <strong>{people[activeBotId].name}</strong>
                <span>{people[activeBotId].role}</span>
              </div>
              <button
                type="button"
                className="icon-btn bot-delete-btn"
                title="删除 Bot"
                aria-label="删除 Bot"
                onClick={handleDeleteBot}
              >
                <Trash2 size={16} />
              </button>
            </div>
            <div className="bot-detail-tabs" role="tablist" aria-label="Bot 详情视图">
              <button
                role="tab"
                aria-selected={botDetailTab === 'info'}
                className={botDetailTab === 'info' ? 'tab-active' : ''}
                onClick={() => setBotDetailTab('info')}
              >
                资料
              </button>
              <button
                role="tab"
                aria-selected={botDetailTab === 'appearance'}
                className={botDetailTab === 'appearance' ? 'tab-active' : ''}
                onClick={() => setBotDetailTab('appearance')}
              >
                外观
              </button>
            </div>
            <div className="settings-content">
              {botDetailTab === 'appearance' && (
                <section className="settings-appearance">
                  <div className="field-label">头像</div>
                  <div className="logo-picker">
                    <Avatar id={activeBotId} />
                    <label className="button-secondary upload-button">
                      <Upload size={15} /> 上传图片
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        onChange={(e) => {
                          readLogo(e.target.files?.[0], (logo) => void store.updateBot(activeBotId, { logo }))
                          e.target.value = ''
                        }}
                      />
                    </label>
                    {people[activeBotId].logo && (
                      <button
                        className="text-button"
                        onClick={() =>
                          void store.updateBot(activeBotId, {
                            logo: '',
                            avatarSeed: people[activeBotId].avatarSeed ?? activeBotId,
                          })
                        }
                      >
                        移除图片
                      </button>
                    )}
                  </div>
                  <AvatarChoices
                    selected={people[activeBotId].logo ? undefined : people[activeBotId].avatarSeed ?? activeBotId}
                    onSelect={(seed) => void store.updateBot(activeBotId, { avatarSeed: seed, logo: '' })}
                  />
                  {logoError && <p className="logo-error">{logoError}</p>}
                  <div className="field-label">配饰</div>
                  <div className="accessory-list">
                    {accessories.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        title={item.label}
                        aria-label={item.label}
                        aria-pressed={(people[activeBotId].accessory ?? 'none') === item.id}
                        className={
                          'accessory-option ' +
                          (item.id === (people[activeBotId].accessory ?? 'none') ? 'chosen-accessory' : '')
                        }
                        onClick={() => void store.updateBot(activeBotId, { accessory: item.id })}
                      >
                        {item.icon ? <item.icon size={19} strokeWidth={2.2} /> : <X size={16} />}
                      </button>
                    ))}
                  </div>
                </section>
              )}
              {botDetailTab === 'info' && (
                <section className="settings-info">
                  <div className="bot-fields">
                    <BotProfileTextField key={`${activeBotId}-name`} id="bot-edit-name" label="名称" value={people[activeBotId].name} onCommit={(name) => store.updateBot(activeBotId, { name })} />
                    <BotProfileTextField key={`${activeBotId}-role`} id="bot-edit-role" label="职责" value={people[activeBotId].role} onCommit={(role) => store.updateBot(activeBotId, { role })} />
                  </div>
                  <BotWorkingDirField
                    key={`${activeBotId}-cwd`}
                    id="bot-edit-cwd"
                    value={people[activeBotId].cwd ?? ''}
                    projectRootPath={activeProject?.rootPath}
                    host={projectExecHost}
                    onPickLocalDir={() => store.pickDataDir()}
                    onCommit={(cwd) => store.updateBot(activeBotId, { cwd })}
                  />
                  <div className="feature-field-title">
                    <span>角色与记忆</span>
                  </div>
                  <div className="runtime-list bot-doc-list">
                    <button
                      type="button"
                      className="runtime-row"
                      onClick={() => {
                        setDocModalKind('soul')
                        setDocModalOpen(true)
                      }}
                    >
                      <span className="runtime-mark">
                        <FileText size={16} />
                      </span>
                      <span className="runtime-row-text">
                        <strong>SOUL.md</strong>
                        <small>
                          {(soul[activeBotId] ?? '').trim().split('\n')[0]?.replace(/^#+\s*/, '') || '角色设定 · 暂无内容'}
                        </small>
                      </span>
                      <ChevronRight size={16} />
                    </button>
                    <button
                      type="button"
                      className="runtime-row"
                      onClick={() => {
                        setDocModalKind('memory')
                        setDocModalOpen(true)
                      }}
                    >
                      <span className="runtime-mark model-mark">
                        <Sparkles size={16} />
                      </span>
                      <span className="runtime-row-text">
                        <strong>MEMORY.md</strong>
                        <small>
                          {(memory[activeBotId] ?? '').trim()
                            ? `已记录 ${(memory[activeBotId] ?? '').trim().split('\n').filter((l) => l.trim()).length} 条 · ${(memory[activeBotId] ?? '').trim().split('\n')[0]?.replace(/^[-*#]+\s*/, '')}`
                            : '长期记忆 · 暂无内容'}
                        </small>
                      </span>
                      <ChevronRight size={16} />
                    </button>
                  </div>
                  <div className="feature-field-title">
                    <span>能力与权限</span>
                  </div>
                  <div className="setting-rows">
                    <button
                      type="button"
                      className="setting-row-btn"
                      onClick={() => {
                        setSkillsModalOpen(true)
                        void refreshBotSkills(activeBotId)
                      }}
                    >
                      <Code2 size={17} />
                      <span>Skills</span>
                      <small>
                        {botSkills.skills.length > 0 ? `已装 ${botSkills.skills.length} 个` : '未安装'}
                      </small>
                      <ChevronRight size={15} className="setting-row-chevron" />
                    </button>
                    <button
                      type="button"
                      className="setting-row-btn"
                      onClick={() => setToolPolicyModalOpen(true)}
                    >
                      <ShieldCheck size={17} />
                      <span>Tools 权限</span>
                      <small>{formatToolPolicySummary(people[activeBotId].toolPolicy)}</small>
                      <ChevronRight size={15} className="setting-row-chevron" />
                    </button>
                  </div>
                </section>
              )}
            </div>
          </aside>
        )}

        {/* Unified Confirm Dialog (replaces browser confirm()) */}
        <Dialog.Root open={Boolean(confirmDialog)} onOpenChange={(open) => { if (!open) setConfirmDialog(null) }}>
          <Dialog.Portal>
            <Dialog.Overlay className="dialog-overlay confirm-overlay" />
            <Dialog.Content className="dialog confirm-dialog">
              <div className="dialog-head">
                <div>
                  <Dialog.Title>{confirmDialog?.title}</Dialog.Title>
                  <Dialog.Description>{confirmDialog?.description}</Dialog.Description>
                </div>
                <Dialog.Close className="icon-btn" aria-label="关闭">
                  <X size={18} />
                </Dialog.Close>
              </div>
              <div className="dialog-actions">
                <Dialog.Close asChild>
                  <button type="button" className="button-secondary">
                    取消
                  </button>
                </Dialog.Close>
                <button
                  type="button"
                  className="button-danger-solid"
                  onClick={async () => {
                    const action = confirmDialog?.onConfirm
                    setConfirmDialog(null)
                    if (action) await action()
                  }}
                >
                  {confirmDialog?.confirmLabel ?? '确认'}
                </button>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>

        {filePreview && <FilePreviewDialog key={`${filePreview.projectId}:${filePreview.href}`} input={filePreview}
          onOpenFile={openFileInPreview}
          onClose={() => setFilePreview(null)} onOpenUrl={(url, opts) => {
            openUrlInPreview(url, opts)
            setFilePreview(null)
          }} />}

        {/* Bot SOUL.md / MEMORY.md Modal */}
        {people[activeBotId] && (
          <BotDocDialog
            open={docModalOpen}
            onOpenChange={setDocModalOpen}
            botName={people[activeBotId].name}
            botId={activeBotId}
            activeKind={docModalKind}
            onChangeKind={setDocModalKind}
            soul={soul[activeBotId] ?? ''}
            memory={memory[activeBotId] ?? ''}
            onChangeDoc={(kind, content) => {
              if (kind === 'memory') store.setWikiIndex('bot', activeBotId, content)
              else void store.writeBotDoc(activeBotId, kind, content)
            }}
          />
        )}

        {/* Bot Installed Skills Modal */}
        {people[activeBotId] && (
          <Dialog.Root open={skillsModalOpen} onOpenChange={setSkillsModalOpen}>
            <Dialog.Portal>
              <Dialog.Overlay className="dialog-overlay" />
              <Dialog.Content className="dialog skills-dialog">
                <div className="dialog-head">
                  <div>
                    <Dialog.Title className="dialog-title-inline">
                      <Code2 size={16} />
                      {people[activeBotId].name} · 专属 Skills
                    </Dialog.Title>
                    <Dialog.Description>
                      该 Bot 独立加载的技能目录，安装或卸载技能时仅对当前 Bot 生效。
                    </Dialog.Description>
                  </div>
                  <Dialog.Close className="icon-btn" aria-label="关闭">
                    <X size={18} />
                  </Dialog.Close>
                </div>

                <div className="skills-path-bar">
                  <code title={botSkills.skillsDir}>{botSkills.skillsDir || '正在读取路径…'}</code>
                  <button
                    type="button"
                    className="button-secondary skills-refresh-btn"
                    onClick={() => void window.desktopApi.workspace.openBotSkillsDir(activeBotId)}
                  >
                    <FolderOpen size={13} />
                    打开目录
                  </button>
                  <button
                    type="button"
                    className="button-secondary skills-refresh-btn"
                    disabled={skillsLoading}
                    onClick={() => void refreshBotSkills(activeBotId)}
                  >
                    <RefreshCw size={13} className={skillsLoading ? 'spin-icon' : ''} />
                    刷新
                  </button>
                </div>
                {botSkills.remoteSkillsDir && (
                  <div className="skills-path-bar">
                    <code title={botSkills.remoteSkillsDir}>远端同步：{botSkills.remoteSkillsDir}</code>
                  </div>
                )}

                <div className="skills-list">
                  {botSkills.skills.length > 0 ? (
                    botSkills.skills.map((skill) => (
                      <div key={skill.path} className="skill-item-card">
                        <div className="skill-item-head">
                          <strong>{skill.name}</strong>
                          <div className="skill-item-actions">
                            <span className="skill-badge">已挂载</span>
                            <button
                              type="button"
                              className="icon-btn skill-delete-btn"
                              title={`卸载 ${skill.name}`}
                              onClick={() => {
                                setConfirmDialog({
                                  title: `卸载技能「${skill.name}」`,
                                  description: `将从 ${people[activeBotId].name} 的专属目录中移除该技能文件，且不影响其他 Bot。`,
                                  confirmLabel: '确认卸载',
                                  onConfirm: async () => {
                                    const next = await window.desktopApi.workspace.removeBotSkill(activeBotId, skill.path)
                                    setBotSkills(next)
                                  },
                                })
                              }}
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                        {skill.description && <p>{skill.description}</p>}
                        <code>{skill.path}</code>
                      </div>
                    ))
                  ) : (
                    <div className="skills-empty">
                      <p>暂未安装专属 Skill。</p>
                      <small>
                        你可以直接在聊天中让 {people[activeBotId].name} 安装技能（例如：“帮我安装 UI 审核和原型制作相关 skill”），它会自动安装到上述专属目录。
                      </small>
                    </div>
                  )}
                </div>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        )}

        {/* Bot Tool Permission Policy Modal */}
        {people[activeBotId] && (
          <ToolPolicyDialog
            open={toolPolicyModalOpen}
            onOpenChange={setToolPolicyModalOpen}
            botName={people[activeBotId].name}
            policy={people[activeBotId].toolPolicy}
            onSave={async (nextPolicy) => {
              await store.updateBot(activeBotId, { toolPolicy: nextPolicy })
            }}
          />
        )}

        {/* Create Project & Project Settings Modals */}
        <CreateProjectDialog
          open={createProjectOpen}
          onOpenChange={setCreateProjectOpen}
          hosts={hosts}
          templateBots={templateBots}
          onPickLocalDir={() => store.pickDataDir()}
          onAddRemoteHost={openConnectModal}
          onEditRemoteHost={openEditHostModal}
          onRemoveRemoteHost={(h) =>
            setConfirmDialog({
              title: `删除远程主机「${h.name}」`,
              description: '删除后，已绑定该主机的项目将自动回退为本机目录，不会删除任何本地聊天记录。',
              confirmLabel: '删除主机',
              onConfirm: () => store.removeHost(h.id),
            })
          }
          onConnectHost={(id) => store.toggleHostConnection(id)}
          onCreate={(input) => store.createProject(input)}
        />
        <ProjectMemoryDialog
          open={projectMemoryOpen}
          onOpenChange={setProjectMemoryOpen}
          projectName={activeProject?.name ?? '当前项目'}
          projectId={activeProject?.id ?? ''}
          memory={activeProject?.memory ?? ''}
          onChangeMemory={(content) => {
            if (activeProject) store.setWikiIndex('project', activeProject.id, content)
          }}
        />
        <ProjectSettingsDialog
          open={projectSettingsOpen}
          onOpenChange={setProjectSettingsOpen}
          project={activeProject}
          hosts={hosts}
          templateBots={templateBots}
          onPickLocalDir={() => store.pickDataDir()}
          onAddRemoteHost={openConnectModal}
          onEditRemoteHost={openEditHostModal}
          onRemoveRemoteHost={(h) =>
            setConfirmDialog({
              title: `删除远程主机「${h.name}」`,
              description: '删除后，已绑定该主机的项目将自动回退为本机目录，不会删除任何本地聊天记录。',
              confirmLabel: '删除主机',
              onConfirm: () => store.removeHost(h.id),
            })
          }
          onConnectHost={(id) => store.toggleHostConnection(id)}
          onUpdateProject={(patch) =>
            activeProject ? store.updateProject(activeProject.id, patch) : Promise.resolve()
          }
          onCloneTemplate={(templateBotId) =>
            activeProject ? store.cloneTemplateBot(activeProject.id, templateBotId) : Promise.resolve()
          }
          onDeleteProject={() => {
            if (!activeProject) return
            const targetId = activeProject.id
            const targetName = activeProject.name
            setProjectSettingsOpen(false)
            setConfirmDialog({
              title: `删除项目「${targetName}」？`,
              description: '将删除该项目空间下的项目群聊、项目标签与本项目独立 Bot，Bot 库不会受影响。',
              confirmLabel: '确认删除',
              onConfirm: async () => {
                await store.deleteProject(targetId)
              },
            })
          }}
        />

        {/* Create Group Dialog */}
        <Dialog.Root open={createOpen} onOpenChange={setCreateOpen}>
          <Dialog.Portal>
            <Dialog.Overlay className="dialog-overlay" />
            <Dialog.Content className="dialog">
              <div className="dialog-head">
                <div>
                  <Dialog.Title>新建群聊</Dialog.Title>
                  <Dialog.Description>选择参与协作的 Bot 成员。</Dialog.Description>
                </div>
                <Dialog.Close className="icon-btn">
                  <X size={18} />
                </Dialog.Close>
              </div>
              <label className="field-label" htmlFor="group-name">
                群名称
              </label>
              <input
                id="group-name"
                className="field-input"
                value={newName}
                placeholder="例如：新产品项目群"
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleCreateGroup()
                }}
              />
              <div className="field-label choose-label">群 Logo</div>
              <div className="logo-picker">
                <GroupAvatar group={{ id: '', name: newName, kind: 'group', subtitle: '', members: [], logo: newGroupLogo }} />
                <label className="button-secondary upload-button">
                  <Upload size={15} /> 上传图片
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(e) => {
                      readLogo(e.target.files?.[0], setNewGroupLogo)
                      e.target.value = ''
                    }}
                  />
                </label>
                {newGroupLogo && (
                  <button className="text-button" onClick={() => setNewGroupLogo('')}>
                    移除
                  </button>
                )}
              </div>
              {logoError && <p className="logo-error">{logoError}</p>}
              <div className="field-label choose-label">
                选择 Bot <span>{newMembers.length} 已选择</span>
              </div>
              <div className="choose-members">
                {Object.values(people)
                  .filter((p) => p.id !== 'me' && !p.id.startsWith('ga-') && projectBotIdSet.has(p.id))
                  .map((p) => (
                    <button
                      key={p.id}
                      className={`choose-member ${newMembers.includes(p.id) ? 'chosen' : ''}`}
                      onClick={() =>
                        setNewMembers((ms) => (ms.includes(p.id) ? ms.filter((id) => id !== p.id) : [...ms, p.id]))
                      }
                    >
                      <Avatar id={p.id} />
                      <span>
                        <strong>{p.name}</strong>
                        <small>{p.role}</small>
                      </span>
                      <span className="check-square">{newMembers.includes(p.id) && <Check size={14} />}</span>
                    </button>
                  ))}
              </div>
              <div className="dialog-actions">
                <Dialog.Close asChild>
                  <button className="button-secondary">取消</button>
                </Dialog.Close>
                <button
                  className="button-primary"
                  disabled={!newName.trim() || !newMembers.length}
                  onClick={() => void handleCreateGroup()}
                >
                  创建群聊 <ArrowRight size={16} />
                </button>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>

        {/* Manage Group Dialog */}
        <Dialog.Root open={groupSettingsOpen} onOpenChange={setGroupSettingsOpen}>
          <Dialog.Portal>
            <Dialog.Overlay className="dialog-overlay" />
            <Dialog.Content className="dialog group-settings-dialog">
              <div className="dialog-head group-settings-head">
                <div>
                  <Dialog.Title>管理群聊</Dialog.Title>
                  <Dialog.Description>编辑群信息与参与协作的 Bot 成员</Dialog.Description>
                </div>
                <Dialog.Close className="icon-btn" aria-label="关闭">
                  <X size={18} />
                </Dialog.Close>
              </div>
              {groupDraft && conversation && (
                <>
                  <div className="group-settings-identity">
                    <button
                      className="group-logo-edit"
                      type="button"
                      title="更换群 Logo"
                      aria-label="更换群 Logo"
                      onClick={() => groupLogoInputRef.current?.click()}
                    >
                      <GroupAvatar group={{ ...conversation, logo: groupDraft.logo }} />
                      <span className="group-logo-edit-icon">
                        <Upload size={12} />
                      </span>
                    </button>
                    <div className="group-settings-name-col">
                      <label className="field-label" htmlFor="group-edit-name">
                        群名称
                      </label>
                      <input
                        id="group-edit-name"
                        className="field-input"
                        aria-label="群名称"
                        value={groupDraft.name}
                        maxLength={40}
                        onChange={(e) => setGroupDraft((d) => (d ? { ...d, name: e.target.value } : d))}
                      />
                      <div className="group-logo-options">
                        <button type="button" className="text-button" onClick={() => groupLogoInputRef.current?.click()}>
                          更换 Logo
                        </button>
                        {groupDraft.logo && (
                          <button
                            type="button"
                            className="text-button"
                            onClick={() => setGroupDraft((d) => (d ? { ...d, logo: '' } : d))}
                          >
                            移除
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                  {logoError && <p className="logo-error group-settings-err">{logoError}</p>}
                  <div className="group-settings-main">
                    <div className="group-settings-label">
                      <strong>协作成员</strong>
                      <span>已加入 {groupDraft.members.length - 1} 个 Bot</span>
                    </div>
                    <div className="group-member-list">
                      <div className="group-member-row is-host">
                        <Avatar id="me" size="small" />
                        <span>
                          <strong>{people.me?.name}</strong>
                          <small>当前主机 · {activeHost.name}</small>
                        </span>
                        <span className="member-tag-host">主机</span>
                      </div>
                      {Object.values(people)
                        .filter((p) => {
                          if (p.id === 'me') return false
                          if (p.id.startsWith('ga-')) return p.id === `ga-${conversation.id}`
                          return projectBotIdSet.has(p.id) || groupDraft.members.includes(p.id)
                        })
                        .map((p) => {
                          const inGroup = groupDraft.members.includes(p.id)
                          return (
                            <div
                              className={'group-member-row ' + (inGroup ? 'member-selected' : 'member-unselected')}
                              key={p.id}
                            >
                              <Avatar id={p.id} size="small" />
                              <span>
                                <strong>{p.name}</strong>
                                <small>{p.role}</small>
                              </span>
                              <button
                                type="button"
                                className={`member-action-btn ${inGroup ? 'is-remove' : 'is-add'}`}
                                onClick={() =>
                                  setGroupDraft((d) =>
                                    d
                                      ? {
                                          ...d,
                                          members: d.members.includes(p.id)
                                            ? d.members.filter((m) => m !== p.id)
                                            : [...d.members, p.id],
                                        }
                                      : d,
                                  )
                                }
                              >
                                {inGroup ? (
                                  '移除'
                                ) : (
                                  <>
                                    <Plus size={12} />
                                    加入
                                  </>
                                )}
                              </button>
                            </div>
                          )
                        })}
                    </div>
                  </div>
                  <div className="group-settings-footer group-settings-footer-between">
                    <button type="button" className="button-danger" onClick={handleDeleteGroup}>
                      解散群聊
                    </button>
                    {(() => {
                      const prevMembers = [...conversation.members].sort().join(',')
                      const nextMembers = [...groupDraft.members].sort().join(',')
                      const hasChanges =
                        groupDraft.name.trim() !== conversation.name ||
                        (groupDraft.logo || '') !== (conversation.logo || '') ||
                        prevMembers !== nextMembers
                      return (
                        <div className="group-settings-footer-actions">
                          <Dialog.Close asChild>
                            <button className="button-secondary">{hasChanges ? '取消' : '关闭'}</button>
                          </Dialog.Close>
                          {hasChanges && (
                            <button
                              className="button-primary"
                              disabled={!groupDraft.name.trim() || groupDraft.members.length < 2}
                              onClick={() => void handleSaveGroupSettings()}
                            >
                              保存
                            </button>
                          )}
                        </div>
                      )
                    })()}
                  </div>
                </>
              )}
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>

        {/* Remote Hosts Dialog */}
        <Dialog.Root open={hostsOpen} onOpenChange={setHostsOpen}>
          <Dialog.Portal>
            <Dialog.Overlay className="dialog-overlay" />
            <Dialog.Content className="dialog remote-hosts-dialog" aria-describedby="hosts-dialog-description">
              <div className="dialog-head adapter-dialog-head">
                <div>
                  <Dialog.Title className="dialog-title-inline">
                    远程主机
                  </Dialog.Title>
                  <Dialog.Description id="hosts-dialog-description">
                    管理用于挂载远程开发环境、远端 CLI 与源码目录的 SSH 主机。
                  </Dialog.Description>
                </div>
                <Dialog.Close className="icon-btn" aria-label="关闭远程主机">
                  <X size={18} />
                </Dialog.Close>
              </div>
              {(() => {
                const remoteHosts = hosts.filter((h) => h.kind === 'remote')
                const connectedCount = remoteHosts.filter((h) => h.status === 'connected').length
                return (
                  <>
                    <div className="remote-hosts-bar">
                      <div className="remote-hosts-pills">
                        <span className="remote-hosts-pill is-active">SSH 主机 · {remoteHosts.length}</span>
                        <span className={`remote-hosts-pill ${connectedCount > 0 ? 'is-online' : ''}`}>
                          已连接 · {connectedCount}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="button-primary remote-hosts-add-btn"
                        onClick={openConnectModal}
                      >
                        <Plus size={14} /> 添加远程主机
                      </button>
                    </div>
                    <div className="remote-hosts-scroll">
                      {remoteHosts.length > 0 ? (
                        <div className="remote-host-list">
                          {remoteHosts.map((h) => {
                            const boundCount = projects.filter((p) => p.kind === 'project' && p.hostId === h.id).length
                            const authLabel = h.authMethod === 'key' ? '私钥认证' : '密码认证'
                            return (
                              <div key={h.id} className="remote-host-card">
                                <div className="remote-host-icon" aria-hidden="true">
                                  <Server size={16} />
                                  <span className={`remote-host-dot is-${h.status}`} />
                                </div>
                                <div className="remote-host-info">
                                  <div className="remote-host-title-row">
                                    <strong>{h.name}</strong>
                                    <span className={`host-status-pill ${h.status}`}>
                                      {h.status === 'connected' ? '已连接' : h.status === 'connecting' ? '连接中…' : '未连接'}
                                    </span>
                                  </div>
                                  <div className="remote-host-address">
                                    {h.address || `${h.username ? `${h.username}@` : ''}${h.host || ''}${h.port ? `:${h.port}` : ''}`}
                                  </div>
                                  <div className="remote-host-meta">
                                    <span className="remote-host-chip">{authLabel}</span>
                                    {h.proxyJump && (
                                      <span className="remote-host-chip" title={`跳板机: ${h.proxyJump}`}>
                                        跳板机 · {h.proxyJump}
                                      </span>
                                    )}
                                    <span className="remote-host-chip">
                                      {boundCount > 0 ? `已绑定 ${boundCount} 个项目` : '未绑定项目'}
                                    </span>
                                  </div>
                                </div>
                                <div className="remote-host-actions">
                                  <button
                                    type="button"
                                    className={`remote-host-conn-btn ${h.status === 'connected' ? 'connected' : ''}`}
                                    disabled={h.status === 'connecting'}
                                    onClick={() => void store.toggleHostConnection(h.id)}
                                  >
                                    <Plug size={13} />
                                    {h.status === 'connected' ? '断开' : h.status === 'connecting' ? '连接中…' : '连接'}
                                  </button>
                                  <button
                                    type="button"
                                    className="remote-host-icon-btn"
                                    title="编辑连接配置"
                                    aria-label={`编辑 ${h.name}`}
                                    onClick={() => openEditHostModal(h)}
                                  >
                                    <Pencil size={14} />
                                  </button>
                                  <button
                                    type="button"
                                    className="remote-host-icon-btn is-danger"
                                    title="删除远程主机"
                                    aria-label={`删除 ${h.name}`}
                                    onClick={() =>
                                      setConfirmDialog({
                                        title: `删除远程主机「${h.name}」`,
                                        description: '删除后，已绑定该主机的项目将自动回退为本机目录，不会删除任何本地聊天记录。',
                                        confirmLabel: '删除主机',
                                        onConfirm: () => store.removeHost(h.id),
                                      })
                                    }
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      ) : (
                        <div className="remote-hosts-empty">
                          <div className="remote-hosts-empty-icon" aria-hidden="true">
                            <Server size={22} />
                          </div>
                          <h4>尚未添加远程主机</h4>
                          <p>
                            添加 SSH 主机后，可在新建或编辑项目时直接绑定远端源码目录与开发环境。
                          </p>
                          <button
                            type="button"
                            className="button-secondary remote-hosts-add-btn"
                            onClick={openConnectModal}
                          >
                            <Plus size={14} /> 添加第一台远程主机
                          </button>
                        </div>
                      )}
                    </div>
                  </>
                )
              })()}
              <div className="remote-hosts-footer">
                <div className="remote-hosts-footnote">
                  <HardDrive size={13} />
                  <span>项目与聊天记录均保存在本地，远程主机仅提供开发环境与源码目录。</span>
                </div>
                <Dialog.Close asChild>
                  <button type="button" className="button-secondary">
                    关闭
                  </button>
                </Dialog.Close>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>

        {/* Adapter Settings Dialog */}
        <Dialog.Root open={relayOpen} onOpenChange={setRelayOpen}>
          <Dialog.Portal>
            <Dialog.Overlay className="dialog-overlay" />
            <Dialog.Content className="dialog adapter-dialog" aria-describedby="adapter-dialog-description">
              <div className="dialog-head adapter-dialog-head">
                <div>
                  <Dialog.Title>适配器设置</Dialog.Title>
                  <Dialog.Description id="adapter-dialog-description">
                    选择目标主机与适配器，分别管理官方账号与自定义中转站配置并随时切换。
                  </Dialog.Description>
                </div>
                <Dialog.Close className="icon-btn" aria-label="关闭适配器设置">
                  <X size={18} />
                </Dialog.Close>
              </div>
              <PiRelaySettings
                hosts={hosts}
                open={relayOpen}
                onModelsChanged={(eng) => {
                  void store.refreshModels(eng)
                  store.bumpStatusRefresh()
                }}
              />
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>

        {/* App Settings Dialog */}
        <Dialog.Root
          open={profileOpen}
          onOpenChange={(open) => {
            if (!open && storageSaving) return
            setProfileOpen(open)
          }}
        >
          <Dialog.Portal>
            <Dialog.Overlay className="dialog-overlay" />
            <Dialog.Content className="dialog host-dialog">
              <div className="dialog-head">
                <div>
                  <Dialog.Title className="dialog-title-inline">
                    应用设置
                    {appVersion && <span className="app-version-pill">v{appVersion}</span>}
                  </Dialog.Title>
                  <Dialog.Description>
                    管理个人资料、本地数据存储与网络代理。
                  </Dialog.Description>
                </div>
                <Dialog.Close className="icon-btn" aria-label="关闭" disabled={storageSaving}>
                  <X size={18} />
                </Dialog.Close>
              </div>
              <div className="bot-detail-tabs host-tabs" role="tablist" aria-label="应用设置">
                <button
                  role="tab"
                  aria-selected={profileTab === 'identity'}
                  className={profileTab === 'identity' ? 'tab-active' : ''}
                  onClick={() => setProfileTab('identity')}
                >
                  个人资料
                </button>
                <button
                  role="tab"
                  aria-selected={profileTab === 'storage'}
                  className={profileTab === 'storage' ? 'tab-active' : ''}
                  onClick={() => setProfileTab('storage')}
                >
                  本地存储
                  {hasPendingStorageChange && (
                    <span className="tab-dirty-dot" title="目录变更待应用" aria-hidden="true" />
                  )}
                </button>
                <button
                  role="tab"
                  aria-selected={profileTab === 'proxy'}
                  className={profileTab === 'proxy' ? 'tab-active' : ''}
                  onClick={() => {
                    setProxyEnabled(proxy.enabled)
                    setProxyUrlDraft(proxy.url)
                    setProxyNoProxyDraft(proxy.noProxy || 'localhost,127.0.0.1,::1')
                    setProxyNotice('')
                    setProfileTab('proxy')
                  }}
                >
                  网络代理
                </button>
              </div>
              {profileTab === 'identity' ? (
                <div className="identity-panel">
                  <div className="logo-picker">
                    <Avatar id="me" />
                    <label className="button-secondary upload-button">
                      <Upload size={15} /> 上传头像
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        onChange={(e) => {
                          readLogo(e.target.files?.[0], (logo) => void store.updateActiveHostProfile({ profileLogo: logo }))
                          e.target.value = ''
                        }}
                      />
                    </label>
                    {activeHost.profileLogo && (
                      <button
                        className="text-button"
                        onClick={() =>
                          void store.updateActiveHostProfile({
                            profileLogo: '',
                            profileAvatarSeed: activeHost.profileAvatarSeed ?? '',
                          })
                        }
                      >
                        移除图片
                      </button>
                    )}
                  </div>
                  <AvatarChoices
                    selected={activeHost.profileLogo ? undefined : activeHost.profileAvatarSeed}
                    onSelect={(seed) =>
                      void store.updateActiveHostProfile({ profileAvatarSeed: seed, profileLogo: '' })
                    }
                  />
                  {logoError && <p className="logo-error">{logoError}</p>}
                  <label className="field-label choose-label" htmlFor="profile-name">
                    显示名称
                  </label>
                  <input
                    className="field-input"
                    id="profile-name"
                    value={activeHost.profileName ?? activeHost.name}
                    maxLength={24}
                    onChange={(e) =>
                      void store.updateActiveHostProfile({
                        profileName: e.target.value,
                        profileInitials: Array.from(e.target.value)[0] ?? '主',
                      })
                    }
                  />
                </div>
              ) : profileTab === 'proxy' ? (
                <div className="proxy-panel">
                  <p className="host-panel-desc">
                    启用后自动向本机 Electron 会话、<code>pi</code> / <code>agy</code> CLI 与本地终端注入代理环境变量。
                  </p>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={proxyEnabled}
                    className={`proxy-switch-card ${proxyEnabled ? 'is-on' : ''}`}
                    onClick={() => {
                      setProxyEnabled((v) => !v)
                      setProxyNotice('')
                    }}
                  >
                    <span>
                      <strong>启用网络代理</strong>
                      <small>关闭时自动恢复系统默认网络环境</small>
                    </span>
                    <span className="switch-track" aria-hidden="true">
                      <span className="switch-thumb" />
                    </span>
                  </button>
                  <div className="proxy-field-group">
                    <label className="field-label" htmlFor="proxy-url-input">
                      代理地址（HTTP / HTTPS / SOCKS5）
                    </label>
                    <input
                      id="proxy-url-input"
                      className="field-input mono-input"
                      placeholder="例如：http://127.0.0.1:7890 或 socks5://127.0.0.1:7891"
                      value={proxyUrlDraft}
                      onChange={(e) => {
                        setProxyUrlDraft(e.target.value)
                        setProxyNotice('')
                      }}
                    />
                  </div>
                  <div className="proxy-field-group">
                    <label className="field-label" htmlFor="proxy-noproxy-input">
                      绕过代理（NO_PROXY，逗号分隔）
                    </label>
                    <input
                      id="proxy-noproxy-input"
                      className="field-input mono-input"
                      placeholder="localhost,127.0.0.1,::1"
                      value={proxyNoProxyDraft}
                      onChange={(e) => {
                        setProxyNoProxyDraft(e.target.value)
                        setProxyNotice('')
                      }}
                    />
                  </div>
                  <div className="proxy-action-row">
                    {proxyNotice ? <span className="proxy-inline-notice">{proxyNotice}</span> : <span />}
                    <button
                      type="button"
                      className="button-secondary"
                      disabled={proxySaving || (proxyEnabled && !proxyUrlDraft.trim())}
                      onClick={async () => {
                        setProxySaving(true)
                        try {
                          await store.saveProxy({
                            enabled: proxyEnabled,
                            url: proxyUrlDraft.trim(),
                            noProxy: proxyNoProxyDraft.trim() || 'localhost,127.0.0.1,::1',
                          })
                          setProxyNotice(proxyEnabled ? '已应用代理配置' : '已关闭并恢复系统环境')
                        } finally {
                          setProxySaving(false)
                        }
                      }}
                    >
                      {proxySaving ? '应用中…' : '应用代理设置'}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="storage-panel">
                  <div className="identity-host-banner">
                    <HardDrive size={14} />
                    <span>
                      本地统一存放数据库、聊天记录、项目记忆、Bot 的 <code>SOUL.md</code> / <code>MEMORY.md</code> 与 Skills，可迁移至非系统盘。
                    </span>
                  </div>
                  <label className="field-label" htmlFor="desktop-data-dir">
                    本地数据目录
                  </label>
                  <div className="storage-dir-row">
                    <input
                      id="desktop-data-dir"
                      className="field-input mono-input"
                      placeholder={defaultDataDir}
                      value={dataDirDraft}
                      disabled={storageSaving}
                      onChange={(e) => {
                        setDataDirDraft(e.target.value)
                        setStorageNotice('')
                        setStorageError('')
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && hasPendingStorageChange && !storageSaving) {
                          e.preventDefault()
                          void handleApplyDataDir({ closeOnSuccess: true })
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="button-secondary"
                      disabled={storageSaving}
                      onClick={() => void handlePickDataDir()}
                    >
                      <FolderOpen size={14} /> 选择目录
                    </button>
                  </div>
                  <div className="storage-migrate-opts" role="radiogroup" aria-label="目录切换策略">
                    <label>
                      <input
                        type="radio"
                        name="migrate-mode"
                        checked={migrateMode === 'move'}
                        disabled={storageSaving}
                        onChange={() => setMigrateMode('move')}
                      />
                      <span>
                        <strong>迁移已有数据并切换</strong>
                        <small>安全关闭 SQLite 后复制现有库与 Markdown 到新目录</small>
                      </span>
                    </label>
                    <label>
                      <input
                        type="radio"
                        name="migrate-mode"
                        checked={migrateMode === 'switch'}
                        disabled={storageSaving}
                        onChange={() => setMigrateMode('switch')}
                      />
                      <span>
                        <strong>仅切换目录路径</strong>
                        <small>保留旧目录文件，从新目录加载或初始化空库</small>
                      </span>
                    </label>
                  </div>
                  <div className="storage-dir-actions">
                    <button
                      type="button"
                      className="text-button"
                      disabled={storageSaving || dataDirDraft.trim() === defaultDataDir}
                      onClick={() => {
                        setDataDirDraft(defaultDataDir)
                        setStorageNotice('')
                        setStorageError('')
                      }}
                    >
                      填入默认目录
                    </button>
                    {hasPendingStorageChange && (
                      <button
                        type="button"
                        className="text-button"
                        disabled={storageSaving}
                        onClick={() => {
                          setDataDirDraft(dataDir)
                          setStorageNotice('')
                          setStorageError('')
                        }}
                      >
                        恢复当前目录
                      </button>
                    )}
                  </div>
                  {hasPendingStorageChange && (
                    <div className="storage-pending-notice">
                      目录已修改，点击下方「应用并完成」将
                      {migrateMode === 'move' ? '迁移已有数据并切换' : '切换'}至新目录。
                    </div>
                  )}
                  {storageNotice && <div className="storage-notice">{storageNotice}</div>}
                  {storageError && <p className="logo-error">{storageError}</p>}
                </div>
              )}
              <div className="dialog-actions">
                {hasPendingStorageChange ? (
                  <>
                    <button
                      type="button"
                      className="button-secondary"
                      disabled={storageSaving}
                      onClick={() => setProfileOpen(false)}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="button-primary"
                      disabled={storageSaving}
                      onClick={() => void handleApplyDataDir({ closeOnSuccess: true })}
                    >
                      {storageSaving ? (
                        '应用中…'
                      ) : (
                        <>
                          应用并完成 <Check size={16} />
                        </>
                      )}
                    </button>
                  </>
                ) : (
                  <Dialog.Close asChild>
                    <button className="button-primary">
                      完成 <Check size={16} />
                    </button>
                  </Dialog.Close>
                )}
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>

        {/* Connect / Edit SSH Host Dialog */}
        <Dialog.Root open={connectOpen} onOpenChange={setConnectOpen}>
          <Dialog.Portal>
            <Dialog.Overlay className="dialog-overlay" />
            <Dialog.Content className="dialog connect-dialog">
              <div className="dialog-head connect-head">
                <div>
                  <Dialog.Title className="dialog-title-inline">
                    {editingHostId ? '编辑远程主机' : '添加远程主机'}
                  </Dialog.Title>
                  <Dialog.Description className="connect-preview">{connPreview}</Dialog.Description>
                </div>
                <Dialog.Close className="icon-btn" aria-label="关闭">
                  <X size={18} />
                </Dialog.Close>
              </div>
              <div className="connect-form">
                <div className="connect-row-host">
                  <div>
                    <label className="field-label" htmlFor="conn-host">
                      主机
                    </label>
                    <input
                      id="conn-host"
                      className="field-input mono-input"
                      placeholder="192.168.1.10 或 hostname"
                      value={connHost}
                      onChange={(e) => setConnHost(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label" htmlFor="conn-port">
                      端口
                    </label>
                    <input
                      id="conn-port"
                      className="field-input mono-input"
                      placeholder="22"
                      value={connPort}
                      onChange={(e) => setConnPort(e.target.value)}
                    />
                  </div>
                </div>
                <div>
                  <label className="field-label" htmlFor="conn-user">
                    用户名
                  </label>
                  <input
                    id="conn-user"
                    className="field-input mono-input"
                    placeholder="root"
                    value={connUser}
                    onChange={(e) => setConnUser(e.target.value)}
                  />
                </div>
                <div className="auth-block">
                  <div className="auth-row">
                    <span className="field-label">认证方式</span>
                    <div className="auth-switch" role="group" aria-label="认证方式">
                      <button
                        type="button"
                        className={connAuth === 'password' ? 'auth-active' : ''}
                        onClick={() => setConnAuth('password')}
                      >
                        密码
                      </button>
                      <button
                        type="button"
                        className={connAuth === 'key' ? 'auth-active' : ''}
                        onClick={() => setConnAuth('key')}
                      >
                        私钥
                      </button>
                    </div>
                  </div>
                  {connAuth === 'password' ? (
                    <div className="password-wrap">
                      <input
                        aria-label="密码"
                        type={showConnPassword ? 'text' : 'password'}
                        className="field-input mono-input"
                        placeholder={editingHostId ? '留空则保留原密码' : '输入登录密码'}
                        value={connPassword}
                        onChange={(e) => setConnPassword(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void submitConnection()
                        }}
                      />
                      <button
                        type="button"
                        className="password-eye"
                        onClick={() => setShowConnPassword((v) => !v)}
                      >
                        {showConnPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    </div>
                  ) : (
                    <div className="key-auth-fields">
                      <div className="key-path-row">
                        <input
                          aria-label="私钥路径"
                          className="field-input mono-input"
                          placeholder="~/.ssh/id_ed25519"
                          value={connKeyPath}
                          onChange={(e) => setConnKeyPath(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void submitConnection()
                          }}
                        />
                        <button
                          type="button"
                          className="button-secondary key-path-browse"
                          disabled={pickingKeyFile}
                          onClick={() => {
                            if (pickingKeyFile) return
                            setPickingKeyFile(true)
                            void window.desktopApi.hosts
                              .pickKeyFile(connKeyPath)
                              .then((picked) => {
                                if (picked) setConnKeyPath(picked)
                              })
                              .finally(() => setPickingKeyFile(false))
                          }}
                        >
                          <FolderOpen size={14} /> {pickingKeyFile ? '打开中…' : '选择文件'}
                        </button>
                      </div>
                      <div className="password-wrap">
                        <input
                          aria-label="私钥口令（可选）"
                          type={showConnPassphrase ? 'text' : 'password'}
                          className="field-input mono-input"
                          placeholder="私钥口令 Passphrase（可选）"
                          value={connPassphrase}
                          onChange={(e) => setConnPassphrase(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void submitConnection()
                          }}
                        />
                        <button
                          type="button"
                          className="password-eye"
                          onClick={() => setShowConnPassphrase((v) => !v)}
                        >
                          {showConnPassphrase ? <EyeOff size={16} /> : <Eye size={16} />}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
              <div className="connect-advanced">
                <button
                  type="button"
                  className="advanced-toggle"
                  onClick={() => setConnAdvancedOpen((v) => !v)}
                >
                  {connAdvancedOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  <span>高级选项</span>
                </button>
                {connAdvancedOpen && (
                  <div className="advanced-fields">
                    <div>
                      <label className="field-label" htmlFor="conn-alias">
                        显示名称（可选）
                      </label>
                      <input
                        id="conn-alias"
                        className="field-input"
                        placeholder="例如：GPU 开发机"
                        value={connAlias}
                        onChange={(e) => setConnAlias(e.target.value)}
                      />
                    </div>
                    <div className="connect-row-even">
                      <div>
                        <label className="field-label" htmlFor="conn-jump">
                          跳板机 ProxyJump（可选）
                        </label>
                        <input
                          id="conn-jump"
                          className="field-input mono-input"
                          placeholder="bastion@jump.internal"
                          value={connProxyJump}
                          onChange={(e) => setConnProxyJump(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="field-label" htmlFor="conn-keepalive">
                          KeepAlive 间隔（秒）
                        </label>
                        <input
                          id="conn-keepalive"
                          className="field-input mono-input"
                          placeholder="30"
                          value={connKeepAlive}
                          onChange={(e) => setConnKeepAlive(e.target.value)}
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>
              <div className="connect-footer">
                <Dialog.Close asChild>
                  <button type="button" className="connect-cancel">
                    取消
                  </button>
                </Dialog.Close>
                <button
                  type="button"
                  className="connect-submit"
                  disabled={!canSubmitConnection}
                  onClick={() => void submitConnection()}
                >
                  {editingHostId ? '保存修改' : '添加主机'}
                </button>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>

        {/* Create Bot Dialog */}
        <Dialog.Root open={botOpen} onOpenChange={setBotOpen}>
          <Dialog.Portal>
            <Dialog.Overlay className="dialog-overlay" />
            <Dialog.Content className="dialog">
              <div className="dialog-head">
                <div>
                  <Dialog.Title>{activeProject?.kind === 'general' ? '创建 Bot' : '创建 Bot'}</Dialog.Title>
                  <Dialog.Description>
                    {activeProject?.kind === 'general'
                      ? '创建 Bot 到 Bot 库；新建项目时可复制一份到项目中独立使用。'
                      : '在当前项目中创建新的协作 Bot，创建后会自动初始化 SOUL.md 与 MEMORY.md。'}
                  </Dialog.Description>
                </div>
                <Dialog.Close className="icon-btn">
                  <X size={18} />
                </Dialog.Close>
              </div>
              <label className="field-label" htmlFor="new-bot-name">
                名称
              </label>
              <input
                className={`field-input ${newBotNameError ? 'is-invalid' : ''}`}
                id="new-bot-name"
                placeholder="例如：文档助手"
                value={newBotName}
                onChange={(e) => setNewBotName(e.target.value)}
              />
              {newBotNameError && <p className="field-error">{newBotNameError}</p>}
              <label className="field-label choose-label" htmlFor="new-bot-role">
                职责
              </label>
              <input
                className="field-input"
                id="new-bot-role"
                placeholder="例如：维护项目文档"
                value={newBotRole}
                onChange={(e) => setNewBotRole(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleCreateBot()
                }}
              />
              <BotWorkingDirField
                id="new-bot-cwd"
                className="choose-label"
                value={newBotCwd}
                projectRootPath={activeProject?.rootPath}
                host={projectExecHost}
                onPickLocalDir={() => store.pickDataDir()}
                onChange={setNewBotCwd}
                onSubmitEnter={() => void handleCreateBot()}
              />
              <div className="feature-field-title choose-label">
                <span>运行配置</span>
              </div>
              <ModelFields
                key={`${effectiveProjectId}:${activeProject?.hostId ?? 'local'}`}
                prefix="new-bot"
                engine={newBotEngine}
                model={newBotModel}
                availableEngines={availableEngines}
                dynamicModels={modelsByEngine[newBotEngine]}
                onEngine={(engine) => {
                  setNewBotEngine(engine)
                  setNewBotModel('')
                }}
                onModel={setNewBotModel}
              />
              <div className="field-label choose-label">基础头像与配件</div>
              <div className="logo-picker">
                <span className="avatar-shell">
                  {newBotLogo ? (
                    <img className="avatar-image" src={newBotLogo} alt="" />
                  ) : (
                    <GeneratedAvatar preset={newBotSeed} />
                  )}
                  {(() => {
                    const Badge = accessories.find((a) => a.id === newBotAccessory)?.icon
                    return Badge ? (
                      <span className={`avatar-badge accessory-badge accessory-${newBotAccessory}`}>
                        <Badge size={13} strokeWidth={2.4} />
                      </span>
                    ) : null
                  })()}
                </span>
                <label className="button-secondary upload-button">
                  <Upload size={15} /> 上传图片
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(e) => {
                      readLogo(e.target.files?.[0], setNewBotLogo)
                      e.target.value = ''
                    }}
                  />
                </label>
                {newBotLogo && (
                  <button className="text-button" onClick={() => setNewBotLogo('')}>
                    使用生成头像
                  </button>
                )}
              </div>
              <AvatarChoices
                selected={newBotLogo ? undefined : newBotSeed}
                onSelect={(seed) => {
                  setNewBotSeed(seed)
                  setNewBotLogo('')
                }}
              />
              {logoError && <p className="logo-error">{logoError}</p>}
              <div className="accessory-list">
                {accessories.map((a) => (
                  <button
                    key={a.id}
                    title={a.label}
                    aria-label={a.label}
                    aria-pressed={newBotAccessory === a.id}
                    className={`accessory-option accessory-${a.id} ${newBotAccessory === a.id ? 'chosen-accessory' : ''}`}
                    onClick={() => setNewBotAccessory(a.id)}
                  >
                    {a.icon ? <a.icon size={19} strokeWidth={2.2} /> : <X size={16} />}
                  </button>
                ))}
              </div>
              <div className="dialog-actions">
                <Dialog.Close asChild>
                  <button className="button-secondary">取消</button>
                </Dialog.Close>
                <button
                  className="button-primary"
                  disabled={!newBotName.trim() || Boolean(newBotNameError)}
                  onClick={() => void handleCreateBot()}
                >
                  创建并私聊 <ArrowRight size={16} />
                </button>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>

        {/* Direct Chat Picker Dialog */}
        <Dialog.Root open={directOpen} onOpenChange={setDirectOpen}>
          <Dialog.Portal>
            <Dialog.Overlay className="dialog-overlay" />
            <Dialog.Content className="dialog">
              <div className="dialog-head">
                <div>
                  <Dialog.Title>发起私聊</Dialog.Title>
                  <Dialog.Description>选择一个 Bot 开始聊天。</Dialog.Description>
                </div>
                <Dialog.Close className="icon-btn">
                  <X size={18} />
                </Dialog.Close>
              </div>
              <div className="direct-list">
                {Object.values(people)
                  .filter((p) => p.id !== 'me' && projectBotIdSet.has(p.id))
                  .map((p) => (
                    <button key={p.id} onClick={() => void startDirect(p.id)}>
                      <Avatar id={p.id} />
                      <span>
                        <strong>{p.name}</strong>
                        <small>{p.role}</small>
                      </span>
                      <ArrowRight size={16} />
                    </button>
                  ))}
                {projectBotIds.length === 0 && <p>还没有 Bot，先创建一个吧。</p>}
              </div>
              <div className="dialog-actions">
                <button
                  className="button-secondary"
                  onClick={() => {
                    setDirectOpen(false)
                    setBotOpen(true)
                  }}
                >
                  <Plus size={16} /> {activeProject?.kind === 'general' ? '创建 Bot' : '创建 Bot'}
                </button>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
        {composerLightbox && (
          <ImageLightbox
            src={composerLightbox.src}
            name={composerLightbox.name}
            onClose={() => setComposerLightbox(null)}
          />
        )}
        </div>
      </div>
    </PeopleContext.Provider>
  )
}
