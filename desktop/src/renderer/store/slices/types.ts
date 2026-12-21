import type { StateCreator } from 'zustand'
import type { EngineId } from '@shared/types'
import type { MessageBucketState } from '../message-buckets'
import type { ChatStreamSlice } from './chat-stream.slice'
import type { HostAdapterSlice } from './host-adapter.slice'
import type { TabsSessionsSlice } from './tabs-sessions.slice'
import type { WorkspaceEntitiesSlice } from './workspace-entities.slice'

export type WorkspaceState = HostAdapterSlice &
  WorkspaceEntitiesSlice &
  TabsSessionsSlice &
  ChatStreamSlice

export type WorkspaceSlice<T> = StateCreator<WorkspaceState, [], [], T>

export function pickBucketState(s: MessageBucketState): MessageBucketState {
  return {
    messagesByBucket: s.messagesByBucket,
    messageBucketById: s.messageBucketById,
    lastMessageSummaryByConv: s.lastMessageSummaryByConv,
  }
}

export function adapterScope(state: Pick<WorkspaceState, 'projects' | 'activeProjectId' | 'adapterRevision'>) {
  const hostId = state.projects.find((p) => p.id === state.activeProjectId)?.hostId ?? 'local'
  return { hostId, key: JSON.stringify([state.activeProjectId, hostId, state.adapterRevision]) }
}

export function clearAdapterDiscovery(state: Pick<WorkspaceState, 'adapterRevision'>) {
  return { availableEngines: [] as EngineId[], modelsByEngine: {}, adapterRevision: state.adapterRevision + 1 }
}

export function omitKeys<T>(record: Record<string, T>, keys: Iterable<string>): Record<string, T> {
  let next: Record<string, T> | null = null
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(record, key)) {
      if (!next) next = { ...record }
      delete next[key]
    }
  }
  return next ?? record
}

export function upsertBoundedRecord<T>(
  record: Record<string, T>,
  key: string,
  value: T,
  maxEntries = 64,
): Record<string, T> {
  const next = { ...record }
  if (Object.prototype.hasOwnProperty.call(next, key)) {
    delete next[key]
  }
  next[key] = value
  const keys = Object.keys(next)
  if (keys.length > maxEntries) {
    const excess = keys.length - maxEntries
    for (let i = 0; i < excess; i++) {
      delete next[keys[i]]
    }
  }
  return next
}
