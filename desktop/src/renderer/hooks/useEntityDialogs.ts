import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BotSkillInfo, FilePreviewInput } from '@shared/ipc'
import type {
  Accessory,
  Conversation,
  EngineId,
  GroupDraft,
  HostConfig,
  Person,
  Project,
} from '@shared/types'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import { confirmAction } from '../ui'

export interface UseEntityDialogsParams {
  people: Record<string, Person>
  activeProject: Project | undefined
  effectiveProjectId: string
  activeHostId: string
  activeBotId: string
  showMembers: boolean
  setShowMembers: (open: boolean) => void
}

export function useEntityDialogs({
  people,
  activeProject,
  effectiveProjectId,
  activeHostId,
  activeBotId,
  showMembers,
  setShowMembers,
}: UseEntityDialogsParams) {
  const [profileOpen, setProfileOpen] = useState(false)
  const [hostsOpen, setHostsOpen] = useState(false)
  const [relayOpen, setRelayOpen] = useState(false)
  const [connectOpen, setConnectOpen] = useState(false)
  const [editingHost, setEditingHost] = useState<HostConfig | null>(null)

  const [createOpen, setCreateOpen] = useState(false)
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

  const refreshBotSkills = useCallback(async (botId: string) => {
    if (!botId) return
    setSkillsLoading(true)
    try {
      const res = await window.desktopApi.workspace.listBotSkills(botId, { syncRemote: true })
      setBotSkills(res)
      setBotSkillsById((prev) => ({ ...prev, [botId]: res.skills }))
    } catch {
      setBotSkills({ skillsDir: '', skills: [] })
    } finally {
      setSkillsLoading(false)
    }
  }, [])

  const ensureBotSkillsLoaded = useCallback(
    (botId: string) => {
      if (!botId || botSkillsById[botId] !== undefined || botSkillsInFlightRef.current.has(botId)) return
      botSkillsInFlightRef.current.add(botId)
      void window.desktopApi.workspace
        .listBotSkills(botId, { syncRemote: false })
        .then((res) => {
          setBotSkillsById((prev) => ({ ...prev, [botId]: res.skills }))
        })
        .catch(() => {
          setBotSkillsById((prev) => (prev[botId] !== undefined ? prev : { ...prev, [botId]: [] }))
        })
        .finally(() => {
          botSkillsInFlightRef.current.delete(botId)
        })
    },
    [botSkillsById],
  )

  useEffect(() => {
    setBotSkillsById({})
    botSkillsInFlightRef.current.clear()
  }, [activeHostId])

  useEffect(() => {
    if (activeBotId && people[activeBotId]) {
      ensureBotSkillsLoaded(activeBotId)
    }
  }, [activeBotId, activeHostId, people, ensureBotSkillsLoaded])

  useEffect(() => {
    if ((showMembers || skillsModalOpen) && activeBotId && people[activeBotId]) {
      void refreshBotSkills(activeBotId)
    }
  }, [showMembers, skillsModalOpen, activeBotId, activeHostId, people, refreshBotSkills])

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

  function openConnectModal() {
    setEditingHost(null)
    setConnectOpen(true)
  }

  function openEditHostModal(host: HostConfig) {
    setEditingHost(host)
    setConnectOpen(true)
  }

  async function handleCreateGroup() {
    const name = newName.trim()
    if (!name || !newMembers.length) return
    await useWorkspaceStore.getState().createGroup({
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

  async function handleSaveGroupSettings(conversation: Conversation | undefined) {
    if (!conversation || !groupDraft?.name.trim() || groupDraft.members.length < 2) return
    await useWorkspaceStore.getState().updateGroup(conversation.id, groupDraft)
    setGroupSettingsOpen(false)
  }

  function handleDeleteGroup(conversation: Conversation | undefined) {
    if (!conversation || conversation.kind !== 'group') return
    const targetId = conversation.id
    const targetName = conversation.name
    void confirmAction({
      title: `解散群聊「${targetName}」？`,
      description: '解散后该群的聊天记录与路由快照将被永久清除，无法恢复。',
      confirmLabel: '确认解散',
      onConfirm: async () => {
        await useWorkspaceStore.getState().deleteGroup(targetId)
        setGroupSettingsOpen(false)
      },
    })
  }

  async function handleCreateBot() {
    const name = newBotName.trim()
    if (!name || newBotNameError) return
    await useWorkspaceStore.getState().createBot({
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
    void confirmAction({
      title: `删除 Bot「${targetName}」？`,
      description: '删除后该 Bot 的私聊记录、多开标签、SOUL.md / MEMORY.md 与群成员关系都会一并移除。',
      confirmLabel: '确认删除',
      onConfirm: async () => {
        await useWorkspaceStore.getState().deleteBot(targetId)
        setShowMembers(false)
      },
    })
  }

  return {
    profileOpen,
    setProfileOpen,
    hostsOpen,
    setHostsOpen,
    relayOpen,
    setRelayOpen,
    connectOpen,
    setConnectOpen,
    editingHost,
    setEditingHost,
    createOpen,
    setCreateOpen,
    docModalOpen,
    setDocModalOpen,
    filePreview,
    setFilePreview,
    docModalKind,
    setDocModalKind,
    skillsModalOpen,
    setSkillsModalOpen,
    skillLibraryOpen,
    setSkillLibraryOpen,
    toolPolicyModalOpen,
    setToolPolicyModalOpen,
    createProjectOpen,
    setCreateProjectOpen,
    projectSettingsOpen,
    setProjectSettingsOpen,
    projectMemoryOpen,
    setProjectMemoryOpen,
    botSkills,
    setBotSkills,
    botSkillsById,
    setBotSkillsById,
    skillsLoading,
    newName,
    setNewName,
    newGroupLogo,
    setNewGroupLogo,
    newMembers,
    setNewMembers,
    groupSettingsOpen,
    setGroupSettingsOpen,
    groupDraft,
    setGroupDraft,
    directOpen,
    setDirectOpen,
    botOpen,
    setBotOpen,
    newBotName,
    setNewBotName,
    newBotRole,
    setNewBotRole,
    newBotCwd,
    setNewBotCwd,
    newBotLogo,
    setNewBotLogo,
    newBotAccessory,
    setNewBotAccessory,
    newBotSeed,
    setNewBotSeed,
    newBotEngine,
    setNewBotEngine,
    newBotModel,
    setNewBotModel,
    logoError,
    setLogoError,
    templateBots,
    newBotNameError,
    refreshBotSkills,
    ensureBotSkillsLoaded,
    readLogo,
    openConnectModal,
    openEditHostModal,
    handleCreateGroup,
    handleSaveGroupSettings,
    handleDeleteGroup,
    handleCreateBot,
    handleDeleteBot,
  }
}
