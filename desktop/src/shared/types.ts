export type Accessory =
  | 'none'
  | 'code'
  | 'shield'
  | 'sparkle'
  | 'rocket'
  | 'palette'
  | 'flower'
  | 'music'
  | 'coffee'
  | 'heart'
  | 'compass'

import type { AdapterErrorCode, AdapterSuggestedAction } from './adapter-diagnostics'

export type EngineId = 'pi' | 'agy' | 'claude-code' | 'codex' | 'gemini' | (string & {})
export type HostKind = 'local' | 'remote'
export type AuthMethod = 'password' | 'key'
export type HostStatus = 'connected' | 'disconnected' | 'connecting'

export interface ProxyConfig {
  enabled: boolean
  url: string
  noProxy: string
}

export const DEFAULT_PROXY_CONFIG: ProxyConfig = {
  enabled: false,
  url: '',
  noProxy: 'localhost,127.0.0.1,::1',
}

export interface AutoCompactConfig {
  enabled: boolean
  /** Trigger auto-compaction before sending the next turn when context usage reaches this percentage (50-95). */
  thresholdPct: number
}

export const MIN_AUTO_COMPACT_THRESHOLD_PCT = 50
export const MAX_AUTO_COMPACT_THRESHOLD_PCT = 95

export const DEFAULT_AUTO_COMPACT_CONFIG: AutoCompactConfig = {
  enabled: true,
  thresholdPct: 80,
}

export function normalizeAutoCompactConfig(raw?: Partial<AutoCompactConfig> | null): AutoCompactConfig {
  const enabled = typeof raw?.enabled === 'boolean' ? raw.enabled : DEFAULT_AUTO_COMPACT_CONFIG.enabled
  const rawThreshold = typeof raw?.thresholdPct === 'number' && Number.isFinite(raw.thresholdPct)
    ? Math.round(raw.thresholdPct)
    : DEFAULT_AUTO_COMPACT_CONFIG.thresholdPct
  const thresholdPct = Math.min(
    MAX_AUTO_COMPACT_THRESHOLD_PCT,
    Math.max(MIN_AUTO_COMPACT_THRESHOLD_PCT, rawThreshold),
  )
  return { enabled, thresholdPct }
}

export interface HostConfig {
  id: string
  name: string
  kind: HostKind
  address?: string
  host?: string
  port?: string
  username?: string
  authMethod?: AuthMethod
  keyPath?: string
  hasPassphrase?: boolean
  proxyJump?: string
  /** HTTP(S) proxy reachable from this remote host, for Agents and terminals. */
  agentProxyUrl?: string
  /** Comma-separated bypass list. Omit to inherit the remote NO_PROXY environment. */
  remoteNoProxy?: string
  keepAliveSec?: string
  status: HostStatus
  profileName?: string
  profileInitials?: string
  profileAvatarSeed?: string
  profileLogo?: string
}

export type ContextScope = 'recent1' | 'recent6' | 'sinceLast' | 'selected' | 'all' | `recent:${number}`

export interface ContextSnapshotItem {
  senderName: string
  role?: string
  time: string
  text: string
}

export type ArtifactKind = 'doc' | 'commit' | 'worktree' | 'file'

/**
 * Four-tier manual sharing scope for chat-produced artifacts:
 * - message: L1 current message only (default)
 * - bot: L2 shared across all sessions/tabs of the target Bot
 * - group: L3 shared within the target group conversation
 * - project: L4 shared across all Bots & groups in the project (highest)
 */
export type ArtifactShareScope = 'message' | 'bot' | 'group' | 'project'

export type ArtifactFormat = 'markdown' | 'html' | 'pdf' | 'svg' | 'code' | 'file'

export interface ArtifactRef {
  id: string
  kind: ArtifactKind
  title: string
  ref: string
  summary: string
  access: 'read-only' | 'branch-from'
  producerBotId: string
  preview?: string
  projectId?: string
  conversationId?: string
  tabId?: string
  messageId?: string
  format?: ArtifactFormat
  filePath?: string
  hostId?: string
  shareScope?: ArtifactShareScope
  sharedBotId?: string
  sharedGroupId?: string
  createdAt?: string
  updatedAt?: string
}

export const groupHandoffTabId = (groupId: string, messageId: string, botId: string): string =>
  `handoff:${groupId}:${messageId}:${botId}`

export interface GroupHandoff {
  sourceGroupId: string
  sourceGroupName: string
  scope: ContextScope
  triggerText: string
  triggerTime: string
  items: ContextSnapshotItem[]
  artifacts?: ArtifactRef[]
  replyMessageId?: string
  replyText?: string
  replyTime?: string
}

export interface Project {
  id: string
  name: string
  kind: 'general' | 'project'
  initials: string
  logo?: string
  color: string
  /** Execution/directory provider host ID (defaults to 'local'; remote SSH hosts provide remote rootPath & execution) */
  hostId?: string
  rootPath?: string
  botIds: string[]
  memory: string
}

export type DirectTabKind = 'chat' | 'terminal'

