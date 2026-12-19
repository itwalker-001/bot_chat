import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import * as Dialog from '@radix-ui/react-dialog'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import * as Popover from '@radix-ui/react-popover'
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Clock,
  Code2,
  Columns2,
  Copy,
  Eye,
  EyeOff,
  ArrowUp,
  ArrowUpRight,
  ListPlus,
  FileDiff,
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
import type { GitChangeEntry, GitDiscardItem, GitStatusSummary } from '@shared/git-changes'
import { MAX_ATTACHMENT_BYTES, formatAttachmentSize } from '@shared/attachment-limits'
import { decodeMessageClipboardHtml } from '@shared/message-clipboard'
import {
  DEFAULT_PROJECT_ID,
  SKILL_CURATOR_BOT_ID,
  SKILL_CURATOR_PROJECT_ID,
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
import { resolveBotWorkingDir, tabDirectory } from '@shared/bot-cwd'
import { newDirectTab } from '@shared/new-direct-tab'
import { matchGroupRouteCards } from '@shared/group-route-match'
import { isBrowserFileLink, parseFileLink } from '@shared/file-links'
import { collectChatInputHistory, stepInputHistory, type InputHistoryCursor } from './store/input-history'
import { EMPTY_MESSAGES } from './store/message-buckets'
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
import { customThinkingLabel, displayModel, EngineIcon, ModelFields } from './components/ModelFields'
import { BotDocDialog } from './components/BotDocDialog'
import { RemoteDirectoryDialog } from './components/RemoteDirectoryDialog'
import { FilePreviewDialog } from './components/FilePreviewDialog'
import { CreateProjectDialog, ProjectMemoryDialog, ProjectSettingsDialog } from './components/ProjectDialogs'
import { ProjectRailList } from './components/ProjectRailList'
import { DirectTabList } from './components/DirectTabList'
import { BotLibraryIcon, SkillsLibraryIcon } from './components/RailLibraryIcons'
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
import { TerminalSlot, TerminalTab } from './components/TerminalTab'
import { PiRelaySettings } from './components/PiRelaySettings'
import { BotProfileTextField } from './components/BotProfileTextField'
import { ComposerStatusBar } from './components/ComposerStatusBar'
import { BtwButton, BtwPanel, btwCommand, useBtw } from './components/BtwPanel'
import { AppSettingsDialog } from './components/AppSettingsDialog'
import { BotSkillsDialog, ConfirmDialog, type ConfirmDialogState } from './components/BotSkillsDialog'
import { SkillLibraryView } from './components/SkillLibraryView'
import { ConversationSidebar } from './components/ConversationSidebar'
import { DetailsSidebar } from './components/DetailsSidebar'
import { GitChangesSidebar, getGitEntryKey } from './components/GitChangesSidebar'
import { GitDiffPane, type GitDiffPaneState } from './components/GitDiffPane'
import { RemoteHostDialogs } from './components/RemoteHostDialogs'
import { WorkspaceEntityDialogs } from './components/WorkspaceEntityDialogs'
import { useWorkspaceStore } from './store/useWorkspaceStore'
import { Tooltip } from './components/Tooltip'

const INITIAL_RENDER_WINDOW = 24
const RENDER_WINDOW_STEP = 24

const hostSqliteDisplayPath = (hostId: string, dataDir: string) =>
  `${dataDir.replace(/[\\/]+$/, '')}/hosts/${hostId}/bot-chat.sqlite`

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
    messagesByBucket,
    lastMessageSummaryByConv,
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
    remoteProxyBySession,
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
  const btw = useBtw(directTabs)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [pickedElements, setPickedElements] = useState<Record<string, Array<PickedWebElement & { id: string }>>>({})
  const [pendingAttachments, setPendingAttachments] = useState<Record<string, MessageAttachment[]>>({})
  const [composerLightbox, setComposerLightbox] = useState<{ src: string; name: string } | null>(null)
  const [dragOverKey, setDragOverKey] = useState<string | null>(null)
  const [attachmentNotice, setAttachmentNotice] = useState<{ key: string; text: string } | null>(null)
  const attachmentNoticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [showMembers, setShowMembers] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('bot-chat-details-open')
      return saved === null ? true : saved === 'true'
    } catch {
      return true
    }
  })

  useEffect(() => {
    try {
      localStorage.setItem('bot-chat-details-open', String(showMembers))
    } catch {
      // ignore
    }
  }, [showMembers])
  const [showGitChanges, setShowGitChanges] = useState(false)
  const [gitStatusSummary, setGitStatusSummary] = useState<GitStatusSummary | null>(null)
  const [gitStatusLoading, setGitStatusLoading] = useState(false)
  const [gitActionBusy, setGitActionBusy] = useState(false)
  const [gitDiffRefreshTick, setGitDiffRefreshTick] = useState(0)
  const [gitDiffPane, setGitDiffPane] = useState<GitDiffPaneState>({
    open: false,
    scopeKey: '',
    mode: 'single',
    title: '',
    entries: [],
    activeKey: null,
  })
  const [gitDiffWidth, setGitDiffWidth] = useState(560)
  const [isResizingGitDiff, setIsResizingGitDiff] = useState(false)
  const [browserState, setBrowserState] = useState<{
    open: boolean
    tabs: BrowserPreviewTab[]
    activeTabId: string
  }>({ open: false, tabs: [], activeTabId: '' })
  const [browserWidth, setBrowserWidth] = useState(520)
  const [isResizingBrowser, setIsResizingBrowser] = useState(false)
  const favorites = useWorkspaceStore((s) => s.favorites)
  const favoriteMessageIds = useMemo(() => new Set(favorites.map((f) => f.messageId)), [favorites])
  const [botDetailTab, setBotDetailTab] = useState<'info' | 'appearance' | 'favorites'>('info')
  const [focusedPane, setFocusedPane] = useState<'primary' | 'secondary'>('primary')
  const [editingTabId, setEditingTabId] = useState<string | null>(null)
  const [editingTabTitle, setEditingTabTitle] = useState('')
  const [tabMenu, setTabMenu] = useState<{ botId: string; tabId: string; x: number; y: number } | null>(null)
  const tabMenuRef = useRef<HTMLDivElement | null>(null)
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
  const [compactingTabs, setCompactingTabs] = useState<Record<string, boolean>>({})
  const [renderLimitByBucket, setRenderLimitByBucket] = useState<Record<string, number>>({})
  const renderLimitByBucketRef = useRef(renderLimitByBucket)
  renderLimitByBucketRef.current = renderLimitByBucket
  const [retryingGroupBots, setRetryingGroupBots] = useState<Record<string, boolean>>({})
  const [retryError, setRetryError] = useState('')
  const [syncedMsgIds, setSyncedMsgIds] = useState<Record<string, boolean>>({})

  // Dialog states
  const [profileOpen, setProfileOpen] = useState(false)
  const [hostsOpen, setHostsOpen] = useState(false)
  const [relayOpen, setRelayOpen] = useState(false)
  const [connectOpen, setConnectOpen] = useState(false)
  const [editingHost, setEditingHost] = useState<HostConfig | null>(null)

  const [createOpen, setCreateOpen] = useState(false)
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null)
  const [docModalOpen, setDocModalOpen] = useState(false)
  const [filePreview, setFilePreview] = useState<FilePreviewInput | null>(null)
  const [docModalKind, setDocModalKind] = useState<'soul' | 'memory'>('soul')
  const [skillsModalOpen, setSkillsModalOpen] = useState(false)
  const [skillLibraryOpen, setSkillLibraryOpen] = useState(false)
  const [toolPolicyModalOpen, setToolPolicyModalOpen] = useState(false)
  const [createProjectOpen, setCreateProjectOpen] = useState(false)
  const [projectSettingsOpen, setProjectSettingsOpen] = useState(false)
  const [projectMemoryOpen, setProjectMemoryOpen] = useState(false)
  const [botSkills, setBotSkills] = useState<{ skillsDir: string; remoteSkillsDir?: string; skills: BotSkillInfo[] }>({
    skillsDir: '',
    skills: [],
  })
  const [botSkillsById, setBotSkillsById] = useState<Record<string, BotSkillInfo[]>>({})
  const botSkillsInFlightRef = useRef<Set<string>>(new Set())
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

  function handleRequestCompactContext(convId: string, tab: DirectTab, botId: string) {
    if (compactingTabs[tab.id]) return
    setConfirmDialog({
      title: '手动压缩上下文',
      description: '将对当前会话的历史上下文进行压缩摘要以释放上下文窗口，不会删除左侧聊天记录。确定现在压缩吗？',
      confirmLabel: '确认压缩',
      confirmTone: 'primary',
      onConfirm: async () => {
        setCompactingTabs((prev) => ({ ...prev, [tab.id]: true }))
        setSendWarning('')
        try {
          const res = await window.desktopApi.chat.compact({
            conversationId: convId,
            projectId: tab.projectId ?? activeProjectId,
            botId,
            tabId: tab.id,
          })
          setSendWarning(res.message)
        } catch (err) {
          setSendWarning(err instanceof Error ? err.message : String(err))
        } finally {
          setCompactingTabs((prev) => {
            const next = { ...prev }
            delete next[tab.id]
            return next
          })
        }
      },
    })
  }

  const handleToggleFavorite = useCallback(
    (
      message: Message,
      meta: { projectId: string; botId: string; conversationId: string; tabId?: string },
    ) => {
      const state = useWorkspaceStore.getState()
      const senderName =
        state.people[message.sender]?.name ?? (message.sender === 'me' ? '我' : meta.botId)
      void state.toggleFavorite({
        projectId: meta.projectId,
        botId: meta.botId,
        conversationId: meta.conversationId,
        tabId: meta.tabId,
        messageId: message.id,
        sender: message.sender,
        senderName,
        text: message.text,
        attachments: message.attachments,
      })
    },
    [],
  )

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

  const startResizeGitDiff = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault()
    const startX = e.clientX
    const startWidth = gitDiffWidth
    setIsResizingGitDiff(true)

    const onMove = (ev: MouseEvent) => {
      const maxWidth = Math.max(440, window.innerWidth - 480)
      const nextWidth = Math.min(maxWidth, Math.max(360, startWidth + (startX - ev.clientX)))
      setGitDiffWidth(nextWidth)
    }
    const onUp = () => {
      setIsResizingGitDiff(false)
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
      setBotSkillsById((prev) => ({ ...prev, [botId]: res.skills }))
    } catch {
      setBotSkills({ skillsDir: '', skills: [] })
    } finally {
      setSkillsLoading(false)
    }
  }

  const ensureBotSkillsLoaded = useCallback((botId: string) => {
    if (!botId || botSkillsById[botId] !== undefined || botSkillsInFlightRef.current.has(botId)) return
    botSkillsInFlightRef.current.add(botId)
    void window.desktopApi.workspace
      .listBotSkills(botId)
      .then((res) => {
        setBotSkillsById((prev) => ({ ...prev, [botId]: res.skills }))
      })
      .catch(() => {
        setBotSkillsById((prev) => (prev[botId] !== undefined ? prev : { ...prev, [botId]: [] }))
      })
      .finally(() => {
        botSkillsInFlightRef.current.delete(botId)
      })
  }, [botSkillsById])

  useEffect(() => {
    setBotSkillsById({})
    botSkillsInFlightRef.current.clear()
  }, [activeHostId])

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
  const [directoryPicker, setDirectoryPicker] = useState<{ tab: DirectTab; cwd: string; host: HostConfig } | null>(null)
  const [newBotLogo, setNewBotLogo] = useState('')
  const [newBotAccessory, setNewBotAccessory] = useState<Accessory>('none')
  const [newBotSeed, setNewBotSeed] = useState('beam:moss')
  const [newBotEngine, setNewBotEngine] = useState<EngineId>('pi')
  const [newBotModel, setNewBotModel] = useState('')
  const [logoError, setLogoError] = useState('')

  const bottomRef = useRef<HTMLDivElement>(null)
  const groupScrollRef = useRef<HTMLDivElement>(null)
  const directScrollRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const [terminalSlots, setTerminalSlots] = useState<Record<string, HTMLDivElement>>({})
  const updateTerminalSlot = useCallback((tabId: string, element: HTMLDivElement | null) => {
    setTerminalSlots((slots) => {
      if (element) return slots[tabId] === element ? slots : { ...slots, [tabId]: element }
      if (!slots[tabId]) return slots
      const next = { ...slots }
      delete next[tabId]
      return next
    })
  }, [])
  const groupInputRef = useRef<HTMLTextAreaElement>(null)
  const groupLogoInputRef = useRef<HTMLInputElement>(null)

  const activeHost = hosts.find((h) => h.id === activeHostId) ?? hosts[0]
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? projects[0]
  const projectExecHost = hosts.find((h) => h.id === activeProject?.hostId) ?? hosts.find((h) => h.id === 'local') ?? activeHost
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
    return { streamingConvIds: convIds, streamingTabIds: tabIds, streamingProjectIds: projIds }
  }, [activeStreams, conversations, directTabs])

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
  const visible = useMemo(() => {
    if (!conversation) return EMPTY_MESSAGES
    return messagesByBucket[messageBucketKey(conversation.id)] ?? EMPTY_MESSAGES
  }, [messagesByBucket, conversation])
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

  const focusedTab = isSplit && focusedPane === 'secondary' ? secondaryTab : primaryTab
  const directoryDefaults = { botCwd: people[directBotId]?.cwd, projectRootPath: activeProject?.rootPath }
  const defaultDirectory = resolveBotWorkingDir(directoryDefaults)
  const groupDraftText = conversation?.kind === 'group' ? drafts[conversation.id] ?? '' : ''
  const groupMembers = conversation?.kind === 'group'
    ? conversation.members.filter((id) => id !== 'me' && Boolean(people[id])) : []
  const draftMentionNames = new Set(Array.from(groupDraftText.matchAll(/@([^\s@，。！、]+)/g), (m) => m[1]))
  const draftMentionedBots = groupMembers.filter((id) => draftMentionNames.has(people[id].name))
  const groupBots = draftMentionedBots.length ? draftMentionedBots : groupMembers
  // A multi-Bot group has no single execution directory: show the project's Git context.
  const groupDirectory = resolveBotWorkingDir({
    botCwd: groupBots.length === 1 ? people[groupBots[0]]?.cwd : undefined,
    projectRootPath: activeProject?.rootPath,
  })
  const activeGitCwd = directBotId
    ? resolveBotWorkingDir({ ...directoryDefaults, tabCwd: focusedTab?.cwd }).cwd
    : groupDirectory.hasBoundRoot ? groupDirectory.cwd : ''

  const gitHostId = projectExecHost?.id
  // Git data belongs to the current workspace context, not just the directory.
  const gitScopeKey = JSON.stringify([effectiveProjectId, conversation?.id, activeBotId, gitHostId, activeGitCwd])
  const gitScopeRef = useRef(gitScopeKey)
  gitScopeRef.current = gitScopeKey
  const [gitStatusScope, setGitStatusScope] = useState('')
  const visibleGitStatus = gitStatusScope === gitScopeKey ? gitStatusSummary : null
  const visibleGitDiffPane = gitDiffPane.scopeKey === gitScopeKey
    ? gitDiffPane
    : { ...gitDiffPane, open: false }
  const gitHostReady =
    Boolean(projectExecHost) &&
    (projectExecHost.kind === 'local' || projectExecHost.status === 'connected')

  const refreshGitChanges = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!activeGitCwd || !projectExecHost) {
        setGitStatusSummary(null)
        setGitStatusScope(gitScopeKey)
        return
      }
      if (!gitHostReady) {
        setGitStatusSummary({ isGitRepo: false, entries: [], error: '远程主机未连接' })
        setGitStatusScope(gitScopeKey)
        return
      }
      if (!opts?.silent) setGitStatusLoading(true)
      try {
        const res = await window.desktopApi.git.statusSummary(activeGitCwd, gitHostId)
        if (gitScopeRef.current !== gitScopeKey) return
        setGitStatusScope(gitScopeKey)
        setGitStatusSummary(res)
        setGitDiffPane((prev) => {
          if (!prev.open || prev.scopeKey !== gitScopeKey) return prev
          if (prev.mode === 'single' && prev.activeKey) {
            const matched = res.entries.find((e) => getGitEntryKey(e) === prev.activeKey)
            return matched ? { ...prev, entries: [matched] } : { ...prev, entries: [] }
          }
          if (prev.mode === 'all') {
            const prevPaths = new Set(prev.entries.map((e) => getGitEntryKey(e)))
            const nextEntries = res.entries.filter((e) => prevPaths.has(getGitEntryKey(e)))
            return { ...prev, entries: nextEntries }
          }
          return prev
        })
        setGitDiffRefreshTick((n) => n + 1)
      } catch (err) {
        if (gitScopeRef.current !== gitScopeKey) return
        setGitStatusScope(gitScopeKey)
        setGitStatusSummary({
          isGitRepo: false,
          entries: [],
          error: err instanceof Error ? err.message : '读取 Git 状态失败',
        })
      } finally {
        if (!opts?.silent && gitScopeRef.current === gitScopeKey) setGitStatusLoading(false)
      }
    },
    [activeGitCwd, gitHostReady, gitHostId, projectExecHost, gitScopeKey],
  )

  useEffect(() => {
    setGitStatusLoading(false)
    setGitDiffPane((prev) => prev.open && prev.scopeKey !== gitScopeKey ? { ...prev, open: false } : prev)
    void refreshGitChanges({ silent: true })
  }, [gitScopeKey, refreshGitChanges])

  // Auto-refresh git status when any streaming turn completes
  const prevStreamCountRef = useRef(0)
  const activeStreamCount = Object.keys(activeStreams).length
  useEffect(() => {
    if (prevStreamCountRef.current > activeStreamCount) {
      void refreshGitChanges({ silent: true })
    }
    prevStreamCountRef.current = activeStreamCount
  }, [activeStreamCount, refreshGitChanges])

  const handleOpenFileDiff = useCallback((entry: GitChangeEntry) => {
    setBrowserState((b) => (b.open ? { ...b, open: false } : b))
    setGitDiffPane({
      open: true,
      scopeKey: gitScopeKey,
      mode: 'single',
      title: entry.path,
      entries: [entry],
      activeKey: getGitEntryKey(entry),
    })
  }, [gitScopeKey])

  const handleOpenAllDiffs = useCallback((entries: GitChangeEntry[], title: string) => {
    setBrowserState((b) => (b.open ? { ...b, open: false } : b))
    setGitDiffPane({
      open: true,
      scopeKey: gitScopeKey,
      mode: 'all',
      title,
      entries,
      activeKey: null,
    })
  }, [gitScopeKey])

  const handleStageGitPaths = useCallback(
    async (paths: string[]) => {
      if (!activeGitCwd || paths.length === 0) return
      setGitActionBusy(true)
      try {
        await window.desktopApi.git.stageFiles({ cwd: activeGitCwd, paths, hostId: gitHostId })
        await refreshGitChanges({ silent: true })
      } finally {
        setGitActionBusy(false)
      }
    },
    [activeGitCwd, gitHostId, refreshGitChanges],
  )

  const handleUnstageGitPaths = useCallback(
    async (paths: string[]) => {
      if (!activeGitCwd || paths.length === 0) return
      setGitActionBusy(true)
      try {
        await window.desktopApi.git.unstageFiles({ cwd: activeGitCwd, paths, hostId: gitHostId })
        await refreshGitChanges({ silent: true })
      } finally {
        setGitActionBusy(false)
      }
    },
    [activeGitCwd, gitHostId, refreshGitChanges],
  )

  const handleDiscardGitItems = useCallback(
    async (items: GitDiscardItem[]) => {
      if (!activeGitCwd || items.length === 0) return
      setGitActionBusy(true)
      try {
        await window.desktopApi.git.discardFiles({ cwd: activeGitCwd, items, hostId: gitHostId })
        await refreshGitChanges({ silent: true })
      } finally {
        setGitActionBusy(false)
      }
    },
    [activeGitCwd, gitHostId, refreshGitChanges],
  )

  const gitChangeCount = visibleGitStatus?.entries.length ?? 0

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
      input: {
        bucket: string
        totalLoaded: number
        conversationId: string
        tabId?: string
        defaultTabId?: string
        beforeMessageId?: string
      },
    ) => {
      const prevHeight = container?.scrollHeight ?? 0
      const prevTop = container?.scrollTop ?? 0
      const currentLimit = renderLimitByBucketRef.current[input.bucket] ?? INITIAL_RENDER_WINDOW
      if (input.totalLoaded > currentLimit) {
        setRenderLimitByBucket((prev) => ({
          ...prev,
          [input.bucket]: (prev[input.bucket] ?? INITIAL_RENDER_WINDOW) + RENDER_WINDOW_STEP,
        }))
        if (container) {
          requestAnimationFrame(() => {
            const delta = container.scrollHeight - prevHeight
            if (delta > 0) container.scrollTop = prevTop + delta
          })
        }
        return
      }
      if (!input.beforeMessageId) return
      const added = await useWorkspaceStore.getState().loadOlderMessages({
        conversationId: input.conversationId,
        tabId: input.tabId,
        defaultTabId: input.defaultTabId,
        beforeMessageId: input.beforeMessageId,
      })
      if (added > 0) {
        setRenderLimitByBucket((prev) => ({
          ...prev,
          [input.bucket]: (prev[input.bucket] ?? INITIAL_RENDER_WINDOW) + added,
        }))
        if (container) {
          requestAnimationFrame(() => {
            const delta = container.scrollHeight - prevHeight
            if (delta > 0) container.scrollTop = prevTop + delta
          })
        }
      }
    },
    [],
  )

  const primaryTabMsgs =
    conversation?.kind === 'direct' && primaryTab?.id
      ? (messagesByBucket[messageBucketKey(conversation.id, primaryTab.id)] ?? EMPTY_MESSAGES)
      : EMPTY_MESSAGES
  const secondaryTabMsgs =
    conversation?.kind === 'direct' && secondaryTab?.id
      ? (messagesByBucket[messageBucketKey(conversation.id, secondaryTab.id)] ?? EMPTY_MESSAGES)
      : EMPTY_MESSAGES

  // Instant jump to bottom when opening a conversation, switching tabs, or sending/receiving a new message
  const lastVisibleMessageId =
    conversation?.kind === 'direct'
      ? `${primaryTabMsgs.at(-1)?.id ?? ''}|${secondaryTabMsgs.at(-1)?.id ?? ''}`
      : (visible.at(-1)?.id ?? '')

  // Reset expanded render windows for inactive buckets when switching conversations/tabs
  // so revisiting a huge thread always mounts quickly with the latest window first.
  useEffect(() => {
    const activeBuckets = new Set<string>()
    if (conversation?.kind === 'direct') {
      if (primaryTab?.id) activeBuckets.add(messageBucketKey(conversation.id, primaryTab.id))
      if (secondaryTab?.id) activeBuckets.add(messageBucketKey(conversation.id, secondaryTab.id))
    } else if (conversation?.id) {
      activeBuckets.add(messageBucketKey(conversation.id))
    }
    setRenderLimitByBucket((prev) => {
      const entries = Object.entries(prev).filter(([bucket]) => activeBuckets.has(bucket))
      return entries.length === Object.keys(prev).length ? prev : Object.fromEntries(entries)
    })
  }, [conversation?.id, conversation?.kind, primaryTab?.id, secondaryTab?.id])
  useEffect(() => {
    const scrollToBottom = () => {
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
    }
    scrollToBottom()
    let raf2 = 0
    const raf1 = requestAnimationFrame(() => {
      scrollToBottom()
      raf2 = requestAnimationFrame(scrollToBottom)
    })
    return () => {
      cancelAnimationFrame(raf1)
      if (raf2) cancelAnimationFrame(raf2)
    }
  }, [conversation?.id, conversation?.kind, primaryTab?.id, secondaryTab?.id, lastVisibleMessageId])

  // Follow streaming output smoothly when user is already near the bottom
  const formatStreamTick = (msg: Message | undefined) =>
    msg ? `${msg.id}:${msg.text.length}:${msg.tools?.length ?? 0}` : ''
  const streamingTick =
    conversation?.kind === 'direct'
      ? `${formatStreamTick(primaryTabMsgs.at(-1))}|${formatStreamTick(secondaryTabMsgs.at(-1))}`
      : formatStreamTick(visible.at(-1))
  useEffect(() => {
    if (!streamingTick || streamingTick === '|') return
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
      if (activeEl?.closest('.xterm, .terminal-pane, .btw-panel, .btw-toggle')) return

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

  useEffect(() => {
    if (!tabMenu) return
    const onPointerDown = (e: MouseEvent) => {
      if (tabMenuRef.current && !tabMenuRef.current.contains(e.target as Node)) setTabMenu(null)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTabMenu(null)
    }
    const closeMenu = () => setTabMenu(null)
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', closeMenu)
    window.addEventListener('blur', closeMenu)
    document.addEventListener('scroll', closeMenu, true)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', closeMenu)
      window.removeEventListener('blur', closeMenu)
      document.removeEventListener('scroll', closeMenu, true)
    }
  }, [tabMenu])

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
          <Tooltip content="最小化"><button
            type="button"
            className="window-ctrl-btn"
            aria-label="最小化"
            onClick={() => void window.desktopApi.window.minimize()}
          >
            <Minus size={14} strokeWidth={1.75} />
          </button></Tooltip>
          <Tooltip content={winMaximized ? '还原窗口' : '最大化'}><button
            type="button"
            className="window-ctrl-btn"
            aria-label={winMaximized ? '还原窗口' : '最大化'}
            onClick={() => void window.desktopApi.window.toggleMaximize()}
          >
            {winMaximized ? <Copy size={12} strokeWidth={1.75} /> : <Square size={12} strokeWidth={1.75} />}
          </button></Tooltip>
          <Tooltip content="关闭"><button
            type="button"
            className="window-ctrl-btn is-close"
            aria-label="关闭"
            onClick={() => void window.desktopApi.window.close()}
          >
            <X size={15} strokeWidth={1.75} />
          </button></Tooltip>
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
    setBotDetailTab('info')
    setFocusedPane('primary')
    setEditingTabId(null)
    setMentionOpen(false)
    setMentionIndex(0)
    setSendWarning('')
  }

  function openConnectModal() {
    setEditingHost(null)
    setConnectOpen(true)
  }

  function openEditHostModal(host: HostConfig) {
    setEditingHost(host)
    setConnectOpen(true)
  }

  async function setTabDirectory(tab: DirectTab, cwd?: string, branch?: string) {
    const latest = useWorkspaceStore.getState().directTabs.find((t) => t.id === tab.id)
    if (!latest && tab.id !== defaultTabId(tab.botId, tab.projectId ?? effectiveProjectId)) return
    await store.upsertTab({ ...(latest ?? tab), ...tabDirectory(cwd, branch) })
  }

  async function pickTabDirectory(tab: DirectTab, cwd: string) {
    if (projectExecHost.kind === 'remote') {
      setDirectoryPicker({ tab, cwd, host: projectExecHost })
      return
    }
    const selected = await store.pickDataDir()
    if (selected) await setTabDirectory(tab, selected)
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
    const newTab = newDirectTab(botId, effectiveProjectId, kind, people[botId], sourceTab, overrides)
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

  async function handleCloseTabBatch(botId: string, tabId: string, mode: 'left' | 'right' | 'others') {
    const visibleTabs = getBotTabs(botId, effectiveProjectId)
    const index = visibleTabs.findIndex((t) => t.id === tabId)
    if (index < 0) return
    const closing =
      mode === 'left'
        ? visibleTabs.slice(0, index)
        : mode === 'right'
          ? visibleTabs.slice(index + 1)
          : visibleTabs.filter((t) => t.id !== tabId)
    if (!closing.length) return
    const closingIds = closing.map((t) => t.id)
    const closingSet = new Set(closingIds)
    const remaining = visibleTabs.filter((t) => !closingSet.has(t.id))
    if (!remaining.length) return
    const busyCount = closingIds.filter((id) => streamingTabIds.has(id)).length
    if (busyCount > 0 && !window.confirm(`有 ${busyCount} 个标签页正在生成回复，确定要关闭吗？`)) return
    const pKey = directPaneKey(effectiveProjectId, botId)
    const cur = paneState[pKey] ?? { activeTabId: remaining[0].id, splitTabId: null }
    const nextActive = remaining.some((t) => t.id === cur.activeTabId) ? cur.activeTabId : tabId
    const nextSplit =
      cur.splitTabId && cur.splitTabId !== nextActive && remaining.some((t) => t.id === cur.splitTabId)
        ? cur.splitTabId
        : null
    if (!nextSplit) setFocusedPane('primary')
    setDrafts((ds) => {
      const next = { ...ds }
      for (const id of closingIds) delete next[id]
      return next
    })
    for (const id of closingIds) resetInputHistory(id)
    await store.closeTabs(botId, closingIds, pKey, { activeTabId: nextActive, splitTabId: nextSplit })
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

  function showAttachmentNotice(key: string, text: string) {
    if (attachmentNoticeTimer.current) clearTimeout(attachmentNoticeTimer.current)
    setAttachmentNotice({ key, text })
    attachmentNoticeTimer.current = setTimeout(() => setAttachmentNotice(null), 6000)
  }

  async function addFilesToComposer(key: string, files: File[]) {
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
          name: file.name || (file.type.startsWith('image/') ? `screenshot-${Date.now()}.png` : `file-${Date.now()}`),
          mimeType: file.type || 'application/octet-stream',
          base64,
        })
        saved.push(att)
      } catch {
        failed.push(displayName)
      }
    }
    const notices: string[] = []
    if (tooLarge.length) notices.push(`拖拽或粘贴时，单个文件不能超过 ${formatAttachmentSize(MAX_ATTACHMENT_BYTES)}。如需添加，请点击附件按钮选择。已跳过：${tooLarge.join('、')}`)
    if (failed.length) notices.push(`读取失败：${failed.join('、')}`)
    if (notices.length) showAttachmentNotice(key, notices.join('；'))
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

  function insertTextAtCursor(key: string, inputEl: HTMLTextAreaElement, insertText: string) {
    if (!insertText) return
    const start = inputEl.selectionStart ?? inputEl.value.length
    const end = inputEl.selectionEnd ?? start
    const nextValue = `${inputEl.value.slice(0, start)}${insertText}${inputEl.value.slice(end)}`
    const nextCursor = start + insertText.length
    setDrafts((ds) => ({ ...ds, [key]: nextValue }))
    resetInputHistory(key)
    requestAnimationFrame(() => {
      inputEl.focus()
      inputEl.setSelectionRange(nextCursor, nextCursor)
    })
  }

  function handleComposerPaste(key: string, e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const html = e.clipboardData?.getData('text/html') ?? ''
    const decoded = decodeMessageClipboardHtml(html)
    if (decoded && decoded.attachments.length > 0) {
      e.preventDefault()
      const stamp = Date.now()
      const restored = decoded.attachments.map((att, idx) => ({
        ...att,
        id: `${att.id}-paste-${stamp}-${idx}`,
      }))
      setPendingAttachments((prev) => ({
        ...prev,
        [key]: [...(prev[key] ?? []), ...restored],
      }))
      const pasteText = e.clipboardData?.getData('text/plain') || decoded.text || ''
      if (pasteText) {
        insertTextAtCursor(key, e.currentTarget, pasteText)
      }
      return
    }

    const items = Array.from(e.clipboardData?.items ?? [])
    const files = items
      .filter((it) => it.kind === 'file')
      .map((it) => it.getAsFile())
      .filter((f): f is File => Boolean(f))
    if (files.length > 0) {
      e.preventDefault()
      void addFilesToComposer(key, files)
      const plainText = e.clipboardData?.getData('text/plain') ?? ''
      if (plainText && !files.some((f) => f.name && f.name === plainText.trim())) {
        insertTextAtCursor(key, e.currentTarget, plainText)
      }
    }
  }

  function renderPendingAttachments(key: string) {
    const list = pendingAttachments[key] ?? []
    const notice = attachmentNotice?.key === key ? attachmentNotice.text : null
    if (!list.length && !notice) return null
    return (
      <>
      {notice && (
        <div className="composer-attach-notice" role="alert">
          <span>{notice}</span>
          <button type="button" aria-label="关闭提示" onClick={() => setAttachmentNotice(null)}><X size={11} /></button>
        </div>
      )}
      <div className="composer-attachments">
        {list.map((att) => (
          <div className={`composer-attach-item ${att.kind === 'image' ? 'is-image' : ''}`} key={att.id}>
            {att.kind === 'image' && att.previewDataUrl ? (
              <Tooltip content={`点击查看大图：${att.name}`}><button
                type="button"
                className="composer-attach-img-btn"
                onClick={() => setComposerLightbox({ src: att.previewDataUrl!, name: att.name })}
              >
                <img src={att.previewDataUrl} alt={att.name} />
              </button></Tooltip>
            ) : (
              <Tooltip content={att.name}><span className="composer-attach-file" >
                <FileText size={13} />
                <span>{att.name}</span>
              </span></Tooltip>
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
      </>
    )
  }

  function renderPickedElements(key: string) {
    const elements = pickedElements[key]
    if (!elements?.length) return null
    return (
      <div className="composer-elements" aria-label="待发送网页元素">
        {elements.map((element) => (
          <Tooltip key={element.id} content={`${element.pageUrl}\n${element.selector}`}><span className="composer-element-chip">
            <MousePointer2 size={12} />
            <span>{element.tagName} · {element.text || element.selector}</span>
            <button type="button" aria-label={`移除网页元素 ${element.tagName}`}
              onClick={() => setPickedElements((items) => ({ ...items, [key]: (items[key] ?? []).filter((item) => item.id !== element.id) }))}>
              <X size={12} />
            </button>
          </span></Tooltip>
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

  function matchSkillMentionQuery(skill: { name: string; description?: string }, rawQuery: string): boolean {
    const trimmed = rawQuery.trim().toLowerCase()
    if (!trimmed) return true
    if ('skill'.startsWith(trimmed) || '技能'.startsWith(trimmed)) return true
    const stripped = trimmed.replace(/^(?:skill|技能)[:：]?/u, '').trim()
    if (!stripped) return true
    return (
      skill.name.toLowerCase().includes(stripped) ||
      (skill.description?.toLowerCase().includes(stripped) ?? false)
    )
  }

  function insertSkillMention(key: string, skillName: string, isGroup: boolean) {
    const current = drafts[key] ?? ''
    const next = current.replace(/@[^@\s]*$/u, `@skill:${skillName} `)
    setDrafts((ds) => ({ ...ds, [key]: next }))
    resetInputHistory(key)
    if (isGroup) {
      setMentionOpen(false)
      setMentionIndex(0)
      requestAnimationFrame(() => {
        const input = groupInputRef.current
        input?.focus()
        input?.setSelectionRange(next.length, next.length)
      })
    } else {
      setDirectMentionTabId(null)
      setDirectMentionIndex(0)
      requestAnimationFrame(() => {
        const input = directInputRefs.current[key]
        input?.focus()
        input?.setSelectionRange(next.length, next.length)
      })
    }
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
          <Tooltip key={host.id} content={`本轮临时授权目标主机：${host.name} (${host.address || host.host || ''})\n发送时生成临时 SSH/SCP 句柄并在本轮结束后自动销毁，点击 × 解除关联`}><span
            className="composer-host-chip"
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
          </span></Tooltip>
        ))}
      </div>
    )
  }

  function editQueuedMessage(item: (typeof sendQueue)[number]) {
    if (item.status === 'sending') return
    const key = item.input.tabId ?? item.input.conversationId
    store.cancelQueuedMessage(item.id)
    if (item.input.text) {
      setDrafts((ds) => {
        const existing = ds[key] ?? ''
        const next = existing.trim() ? `${item.input.text}\n${existing}` : item.input.text
        return { ...ds, [key]: next }
      })
      resetInputHistory(key)
    }
    if (item.input.attachments?.length) {
      setPendingAttachments((prev) => {
        const existing = prev[key] ?? []
        const seen = new Set(existing.map((a) => a.id))
        const merged = [...existing, ...item.input.attachments!.filter((a) => !seen.has(a.id))]
        return { ...prev, [key]: merged }
      })
    }
    if (item.input.targetHostIds?.length) {
      setSelectedTargetHosts((prev) => {
        const existing = prev[key] ?? []
        const merged = Array.from(new Set([...existing, ...item.input.targetHostIds!]))
        return { ...prev, [key]: merged }
      })
    }
    if (!item.input.tabId && item.input.pinnedArtifacts?.length) {
      setPinnedArtifacts((prev) => {
        const existing = prev[item.input.conversationId] ?? []
        const seen = new Set(existing.map((a) => a.id))
        const merged = [...existing, ...item.input.pinnedArtifacts!.filter((a) => !seen.has(a.id))]
        return { ...prev, [item.input.conversationId]: merged }
      })
    }
    requestAnimationFrame(() => {
      const input = item.input.tabId ? directInputRefs.current[item.input.tabId] : groupInputRef.current
      if (!input) return
      input.focus()
      const pos = input.value.length
      input.setSelectionRange(pos, pos)
    })
  }

  function renderSendQueue(conversationId: string, tabId?: string) {
    const queue = sendQueue.filter((q) => q.hostId === activeHostId &&
      q.input.conversationId === conversationId && q.input.tabId === tabId &&
      q.status !== 'sending')
    if (!queue.length) return null
    const hasWaiting = queue.some((q) => q.status === 'waiting')
    return (
      <div className="composer-queue" role="region" aria-label="待发送消息">
        <div className="composer-queue-head">
          {hasWaiting ? <ActivitySpinner size={12} /> : <AlertCircle size={12} className="is-error-icon" />}
          <span>
            {hasWaiting
              ? `待发送 ${queue.length} 条 · 当前回复结束后按顺序发送`
              : `发送失败 ${queue.length} 条 · 可重试或退回编辑`}
          </span>
        </div>
        <div className="composer-queue-list">
          {queue.map((item, index) => (
            <div className="composer-queue-item" key={item.id}>
              <span className="composer-queue-index">{index + 1}</span>
              <Tooltip content={item.error || item.input.text}><span className="composer-queue-text" >
                {item.input.text || '附件消息'}
                {item.input.attachments?.length ? `（${item.input.attachments.length} 个附件）` : ''}
              </span></Tooltip>
              <Tooltip content={item.status === 'error' ? (item.error || '发送失败') : '等待中'}>
                <span
                  className={`composer-queue-status is-${item.status}`}
                  aria-label={item.status === 'error' ? '发送失败' : '等待中'}
                >
                  {item.status === 'error' ? <AlertCircle size={13} /> : <Clock size={12} />}
                </span>
              </Tooltip>
              <span className="composer-queue-item-actions">
                {item.status === 'error' && (
                  <Tooltip content="重试发送"><button
                    type="button"
                    className="queue-item-btn is-icon is-primary"
                    aria-label="重试发送"
                    onClick={() => store.retryQueuedMessage(item.id)}
                  ><RotateCw size={12} /></button></Tooltip>
                )}
                <Tooltip content="退回输入框编辑"><button
                  type="button"
                  className="queue-item-btn is-icon"
                  aria-label="退回输入框编辑"
                  onClick={() => editQueuedMessage(item)}
                ><Pencil size={12} /></button></Tooltip>
                <Tooltip content="移除待发送消息"><button
                  type="button"
                  className="queue-item-btn is-icon is-danger"
                  aria-label="移除待发送消息"
                  onClick={() => store.cancelQueuedMessage(item.id)}
                ><X size={12} /></button></Tooltip>
              </span>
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
    if (conversation.kind === 'direct' && tabId && btwCommand.test(draft)) {
      if (attachments.length || elements.length || selectedTargetHosts[key]?.length) {
        setSendWarning('BTW 仅支持文字提问，请移除附件、网页元素和临时授权主机，或使用独立 BTW 输入框。')
        return
      }
      setSendWarning('')
      btw.ask(tabId, draft)
      setDrafts((ds) => ({ ...ds, [key]: '' }))
      resetInputHistory(key)
      setDirectMentionTabId(null)
      return
    }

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
    const tabMessages = messagesByBucket[messageBucketKey(convId, tab.id)] ?? EMPTY_MESSAGES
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
    const isBtw = btwCommand.test(tabDraft.trimStart())
    const memoryMentionQuery = tabDraft.match(/(?:^|[\s，,])@([^\s@]*)$/u)?.[1]
    const memoryOptions = [
      { name: '个人记忆', detail: bot.name },
      ...(activeProject?.kind === 'project' && (!bot.id.startsWith('ga-') || activeProject.id === bot.ownerProjectId)
        ? [{ name: '项目记忆', detail: activeProject.name }] : []),
    ].filter((option) => directMentionTabId === tab.id && memoryMentionQuery !== undefined && option.name.includes(memoryMentionQuery))
    const tabSelectedHostIds = selectedTargetHosts[tab.id] ?? []
    const directSkillOptions = directMentionTabId === tab.id && memoryMentionQuery !== undefined
      ? (botSkillsById[botId] ?? []).filter((skill) => matchSkillMentionQuery(skill, memoryMentionQuery))
      : []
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
      | { kind: 'skill'; skill: BotSkillInfo }
      | { kind: 'memory'; name: string; detail: string }
      | { kind: 'host'; host: (typeof hosts)[number] }
    > = [
      ...directSkillOptions.map((skill) => ({ kind: 'skill' as const, skill })),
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
      if (item.kind === 'skill') {
        insertSkillMention(tab.id, item.skill.name, false)
      } else if (item.kind === 'memory') {
        insertMemoryMention(item.name)
      } else {
        attachTargetHost(tab.id, item.host.id, false)
      }
    }
    const { cwd: effectiveCwd, source } = resolveBotWorkingDir({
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
    const tabThinkingText = customThinkingLabel(tabEngine, tabModel, tabThinkingLevel, modelsByEngine[tabEngine])
    const hasTabSendable = !!tabDraft.trim() || !!pendingAttachments[tab.id]?.length || !!pickedElements[tab.id]?.length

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
              <Tooltip content="关闭分屏"><button
                type="button"
                className="pane-close"
                aria-label="关闭分屏"
                onClick={(e) => {
                  e.stopPropagation()
                  void toggleSplit(botId)
                }}
              >
                <X size={13} />
              </button></Tooltip>
            )}
          </div>
        )}
        {tab.kind === 'terminal' ? (
          <TerminalSlot tabId={tab.id} onSlotChange={updateTerminalSlot} />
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
                const renderLimit = renderLimitByBucket[bucket] ?? INITIAL_RENDER_WINDOW
                const hasHiddenLocal = tabMessages.length > renderLimit
                const firstMsg = tabMessages[0]
                if (!hasHiddenLocal && (!firstMsg || !hasMoreMessages[bucket] || loadingOlderMessages[bucket])) return
                void handleLoadOlderForContainer(el, {
                  bucket,
                  totalLoaded: tabMessages.length,
                  conversationId: conversation.id,
                  tabId: tab.id,
                  defaultTabId: defaultTid,
                  beforeMessageId: firstMsg?.id,
                })
              }}
            >
              <div className="timeline">
                <div className="date-divider">
                  <span>{tab.title}</span>
                </div>
                {(() => {
                  const bucket = messageBucketKey(conversation.id, tab.id)
                  const renderLimit = renderLimitByBucket[bucket] ?? INITIAL_RENDER_WINDOW
                  const hiddenLocalCount = Math.max(0, tabMessages.length - renderLimit)
                  const firstMsg = tabMessages[0]
                  if (hiddenLocalCount === 0 && (!firstMsg || !hasMoreMessages[bucket])) return null
                  const isLoading = Boolean(loadingOlderMessages[bucket])
                  return (
                    <div className="load-older-bar">
                      <button
                        type="button"
                        className="load-older-btn"
                        disabled={isLoading}
                        onClick={() =>
                          void handleLoadOlderForContainer(directScrollRefs.current[tab.id] ?? null, {
                            bucket,
                            totalLoaded: tabMessages.length,
                            conversationId: conversation.id,
                            tabId: tab.id,
                            defaultTabId: defaultTid,
                            beforeMessageId: firstMsg?.id,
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
                {(() => {
                  const bucket = messageBucketKey(conversation.id, tab.id)
                  const renderLimit = renderLimitByBucket[bucket] ?? INITIAL_RENDER_WINDOW
                  const renderedTabMessages =
                    tabMessages.length > renderLimit ? tabMessages.slice(tabMessages.length - renderLimit) : tabMessages
                  const projectGroups = projectConversations.filter((c) => c.kind === 'group')
                  const defaultTargetGroup =
                    (tab.handoff?.sourceGroupId
                      ? projectGroups.find((g) => g.id === tab.handoff?.sourceGroupId)
                      : undefined) ?? projectGroups[0]
                  const tabProjectId = tab.projectId ?? effectiveProjectId
                  return renderedTabMessages.map((m) => {
                  const canSyncToGroup =
                    m.sender !== 'me' && !m.streaming && Boolean(m.text.trim()) && projectGroups.length > 0
                  const isSynced = Boolean(syncedMsgIds[m.id])

                  return (
                    <div className={`message-row ${m.sender === 'me' ? 'mine' : ''}`} key={m.id} data-message-id={m.id}>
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
                          projectId={tabProjectId}
                          conversationId={convId}
                          tabId={tab.id}
                          favoriteBotId={botId}
                          onOpenFile={handleOpenBubbleFile}
                          isFavorited={favoriteMessageIds.has(m.id)}
                          onToggleFavorite={handleToggleFavorite}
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
                          gitCwd={effectiveCwd}
                          gitEntries={effectiveCwd === activeGitCwd ? visibleGitStatus?.entries : undefined}
                          onOpenFileDiff={handleOpenFileDiff}
                          onOpenAllDiffs={handleOpenAllDiffs}
                        />
                      </div>
                    </div>
                  )
                })
                })()}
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
              <BtwPanel btw={btw} tabId={tab.id} onInsert={(body) => {
                setDrafts((prev) => ({ ...prev, [tab.id]: [prev[tab.id], body].filter(Boolean).join('\n\n') }))
                resetInputHistory(tab.id)
                requestAnimationFrame(() => directInputRefs.current[tab.id]?.focus())
              }} />
              <ComposerStatusBar
                tabId={tab.id}
                messages={tabMessages}
                execHostId={projectExecHost.id}
                hostReady={projectExecHost.kind === 'local' || projectExecHost.status === 'connected'}
                cwd={effectiveCwd}
                engine={tabEngine}
                model={tabModel}
                compact={isSplit}
                compactingContext={Boolean(compactingTabs[tab.id])}
                onCompactContext={() => handleRequestCompactContext(convId, tab, botId)}
                directory={{
                  source,
                  defaultCwd: defaultDirectory.cwd,
                  onFollow: () => setTabDirectory(tab),
                  onPick: () => pickTabDirectory(tab, effectiveCwd),
                  onOpenCli: () => openNewTab(botId, 'terminal', pane, { cwd: effectiveCwd, branch: tab.branch }),
                }}
                onBranchChanged={async (nextBranch) => {
                  if (tab.cwd) await setTabDirectory(tab, tab.cwd, nextBranch)
                }}
                onSelectWorktree={async (worktreePath, branch) => {
                  await setTabDirectory(tab, worktreePath, branch)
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
                    const isMentioning = /(?:^|[\s，,])@[^\s@]*$/u.test(value)
                    setDirectMentionTabId(isMentioning ? tab.id : null)
                    setDirectMentionIndex(0)
                    if (isMentioning) ensureBotSkillsLoaded(botId)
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
                      if (isBtw && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        setDrafts((ds) => ({ ...ds, [tab.id]: tabDraft.trimStart().replace(btwCommand, '') }))
                      }
                      setDirectMentionTabId(null)
                      setDirectMentionIndex(0)
                      return
                    }
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      void handleSend(tab.id)
                    }
                  }}
                  placeholder={`在「${tab.title}」发送消息给 ${bot.name}，输入 @ 关联技能、主机或记忆...`}
                />
                {directMentionItems.length > 0 && (
                  <div className="mention-menu" role="listbox" aria-label="快捷提及">
                    {directSkillOptions.length > 0 && (
                      <>
                        <div className="mention-title">专属技能</div>
                        {directSkillOptions.map((skill, sIndex) => {
                          const active = sIndex === Math.min(directMentionIndex, directMentionItems.length - 1)
                          return (
                            <button
                              key={`skill:${skill.name}`}
                              type="button"
                              role="option"
                              aria-selected={active}
                              title={skill.description ? `${skill.name}\n${skill.description}` : skill.name}
                              className={`mention-skill-item${active ? ' mention-active' : ''}`}
                              onMouseEnter={() => setDirectMentionIndex(sIndex)}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => insertSkillMention(tab.id, skill.name, false)}
                            >
                              <span className="mention-skill-icon" aria-hidden="true">
                                <Sparkles size={14} />
                              </span>
                              <span className="mention-skill-name">{skill.name}</span>
                            </button>
                          )
                        })}
                      </>
                    )}
                    {memoryOptions.length > 0 && (
                      <>
                        <div className="mention-title">记忆目标</div>
                        {memoryOptions.map((option, index) => {
                          const flatIndex = directSkillOptions.length + index
                          const active = flatIndex === Math.min(directMentionIndex, directMentionItems.length - 1)
                          return (
                            <button
                              key={`mem:${option.name}`}
                              type="button"
                              role="option"
                              aria-selected={active}
                              className={active ? 'mention-active' : ''}
                              onMouseEnter={() => setDirectMentionIndex(flatIndex)}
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
                          const flatIndex = directSkillOptions.length + memoryOptions.length + hIndex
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
                    <Tooltip content="添加照片或文件"><button
                      type="button"
                      className="composer-attach-btn"
                      aria-label="添加照片或文件"
                      onClick={() => void handlePickComposerAttachments(tab.id)}
                    >
                      <Paperclip size={15} />
                    </button></Tooltip>
                    <span className="composer-hint">Enter 发送 · Shift + Enter 换行</span>
                  </div>
                  <div className="composer-actions">
                    <BtwButton btw={btw} tabId={tab.id} />
                    <Popover.Root key={`${botId}-${tab.id}`}>
                      <Tooltip content={`${engineNames[tabEngine] ?? tabEngine} · 切换适配器、模型与思考等级${tabThinkingText ? `（当前：${tabThinkingText}）` : ''}`}>
                        <Popover.Trigger asChild>
                          <button
                            type="button"
                            className={`composer-model ${!tabModel.trim() ? 'is-unset' : ''}`}
                            aria-label="选择适配器和模型"
                          >
                            <EngineIcon engine={tabEngine} />
                            <span>
                              {displayModel(tabEngine, tabModel, modelsByEngine[tabEngine])}
                            </span>
                            {tabThinkingText && <em className="composer-model-effort">{tabThinkingText}</em>}
                            <ChevronDown size={14} />
                          </button>
                        </Popover.Trigger>
                      </Tooltip>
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
                    {isTabStreaming && (
                      <Tooltip content="停止生成 (Esc)"><button
                        type="button"
                        className="stop-btn is-icon"
                        aria-label="停止生成"
                        onClick={() => void store.abortStream(tabSessionKey)}
                      >
                        <Square size={14} fill="currentColor" />
                      </button></Tooltip>
                    )}
                    <Tooltip content={isBtw ? '独立提问，不打断主任务（Enter）' : isTabStreaming ? '加入队列，当前任务完成后执行' : '发送消息（Enter）'}><button
                      className={`send-btn is-icon ${!isBtw && isTabStreaming ? 'is-queue' : ''}`}
                      aria-label={isBtw ? '旁问' : isTabStreaming ? '加入队列' : '发送'}
                      onClick={() => void handleSend(tab.id)}
                      disabled={!hasTabSendable}
                    >
                      {isBtw ? <ArrowUpRight size={16} /> : isTabStreaming ? <ListPlus size={16} /> : <ArrowUp size={16} />}
                    </button></Tooltip>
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
        {renderTitlebar(skillLibraryOpen ? '技能库' : activeProject?.name)}
        <div className="app">
        <aside className="rail">
          {projects
            .filter((p) => p.kind === 'general')
            .map((p) => {
              const isStreaming = streamingProjectIds.has(p.id)
              return (
                <Tooltip key={p.id} content={p.name} description="新建项目时可复制的基础 Bot 模板" side="right"><button
                  type="button"
                  className={`rail-project-btn is-library is-general ${!skillLibraryOpen && activeProject?.id === p.id ? 'active' : ''} ${isStreaming ? 'is-streaming' : ''}`}
                  aria-label={p.name}
                  onClick={() => {
                    setSkillLibraryOpen(false)
                    void store.switchProject(p.id)
                  }}
                >
                  <BotLibraryIcon size={22} />
                  {isStreaming && <span className="rail-project-stream-dot" aria-hidden="true" />}
                </button></Tooltip>
              )
            })}
          <Tooltip content="技能库" description="全局可复用技能库与内置技能助手" side="right"><button
            type="button"
            className={`rail-project-btn is-library is-skill-library ${skillLibraryOpen ? 'active' : ''}`}
            aria-label="技能库"
            onClick={() => setSkillLibraryOpen(true)}
          >
            <SkillsLibraryIcon size={22} />
          </button></Tooltip>
          <div className="rail-divider" />
          <ProjectRailList
            projects={projects.filter((p) => p.kind === 'project')}
            activeProjectId={skillLibraryOpen ? undefined : activeProject?.id}
            streamingProjectIds={streamingProjectIds}
            onSelectProject={(projectId) => {
              setSkillLibraryOpen(false)
              void store.switchProject(projectId)
            }}
            onReorderProjects={(projectIds) => void store.reorderProjects(projectIds)}
            onCreateProject={() => setCreateProjectOpen(true)}
          />
          <div className="rail-spacer" />
          <Tooltip content="远程主机" side="right"><button
            type="button"
            className="rail-button"
            aria-label="远程主机"
            onClick={() => setHostsOpen(true)}
          >
            <Server size={19} />
          </button></Tooltip>
          <Tooltip content="适配器设置" side="right"><button
            type="button"
            className="rail-button"
            aria-label="适配器设置"
            onClick={() => setRelayOpen(true)}
          >
            <Plug size={19} />
          </button></Tooltip>
          <Tooltip content={theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'} side="right"><button
            className="rail-button"
            aria-label="切换浅色或深色主题"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          >
            {theme === 'dark' ? <Sun size={19} /> : <Moon size={19} />}
          </button></Tooltip>
          <Tooltip content={appVersion ? `应用设置 · v${appVersion}` : '应用设置'} side="right"><button
            className="rail-button"
            aria-label="应用设置"
            onClick={() => setProfileOpen(true)}
          >
            <Settings2 size={19} />
          </button></Tooltip>
        </aside>

        {skillLibraryOpen ? (
          (() => {
            const curatorConvId = directConvId(SKILL_CURATOR_PROJECT_ID, SKILL_CURATOR_BOT_ID)
            const curatorTabId = defaultTabId(SKILL_CURATOR_BOT_ID, SKILL_CURATOR_PROJECT_ID)
            const curatorBucketKey = messageBucketKey(curatorConvId, curatorTabId)
            const curatorConversation = conversations.find((c) => c.id === curatorConvId)
            const curatorTab = directTabs.find((t) => t.id === curatorTabId)
            const curatorMessages = messagesByBucket[curatorBucketKey] ?? EMPTY_MESSAGES
            const curatorStreamEntry = Object.entries(activeStreams).find(
              ([, s]) => s.conversationId === curatorConvId && (!s.tabId || s.tabId === curatorTabId),
            )
            return (
              <SkillLibraryView
                people={people}
                curatorConversation={curatorConversation}
                curatorTab={curatorTab}
                curatorMessages={curatorMessages}
                curatorStreamKey={curatorStreamEntry?.[0]}
                availableEngines={availableEngines}
                modelsByEngine={modelsByEngine}
                onRequestConfirm={setConfirmDialog}
                onEnsureCurator={async () => {
                  const res = await store.ensureSkillCurator()
                  return {
                    bot: res.bot,
                    conversationId: res.conversation.id,
                    tabId: res.tab.id,
                  }
                }}
                onSendCuratorMessage={async (conversationId, tabId, text, attachments) => {
                  await store.sendMessage({
                    conversationId,
                    projectId: SKILL_CURATOR_PROJECT_ID,
                    tabId,
                    text,
                    attachments,
                  })
                }}
                onStopCurator={async (streamKey) => {
                  await store.abortStream(streamKey)
                }}
                onUpdateCuratorConfig={async (botId, tabId, patch) => {
                  await store.updateBot(botId, patch)
                  const existingTab = useWorkspaceStore.getState().directTabs.find((t) => t.id === tabId)
                  if (existingTab) {
                    await store.upsertTab({ ...existingTab, ...patch })
                  }
                }}
                onRefreshModels={async (eng) => {
                  await store.refreshAvailableEngines()
                  await store.refreshModels(eng)
                }}
                onPickAttachments={() => store.pickAttachments()}
                onResolveApproval={async (messageId, decision) => {
                  await store.resolveApproval(messageId, decision)
                }}
                onOpenUrl={openUrlInPreview}
              />
            )
          })()
        ) : (
        <>
        <ConversationSidebar
          activeProject={activeProject}
          hosts={hosts}
          query={query}
          onQueryChange={setQuery}
          filteredConversations={filtered}
          activeConversationId={conversation?.id}
          streamingConvIds={streamingConvIds}
          lastMessageSummaryByConv={lastMessageSummaryByConv}
          onSelectConversation={handleSelectConversation}
          onOpenProjectSettings={() => setProjectSettingsOpen(true)}
          onOpenProjectMemory={() => setProjectMemoryOpen(true)}
          onOpenCreateGroup={() => {
            setNewMembers([])
            setCreateOpen(true)
          }}
          onOpenCreateBot={() => setBotOpen(true)}
        />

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
                        const isAiChat = headerTab?.kind === 'chat'
                        const isRemote = projectExecHost.kind === 'remote'
                        const localProxyConfigured = !isRemote && proxy.enabled && Boolean(proxy.url.trim())
                        const remoteProxyUrl = isRemote ? projectExecHost.agentProxyUrl : undefined
                        const proxySessionKey = headerTab ? `${projectExecHost.id}:${effectiveProjectId}:${headerTab.id}` : ''
                        const appliedProxyUrl = isRemote ? remoteProxyBySession[proxySessionKey]?.url : undefined
                        let proxyStatus = '未启用'
                        let proxyDescription = '本机代理设置未启用。'
                        if (appliedProxyUrl && (activeStreams[proxySessionKey] || appliedProxyUrl === remoteProxyUrl)) {
                          const turn = activeStreams[proxySessionKey] ? '本轮' : '上轮'
                          proxyStatus = '已传入'
                          proxyDescription = `${turn}使用的 Agent 已收到代理配置 ${appliedProxyUrl}。${appliedProxyUrl !== remoteProxyUrl ? '最新配置将在下次发送时使用。' : ''}`
                        } else if (remoteProxyUrl) {
                          proxyStatus = '已配置'
                          proxyDescription = `下次发送时将向远程 Agent 传入 ${remoteProxyUrl}。`
                        } else if (isRemote) {
                          proxyStatus = projectExecHost.remoteNoProxy ? '仅配置绕过列表' : '远程未配置'
                          proxyDescription = projectExecHost.remoteNoProxy
                            ? '代理地址沿用远端环境；下次发送时将使用此主机配置的 NO_PROXY。'
                            : 'Bot Chat 未为此主机指定代理，Agent 沿用远端环境。可在「远程主机 → 编辑 → 远程代理」中配置。'
                        } else if (localProxyConfigured) {
                          proxyStatus = '已配置'
                          proxyDescription = '本机代理设置已启用。已运行的 Agent 需重启才能读取新配置。'
                        }
                        const hasProxy = localProxyConfigured || Boolean(remoteProxyUrl || appliedProxyUrl)
                        return (
                          <>
                            <span className="chat-header-summary">
                              {displayModel(headerEngine, headerModel, modelsByEngine[headerEngine])} · {currentBotTabs.length} 个聊天
                              {!isAiChat && activeHost.status !== 'connected' ? ' · 主机未连接' : ''}
                            </span>
                            {isAiChat && (
                              <>
                                <span className="chat-header-host" title={`执行主机：${projectExecHost.name}`}>
                                  {isRemote ? <Server size={12} aria-hidden="true" /> : <Laptop size={12} aria-hidden="true" />}
                                  <span>{projectExecHost.name}{isRemote && projectExecHost.status !== 'connected' ? ' · 未连接' : ''}</span>
                                </span>
                                <Tooltip content={`代理：${proxyStatus}`} description={proxyDescription} side="bottom">
                                  <span className={`chat-header-proxy${hasProxy ? ' is-configured' : ''}`} tabIndex={0}>
                                    <Plug size={11} aria-hidden="true" />
                                    <span>代理：{proxyStatus}</span>
                                  </span>
                                </Tooltip>
                              </>
                            )}
                          </>
                        )
                      })()
                    )}
                  </span>
                </div>
                <div className="header-actions">
                  <Tooltip content={gitChangeCount > 0 ? `变更文件 (${gitChangeCount})` : '查看变更文件'}><button
                    type="button"
                    className={`icon-btn git-header-btn ${showGitChanges || visibleGitDiffPane.open ? 'selected-tool' : ''}`}
                    aria-label={gitChangeCount > 0 ? `变更文件 (${gitChangeCount})` : '查看变更文件'}
                    aria-pressed={showGitChanges}
                    onClick={() => {
                      setShowGitChanges((prev) => {
                        const next = !prev
                        if (next) {
                          setShowMembers(false)
                          void refreshGitChanges()
                        }
                        return next
                      })
                    }}
                  >
                    <FileDiff size={17} />
                    {gitChangeCount > 0 && (
                      <span className="git-header-badge">
                        {gitChangeCount > 99 ? '99+' : gitChangeCount}
                      </span>
                    )}
                  </button></Tooltip>
                  <Tooltip content={browserState.open ? '收起内置浏览器预览' : '打开内置浏览器预览'}><button
                    type="button"
                    className={browserState.open ? 'icon-btn selected-tool' : 'icon-btn'}
                    aria-label={browserState.open ? '收起内置浏览器预览' : '打开内置浏览器预览'}
                    aria-pressed={browserState.open}
                    onClick={() => {
                      setGitDiffPane((prev) => (prev.open ? { ...prev, open: false } : prev))
                      toggleBrowserPane()
                    }}
                  >
                    <Globe size={18} />
                  </button></Tooltip>
                  {conversation.kind === 'direct' && directBotId ? (
                    <Tooltip content="Bot 详情"><button
                      className={showMembers ? 'icon-btn selected-tool' : 'icon-btn'}
                      aria-label="Bot 详情"
                      onClick={() =>
                        setShowMembers((x) => {
                          const next = !x
                          if (next) {
                            setBrowserState((b) => (b.open ? { ...b, open: false } : b))
                            setShowGitChanges(false)
                          }
                          return next
                        })
                      }
                    >
                      <Settings2 size={19} />
                    </button></Tooltip>
                  ) : (
                    <>
                      <Tooltip content="群成员与详情"><button
                        className={showMembers ? 'icon-btn selected-tool' : 'icon-btn'}
                        aria-label="群成员与详情"
                        onClick={() =>
                          setShowMembers((x) => {
                            const next = !x
                            if (next) {
                              setBrowserState((b) => (b.open ? { ...b, open: false } : b))
                              setShowGitChanges(false)
                            }
                            return next
                          })
                        }
                      >
                        <Users size={19} />
                      </button></Tooltip>
                      <Tooltip content="群设置"><button
                        className="icon-btn"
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
                      </button></Tooltip>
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
                  <DirectTabList
                    tabs={currentBotTabs}
                    primaryTabId={primaryTab?.id}
                    secondaryTabId={secondaryTab?.id}
                    isSplit={isSplit}
                    focusedPane={focusedPane}
                    streamingTabIds={streamingTabIds}
                    editingTabId={editingTabId}
                    editingTabTitle={editingTabTitle}
                    onSelectTab={(tabId) => {
                      setSessionHistoryOpen(false)
                      void selectTab(directBotId, tabId)
                    }}
                    onStartRename={(tab) => {
                      setEditingTabId(tab.id)
                      setEditingTabTitle(tab.title)
                    }}
                    onChangeEditingTitle={setEditingTabTitle}
                    onCommitRename={() => void commitRenameTab()}
                    onCancelRename={() => setEditingTabId(null)}
                    onContextMenu={(tabId, x, y) => {
                      setTabMenu({ botId: directBotId, tabId, x, y })
                    }}
                    onCloseTab={(tabId) => void handleCloseTab(directBotId, tabId)}
                    onReorderTabs={(tabIds) => {
                      void store.reorderTabs(effectiveProjectId, directBotId, tabIds).catch((err) => {
                        console.warn('reorderTabs failed', err)
                      })
                    }}
                  />
                  <div className="direct-tab-actions">
                    <Tooltip content="查看与搜索历史聊天"><button
                      type="button"
                      className={`tab-history-btn ${sessionHistoryOpen ? 'active' : ''}`}
                      aria-label="历史聊天"
                      aria-pressed={sessionHistoryOpen}
                      onClick={() => setSessionHistoryOpen((v) => !v)}
                    >
                      <History size={13} />
                      <span>历史</span>
                    </button></Tooltip>
                    {currentBotTabs.length > 1 && (
                      <Tooltip content={isSplit ? '关闭分屏' : '分屏并排查看'}><button
                        type="button"
                        className={isSplit ? 'icon-btn selected-tool' : 'icon-btn'}
                        aria-label={isSplit ? '关闭分屏' : '分屏并排查看'}
                        aria-pressed={isSplit}
                        onClick={() => void toggleSplit(directBotId)}
                      >
                        <Columns2 size={15} />
                      </button></Tooltip>
                    )}
                    <DropdownMenu.Root>
                      <Tooltip content="新建 AI 聊天或 CLI 终端">
                        <DropdownMenu.Trigger asChild>
                          <button type="button" className="tab-add-btn" aria-label="新建聊天">
                            <Plus size={14} />
                            <span>新聊天</span>
                            <ChevronDown size={12} />
                          </button>
                        </DropdownMenu.Trigger>
                      </Tooltip>
                      <DropdownMenu.Portal>
                        <DropdownMenu.Content className="popup tab-add-popup" sideOffset={6} align="end">
                          <DropdownMenu.Item
                            className="popup-item popup-item-stack"
                            onSelect={() => void openNewTab(directBotId, 'chat')}
                          >
                            <MessageCircle size={15} />
                            <span>
                              <strong>AI 聊天</strong>
                              <small>独立上下文 · 跟随 Bot 目录</small>
                            </span>
                          </DropdownMenu.Item>
                          <DropdownMenu.Item
                            className="popup-item popup-item-stack"
                            onSelect={() => void openNewTab(directBotId, 'terminal')}
                          >
                            <TerminalSquare size={15} />
                            <span>
                              <strong>CLI</strong>
                              <small>交互式终端 · 跟随 Bot 目录</small>
                            </span>
                          </DropdownMenu.Item>
                          {focusedTab?.cwd && activeGitCwd !== defaultDirectory.cwd && (
                            <>
                              <DropdownMenu.Separator className="popup-separator" />
                              {(['chat', 'terminal'] as const).map((kind) => (
                                <DropdownMenu.Item key={kind} className="popup-item" title={activeGitCwd}
                                  onSelect={() => void openNewTab(directBotId, kind, undefined, {
                                    cwd: activeGitCwd, branch: focusedTab.branch,
                                  })}
                                >
                                  <FolderOpen size={15} />
                                  {kind === 'chat' ? '在当前目录新建聊天' : '在当前目录打开 CLI'}
                                </DropdownMenu.Item>
                              ))}
                            </>
                          )}
                        </DropdownMenu.Content>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Root>
                  </div>
                </div>
              )}

              {tabMenu &&
                (() => {
                  const menuIndex = currentBotTabs.findIndex((t) => t.id === tabMenu.tabId)
                  if (menuIndex < 0) return null
                  const leftCount = menuIndex
                  const rightCount = currentBotTabs.length - menuIndex - 1
                  const otherCount = currentBotTabs.length - 1
                  const run = (mode: 'left' | 'right' | 'others') => {
                    const target = tabMenu
                    setTabMenu(null)
                    void handleCloseTabBatch(target.botId, target.tabId, mode)
                  }
                  return createPortal(
                    <div
                      ref={tabMenuRef}
                      className="popup tab-context-menu"
                      role="menu"
                      aria-label="标签页操作"
                      style={{
                        left: Math.min(tabMenu.x, Math.max(8, window.innerWidth - 172)),
                        top: Math.min(tabMenu.y, Math.max(8, window.innerHeight - 112)),
                      }}
                      onContextMenu={(e) => e.preventDefault()}
                    >
                      <button
                        type="button"
                        role="menuitem"
                        className="popup-item tab-context-item"
                        disabled={leftCount === 0}
                        onClick={() => run('left')}
                      >
                        <ChevronsLeft size={12} />
                        <span>关闭左侧标签页</span>
                        <span className="tab-context-count">{leftCount}</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="popup-item tab-context-item"
                        disabled={rightCount === 0}
                        onClick={() => run('right')}
                      >
                        <ChevronsRight size={12} />
                        <span>关闭右侧标签页</span>
                        <span className="tab-context-count">{rightCount}</span>
                      </button>
                      <div className="popup-separator" />
                      <button
                        type="button"
                        role="menuitem"
                        className="popup-item tab-context-item"
                        disabled={otherCount === 0}
                        onClick={() => run('others')}
                      >
                        <X size={12} />
                        <span>关闭其他标签页</span>
                        <span className="tab-context-count">{otherCount}</span>
                      </button>
                    </div>,
                    document.body,
                  )
                })()}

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
                    const groupQueuedTexts = sendQueue
                      .filter(
                        (item) =>
                          item.hostId === activeHost.id &&
                          item.input.conversationId === conversation.id &&
                          !item.input.tabId,
                      )
                      .map((item) => item.input.text)
                    const groupInputHistory = collectChatInputHistory(visible, groupQueuedTexts)
                    const mentionQuery = groupDraftText.split('@').at(-1) ?? ''
                    const mentionCandidates = conversation.members.filter(
                      (id) => id !== 'me' && people[id]?.name.includes(mentionQuery),
                    )
                    const groupSkillCandidates: Array<{ skill: BotSkillInfo; ownerLabel: string }> = []
                    if (draftMentionedBots.length > 0) {
                      const seenSkillKeys = new Map<string, number>()
                      for (const botId of draftMentionedBots) {
                        const botName = people[botId]?.name ?? botId
                        for (const skill of botSkillsById[botId] ?? []) {
                          if (!matchSkillMentionQuery(skill, mentionQuery)) continue
                          const key = skill.name.toLowerCase()
                          const existingIdx = seenSkillKeys.get(key)
                          if (existingIdx !== undefined) {
                            const existing = groupSkillCandidates[existingIdx]
                            if (draftMentionedBots.length > 1 && !existing.ownerLabel.includes(botName)) {
                              existing.ownerLabel = `${existing.ownerLabel} / ${botName}`
                            }
                          } else {
                            seenSkillKeys.set(key, groupSkillCandidates.length)
                            groupSkillCandidates.push({
                              skill,
                              ownerLabel: draftMentionedBots.length > 1 ? botName : '',
                            })
                          }
                        }
                      }
                    }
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
                      | { kind: 'skill'; skill: BotSkillInfo; ownerLabel: string }
                      | { kind: 'host'; host: (typeof hosts)[number] }
                    > = [
                      ...mentionCandidates.map((id) => ({ kind: 'member' as const, id })),
                      ...groupSkillCandidates.map((entry) => ({ kind: 'skill' as const, ...entry })),
                      ...groupHostCandidates.map((host) => ({ kind: 'host' as const, host })),
                    ]
                    const selectGroupMention = (item: (typeof groupMentionItems)[number]) => {
                      if (item.kind === 'member') {
                        appendMention(item.id)
                      } else if (item.kind === 'skill') {
                        insertSkillMention(conversation.id, item.skill.name, true)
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
                            const renderLimit = renderLimitByBucket[bucket] ?? INITIAL_RENDER_WINDOW
                            const hasHiddenLocal = visible.length > renderLimit
                            const firstMsg = visible[0]
                            if (!hasHiddenLocal && (!firstMsg || !hasMoreMessages[bucket] || loadingOlderMessages[bucket])) return
                            void handleLoadOlderForContainer(el, {
                              bucket,
                              totalLoaded: visible.length,
                              conversationId: conversation.id,
                              beforeMessageId: firstMsg?.id,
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
                              const renderLimit = renderLimitByBucket[bucket] ?? INITIAL_RENDER_WINDOW
                              const hiddenLocalCount = Math.max(0, visible.length - renderLimit)
                              const firstMsg = visible[0]
                              if (hiddenLocalCount === 0 && (!firstMsg || !hasMoreMessages[bucket])) return null
                              const isLoading = Boolean(loadingOlderMessages[bucket])
                              return (
                                <div className="load-older-bar">
                                  <button
                                    type="button"
                                    className="load-older-btn"
                                    disabled={isLoading}
                                    onClick={() =>
                                      void handleLoadOlderForContainer(groupScrollRef.current, {
                                        bucket,
                                        totalLoaded: visible.length,
                                        conversationId: conversation.id,
                                        beforeMessageId: firstMsg?.id,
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
                              const groupBucket = messageBucketKey(conversation.id)
                              const groupRenderLimit = renderLimitByBucket[groupBucket] ?? INITIAL_RENDER_WINDOW
                              const renderedVisible =
                                visible.length > groupRenderLimit
                                  ? visible.slice(visible.length - groupRenderLimit)
                                  : visible
                              const groupProjectId = conversation.projectId ?? effectiveProjectId
                              return renderedVisible.map((m) => {
                                const matchedRoute = m.sender !== 'me' ? byReplyId.get(m.id) : undefined
                                const unmatchedRoutes = m.sender === 'me' ? unmatchedBySourceId.get(m.id) : undefined
                                const isMsgSelected = isGroupSelectingMessages && currentSelectedMsgSet.has(m.id)
                                return (
                              <div
                                className={`message-row ${m.sender === 'me' ? 'mine' : ''} ${isGroupSelectingMessages ? 'is-selectable' : ''} ${isMsgSelected ? 'is-context-selected' : ''}`}
                                key={m.id}
                                data-message-id={m.id}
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
                                    projectId={groupProjectId}
                                    conversationId={conversation.id}
                                    favoriteBotId={m.sender === 'me' ? activeBotId : m.sender}
                                    onOpenFile={handleOpenBubbleFile}
                                    isFavorited={favoriteMessageIds.has(m.id)}
                                    onToggleFavorite={handleToggleFavorite}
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
                                    gitCwd={activeGitCwd}
                                    gitEntries={visibleGitStatus?.entries}
                                    onOpenFileDiff={handleOpenFileDiff}
                                    onOpenAllDiffs={handleOpenAllDiffs}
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
                                          <Tooltip content={
                                              m.streaming
                                                ? '等待本次回复完成后即可接续'
                                                : `带着本次群聊前情与 @${route.name} 的回复结果进入私聊继续`
                                            }><button
                                            type="button"
                                            className="route-handoff-btn"
                                            disabled={Boolean(m.streaming)}
                                            onClick={() => void openHandoffTab(route, source, m)}
                                          >
                                            {m.streaming ? (
                                              '回复中…'
                                            ) : (
                                              <>
                                                私聊标签接续 <ArrowRight size={12} />
                                              </>
                                            )}
                                          </button></Tooltip>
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
                                  <Tooltip content="中止该 Bot 输出 (Esc)"><button
                                    type="button"
                                    onClick={() => void store.abortStream(key)}

                                  >
                                    <Square size={10} /> 停止
                                  </button></Tooltip>
                                </span>
                              ))}
                            </div>
                          )}
                          {(() => {
                            const primaryResolved = groupBots.length ? resolveGroupModel(people[groupBots[0]]) : undefined
                            return (
                              <ComposerStatusBar
                                execHostId={projectExecHost.id}
                                hostReady={projectExecHost.kind === 'local' || projectExecHost.status === 'connected'}
                                cwd={activeGitCwd}
                                groupDirectoryLabel={groupBots.length > 1 ? '项目视图 · 各 Bot 独立执行' : '群聊工作目录'}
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
                                const nextMentionOpen = /@[^@\s]*$/.test(val)
                                setMentionOpen(nextMentionOpen)
                                setMentionIndex(0)
                                if (nextMentionOpen) {
                                  const names = new Set(Array.from(val.matchAll(/@([^\s@，。！、]+)/g), (m) => m[1]))
                                  for (const id of conversation.members) {
                                    if (id !== 'me' && people[id] && names.has(people[id].name)) {
                                      ensureBotSkillsLoaded(id)
                                    }
                                  }
                                }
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
                              placeholder="发送消息到群聊，输入 @ 提及 bot、技能或主机..."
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
                                {groupSkillCandidates.length > 0 && (
                                  <>
                                    <div className="mention-title">专属技能</div>
                                    {groupSkillCandidates.map(({ skill, ownerLabel }, sIdx) => {
                                      const flatIdx = mentionCandidates.length + sIdx
                                      const active = flatIdx === Math.min(mentionIndex, groupMentionItems.length - 1)
                                      return (
                                        <button
                                          key={`skill:${skill.name}`}
                                          type="button"
                                          role="option"
                                          aria-selected={active}
                                          title={skill.description ? `${skill.name}\n${skill.description}` : skill.name}
                                          className={`mention-skill-item${active ? ' mention-active' : ''}`}
                                          onMouseEnter={() => setMentionIndex(flatIdx)}
                                          onMouseDown={(e) => e.preventDefault()}
                                          onClick={() => insertSkillMention(conversation.id, skill.name, true)}
                                        >
                                          <span className="mention-skill-icon" aria-hidden="true">
                                            <Sparkles size={14} />
                                          </span>
                                          <span className="mention-skill-name">{skill.name}</span>
                                          {ownerLabel && <span className="mention-skill-owner">{ownerLabel}</span>}
                                        </button>
                                      )
                                    })}
                                  </>
                                )}
                                {groupHostCandidates.length > 0 && (
                                  <>
                                    <div className="mention-title">临时授权主机</div>
                                    {groupHostCandidates.map((host, hIdx) => {
                                      const flatIdx = mentionCandidates.length + groupSkillCandidates.length + hIdx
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
                                <Tooltip content="添加照片或文件"><button
                                  type="button"
                                  className="composer-attach-btn"
                                  aria-label="添加照片或文件"
                                  onClick={() => void handlePickComposerAttachments(conversation.id)}
                                >
                                  <Paperclip size={15} />
                                </button></Tooltip>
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
                                      <Tooltip content={`@${bot.name} · ${ready ? `${engineNames[engine] ?? engine} · ${model}` : '模型未就绪'} · 选择模型`}>
                                        <Popover.Trigger asChild>
                                          <button type="button" className={`composer-model group-composer-model ${ready ? '' : 'is-unset'}`}
                                            aria-label={`为 ${bot.name} 选择适配器和模型`}>
                                            <EngineIcon engine={engine} />
                                            <span>@{bot.name} · {ready ? displayModel(engine, model, modelsByEngine[engine]) : '未选模型'}</span>
                                            <ChevronDown size={14} />
                                          </button>
                                        </Popover.Trigger>
                                      </Tooltip>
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
                                <Tooltip content={activeGroupStreams.length ? '加入队列，当前任务完成后执行' : '发送消息'}><button
                                  className={`send-btn ${activeGroupStreams.length ? 'is-queue' : ''}`}
                                  aria-label={activeGroupStreams.length ? '加入队列' : '发送消息'}
                                  onClick={() => void handleSend()}
                                  disabled={!groupDraftText.trim() && !(pendingAttachments[conversation.id]?.length) && !(pickedElements[conversation.id]?.length)}

                                >
                                  {activeGroupStreams.length ? <ListPlus size={16} /> : <ArrowUp size={16} />}
                                </button></Tooltip>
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

        {/* Right Git Diff Split Pane (@pierre/diffs) */}
        <GitDiffPane
          key={gitScopeKey}
          state={visibleGitDiffPane}
          cwd={activeGitCwd}
          hostId={gitHostId}
          themeMode={theme}
          width={gitDiffWidth}
          isResizing={isResizingGitDiff}
          busy={gitActionBusy}
          refreshTick={gitDiffRefreshTick}
          onStartResize={startResizeGitDiff}
          onClose={() => setGitDiffPane((prev) => ({ ...prev, open: false }))}
          onRefresh={() => void refreshGitChanges()}
          onStagePaths={handleStageGitPaths}
          onUnstagePaths={handleUnstageGitPaths}
        />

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

        <GitChangesSidebar
          open={showGitChanges}
          cwd={activeGitCwd}
          summary={visibleGitStatus}
          loading={gitStatusLoading && gitStatusScope === gitScopeKey}
          busy={gitActionBusy}
          activeEntryKey={visibleGitDiffPane.open ? visibleGitDiffPane.activeKey : null}
          onClose={() => setShowGitChanges(false)}
          onRefresh={() => void refreshGitChanges()}
          onOpenFileDiff={handleOpenFileDiff}
          onOpenAllDiffs={handleOpenAllDiffs}
          onStagePaths={handleStageGitPaths}
          onUnstagePaths={handleUnstageGitPaths}
          onDiscardItems={handleDiscardGitItems}
          onRequestConfirm={setConfirmDialog}
        />

        {directoryPicker && (
          <RemoteDirectoryDialog
            open
            host={directoryPicker.host}
            initialPath={directoryPicker.cwd}
            onOpenChange={(open) => { if (!open) setDirectoryPicker(null) }}
            onSelect={(path) => void setTabDirectory(directoryPicker.tab, path).catch((err) => setSendWarning(String(err)))}
          />
        )}
        <DetailsSidebar
          botTabs={currentBotTabs}
          focusedTab={focusedTab}
          onFollowBot={(tab) => setTabDirectory(tab)}
          conversation={conversation}
          showMembers={showMembers}
          onClose={() => setShowMembers(false)}
          visibleMessages={visible}
          people={people}
          activeHost={activeHost}
          activeProject={activeProject}
          projectExecHost={projectExecHost}
          activeBotId={activeBotId}
          activeStreams={activeStreams}
          pinnedArtifacts={pinnedArtifacts}
          soul={soul}
          memory={memory}
          botSkillsCount={botSkills.skills.length}
          botDetailTab={botDetailTab}
          onBotDetailTabChange={setBotDetailTab}
          favorites={favorites}
          onRemoveFavorite={(id) => void store.removeFavorite(id)}
          onInsertFavorite={(fav) => {
            const targetKey =
              conversation?.kind === 'direct'
                ? (focusedTab?.id ?? currentBotTabs[0]?.id ?? '')
                : (conversation?.id ?? '')
            if (!targetKey) return
            if (fav.text) {
              setDrafts((ds) => {
                const existing = ds[targetKey] ?? ''
                const next = existing.trim() ? `${existing}\n\n${fav.text}` : fav.text
                return { ...ds, [targetKey]: next }
              })
              resetInputHistory(targetKey)
            }
            if (fav.attachments?.length) {
              const stamp = Date.now()
              setPendingAttachments((prev) => ({
                ...prev,
                [targetKey]: [
                  ...(prev[targetKey] ?? []),
                  ...fav.attachments!.map((a, idx) => ({ ...a, id: `${a.id}-fav-${stamp}-${idx}` })),
                ],
              }))
            }
            requestAnimationFrame(() => {
              const input =
                conversation?.kind === 'direct'
                  ? directInputRefs.current[targetKey]
                  : groupInputRef.current
              if (!input) return
              input.focus()
              const pos = input.value.length
              input.setSelectionRange(pos, pos)
            })
          }}
          onJumpToFavorite={(fav) => {
            const targetBucket = messageBucketKey(fav.conversationId, fav.tabId)
            const bucketMsgs = useWorkspaceStore.getState().messagesByBucket[targetBucket] ?? EMPTY_MESSAGES
            const idx = bucketMsgs.findIndex((item) => item.id === fav.messageId)
            if (idx >= 0) {
              const needed = bucketMsgs.length - idx + 4
              setRenderLimitByBucket((prev) =>
                (prev[targetBucket] ?? INITIAL_RENDER_WINDOW) >= needed
                  ? prev
                  : { ...prev, [targetBucket]: needed },
              )
            }
            store.selectConversation(fav.conversationId)
            if (fav.tabId && fav.botId) {
              const paneKey = directPaneKey(fav.projectId || effectiveProjectId, fav.botId)
              const curPane = paneState[paneKey]
              void store.updatePaneState(paneKey, {
                activeTabId: fav.tabId,
                splitTabId: curPane?.splitTabId === fav.tabId ? null : (curPane?.splitTabId ?? null),
              })
            }
            window.setTimeout(() => {
              const el = document.querySelector(`[data-message-id="${CSS.escape(fav.messageId)}"]`) as HTMLElement | null
              if (!el) return
              el.scrollIntoView({ behavior: 'smooth', block: 'center' })
              el.classList.add('is-jump-highlight')
              window.setTimeout(() => el.classList.remove('is-jump-highlight'), 1800)
            }, 120)
          }}
          logoError={logoError}
          onReadLogo={readLogo}
          onPickLocalDir={() => store.pickDataDir()}
          onOpenGroupSettings={(draft) => {
            setGroupDraft(draft)
            setLogoError('')
            setGroupSettingsOpen(true)
          }}
          onStartDirect={startDirect}
          onPinArtifact={pinArtifactForHandoff}
          onUnpinArtifact={unpinArtifact}
          onDeleteArtifact={(id) => store.deleteArtifact(id)}
          onUpdateBot={(botId, patch) => store.updateBot(botId, patch)}
          onDeleteBot={handleDeleteBot}
          onOpenDocModal={(kind) => {
            setDocModalKind(kind)
            setDocModalOpen(true)
          }}
          onOpenSkillsModal={(botId) => {
            setSkillsModalOpen(true)
            void refreshBotSkills(botId)
          }}
          onOpenToolPolicyModal={() => setToolPolicyModalOpen(true)}
          onRequestConfirm={setConfirmDialog}
        />
        </>
        )}

        <ConfirmDialog dialog={confirmDialog} onClose={() => setConfirmDialog(null)} />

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

        {people[activeBotId] && (
          <BotSkillsDialog
            open={skillsModalOpen}
            onOpenChange={setSkillsModalOpen}
            botId={activeBotId}
            botName={people[activeBotId].name}
            botSkills={botSkills}
            skillsLoading={skillsLoading}
            onRefresh={refreshBotSkills}
            onBotSkillsChange={(targetBotId, next) => {
              if (targetBotId === activeBotId) {
                setBotSkills(next)
              }
              setBotSkillsById((prev) => ({ ...prev, [targetBotId]: next.skills }))
            }}
            onRequestRemoveSkill={(skill) => {
              setConfirmDialog({
                title: `卸载技能「${skill.name}」`,
                description: `将从 ${people[activeBotId].name} 的专属目录中移除该技能文件，且不影响其他 Bot。`,
                confirmLabel: '确认卸载',
                onConfirm: async () => {
                  const next = await window.desktopApi.workspace.removeBotSkill(activeBotId, skill.path)
                  setBotSkills(next)
                  setBotSkillsById((prev) => ({ ...prev, [activeBotId]: next.skills }))
                },
              })
            }}
          />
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

        <WorkspaceEntityDialogs
          people={people}
          activeHost={activeHost}
          activeProject={activeProject}
          effectiveProjectId={effectiveProjectId}
          projectExecHost={projectExecHost}
          projectBotIds={projectBotIds}
          projectBotIdSet={projectBotIdSet}
          conversation={conversation}
          availableEngines={availableEngines}
          modelsByEngine={modelsByEngine}
          logoError={logoError}
          onReadLogo={readLogo}
          onPickLocalDir={() => store.pickDataDir()}
          createOpen={createOpen}
          onCreateOpenChange={setCreateOpen}
          newName={newName}
          onNewNameChange={setNewName}
          newGroupLogo={newGroupLogo}
          onNewGroupLogoChange={setNewGroupLogo}
          newMembers={newMembers}
          setNewMembers={setNewMembers}
          onCreateGroup={handleCreateGroup}
          groupSettingsOpen={groupSettingsOpen}
          onGroupSettingsOpenChange={setGroupSettingsOpen}
          groupDraft={groupDraft}
          setGroupDraft={setGroupDraft}
          groupLogoInputRef={groupLogoInputRef}
          onDeleteGroup={handleDeleteGroup}
          onSaveGroupSettings={handleSaveGroupSettings}
          botOpen={botOpen}
          onBotOpenChange={setBotOpen}
          newBotName={newBotName}
          onNewBotNameChange={setNewBotName}
          newBotNameError={newBotNameError}
          newBotRole={newBotRole}
          onNewBotRoleChange={setNewBotRole}
          newBotCwd={newBotCwd}
          onNewBotCwdChange={setNewBotCwd}
          newBotEngine={newBotEngine}
          onNewBotEngineChange={setNewBotEngine}
          newBotModel={newBotModel}
          onNewBotModelChange={setNewBotModel}
          newBotLogo={newBotLogo}
          onNewBotLogoChange={setNewBotLogo}
          newBotSeed={newBotSeed}
          onNewBotSeedChange={setNewBotSeed}
          newBotAccessory={newBotAccessory}
          onNewBotAccessoryChange={setNewBotAccessory}
          onCreateBot={handleCreateBot}
          directOpen={directOpen}
          onDirectOpenChange={setDirectOpen}
          onStartDirect={startDirect}
        />

        <RemoteHostDialogs
          hostsOpen={hostsOpen}
          onHostsOpenChange={setHostsOpen}
          connectOpen={connectOpen}
          onConnectOpenChange={(open) => {
            setConnectOpen(open)
            if (!open) setEditingHost(null)
          }}
          editingHost={editingHost}
          onOpenConnectModal={openConnectModal}
          onOpenEditHostModal={openEditHostModal}
          hosts={hosts}
          projects={projects}
          onToggleHostConnection={(hostId) => store.toggleHostConnection(hostId)}
          onUpsertHost={(input) => store.upsertHost(input)}
          onRemoveHost={(hostId) => store.removeHost(hostId)}
          onRequestConfirm={setConfirmDialog}
        />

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

        <AppSettingsDialog
          open={profileOpen}
          onOpenChange={setProfileOpen}
          appVersion={appVersion}
          activeHost={activeHost}
          dataDir={dataDir}
          defaultDataDir={defaultDataDir}
          proxy={proxy}
          logoError={logoError}
          onReadLogo={readLogo}
          onUpdateActiveHostProfile={(patch) => store.updateActiveHostProfile(patch)}
          onSaveProxy={(next) => store.saveProxy(next)}
          onPickDataDir={() => store.pickDataDir()}
          onChangeDataDir={(nextDir, mode) => store.changeDataDir(nextDir, mode)}
          onRequestConfirm={setConfirmDialog}
        />

        {directTabs.map((tab) => {
          if (tab.kind !== 'terminal') return null
          const bot = people[tab.botId]
          if (!bot) return null
          const project = projects.find((item) => item.id === (tab.projectId ?? DEFAULT_PROJECT_ID))
          const host = hosts.find((item) => item.id === project?.hostId) ?? activeHost
          const { cwd, source } = resolveBotWorkingDir({
            tabCwd: tab.cwd,
            botCwd: bot.cwd,
            projectRootPath: project?.rootPath,
          })
          return (
            <TerminalTab
              key={tab.id}
              slot={terminalSlots[tab.id]}
              onFocusPane={() => {
                if (isSplit) setFocusedPane(tab.id === secondaryTab?.id ? 'secondary' : 'primary')
              }}
              host={host}
              botId={tab.botId}
              botName={bot.name}
              tabId={tab.id}
              tabTitle={tab.title}
              engineLabel={engineNames[bot.engine ?? 'pi'] ?? (bot.engine ?? 'pi')}
              cwd={cwd}
              source={source}
              onFollowBot={() => setTabDirectory(tab)}
              onRequestConfirm={setConfirmDialog}
              branch={tab.branch}
            />
          )
        })}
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
