import { isHtmlPreviewUrl } from '@shared/html-preview'
import type {
  Conversation,
  DirectTab,
  HostConfig,
  Message,
  Person,
  Project,
} from '@shared/types'
import type { useArtifactsWorkspace } from '../hooks/useArtifactsWorkspace'
import type { useBrowserPreview } from '../hooks/useBrowserPreview'
import type { useChatScrollAndShortcuts } from '../hooks/useChatScrollAndShortcuts'
import type { useComposerController } from '../hooks/useComposerController'
import type { useDirectTabs } from '../hooks/useDirectTabs'
import type { useEntityDialogs } from '../hooks/useEntityDialogs'
import type { useGitChanges } from '../hooks/useGitChanges'
import { ArtifactsPane } from './ArtifactsPane'
import { ArtifactWebShareDialog } from './ArtifactWebShareDialog'
import { BrowserPreviewPane } from './BrowserPreviewPane'
import { fallbackTabTitle } from './browser-preview-utils'
import { CodeWorkspacePane } from './CodeWorkspacePane'
import { DetailsSidebar } from './DetailsSidebar'
import { RemoteDirectoryDialog } from './RemoteDirectoryDialog'

export interface WorkspaceSidePanelsProps {
  isSimpleMode: boolean
  theme: 'light' | 'dark'
  gitScopeKey: string
  activeGitCwd: string
  gitHostId: string | undefined
  currentBotTabs: DirectTab[]
  focusedTab: DirectTab | undefined
  conversation: Conversation | undefined
  showMembers: boolean
  onCloseMembers: () => void
  visible: Message[]
  people: Record<string, Person>
  activeHost: HostConfig
  activeProject: Project | undefined
  projectExecHost: HostConfig
  activeBotId: string
  activeStreams: Record<string, { conversationId: string; botId: string }>
  soul: Record<string, string>
  memory: Record<string, string>
  botDetailTab: 'info' | 'appearance'
  onBotDetailTabChange: (tab: 'info' | 'appearance') => void
  onPickLocalDir: () => Promise<string | null>
  onUpdateBot: (botId: string, patch: Partial<Person>) => Promise<void>
  git: ReturnType<typeof useGitChanges>
  browser: ReturnType<typeof useBrowserPreview>
  artifacts: ReturnType<typeof useArtifactsWorkspace>
  projectBots: Person[]
  projectGroups: Conversation[]
  tabs: ReturnType<typeof useDirectTabs>
  composer: ReturnType<typeof useComposerController>
  scroll: ReturnType<typeof useChatScrollAndShortcuts>
  dialogs: ReturnType<typeof useEntityDialogs>
}