export interface SessionContextUsage {
  /** Scope binding (engine + routeKey + hostId + cwd); stale usage is ignored after adapter/dir switches */
  sessionScope: string
  /** Latest turn prompt context size in tokens (input + cache read + cache creation) */
  contextTokens: number
  /** Model context window size in tokens if known */
  contextWindow?: number
  inputTokens?: number
  cacheReadTokens?: number
  cacheCreationTokens?: number
  outputTokens?: number
  source: 'exact' | 'estimated'
  updatedAt: number
}

export interface DirectTab {
  id: string
  botId: string
  projectId?: string
  title: string
  kind: DirectTabKind
  engine?: EngineId
  model?: string
  thinkingLevel?: ThinkingLevel
  cwd?: string
  branch?: string
  /** Runtime-owned native session directory, never a tab override. */
  sessionCwd?: string
  externalSessionId?: string
  handoff?: GroupHandoff
  contextUsage?: SessionContextUsage
}

export interface BotPaneState {
  activeTabId: string
  splitTabId?: string | null
}

export interface RoutePreview {
  botId: string
  name: string
  engine: EngineId
  model: string
  thinkingLevel?: ThinkingLevel
  scope?: ContextScope
  contextItems?: ContextSnapshotItem[]
  artifacts?: ArtifactRef[]
}

export interface ToolCallItem {
  id: string
  name: string
  target: string
  /** `notice` 用于重试、截断等提示，归入执行过程而不是回复正文。 */
  status: 'done' | 'running' | 'error' | 'notice'
  output: string
  errorCode?: AdapterErrorCode
  errorHint?: string
  suggestedAction?: AdapterSuggestedAction
}

export type InteractionOptionIntent =
  | 'allow_once'
  | 'allow_session'
  | 'allow_always'
  | 'reject_once'
  | 'reject_always'
  | 'cancel'
  | 'neutral'

export interface InteractionOption {
  id: string
  label: string
  description?: string
  intent?: InteractionOptionIntent
}

export interface InteractionQuestion {
  id: string
  header?: string
  question: string
  multiSelect?: boolean
  options: InteractionOption[]
  allowFreeText?: boolean
  freeTextPlaceholder?: string
  multiline?: boolean
  initialValue?: string
  skippable?: boolean
}

export interface InteractionQuestionAnswer {
  questionId: string
  optionIds: string[]
  other?: string
}

export type InteractionResolution =
  | { kind: 'option'; optionId: string }
  | { kind: 'answers'; answers: InteractionQuestionAnswer[] }
  | { kind: 'cancelled' }

export interface ApprovalCard {
  id: string
  kind?: 'approval' | 'question'
  tool: string
  command: string
  cwd: string
  risk: 'medium' | 'high'
  status: 'pending' | 'approved' | 'rejected' | 'answered' | 'cancelled'
  description?: string
  options?: InteractionOption[]
  questions?: InteractionQuestion[]
  selectedOptionId?: string
  selectedOptionLabel?: string
  answers?: InteractionQuestionAnswer[]
}

export type ToolPermissionMode = 'allow-read-ask-write' | 'ask' | 'allow-all'

export interface ToolPermissionPolicy {
  mode: ToolPermissionMode
  allowTools: string[]
  denyTools: string[]
}

export const BUILTIN_TOOL_NAMES = ['read', 'grep', 'find', 'ls', 'edit', 'write', 'bash'] as const

export const DEFAULT_TOOL_POLICY: ToolPermissionPolicy = {
  mode: 'allow-read-ask-write',
  allowTools: ['read', 'grep', 'find', 'ls'],
  denyTools: [],
}

export type ThinkingLevel = '' | 'low' | 'medium' | 'high' | 'xhigh'

export const thinkingLevelLabels: Record<ThinkingLevel, string> = {
  '': '默认',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
}

export interface Person {
  id: string
  name: string
  role: string
  color: string
  initials: string
  online?: boolean
  logo?: string
  avatarSeed?: string
  accessory?: Accessory
  engine?: EngineId
  model?: string
  thinkingLevel?: ThinkingLevel
  cwd?: string
  toolPolicy?: ToolPermissionPolicy
  isTemplate?: boolean
  ownerProjectId?: string
}

export interface Conversation {
  id: string
  projectId?: string
  name: string
  kind: 'group' | 'direct'
  subtitle: string
  members: string[]
  unread?: number
  pinned?: boolean
  logo?: string
}

export interface GroupDraft {
  name: string
  logo: string
  members: string[]
}

export interface MessageAttachment {
  id: string
  kind: 'image' | 'file'
  name: string
  mimeType: string
  size: number
  /** Local absolute path inside <dataDir>/attachments/ */
  path: string
  /** Remote POSIX absolute path synced via SFTP when executing on a remote SSH host */
  remotePath?: string
  /** Optional inline data URL hydrated for image thumbnails in renderer */
  previewDataUrl?: string
}

export interface MessageTargetHost {
  id: string
  name: string
  address?: string
}

