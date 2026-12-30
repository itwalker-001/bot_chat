import { useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Bot, Check, ChevronDown, ChevronRight, FolderKanban, Lock, Users } from 'lucide-react'
import type { ArtifactRef, ArtifactShareScope, Conversation, Person } from '@shared/types'

export interface ArtifactShareControlProps {
  artifact: ArtifactRef
  projectBots: Person[]
  projectGroups: Conversation[]
  defaultBotId?: string
  defaultGroupId?: string
  simpleMode?: boolean
  busy?: boolean
  compact?: boolean
  onChangeShare: (
    artifact: ArtifactRef,
    next: {
      shareScope: ArtifactShareScope
      sharedBotId?: string | null
      sharedGroupId?: string | null
    },
  ) => void | Promise<void>
}

export function describeArtifactShareScope(
  artifact: ArtifactRef,
  people: Record<string, Person>,
  groups: Conversation[],
): { shortLabel: string; label: string; scope: ArtifactShareScope } {
  const scope: ArtifactShareScope = artifact.shareScope ?? 'message'
  if (scope === 'project') {
    return { shortLabel: '全项目', label: '全项目', scope }
  }
  if (scope === 'group') {
    const group = groups.find((g) => g.id === artifact.sharedGroupId)
    return { shortLabel: '本群', label: group ? group.name : '本群共享', scope }
  }
  if (scope === 'bot') {
    const bot = artifact.sharedBotId ? people[artifact.sharedBotId] : undefined
    return { shortLabel: 'Bot 通用', label: bot ? `${bot.name} · 通用` : 'Bot 通用', scope }
  }
  return { shortLabel: '仅本聊天', label: '仅本聊天', scope }
}

