import {
  SKILL_CURATOR_BOT_ID,
  SKILL_CURATOR_PROJECT_ID,
  defaultTabId,
  directConvId,
  messageBucketKey,
} from '@shared/types'
import { EMPTY_MESSAGES } from '../store/message-buckets'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import { SkillLibraryView } from './SkillLibraryView'
import type { ConfirmDialogState } from '../ui'

interface SkillLibraryPanelProps {
  onRequestConfirm: (dialog: ConfirmDialogState | null) => void
  onOpenUrl: (url: string) => void
}

export function SkillLibraryPanel({ onRequestConfirm, onOpenUrl }: SkillLibraryPanelProps) {
  const people = useWorkspaceStore((s) => s.people)
  const conversations = useWorkspaceStore((s) => s.conversations)
  const directTabs = useWorkspaceStore((s) => s.directTabs)
  const messagesByBucket = useWorkspaceStore((s) => s.messagesByBucket)
  const activeStreams = useWorkspaceStore((s) => s.activeStreams)
  const availableEngines = useWorkspaceStore((s) => s.availableEngines)
  const modelsByEngine = useWorkspaceStore((s) => s.modelsByEngine)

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
      onRequestConfirm={onRequestConfirm}
      onEnsureCurator={async () => {
        const res = await useWorkspaceStore.getState().ensureSkillCurator()
        return {
          bot: res.bot,
          conversationId: res.conversation.id,
          tabId: res.tab.id,
        }
      }}
      onSendCuratorMessage={async (conversationId, tabId, text, attachments) => {
        await useWorkspaceStore.getState().sendMessage({
          conversationId,
          projectId: SKILL_CURATOR_PROJECT_ID,
          tabId,
          text,
          attachments,
        })
      }}
      onStopCurator={async (streamKey) => {
        await useWorkspaceStore.getState().abortStream(streamKey)
      }}
      onUpdateCuratorConfig={async (botId, tabId, patch) => {
        const store = useWorkspaceStore.getState()
        await store.updateBot(botId, patch)
        const existingTab = useWorkspaceStore.getState().directTabs.find((t) => t.id === tabId)
        if (existingTab) {
          await store.upsertTab({ ...existingTab, ...patch })
        }
      }}
      onRefreshModels={async (eng) => {
        const store = useWorkspaceStore.getState()
        await store.refreshAvailableEngines()
        await store.refreshModels(eng)
      }}
      onPickAttachments={() => useWorkspaceStore.getState().pickAttachments()}
      onResolveApproval={async (messageId, decision) => {
        await useWorkspaceStore.getState().resolveApproval(messageId, decision)
      }}
      onOpenUrl={onOpenUrl}
    />
  )
}
