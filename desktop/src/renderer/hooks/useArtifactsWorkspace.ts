import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MouseEvent as ReactMouseEvent,
  type SetStateAction,
} from 'react'
import type { FilePreviewInput } from '@shared/ipc'
import type {
  ArtifactWebShareInfo,
  CreateArtifactWebShareInput,
  ProjectArtifactSourceWithEntries,
} from '@shared/project-artifacts'
import {
  defaultTabId,
  type ArtifactFormat,
  type ArtifactRef,
  type ArtifactShareScope,
  type Conversation,
  type Message,
  type MessageAttachment,
} from '@shared/types'
import type { WebShareDialogTarget } from '../components/ArtifactWebShareDialog'
import type { BrowserArtifactOrigin } from '../components/browser-preview-utils'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import { toast } from '../ui'

export type ArtifactsPaneTab = 'all' | 'conversation' | 'context' | 'project'

export interface ActiveArtifactDocPreview {
  title: string
  fileInput: FilePreviewInput
  artifact?: ArtifactRef
  sourceId?: string
  relPath?: string
}

export interface UseArtifactsWorkspaceOptions {
  projectId: string
  conversation: Conversation | undefined
  directBotId: string
  activeBotId: string
  activeTabId?: string
  setShowMembers: Dispatch<SetStateAction<boolean>>
  closeBrowserPane: () => void
  openUrlInPreview: (
    url: string,
    opts?: { external?: boolean; title?: string; artifactOrigin?: BrowserArtifactOrigin },
  ) => void
  onAttachToComposer: (attachment: MessageAttachment) => void
}

