import type { Dispatch, RefObject, SetStateAction } from 'react'
import { MessageCircle } from 'lucide-react'
import type { BotSkillInfo } from '@shared/ipc'
import type { ModelOption } from '@shared/events'
import {
  directPaneKey,
  type ArtifactRef,
  type Conversation,
  type DirectTab,
  type EngineId,
  type HostConfig,
  type InteractionResolution,
  type Message,
  type Person,
  type Project,
  type ProxyConfig,
  type ThinkingLevel,
} from '@shared/types'
import type { useWorkspaceStore } from '../store/useWorkspaceStore'
import type { QueuedSend } from '../store/send-queue'
import type { useBrowserPreview } from '../hooks/useBrowserPreview'
import type { useArtifactsWorkspace } from '../hooks/useArtifactsWorkspace'
import type { useComposerController } from '../hooks/useComposerController'
import type { useDirectTabs } from '../hooks/useDirectTabs'
import type { useGitChanges } from '../hooks/useGitChanges'
import type { useChatScrollAndShortcuts } from '../hooks/useChatScrollAndShortcuts'
import { INITIAL_RENDER_WINDOW } from '../hooks/useChatScrollAndShortcuts'
import type { useBtw } from './BtwPanel'
import { ChatHeaderBar } from './ChatHeaderBar'
import { SimpleModeHeader } from './SimpleModeHeader'
import { SessionHistoryView } from './SessionHistoryView'
import { DirectChatPane } from './DirectChatPane'
import { GroupChatPane } from './GroupChatPane'

export interface WorkspaceChatMainProps {
  isSimpleMode: boolean
  conversation: Conversation | undefined
  directBotId: string
  effectiveProjectId: string
  projectConversations: Conversation[]
  people: Record<string, Person>
  hosts: HostConfig[]
  activeHost: HostConfig
  activeProject: Project | undefined
  projectExecHost: HostConfig
  activeBotId: string
  proxy: ProxyConfig
  availableEngines: EngineId[]
  modelsByEngine: Record<string, ModelOption[]>
  activeStreams: Record<string, { messageId: string; conversationId: string; tabId?: string; botId: string }>
  remoteProxyBySession: Record<string, { url: string; tabId: string }>
  sendQueue: QueuedSend[]
  messagesByBucket: Record<string, Message[]>
  visible: Message[]
  hasMoreMessages: Record<string, boolean>
  loadingOlderMessages: Record<string, boolean>
  currentBotTabs: DirectTab[]
  primaryTab: DirectTab | undefined
  secondaryTab: DirectTab | undefined
  focusedTab: DirectTab | undefined
  isSplit: boolean
  focusedPane: 'primary' | 'secondary'
  setFocusedPane: Dispatch<SetStateAction<'primary' | 'secondary'>>
  streamingTabIds: Set<string>
  activeGitCwd: string
  defaultDirectoryCwd: string
  groupDraftText: string
  draftMentionedBots: string[]
  groupBots: string[]
  showMembers: boolean
  setShowMembers: Dispatch<SetStateAction<boolean>>
  botSkillsById: Record<string, BotSkillInfo[]>
  compactingTabs: Record<string, boolean>
  syncedMsgIds: Record<string, boolean>
  expandedToolIds: Record<string, boolean>
  expandedArtifactIds: Record<string, boolean>
  expandedRouteMsgId: string | null
  setExpandedRouteMsgId: Dispatch<SetStateAction<string | null>>
  retryError: string
  setRetryError: Dispatch<SetStateAction<string>>
  retryingGroupBots: Record<string, boolean>
  emptyArtifacts: ArtifactRef[]
  groupLogoInputRef: RefObject<HTMLInputElement | null>
  btw: ReturnType<typeof useBtw>
  tabs: ReturnType<typeof useDirectTabs>
  git: ReturnType<typeof useGitChanges>
  browser: ReturnType<typeof useBrowserPreview>
  artifacts: ReturnType<typeof useArtifactsWorkspace>
  projectBots: Person[]
  projectGroups: Conversation[]
  composer: ReturnType<typeof useComposerController>
  scroll: ReturnType<typeof useChatScrollAndShortcuts>
  resolveGroupModel: (bot: Person) => { engine: EngineId; model: string; thinkingLevel: ThinkingLevel }
  updateTerminalSlot: (tabId: string, element: HTMLDivElement | null) => void
  handleSelectConversation: (id: string) => void
  syncDirectReplyToGroup: (targetGroupId: string, botName: string, message: Message) => Promise<void>
  retryGroupBot: (userMessageId: string, botId: string) => Promise<void>
  handleOpenBubbleFile: (href: string, projectId?: string) => void
  handleToggleTool: (tid: string) => void
  handleToggleArtifact: (aid: string) => void
  handleNoopPinArtifact: () => void
  handleNoopUnpinArtifact: () => void
  handleResolveApproval: (mid: string, dec: 'approved' | 'rejected' | InteractionResolution) => void
  handleRequestCompactContext: (convId: string, tab: DirectTab, botId: string) => Promise<void>
  ensureBotSkillsLoaded: (botId: string) => void
  onUploadGroupLogo: (file: File | undefined) => void
  onLoadHistory: ReturnType<typeof useWorkspaceStore.getState>['listSessionHistory']
  onRestoreSession: (botId: string, tabId: string, paneKey: string) => Promise<boolean>
  onDeleteSession: (botId: string, tabId: string) => Promise<void>
}