export function WorkspaceSidePanels({
  isSimpleMode,
  theme,
  gitScopeKey,
  activeGitCwd,
  gitHostId,
  currentBotTabs,
  focusedTab,
  conversation,
  showMembers,
  onCloseMembers,
  visible,
  people,
  activeHost,
  activeProject,
  projectExecHost,
  activeBotId,
  activeStreams,
  soul,
  memory,
  botDetailTab,
  onBotDetailTabChange,
  onPickLocalDir,
  onUpdateBot,
  git,
  browser,
  artifacts,
  projectBots,
  projectGroups,
  tabs,
  composer,
  scroll,
  dialogs,
}: WorkspaceSidePanelsProps) {
  return (
    <>
      {git.showCodeWorkspace && activeGitCwd && (
        <CodeWorkspacePane
          // Remount on session/cwd/host switch so selected file, caches and tree state never leak across scopes.
          key={gitScopeKey}
          activeTab={git.codeWorkspaceTab}
          onTabChange={git.setCodeWorkspaceTab}
          cwd={activeGitCwd}
          hostId={gitHostId}
          themeMode={theme}
          width={git.gitDiffWidth}
          isResizing={git.isResizingGitDiff}
          onStartResize={git.startResizeGitDiff}
          onClose={git.closeCodeWorkspace}
          gitScopeKey={gitScopeKey}
          gitSummary={git.visibleGitStatus}
          gitLoading={git.gitStatusLoading}
          gitBusy={git.gitActionBusy}
          gitDiffState={git.visibleGitDiffPane}
          gitDiffRefreshTick={git.gitDiffRefreshTick}
          onRefreshGit={() => void git.refreshGitChanges()}
          onOpenFileDiff={git.handleOpenFileDiff}
          onOpenAllDiffs={git.handleOpenAllDiffs}
          onCloseGitDiff={git.closeGitDiffPane}
          onStagePaths={git.handleStageGitPaths}
          onUnstagePaths={git.handleUnstageGitPaths}
          onDiscardItems={git.handleDiscardGitItems}
        />
      )}

      {browser.browserState.open && browser.browserState.tabs.length > 0 && (
        <BrowserPreviewPane
          visible={browser.browserState.open}
          tabs={browser.browserState.tabs}
          activeTabId={browser.browserState.activeTabId}
          width={browser.browserWidth}
          isResizing={browser.isResizingBrowser}
          onStartResize={browser.startResizeBrowser}
          onSelectTab={browser.selectBrowserTab}
          onAddTab={browser.handleAddBrowserTab}
          onCloseTab={(tabId) => {
            const closing = browser.browserState.tabs.find((t) => t.id === tabId)
            const isLastTab = browser.browserState.tabs.length <= 1
            const wasArtifactTab = Boolean(
              closing && (closing.artifactOrigin || (closing.url && isHtmlPreviewUrl(closing.url))),
            )
            browser.handleCloseBrowserTab(tabId)
            if (isLastTab && wasArtifactTab && activeProject) {
              git.closeCodeWorkspace()
              artifacts.openPane()
            }
          }}
          onUpdateTab={browser.handleUpdateBrowserTab}
          onNavigateTab={browser.handleNavigateBrowserTab}
          onClosePane={browser.closeBrowserPane}
          onViewFileSource={browser.openFileSourceInPreview}
          onPickElement={composer.handlePickBrowserElement}
          onAttachScreenshot={composer.appendPendingAttachment}
          onOpenArtifacts={
            activeProject
              ? () => {
                  git.closeCodeWorkspace()
                  artifacts.openPane()
                }
              : undefined
          }
          activeWebShareTargetKeys={artifacts.activeWebShareTargetKeys}
          onQuoteArtifact={
            activeProject
              ? (origin) => {
                  const matchedArtifact = origin.artifactId
                    ? artifacts.scopedItems.find((a) => a.id === origin.artifactId)
                    : undefined
                  return artifacts.quoteToComposer({
                    artifact: matchedArtifact,
                    sourceId: origin.sourceId,
                    relPath: origin.relPath,
                    title: origin.title,
                  })
                }
              : undefined
          }
          onOpenArtifactWebShare={
            activeProject
              ? (origin) => {
                  const matchedArtifact = origin.artifactId
                    ? artifacts.scopedItems.find((a) => a.id === origin.artifactId)
                    : undefined
                  artifacts.openWebShareDialog({
                    projectId: origin.projectId || activeProject.id,
                    artifactId: origin.artifactId,
                    sourceId: origin.sourceId,
                    relPath: origin.relPath,
                    title: origin.title,
                    subtitle: matchedArtifact?.ref || origin.relPath,
                    artifact: matchedArtifact,
                  })
                }
              : undefined
          }
        />
      )}

      {artifacts.open && activeProject && (
        <ArtifactsPane
          project={activeProject}
          projectExecHost={projectExecHost}
          conversation={conversation}
          activeBotId={conversation?.kind === 'direct' ? (conversation.members[1] || activeBotId) : activeBotId}
          projectBots={projectBots}
          projectGroups={projectGroups}
          simpleMode={isSimpleMode}
          themeMode={theme}
          width={artifacts.width}
          isResizing={artifacts.isResizing}
          onStartResize={artifacts.startResize}
          onClose={artifacts.closePane}
          activeTab={artifacts.activeTab}
          onTabChange={artifacts.setActiveTab}
          loading={artifacts.loading}
          busyId={artifacts.busyId}
          recentlyCreatedId={artifacts.recentlyCreatedId}
          searchQuery={artifacts.searchQuery}
          onSearchQueryChange={artifacts.setSearchQuery}
          expandedSourceIds={artifacts.expandedSourceIds}
          onToggleSourceExpanded={artifacts.toggleSourceExpanded}
          conversationArtifacts={artifacts.conversationArtifacts}
          botArtifacts={artifacts.botArtifacts}
          groupArtifacts={artifacts.groupArtifacts}
          projectSharedArtifacts={artifacts.projectSharedArtifacts}
          sources={artifacts.sources}
          activeDoc={artifacts.activeDoc}
          onCloseDoc={() => artifacts.setActiveDoc(null)}
          onRefresh={artifacts.refresh}
          onPickLocalDir={onPickLocalDir}
          onOpenUrl={(url, opts) => {
            const currentDoc = artifacts.activeDoc
            artifacts.setActiveDoc(null)
            artifacts.closePane()
            browser.openUrlInPreview(url, {
              ...opts,
              artifactOrigin: opts?.external
                ? undefined
                : {
                    entryUrl: url,
                    title: opts?.title || currentDoc?.title || fallbackTabTitle(url),
                    projectId: currentDoc?.artifact?.projectId || activeProject.id,
                    artifactId: currentDoc?.artifact?.id,
                    sourceId: currentDoc?.sourceId,
                    relPath: currentDoc?.relPath,
                  },
            })
          }}
          onOpenArtifactItem={artifacts.openArtifactItem}
          onOpenSourceEntry={artifacts.openSourceEntry}
          onUpdateShare={artifacts.updateShare}
          onRenameItem={artifacts.renameArtifactItem}
          onDeleteItem={artifacts.deleteArtifactItem}
          onQuoteToComposer={artifacts.quoteToComposer}
          onInsertTextToComposer={composer.insertTextIntoComposer}
          onLocateMessage={scroll.jumpToMessage}
          pinnedArtifacts={
            conversation?.kind === 'group' ? (composer.pinnedArtifacts[conversation.id] ?? []) : undefined
          }
          onPinArtifact={
            conversation?.kind === 'group'
              ? (art) => composer.pinArtifactForHandoff(conversation.id, art)
              : undefined
          }
          onUnpinArtifact={
            conversation?.kind === 'group'
              ? (artifactId) => composer.unpinArtifact(conversation.id, artifactId)
              : undefined
          }
          activeWebShareCount={artifacts.webShares.length}
          activeWebShareTargetKeys={artifacts.activeWebShareTargetKeys}
          onOpenWebShare={artifacts.openWebShareDialog}
        />
      )}

      <ArtifactWebShareDialog
        open={artifacts.webShareModal.open}
        target={artifacts.webShareModal.target}
        activeShares={artifacts.webShares}
        onClose={artifacts.closeWebShareDialog}
        onRefreshShares={artifacts.refreshWebShares}
        onCreateOrUpdate={artifacts.createWebShare}
        onRevoke={artifacts.revokeWebShare}
        onStopAll={artifacts.stopAllWebShares}
      />

      {tabs.directoryPicker && (
        <RemoteDirectoryDialog
          open
          host={tabs.directoryPicker.host}
          initialPath={tabs.directoryPicker.cwd}
          onOpenChange={(open) => {
            if (!open) tabs.setDirectoryPicker(null)
          }}
          onSelect={(path) =>
            void tabs.setTabDirectory(tabs.directoryPicker!.tab, path).catch((err) => composer.setSendWarning(String(err)))
          }
        />
      )}

      {!isSimpleMode && (
        <DetailsSidebar
          botTabs={currentBotTabs}
          focusedTab={focusedTab}
          onFollowBot={(tab) => tabs.setTabDirectory(tab)}
          conversation={conversation}
          showMembers={showMembers}
          onClose={onCloseMembers}
          visibleMessages={visible}
          people={people}
          activeHost={activeHost}
          activeProject={activeProject}
          projectExecHost={projectExecHost}
          activeBotId={activeBotId}
          activeStreams={activeStreams}
          soul={soul}
          memory={memory}
          botSkillsCount={dialogs.botSkills.skills.length}
          botDetailTab={botDetailTab}
          onBotDetailTabChange={onBotDetailTabChange}
          logoError={dialogs.logoError}
          onReadLogo={dialogs.readLogo}
          onPickLocalDir={onPickLocalDir}
          onOpenGroupSettings={(draft) => {
            dialogs.setGroupDraft(draft)
            dialogs.setLogoError('')
            dialogs.setGroupSettingsOpen(true)
          }}
          onStartDirect={tabs.startDirect}
          onUpdateBot={onUpdateBot}
          onDeleteBot={dialogs.handleDeleteBot}
          onOpenDocModal={(kind) => {
            dialogs.setDocModalKind(kind)
            dialogs.setDocModalOpen(true)
          }}
          onOpenSkillsModal={(botId) => {
            dialogs.setSkillsModalOpen(true)
            void dialogs.refreshBotSkills(botId)
          }}
          onOpenToolPolicyModal={() => dialogs.setToolPolicyModalOpen(true)}
        />
      )}
    </>
  )
}
