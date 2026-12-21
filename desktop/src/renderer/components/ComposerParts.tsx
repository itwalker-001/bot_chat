import { AlertCircle, Clock, MousePointer2, Pencil, RotateCw, Server, Sparkles, X } from 'lucide-react'
import type { BotSkillInfo } from '@shared/ipc'
import { formatContextScopeLabel, type ContextScope, type HostConfig, type Person } from '@shared/types'
import type { QueuedSend } from '../store/send-queue'
import { ActivitySpinner, Avatar } from './Avatars'
import type { PickedWebElement } from './browser-element-picker'
import { Tooltip } from './Tooltip'

export function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

export function matchHostMentionQuery(
  host: { name: string; host?: string; address?: string },
  rawQuery: string,
): boolean {
  const stripped = rawQuery.replace(/^主机[:：]?/u, '').trim().toLowerCase()
  if (!stripped) return true
  return (
    host.name.toLowerCase().includes(stripped) ||
    (host.host?.toLowerCase().includes(stripped) ?? false) ||
    (host.address?.toLowerCase().includes(stripped) ?? false)
  )
}

export function matchSkillMentionQuery(
  skill: { name: string; description?: string },
  rawQuery: string,
): boolean {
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

export function ComposerPickedElements({
  elements,
  onRemove,
}: {
  elements: Array<PickedWebElement & { id: string }> | undefined
  onRemove: (id: string) => void
}) {
  if (!elements?.length) return null
  return (
    <div className="composer-elements" aria-label="待发送网页元素">
      {elements.map((element) => (
        <Tooltip key={element.id} content={`${element.pageUrl}\n${element.selector}`}>
          <span className="composer-element-chip">
            <MousePointer2 size={12} />
            <span>
              {element.tagName} · {element.text || element.selector}
            </span>
            <button
              type="button"
              aria-label={`移除网页元素 ${element.tagName}`}
              onClick={() => onRemove(element.id)}
            >
              <X size={12} />
            </button>
          </span>
        </Tooltip>
      ))}
    </div>
  )
}

export function ComposerTargetHosts({
  hostIds,
  hosts,
  onRemove,
}: {
  hostIds: string[] | undefined
  hosts: HostConfig[]
  onRemove: (hostId: string) => void
}) {
  if (!hostIds?.length) return null
  const targetHosts = hostIds
    .map((id) => hosts.find((h) => h.id === id))
    .filter((h): h is HostConfig => Boolean(h))
  if (!targetHosts.length) return null
  return (
    <div className="composer-target-hosts" aria-label="临时授权目标主机">
      {targetHosts.map((host) => (
        <Tooltip
          key={host.id}
          content={`本轮临时授权目标主机：${host.name} (${host.address || host.host || ''})\n发送时生成临时 SSH/SCP 句柄并在本轮结束后自动销毁，点击 × 解除关联`}
        >
          <span className="composer-host-chip">
            <Server size={12} />
            <span className="composer-host-chip-label">@主机:{host.name}</span>
            {host.host && <span className="composer-host-chip-addr">{host.host}</span>}
            <button
              type="button"
              aria-label={`移除临时授权主机 ${host.name}`}
              onClick={() => onRemove(host.id)}
            >
              <X size={12} />
            </button>
          </span>
        </Tooltip>
      ))}
    </div>
  )
}

export function ComposerSendQueue({
  queue,
  onRetry,
  onEdit,
  onCancel,
}: {
  queue: QueuedSend[]
  onRetry: (id: string) => void
  onEdit: (item: QueuedSend) => void
  onCancel: (id: string) => void
}) {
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
            <Tooltip content={item.error || item.input.text}>
              <span className="composer-queue-text">
                {item.input.text || '附件消息'}
                {item.input.attachments?.length ? `（${item.input.attachments.length} 个附件）` : ''}
              </span>
            </Tooltip>
            <Tooltip content={item.status === 'error' ? item.error || '发送失败' : '等待中'}>
              <span
                className={`composer-queue-status is-${item.status}`}
                aria-label={item.status === 'error' ? '发送失败' : '等待中'}
              >
                {item.status === 'error' ? <AlertCircle size={13} /> : <Clock size={12} />}
              </span>
            </Tooltip>
            <span className="composer-queue-item-actions">
              {item.status === 'error' && (
                <Tooltip content="重试发送">
                  <button
                    type="button"
                    className="queue-item-btn is-icon is-primary"
                    aria-label="重试发送"
                    onClick={() => onRetry(item.id)}
                  >
                    <RotateCw size={12} />
                  </button>
                </Tooltip>
              )}
              <Tooltip content="退回输入框编辑">
                <button
                  type="button"
                  className="queue-item-btn is-icon"
                  aria-label="退回输入框编辑"
                  onClick={() => onEdit(item)}
                >
                  <Pencil size={12} />
                </button>
              </Tooltip>
              <Tooltip content="移除待发送消息">
                <button
                  type="button"
                  className="queue-item-btn is-icon is-danger"
                  aria-label="移除待发送消息"
                  onClick={() => onCancel(item.id)}
                >
                  <X size={12} />
                </button>
              </Tooltip>
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

export function GroupMentionMenu({
  people,
  mentionCandidates,
  groupSkillCandidates,
  groupHostCandidates,
  totalCount,
  activeIndex,
  onHoverIndex,
  onSelectMember,
  onSelectSkill,
  onSelectHost,
}: {
  people: Record<string, Person>
  mentionCandidates: string[]
  groupSkillCandidates: Array<{ skill: BotSkillInfo; ownerLabel: string }>
  groupHostCandidates: HostConfig[]
  totalCount: number
  activeIndex: number
  onHoverIndex: (idx: number) => void
  onSelectMember: (id: string) => void
  onSelectSkill: (name: string) => void
  onSelectHost: (hostId: string) => void
}) {
  if (totalCount === 0) return null
  const clampedActive = Math.min(activeIndex, totalCount - 1)
  return (
    <div className="mention-menu">
      {mentionCandidates.length > 0 && (
        <>
          <div className="mention-title">提及成员</div>
          {mentionCandidates.map((id, idx) => (
            <button
              key={id}
              type="button"
              className={idx === clampedActive ? 'mention-active' : ''}
              onMouseEnter={() => onHoverIndex(idx)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onSelectMember(id)}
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
            const active = flatIdx === clampedActive
            return (
              <button
                key={`skill:${skill.name}`}
                type="button"
                role="option"
                aria-selected={active}
                title={skill.description ? `${skill.name}\n${skill.description}` : skill.name}
                className={`mention-skill-item${active ? ' mention-active' : ''}`}
                onMouseEnter={() => onHoverIndex(flatIdx)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onSelectSkill(skill.name)}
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
                className={flatIdx === clampedActive ? 'mention-active' : ''}
                onMouseEnter={() => onHoverIndex(flatIdx)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onSelectHost(host.id)}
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
  )
}

export function GroupContextBar({
  people,
  draftMentionedBots,
  contextScope,
  selectedCount,
  onClearSelected,
  onSelectScope,
}: {
  people: Record<string, Person>
  draftMentionedBots: string[]
  contextScope: ContextScope
  selectedCount: number
  onClearSelected: () => void
  onSelectScope: (scope: ContextScope) => void
}) {
  if (draftMentionedBots.length === 0) return null
  const botLabels = draftMentionedBots.map((id) => `@${people[id].name}`).join('、')
  return (
    <div className="composer-context-bar">
      <span className="context-bar-label">
        {contextScope === 'selected' ? (
          selectedCount > 0 ? (
            <>
              已选 {selectedCount} 条群消息给 {botLabels}
              <button type="button" className="context-clear-btn" onClick={onClearSelected}>
                清空
              </button>
            </>
          ) : (
            <>请在上方勾选聊天记录带给 {botLabels}</>
          )
        ) : (
          <>将带入群聊上下文给 {botLabels}</>
        )}
      </span>
      <div className="context-scope-pills" role="group" aria-label="上下文带入范围">
        {(['recent1', 'recent6', 'sinceLast', 'selected', 'all'] as const).map((scope) => (
          <button
            key={scope}
            type="button"
            className={contextScope === scope ? 'scope-active' : ''}
            onClick={() => onSelectScope(scope)}
          >
            {scope === 'selected' && selectedCount > 0
              ? `自选消息 (${selectedCount})`
              : formatContextScopeLabel(scope)}
          </button>
        ))}
      </div>
    </div>
  )
}
