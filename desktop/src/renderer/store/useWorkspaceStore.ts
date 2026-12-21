import { create } from 'zustand'
import { createChatStreamSlice } from './slices/chat-stream.slice'
import { createHostAdapterSlice } from './slices/host-adapter.slice'
import { createTabsSessionsSlice } from './slices/tabs-sessions.slice'
import { createWorkspaceEntitiesSlice } from './slices/workspace-entities.slice'
import type { WorkspaceState } from './slices/types'

export type { WorkspaceState }

export const useWorkspaceStore = create<WorkspaceState>()((...args) => ({
  ...createHostAdapterSlice(...args),
  ...createWorkspaceEntitiesSlice(...args),
  ...createTabsSessionsSlice(...args),
  ...createChatStreamSlice(...args),
}))
