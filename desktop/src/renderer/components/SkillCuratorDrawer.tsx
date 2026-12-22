import type { ClipboardEvent, Dispatch, RefObject, SetStateAction } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { ChevronDown, Search, Sparkles, Wand2, X } from 'lucide-react'
import type { ModelOption } from '../../shared/events'
import {
  SKILL_CURATOR_BOT_ID,
  SKILL_CURATOR_PROJECT_ID,
  engineNames,
  type ArtifactRef,
  type Conversation,
  type EngineId,
  type InteractionResolution,
  type Message,
  type MessageAttachment,
  type Person,
  type ThinkingLevel,
} from '../../shared/types'
import { Avatar } from './Avatars'
import { ChatComposer } from './ChatComposer'
import { ComposerAttachmentsStrip } from './ComposerAttachmentsStrip'
import { ComposerStatusBar } from './ComposerStatusBar'
import { MessageBubble, MessageExtras, MessageToolTrace } from './MessageCards'
import { displayModel, EngineIcon, ModelFields } from './ModelFields'
import { Tooltip } from './Tooltip'

const EMPTY_ARTIFACTS: ArtifactRef[] = []

export interface SkillCuratorDrawerProps {
  people: Record<string, Person>
  curatorConversation: Conversation | undefined
  curatorConvId: string
  curatorTabId: string
  curatorMessages: Message[]
  curatorScrollRef: RefObject<HTMLDivElement | null>
  curatorStreaming: boolean
  curatorStreamKey?: string
  curatorDraft: string
  setCuratorDraft: Dispatch<SetStateAction<string>>
  curatorAttachments: MessageAttachment[]
  setCuratorAttachments: Dispatch<SetStateAction<MessageAttachment[]>>
  curatorDragOver: boolean
  setCuratorDragOver: Dispatch<SetStateAction<boolean>>
  setCuratorLightbox: Dispatch<SetStateAction<{ src: string; name: string } | null>>
  expandedToolIds: Record<string, boolean>
  setExpandedToolIds: Dispatch<SetStateAction<Record<string, boolean>>>
  expandedArtifactIds: Record<string, boolean>
  setExpandedArtifactIds: Dispatch<SetStateAction<Record<string, boolean>>>
  skillsDir: string
  curatorEngine: EngineId
  curatorModel: string
  curatorThinkingLevel: ThinkingLevel
  curatorThinkingText: string | null
  availableEngines: EngineId[]
  modelsByEngine: Record<string, ModelOption[]>
  onClose: () => void
  onOpenAssistant: (prefill?: string, autoSend?: boolean) => Promise<void>
  onOpenUrl: (url: string, opts?: { external?: boolean }) => void
  onResolveApproval: (
    messageId: string,
    decision: 'approved' | 'rejected' | InteractionResolution,
  ) => Promise<void>
  onHandlePaste: (e: ClipboardEvent<HTMLTextAreaElement>) => void
  onAddFiles: (files: File[]) => Promise<void>
  onPickAttachments: () => Promise<MessageAttachment[]>
  onUpdateCuratorConfig: (
    botId: string,
    tabId: string,
    patch: { engine: EngineId; model: string; thinkingLevel: ThinkingLevel },
  ) => Promise<void>
  onRefreshModels: (engine: EngineId) => Promise<void>
  onStopCurator: (sessionKey: string) => Promise<void>
  onSendCurator: () => Promise<void>
}

