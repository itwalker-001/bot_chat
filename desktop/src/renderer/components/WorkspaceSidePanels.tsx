import type {
  Conversation,
  DirectTab,
  FavoriteMessage,
  HostConfig,
  Message,
  Person,
  Project,
} from '@shared/types'
import type { useBrowserPreview } from '../hooks/useBrowserPreview'
import type { useChatScrollAndShortcuts } from '../hooks/useChatScrollAndShortcuts'
import type { useComposerController } from '../hooks/useComposerController'
import type { useDirectTabs } from '../hooks/useDirectTabs'
import type { useEntityDialogs } from '../hooks/useEntityDialogs'
import type { useGitChanges } from '../hooks/useGitChanges'
import { BrowserPreviewPane } from './BrowserPreviewPane'
import { DetailsSidebar } from './DetailsSidebar'
import { GitChangesSidebar } from './GitChangesSidebar'
import { GitDiffPane } from './GitDiffPane'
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
  botDetailTab: 'info' | 'appearance' | 'favorites'
  onBotDetailTabChange: (tab: 'info' | 'appearance' | 'favorites') => void
  favorites: FavoriteMessage[]
  onRemoveFavorite: (id: string) => void
  onPickLocalDir: () => Promise<string | null>
  onDeleteArtifact: (id: string) => Promise<void>
  onUpdateBot: (botId: string, patch: Partial<Person>) => Promise<void>
  git: ReturnType<typeof useGitChanges>
  browser: ReturnType<typeof useBrowserPreview>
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
  favorites,
  onRemoveFavorite,
  onPickLocalDir,
  onDeleteArtifact,
  onUpdateBot,
  git,
  browser,
  tabs,
  composer,
  scroll,
  dialogs,
}: WorkspaceSidePanelsProps) {
  return (
    <>
      <GitDiffPane
        key={gitScopeKey}
        state={git.visibleGitDiffPane}
        cwd={activeGitCwd}
        hostId={gitHostId}
        themeMode={theme}
        width={git.gitDiffWidth}
        isResizing={git.isResizingGitDiff}
        busy={git.gitActionBusy}
        refreshTick={git.gitDiffRefreshTick}
        onStartResize={git.startResizeGitDiff}
        onClose={git.closeGitDiffPane}
        onRefresh={() => void git.refreshGitChanges()}
        onStagePaths={git.handleStageGitPaths}
        onUnstagePaths={git.handleUnstageGitPaths}
      />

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
          onCloseTab={browser.handleCloseBrowserTab}
          onUpdateTab={browser.handleUpdateBrowserTab}
          onNavigateTab={browser.handleNavigateBrowserTab}
          onClosePane={browser.closeBrowserPane}
          onPickElement={composer.handlePickBrowserElement}
        />
      )}

      <GitChangesSidebar
        open={git.showGitChanges}
        cwd={activeGitCwd}
        summary={git.visibleGitStatus}
        loading={git.gitStatusLoading}
        busy={git.gitActionBusy}
        activeEntryKey={git.visibleGitDiffPane.open ? git.visibleGitDiffPane.activeKey : null}
        onClose={() => git.setShowGitChanges(false)}
        onRefresh={() => void git.refreshGitChanges()}
        onOpenFileDiff={git.handleOpenFileDiff}
        onOpenAllDiffs={git.handleOpenAllDiffs}
        onStagePaths={git.handleStageGitPaths}
        onUnstagePaths={git.handleUnstageGitPaths}
        onDiscardItems={git.handleDiscardGitItems}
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
          pinnedArtifacts={composer.pinnedArtifacts}
          soul={soul}
          memory={memory}
          botSkillsCount={dialogs.botSkills.skills.length}
          botDetailTab={botDetailTab}
          onBotDetailTabChange={onBotDetailTabChange}
          favorites={favorites}
          onRemoveFavorite={onRemoveFavorite}
          onInsertFavorite={composer.insertFavoriteIntoComposer}
          onJumpToFavorite={scroll.jumpToFavorite}
          logoError={dialogs.logoError}
          onReadLogo={dialogs.readLogo}
          onPickLocalDir={onPickLocalDir}
          onOpenGroupSettings={(draft) => {
            dialogs.setGroupDraft(draft)
            dialogs.setLogoError('')
            dialogs.setGroupSettingsOpen(true)
          }}
          onStartDirect={tabs.startDirect}
          onPinArtifact={composer.pinArtifactForHandoff}
          onUnpinArtifact={composer.unpinArtifact}
          onDeleteArtifact={onDeleteArtifact}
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