export function ArtifactShareControl({
  artifact,
  projectBots,
  projectGroups,
  defaultBotId,
  defaultGroupId,
  simpleMode = false,
  busy = false,
  compact = false,
  onChangeShare,
}: ArtifactShareControlProps) {
  const [open, setOpen] = useState(false)
  const [showOtherBots, setShowOtherBots] = useState(false)
  const [showOtherGroups, setShowOtherGroups] = useState(false)
  const currentScope: ArtifactShareScope = artifact.shareScope ?? 'message'
  const botMap = Object.fromEntries(projectBots.map((b) => [b.id, b]))
  const info = describeArtifactShareScope(artifact, botMap, projectGroups)

  const currentBotId = defaultBotId && botMap[defaultBotId] ? defaultBotId : undefined
  const resolvedBotId =
    (artifact.sharedBotId && botMap[artifact.sharedBotId] ? artifact.sharedBotId : undefined) ||
    currentBotId ||
    (artifact.producerBotId && botMap[artifact.producerBotId] ? artifact.producerBotId : undefined) ||
    projectBots[0]?.id

  const currentGroupId =
    defaultGroupId && projectGroups.some((g) => g.id === defaultGroupId) ? defaultGroupId : undefined
  const resolvedGroupId =
    (artifact.sharedGroupId && projectGroups.some((g) => g.id === artifact.sharedGroupId)
      ? artifact.sharedGroupId
      : undefined) ||
    currentGroupId ||
    projectGroups[0]?.id

  const orderedBots = [...projectBots].sort((a, b) => {
    const aScore = a.id === resolvedBotId ? 0 : a.id === currentBotId ? 1 : 2
    const bScore = b.id === resolvedBotId ? 0 : b.id === currentBotId ? 1 : 2
    return aScore - bScore
  })

  const orderedGroups = [...projectGroups].sort((a, b) => {
    const aScore = a.id === resolvedGroupId ? 0 : a.id === currentGroupId ? 1 : 2
    const bScore = b.id === resolvedGroupId ? 0 : b.id === currentGroupId ? 1 : 2
    return aScore - bScore
  })

  const resolvedBot = resolvedBotId ? botMap[resolvedBotId] : undefined
  const resolvedGroup = resolvedGroupId
    ? projectGroups.find((g) => g.id === resolvedGroupId)
    : undefined

  const ScopeIcon =
    currentScope === 'project'
      ? FolderKanban
      : currentScope === 'group'
        ? Users
        : currentScope === 'bot'
          ? Bot
          : Lock

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen)
    if (!nextOpen) {
      setShowOtherBots(false)
      setShowOtherGroups(false)
    }
  }

  function selectScope(next: {
    shareScope: ArtifactShareScope
    sharedBotId?: string | null
    sharedGroupId?: string | null
  }) {
    handleOpenChange(false)
    void onChangeShare(artifact, next)
  }

  return (
    <Popover.Root open={open} onOpenChange={handleOpenChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={`artifact-scope-trigger scope-${currentScope} ${compact ? 'is-compact' : ''}`}
          disabled={busy}
          title={`可见范围：${info.label}（点击切换）`}
          onClick={(e) => e.stopPropagation()}
        >
          <ScopeIcon size={11} />
          <span>{compact ? info.shortLabel : info.label}</span>
          <ChevronDown size={11} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="artifact-scope-popover"
          align="end"
          sideOffset={6}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="artifact-scope-menu-head">
            <span>可见范围</span>
            <small>手动设定</small>
          </div>

          <div className="artifact-scope-options">
            <button
              type="button"
              className={`artifact-scope-option ${currentScope === 'message' ? 'is-selected' : ''}`}
              onClick={() =>
                selectScope({
                  shareScope: 'message',
                  sharedBotId: null,
                  sharedGroupId: null,
                })
              }
            >
              <span className="artifact-scope-option-icon">
                <Lock size={13} />
              </span>
              <span className="artifact-scope-item-text">
                <strong>仅本聊天</strong>
                <small>仅留在当前聊天中，不跨聊天共享</small>
              </span>
              {currentScope === 'message' && <Check size={13} className="artifact-scope-check" />}
            </button>

            {!simpleMode && (
              <>
                <div className={`artifact-scope-group-option ${currentScope === 'bot' ? 'is-selected' : ''}`}>
                  <button
                    type="button"
                    className={`artifact-scope-option ${currentScope === 'bot' ? 'is-selected' : ''}`}
                    disabled={!resolvedBotId}
                    onClick={() => {
                      if (!resolvedBotId) return
                      selectScope({
                        shareScope: 'bot',
                        sharedBotId: resolvedBotId,
                        sharedGroupId: null,
                      })
                    }}
                  >
                    <span className="artifact-scope-option-icon is-bot">
                      <Bot size={13} />
                    </span>
                    <span className="artifact-scope-item-text">
                      <span className="artifact-scope-title-row">
                        <strong>Bot 通用</strong>
                        {resolvedBot && (
                          <span className="artifact-scope-default-pill is-bot" title={resolvedBot.name}>
                            {resolvedBot.name}
                          </span>
                        )}
                      </span>
                      <small>
                        {resolvedBot
                          ? `${resolvedBot.name} 的所有会话均可使用`
                          : '该 Bot 的所有会话均可使用'}
                      </small>
                    </span>
                    {currentScope === 'bot' && <Check size={13} className="artifact-scope-check" />}
                  </button>
                  {projectBots.length > 1 && (
                    <div className="artifact-scope-expand-wrap">
                      <button
                        type="button"
                        className="artifact-scope-expand-toggle"
                        aria-expanded={showOtherBots}
                        onClick={() => setShowOtherBots((v) => !v)}
                      >
                        {showOtherBots ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                        <span>{showOtherBots ? '收起其他 Bot' : `切换其他 Bot (${projectBots.length - 1})`}</span>
                      </button>
                      {showOtherBots && (
                        <div className="artifact-scope-targets" role="group" aria-label="选择目标 Bot">
                          {orderedBots.map((bot) => {
                            const active = currentScope === 'bot' && artifact.sharedBotId === bot.id
                            const isCurrent = bot.id === currentBotId
                            return (
                              <button
                                key={bot.id}
                                type="button"
                                className={`artifact-scope-target-chip ${active ? 'is-active' : ''} ${isCurrent ? 'is-current' : ''}`}
                                onClick={() =>
                                  selectScope({
                                    shareScope: 'bot',
                                    sharedBotId: bot.id,
                                    sharedGroupId: null,
                                  })
                                }
                              >
                                <Bot size={11} />
                                <span>{bot.name}</span>
                                {isCurrent && <em className="artifact-scope-current-tag">当前</em>}
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className={`artifact-scope-group-option ${currentScope === 'group' ? 'is-selected' : ''}`}>
                  <button
                    type="button"
                    className={`artifact-scope-option ${currentScope === 'group' ? 'is-selected' : ''}`}
                    disabled={projectGroups.length === 0 || !resolvedGroupId}
                    onClick={() => {
                      if (!resolvedGroupId) return
                      selectScope({
                        shareScope: 'group',
                        sharedBotId: null,
                        sharedGroupId: resolvedGroupId,
                      })
                    }}
                  >
                    <span className="artifact-scope-option-icon is-group">
                      <Users size={13} />
                    </span>
                    <span className="artifact-scope-item-text">
                      <span className="artifact-scope-title-row">
                        <strong>本群共享</strong>
                        {resolvedGroup && (
                          <span className="artifact-scope-default-pill is-group" title={resolvedGroup.name}>
                            {resolvedGroup.name}
                          </span>
                        )}
                      </span>
                      <small>
                        {projectGroups.length === 0
                          ? '当前项目暂无群聊'
                          : resolvedGroup
                            ? `${resolvedGroup.name} 内所有 Bot 可见`
                            : '群内所有成员与 Bot 可见'}
                      </small>
                    </span>
                    {currentScope === 'group' && <Check size={13} className="artifact-scope-check" />}
                  </button>
                  {projectGroups.length > 1 && (
                    <div className="artifact-scope-expand-wrap">
                      <button
                        type="button"
                        className="artifact-scope-expand-toggle"
                        aria-expanded={showOtherGroups}
                        onClick={() => setShowOtherGroups((v) => !v)}
                      >
                        {showOtherGroups ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                        <span>
                          {showOtherGroups ? '收起其他群聊' : `切换其他群聊 (${projectGroups.length - 1})`}
                        </span>
                      </button>
                      {showOtherGroups && (
                        <div className="artifact-scope-targets" role="group" aria-label="选择目标群聊">
                          {orderedGroups.map((g) => {
                            const active = currentScope === 'group' && artifact.sharedGroupId === g.id
                            const isCurrent = g.id === currentGroupId
                            return (
                              <button
                                key={g.id}
                                type="button"
                                className={`artifact-scope-target-chip ${active ? 'is-active' : ''} ${isCurrent ? 'is-current' : ''}`}
                                onClick={() =>
                                  selectScope({
                                    shareScope: 'group',
                                    sharedBotId: null,
                                    sharedGroupId: g.id,
                                  })
                                }
                              >
                                <Users size={11} />
                                <span>{g.name}</span>
                                {isCurrent && <em className="artifact-scope-current-tag">当前</em>}
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="artifact-scope-sep" />
              </>
            )}

            <button
              type="button"
              className={`artifact-scope-option ${currentScope === 'project' ? 'is-selected' : ''}`}
              onClick={() =>
                selectScope({
                  shareScope: 'project',
                  sharedBotId: null,
                  sharedGroupId: null,
                })
              }
            >
              <span className="artifact-scope-option-icon is-project">
                <FolderKanban size={13} />
              </span>
              <span className="artifact-scope-item-text">
                <strong>全项目</strong>
                <small>{simpleMode ? '本项目所有会话均可查看和引用' : '本项目所有私聊与群聊均可使用'}</small>
              </span>
              {currentScope === 'project' && <Check size={13} className="artifact-scope-check" />}
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