export interface Message {
  id: string
  conversationId: string
  tabId?: string
  sender: string
  text: string
  time: string
  label?: string
  /** Group user message whose route produced this Bot reply. */
  sourceMessageId?: string
  failed?: boolean
  routes?: RoutePreview[]
  tools?: ToolCallItem[]
  approval?: ApprovalCard
  artifacts?: ArtifactRef[]
  attachments?: MessageAttachment[]
  targetHosts?: MessageTargetHost[]
  streaming?: boolean
  statusNotice?: string
  /** Whether this user message was sent with Plan Mode enabled. */
  planMode?: boolean
}

export interface HostDbSnapshot {
  projects: Project[]
  activeProjectId: string
  people: Record<string, Person>
  conversations: Conversation[]
  messages: Message[]
  /** Keys with older history still in SQLite (conversationId for groups, `tab:${tabId}` for direct tabs). */
  hasMoreMessages?: Record<string, boolean>
  soul: Record<string, string>
  memory: Record<string, string>
  directTabs: DirectTab[]
  paneState: Record<string, BotPaneState>
}

export const INITIAL_MESSAGE_PAGE_SIZE = 80

export const messageBucketKey = (conversationId: string, tabId?: string): string =>
  tabId ? `tab:${tabId}` : conversationId

export const DEFAULT_PROJECT_ID = 'guardian'
export const GENERAL_PROJECT_ID = 'general'
export const SKILL_CURATOR_BOT_ID = 'sys-skill-curator'
export const SKILL_CURATOR_PROJECT_ID = 'system-skills'

export const PROJECT_ASSISTANT_NAME = '项目助手'
export const PROJECT_ASSISTANT_ROLE = '项目默认助手'

export const projectAssistantId = (projectId: string): string => `pa-${projectId}`
export const isProjectAssistantId = (botId: string): boolean => botId.startsWith('pa-')

export const directConvId = (projectId: string, botId: string): string =>
  projectId === DEFAULT_PROJECT_ID ? botId : `${projectId}::${botId}`

export const directPaneKey = (projectId: string, botId: string): string =>
  projectId === DEFAULT_PROJECT_ID ? botId : `${projectId}:${botId}`

export const defaultTabId = (botId: string, projectId = DEFAULT_PROJECT_ID): string =>
  projectId === DEFAULT_PROJECT_ID ? `${botId}:main` : `${projectId}:${botId}:main`

export const MAX_RECENT_CONTEXT_COUNT = 200

export const parseRecentContextCount = (scope?: ContextScope | string): number | null => {
  if (!scope) return null
  if (scope === 'recent1') return 1
  if (scope === 'recent6') return 6
  const match = /^recent:(\d+)$/.exec(scope)
  if (!match) return null
  const parsed = Number.parseInt(match[1], 10)
  if (!Number.isFinite(parsed) || parsed < 1) return 1
  return Math.min(MAX_RECENT_CONTEXT_COUNT, parsed)
}

export const makeRecentContextScope = (count: number): ContextScope => {
  const normalized = Number.isFinite(count) ? Math.max(1, Math.min(MAX_RECENT_CONTEXT_COUNT, Math.floor(count))) : 1
  return `recent:${normalized}`
}

export const contextScopeLabels: Record<'recent1' | 'recent6' | 'sinceLast' | 'selected' | 'all', string> = {
  recent1: '近 1 条群消息',
  recent6: '近 6 条群消息',
  sinceLast: '自上次参与起',
  selected: '自选消息',
  all: '全部群消息',
}

export const formatContextScopeLabel = (scope?: ContextScope | string): string => {
  if (scope === 'selected') return contextScopeLabels.selected
  const recentCount = parseRecentContextCount(scope)
  if (recentCount !== null) return `近 ${recentCount} 条群消息`
  if (scope === 'sinceLast') return contextScopeLabels.sinceLast
  if (scope === 'all') return contextScopeLabels.all
  return contextScopeLabels.recent1
}

export const ENABLED_ENGINES: EngineId[] = ['pi', 'agy', 'claude-code', 'codex', 'gemini']

export const engineNames: Record<string, string> = {
  pi: 'Pi',
  agy: 'Antigravity',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini CLI',
}

export const sampleModels: Record<string, { id: string; label: string }[]> = {
  pi: [
    { id: 'anthropic/claude-sonnet-4-5', label: 'Claude Sonnet 4.5' },
    { id: 'openai/gpt-5', label: 'GPT-5' },
  ],
  agy: [
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
  ],
  'claude-code': [
    { id: 'sonnet', label: 'Claude Sonnet' },
    { id: 'opus', label: 'Claude Opus' },
    { id: 'haiku', label: 'Claude Haiku' },
  ],
  codex: [
    { id: 'gpt-5.1-codex', label: 'GPT-5.1 Codex' },
    { id: 'gpt-5.2-codex', label: 'GPT-5.2 Codex' },
  ],
  gemini: [
    { id: 'auto', label: 'Auto' },
    { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
    { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
  ],
}