export function WorkspaceChatMain(props: WorkspaceChatMainProps) {
  const {
    isSimpleMode,
    conversation,
    directBotId,
    effectiveProjectId,
    projectConversations,
    people,
    hosts,
    activeHost,
    activeProject,
    projectExecHost,
    activeBotId,
    proxy,
    availableEngines,
    modelsByEngine,
    activeStreams,
    remoteProxyBySession,
    sendQueue,
    messagesByBucket,
    visible,
    hasMoreMessages,
    loadingOlderMessages,
    currentBotTabs,
    primaryTab,
    secondaryTab,
    focusedTab,
    isSplit,
    focusedPane,
    setFocusedPane,
    streamingTabIds,
    activeGitCwd,
    defaultDirectoryCwd,
    groupDraftText,
    draftMentionedBots,
    groupBots,
    showMembers,
    setShowMembers,
    botSkillsById,
    compactingTabs,
    syncedMsgIds,
    expandedToolIds,
    expandedArtifactIds,
    expandedRouteMsgId,
    setExpandedRouteMsgId,
    retryError,
    setRetryError,
    retryingGroupBots,
    emptyArtifacts,
    groupLogoInputRef,
    btw,
    tabs,
    git,
    browser,
    artifacts,
    projectBots,
    projectGroups,
    composer,
    scroll,
    resolveGroupModel,
    updateTerminalSlot,
    handleSelectConversation,
    syncDirectReplyToGroup,
    retryGroupBot,
    handleOpenBubbleFile,
    handleToggleTool,
    handleToggleArtifact,
    handleNoopPinArtifact,
    handleNoopUnpinArtifact,
    handleResolveApproval,
    handleRequestCompactContext,
    ensureBotSkillsLoaded,
    onUploadGroupLogo,
    onLoadHistory,
    onRestoreSession,
    onDeleteSession,
  } = props

  const renderDirectPane = (botId: string, tab: DirectTab, pane: 'primary' | 'secondary', simpleMode = false) => (
    <DirectChatPane
      key={`${pane}-${tab.id}`}
      botId={botId}
      tab={tab}
      pane={pane}
      simpleMode={simpleMode}
      isSplit={simpleMode ? false : isSplit}
      focusedPane={focusedPane}
      setFocusedPane={setFocusedPane}
      conversation={conversation!}
      projectConversations={projectConversations}
      people={people}
      hosts={hosts}
      activeHost={activeHost}
      activeProject={activeProject}
      effectiveProjectId={effectiveProjectId}
      projectExecHost={projectExecHost}
      defaultDirectoryCwd={defaultDirectoryCwd}
      activeGitCwd={activeGitCwd}
      visibleGitEntries={git.visibleGitStatus?.entries}
      messagesByBucket={messagesByBucket}
      hasMoreMessages={hasMoreMessages}
      loadingOlderMessages={loadingOlderMessages}
      renderLimitByBucket={scroll.renderLimitByBucket}
      initialRenderWindow={INITIAL_RENDER_WINDOW}
      sendQueue={sendQueue}
      activeStreams={activeStreams}
      availableEngines={availableEngines}
      modelsByEngine={modelsByEngine}
      botSkillsById={botSkillsById}
      drafts={composer.drafts}
      setDrafts={composer.setDrafts}
      pendingAttachments={composer.pendingAttachments}
      pickedElements={composer.pickedElements}
      selectedTargetHosts={composer.selectedTargetHosts}
      planModes={composer.planModes}
      togglePlanMode={composer.togglePlanMode}
      directMentionTabId={composer.directMentionTabId}
      setDirectMentionTabId={composer.setDirectMentionTabId}
      directMentionIndex={composer.directMentionIndex}
      setDirectMentionIndex={composer.setDirectMentionIndex}
      dragOverKey={composer.dragOverKey}
      setDragOverKey={composer.setDragOverKey}
      sendWarning={composer.sendWarning}
      setSendWarning={composer.setSendWarning}
      compactingTabs={compactingTabs}
      syncedMsgIds={syncedMsgIds}
      expandedToolIds={expandedToolIds}
      expandedArtifactIds={expandedArtifactIds}
      emptyArtifacts={emptyArtifacts}
      btw={btw}
      directScrollRefs={scroll.directScrollRefs}
      directInputRefs={composer.directInputRefs}
      toggleSplit={tabs.toggleSplit}
      updateTerminalSlot={updateTerminalSlot}
      handleLoadOlderForContainer={scroll.handleLoadOlderForContainer}
      handleSelectConversation={handleSelectConversation}
      syncDirectReplyToGroup={syncDirectReplyToGroup}
      openUrlInPreview={browser.openUrlInPreview}
      handleOpenBubbleFile={handleOpenBubbleFile}
      handleToggleTool={handleToggleTool}
      handleToggleArtifact={handleToggleArtifact}
      projectBots={projectBots}
      projectGroups={projectGroups}
      onSaveAsArtifact={artifacts.createFromMessage}
      onSaveFileAsArtifact={artifacts.createFromFile}
      onSaveContentAsArtifact={artifacts.createFromContent}
      onOpenArtifact={artifacts.openArtifactItem}
      onQuoteArtifact={(art) => artifacts.quoteToComposer({ artifact: art })}
      onShareArtifactWeb={(art) =>
        artifacts.openWebShareDialog({
          projectId: art.projectId || effectiveProjectId,
          artifactId: art.id,
          title: art.title,
          subtitle: art.ref,
          artifact: art,
        })
      }
      activeWebShareTargetKeys={artifacts.activeWebShareTargetKeys}
      onUpdateArtifactShare={artifacts.updateShare}
      onDeleteArtifactItem={artifacts.deleteArtifactItem}
      handleNoopPinArtifact={handleNoopPinArtifact}
      handleNoopUnpinArtifact={handleNoopUnpinArtifact}
      handleResolveApproval={handleResolveApproval}
      handleOpenFileDiff={git.handleOpenFileDiff}
      handleOpenAllDiffs={git.handleOpenAllDiffs}
      handleRequestCompactContext={handleRequestCompactContext}
      setTabDirectory={tabs.setTabDirectory}
      pickTabDirectory={tabs.pickTabDirectory}
      openNewTab={tabs.openNewTab}
      addFilesToComposer={composer.addFilesToComposer}
      handlePickComposerAttachments={composer.handlePickComposerAttachments}
      handleComposerPaste={composer.handleComposerPaste}
      handleComposerHistoryKeyDown={composer.handleComposerHistoryKeyDown}
      resetInputHistory={composer.resetInputHistory}
      ensureBotSkillsLoaded={ensureBotSkillsLoaded}
      insertSkillMention={composer.insertSkillMention}
      attachTargetHost={composer.attachTargetHost}
      handleSend={composer.handleSend}
      renderSendQueue={composer.renderSendQueue}
      renderPendingAttachments={composer.renderPendingAttachments}
      renderPickedElements={composer.renderPickedElements}
      renderTargetHosts={composer.renderTargetHosts}
    />
  )

  return (
    <main className="chat">
      {conversation ? (
        <>
          {isSimpleMode ? (
            <SimpleModeHeader
              activeTab={primaryTab}
              activeGitCwd={activeGitCwd}
              gitChangeCount={git.gitChangeCount}
              showGitChanges={git.showGitChanges}
              gitDiffOpen={git.visibleGitDiffPane.open}
              gitGraphOpen={git.gitGraphOpen}
              browserOpen={browser.browserState.open}
              artifactsOpen={artifacts.open}
              activeWebShareCount={artifacts.webShares.length}
              editingTabId={tabs.editingTabId}
              editingTabTitle={tabs.editingTabTitle}
              onStartRenameTab={(tab) => {
                tabs.setEditingTabId(tab.id)
                tabs.setEditingTabTitle(tab.title)
              }}
              onChangeEditingTitle={tabs.setEditingTabTitle}
              onCommitRenameTab={() => void tabs.commitRenameTab()}
              onCancelRenameTab={() => tabs.setEditingTabId(null)}
              onToggleGitChanges={() => {
                artifacts.closePane()
                git.toggleCodeWorkspace()
              }}
              onToggleGitGraph={() => {
                artifacts.closePane()
                git.toggleGitGraph()
              }}
              onToggleBrowser={() => {
                artifacts.closePane()
                git.closeCodeWorkspace()
                browser.toggleBrowserPane()
              }}
              onToggleArtifacts={() => {
                git.closeCodeWorkspace()
                artifacts.togglePane('conversation')
              }}
            />
          ) : (
            <ChatHeaderBar
              conversation={conversation}
              directBotId={directBotId}
              effectiveProjectId={effectiveProjectId}
              people={people}
              activeHost={activeHost}
              projectExecHost={projectExecHost}
              proxy={proxy}
              modelsByEngine={modelsByEngine}
              activeStreams={activeStreams}
              remoteProxyBySession={remoteProxyBySession}
              currentBotTabs={currentBotTabs}
              primaryTab={primaryTab}
              secondaryTab={secondaryTab}
              focusedTab={focusedTab}
              isSplit={isSplit}
              focusedPane={focusedPane}
              streamingTabIds={streamingTabIds}
              activeGitCwd={activeGitCwd}
              defaultDirectoryCwd={defaultDirectoryCwd}
              gitChangeCount={git.gitChangeCount}
              showGitChanges={git.showGitChanges}
              gitDiffOpen={git.visibleGitDiffPane.open}
              gitGraphOpen={git.gitGraphOpen}
              browserOpen={browser.browserState.open}
              artifactsOpen={artifacts.open}
              activeWebShareCount={artifacts.webShares.length}
              showMembers={showMembers}
              sessionHistoryOpen={tabs.sessionHistoryOpen}
              editingTabId={tabs.editingTabId}
              editingTabTitle={tabs.editingTabTitle}
              tabMenu={tabs.tabMenu}
              tabMenuRef={tabs.tabMenuRef}
              groupLogoInputRef={groupLogoInputRef}
              onToggleGitChanges={() => {
                setShowMembers(false)
                artifacts.closePane()
                git.toggleCodeWorkspace()
              }}
              onToggleGitGraph={() => {
                setShowMembers(false)
                artifacts.closePane()
                git.toggleGitGraph()
              }}
              onToggleBrowser={() => {
                artifacts.closePane()
                git.closeCodeWorkspace()
                browser.toggleBrowserPane()
              }}
              onToggleArtifacts={() => {
                git.closeCodeWorkspace()
                artifacts.togglePane(conversation?.kind === 'group' ? 'context' : 'conversation')
              }}
              onToggleMembers={() =>
                setShowMembers((x) => {
                  const next = !x
                  if (next) {
                    artifacts.closePane()
                    browser.closeBrowserPane()
                    git.closeCodeWorkspace()
                  }
                  return next
                })
              }
              onUploadGroupLogo={onUploadGroupLogo}
              onSelectTab={tabs.selectTab}
              onSetSessionHistoryOpen={tabs.setSessionHistoryOpen}
              onSetEditingTabId={tabs.setEditingTabId}
              onSetEditingTabTitle={tabs.setEditingTabTitle}
              onCommitRenameTab={tabs.commitRenameTab}
              onSetTabMenu={tabs.setTabMenu}
              onCloseTab={tabs.handleCloseTab}
              onCloseTabBatch={tabs.handleCloseTabBatch}
              onToggleSplit={tabs.toggleSplit}
              onOpenNewTab={tabs.openNewTab}
            />
          )}

          <div className="chat-body">
            {conversation.kind === 'direct' && directBotId && tabs.sessionHistoryOpen ? (
              <SessionHistoryView
                projectId={effectiveProjectId}
                botId={directBotId}
                botName={
                  isSimpleMode
                    ? activeProject?.kind === 'general'
                      ? '通用对话'
                      : activeProject?.name ?? '会话'
                    : people[directBotId]?.name ?? 'Bot'
                }
                projectName={activeProject?.kind === 'project' ? activeProject.name : undefined}
                activeTabId={primaryTab?.id}
                splitTabId={isSimpleMode ? undefined : secondaryTab?.id}
                activeStreamTabIds={
                  new Set(
                    Object.values(activeStreams)
                      .filter((s) => s.conversationId === conversation.id && s.tabId)
                      .map((s) => s.tabId!),
                  )
                }
                onLoadHistory={onLoadHistory}
                onSelectSession={async (tabId) => {
                  const pKey = directPaneKey(effectiveProjectId, directBotId)
                  const alreadyOpen = currentBotTabs.some((t) => t.id === tabId)
                  if (alreadyOpen) {
                    await tabs.selectTab(directBotId, tabId)
                  } else {
                    await onRestoreSession(directBotId, tabId, pKey)
                  }
                  tabs.setSessionHistoryOpen(false)
                }}
                onNewChat={() => {
                  tabs.setSessionHistoryOpen(false)
                  void tabs.openNewTab(directBotId, 'chat')
                }}
                onDeleteSession={async (tabId) => {
                  const isOpen = currentBotTabs.some((t) => t.id === tabId)
                  if (isOpen && currentBotTabs.length > 1) {
                    await tabs.handleCloseTab(directBotId, tabId)
                  }
                  await onDeleteSession(directBotId, tabId)
                }}
              />
            ) : conversation.kind === 'direct' && directBotId && primaryTab ? (
              <div className={`chat-panes ${!isSimpleMode && isSplit ? 'split' : ''}`}>
                {renderDirectPane(directBotId, primaryTab, 'primary', isSimpleMode)}
                {!isSimpleMode && secondaryTab && renderDirectPane(directBotId, secondaryTab, 'secondary', false)}
              </div>
            ) : (
              <GroupChatPane
                conversation={conversation}
                people={people}
                hosts={hosts}
                activeHost={activeHost}
                activeProject={activeProject}
                effectiveProjectId={effectiveProjectId}
                projectExecHost={projectExecHost}
                activeBotId={activeBotId}
                activeGitCwd={activeGitCwd}
                visibleGitEntries={git.visibleGitStatus?.entries}
                visible={visible}
                hasMoreMessages={hasMoreMessages}
                loadingOlderMessages={loadingOlderMessages}
                renderLimitByBucket={scroll.renderLimitByBucket}
                initialRenderWindow={INITIAL_RENDER_WINDOW}
                sendQueue={sendQueue}
                activeStreams={activeStreams}
                availableEngines={availableEngines}
                modelsByEngine={modelsByEngine}
                botSkillsById={botSkillsById}
                groupDraftText={groupDraftText}
                draftMentionedBots={draftMentionedBots}
                groupBots={groupBots}
                setDrafts={composer.setDrafts}
                pendingAttachments={composer.pendingAttachments}
                pickedElements={composer.pickedElements}
                selectedTargetHosts={composer.selectedTargetHosts}
                planModes={composer.planModes}
                togglePlanMode={composer.togglePlanMode}
                pinnedArtifacts={composer.pinnedArtifacts}
                selectedContextMessageIds={composer.selectedContextMessageIds}
                setSelectedContextMessageIds={composer.setSelectedContextMessageIds}
                contextScope={composer.contextScope}
                setContextScope={composer.setContextScope}
                mentionOpen={composer.mentionOpen}
                setMentionOpen={composer.setMentionOpen}
                mentionIndex={composer.mentionIndex}
                setMentionIndex={composer.setMentionIndex}
                expandedRouteMsgId={expandedRouteMsgId}
                setExpandedRouteMsgId={setExpandedRouteMsgId}
                dragOverKey={composer.dragOverKey}
                setDragOverKey={composer.setDragOverKey}
                sendWarning={composer.sendWarning}
                setSendWarning={composer.setSendWarning}
                retryError={retryError}
                setRetryError={setRetryError}
                retryingGroupBots={retryingGroupBots}
                expandedToolIds={expandedToolIds}
                expandedArtifactIds={expandedArtifactIds}
                groupScrollRef={scroll.groupScrollRef}
                groupInputRef={composer.groupInputRef}
                bottomRef={scroll.bottomRef}
                resolveGroupModel={resolveGroupModel}
                handleLoadOlderForContainer={scroll.handleLoadOlderForContainer}
                openUrlInPreview={browser.openUrlInPreview}
                handleOpenBubbleFile={handleOpenBubbleFile}
                retryGroupBot={retryGroupBot}
                handleToggleTool={handleToggleTool}
                handleToggleArtifact={handleToggleArtifact}
                projectBots={projectBots}
                projectGroups={projectGroups}
                onSaveAsArtifact={artifacts.createFromMessage}
                onSaveFileAsArtifact={artifacts.createFromFile}
                onSaveContentAsArtifact={artifacts.createFromContent}
                onOpenArtifact={artifacts.openArtifactItem}
                onQuoteArtifact={(art) => artifacts.quoteToComposer({ artifact: art })}
                onShareArtifactWeb={(art) =>
                  artifacts.openWebShareDialog({
                    projectId: art.projectId || effectiveProjectId,
                    artifactId: art.id,
                    title: art.title,
                    subtitle: art.ref,
                    artifact: art,
                  })
                }
                activeWebShareTargetKeys={artifacts.activeWebShareTargetKeys}
                onUpdateArtifactShare={artifacts.updateShare}
                onDeleteArtifactItem={artifacts.deleteArtifactItem}
                handlePinCurrentGroupArtifact={composer.handlePinCurrentGroupArtifact}
                handleUnpinCurrentGroupArtifact={composer.handleUnpinCurrentGroupArtifact}
                unpinArtifact={composer.unpinArtifact}
                handleResolveApproval={handleResolveApproval}
                handleOpenFileDiff={git.handleOpenFileDiff}
                handleOpenAllDiffs={git.handleOpenAllDiffs}
                openHandoffTab={tabs.openHandoffTab}
                addFilesToComposer={composer.addFilesToComposer}
                handlePickComposerAttachments={composer.handlePickComposerAttachments}
                handleComposerPaste={composer.handleComposerPaste}
                handleComposerHistoryKeyDown={composer.handleComposerHistoryKeyDown}
                resetInputHistory={composer.resetInputHistory}
                ensureBotSkillsLoaded={ensureBotSkillsLoaded}
                appendMention={composer.appendMention}
                insertSkillMention={composer.insertSkillMention}
                attachTargetHost={composer.attachTargetHost}
                handleSend={composer.handleSend}
                renderSendQueue={composer.renderSendQueue}
                renderPendingAttachments={composer.renderPendingAttachments}
                renderPickedElements={composer.renderPickedElements}
                renderTargetHosts={composer.renderTargetHosts}
              />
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
  )
}