export function SkillCuratorDrawer({
  people,
  curatorConversation,
  curatorConvId,
  curatorTabId,
  curatorMessages,
  curatorScrollRef,
  curatorStreaming,
  curatorStreamKey,
  curatorDraft,
  setCuratorDraft,
  curatorAttachments,
  setCuratorAttachments,
  curatorDragOver,
  setCuratorDragOver,
  setCuratorLightbox,
  expandedToolIds,
  setExpandedToolIds,
  expandedArtifactIds,
  setExpandedArtifactIds,
  skillsDir,
  curatorEngine,
  curatorModel,
  curatorThinkingLevel,
  curatorThinkingText,
  availableEngines,
  modelsByEngine,
  onClose,
  onOpenAssistant,
  onOpenUrl,
  onResolveApproval,
  onHandlePaste,
  onAddFiles,
  onPickAttachments,
  onUpdateCuratorConfig,
  onRefreshModels,
  onStopCurator,
  onSendCurator,
}: SkillCuratorDrawerProps) {
  return (
    <aside className="skill-curator-drawer">
      <div className="skill-curator-head">
        <div className="skill-curator-title">
          <Avatar id={SKILL_CURATOR_BOT_ID} size="small" />
          <div>
            <strong>技能助手</strong>
            <small>内置助手 · 专属维护全局技能库</small>
          </div>
        </div>
        <button type="button" className="icon-btn" aria-label="收起技能助手" onClick={onClose}>
          <X size={16} />
        </button>
      </div>

      <div className="skill-curator-quick-prompts">
        <button
          type="button"
          disabled={curatorStreaming}
          onClick={() =>
            void onOpenAssistant(
              '请整理当前全局技能库里所有技能的 displayName（中文显示名）、description、category、author、icon 和 color。',
              true,
            )
          }
        >
          <Wand2 size={12} /> 整理显示名/Logo
        </button>
        <button
          type="button"
          disabled={curatorStreaming}
          onClick={() => setCuratorDraft('帮我搜索并安装一个关于「」的 skill 到全局技能库，并补全中文显示名和 Logo。')}
        >
          <Search size={12} /> 搜索安装 Skill
        </button>
        <button
          type="button"
          disabled={curatorStreaming}
          onClick={() => setCuratorDraft('帮我在全局技能库新建一个 skill，用途是：')}
        >
          <Sparkles size={12} /> 新建 Skill
        </button>
      </div>

      <div className="messages skill-curator-messages" ref={curatorScrollRef}>
        <div className="timeline">
          {curatorMessages.length === 0 ? (
            <div className="skill-curator-welcome">
              <p>你好！我是内置的<strong>技能助手</strong>。</p>
              <small>
                我的工作目录锁定在全局技能库，已内置 <code>find-skills</code>，可以帮你搜索安装开源 Skill、编写自定义 Skill，或一键智能整理所有 Skill 的中文显示名、Logo 图标和分类。
              </small>
            </div>
          ) : (
            curatorMessages.map((m) => {
              const isMe = m.sender === 'me'
              const sender = people[m.sender]
              const fallbackConv: Conversation = curatorConversation ?? {
                id: curatorConvId,
                projectId: SKILL_CURATOR_PROJECT_ID,
                kind: 'direct',
                name: '技能助手',
                subtitle: '',
                members: ['me', SKILL_CURATOR_BOT_ID],
                pinned: false,
                unread: 0,
              }
              return (
                <div key={m.id} className={`message-row ${isMe ? 'mine' : ''}`}>
                  {!isMe && <Avatar id={m.sender} size="small" />}
                  <div className="message-body">
                    <div className="message-meta">
                      <strong>{isMe ? '我' : (sender?.name ?? '技能助手')}</strong>
                      <span>{m.time}</span>
                    </div>
                    <MessageBubble
                      message={m}
                      people={people}
                      onOpenUrl={onOpenUrl}
                      projectId={SKILL_CURATOR_PROJECT_ID}
                    />
                    <MessageToolTrace
                      message={m}
                      expandedToolIds={expandedToolIds}
                      onToggleTool={(id) =>
                        setExpandedToolIds((prev) => ({ ...prev, [id]: !prev[id] }))
                      }
                    />
                    <MessageExtras
                      message={m}
                      conversation={fallbackConv}
                      expandedToolIds={expandedToolIds}
                      expandedArtifactIds={expandedArtifactIds}
                      pinnedArtifacts={EMPTY_ARTIFACTS}
                      onToggleTool={(id) =>
                        setExpandedToolIds((prev) => ({ ...prev, [id]: !prev[id] }))
                      }
                      onToggleArtifact={(id) =>
                        setExpandedArtifactIds((prev) => ({ ...prev, [id]: !prev[id] }))
                      }
                      onPinArtifact={() => {}}
                      onUnpinArtifact={() => {}}
                      onResolveApproval={(msgId, decision) => void onResolveApproval(msgId, decision)}
                    />
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>

      <ChatComposer
        className="skill-curator-composer-area"
        beforeComposer={
          <ComposerStatusBar
            execHostId="local"
            hostReady={true}
            cwd={skillsDir}
            engine={curatorEngine}
            model={curatorModel}
            compact={true}
          />
        }
        topSlot={
          <ComposerAttachmentsStrip
            attachments={curatorAttachments}
            onRemove={(attId) =>
              setCuratorAttachments((prev) => prev.filter((item) => item.id !== attId))
            }
            onPreviewImage={setCuratorLightbox}
          />
        }
        ariaLabel="发送消息给技能助手"
        placeholder="发送消息给技能助手，例如：帮我搜索并安装 SVG Logo Designer skill…"
        value={curatorDraft}
        onChange={setCuratorDraft}
        onPaste={onHandlePaste}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void onSendCurator()
          }
        }}
        isDragOver={curatorDragOver}
        onDragOverChange={setCuratorDragOver}
        onDropFiles={(files) => void onAddFiles(files)}
        leftHint={null}
        onPickAttachments={async () => {
          const picked = await onPickAttachments()
          if (picked.length > 0) {
            setCuratorAttachments((prev) => [...prev, ...picked])
          }
        }}
        actionsSlot={
          <Popover.Root>
            <Tooltip
              content={`${engineNames[curatorEngine] ?? curatorEngine} · 切换适配器、模型与思考等级${curatorThinkingText ? `（当前：${curatorThinkingText}）` : ''}`}
            >
              <Popover.Trigger asChild>
                <button
                  type="button"
                  className={`composer-model ${!curatorModel.trim() ? 'is-unset' : ''}`}
                  aria-label="选择适配器和模型"
                >
                  <EngineIcon engine={curatorEngine} />
                  <span>{displayModel(curatorEngine, curatorModel, modelsByEngine[curatorEngine])}</span>
                  {curatorThinkingText && <em className="composer-model-effort">{curatorThinkingText}</em>}
                  <ChevronDown size={14} />
                </button>
              </Popover.Trigger>
            </Tooltip>
            <Popover.Portal>
              <Popover.Content className="model-popover" align="end" side="top" sideOffset={10}>
                <ModelFields
                  prefix="skill-curator"
                  engine={curatorEngine}
                  model={curatorModel}
                  thinkingLevel={curatorThinkingLevel}
                  availableEngines={availableEngines}
                  dynamicModels={modelsByEngine[curatorEngine]}
                  onEngine={(engine) => {
                    void onUpdateCuratorConfig(SKILL_CURATOR_BOT_ID, curatorTabId, {
                      engine,
                      model: '',
                      thinkingLevel: '',
                    })
                    void onRefreshModels(engine)
                  }}
                  onModel={(model) => {
                    void onUpdateCuratorConfig(SKILL_CURATOR_BOT_ID, curatorTabId, {
                      engine: curatorEngine,
                      model,
                      thinkingLevel: curatorThinkingLevel,
                    })
                  }}
                  onThinkingLevel={(thinkingLevel) => {
                    void onUpdateCuratorConfig(SKILL_CURATOR_BOT_ID, curatorTabId, {
                      engine: curatorEngine,
                      model: curatorModel,
                      thinkingLevel,
                    })
                  }}
                  onRefreshModels={onRefreshModels}
                />
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        }
        showStop={Boolean(curatorStreaming && curatorStreamKey)}
        stopTooltip="停止生成"
        onStop={() => {
          if (curatorStreamKey) void onStopCurator(curatorStreamKey)
        }}
        sendDisabled={curatorStreaming || (!curatorDraft.trim() && curatorAttachments.length === 0)}
        onSend={() => void onSendCurator()}
      />
    </aside>
  )
}