export function useArtifactsWorkspace({
  projectId,
  conversation,
  directBotId,
  activeBotId,
  activeTabId,
  setShowMembers,
  closeBrowserPane,
  openUrlInPreview,
  onAttachToComposer,
}: UseArtifactsWorkspaceOptions) {
  const [open, setOpen] = useState(false)
  const [width, setWidth] = useState(500)
  const [isResizing, setIsResizing] = useState(false)
  const [activeTab, setActiveTab] = useState<ArtifactsPaneTab>('all')
  const [loading, setLoading] = useState(false)
  const [scopedItems, setScopedItems] = useState<ArtifactRef[]>([])
  const [sources, setSources] = useState<ProjectArtifactSourceWithEntries[]>([])
  const [activeDoc, setActiveDoc] = useState<ActiveArtifactDocPreview | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [recentlyCreatedId, setRecentlyCreatedId] = useState<string | null>(null)
  const [queryByProject, setQueryByProject] = useState<Record<string, string>>({})
  const [expandedSourceIdsByProject, setExpandedSourceIdsByProject] = useState<Record<string, string[]>>({})
  const [webShares, setWebShares] = useState<ArtifactWebShareInfo[]>([])
  const [webShareModal, setWebShareModal] = useState<{ open: boolean; target: WebShareDialogTarget | null }>({
    open: false,
    target: null,
  })
  const highlightTimerRef = useRef<number | null>(null)
  const requestSeqRef = useRef(0)

  const currentConversationId = conversation?.id
  const currentGroupId = conversation?.kind === 'group' ? conversation.id : undefined
  const currentBotId = conversation?.kind === 'direct' ? (directBotId || activeBotId) : undefined
  const currentTabId = conversation?.kind === 'direct' ? activeTabId : undefined
  const currentDefaultTabId = currentBotId && projectId ? defaultTabId(currentBotId, projectId) : undefined

  const refreshWebShares = useCallback(async () => {
    try {
      const list = await window.desktopApi.artifacts.listWebShares()
      setWebShares(list)
    } catch {
      // ignore transient poll errors
    }
  }, [])

  const refresh = useCallback(async () => {
    const reqId = ++requestSeqRef.current
    if (!projectId) {
      setScopedItems([])
      setSources([])
      setLoading(false)
      void refreshWebShares()
      return
    }
    setLoading(true)
    try {
      const [items, srcList, shareList] = await Promise.all([
        window.desktopApi.artifacts.listItems({
          projectId,
          conversationId: currentConversationId,
          tabId: currentTabId,
          defaultTabId: currentDefaultTabId,
          botId: currentBotId,
          groupId: currentGroupId,
        }),
        window.desktopApi.artifacts.list(projectId),
        window.desktopApi.artifacts.listWebShares(),
      ])
      if (requestSeqRef.current !== reqId) return
      setScopedItems(items)
      setSources(srcList)
      setWebShares(shareList)
      setActiveDoc((prev) => {
        if (!prev?.artifact) return prev
        const refreshed = items.find((a) => a.id === prev.artifact!.id)
        return refreshed ? { ...prev, artifact: refreshed } : prev
      })
    } catch (err) {
      if (requestSeqRef.current !== reqId) return
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      if (requestSeqRef.current === reqId) {
        setLoading(false)
      }
    }
  }, [projectId, currentConversationId, currentTabId, currentDefaultTabId, currentBotId, currentGroupId, refreshWebShares])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // Clear project-level cached lists immediately when switching projects so old project items never flash.
  useEffect(() => {
    setScopedItems([])
    setSources([])
  }, [projectId])

  // Sync panel view when switching project, conversation, or direct chat tab.
  useEffect(() => {
    setActiveDoc(null)
    setRecentlyCreatedId(null)
  }, [projectId, currentConversationId, currentTabId])

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current)
      }
    }
  }, [])

  const openPane = useCallback(
    (preferredTab?: ArtifactsPaneTab) => {
      setShowMembers(false)
      closeBrowserPane()
      setActiveDoc(null)
      if (preferredTab) {
        setActiveTab(preferredTab)
      }
      setOpen(true)
      void refresh()
    },
    [setShowMembers, closeBrowserPane, refresh],
  )

  const closePane = useCallback(() => {
    setOpen(false)
  }, [])

  const togglePane = useCallback(
    (preferredTab?: ArtifactsPaneTab) => {
      if (open) {
        setOpen(false)
        return
      }
      setShowMembers(false)
      closeBrowserPane()
      setActiveDoc(null)
      if (preferredTab) {
        setActiveTab(preferredTab)
      }
      setOpen(true)
      void refresh()
    },
    [open, setShowMembers, closeBrowserPane, refresh],
  )

  const startResize = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      e.preventDefault()
      const startX = e.clientX
      const startW = width
      setIsResizing(true)
      const onMove = (ev: MouseEvent) => {
        const delta = startX - ev.clientX
        const maxW = Math.max(420, window.innerWidth - 360)
        setWidth(Math.min(maxW, Math.max(360, startW + delta)))
      }
      const onUp = () => {
        setIsResizing(false)
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
      }
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    },
    [width],
  )

  const conversationArtifacts = useMemo(() => {
    if (!currentConversationId) return []
    const isDefaultTab = Boolean(currentTabId && currentDefaultTabId && currentTabId === currentDefaultTabId)
    return scopedItems.filter((a) => {
      if ((a.shareScope ?? 'message') !== 'message') return false
      if (a.conversationId !== currentConversationId) return false
      if (currentTabId) {
        return a.tabId === currentTabId || (isDefaultTab && !a.tabId)
      }
      return true
    })
  }, [scopedItems, currentConversationId, currentTabId, currentDefaultTabId])

  const botArtifacts = useMemo(
    () =>
      currentBotId
        ? scopedItems.filter((a) => a.shareScope === 'bot' && a.sharedBotId === currentBotId)
        : [],
    [scopedItems, currentBotId],
  )

  const groupArtifacts = useMemo(
    () =>
      scopedItems.filter(
        (a) => a.shareScope === 'group' && Boolean(currentGroupId) && a.sharedGroupId === currentGroupId,
      ),
    [scopedItems, currentGroupId],
  )

  const projectSharedArtifacts = useMemo(
    () => scopedItems.filter((a) => a.shareScope === 'project'),
    [scopedItems],
  )

  const openArtifactItem = useCallback(
    async (artifact: ArtifactRef) => {
      const targetProjectId = artifact.projectId || projectId
      if (!targetProjectId) return
      setBusyId(artifact.id)
      try {
        const res = await window.desktopApi.artifacts.openItemPreview({
          projectId: targetProjectId,
          artifactId: artifact.id,
        })
        if (!res.ok) {
          toast.error(res.error)
          return
        }
        if (res.mode === 'browser') {
          setActiveDoc(null)
          setOpen(false)
          openUrlInPreview(res.previewUrl, {
            title: res.title,
            artifactOrigin: {
              entryUrl: res.previewUrl,
              title: res.title,
              projectId: targetProjectId,
              artifactId: artifact.id,
            },
          })
        } else {
          setShowMembers(false)
          closeBrowserPane()
          setActiveDoc({
            title: res.title,
            fileInput: res.fileInput,
            artifact,
          })
          setOpen(true)
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err))
      } finally {
        setBusyId(null)
      }
    },
    [projectId, openUrlInPreview, setShowMembers, closeBrowserPane],
  )

  const openSourceEntry = useCallback(
    async (sourceId: string, relPath: string) => {
      if (!projectId) return
      setBusyId(`${sourceId}:${relPath}`)
      try {
        const res = await window.desktopApi.artifacts.openPreview({
          projectId,
          sourceId,
          relPath,
        })
        if (!res.ok) {
          toast.error(res.error)
          return
        }
        if (res.mode === 'browser') {
          setActiveDoc(null)
          setOpen(false)
          openUrlInPreview(res.previewUrl, {
            title: res.title,
            artifactOrigin: {
              entryUrl: res.previewUrl,
              title: res.title,
              projectId,
              sourceId,
              relPath,
            },
          })
        } else {
          setShowMembers(false)
          closeBrowserPane()
          setActiveDoc({
            title: res.title,
            fileInput: res.fileInput,
            sourceId,
            relPath,
          })
          setOpen(true)
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err))
      } finally {
        setBusyId(null)
      }
    },
    [projectId, openUrlInPreview, setShowMembers, closeBrowserPane],
  )

  const createFromMessage = useCallback(
    async (
      message: Message,
      meta: { projectId: string; conversationId: string; tabId?: string; producerBotId: string },
    ) => {
      const isGroupEntry = conversation?.kind === 'group' && conversation.id === meta.conversationId
      const initialScope: ArtifactShareScope = isGroupEntry ? 'group' : 'message'
      setBusyId(message.id)
      try {
        const res = await window.desktopApi.artifacts.createFromMessage({
          projectId: meta.projectId,
          conversationId: meta.conversationId,
          tabId: meta.tabId ?? message.tabId,
          messageId: message.id,
          producerBotId: meta.producerBotId,
          content: message.text,
          shareScope: initialScope,
          sharedGroupId: isGroupEntry ? meta.conversationId : null,
        })
        if (!res.ok) {
          toast.error(res.error)
          return
        }
        useWorkspaceStore.getState().upsertLocalArtifact(res.artifact)
        setShowMembers(false)
        closeBrowserPane()
        setActiveDoc(null)
        setActiveTab(isGroupEntry ? 'context' : 'conversation')
        setOpen(true)
        setRecentlyCreatedId(res.artifact.id)
        if (highlightTimerRef.current !== null) {
          window.clearTimeout(highlightTimerRef.current)
        }
        highlightTimerRef.current = window.setTimeout(() => {
          setRecentlyCreatedId((curr) => (curr === res.artifact.id ? null : curr))
        }, 2600)
        await refresh()
        toast.success(
          isGroupEntry
            ? `已存为群产物「${res.artifact.title}」（本群共享）`
            : `已存为产物「${res.artifact.title}」（仅本聊天）`,
        )
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err))
      } finally {
        setBusyId(null)
      }
    },
    [conversation, setShowMembers, closeBrowserPane, refresh],
  )

  const createFromFile = useCallback(
    async (fileInput: FilePreviewInput & { title?: string; forceLocal?: boolean }): Promise<boolean> => {
      const targetProjectId = fileInput.projectId || projectId
      if (!targetProjectId) {
        toast.error('当前未绑定项目，无法保存为产物')
        return false
      }
      const isGroupEntry = conversation?.kind === 'group'
      const hasConversation = Boolean(conversation?.id)
      const initialScope: ArtifactShareScope = isGroupEntry
        ? 'group'
        : hasConversation
          ? 'message'
          : 'project'
      const producerBotId = directBotId || activeBotId || 'me'
      const resolvedTabId =
        conversation?.kind === 'direct'
          ? (activeTabId ?? defaultTabId(conversation.id))
          : undefined
      setBusyId(`file:${fileInput.href}`)
      try {
        const res = await window.desktopApi.artifacts.createFromFile({
          projectId: targetProjectId,
          href: fileInput.href,
          basePath: fileInput.basePath,
          artifactId: fileInput.artifactId,
          artifactSourceId: fileInput.artifactSourceId,
          forceLocal: fileInput.forceLocal,
          title: fileInput.title,
          conversationId: conversation?.id ?? '',
          tabId: resolvedTabId,
          producerBotId,
          shareScope: initialScope,
          sharedGroupId: isGroupEntry && conversation ? conversation.id : null,
        })
        if (!res.ok) {
          toast.error(res.error || '存为产物失败')
          return false
        }
        useWorkspaceStore.getState().upsertLocalArtifact(res.artifact)
        setShowMembers(false)
        closeBrowserPane()
        setActiveDoc(null)
        setActiveTab(
          isGroupEntry ? 'context' : hasConversation ? 'conversation' : 'project',
        )
        setOpen(true)
        setRecentlyCreatedId(res.artifact.id)
        if (highlightTimerRef.current !== null) {
          window.clearTimeout(highlightTimerRef.current)
        }
        highlightTimerRef.current = window.setTimeout(() => {
          setRecentlyCreatedId((curr) => (curr === res.artifact.id ? null : curr))
        }, 2600)
        await refresh()
        toast.success(
          isGroupEntry
            ? `已存为群产物「${res.artifact.title}」（本群共享）`
            : hasConversation
              ? `已存为产物「${res.artifact.title}」（仅本聊天）`
              : `已存为项目产物「${res.artifact.title}」（全项目共享）`,
        )
        return true
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err))
        return false
      } finally {
        setBusyId(null)
      }
    },
    [projectId, conversation, directBotId, activeBotId, activeTabId, setShowMembers, closeBrowserPane, refresh],
  )

  const createFromContent = useCallback(
    async (input: {
      content: string
      title?: string
      format?: ArtifactFormat
      fileName?: string
      messageId?: string | null
      producerBotId?: string
    }): Promise<boolean> => {
      if (!projectId) {
        toast.error('当前未绑定项目，无法保存为产物')
        return false
      }
      const isGroupEntry = conversation?.kind === 'group'
      const hasConversation = Boolean(conversation?.id)
      const initialScope: ArtifactShareScope = isGroupEntry
        ? 'group'
        : hasConversation
          ? 'message'
          : 'project'
      const producerBotId = input.producerBotId || directBotId || activeBotId || 'me'
      const resolvedTabId =
        conversation?.kind === 'direct'
          ? (activeTabId ?? defaultTabId(conversation.id))
          : undefined
      setBusyId(`content:${input.fileName || input.title || 'artifact'}`)
      try {
        const res = await window.desktopApi.artifacts.createFromMessage({
          projectId,
          conversationId: conversation?.id ?? '',
          tabId: resolvedTabId,
          messageId: input.messageId ?? null,
          producerBotId,
          title: input.title,
          content: input.content,
          format: input.format,
          fileName: input.fileName,
          shareScope: initialScope,
          sharedGroupId: isGroupEntry && conversation ? conversation.id : null,
        })
        if (!res.ok) {
          toast.error(res.error || '存为产物失败')
          return false
        }
        useWorkspaceStore.getState().upsertLocalArtifact(res.artifact)
        setShowMembers(false)
        closeBrowserPane()
        setActiveDoc(null)
        setActiveTab(
          isGroupEntry ? 'context' : hasConversation ? 'conversation' : 'project',
        )
        setOpen(true)
        setRecentlyCreatedId(res.artifact.id)
        if (highlightTimerRef.current !== null) {
          window.clearTimeout(highlightTimerRef.current)
        }
        highlightTimerRef.current = window.setTimeout(() => {
          setRecentlyCreatedId((curr) => (curr === res.artifact.id ? null : curr))
        }, 2600)
        await refresh()
        toast.success(
          isGroupEntry
            ? `已存为群产物「${res.artifact.title}」（本群共享）`
            : hasConversation
              ? `已存为产物「${res.artifact.title}」（仅本聊天）`
              : `已存为项目产物「${res.artifact.title}」（全项目共享）`,
        )
        return true
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err))
        return false
      } finally {
        setBusyId(null)
      }
    },
    [projectId, conversation, directBotId, activeBotId, activeTabId, setShowMembers, closeBrowserPane, refresh],
  )

  const updateShare = useCallback(
    async (
      artifact: ArtifactRef,
      next: {
        shareScope: ArtifactShareScope
        sharedBotId?: string | null
        sharedGroupId?: string | null
      },
    ) => {
      const targetProjectId = artifact.projectId || projectId
      if (!targetProjectId) return
      setBusyId(artifact.id)
      try {
        const res = await window.desktopApi.artifacts.updateShare({
          projectId: targetProjectId,
          artifactId: artifact.id,
          shareScope: next.shareScope,
          sharedBotId: next.sharedBotId,
          sharedGroupId: next.sharedGroupId,
        })
        if (!res.ok) {
          toast.error(res.error)
          return
        }
        useWorkspaceStore.getState().upsertLocalArtifact(res.artifact)
        setActiveDoc((prev) =>
          prev?.artifact?.id === res.artifact.id ? { ...prev, artifact: res.artifact } : prev,
        )
        await refresh()
        const scopeLabel: Record<ArtifactShareScope, string> = {
          message: '仅本聊天',
          bot: 'Bot 通用',
          group: '本群共享',
          project: '全项目',
        }
        toast.success(`已将「${res.artifact.title}」设为「${scopeLabel[next.shareScope]}」`)
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err))
      } finally {
        setBusyId(null)
      }
    },
    [projectId, refresh],
  )

  const searchQuery = projectId ? (queryByProject[projectId] ?? '') : ''

  const setSearchQuery = useCallback(
    (next: string) => {
      if (!projectId) return
      setQueryByProject((prev) => (prev[projectId] === next ? prev : { ...prev, [projectId]: next }))
    },
    [projectId],
  )

  const expandedSourceIds = useMemo(
    () => new Set(projectId ? (expandedSourceIdsByProject[projectId] ?? []) : []),
    [projectId, expandedSourceIdsByProject],
  )

  const toggleSourceExpanded = useCallback(
    (sourceId: string) => {
      if (!projectId) return
      setExpandedSourceIdsByProject((prev) => {
        const list = prev[projectId] ?? []
        const exists = list.includes(sourceId)
        const nextList = exists ? list.filter((id) => id !== sourceId) : [...list, sourceId]
        return { ...prev, [projectId]: nextList }
      })
    },
    [projectId],
  )

  const renameArtifactItem = useCallback(
    async (artifact: ArtifactRef, title: string): Promise<boolean> => {
      const cleanTitle = title.trim()
      if (!cleanTitle) {
        toast.error('产物名称不能为空')
        return false
      }
      if (cleanTitle === artifact.title) return true
      const targetProjectId = artifact.projectId || projectId
      if (!targetProjectId) return false
      setBusyId(artifact.id)
      try {
        const res = await window.desktopApi.artifacts.renameItem({
          projectId: targetProjectId,
          artifactId: artifact.id,
          title: cleanTitle,
        })
        if (!res.ok) {
          toast.error(res.error)
          return false
        }
        useWorkspaceStore.getState().upsertLocalArtifact(res.artifact)
        setActiveDoc((prev) =>
          prev?.artifact?.id === res.artifact.id
            ? { ...prev, title: res.artifact.title, artifact: res.artifact }
            : prev,
        )
        await refresh()
        toast.success(`已重命名为「${res.artifact.title}」`)
        return true
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err))
        return false
      } finally {
        setBusyId(null)
      }
    },
    [projectId, refresh],
  )

  const deleteArtifactItem = useCallback(
    async (artifact: ArtifactRef) => {
      const targetProjectId = artifact.projectId || projectId
      setBusyId(artifact.id)
      try {
        const res = await window.desktopApi.artifacts.deleteItem(targetProjectId, artifact.id)
        if (!res.ok) {
          toast.error(res.error || '删除产物失败')
          return
        }
        useWorkspaceStore.getState().removeLocalArtifact(artifact.id)
        setActiveDoc((prev) => (prev?.artifact?.id === artifact.id ? null : prev))
        await refresh()
        toast.success(`已删除产物「${artifact.title}」`)
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err))
      } finally {
        setBusyId(null)
      }
    },
    [projectId, refresh],
  )

  const quoteToComposer = useCallback(
    async (target: { artifact?: ArtifactRef; sourceId?: string; relPath?: string; title?: string }) => {
      const targetProjectId = target.artifact?.projectId || projectId
      if (!targetProjectId) return
      try {
        const res = await window.desktopApi.artifacts.prepareAttachment({
          projectId: targetProjectId,
          artifactId: target.artifact?.id,
          sourceId: target.sourceId,
          relPath: target.relPath,
        })
        if (!res.ok) {
          toast.error(res.error)
          return
        }
        onAttachToComposer(res.attachment)
        toast.success(`已引用「${target.title || target.artifact?.title || res.attachment.name}」到输入框`)
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err))
      }
    },
    [projectId, onAttachToComposer],
  )

  const openWebShareDialog = useCallback(
    (target: WebShareDialogTarget | null) => {
      setWebShareModal({ open: true, target })
      void refreshWebShares()
    },
    [refreshWebShares],
  )

  const closeWebShareDialog = useCallback(() => {
    setWebShareModal({ open: false, target: null })
  }, [])

  const createWebShare = useCallback(
    async (input: CreateArtifactWebShareInput): Promise<ArtifactWebShareInfo | null> => {
      try {
        const res = await window.desktopApi.artifacts.createWebShare(input)
        if (!res.ok) {
          toast.error(res.error)
          return null
        }
        await refreshWebShares()
        return res.share
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err))
        return null
      }
    },
    [refreshWebShares],
  )

  const revokeWebShare = useCallback(
    async (token: string) => {
      try {
        const res = await window.desktopApi.artifacts.revokeWebShare(token)
        if (!res.ok) {
          toast.error(res.error || '停止外链失败')
          return
        }
        await refreshWebShares()
        toast.success('已停止网页外链')
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err))
      }
    },
    [refreshWebShares],
  )

  const stopAllWebShares = useCallback(async () => {
    try {
      await window.desktopApi.artifacts.stopAllWebShares()
      await refreshWebShares()
      toast.success('已停止全部网页外链')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }, [refreshWebShares])

  const activeWebShareTargetKeys = useMemo(
    () => new Set(webShares.map((s) => s.targetKey)),
    [webShares],
  )

  const sourceEntriesCount = useMemo(
    () => sources.reduce((sum, s) => sum + s.entries.length, 0),
    [sources],
  )

  return {
    open,
    width,
    isResizing,
    activeTab,
    setActiveTab,
    loading,
    scopedItems,
    conversationArtifacts,
    botArtifacts,
    groupArtifacts,
    projectSharedArtifacts,
    sources,
    sourceEntriesCount,
    activeDoc,
    setActiveDoc,
    busyId,
    recentlyCreatedId,
    searchQuery,
    setSearchQuery,
    expandedSourceIds,
    toggleSourceExpanded,
    webShares,
    activeWebShareTargetKeys,
    webShareModal,
    refresh,
    refreshWebShares,
    openPane,
    closePane,
    togglePane,
    startResize,
    openArtifactItem,
    openSourceEntry,
    createFromMessage,
    createFromFile,
    createFromContent,
    updateShare,
    renameArtifactItem,
    deleteArtifactItem,
    quoteToComposer,
    openWebShareDialog,
    closeWebShareDialog,
    createWebShare,
    revokeWebShare,
    stopAllWebShares,
  }
}
