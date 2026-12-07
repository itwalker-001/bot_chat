import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import * as Popover from '@radix-ui/react-popover'
import { ArrowLeft, ArrowRight, Bot, Check, ChevronDown, ChevronRight, Code2, Coffee, Columns2, Compass, Eye, EyeOff, FileCode2, FileText, Flower2, FolderGit2, FolderOpen, GitBranch, GitCommitHorizontal, Globe, HardDrive, Hash, Heart, Laptop, LockKeyhole, MessageCircle, Moon, Music2, Palette, Paperclip, Pencil, Plug, Plus, Rocket, Search, Send, Server, Settings2, ShieldAlert, ShieldCheck, Sparkles, Square, Sun, TerminalSquare, Trash2, Users, Upload, Wrench, X } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import BoringAvatar from 'boring-avatars'
import { PiRelayPrototype } from './PiRelayPrototype'
import './relay.css'

type Accessory = 'none' | 'code' | 'shield' | 'sparkle' | 'rocket' | 'palette' | 'flower' | 'music' | 'coffee' | 'heart' | 'compass'
type Engine = 'pi' | 'claude-code' | 'codex'
type HostKind = 'local' | 'remote'
type AuthMethod = 'password' | 'key'
type HostStatus = 'connected' | 'disconnected' | 'connecting'
type HostConfig = { id: string; name: string; kind: HostKind; address?: string; host?: string; port?: string; username?: string; authMethod?: AuthMethod; keyPath?: string; hasPassphrase?: boolean; proxyJump?: string; keepAliveSec?: string; status: HostStatus; profileName?: string; profileInitials?: string; profileAvatarSeed?: string; profileLogo?: string }
type BotScope = 'global' | 'project'
type Project = { id: string; name: string; kind: 'general' | 'project'; initials: string; logo?: string; color: string; rootPath?: string; botIds: string[]; memory: string }
type HostDbSnapshot = { projects: Project[]; activeProjectId: string; people: Record<string, Person>; conversations: Conversation[]; messages: Message[]; soul: Record<string, string>; memory: Record<string, string>; directTabs: DirectTab[]; paneState: Record<string, BotPaneState> }
type ContextScope = 'recent6' | 'sinceLast' | 'all'
type ContextSnapshotItem = { senderName: string; role?: string; time: string; text: string }
type ArtifactKind = 'doc' | 'commit' | 'worktree' | 'file'
type ArtifactRef = { id: string; kind: ArtifactKind; title: string; ref: string; summary: string; access: 'read-only' | 'branch-from'; producerBotId: string; preview?: string }
type GroupHandoff = { sourceGroupId: string; sourceGroupName: string; scope: ContextScope; triggerText: string; triggerTime: string; items: ContextSnapshotItem[]; artifacts?: ArtifactRef[] }
type DirectTabKind = 'chat' | 'terminal'
type DirectTab = { id: string; botId: string; projectId?: string; title: string; kind: DirectTabKind; cwd?: string; branch?: string; handoff?: GroupHandoff }
type BotPaneState = { activeTabId: string; splitTabId?: string | null }
type RoutePreview = { botId: string; name: string; engine: Engine; model: string; scope?: ContextScope; contextItems?: ContextSnapshotItem[]; artifacts?: ArtifactRef[] }
type ToolCallItem = { id: string; name: string; target: string; status: 'done' | 'running'; output: string }
type ApprovalCard = { id: string; tool: string; command: string; cwd: string; risk: 'medium' | 'high'; status: 'pending' | 'approved' | 'rejected' }
type Person = { id: string; name: string; role: string; color: string; initials: string; online?: boolean; logo?: string; avatarSeed?: string; accessory?: Accessory; engine?: Engine; model?: string; cwd?: string; scope?: BotScope; ownerProjectId?: string }
type Conversation = { id: string; projectId?: string; name: string; kind: 'group' | 'direct'; subtitle: string; members: string[]; unread?: number; pinned?: boolean; logo?: string }
type GroupDraft = { name: string; logo: string; members: string[] }
type Message = { id: string; conversationId: string; tabId?: string; sender: string; text: string; time: string; label?: string; routes?: RoutePreview[]; tools?: ToolCallItem[]; approval?: ApprovalCard; artifacts?: ArtifactRef[]; streaming?: boolean }
const directConvId = (projectId: string, botId: string) => (projectId === 'guardian' ? botId : `${projectId}::${botId}`)
const directPaneKey = (projectId: string, botId: string) => `${projectId}:${botId}`
const defaultTabId = (botId: string, projectId = 'guardian') => (projectId === 'guardian' ? `${botId}:main` : `${projectId}:${botId}:main`)
const contextScopeLabels: Record<ContextScope, string> = { recent6: '近 6 条群消息', sinceLast: '自上次参与起', all: '全部群消息' }
const engineNames: Record<Engine, string> = { pi: 'Pi', 'claude-code': 'Claude Code', codex: 'Codex' }
const sampleModels: Record<Engine, { id: string; label: string }[]> = {
  pi: [{ id: 'anthropic/claude-sonnet-4-5', label: 'Claude Sonnet 4.5' }, { id: 'openai/gpt-5', label: 'GPT-5' }],
  'claude-code': [{ id: 'sonnet', label: 'Sonnet' }, { id: 'opus', label: 'Opus' }, { id: 'haiku', label: 'Haiku' }],
  codex: [{ id: 'gpt-5.1-codex', label: 'GPT-5.1 Codex' }, { id: 'gpt-5.2-codex', label: 'GPT-5.2 Codex' }],
}

const initialHosts: HostConfig[] = [
  { id: 'local', name: '本机', kind: 'local', status: 'connected', profileName: '我（本机）', profileInitials: '本', profileAvatarSeed: '' },
]
function hostMePerson(host: HostConfig): Person {
  const name = host.profileName?.trim() || host.name
  return { id: 'me', name, role: host.kind === 'remote' ? (host.address ?? '远程主机') : '本地主机', color: 'self', initials: host.profileInitials || Array.from(name)[0] || '主', online: true, avatarSeed: host.profileAvatarSeed, logo: host.profileLogo }
}
const DEFAULT_DATA_DIR = '~/BotChatData'
const hostDbKey = (hostId: string) => `proto-host-db-v2:${hostId}`
const hostSqlitePath = (hostId: string, dataDir = DEFAULT_DATA_DIR) => `${dataDir.replace(/[\\/]+$/, '')}/hosts/${hostId}/bot-chat.sqlite`
const demoPeople: Record<string, Person> = {
  me: { id: 'me', name: '我', role: '主机工作台', color: 'self', initials: '主', online: true },
  design: { id: 'design', name: '设计', role: '产品与交互', color: 'coral', initials: '设', online: true, accessory: 'palette', scope: 'global' },
  audit: { id: 'audit', name: '安全审计', role: '审查与风险', color: 'green', initials: '审', online: true, accessory: 'shield', scope: 'global' },
  dev: { id: 'dev', name: '管理节点开发', role: '实现与测试', color: 'blue', initials: '开', online: true, accessory: 'code', scope: 'project', ownerProjectId: 'guardian' },
  deploy: { id: 'deploy', name: '部署', role: '发布与回滚', color: 'gold', initials: '部', online: false, accessory: 'rocket', scope: 'project', ownerProjectId: 'guardian' },
  'desktop-dev': { id: 'desktop-dev', name: '桌面端开发', role: 'Electron / React', color: 'blue', initials: '桌', online: true, accessory: 'code', avatarSeed: 'beam:nova', scope: 'project', ownerProjectId: 'bot-chat' },
}
const initialProjects: Project[] = [
  {
    id: 'general',
    name: '通用空间',
    kind: 'general',
    initials: '通',
    color: 'zinc',
    botIds: ['design', 'audit'],
    memory: '# 通用空间\n\n不绑定具体代码仓库，用于日常跨项目咨询、架构调研与通用设计讨论。',
  },
  {
    id: 'guardian',
    name: 'Guardian 平台',
    kind: 'project',
    initials: 'G',
    logo: '/guardian-logo.png',
    color: 'indigo',
    rootPath: '~/guardian/guardian-platform-deploy',
    botIds: ['design', 'dev', 'audit', 'deploy'],
    memory: '# Guardian 平台项目记忆\n\n- 仓库根目录：`~/guardian/guardian-platform-deploy`\n- 认证接口统一返回 `INVALID_CREDENTIALS`，禁止暴露账号是否存在\n- 生产发布命名空间：`guardian-prod`',
  },
  {
    id: 'bot-chat',
    name: 'Bot Chat 桌面端',
    kind: 'project',
    initials: 'BC',
    color: 'indigo',
    rootPath: '~/bot-chat/desktop',
    botIds: ['design', 'audit', 'desktop-dev'],
    memory: '# Bot Chat 桌面端项目记忆\n\n- 技术栈：Electron 35 + React 19 + Zustand + Radix UI + better-sqlite3\n- 视觉体系：Linear/Cursor Zinc + Indigo 浅/深双主题\n- 变更提交前必跑 `npm run typecheck`',
  },
]
const initialConversations: Conversation[] = [
  { id: 'project', projectId: 'guardian', name: 'Guardian 项目群', kind: 'group', subtitle: '4 个 bot · 1 位成员', members: ['me', 'design', 'dev', 'audit', 'deploy'], pinned: true, unread: 2, logo: '/guardian-logo.png' },
  { id: 'launch', projectId: 'guardian', name: '版本发布讨论', kind: 'group', subtitle: '2 个 bot · 1 位成员', members: ['me', 'audit', 'deploy'] },
  { id: 'design', projectId: 'guardian', name: '设计', kind: 'direct', subtitle: '产品与交互', members: ['me', 'design'] },
  { id: 'dev', projectId: 'guardian', name: '管理节点开发', kind: 'direct', subtitle: '实现与测试', members: ['me', 'dev'] },
  { id: 'audit', projectId: 'guardian', name: '安全审计', kind: 'direct', subtitle: '审查与风险', members: ['me', 'audit'] },
  { id: 'deploy', projectId: 'guardian', name: '部署', kind: 'direct', subtitle: '发布与回滚', members: ['me', 'deploy'] },

  { id: 'bot-chat-group', projectId: 'bot-chat', name: 'Bot Chat 研发群', kind: 'group', subtitle: '3 个 bot · 1 位成员', members: ['me', 'design', 'audit', 'desktop-dev'], pinned: true },
  { id: 'bot-chat::design', projectId: 'bot-chat', name: '设计', kind: 'direct', subtitle: '产品与交互', members: ['me', 'design'] },
  { id: 'bot-chat::audit', projectId: 'bot-chat', name: '安全审计', kind: 'direct', subtitle: '审查与风险', members: ['me', 'audit'] },
  { id: 'bot-chat::desktop-dev', projectId: 'bot-chat', name: '桌面端开发', kind: 'direct', subtitle: 'Electron / React', members: ['me', 'desktop-dev'] },

  { id: 'general::design', projectId: 'general', name: '设计', kind: 'direct', subtitle: '产品与交互', members: ['me', 'design'] },
  { id: 'general::audit', projectId: 'general', name: '安全审计', kind: 'direct', subtitle: '审查与风险', members: ['me', 'audit'] },
]
const seedMessages: Message[] = [
  { id: 'p1', conversationId: 'project', sender: 'me', text: '这个版本先聚焦登录流程。@设计 帮我梳理一下异常状态，开发和审计可以一起看。', time: '09:41' },
  { id: 'p2', conversationId: 'project', sender: 'design', text: '收到。我会先整理登录失败、验证码过期和会话超时三类状态，再把交互稿发到这里。', time: '09:42', label: '示例消息' },
  { id: 'p3', conversationId: 'project', sender: 'dev', text: '我先检查现有认证模块，等设计确认后开始实现。', time: '09:44', label: '示例消息' },
  { id: 'p4', conversationId: 'project', sender: 'audit', text: '提醒一下：错误提示不要暴露账号是否存在。我会在实现后检查限流和会话失效处理。', time: '09:47', label: '示例消息' },
  { id: 'p5', conversationId: 'project', sender: 'design', text: '@开发 我整理好了登录页的状态清单。异常反馈统一放在输入框下方，保留用户输入，验证码过期后提供重新发送入口。', time: '10:16', label: '示例消息', artifacts: [
    { id: 'art-design-login', kind: 'doc', title: '登录页异常状态规范', ref: 'groups/project/artifacts/login-states.md', summary: '包含登录失败、验证码过期、会话超时 3 类交互与文案规范', access: 'read-only', producerBotId: 'design', preview: '# 登录异常状态规范\n\n- **登录失败**：统一提示「账号或密码错误」，不暴露账号是否存在\n- **验证码过期**：保留手机号/邮箱输入，展示 60s 重发按钮\n- **会话超时**：弹窗引导重新认证，完成后回到原页面' },
  ] },
  { id: 'p6', conversationId: 'project', sender: 'me', text: '很好。@开发 按这个方向推进，完成后请在群里同步测试结果。', time: '10:21', routes: [{ botId: 'dev', name: '开发', engine: 'pi', model: '默认模型', scope: 'sinceLast', contextItems: [
    { senderName: '安全审计', role: '审查与风险', time: '09:47', text: '提醒一下：错误提示不要暴露账号是否存在。我会在实现后检查限流和会话失效处理。' },
    { senderName: '设计', role: '产品与交互', time: '10:16', text: '@开发 我整理好了登录页的状态清单。异常反馈统一放在输入框下方，保留用户输入，验证码过期后提供重新发送入口。' },
  ], artifacts: [
    { id: 'art-design-login', kind: 'doc', title: '登录页异常状态规范', ref: 'groups/project/artifacts/login-states.md', summary: '包含登录失败、验证码过期、会话超时 3 类交互与文案规范', access: 'read-only', producerBotId: 'design' },
  ] }] },
  { id: 'p7', conversationId: 'project', sender: 'dev', text: '已完成登录异常状态改造并补齐单测，checkpoint 已提交，@安全审计 可基于该 commit 审查限流与错误提示。', time: '10:48', label: '示例消息', artifacts: [
    { id: 'art-dev-commit', kind: 'commit', title: 'feat/login-flow @ a1b2c3d', ref: 'worktree:~/projects/guardian (feat/login-flow@a1b2c3d)', summary: '统一 INVALID_CREDENTIALS 提示，新增验证码重发倒计时与 6 条单测', access: 'read-only', producerBotId: 'dev', preview: 'diff --git a/src/auth/login.ts b/src/auth/login.ts\n@@ -42,6 +42,9 @@ export async function verifyLogin(req) {\n-  if (!user) throw new AuthError("USER_NOT_FOUND")\n-  if (!ok) throw new AuthError("WRONG_PASSWORD")\n+  if (!user || !ok) {\n+    throw new AuthError("INVALID_CREDENTIALS")\n+  }\n   return issueSession(user)\n }' },
  ] },
  { id: 'd1', conversationId: 'design', sender: 'design', text: '我在。你可以直接告诉我想讨论的体验问题。', time: '昨天 18:10', label: '示例消息' },
  { id: 'v1', conversationId: 'dev', sender: 'dev', text: '认证模块的入口已经定位，准备按以下清单拆分任务：\n\n- 统一登录失败提示为 `INVALID_CREDENTIALS`\n- 补充验证码过期重发倒计时\n- 为异常分支补齐单元测试', time: '昨天 17:35', label: '示例消息', tools: [
    { id: 't1', name: 'read_file', target: 'src/auth/login.ts', status: 'done', output: '已读取 142 行 · 定位到 verifyLogin() 与 handleCodeExpired()' },
    { id: 't2', name: 'grep_search', target: 'INVALID_CREDENTIALS', status: 'done', output: '命中 3 处引用：src/auth/errors.ts、src/pages/Login.tsx、tests/auth.spec.ts' },
  ] },
  { id: 'a1', conversationId: 'audit', sender: 'audit', text: '审计清单已经建立，待开发提交后可以开始检查。', time: '昨天 16:52', label: '示例消息' },
  { id: 'l1', conversationId: 'launch', sender: 'deploy', text: '预发环境镜像已构建完成，准备执行灰度发布前需要你确认以下高危操作：', time: '昨天 15:20', label: '示例消息', approval: {
    id: 'ap-launch-1',
    tool: 'run_shell',
    command: 'kubectl apply -f k8s/canary-login.yaml --namespace=guardian-prod',
    cwd: '~/guardian/guardian-platform-deploy',
    risk: 'high',
    status: 'pending',
  } },
  { id: 'bc1', conversationId: 'bot-chat-group', sender: 'me', text: '@设计 @桌面端开发 我们把第一层改成了项目空间，跨项目 Bot（如设计、安全审计）从主机 Bot 池按需引入。', time: '11:05' },
  { id: 'bc2', conversationId: 'bot-chat-group', sender: 'design', text: '收到！我在「Bot Chat 桌面端」里会自动使用本项目的目录 `~/bot-chat/desktop` 和项目记忆，同时复用我全局安装的 UI 审核 Skills，不会和 Guardian 项目的记忆串台。', time: '11:06', label: '跨项目 Bot 示例' },
  { id: 'bc3', conversationId: 'bot-chat::design', sender: 'design', text: '这是我们在 **Bot Chat 桌面端** 项目下的独立私聊空间，默认工作目录已自动继承 `~/bot-chat/desktop`。', time: '11:08', label: '示例消息' },
  { id: 'gen1', conversationId: 'general::design', sender: 'design', text: '欢迎来到 **通用空间**。这里不绑定具体代码仓库，适合跨项目设计规范、调研和灵感讨论。', time: '昨天 20:00', label: '示例消息' },
]
function loadStored<T>(key: string, fallback: T): T { try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) as T : fallback } catch { return fallback } }
function createDefaultHostDb(host: HostConfig): HostDbSnapshot {
  const me = hostMePerson(host)
  if (host.id === 'local') {
    const people: Record<string, Person> = { ...demoPeople, me }
    const soul: Record<string, string> = {
      design: '负责产品体验与交互设计，明确需求和验收标准。',
      dev: '负责 Guardian 管理节点的实现、测试与技术交接。',
      audit: '负责安全审查和风险评估。',
      deploy: '负责受控发布、运行验证和回滚。',
      'desktop-dev': '负责 Bot Chat Electron 桌面端的架构实现与性能优化。',
    }
    const memory: Record<string, string> = {
      design: '# 设计 Bot 通用记忆\n\n- 跨项目偏好：保持 Linear/Cursor Zinc + Indigo 极简风格\n- 所有弹窗优先使用 Radix Dialog，禁止浏览器原生 confirm',
      audit: '# 安全审计 Bot 通用记忆\n\n- 重点关注凭据加密、权限边界与高危命令审批',
    }
    const directTabs: DirectTab[] = [
      { id: defaultTabId('design', 'guardian'), botId: 'design', projectId: 'guardian', title: '主会话', kind: 'chat' },
      { id: defaultTabId('dev', 'guardian'), botId: 'dev', projectId: 'guardian', title: '主会话', kind: 'chat', branch: 'feat/login-flow' },
      { id: defaultTabId('audit', 'guardian'), botId: 'audit', projectId: 'guardian', title: '主会话', kind: 'chat' },
      { id: defaultTabId('deploy', 'guardian'), botId: 'deploy', projectId: 'guardian', title: '主会话', kind: 'chat' },
      { id: defaultTabId('design', 'bot-chat'), botId: 'design', projectId: 'bot-chat', title: '主会话', kind: 'chat' },
      { id: defaultTabId('audit', 'bot-chat'), botId: 'audit', projectId: 'bot-chat', title: '主会话', kind: 'chat' },
      { id: defaultTabId('desktop-dev', 'bot-chat'), botId: 'desktop-dev', projectId: 'bot-chat', title: '主会话', kind: 'chat', branch: 'main' },
      { id: defaultTabId('design', 'general'), botId: 'design', projectId: 'general', title: '主会话', kind: 'chat' },
      { id: defaultTabId('audit', 'general'), botId: 'audit', projectId: 'general', title: '主会话', kind: 'chat' },
    ]
    return {
      projects: initialProjects,
      activeProjectId: 'guardian',
      people,
      conversations: initialConversations,
      messages: seedMessages,
      soul,
      memory,
      directTabs,
      paneState: {},
    }
  }
  const starterBot: Person = { id: 'dev', name: '开发', role: '实现与测试', color: 'blue', initials: '开', online: true, accessory: 'code', engine: 'pi', model: '', scope: 'global' }
  const remoteProjects: Project[] = [
    { id: 'general', name: '通用空间', kind: 'general', initials: '通', color: 'zinc', botIds: ['dev'], memory: '' },
    { id: 'remote-proj', name: `${host.name} 项目`, kind: 'project', initials: 'R', color: 'indigo', rootPath: '/srv/projects/guardian', botIds: ['dev'], memory: `# ${host.name} 项目记忆\n\n- 远端目录：/srv/projects/guardian` },
  ]
  return {
    projects: remoteProjects,
    activeProjectId: 'remote-proj',
    people: { me, dev: starterBot },
    conversations: [
      { id: 'remote-group', projectId: 'remote-proj', name: `${host.name} · 协作群`, kind: 'group', subtitle: '1 个 bot · 1 位成员', members: ['me', 'dev'], pinned: true },
      { id: 'remote-proj::dev', projectId: 'remote-proj', name: '开发', kind: 'direct', subtitle: '实现与测试', members: ['me', 'dev'] },
      { id: 'general::dev', projectId: 'general', name: '开发', kind: 'direct', subtitle: '实现与测试', members: ['me', 'dev'] },
    ],
    messages: [
      { id: `seed-${host.id}`, conversationId: 'remote-group', sender: 'dev', text: `已切换到主机「${host.name}」的独立数据空间（${hostSqlitePath(host.id)}）。此主机下的项目、Bot 与会话完全独立隔离。`, time: '刚刚', label: '主机隔离示例' },
    ],
    soul: { dev: `运行在 ${host.name}（${host.address ?? '远程主机'}）上的开发助手。` },
    memory: {},
    directTabs: [{ id: defaultTabId('dev', 'remote-proj'), botId: 'dev', projectId: 'remote-proj', title: '主会话', kind: 'chat', branch: 'main' }],
    paneState: {},
  }
}
function loadHostDb(host: HostConfig): HostDbSnapshot {
  const stored = loadStored<HostDbSnapshot | null>(hostDbKey(host.id), null)
  if (!stored || !stored.projects?.length) return createDefaultHostDb(host)
  const people = Object.fromEntries(Object.entries({ ...stored.people, me: hostMePerson(host) }).map(([id, p]) => [id, { ...p, scope: p.scope ?? demoPeople[id]?.scope ?? 'global' }]))
  return { ...stored, people }
}
const PeopleContext = createContext<Record<string, Person>>(demoPeople)
const accessories: { id: Accessory; label: string; icon: typeof Sparkles | null }[] = [
  { id: 'none', label: '无配饰', icon: null }, { id: 'code', label: '代码', icon: Code2 },
  { id: 'shield', label: '守护', icon: ShieldCheck }, { id: 'sparkle', label: '灵感', icon: Sparkles },
  { id: 'rocket', label: '启程', icon: Rocket }, { id: 'palette', label: '创意', icon: Palette },
  { id: 'flower', label: '花朵', icon: Flower2 }, { id: 'music', label: '音乐', icon: Music2 },
  { id: 'coffee', label: '咖啡', icon: Coffee }, { id: 'heart', label: '爱心', icon: Heart },
  { id: 'compass', label: '探索', icon: Compass },
]
function Avatar({ id, size = 'normal' }: { id: string; size?: 'normal' | 'small' }) {
  const p = useContext(PeopleContext)[id]
  const Badge = accessories.find(a => a.id === p?.accessory)?.icon
  return <span className={`avatar-shell ${size === 'small' ? 'avatar-shell-small' : ''}`} title={p?.name}>
    {p?.logo ? <img className="avatar-image" src={p.logo} alt=""/> : p?.id === 'me' && !p.avatarSeed ? <span className="avatar self">{p.initials}</span> : <GeneratedAvatar preset={p?.avatarSeed ?? p?.id ?? id}/>}
    {Badge && <span className={`avatar-badge accessory-badge accessory-${p?.accessory}`}><Badge size={size === 'small' ? 12 : 13} strokeWidth={2.4}/></span>}
  </span>
}
function GroupAvatar({ group, size = 'normal' }: { group: Conversation; size?: 'normal' | 'small' }) { return <span className={`avatar-shell group-shell ${size === 'small' ? 'avatar-shell-small' : ''}`}>{group.logo ? <img className="avatar-image" src={group.logo} alt=""/> : <span className="group-avatar"><Hash size={size === 'small' ? 16 : 21}/></span>}</span> }
function HostAvatar({ host, size = 'small' }: { host: HostConfig; size?: 'small' | 'mini' }) {
  return <span className={`avatar-shell ${size === 'mini' ? 'avatar-shell-mini' : 'avatar-shell-small'}`}>{host.profileLogo ? <img className="avatar-image" src={host.profileLogo} alt=""/> : !host.profileAvatarSeed ? <span className="avatar self">{host.profileInitials ?? Array.from(host.name)[0] ?? '主'}</span> : <GeneratedAvatar preset={host.profileAvatarSeed}/>}</span>
}
const avatarColors = ['#27272a','#5e6ad2','#818cf8','#e4e4e7','#f59e0b']
const avatarStyles = [
  { id: 'beam', label: '表情', seeds: ['moss','coral','sky','sunny','mint','ink','sora','luna','ember','willow','nova','pixel'] },
] as const
function GeneratedAvatar({ preset }: { preset: string }) {
  const [style, seed] = preset.includes(':') ? preset.split(':', 2) : ['beam', preset]
  const variant = (['beam', 'sunset', 'bauhaus', 'marble'] as const).find(v => v === style) ?? 'beam'
  return <BoringAvatar name={seed || 'moss'} variant={variant} size="100%" square colors={avatarColors}/>
}
function AvatarChoices({ selected, onSelect, allowInitials = false }: { selected?: string; onSelect: (preset: string) => void; allowInitials?: boolean }) {
  return <div className="avatar-library" role="group" aria-label="头像库">
    {allowInitials && <button type="button" className={`avatar-choice ${!selected ? 'chosen-avatar' : ''}`} title="文字头像" aria-label="文字头像" aria-pressed={!selected} onClick={() => onSelect('')}><span className="avatar self">我</span></button>}
    {avatarStyles.map(style => <div className="avatar-family" key={style.id}><div className="library-caption">{style.label}</div><div className="avatar-choices">{style.seeds.map(seed => {
      const preset = `${style.id}:${seed}`
      return <button type="button" key={preset} className={`avatar-choice ${selected === preset || (style.id === 'beam' && selected === seed) ? 'chosen-avatar' : ''}`} title={`${style.label} ${seed}`} aria-label={`${style.label} ${seed}`} aria-pressed={selected === preset || (style.id === 'beam' && selected === seed)} onClick={() => onSelect(preset)}><GeneratedAvatar preset={preset}/></button>
    })}</div></div>)}
  </div>
}
function MarkdownEditor({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (value: string) => void }) {
  const [mode, setMode] = useState<'source' | 'preview'>('source')
  return <section className="markdown-field">
    <div className="markdown-heading"><label className="field-label" htmlFor={id}>{label}</label><div className="markdown-modes" role="group" aria-label={`${label} 视图`}><button type="button" className={mode === 'preview' ? 'selected-tool' : ''} title="预览" aria-label={`${label} 预览`} aria-pressed={mode === 'preview'} onClick={() => setMode('preview')}><Eye size={17}/></button><button type="button" className={mode === 'source' ? 'selected-tool' : ''} title="源码" aria-label={`${label} 源码`} aria-pressed={mode === 'source'} onClick={() => setMode('source')}><Code2 size={17}/></button></div></div>
    {mode === 'source' ? <textarea id={id} className="field-textarea" value={value} onChange={e => onChange(e.target.value)}/> : <div className="markdown-preview" aria-label={`${label} 内容`}><ReactMarkdown skipHtml>{value}</ReactMarkdown></div>}
  </section>
}
function displayModel(engine: Engine, model?: string) { return sampleModels[engine].find(option => option.id === model)?.label || model?.trim() || '默认模型' }
// Prototype-only implementation notes. Do not carry these buttons into the desktop app.
type FeatureTopic = 'adapter' | 'terminal' | 'multiChat' | 'groupRouting' | 'memory' | 'permissions' | 'host'
const featureNotes: Record<FeatureTopic, { title: string; subtitle: string; sections: { title: string; text: string }[] }> = {
  adapter: { title: '适配器与模型', subtitle: '第一期对接 Pi · 保留通用 Adapter 底座', sections: [
    { title: '第一期范围与模型来源', text: '第一期仅对接 Pi 作为底层适配器（pi --mode rpc）；未启动进程时直接读取目标主机 Pi 的 models.json 配置文件（支持监听变更刷新），运行中通过 get_available_models 校准并支持 set_model 热切换。' },
    { title: '健康检查与就绪状态', text: '本机模式自动探测 Pi 可执行文件与本机 models.json 就绪状态；远程 SSH 模式在连接后探测远端 Pi 与 models.json。若缺失或格式错误，返回明确原因并引导修复。' },
    { title: '通用 Adapter 底座接口', text: 'Electron 主进程采用 ProcessTransport + BaseAgentAdapter + AdapterRegistry 三层架构，统一封装健康检查、模型发现、流式消息、停止执行、双向审批与会话恢复。后续接入 Claude Code、Codex 等只需继承基类实现协议钩子，各 Adapter 模型来源严格隔离。' },
    { title: '群聊边界与配置同步', text: '群没有全局模型。群消息只路由给被 @ 的成员 Bot，执行时读取每个 Bot 自己的适配器和模型配置；私聊快捷切换与 Bot 详情共享同一份持久化配置。' },
  ] },
  terminal: { title: 'Bot 终端', subtitle: '单个 Bot 的 CLI 视图', sections: [
    { title: '当前原型', text: 'CLI 终端为每个 Bot 的常驻内置能力，无需额外开关；在私聊顶部的「+ 新会话」菜单中即可直接新建 AI 对话或 CLI 终端标签。目前只显示未连接状态，页面不能运行本地命令；聊天与终端也不共享实际会话。' },
    { title: '桌面版进程分工', text: '参考 Orca：渲染进程用 xterm.js 渲染终端并上报尺寸变化；Electron 主进程通过受限 IPC 管理 node-pty、按需挂载（仅激活或后台任务时启动 PTY）、生命周期清理和工作目录绑定。' },
    { title: '会话接续与权限边界', text: '终端绑定单个 Bot 的工作目录和引擎。仅在 Adapter 确认支持 resume 时允许聊天与 CLI 接续同一会话，否则新开会话并明确提示上下文不共享。所有命令与目录权限校验均在主进程执行，渲染进程不直接调用 shell。' },
  ] },
  multiChat: { title: '私聊多开与分屏', subtitle: '参考 Orca 的统一标签页与分屏工作区', sections: [
    { title: '当前原型', text: '与单个 Bot 私聊时支持通过顶部标签栏「+ 新会话」多开独立的 AI 对话或 CLI 终端标签，支持双击标签重命名、关闭以及左右分屏并排查看两个会话；每个标签独立保存消息流与草稿。' },
    { title: '桌面版会话隔离与 Worktree', text: '参考 stablyai/orca：每个聊天或终端标签对应主进程内独立的 Session 实例（独立 sessionId、上下文与流式状态）。面向代码协作场景时，可为不同标签按需绑定独立的 Git worktree，避免同一 Bot 多任务并行修改互相覆盖。' },
    { title: '按需渲染与资源控制', text: '后台标签不盲目占用 PTY 或高开销渲染；切换 Bot 或重启应用后恢复标签布局与分屏状态，并在需要时由 Adapter 按 sessionId 恢复会话。' },
  ] },
  groupRouting: { title: '群聊路由与多 Bot 接续', subtitle: '上下文带入、会话映射与 Orca 风格交接', sections: [
    { title: '当前原型', text: '群聊不提供全局模型。输入 @Bot 时可选择带入范围（自上次参与起 / 近 6 条 / 全部群消息），发送后生成含群聊上下文快照的路由预览，可展开查看具体带入内容，并支持一键在目标 Bot 的多开标签页中以独立「群接续」会话打开。' },
    { title: '群聊上下文打包（Delta + 摘要）', text: '桌面版不会只发单句 @ 消息，也不会每次全量倾倒历史。主进程按「增量消息（自该 Bot 上次发言/被 @ 起）+ 历史压缩摘要 + 发送者角色标注」构造结构化交接信封，让被 @ 的 Bot 准确区分人类指令与其他 Bot 的阶段性产出。' },
    { title: '参考 Orca 的多 Bot 接续与防循环', text: '每个 Bot 在群聊中绑定专属任务 Session（独立于私聊主会话）并可关联 Git Worktree / 分支引用：上游 Bot（如设计/开发）产出摘要与 commit/worktree 引用，下游 Bot（如审计/部署）通过主进程只读或分支挂载接续同一状态，避免聊天框贴超大 diff。主进程强制记录 hopCount 与 maxHops，超限或涉及写/发布操作时触发人工审批，防止互 @ 死循环。' },
  ] },
  memory: { title: 'SOUL.md 与 MEMORY.md', subtitle: 'Bot 角色设定与长期记忆', sections: [
    { title: '当前原型', text: '支持源码编辑与 Markdown 预览，内容仅保存在当前浏览器的 localStorage，未落盘为真实文件。' },
    { title: '桌面版文件落盘', text: '每个 Bot 在本机工作空间拥有独立目录（如 bots/<botId>/SOUL.md 与 MEMORY.md）。渲染进程通过受限 IPC 读写，支持外部编辑器修改后的监听与冲突提示。' },
    { title: '提示词注入与更新', text: 'Adapter 启动或发起对话时读取 SOUL.md 作为系统角色设定，并按上下文预算注入 MEMORY.md。若允许 Bot 自主追加记忆，需通过受控工具写入并可追溯变更。' },
  ] },
  permissions: { title: 'Skills 与 Tools 权限', subtitle: 'Bot 能力挂载与安全边界', sections: [
    { title: '当前原型', text: '当前仅作为能力占位展示，不包含真实的 Skill 加载、工具白名单或执行审批交互。' },
    { title: '桌面版权限模型', text: '按 Bot 粒度配置允许的工作目录、工具白名单与审批级别（自动允许 / 每次确认 / 禁止）。文件写操作、Shell 执行与外部网络请求由主进程拦截并在聊天流中弹出人工审批卡片。' },
    { title: 'Skills 挂载', text: '主进程扫描本机与项目级 Skill 目录，由用户按 Bot 勾选启用；会话初始化时由对应 Adapter 将已启用 Skill 清单与说明透传给底层 Agent。' },
  ] },
  host: { title: '主机与远程连接', subtitle: '「我」与主机 1:1 对应 · 按主机独立 SQLite', sections: [
    { title: '主机与显示资料 1:1 对应', text: '每台主机（本机或各远程 SSH 主机）独立绑定专属的显示名称与头像，且与具体项目目录解耦。切换主机时，身份头像、Bot 列表、会话记录与多开标签整体切换。' },
    { title: '按主机独立 SQLite 存储', text: '桌面版为每台主机分配独立的本地 SQLite 数据库文件（如 hosts/<hostId>/bot-chat.sqlite，启用 WAL 模式），彻底隔离各主机的 Bot、消息历史、路由快照与标签布局；删除远程主机时可安全清理对应数据库，零跨主机污染。' },
    { title: '远程运行时与安全边界', text: '本机模式直接调用本地 PiAdapter 与 node-pty；远程模式通过 SSH 通道代理远端 Pi RPC、读取目标主机上的 Pi models.json 与 PTY 流。密码与私钥口令仅存入系统安全凭据库（OS Keychain / safeStorage），不落盘明文。' },
  ] },
}
function FeatureInfoButton({ topic, onOpen }: { topic: FeatureTopic; onOpen: (topic: FeatureTopic) => void }) { return <button type="button" className="feature-info-button" title={`${featureNotes[topic].title} · 开发说明（仅原型）`} aria-label={`${featureNotes[topic].title}开发说明`} onClick={() => onOpen(topic)}><FileCode2 size={16}/></button> }
function EngineIcon({ engine }: { engine: Engine }) { return engine === 'pi' ? <img className="engine-logo" src="/pi-logo.svg" alt=""/> : <Bot size={17}/> }
function ModelFields({ prefix, engine, model, onEngine, onModel }: { prefix: string; engine: Engine; model: string; onEngine: (engine: Engine) => void; onModel: (model: string) => void }) {
  const [screen, setScreen] = useState<'summary' | 'adapters' | 'models'>('summary')
  const [customEditing, setCustomEditing] = useState(false)
  const custom = customEditing || (!!model && !sampleModels[engine].some(option => option.id === model))
  return <div className="bot-runtime">
    {screen !== 'summary' && <button type="button" className="runtime-back" onClick={() => setScreen(screen === 'models' ? 'adapters' : 'summary')}><ArrowLeft size={15}/>{screen === 'models' ? engineNames[engine] : '运行配置'}</button>}
    {screen === 'summary' && <div className="runtime-list"><button type="button" className="runtime-row" aria-label="选择适配器" onClick={() => setScreen('adapters')}><span className="runtime-mark"><EngineIcon engine={engine}/></span><span className="runtime-row-text"><small>适配器</small><strong>{engineNames[engine]}</strong></span><ChevronRight size={16}/></button><button type="button" className="runtime-row" aria-label="选择模型" onClick={() => setScreen('models')}><span className="runtime-mark model-mark"><Sparkles size={17}/></span><span className="runtime-row-text"><small>模型</small><strong>{displayModel(engine, model)}</strong></span><ChevronRight size={16}/></button></div>}
    {screen === 'adapters' && <div className="runtime-list">{(Object.keys(engineNames) as Engine[]).map(id => <button type="button" className="runtime-row" key={id} aria-label={`适配器 ${engineNames[id]}`} onClick={() => { if (engine !== id) { onEngine(id); onModel(''); setCustomEditing(false) } setScreen('models') }}><span className="runtime-mark"><EngineIcon engine={id}/></span><span className="runtime-row-text"><strong>{engineNames[id]}</strong><small>{id === 'pi' ? '可用' : '即将支持'}</small></span>{engine === id ? <Check size={16} className="runtime-selected"/> : <ChevronRight size={15}/>}</button>)}</div>}
    {screen === 'models' && <div className="runtime-list"><button type="button" className="runtime-row" aria-label="模型 默认模型" onClick={() => { onModel(''); setCustomEditing(false); setScreen('summary') }}><span className="runtime-row-text"><strong>默认模型</strong></span>{!model && !customEditing && <Check size={16} className="runtime-selected"/>}</button>{sampleModels[engine].map(option => <button type="button" key={option.id} className="runtime-row" aria-label={`模型 ${option.label}`} onClick={() => { onModel(option.id); setCustomEditing(false); setScreen('summary') }}><span className="runtime-row-text"><strong>{option.label}</strong><small>{option.id}</small></span>{model === option.id && <Check size={16} className="runtime-selected"/>}</button>)}<button type="button" className="runtime-row" aria-label="自定义模型 ID" onClick={() => setCustomEditing(true)}><span className="runtime-row-text"><strong>自定义模型 ID</strong></span>{custom && <Check size={16} className="runtime-selected"/>}</button>{custom && <input id={`${prefix}-custom`} aria-label="模型 ID" className="field-input runtime-custom" placeholder="输入模型 ID" value={model} onChange={e => onModel(e.target.value)}/>}</div>}
  </div>
}
function App() {
  const [hosts, setHosts] = useState<HostConfig[]>(() => {
    const stored = loadStored('proto-hosts', initialHosts)
    return stored.map(h => {
      const fallback = initialHosts.find(ih => ih.id === h.id)
      return { ...h, profileName: h.profileName ?? fallback?.profileName ?? h.name, profileInitials: h.profileInitials ?? fallback?.profileInitials ?? Array.from(h.name)[0] ?? '主', profileAvatarSeed: h.profileAvatarSeed ?? fallback?.profileAvatarSeed ?? (h.kind === 'remote' ? 'beam:sky' : '') }
    })
  })
  const [activeHostId, setActiveHostId] = useState<string>(() => loadStored('proto-active-host', 'local'))
  const [theme, setTheme] = useState<'light' | 'dark'>(() => loadStored('proto-theme', 'light'))
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('proto-theme', JSON.stringify(theme))
  }, [theme])
  const initialActiveHost = hosts.find(h => h.id === activeHostId) ?? hosts[0]
  const initialDb = useMemo(() => loadHostDb(initialActiveHost), [])
  const [projects, setProjects] = useState<Project[]>(initialDb.projects)
  const [activeProjectId, setActiveProjectId] = useState<string>(initialDb.activeProjectId)
  const [newProjectOpen, setNewProjectOpen] = useState(false)
  const [projectSettingsOpen, setProjectSettingsOpen] = useState(false)
  const [newProjName, setNewProjName] = useState('')
  const [newProjPath, setNewProjPath] = useState('')
  const [newProjBotIds, setNewProjBotIds] = useState<string[]>(['design', 'audit'])
  const [newBotScope, setNewBotScope] = useState<BotScope>('project')
  const [people, setPeople] = useState<Record<string, Person>>(initialDb.people)
  const [conversations, setConversations] = useState<Conversation[]>(initialDb.conversations)
  const [messages, setMessages] = useState<Message[]>(initialDb.messages)
  const [selected, setSelected] = useState(() => initialDb.conversations.find(c => (c.projectId ?? 'guardian') === initialDb.activeProjectId)?.id ?? initialDb.conversations[0]?.id ?? 'project')
  const [botOpen, setBotOpen] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
  const [relayOpen, setRelayOpen] = useState(false)
  const [profileTab, setProfileTab] = useState<'hosts' | 'identity' | 'storage'>('hosts')
  const [dataDir, setDataDir] = useState<string>(() => loadStored('proto-data-dir', DEFAULT_DATA_DIR))
  const [dataDirDraft, setDataDirDraft] = useState<string>(() => loadStored('proto-data-dir', DEFAULT_DATA_DIR))
  const [migrateMode, setMigrateMode] = useState<'move' | 'switch'>('move')
  const [storageNotice, setStorageNotice] = useState('')
  const [connectOpen, setConnectOpen] = useState(false)
  const [editingHostId, setEditingHostId] = useState<string | null>(null)
  const [connHost, setConnHost] = useState('')
  const [connPort, setConnPort] = useState('22')
  const [connUser, setConnUser] = useState('root')
  const [connAuth, setConnAuth] = useState<AuthMethod>('password')
  const [connPassword, setConnPassword] = useState('')
  const [showConnPassword, setShowConnPassword] = useState(false)
  const [connKeyPath, setConnKeyPath] = useState('~/.ssh/id_ed25519')
  const [connPassphrase, setConnPassphrase] = useState('')
  const [showConnPassphrase, setShowConnPassphrase] = useState(false)
  const [connAdvancedOpen, setConnAdvancedOpen] = useState(false)
  const [connAlias, setConnAlias] = useState('')
  const [connProxyJump, setConnProxyJump] = useState('')
  const [connKeepAlive, setConnKeepAlive] = useState('30')
  const [featureInfoOpen, setFeatureInfoOpen] = useState(false)
  const [featureTopic, setFeatureTopic] = useState<FeatureTopic>('terminal')
  function openFeatureInfo(topic: FeatureTopic) { setFeatureTopic(topic); setFeatureInfoOpen(true) }
  const [directOpen, setDirectOpen] = useState(false)
  const [newBotName, setNewBotName] = useState('')
  const [newBotRole, setNewBotRole] = useState('')
  const [newBotCwd, setNewBotCwd] = useState('')
  const [newBotLogo, setNewBotLogo] = useState('')
  const [newBotAccessory, setNewBotAccessory] = useState<Accessory>('none')
  const [newBotSeed, setNewBotSeed] = useState('beam:moss')
  const [newBotEngine, setNewBotEngine] = useState<Engine>('pi')
  const [newBotModel, setNewBotModel] = useState('')
  const [newGroupLogo, setNewGroupLogo] = useState('')
  const [logoError, setLogoError] = useState('')
  const [query, setQuery] = useState('')
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [showMembers, setShowMembers] = useState(true)
  const [createOpen, setCreateOpen] = useState(false)
  const [groupSettingsOpen, setGroupSettingsOpen] = useState(false)
  const [groupDraft, setGroupDraft] = useState<GroupDraft | null>(null)
  const [newName, setNewName] = useState('')
  const [newMembers, setNewMembers] = useState<string[]>([])
  const [mentionOpen, setMentionOpen] = useState(false)
  const [mentionIndex, setMentionIndex] = useState(0)
  const [activeBot, setActiveBot] = useState(() => Object.keys(initialDb.people).find(id => id !== 'me') ?? 'dev')
  const [botDetailTab, setBotDetailTab] = useState<'info' | 'appearance'>('info')
  const [directTabs, setDirectTabs] = useState<DirectTab[]>(initialDb.directTabs)
  const [paneState, setPaneState] = useState<Record<string, BotPaneState>>(initialDb.paneState)
  const [focusedPane, setFocusedPane] = useState<'primary' | 'secondary'>('primary')
  const [editingTabId, setEditingTabId] = useState<string | null>(null)
  const [editingTabTitle, setEditingTabTitle] = useState('')
  const [contextScope, setContextScope] = useState<ContextScope>('sinceLast')
  const [expandedRouteMsgId, setExpandedRouteMsgId] = useState<string | null>(null)
  const [expandedToolIds, setExpandedToolIds] = useState<Record<string, boolean>>({})
  const [expandedArtifactIds, setExpandedArtifactIds] = useState<Record<string, boolean>>({})
  const [pinnedArtifacts, setPinnedArtifacts] = useState<Record<string, ArtifactRef[]>>({})
  const [runningStreams, setRunningStreams] = useState<Record<string, { messageId: string; botId: string }>>({})
  const streamTimersRef = useRef<Record<string, number[]>>({})
  const [soul, setSoul] = useState<Record<string,string>>(initialDb.soul)
  const [memory, setMemory] = useState<Record<string,string>>(initialDb.memory)
  const bottom = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const groupLogoInput = useRef<HTMLInputElement>(null)
  const loadedHostRef = useRef<string>(initialActiveHost.id)
  const activeProject = projects.find(p => p.id === activeProjectId) ?? projects[0]
  const globalBots = useMemo(() => Object.values(people).filter(p => p.id !== 'me' && (p.scope ?? 'global') === 'global'), [people])
  const projectBotIds = useMemo(() => {
    if (!activeProject) return []
    if (activeProject.kind === 'general') return globalBots.map(b => b.id)
    return activeProject.botIds.filter(id => !!people[id])
  }, [activeProject, globalBots, people])
  const projectConversations = useMemo(() => {
    if (!activeProject) return conversations
    const groups = conversations.filter(c => c.kind === 'group' && (c.projectId ?? 'guardian') === activeProject.id)
    const directs = projectBotIds.map(botId => {
      const cid = directConvId(activeProject.id, botId)
      const existing = conversations.find(c => c.id === cid)
      if (existing) return existing
      const p = people[botId]
      return { id: cid, projectId: activeProject.id, name: p?.name ?? botId, kind: 'direct' as const, subtitle: p?.role ?? '', members: ['me', botId] }
    })
    return [...groups, ...directs]
  }, [activeProject, conversations, projectBotIds, people])
  const conversation = projectConversations.find(c => c.id === selected) ?? projectConversations[0]
  const visible = useMemo(() => messages.filter(m => m.conversationId === selected), [messages, selected])
  const filtered = projectConversations.filter(c => c.name.toLowerCase().includes(query.toLowerCase()))
  const directBotId = conversation?.kind === 'direct' ? conversation.members[1] : ''
  const activeDirectConvId = conversation?.kind === 'direct' ? conversation.id : ''
  const activePaneKey = directBotId && activeProject ? directPaneKey(activeProject.id, directBotId) : ''
  const getBotTabs = (botId: string, projectId = activeProject?.id ?? 'guardian'): DirectTab[] => {
    const tabs = directTabs.filter(t => t.botId === botId && (t.projectId ?? 'guardian') === projectId)
    return tabs.length ? tabs : [{ id: defaultTabId(botId, projectId), botId, projectId, title: '主会话', kind: 'chat' }]
  }
  const currentBotTabs = directBotId ? getBotTabs(directBotId) : []
  const currentPane = activePaneKey ? paneState[activePaneKey] : undefined
  const primaryTab = currentBotTabs.find(t => t.id === currentPane?.activeTabId) ?? currentBotTabs[0]
  const secondaryTab = currentPane?.splitTabId ? currentBotTabs.find(t => t.id === currentPane.splitTabId && t.id !== primaryTab?.id) : undefined
  const isSplit = !!secondaryTab
  const activeHost = hosts.find(h => h.id === activeHostId) ?? hosts[0]
  useEffect(() => { localStorage.setItem('proto-hosts', JSON.stringify(hosts)) }, [hosts])
  useEffect(() => { localStorage.setItem('proto-active-host', JSON.stringify(activeHostId)) }, [activeHostId])
  useEffect(() => { localStorage.setItem('proto-data-dir', JSON.stringify(dataDir)) }, [dataDir])
  function applyDataDir() {
    const next = dataDirDraft.trim() || DEFAULT_DATA_DIR
    setDataDir(next)
    setDataDirDraft(next)
    setStorageNotice(migrateMode === 'move' ? `已切换数据目录为 ${next}（正式桌面版将先关闭 SQLite WAL 并迁移现有数据）` : `已切换数据目录为 ${next}（仅切换路径，保留原目录文件）`)
  }
  function resetDataDir() {
    setDataDir(DEFAULT_DATA_DIR)
    setDataDirDraft(DEFAULT_DATA_DIR)
    setStorageNotice('已恢复默认数据目录。')
  }
  useEffect(() => {
    if (loadedHostRef.current !== activeHost.id) return
    const snapshot: HostDbSnapshot = { projects, activeProjectId, people, conversations, messages, soul, memory, directTabs, paneState }
    localStorage.setItem(hostDbKey(activeHost.id), JSON.stringify(snapshot))
  }, [activeHost.id, projects, activeProjectId, people, conversations, messages, soul, memory, directTabs, paneState])
  function switchProject(projectId: string) {
    const targetProj = projects.find(p => p.id === projectId)
    if (!targetProj) return
    setActiveProjectId(projectId)
    const firstGroup = conversations.find(c => c.kind === 'group' && (c.projectId ?? 'guardian') === projectId)
    if (firstGroup) {
      setSelected(firstGroup.id)
    } else {
      const firstBotId = targetProj.kind === 'general' ? globalBots[0]?.id : targetProj.botIds.find(id => !!people[id])
      if (firstBotId) {
        setSelected(directConvId(projectId, firstBotId))
        setActiveBot(firstBotId)
      }
    }
    setFocusedPane('primary')
    setEditingTabId(null)
    setMentionOpen(false)
    setExpandedRouteMsgId(null)
  }
  function createProject() {
    const name = newProjName.trim()
    if (!name) return
    const id = `proj-${crypto.randomUUID().slice(0, 6)}`
    const initials = Array.from(name.replace(/\s+/g, '')).slice(0, 2).join('').toUpperCase()
    const botIds = newProjBotIds.filter(bid => !!people[bid])
    const nextProj: Project = {
      id,
      name,
      kind: 'project',
      initials: initials || 'P',
      color: 'indigo',
      rootPath: newProjPath.trim() || undefined,
      botIds,
      memory: `# ${name} 项目记忆\n\n${newProjPath.trim() ? `- 仓库目录：\`${newProjPath.trim()}\`\n` : ''}- 在此记录本项目独有的架构、端口与开发约定。`,
    }
    const groupId = `${id}-group`
    const nextGroup: Conversation = {
      id: groupId,
      projectId: id,
      name: `${name} 项目群`,
      kind: 'group',
      subtitle: `${botIds.length} 个 bot · 1 位成员`,
      members: ['me', ...botIds],
      pinned: true,
    }
    setProjects(ps => [...ps, nextProj])
    setConversations(cs => [nextGroup, ...cs])
    setActiveProjectId(id)
    setSelected(groupId)
    setNewProjectOpen(false)
    setNewProjName('')
    setNewProjPath('')
    setNewProjBotIds(globalBots.map(b => b.id))
  }
  function toggleBotInProject(projectId: string, botId: string) {
    setProjects(ps => ps.map(p => {
      if (p.id !== projectId || p.kind === 'general') return p
      const exists = p.botIds.includes(botId)
      return { ...p, botIds: exists ? p.botIds.filter(id => id !== botId) : [...p.botIds, botId] }
    }))
  }
  function updateActiveProject(patch: Partial<Pick<Project, 'name' | 'rootPath' | 'memory'>>) {
    if (!activeProject) return
    setProjects(ps => ps.map(p => p.id === activeProject.id ? { ...p, ...patch } : p))
  }
  function updateActiveHostProfile(patch: Partial<Pick<HostConfig, 'profileName' | 'profileInitials' | 'profileAvatarSeed' | 'profileLogo'>>) {
    const updatedHost: HostConfig = { ...activeHost, ...patch }
    setHosts(hs => hs.map(h => h.id === activeHost.id ? updatedHost : h))
    setPeople(ps => ({ ...ps, me: hostMePerson(updatedHost) }))
  }
  function switchHost(id: string, targetOverride?: HostConfig) {
    const target = targetOverride ?? hosts.find(h => h.id === id)
    if (!target) return
    if (loadedHostRef.current === activeHost.id) {
      localStorage.setItem(hostDbKey(activeHost.id), JSON.stringify({ projects, activeProjectId, people, conversations, messages, soul, memory, directTabs, paneState }))
    }
    const nextDb = loadHostDb(target)
    loadedHostRef.current = target.id
    setActiveHostId(target.id)
    setProjects(nextDb.projects)
    setActiveProjectId(nextDb.activeProjectId)
    setPeople(nextDb.people)
    setConversations(nextDb.conversations)
    setMessages(nextDb.messages)
    setSoul(nextDb.soul)
    setMemory(nextDb.memory)
    setDirectTabs(nextDb.directTabs)
    setPaneState(nextDb.paneState)
    setSelected(nextDb.conversations.find(c => (c.projectId ?? 'guardian') === nextDb.activeProjectId)?.id ?? nextDb.conversations[0]?.id ?? '')
    setActiveBot(Object.keys(nextDb.people).find(k => k !== 'me') ?? '')
    setDrafts({})
    setFocusedPane('primary')
    setEditingTabId(null)
    setMentionOpen(false)
    setExpandedRouteMsgId(null)
  }
  function openConnectModal() {
    setEditingHostId(null)
    setConnHost(''); setConnPort('22'); setConnUser('root'); setConnAuth('password')
    setConnPassword(''); setShowConnPassword(false)
    setConnKeyPath('~/.ssh/id_ed25519'); setConnPassphrase(''); setShowConnPassphrase(false)
    setConnAlias(''); setConnProxyJump(''); setConnKeepAlive('30')
    setConnAdvancedOpen(false)
    setConnectOpen(true)
  }
  function openEditHostModal(host: HostConfig) {
    setEditingHostId(host.id)
    setConnHost(host.host ?? ''); setConnPort(host.port ?? '22'); setConnUser(host.username ?? 'root')
    setConnAuth(host.authMethod ?? 'key'); setConnPassword(''); setShowConnPassword(false)
    setConnKeyPath(host.keyPath ?? '~/.ssh/id_ed25519'); setConnPassphrase(''); setShowConnPassphrase(false)
    setConnAlias(host.name !== host.host ? host.name : '')
    setConnProxyJump(host.proxyJump ?? ''); setConnKeepAlive(host.keepAliveSec ?? '30')
    setConnAdvancedOpen(!!(host.proxyJump || host.name !== host.host))
    setConnectOpen(true)
  }
  function toggleHostConnection(hostId: string) {
    const target = hosts.find(h => h.id === hostId)
    if (!target || target.kind === 'local') return
    if (target.status === 'connected') {
      setHosts(hs => hs.map(h => h.id === hostId ? { ...h, status: 'disconnected' } : h))
      return
    }
    setHosts(hs => hs.map(h => h.id === hostId ? { ...h, status: 'connecting' } : h))
    window.setTimeout(() => {
      setHosts(hs => hs.map(h => h.id === hostId ? { ...h, status: 'connected' } : h))
    }, 650)
  }
  const connPreview = `${connUser.trim() || 'user'}@${connHost.trim() || 'host'}:${connPort.trim() || '22'}`
  const canSubmitConnection = !!(connHost.trim() && connUser.trim() && (connAuth === 'password' ? (!!editingHostId || !!connPassword.trim()) : connKeyPath.trim()))
  function addConnection() {
    if (!canSubmitConnection) return
    const name = connAlias.trim() || connHost.trim()
    if (editingHostId) {
      setHosts(hs => hs.map(h => h.id === editingHostId ? {
        ...h,
        name,
        address: connPreview,
        host: connHost.trim(),
        port: connPort.trim() || '22',
        username: connUser.trim(),
        authMethod: connAuth,
        keyPath: connAuth === 'key' ? connKeyPath.trim() : undefined,
        hasPassphrase: connAuth === 'key' ? (!!connPassphrase.trim() || h.hasPassphrase) : false,
        proxyJump: connProxyJump.trim() || undefined,
        keepAliveSec: connKeepAlive.trim() || undefined,
      } : h))
      setConnectOpen(false)
      setEditingHostId(null)
      return
    }
    const id = crypto.randomUUID()
    const nextHost: HostConfig = { id, name, kind: 'remote', address: connPreview, host: connHost.trim(), port: connPort.trim() || '22', username: connUser.trim(), authMethod: connAuth, keyPath: connAuth === 'key' ? connKeyPath.trim() : undefined, hasPassphrase: connAuth === 'key' && !!connPassphrase.trim(), proxyJump: connProxyJump.trim() || undefined, keepAliveSec: connKeepAlive.trim() || undefined, status: 'connecting', profileName: name, profileInitials: Array.from(name)[0] ?? '远', profileAvatarSeed: 'beam:nova' }
    setHosts(hs => [...hs, nextHost])
    switchHost(id, nextHost)
    window.setTimeout(() => {
      setHosts(hs => hs.map(h => h.id === id ? { ...h, status: 'connected' } : h))
    }, 650)
    setConnectOpen(false)
    setConnHost(''); setConnPort('22'); setConnUser('root'); setConnPassword(''); setConnPassphrase(''); setConnAlias(''); setConnProxyJump('')
  }
  function removeHost(id: string) {
    if (id === 'local') return
    localStorage.removeItem(hostDbKey(id))
    const remaining = hosts.filter(h => h.id !== id)
    setHosts(remaining)
    if (activeHostId === id) switchHost('local', remaining.find(h => h.id === 'local') ?? remaining[0])
  }
  useEffect(() => { bottom.current?.scrollIntoView({ behavior: 'smooth' }) }, [selected, visible.length])
  function select(id: string) { setSelected(id); setShowMembers(true); setBotDetailTab('info'); setFocusedPane('primary'); setEditingTabId(null); setActiveBot(projectConversations.find(c => c.id === id && c.kind === 'direct')?.members[1] ?? id); setMentionOpen(false); setMentionIndex(0); setConversations(cs => cs.map(c => c.id === id ? { ...c, unread: 0 } : c)) }
  function openNewTab(botId: string, kind: DirectTabKind, targetPane?: 'primary' | 'secondary') {
    const projId = activeProject?.id ?? 'guardian'
    const pKey = directPaneKey(projId, botId)
    const existing = directTabs.filter(t => t.botId === botId && (t.projectId ?? 'guardian') === projId)
    const ensureDefault = existing.length ? [] : [{ id: defaultTabId(botId, projId), botId, projectId: projId, title: '主会话', kind: 'chat' as const }]
    const count = existing.filter(t => t.kind === kind).length + (kind === 'chat' && !existing.length ? 1 : 0) + 1
    const newTab: DirectTab = { id: crypto.randomUUID(), botId, projectId: projId, title: kind === 'chat' ? `AI 对话 ${count}` : `CLI ${count}`, kind }
    setDirectTabs(ts => [...ts, ...ensureDefault, newTab])
    const pane = targetPane ?? (isSplit ? focusedPane : 'primary')
    setPaneState(ps => {
      const cur = ps[pKey] ?? { activeTabId: defaultTabId(botId, projId), splitTabId: null }
      return { ...ps, [pKey]: pane === 'secondary' ? { ...cur, splitTabId: newTab.id } : { ...cur, activeTabId: newTab.id } }
    })
    if (pane === 'secondary') setFocusedPane('secondary')
  }
  function updateTabWorkspace(botId: string, tabId: string, patch: { cwd?: string; branch?: string }) {
    const projId = activeProject?.id ?? 'guardian'
    setDirectTabs(ts => {
      const exists = ts.some(t => t.id === tabId)
      if (exists) return ts.map(t => t.id === tabId ? { ...t, ...patch } : t)
      return [...ts, { id: tabId, botId, projectId: projId, title: '主会话', kind: 'chat', ...patch }]
    })
  }
  function selectTab(botId: string, tabId: string) {
    const projId = activeProject?.id ?? 'guardian'
    const pKey = directPaneKey(projId, botId)
    setPaneState(ps => {
      const cur = ps[pKey] ?? { activeTabId: primaryTab?.id ?? defaultTabId(botId, projId), splitTabId: null }
      if (cur.splitTabId && cur.splitTabId === tabId) { setFocusedPane('secondary'); return ps }
      if (cur.activeTabId === tabId) { setFocusedPane('primary'); return ps }
      if (cur.splitTabId && focusedPane === 'secondary') return { ...ps, [pKey]: { ...cur, splitTabId: tabId } }
      return { ...ps, [pKey]: { ...cur, activeTabId: tabId } }
    })
  }
  function closeTab(botId: string, tabId: string) {
    const projId = activeProject?.id ?? 'guardian'
    const pKey = directPaneKey(projId, botId)
    const convId = directConvId(projId, botId)
    const visibleTabs = getBotTabs(botId, projId)
    if (visibleTabs.length <= 1) return
    stopStream(tabId)
    const remaining = visibleTabs.filter(t => t.id !== tabId)
    setDirectTabs(ts => ts.filter(t => t.id !== tabId))
    setMessages(ms => ms.filter(m => !(m.conversationId === convId && (m.tabId ?? defaultTabId(botId, projId)) === tabId)))
    setDrafts(ds => { const next = { ...ds }; delete next[tabId]; return next })
    setPaneState(ps => {
      const cur = ps[pKey] ?? { activeTabId: remaining[0].id, splitTabId: null }
      let nextActive = cur.activeTabId === tabId ? (cur.splitTabId && cur.splitTabId !== tabId ? cur.splitTabId : remaining[0].id) : cur.activeTabId
      let nextSplit = cur.splitTabId === tabId || cur.splitTabId === nextActive ? null : cur.splitTabId
      if (nextSplit && !remaining.some(t => t.id === nextSplit)) nextSplit = null
      if (!remaining.some(t => t.id === nextActive)) nextActive = remaining[0].id
      if (!nextSplit) setFocusedPane('primary')
      return { ...ps, [pKey]: { activeTabId: nextActive, splitTabId: nextSplit } }
    })
  }
  function toggleSplit(botId: string) {
    const projId = activeProject?.id ?? 'guardian'
    const pKey = directPaneKey(projId, botId)
    if (isSplit) {
      setPaneState(ps => ({ ...ps, [pKey]: { activeTabId: primaryTab?.id ?? defaultTabId(botId, projId), splitTabId: null } }))
      setFocusedPane('primary')
      return
    }
    const other = currentBotTabs.find(t => t.id !== primaryTab?.id)
    if (other) {
      setPaneState(ps => ({ ...ps, [pKey]: { activeTabId: primaryTab?.id ?? defaultTabId(botId, projId), splitTabId: other.id } }))
      setFocusedPane('secondary')
    } else {
      openNewTab(botId, 'chat', 'secondary')
    }
  }
  function startRenameTab(tab: DirectTab) { setEditingTabId(tab.id); setEditingTabTitle(tab.title) }
  function commitRenameTab() {
    if (!editingTabId) return
    const nextTitle = editingTabTitle.trim()
    if (nextTitle) setDirectTabs(ts => {
      const exists = ts.some(t => t.id === editingTabId)
      if (exists) return ts.map(t => t.id === editingTabId ? { ...t, title: nextTitle } : t)
      return directBotId ? [...ts, { id: editingTabId, botId: directBotId, title: nextTitle, kind: 'chat' }] : ts
    })
    setEditingTabId(null)
  }
  function buildGroupContext(groupId: string, botId: string, scope: ContextScope): ContextSnapshotItem[] {
    const groupMsgs = messages.filter(m => m.conversationId === groupId)
    let slice = groupMsgs
    if (scope === 'recent6') {
      slice = groupMsgs.slice(-6)
    } else if (scope === 'sinceLast') {
      let lastIdx = -1
      for (let i = groupMsgs.length - 1; i >= 0; i--) {
        if (groupMsgs[i].sender === botId || groupMsgs[i].routes?.some(r => r.botId === botId)) { lastIdx = i; break }
      }
      slice = lastIdx >= 0 ? groupMsgs.slice(lastIdx + 1) : groupMsgs.slice(-6)
      if (!slice.length) slice = groupMsgs.slice(-3)
    }
    return slice.map(m => ({ senderName: people[m.sender]?.name ?? '成员', role: people[m.sender]?.role, time: m.time, text: m.text }))
  }
  function buildGroupArtifacts(groupId: string, botId: string): ArtifactRef[] {
    const explicit = pinnedArtifacts[groupId] ?? []
    const recentFromMsgs = messages
      .filter(m => m.conversationId === groupId && m.sender !== botId && m.artifacts?.length)
      .slice(-2)
      .flatMap(m => m.artifacts ?? [])
    const map = new Map<string, ArtifactRef>()
    ;[...explicit, ...recentFromMsgs].forEach(a => map.set(a.id, a))
    return Array.from(map.values())
  }
  function pinArtifactForHandoff(groupId: string, artifact: ArtifactRef) {
    setPinnedArtifacts(prev => {
      const cur = prev[groupId] ?? []
      if (cur.some(a => a.id === artifact.id)) return prev
      return { ...prev, [groupId]: [...cur, artifact] }
    })
    input.current?.focus()
  }
  function unpinArtifact(groupId: string, artifactId: string) {
    setPinnedArtifacts(prev => ({ ...prev, [groupId]: (prev[groupId] ?? []).filter(a => a.id !== artifactId) }))
  }
  function openHandoffTab(route: RoutePreview, msg: Message) {
    const bot = people[route.botId]
    if (!bot) return
    const tabId = `handoff:${conversation.id}:${route.botId}`
    const handoff: GroupHandoff = {
      sourceGroupId: conversation.id,
      sourceGroupName: conversation.name,
      scope: route.scope ?? 'sinceLast',
      triggerText: msg.text,
      triggerTime: msg.time,
      items: route.contextItems ?? [],
      artifacts: route.artifacts ?? [],
    }
    setConversations(cs => cs.some(c => c.kind === 'direct' && c.members.includes(route.botId)) ? cs : [{ id: route.botId, name: bot.name, kind: 'direct', subtitle: bot.role, members: ['me', route.botId] }, ...cs])
    setDirectTabs(ts => {
      const hasDefault = ts.some(t => t.botId === route.botId)
      const base = hasDefault ? ts : [...ts, { id: defaultTabId(route.botId), botId: route.botId, title: '主会话', kind: 'chat' as const }]
      if (base.some(t => t.id === tabId)) return base.map(t => t.id === tabId ? { ...t, handoff } : t)
      return [...base, { id: tabId, botId: route.botId, title: `群接续 · ${conversation.name}`, kind: 'chat' as const, handoff }]
    })
    setPaneState(ps => ({ ...ps, [route.botId]: { ...(ps[route.botId] ?? { splitTabId: null }), activeTabId: tabId } }))
    select(route.botId)
  }
  function stopStream(streamKey: string) {
    const timers = streamTimersRef.current[streamKey]
    if (timers) {
      timers.forEach(t => window.clearTimeout(t))
      delete streamTimersRef.current[streamKey]
    }
    setRunningStreams(rs => {
      const active = rs[streamKey]
      if (!active) return rs
      setMessages(ms => ms.map(m => m.id === active.messageId ? { ...m, streaming: false, text: m.text ? `${m.text}\n\n_(已中止生成)_` : '_(已中止生成)_`'.replace('`', '') } : m))
      const next = { ...rs }
      delete next[streamKey]
      return next
    })
  }
  function startSimulatedReply(conversationId: string, botId: string, promptText: string, tabId?: string) {
    const streamKey = tabId ?? `${conversationId}:${botId}`
    stopStream(streamKey)
    const bot = people[botId]
    if (!bot) return
    const tab = tabId ? directTabs.find(t => t.id === tabId) : undefined
    const effectiveCwd = tab?.cwd || bot.cwd || '~'
    const replyId = crypto.randomUUID()
    const now = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date())
    const chunks = [
      `收到，正在工作目录 \`${effectiveCwd}\` 下检查相关上下文…`,
      `收到，正在工作目录 \`${effectiveCwd}\` 下检查相关上下文…\n\n已定位目标任务：「${promptText.slice(0, 36)}${promptText.length > 36 ? '…' : ''}」`,
      `收到，正在工作目录 \`${effectiveCwd}\` 下检查相关上下文…\n\n已定位目标任务：「${promptText.slice(0, 36)}${promptText.length > 36 ? '…' : ''}」\n\n- 当前适配器：\`${engineNames[bot.engine ?? 'pi']}\` · \`${displayModel(bot.engine ?? 'pi', bot.model)}\`\n- 正式桌面版将在此处流式输出真实回复与工具调用结果`,
    ]
    const needsApproval = /部署|发布|删除|rm |kubectl|deploy/i.test(promptText)
    setMessages(ms => [...ms, {
      id: replyId,
      conversationId,
      ...(tabId ? { tabId } : {}),
      sender: botId,
      text: chunks[0],
      time: now,
      label: '流式原型',
      streaming: true,
      tools: [{ id: `tool-${replyId}`, name: 'inspect_workspace', target: effectiveCwd, status: 'running', output: '正在读取目录结构与 Git 状态…' }],
    }])
    setRunningStreams(rs => ({ ...rs, [streamKey]: { messageId: replyId, botId } }))
    const t1 = window.setTimeout(() => {
      setMessages(ms => ms.map(m => m.id === replyId ? {
        ...m,
        text: chunks[1],
        tools: m.tools?.map(t => ({ ...t, status: 'done', output: `已扫描 ${effectiveCwd}（分支 ${tab?.branch || 'main'}），未发现未提交冲突` })),
      } : m))
    }, 900)
    const producedArtifact: ArtifactRef | undefined = !tabId ? (
      botId === 'design'
        ? { id: `art-${replyId}`, kind: 'doc', title: '交互方案说明.md', ref: `groups/${conversationId}/artifacts/spec-${replyId.slice(0, 6)}.md`, summary: `基于「${promptText.slice(0, 20)}」生成的结构化文档`, access: 'read-only', producerBotId: botId, preview: `# 交互方案摘要\n\n- 触发指令：${promptText}\n- 产出位置：\`groups/${conversationId}/artifacts/spec-${replyId.slice(0, 6)}.md\`\n- 下游 Bot 可直接只读引用该文档` }
        : botId === 'audit'
          ? { id: `art-${replyId}`, kind: 'file', title: '安全审计报告.md', ref: `groups/${conversationId}/artifacts/audit-${replyId.slice(0, 6)}.md`, summary: '已完成权限边界、输入校验与限流策略检查', access: 'read-only', producerBotId: botId, preview: `# 安全审计结论\n\n- 风险等级：低\n- 错误提示未暴露账号存在性\n- 建议放行至预发环境` }
          : { id: `art-${replyId}`, kind: 'commit', title: `${tab?.branch || 'feat/task'} @ ${replyId.slice(0, 7)}`, ref: `worktree:${effectiveCwd} (${tab?.branch || 'feat/task'}@${replyId.slice(0, 7)})`, summary: '已提交 checkpoint commit，下游可只读审查或基于此拉出新分支', access: 'branch-from', producerBotId: botId, preview: `commit ${replyId.slice(0, 7)}\nAuthor: ${bot.name} <bot@local>\n\n  已完成改动并写入独立 worktree，等待下游接续。` }
    ) : undefined
    const t2 = window.setTimeout(() => {
      setMessages(ms => ms.map(m => m.id === replyId ? {
        ...m,
        text: chunks[2],
        streaming: false,
        ...(producedArtifact ? { artifacts: [producedArtifact] } : {}),
        ...(needsApproval ? { approval: { id: `ap-${replyId}`, tool: 'run_shell', command: `npm run deploy -- --env=staging`, cwd: effectiveCwd, risk: 'high' as const, status: 'pending' as const } } : {}),
      } : m))
      setRunningStreams(rs => { const next = { ...rs }; delete next[streamKey]; return next })
      delete streamTimersRef.current[streamKey]
    }, 2100)
    streamTimersRef.current[streamKey] = [t1, t2]
  }
  function resolveApproval(msgId: string, decision: 'approved' | 'rejected') {
    setMessages(ms => ms.map(m => m.id === msgId && m.approval ? { ...m, approval: { ...m.approval, status: decision } } : m))
  }
  function toggleToolExpand(toolId: string) {
    setExpandedToolIds(prev => ({ ...prev, [toolId]: !prev[toolId] }))
  }
  function send(tabId?: string) {
    const key = tabId ?? selected
    const text = (drafts[key] ?? '').trim()
    if (!text) return
    const mentionedNames = new Set(Array.from(text.matchAll(/@([^\s@，。！、]+)/g), match => match[1]))
    const routes = conversation.kind === 'group' ? conversation.members.filter(id => id !== 'me' && people[id] && mentionedNames.has(people[id].name)).map(id => ({
      botId: id,
      name: people[id].name,
      engine: people[id].engine ?? 'pi',
      model: people[id].model?.trim() || '默认模型',
      scope: contextScope,
      contextItems: buildGroupContext(selected, id, contextScope),
      artifacts: buildGroupArtifacts(selected, id),
    })) : undefined
    const msgId = crypto.randomUUID()
    setMessages(ms => [...ms, { id: msgId, conversationId: selected, ...(tabId ? { tabId } : {}), sender: 'me', text, time: new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date()), routes }])
    if (routes?.length) {
      setExpandedRouteMsgId(msgId)
      setPinnedArtifacts(prev => ({ ...prev, [selected]: [] }))
      routes.forEach(r => startSimulatedReply(selected, r.botId, text))
    } else if (tabId && directBotId) {
      startSimulatedReply(activeDirectConvId || directBotId, directBotId, text, tabId)
    }
    setDrafts(ds => ({ ...ds, [key]: '' }))
    setMentionOpen(false)
    setMentionIndex(0)
    if (!tabId) input.current?.focus()
  }
  function createGroup() {
    const name = newName.trim()
    if (!name || !newMembers.length) return
    const id = crypto.randomUUID()
    const projId = activeProject?.id ?? 'guardian'
    setConversations(cs => [{ id, projectId: projId, name, kind: 'group', subtitle: `${newMembers.length} 个 bot · 1 位成员`, members: ['me', ...newMembers], logo: newGroupLogo }, ...cs])
    setCreateOpen(false); setNewName(''); setNewGroupLogo(''); setNewMembers([]); select(id)
  }
  function openBotSettings(id: string) { setActiveBot(id); setShowMembers(x => !x) }
  function openGroupSettings() { setGroupDraft({ name: conversation.name, logo: conversation.logo ?? '', members: [...conversation.members] }); setLogoError(''); setGroupSettingsOpen(true) }
  function saveGroupSettings() { if (!groupDraft?.name.trim() || groupDraft.members.length < 2) return; const members = groupDraft.members; setConversations(cs => cs.map(c => c.id === selected && c.kind === 'group' ? { ...c, name: groupDraft.name.trim(), logo: groupDraft.logo, members, subtitle: `${members.length - 1} 个 bot · 1 位成员` } : c)); setGroupSettingsOpen(false) }
  function deleteGroup() {
    if (!conversation || conversation.kind !== 'group') return
    if (!confirm(`解散群聊「${conversation.name}」？该群的聊天记录也将一并清除。`)) return
    const targetId = conversation.id
    const remaining = conversations.filter(c => c.id !== targetId)
    setConversations(remaining)
    setMessages(ms => ms.filter(m => m.conversationId !== targetId))
    setGroupSettingsOpen(false)
    setSelected(remaining[0]?.id ?? '')
  }
  function toggleGroupMember(id: string) { setGroupDraft(d => d ? { ...d, members: d.members.includes(id) ? d.members.filter(member => member !== id) : [...d.members, id] } : d) }
  function startDirect(id: string) {
    const projId = activeProject?.id ?? 'guardian'
    const cid = directConvId(projId, id)
    if (activeProject && activeProject.kind === 'project' && !activeProject.botIds.includes(id)) {
      toggleBotInProject(activeProject.id, id)
    }
    setDirectOpen(false)
    select(cid)
  }
  function createBot() {
    const name = newBotName.trim()
    if (!name || Object.values(people).some(p => p.name === name)) return
    const id = crypto.randomUUID()
    const role = newBotRole.trim() || '自定义 Bot'
    const projId = activeProject?.id ?? 'guardian'
    const scope: BotScope = activeProject?.kind === 'general' ? 'global' : newBotScope
    setPeople(ps => ({ ...ps, [id]: { id, name, role, color: 'blue', initials: Array.from(name)[0], online: true, logo: newBotLogo, avatarSeed: newBotSeed, accessory: newBotAccessory, engine: newBotEngine, model: newBotModel.trim(), scope, ownerProjectId: scope === 'project' ? projId : undefined } }))
    if (activeProject && activeProject.kind === 'project') {
      setProjects(ps => ps.map(p => p.id === projId ? { ...p, botIds: p.botIds.includes(id) ? p.botIds : [...p.botIds, id] } : p))
    }
    setDirectTabs(ts => [...ts, { id: defaultTabId(id, projId), botId: id, projectId: projId, title: '主会话', kind: 'chat' }])
    setActiveBot(id); setBotOpen(false); setNewBotName(''); setNewBotRole(''); setNewBotCwd(''); setNewBotLogo(''); setNewBotAccessory('none'); setNewBotEngine('pi'); setNewBotModel('')
    select(directConvId(projId, id))
  }
  function readLogo(file: File | undefined, onRead: (value: string) => void) { if (!file) return; if (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size > 180_000) { setLogoError('仅支持 180 KB 以内的 PNG、JPEG 或 WebP 图片'); return } setLogoError(''); const reader = new FileReader(); reader.onload = () => { if (typeof reader.result === 'string') onRead(reader.result) }; reader.readAsDataURL(file) }
  function setAvatar(id: string, seed: string) { setPeople(ps => ({ ...ps, [id]: { ...ps[id], avatarSeed: seed, logo: '' } })) }
  function updateBot(field: 'name' | 'role' | 'cwd', value: string) { setPeople(ps => ({ ...ps, [activeBot]: { ...ps[activeBot], [field]: value, ...(field === 'name' ? { initials: Array.from(value)[0] ?? '?' } : {}) } })); if (field !== 'cwd') setConversations(cs => cs.map(c => c.kind === 'direct' && c.members.includes(activeBot) ? { ...c, name: field === 'name' ? value : c.name, subtitle: field === 'role' ? value : c.subtitle } : c)) }
  function deleteBot() {
    if (!confirm(`删除 ${people[activeBot].name}？相关私聊和群成员关系也会移除。`)) return
    const id = activeBot
    const remainingConvs = conversations.filter(c => !(c.kind === 'direct' && c.members.includes(id))).map(c => ({ ...c, members: c.members.filter(m => m !== id), subtitle: c.kind === 'group' ? `${c.members.filter(m => m !== id).length - 1} 个 bot · 1 位成员` : c.subtitle }))
    setPeople(ps => { const next = { ...ps }; delete next[id]; return next })
    setConversations(remainingConvs)
    setMessages(ms => ms.filter(m => m.sender !== id && m.conversationId !== id))
    setDirectTabs(ts => ts.filter(t => t.botId !== id))
    setPaneState(ps => { const next = { ...ps }; delete next[id]; return next })
    setActiveBot(Object.keys(people).find(key => key !== 'me' && key !== id) ?? '')
    setShowMembers(false)
    if (selected === id) setSelected(remainingConvs[0]?.id ?? '')
  }
  function appendMention(id: string) { setDrafts(ds => ({ ...ds, [selected]: (ds[selected] ?? '').replace(/@[^@\s]*$/, '') + `@${people[id].name} ` })); setMentionOpen(false); setMentionIndex(0); input.current?.focus() }
  function onGroupDraft(value: string) { setDrafts(ds => ({ ...ds, [selected]: value })); setMentionOpen(/@[^@\s]*$/.test(value) && conversation.kind === 'group'); setMentionIndex(0) }
  function renderText(text: string) { return text.split(/(@[^\s@，。！、]+)/g).map((part, i) => part.startsWith('@') && Object.values(people).some(p => p.name === part.slice(1)) ? <span className="mention" key={i}>{part}</span> : part) }
  function renderMessageExtras(m: Message) {
    return <>
      {m.tools?.length ? <div className="tool-list">{m.tools.map(tool => {
        const isOpen = !!expandedToolIds[tool.id]
        return <div className={`tool-block ${tool.status === 'running' ? 'tool-running' : ''}`} key={tool.id}>
          <button type="button" className="tool-head" onClick={() => toggleToolExpand(tool.id)}>
            <Wrench size={12}/>
            <code>{tool.name}</code>
            <span className="tool-target">{tool.target}</span>
            <span className={`tool-state ${tool.status}`}>{tool.status === 'running' ? '执行中…' : '已完成'}</span>
            {isOpen ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}
          </button>
          {isOpen && <div className="tool-output">{tool.output}</div>}
        </div>
      })}</div> : null}
      {m.artifacts?.length ? <div className="artifact-list">{m.artifacts.map(art => {
        const isOpen = !!expandedArtifactIds[art.id]
        const isPinned = conversation?.kind === 'group' && (pinnedArtifacts[conversation.id] ?? []).some(a => a.id === art.id)
        return <div className="artifact-card" key={art.id}>
          <div className="artifact-head">
            <span className={`artifact-icon kind-${art.kind}`}>{art.kind === 'commit' || art.kind === 'worktree' ? <GitCommitHorizontal size={14}/> : <FileText size={14}/>}</span>
            <div className="artifact-info">
              <div className="artifact-title-row"><strong>{art.title}</strong><span className={`artifact-access ${art.access}`}>{art.access === 'read-only' ? '只读引用' : '可拉分支'}</span></div>
              <code className="artifact-ref">{art.ref}</code>
            </div>
            <div className="artifact-actions">
              {art.preview && <button type="button" className="artifact-btn" onClick={() => setExpandedArtifactIds(prev => ({ ...prev, [art.id]: !prev[art.id] }))}>{isOpen ? '收起' : '预览'}</button>}
              {conversation?.kind === 'group' && <button type="button" className={`artifact-btn ${isPinned ? 'pinned' : ''}`} onClick={() => isPinned ? unpinArtifact(conversation.id, art.id) : pinArtifactForHandoff(conversation.id, art)}><Paperclip size={11}/>{isPinned ? '已附加' : '引用交接'}</button>}
            </div>
          </div>
          <div className="artifact-summary">{art.summary}</div>
          {isOpen && art.preview && <pre className="artifact-preview">{art.preview}</pre>}
        </div>
      })}</div> : null}
      {m.approval ? <div className={`approval-card approval-${m.approval.status}`}>
        <div className="approval-head">
          <span className="approval-title"><ShieldAlert size={14}/><strong>需要人工审批 · {m.approval.tool}</strong></span>
          <span className={`approval-pill ${m.approval.status}`}>{m.approval.status === 'pending' ? (m.approval.risk === 'high' ? '高危操作' : '待确认') : m.approval.status === 'approved' ? '已允许' : '已拒绝'}</span>
        </div>
        <div className="approval-meta"><span>工作目录：<code>{m.approval.cwd}</code></span></div>
        <pre className="approval-cmd">{m.approval.command}</pre>
        {m.approval.status === 'pending' ? <div className="approval-actions">
          <button type="button" className="approval-reject" onClick={() => resolveApproval(m.id, 'rejected')}>拒绝</button>
          <button type="button" className="approval-allow" onClick={() => resolveApproval(m.id, 'approved')}><Check size={13}/> 允许执行</button>
        </div> : <div className="approval-result">{m.approval.status === 'approved' ? '已人工放行，正式版将回传授权结果给 Adapter 继续执行。' : '已拒绝该操作，正式版将向 Adapter 返回拒绝原因。'}</div>}
      </div> : null}
    </>
  }
  function renderBubbleContent(m: Message) {
    if (m.sender === 'me') return <div className="bubble">{renderText(m.text)}</div>
    return <div className="bubble bubble-md"><ReactMarkdown skipHtml>{m.text}</ReactMarkdown>{m.streaming && <span className="stream-cursor" aria-label="生成中"/>}</div>
  }
  function renderDirectPane(botId: string, tab: DirectTab, pane: 'primary' | 'secondary') {
    const bot = people[botId]
    if (!bot) return null
    const projId = activeProject?.id ?? 'guardian'
    const convId = directConvId(projId, botId)
    const tabMessages = messages.filter(m => m.conversationId === convId && (m.tabId ?? defaultTabId(botId, projId)) === tab.id)
    const tabDraft = drafts[tab.id] ?? ''
    const effectiveCwd = tab.cwd?.trim() || activeProject?.rootPath?.trim() || ''
    const isTabStreaming = !!runningStreams[tab.id]
    return <div key={`${pane}-${tab.id}`} className={`chat-pane ${isSplit && focusedPane === pane ? 'pane-focused' : ''}`} onMouseDown={() => { if (isSplit) setFocusedPane(pane) }}>
      {isSplit && <div className="pane-header"><span className="pane-title">{tab.kind === 'terminal' ? <TerminalSquare size={13}/> : <MessageCircle size={13}/>}{tab.title}</span>{pane === 'secondary' && <button type="button" className="pane-close" title="关闭分屏" aria-label="关闭分屏" onClick={e => { e.stopPropagation(); toggleSplit(botId) }}><X size={13}/></button>}</div>}
      {tab.kind === 'terminal' ? <div className="terminal-surface"><div className="terminal-bar"><TerminalSquare size={15}/><span>{activeHost.name} · {bot.name} · {tab.title} · {engineNames[bot.engine ?? 'pi']}</span><span className="terminal-cwd">{effectiveCwd || '~'}{tab.branch ? ` (${tab.branch})` : ''}</span><span className="terminal-disconnected">{activeHost.kind === 'remote' ? (activeHost.status === 'connected' ? 'SSH 已连 · PTY 占位' : '远程未连接') : '未连接'}</span><FeatureInfoButton topic="terminal" onOpen={openFeatureInfo}/></div><div className="terminal-empty"><TerminalSquare size={30}/><strong>终端尚未连接</strong><span>桌面版接入{activeHost.kind === 'remote' ? `远程主机（${activeHost.address}）PTY` : '本地 PTY'} 后，将在 <code>{effectiveCwd || '~'}</code> 下运行该会话的 CLI。</span></div></div> : <>
        <div className="pane-workspace-bar">
          <Popover.Root><Popover.Trigger asChild><button type="button" className="workspace-pill" title="当前标签默认继承项目根目录，也可覆盖为独立 Worktree"><FolderGit2 size={13}/><code>{effectiveCwd || '未绑定工作目录（通用空间）'}</code>{tab.branch && <span className="branch-tag"><GitBranch size={11}/>{tab.branch}</span>}<ChevronDown size={12}/></button></Popover.Trigger><Popover.Portal><Popover.Content className="workspace-popover" align="start" sideOffset={6}><div className="model-popover-head"><strong>会话工作目录 / Worktree</strong><span>{activeProject?.rootPath ? '默认继承项目目录' : '仅当前标签'}</span></div><label className="field-label" htmlFor={`cwd-${tab.id}`}>工作目录（留空继承项目根目录）<input id={`cwd-${tab.id}`} className="field-input mono-input" placeholder={activeProject?.rootPath || '留空不绑定目录'} value={tab.cwd ?? ''} onChange={e => updateTabWorkspace(botId, tab.id, { cwd: e.target.value })}/></label><label className="field-label choose-label" htmlFor={`branch-${tab.id}`}>Git Worktree / 分支标识（可选）<input id={`branch-${tab.id}`} className="field-input mono-input" placeholder="例如：feat/login-flow" value={tab.branch ?? ''} onChange={e => updateTabWorkspace(botId, tab.id, { branch: e.target.value })}/></label></Popover.Content></Popover.Portal></Popover.Root>
          <span className="workspace-host-hint">{activeProject?.kind === 'project' ? `项目 · ${activeProject.name}` : '跨项目通用空间'}</span>
        </div>
        <div className="messages"><div className="timeline"><div className="date-divider"><span>{tab.title}</span></div>{tab.handoff && <div className="handoff-card"><div className="handoff-head"><div className="handoff-title"><Users size={14}/><strong>群聊上下文接续 · {tab.handoff.sourceGroupName}</strong><span className="handoff-badge">{contextScopeLabels[tab.handoff.scope]} · {tab.handoff.items.length} 条{tab.handoff.artifacts?.length ? ` · ${tab.handoff.artifacts.length} 个产物` : ''}</span></div><button type="button" className="text-button" onClick={() => select(tab.handoff!.sourceGroupId)}>返回群聊</button></div><div className="handoff-trigger"><span>触发指令（{tab.handoff.triggerTime}）：</span>{tab.handoff.triggerText}</div>{tab.handoff.artifacts && tab.handoff.artifacts.length > 0 && <div className="handoff-artifacts">{tab.handoff.artifacts.map(art => <div className="handoff-artifact-chip" key={art.id}>{art.kind === 'commit' || art.kind === 'worktree' ? <GitCommitHorizontal size={12}/> : <FileText size={12}/>}<strong>{art.title}</strong><code>{art.ref}</code><span>{art.access === 'read-only' ? '只读' : '拉分支'}</span></div>)}</div>}{tab.handoff.items.length > 0 && <div className="handoff-items">{tab.handoff.items.map((item, idx) => <div className="handoff-item" key={idx}><strong>{item.senderName}</strong><small>{item.time}</small><span>{item.text}</span></div>)}</div>}</div>}{tabMessages.map(m => <div className={`message-row ${m.sender === 'me' ? 'mine' : ''}`} key={m.id}><Avatar id={m.sender} size="small"/><div className="message-content"><div className="message-meta"><strong>{people[m.sender]?.name ?? '已移除的 Bot'}</strong><span>{m.time}</span>{m.label && <span className="example-tag">{m.label}</span>}</div>{renderBubbleContent(m)}{renderMessageExtras(m)}</div></div>)}{!tabMessages.length && !tab.handoff && <div className="empty-chat"><MessageCircle size={24}/><p>在「{tab.title}」中开始新对话</p></div>}</div></div>
        <div className="composer-area"><div className="composer"><textarea aria-label={`在 ${tab.title} 输入消息`} rows={2} value={tabDraft} onChange={e => setDrafts(ds => ({ ...ds, [tab.id]: e.target.value }))} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(tab.id) } }} placeholder={`在「${tab.title}」发送消息给${bot.name}...`}/><div className="composer-bottom"><span className="composer-hint">Enter 发送 · Shift + Enter 换行</span><div className="composer-actions"><Popover.Root key={`${botId}-${tab.id}`}><Popover.Trigger asChild><button type="button" className="composer-model" title="选择适配器和模型" aria-label="选择适配器和模型"><EngineIcon engine={bot.engine ?? 'pi'}/><span>{engineNames[bot.engine ?? 'pi']} · {displayModel(bot.engine ?? 'pi', bot.model)}</span><ChevronDown size={14}/></button></Popover.Trigger><Popover.Portal><Popover.Content className="model-popover" align="end" side="top" sideOffset={12}><div className="model-popover-head"><strong>运行配置</strong><span>仅当前 Bot</span></div><ModelFields prefix={`composer-${tab.id}`} engine={bot.engine ?? 'pi'} model={bot.model ?? ''} onEngine={engine => setPeople(ps => ({ ...ps, [botId]: { ...ps[botId], engine, model: '' } }))} onModel={model => setPeople(ps => ({ ...ps, [botId]: { ...ps[botId], model } }))}/></Popover.Content></Popover.Portal></Popover.Root>{isTabStreaming ? <button type="button" className="stop-btn" onClick={() => stopStream(tab.id)} title="停止生成"><Square size={13}/><span>停止</span></button> : <button className="send-btn" onClick={() => send(tab.id)} disabled={!tabDraft.trim()} title="发送消息"><Send size={17}/><span>发送</span></button>}</div></div></div></div>
      </>}
    </div>
  }
  return <PeopleContext.Provider value={people}><div className="app">
    <aside className="rail">
      {projects.filter(p => p.kind === 'general').map(p => (
        <button
          key={p.id}
          type="button"
          className={`rail-project-btn is-general ${activeProject?.id === p.id ? 'active' : ''}`}
          title={`${p.name}（跨项目全局 Bot）`}
          aria-label={p.name}
          onClick={() => switchProject(p.id)}
        >
          <Globe size={18}/>
        </button>
      ))}
      <div className="rail-divider"/>
      <div className="rail-projects">
        {projects.filter(p => p.kind === 'project').map(p => (
          <button
            key={p.id}
            type="button"
            className={`rail-project-btn ${activeProject?.id === p.id ? 'active' : ''}`}
            title={`${p.name}${p.rootPath ? ` · ${p.rootPath}` : ''}`}
            aria-label={p.name}
            onClick={() => switchProject(p.id)}
          >
            {p.logo ? <img src={p.logo} alt=""/> : <span>{p.initials}</span>}
          </button>
        ))}
        <button
          type="button"
          className="rail-project-add"
          title="新建项目空间"
          aria-label="新建项目空间"
          onClick={() => { setNewProjBotIds(globalBots.map(b => b.id)); setNewProjectOpen(true) }}
        >
          <Plus size={17}/>
        </button>
      </div>
      <div className="rail-spacer"/>
      <button className="rail-button" title={theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'} aria-label="切换浅色或深色主题" onClick={() => setTheme(t => t === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? <Sun size={19}/> : <Moon size={19}/>}</button>
      <button className="rail-button" title="主机与设置" aria-label="主机与设置" onClick={() => { setProfileTab('hosts'); setProfileOpen(true) }}><Settings2 size={19}/></button>
      <button className="rail-button" title="适配器设置" aria-label="适配器设置" onClick={() => setRelayOpen(true)}><Plug size={19}/></button>
      <button className={`profile-trigger ${activeHost.kind === 'remote' ? 'host-remote-ring' : ''}`} title={`当前主机：${activeHost.name}（点击切换主机或编辑资料）`} aria-label="主机与个人资料" onClick={() => { setProfileTab('hosts'); setProfileOpen(true) }}><Avatar id="me" size="small"/></button>
    </aside>
    <aside className="sidebar"><div className="sidebar-top"><div className="section-title"><div className="project-header-meta"><span className="app-name">{activeProject?.name ?? 'Bot Chat'}</span><span className="app-caption project-path-caption" title={activeProject?.rootPath || '跨项目全局空间'}>{activeProject?.rootPath || '跨项目全局空间'}</span></div><div className="sidebar-top-actions">{activeProject?.kind === 'project' && <button className="icon-btn" title="项目设置、引入跨项目 Bot 与项目记忆" aria-label="项目设置" onClick={() => setProjectSettingsOpen(true)}><Settings2 size={17}/></button>}<DropdownMenu.Root><DropdownMenu.Trigger asChild><button className="icon-btn" title="新建会话或 Bot" aria-label="新建会话"><Plus size={19}/></button></DropdownMenu.Trigger><DropdownMenu.Portal><DropdownMenu.Content className="popup" sideOffset={6} align="end"><DropdownMenu.Item className="popup-item" onSelect={() => setCreateOpen(true)}><Users size={16}/> 新建群聊</DropdownMenu.Item>{activeProject?.kind === 'project' && <DropdownMenu.Item className="popup-item" onSelect={() => setProjectSettingsOpen(true)}><Globe size={16}/> 引入跨项目 Bot</DropdownMenu.Item>}<DropdownMenu.Separator className="popup-separator"/><DropdownMenu.Item className="popup-item" onSelect={() => { setNewBotScope(activeProject?.kind === 'general' ? 'global' : 'project'); setBotOpen(true) }}><Bot size={16}/> 创建 Bot</DropdownMenu.Item></DropdownMenu.Content></DropdownMenu.Portal></DropdownMenu.Root></div></div>{activeProject?.kind === 'project' && <button type="button" className="project-memory-pill" onClick={() => setProjectSettingsOpen(true)}><FileText size={13}/><span>项目共享记忆 · MEMORY.md</span><small>编辑</small></button>}<div className="search"><Search size={17}/><input aria-label="搜索会话" placeholder={`在「${activeProject?.name ?? '项目'}」内搜索`} value={query} onChange={e => setQuery(e.target.value)}/>{query && <button title="清除搜索" onClick={() => setQuery('')}><X size={14}/></button>}</div></div>
      <div className="conversation-list">{filtered.some(c => c.kind === 'group') && <><div className="list-heading">项目群聊 <span>{filtered.filter(c => c.kind === 'group').length}</span></div>{filtered.filter(c => c.kind === 'group').map(c => <ConversationItem key={c.id} c={c} active={selected === c.id} onClick={() => select(c.id)} last={messages.filter(m => m.conversationId === c.id).at(-1)}/>)}</>}<div className={`list-heading ${filtered.some(c => c.kind === 'group') ? 'space-top' : ''}`}>{activeProject?.kind === 'general' ? '跨项目全局 Bot' : '项目 Bot 团队'} <span>{filtered.filter(c => c.kind === 'direct').length}</span></div>{filtered.filter(c => c.kind === 'direct').map(c => <ConversationItem key={c.id} c={c} botScope={people[c.members[1]]?.scope ?? 'global'} active={selected === c.id} onClick={() => select(c.id)} last={messages.filter(m => m.conversationId === c.id).at(-1)}/>)}{!filtered.length && <p className="empty-search">当前空间没有匹配的会话</p>}</div><div className="sidebar-foot host-foot"><DropdownMenu.Root><DropdownMenu.Trigger asChild><button type="button" className="host-switcher" title="切换运行主机" aria-label="切换运行主机"><HostAvatar host={activeHost} size="mini"/><span className="host-switcher-text"><strong><span className={`host-live-dot ${activeHost.status}`}/>{activeHost.name}</strong><small>{activeHost.kind === 'remote' ? `${activeHost.address} · ${activeHost.status === 'connected' ? '已连接' : activeHost.status === 'connecting' ? '连接中…' : '未连接'}` : '本地主机 · 已就绪'}</small></span><span className={`host-kind-tag ${activeHost.kind}`}>{activeHost.kind === 'remote' ? '远程' : '本机'}</span><ChevronDown size={13}/></button></DropdownMenu.Trigger><DropdownMenu.Portal><DropdownMenu.Content className="popup host-popup" side="top" sideOffset={8} align="start">{hosts.map(h => <DropdownMenu.Item key={h.id} className="popup-item popup-item-stack host-menu-item" onSelect={() => switchHost(h.id)}><HostAvatar host={h} size="mini"/><span><strong><span className={`host-live-dot ${h.status}`}/>{h.name}</strong><small>{h.kind === 'remote' ? `${h.address} · ${h.status === 'connected' ? '已连接' : h.status === 'connecting' ? '连接中…' : '未连接'}` : '本地主机'}</small></span>{h.id === activeHost.id && <Check size={14} className="host-check"/>}</DropdownMenu.Item>)}<DropdownMenu.Separator className="popup-separator"/><DropdownMenu.Item className="popup-item" onSelect={openConnectModal}><Plus size={15}/> 新建连接</DropdownMenu.Item><DropdownMenu.Item className="popup-item" onSelect={() => { setProfileTab('hosts'); setProfileOpen(true) }}><Settings2 size={15}/> 管理主机与身份</DropdownMenu.Item></DropdownMenu.Content></DropdownMenu.Portal></DropdownMenu.Root></div>
    </aside>
    <main className="chat">{conversation ? <><header className="chat-header"><div className="header-avatar">{conversation.kind === 'group' ? <GroupAvatar group={conversation}/> : <Avatar id={conversation.members[1]}/>}</div><div className="header-details"><h1>{conversation.name}</h1><span>{conversation.kind === 'group' ? conversation.subtitle : <><span className="status-dot"/> {engineNames[people[conversation.members[1]]?.engine ?? 'pi']} · {people[conversation.members[1]]?.model?.trim() || '默认模型'} · {currentBotTabs.length} 个会话 · {activeHost.status === 'connected' ? '就绪' : '主机未连接'}</>}</span></div><div className="header-actions">{conversation.kind === 'direct' && directBotId ? <><button type="button" className={isSplit ? 'icon-btn selected-tool' : 'icon-btn'} title={isSplit ? '关闭分屏' : '分屏并排查看（Orca 风格）'} aria-label={isSplit ? '关闭分屏' : '分屏并排查看'} aria-pressed={isSplit} onClick={() => toggleSplit(directBotId)}><Columns2 size={18}/></button><button className={showMembers ? 'icon-btn selected-tool' : 'icon-btn'} title="Bot 详情" aria-label="Bot 详情" onClick={() => openBotSettings(directBotId)}><Settings2 size={19}/></button></> : <><button className={showMembers ? 'icon-btn selected-tool' : 'icon-btn'} title="群成员与详情" aria-label="群成员与详情" onClick={() => setShowMembers(x => !x)}><Users size={19}/></button><button className="icon-btn" title="群设置" aria-label="群设置" onClick={openGroupSettings}><Settings2 size={19}/></button></>}<input ref={groupLogoInput} className="visually-hidden" aria-label="上传群 Logo" type="file" accept="image/png,image/jpeg,image/webp" onChange={e => { readLogo(e.target.files?.[0], logo => setGroupDraft(d => d ? { ...d, logo } : d)); e.target.value = '' }}/></div></header>
      {conversation.kind === 'direct' && directBotId && <div className="direct-tabbar" role="tablist" aria-label="Bot 会话标签页"><div className="direct-tabs">{currentBotTabs.map(tab => {
        const isPrimary = primaryTab?.id === tab.id
        const isSecondary = secondaryTab?.id === tab.id
        const isCurrentFocused = (isPrimary && (!isSplit || focusedPane === 'primary')) || (isSecondary && focusedPane === 'secondary')
        return <div key={tab.id} role="tab" aria-selected={isPrimary || isSecondary} className={`direct-tab ${isCurrentFocused ? 'tab-active' : isPrimary || isSecondary ? 'tab-visible' : ''}`} onClick={() => selectTab(directBotId, tab.id)} onDoubleClick={() => startRenameTab(tab)} title="双击重命名会话">
          {tab.kind === 'terminal' ? <TerminalSquare size={13}/> : <MessageCircle size={13}/>}
          {editingTabId === tab.id ? <input className="tab-rename-input" autoFocus value={editingTabTitle} onClick={e => e.stopPropagation()} onChange={e => setEditingTabTitle(e.target.value)} onBlur={commitRenameTab} onKeyDown={e => { if (e.key === 'Enter') commitRenameTab(); else if (e.key === 'Escape') setEditingTabId(null) }}/> : <span className="direct-tab-title">{tab.title}</span>}
          {isSplit && (isPrimary || isSecondary) && <span className="pane-badge">{isPrimary ? '左' : '右'}</span>}
          {currentBotTabs.length > 1 && <button type="button" className="direct-tab-close" title="关闭会话" aria-label={`关闭 ${tab.title}`} onClick={e => { e.stopPropagation(); closeTab(directBotId, tab.id) }}><X size={12}/></button>}
        </div>
      })}</div><div className="direct-tab-actions"><DropdownMenu.Root><DropdownMenu.Trigger asChild><button type="button" className="tab-add-btn" title="新建 AI 对话或 CLI 会话" aria-label="新建会话"><Plus size={14}/><span>新会话</span><ChevronDown size={12}/></button></DropdownMenu.Trigger><DropdownMenu.Portal><DropdownMenu.Content className="popup tab-add-popup" sideOffset={6} align="end"><DropdownMenu.Item className="popup-item popup-item-stack" onSelect={() => openNewTab(directBotId, 'chat')}><MessageCircle size={15}/><span><strong>AI 对话</strong><small>结构化聊天 · 独立上下文</small></span></DropdownMenu.Item><DropdownMenu.Item className="popup-item popup-item-stack" onSelect={() => openNewTab(directBotId, 'terminal')}><TerminalSquare size={15}/><span><strong>CLI</strong><small>运行 {engineNames[people[directBotId]?.engine ?? 'pi']} 终端会话</small></span></DropdownMenu.Item></DropdownMenu.Content></DropdownMenu.Portal></DropdownMenu.Root><FeatureInfoButton topic="multiChat" onOpen={openFeatureInfo}/></div></div>}
      <div className="chat-body">{conversation.kind === 'direct' && directBotId && primaryTab ? <div className={`chat-panes ${isSplit ? 'split' : ''}`}>{renderDirectPane(directBotId, primaryTab, 'primary')}{secondaryTab && renderDirectPane(directBotId, secondaryTab, 'secondary')}</div> : (() => {
        const groupDraftText = drafts[selected] ?? ''
        const draftMentionNames = new Set(Array.from(groupDraftText.matchAll(/@([^\s@，。！、]+)/g), m => m[1]))
        const draftMentionedBots = conversation.members.filter(id => id !== 'me' && people[id] && draftMentionNames.has(people[id].name))
        const mentionQuery = groupDraftText.split('@').at(-1) ?? ''
        const mentionCandidates = conversation.members.filter(id => id !== 'me' && people[id]?.name.includes(mentionQuery))
        const activeGroupStreams = Object.entries(runningStreams).filter(([key]) => key.startsWith(`${selected}:`))
        const currentPinned = pinnedArtifacts[selected] ?? []
        return <><div className="messages"><div className="timeline"><div className="date-divider"><span>今天</span></div><div className="conversation-note"><div className="note-icon"><Users size={19}/></div><div><strong>{conversation.name}</strong><span>你和 {conversation.members.length - 1} 位 bot 在这里协作。@ 提及成员时会自动带入群聊上下文与上游产物引用，帮助无缝接续。</span></div></div>{visible.map(m => <div className={`message-row ${m.sender === 'me' ? 'mine' : ''}`} key={m.id}><Avatar id={m.sender} size="small"/><div className="message-content"><div className="message-meta"><strong>{people[m.sender]?.name ?? '已移除的 Bot'}</strong><span>{m.time}</span>{m.label && <span className="example-tag">{m.label}</span>}</div>{renderBubbleContent(m)}{renderMessageExtras(m)}{m.routes?.length ? <div className="route-card"><div className="route-card-head"><span>路由预览 · {m.routes.length} 个目标 Bot</span><button type="button" className="route-toggle" onClick={() => setExpandedRouteMsgId(id => id === m.id ? null : m.id)}>{expandedRouteMsgId === m.id ? '收起带入内容' : '查看带入内容'}</button></div><div className="route-list">{m.routes.map(route => <div className="route-item" key={route.botId}><span className="route-target"><strong>@{route.name}</strong><small>{engineNames[route.engine]} · {route.model} · 带入 {route.contextItems?.length ?? 0} 条前情{route.artifacts?.length ? ` + ${route.artifacts.length} 个产物引用` : ''}（{contextScopeLabels[route.scope ?? 'sinceLast']}）</small></span><button type="button" className="route-handoff-btn" onClick={() => openHandoffTab(route, m)}>私聊标签接续 <ArrowRight size={12}/></button></div>)}</div>{expandedRouteMsgId === m.id && <div className="route-context-box">{m.routes.map(route => <div className="route-context-group" key={route.botId}><div className="route-context-title">注入给 @{route.name} 的交接信封（{route.contextItems?.length ?? 0} 条前情{route.artifacts?.length ? ` · ${route.artifacts.length} 个产物` : ''}）</div>{route.artifacts && route.artifacts.length > 0 && <div className="handoff-artifacts">{route.artifacts.map(art => <div className="handoff-artifact-chip" key={art.id}>{art.kind === 'commit' || art.kind === 'worktree' ? <GitCommitHorizontal size={12}/> : <FileText size={12}/>}<strong>{art.title}</strong><code>{art.ref}</code><span>{art.access === 'read-only' ? '只读' : '拉分支'}</span></div>)}</div>}{route.contextItems?.length ? route.contextItems.map((item, idx) => <div className="handoff-item" key={idx}><strong>{item.senderName}</strong><small>{item.time}</small><span>{item.text}</span></div>) : <div className="route-context-empty">暂无历史群消息，仅发送当前指令。</div>}</div>)}</div>}</div> : null}</div></div>)}{!visible.length && <div className="empty-chat"><MessageCircle size={24}/><p>开始这段对话</p></div>}<div ref={bottom}/></div></div><div className="composer-area">{activeGroupStreams.length > 0 && <div className="group-stream-bar">{activeGroupStreams.map(([key, info]) => <span className="group-stream-pill" key={key}><span>{people[info.botId]?.name ?? 'Bot'} 正在回复…</span><button type="button" onClick={() => stopStream(key)} title="中止该 Bot 输出"><Square size={10}/> 停止</button></span>)}</div>}<div className="composer">{currentPinned.length > 0 && <div className="pinned-artifacts-bar"><span className="pinned-label"><Paperclip size={11}/> 将随本次 @ 交接的产物：</span>{currentPinned.map(art => <span className="pinned-chip" key={art.id}><strong>{art.title}</strong><button type="button" aria-label={`移除产物 ${art.title}`} onClick={() => unpinArtifact(selected, art.id)}><X size={11}/></button></span>)}</div>}<textarea ref={input} aria-label="输入消息" rows={2} value={groupDraftText} onChange={e => onGroupDraft(e.target.value)} onKeyDown={e => { if (mentionOpen && mentionCandidates.length > 0) { if (e.key === 'ArrowDown') { e.preventDefault(); setMentionIndex(i => (i + 1) % mentionCandidates.length); return } if (e.key === 'ArrowUp') { e.preventDefault(); setMentionIndex(i => (i - 1 + mentionCandidates.length) % mentionCandidates.length); return } if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); appendMention(mentionCandidates[Math.min(mentionIndex, mentionCandidates.length - 1)]); return } } if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() } else if (e.key === 'Escape') setMentionOpen(false) }} placeholder="发送消息到群聊，输入 @ 提及 bot（支持 ↑↓ Enter 选择）..."/>{mentionOpen && mentionCandidates.length > 0 && <div className="mention-menu"><div className="mention-title">提及成员</div>{mentionCandidates.map((id, idx) => <button key={id} className={idx === Math.min(mentionIndex, mentionCandidates.length - 1) ? 'mention-active' : ''} onMouseEnter={() => setMentionIndex(idx)} onClick={() => appendMention(id)}><Avatar id={id} size="small"/><span>{people[id].name}</span><span className="mention-role">{people[id]?.role}</span></button>)}</div>}{draftMentionedBots.length > 0 && <div className="composer-context-bar"><span className="context-bar-label">将带入群聊上下文给 {draftMentionedBots.map(id => `@${people[id].name}`).join('、')}</span><div className="context-scope-pills" role="group" aria-label="上下文带入范围">{(['sinceLast', 'recent6', 'all'] as ContextScope[]).map(scope => <button key={scope} type="button" className={contextScope === scope ? 'scope-active' : ''} onClick={() => setContextScope(scope)}>{contextScopeLabels[scope]}</button>)}</div></div>}<div className="composer-bottom"><span className="composer-hint">Enter 发送 · Shift + Enter 换行</span><div className="composer-actions"><button className="send-btn" onClick={() => send()} disabled={!groupDraftText.trim()} title="发送消息"><Send size={17}/><span>发送</span></button></div></div></div></div></>
      })()}</div></> : <div className="empty-chat"><MessageCircle size={28}/><p>当前主机下暂无会话，点击左上角 + 新建群聊或创建 Bot。</p></div>}
    </main>
    {conversation?.kind === 'group' && showMembers && (() => {
      const groupArtifacts = visible.flatMap(m => m.artifacts ?? [])
      return <aside className="details group-details">
        <div className="details-header"><span>群详情</span><button className="icon-btn" title="关闭详情" onClick={() => setShowMembers(false)}><X size={17}/></button></div>
        <div className="details-scroll">
          <div className="group-identity">
            <GroupAvatar group={conversation}/>
            <div className="group-identity-meta">
              <strong>{conversation.name}</strong>
              <span>{conversation.subtitle}</span>
            </div>
            <button type="button" className="group-edit-pill" onClick={openGroupSettings}>管理</button>
          </div>
          <div className="detail-group">
            <div className="detail-label"><span>协作成员 · {conversation.members.length}</span><FeatureInfoButton topic="groupRouting" onOpen={openFeatureInfo}/></div>
            <div className="group-member-feed">
              {conversation.members.map(id => {
                const p = people[id]
                const isMe = id === 'me'
                const isStreaming = !isMe && !!runningStreams[`${conversation.id}:${id}`]
                const content = <>
                  <Avatar id={id} size="small"/>
                  <div className="group-member-info">
                    <strong>{p?.name ?? (isMe ? '我' : '已移除')}</strong>
                    <small>{isMe ? (activeHost.kind === 'remote' ? activeHost.address : '本地主机') : `${p?.role ?? ''} · ${engineNames[p?.engine ?? 'pi']}`}</small>
                  </div>
                  {isMe ? <span className="member-tag-host">主机</span> : <span className={`member-state-pill ${isStreaming ? 'streaming' : p?.online ? 'online' : 'offline'}`}><span className={isStreaming ? 'status-indicator streaming' : p?.online ? 'status-indicator online' : 'status-indicator'}/>{isStreaming ? '生成中' : p?.online ? '就绪' : '离线'}</span>}
                </>
                return isMe
                  ? <div className="group-member-card is-self" key={id}>{content}</div>
                  : <button type="button" className="group-member-card" key={id} title={`进入 ${p?.name ?? 'Bot'} 私聊`} onClick={() => startDirect(id)}>{content}</button>
              })}
            </div>
          </div>
          <div className="detail-group">
            <div className="detail-label"><span>群产物 · {groupArtifacts.length}</span></div>
            {groupArtifacts.length > 0 ? <div className="group-artifact-feed">{groupArtifacts.map(art => {
              const isPinned = (pinnedArtifacts[conversation.id] ?? []).some(a => a.id === art.id)
              return <button type="button" className={`group-artifact-row ${isPinned ? 'pinned' : ''}`} key={art.id} title="点击附加到输入框以引用交接" onClick={() => isPinned ? unpinArtifact(conversation.id, art.id) : pinArtifactForHandoff(conversation.id, art)}>
                <span className={`artifact-icon kind-${art.kind}`}>{art.kind === 'commit' || art.kind === 'worktree' ? <GitCommitHorizontal size={13}/> : <FileText size={13}/>}</span>
                <span className="group-artifact-meta"><strong>{art.title}</strong><small>{art.ref}</small></span>
                <Paperclip size={12} className="group-artifact-pin"/>
              </button>
            })}</div> : <p className="detail-empty-hint">Bot 产出的文档或 Git commit 将汇总于此，便于一键引用交接。</p>}
          </div>
        </div>
        <div className="details-bottom"><div className="privacy-icon">{activeHost.kind === 'remote' ? <Server size={15}/> : <LockKeyhole size={15}/>}</div><span>当前主机 · {activeHost.name}<br/><small>{activeHost.address ?? '本地主机'}</small></span></div>
      </aside>
    })()}
    {conversation?.kind === 'direct' && showMembers && people[conversation.members[1]] && <aside className="details bot-details"><div className="details-header"><span>Bot 详情</span><button className="icon-btn" title="关闭详情" onClick={() => setShowMembers(false)}><X size={17}/></button></div><div className="bot-identity"><Avatar id={activeBot}/><div><strong>{people[activeBot].name} <span className={`scope-pill ${(people[activeBot].scope ?? 'global') === 'global' ? 'is-global' : 'is-project'}`}>{(people[activeBot].scope ?? 'global') === 'global' ? '全局' : '专属'}</span></strong><span>{people[activeBot].role}</span></div></div><div className="bot-detail-tabs" role="tablist" aria-label="Bot 详情视图"><button role="tab" aria-selected={botDetailTab === 'info'} className={botDetailTab === 'info' ? 'tab-active' : ''} onClick={() => setBotDetailTab('info')}>资料</button><button role="tab" aria-selected={botDetailTab === 'appearance'} className={botDetailTab === 'appearance' ? 'tab-active' : ''} onClick={() => setBotDetailTab('appearance')}>外观</button></div><div className="settings-content">{botDetailTab === 'appearance' && <section className="settings-appearance">
        <div className="field-label">头像</div><div className="logo-picker"><Avatar id={activeBot}/><label className="button-secondary upload-button"><Upload size={15}/> 上传图片<input type="file" accept="image/png,image/jpeg,image/webp" onChange={e => { readLogo(e.target.files?.[0], logo => setPeople(ps => ({ ...ps, [activeBot]: { ...ps[activeBot], logo } }))); e.target.value = '' }}/></label>{people[activeBot].logo && <button className="text-button" onClick={() => setAvatar(activeBot, people[activeBot].avatarSeed ?? activeBot)}>移除图片</button>}</div>
        <AvatarChoices selected={people[activeBot].logo ? undefined : people[activeBot].avatarSeed ?? activeBot} onSelect={seed => setAvatar(activeBot, seed)}/>{logoError && <p className="logo-error">{logoError}</p>}
        <div className="field-label">配饰</div><div className="accessory-list">{accessories.map(item => <button key={item.id} type="button" title={item.label} aria-label={item.label} aria-pressed={(people[activeBot].accessory ?? 'none') === item.id} className={'accessory-option ' + (item.id === (people[activeBot].accessory ?? 'none') ? 'chosen-accessory' : '')} onClick={() => setPeople(ps => ({ ...ps, [activeBot]: { ...ps[activeBot], accessory: item.id } }))}>{item.icon ? <item.icon size={19} strokeWidth={2.2}/> : <X size={16}/>}</button>)}</div>
      </section>}{botDetailTab === 'info' && <section className="settings-info"><div className="bot-fields"><label className="field-label" htmlFor="bot-edit-name">名称<input id="bot-edit-name" className="field-input" value={people[activeBot].name} onChange={e => updateBot('name', e.target.value)}/></label><label className="field-label" htmlFor="bot-edit-role">职责<input id="bot-edit-role" className="field-input" value={people[activeBot].role} onChange={e => updateBot('role', e.target.value)}/></label></div><div className="bot-scope-banner">{(people[activeBot].scope ?? 'global') === 'global' ? <><Globe size={14}/><span><strong>跨项目全局 Bot</strong> · 已加入 {projects.filter(p => p.kind === 'project' && p.botIds.includes(activeBot)).length} 个项目，Skills 与个人记忆跨项目复用，代码目录与聊天记录按项目隔离。</span></> : <><FolderGit2 size={14}/><span><strong>项目专属 Bot</strong> · 归属「{projects.find(p => p.id === people[activeBot].ownerProjectId)?.name ?? activeProject?.name}」，默认在项目根目录下工作。</span></>}</div><div className="feature-field-title"><span>运行配置</span><FeatureInfoButton topic="adapter" onOpen={openFeatureInfo}/></div><ModelFields key={activeBot} prefix="bot" engine={people[activeBot].engine ?? 'pi'} model={people[activeBot].model ?? ''} onEngine={engine => setPeople(ps => ({ ...ps, [activeBot]: { ...ps[activeBot], engine, model: '' } }))} onModel={model => setPeople(ps => ({ ...ps, [activeBot]: { ...ps[activeBot], model } }))}/>
        <div className="feature-field-title"><span>角色与双层记忆</span><FeatureInfoButton topic="memory" onOpen={openFeatureInfo}/></div>
        <MarkdownEditor id="soul" label="SOUL.md（角色设定）" value={soul[activeBot] ?? ''} onChange={value => setSoul(current => ({ ...current, [activeBot]: value }))}/>
        <MarkdownEditor id="memory" label="Bot 通用记忆（MEMORY.md）" value={memory[activeBot] ?? ''} onChange={value => setMemory(current => ({ ...current, [activeBot]: value }))}/>
        {activeProject?.kind === 'project' && <button type="button" className="project-memory-link" onClick={() => setProjectSettingsOpen(true)}><FileText size={14}/><span>查看/编辑「{activeProject.name}」项目共享记忆</span><ChevronRight size={14}/></button>}
        <div className="feature-field-title"><span>能力与权限</span><FeatureInfoButton topic="permissions" onOpen={openFeatureInfo}/></div>
        <div className="setting-rows"><div><Code2 size={17}/><span>Skills</span><small>按 Bot 隔离</small></div><div><ShieldCheck size={17}/><span>Tools 权限</span><small>默认审批</small></div></div>
      </section>}</div><div className="bot-details-footer"><button className="button-danger" onClick={deleteBot}>删除 Bot</button></div></aside>}
    <Dialog.Root open={featureInfoOpen} onOpenChange={setFeatureInfoOpen}><Dialog.Portal><Dialog.Overlay className="dialog-overlay"/><Dialog.Content className="dialog feature-info-dialog"><div className="dialog-head"><div><Dialog.Title>{featureNotes[featureTopic].title} · 开发说明</Dialog.Title><Dialog.Description>{featureNotes[featureTopic].subtitle} · 仅供原型评审，正式产品不展示</Dialog.Description></div><Dialog.Close className="icon-btn" aria-label="关闭"><X size={18}/></Dialog.Close></div><div className="feature-info-body">{featureNotes[featureTopic].sections.map(section => <section key={section.title}><h3>{section.title}</h3><p>{section.text}</p></section>)}</div><div className="dialog-actions between"><span className="feature-info-doc-hint">完整架构与接口约定见 docs/DEVELOPMENT.md</span><Dialog.Close asChild><button className="button-primary">关闭</button></Dialog.Close></div></Dialog.Content></Dialog.Portal></Dialog.Root>
    <Dialog.Root open={createOpen} onOpenChange={setCreateOpen}><Dialog.Portal><Dialog.Overlay className="dialog-overlay"/><Dialog.Content className="dialog"><div className="dialog-head"><div><Dialog.Title>新建群聊</Dialog.Title><Dialog.Description>选择参与讨论的 bot。示例角色可编辑，也可以创建自己的 bot。</Dialog.Description></div><Dialog.Close className="icon-btn"><X size={18}/></Dialog.Close></div><label className="field-label" htmlFor="group-name">群名称</label><input id="group-name" className="field-input" value={newName} placeholder="例如：新产品项目群" onChange={e => setNewName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') createGroup() }}/><div className="field-label choose-label">群 Logo</div><div className="logo-picker"><GroupAvatar group={{ id: '', name: newName, kind: 'group', subtitle: '', members: [], logo: newGroupLogo }}/><label className="button-secondary upload-button"><Upload size={15}/> 上传图片<input type="file" accept="image/png,image/jpeg,image/webp" onChange={e => { readLogo(e.target.files?.[0], setNewGroupLogo); e.target.value = '' }}/></label>{newGroupLogo && <button className="text-button" onClick={() => setNewGroupLogo('')}>移除</button>}</div>{logoError && <p className="logo-error">{logoError}</p>}<div className="field-label choose-label">选择 bot <span>{newMembers.length} 已选择</span></div><div className="choose-members">{Object.values(people).filter(p => p.id !== 'me').map(p => <button key={p.id} className={`choose-member ${newMembers.includes(p.id) ? 'chosen' : ''}`} onClick={() => setNewMembers(ms => ms.includes(p.id) ? ms.filter(id => id !== p.id) : [...ms, p.id])}><Avatar id={p.id}/><span><strong>{p.name}</strong><small>{p.role}</small></span><span className="check-square">{newMembers.includes(p.id) && <Check size={14}/>}</span></button>)}</div><div className="dialog-actions"><Dialog.Close asChild><button className="button-secondary">取消</button></Dialog.Close><button className="button-primary" disabled={!newName.trim() || !newMembers.length} onClick={createGroup}>创建群聊 <ArrowRight size={16}/></button></div></Dialog.Content></Dialog.Portal></Dialog.Root>
    <Dialog.Root open={groupSettingsOpen} onOpenChange={setGroupSettingsOpen}><Dialog.Portal><Dialog.Overlay className="dialog-overlay"/><Dialog.Content className="dialog group-settings-dialog"><div className="dialog-head group-settings-head"><div><Dialog.Title>管理群聊</Dialog.Title><Dialog.Description>编辑群信息与参与协作的 Bot 成员</Dialog.Description></div><Dialog.Close className="icon-btn" aria-label="关闭"><X size={18}/></Dialog.Close></div>{groupDraft && conversation && <><div className="group-settings-identity"><button className="group-logo-edit" type="button" title="更换群 Logo" aria-label="更换群 Logo" onClick={() => groupLogoInput.current?.click()}><GroupAvatar group={{ ...conversation, logo: groupDraft.logo }}/><span className="group-logo-edit-icon"><Upload size={12}/></span></button><div className="group-settings-name-col"><label className="field-label" htmlFor="group-edit-name">群名称</label><input id="group-edit-name" className="field-input" aria-label="群名称" value={groupDraft.name} maxLength={40} onChange={e => setGroupDraft(d => d ? { ...d, name: e.target.value } : d)}/><div className="group-logo-options"><button type="button" className="text-button" onClick={() => groupLogoInput.current?.click()}>更换 Logo</button>{groupDraft.logo && <button type="button" className="text-button" onClick={() => setGroupDraft(d => d ? { ...d, logo: '' } : d)}>移除</button>}</div></div></div>{logoError && <p className="logo-error group-settings-err">{logoError}</p>}<div className="group-settings-main"><div className="group-settings-label"><strong>协作成员</strong><span>已加入 {groupDraft.members.length - 1} 个 Bot</span></div><div className="group-member-list"><div className="group-member-row is-host"><Avatar id="me" size="small"/><span><strong>{people.me.name}</strong><small>当前主机 · {activeHost.name}</small></span><span className="member-tag-host">主机</span></div>{Object.values(people).filter(p => p.id !== 'me').map(p => { const inGroup = groupDraft.members.includes(p.id); return <div className={'group-member-row ' + (inGroup ? 'member-selected' : 'member-unselected')} key={p.id}><Avatar id={p.id} size="small"/><span><strong>{p.name}</strong><small>{p.role}</small></span><button type="button" className={`member-action-btn ${inGroup ? 'is-remove' : 'is-add'}`} onClick={() => toggleGroupMember(p.id)} aria-label={`${inGroup ? '移除' : '加入'} ${p.name}`}>{inGroup ? '移除' : <><Plus size={12}/>加入</>}</button></div> })}</div></div><div className="group-settings-footer group-settings-footer-between"><button type="button" className="button-danger" onClick={deleteGroup}>解散群聊</button><div className="group-settings-footer-actions"><Dialog.Close asChild><button className="button-secondary">取消</button></Dialog.Close><button className="button-primary" disabled={!groupDraft.name.trim() || groupDraft.members.length < 2} onClick={saveGroupSettings}>保存</button></div></div></>}</Dialog.Content></Dialog.Portal></Dialog.Root>
    <PiRelayPrototype hosts={hosts.map(h => ({ id: h.id, name: h.name, kind: h.kind, status: h.status }))} activeHostId={activeHost.id} open={relayOpen} onOpenChange={setRelayOpen}/>
    <Dialog.Root open={profileOpen} onOpenChange={open => { setProfileOpen(open); if (open) { setDataDirDraft(dataDir); setStorageNotice('') } }}><Dialog.Portal><Dialog.Overlay className="dialog-overlay"/><Dialog.Content className="dialog host-dialog"><div className="dialog-head"><div><Dialog.Title className="dialog-title-inline">主机、身份与存储 <FeatureInfoButton topic="host" onOpen={openFeatureInfo}/></Dialog.Title><Dialog.Description>每台主机拥有 1:1 对应的显示资料与独立 SQLite，并支持自定义桌面端数据存储目录。</Dialog.Description></div><Dialog.Close className="icon-btn" aria-label="关闭"><X size={18}/></Dialog.Close></div><div className="bot-detail-tabs host-tabs" role="tablist" aria-label="主机、身份与存储"><button role="tab" aria-selected={profileTab === 'hosts'} className={profileTab === 'hosts' ? 'tab-active' : ''} onClick={() => setProfileTab('hosts')}>主机管理</button><button role="tab" aria-selected={profileTab === 'identity'} className={profileTab === 'identity' ? 'tab-active' : ''} onClick={() => setProfileTab('identity')}>当前主机资料</button><button role="tab" aria-selected={profileTab === 'storage'} className={profileTab === 'storage' ? 'tab-active' : ''} onClick={() => setProfileTab('storage')}>存储目录</button></div>{profileTab === 'hosts' ? <div className="host-panel"><div className="host-list">{hosts.map(h => <div key={h.id} className={`host-card ${h.id === activeHost.id ? 'host-card-active' : ''}`} onClick={() => switchHost(h.id)}><HostAvatar host={h} size="small"/><div className="host-card-body"><div className="host-card-top"><strong>{h.name}</strong><span className={`host-kind-tag ${h.kind}`}>{h.kind === 'remote' ? '远程 SSH' : '本机'}</span><span className={`host-status-pill ${h.status}`}>{h.status === 'connected' ? '已连接' : h.status === 'connecting' ? '连接中…' : '未连接'}</span>{h.id === activeHost.id && <span className="host-active-pill">当前</span>}</div><small>{h.address ?? '本地主机'} · 显示为「{h.profileName ?? h.name}」</small><small className="host-db-path">{hostSqlitePath(h.id, dataDir)}</small></div>{h.kind === 'remote' && <div className="host-card-actions"><button type="button" className={`host-conn-btn ${h.status === 'connected' ? 'connected' : ''}`} disabled={h.status === 'connecting'} title={h.status === 'connected' ? '断开 SSH 连接' : '连接 SSH 主机'} onClick={e => { e.stopPropagation(); toggleHostConnection(h.id) }}><Plug size={12}/>{h.status === 'connected' ? '断开' : h.status === 'connecting' ? '连接中' : '连接'}</button><button type="button" className="icon-btn" title="编辑连接配置" aria-label={`编辑 ${h.name}`} onClick={e => { e.stopPropagation(); openEditHostModal(h) }}><Pencil size={13}/></button><button type="button" className="icon-btn host-del-btn" title="移除主机及对应库" aria-label={`移除 ${h.name}`} onClick={e => { e.stopPropagation(); removeHost(h.id) }}><Trash2 size={14}/></button></div>}</div>)}</div><button type="button" className="button-secondary host-new-trigger" onClick={openConnectModal}><Plus size={15}/> 新建连接</button></div> : profileTab === 'identity' ? <div className="identity-panel"><div className="identity-host-banner">{activeHost.kind === 'remote' ? <Server size={14}/> : <Laptop size={14}/>}<span>当前绑定主机：<strong>{activeHost.name}</strong>（{activeHost.address ?? '本地主机'}）</span></div><div className="logo-picker"><Avatar id="me"/><label className="button-secondary upload-button"><Upload size={15}/> 上传头像<input type="file" accept="image/png,image/jpeg,image/webp" onChange={e => { readLogo(e.target.files?.[0], logo => updateActiveHostProfile({ profileLogo: logo })); e.target.value = '' }}/></label>{activeHost.profileLogo && <button className="text-button" onClick={() => updateActiveHostProfile({ profileLogo: '', profileAvatarSeed: activeHost.profileAvatarSeed ?? '' })}>移除图片</button>}</div><AvatarChoices allowInitials selected={activeHost.profileLogo ? undefined : activeHost.profileAvatarSeed} onSelect={seed => updateActiveHostProfile({ profileAvatarSeed: seed, profileLogo: '' })}/>{logoError && <p className="logo-error">{logoError}</p>}<label className="field-label choose-label" htmlFor="profile-name">显示名称（仅当前主机）</label><input className="field-input" id="profile-name" value={activeHost.profileName ?? activeHost.name} maxLength={24} onChange={e => updateActiveHostProfile({ profileName: e.target.value, profileInitials: Array.from(e.target.value)[0] ?? '主' })}/></div> : <div className="storage-panel"><div className="identity-host-banner"><HardDrive size={14}/><span>用于统一存放各主机 SQLite、聊天记录、<code>SOUL.md</code>/<code>MEMORY.md</code> 与会话缓存，可改至非系统盘（如 <code>D:\BotChatData</code>）避免 C 盘空间耗尽。</span></div><label className="field-label" htmlFor="desktop-data-dir">桌面端数据工作目录（Data Dir）</label><div className="storage-dir-row"><input id="desktop-data-dir" className="field-input mono-input" placeholder="例如：D:\BotChatData 或 /data/bot-chat" value={dataDirDraft} onChange={e => { setDataDirDraft(e.target.value); setStorageNotice('') }}/><button type="button" className="button-secondary" title="正式桌面版将打开系统文件夹选择器" onClick={() => { const sample = dataDirDraft.startsWith('D:') ? '/data/bot-chat' : 'D:\\BotChatData'; setDataDirDraft(sample); setStorageNotice('原型演示：已填入示例非系统盘路径，正式桌面版将调用系统目录选择器。') }}><FolderOpen size={14}/> 选择目录</button></div><div className="storage-migrate-opts" role="radiogroup" aria-label="目录切换策略"><label><input type="radio" name="migrate-mode" checked={migrateMode === 'move'} onChange={() => setMigrateMode('move')}/><span><strong>迁移已有数据并切换</strong><small>安全关闭 SQLite 后复制现有库与 Markdown 到新目录</small></span></label><label><input type="radio" name="migrate-mode" checked={migrateMode === 'switch'} onChange={() => setMigrateMode('switch')}/><span><strong>仅切换目录路径</strong><small>保留旧目录文件，从新目录加载或初始化空库</small></span></label></div><div className="storage-dir-actions"><button type="button" className="text-button" onClick={resetDataDir}>恢复默认目录</button><button type="button" className="button-secondary" disabled={!dataDirDraft.trim() || dataDirDraft.trim() === dataDir} onClick={applyDataDir}>应用目录变更</button></div>{storageNotice && <div className="storage-notice">{storageNotice}</div>}<div className="storage-tree"><div className="storage-tree-title">当前目录落盘结构预览</div><pre>{`${dataDir.replace(/[\\/]+$/, '')}/\n├── hosts.json                     # 主机注册表与显示资料\n├── logs/                          # 桌面端运行与 Adapter 日志\n└── hosts/\n    └── ${activeHost.id}/\n        ├── bot-chat.sqlite        # 聊天记录、Bot、群聊、标签布局\n        └── bots/<botId>/\n            ├── SOUL.md            # 角色设定\n            ├── MEMORY.md          # 长期记忆\n            └── sessions/          # 会话恢复与附件缓存`}</pre></div></div>}<div className="dialog-actions"><Dialog.Close asChild><button className="button-primary">完成 <Check size={16}/></button></Dialog.Close></div></Dialog.Content></Dialog.Portal></Dialog.Root>
    <Dialog.Root open={connectOpen} onOpenChange={setConnectOpen}><Dialog.Portal><Dialog.Overlay className="dialog-overlay"/><Dialog.Content className="dialog connect-dialog"><div className="dialog-head connect-head"><div><Dialog.Title className="dialog-title-inline">{editingHostId ? '编辑连接' : '新建连接'} <FeatureInfoButton topic="host" onOpen={openFeatureInfo}/></Dialog.Title><Dialog.Description className="connect-preview">{connPreview}</Dialog.Description></div><Dialog.Close className="icon-btn" aria-label="关闭"><X size={18}/></Dialog.Close></div>
      <div className="connect-form"><div className="connect-row-host"><div><label className="field-label" htmlFor="conn-host">主机</label><input id="conn-host" className="field-input mono-input" placeholder="192.168.1.10 或 hostname" value={connHost} onChange={e => setConnHost(e.target.value)}/></div><div><label className="field-label" htmlFor="conn-port">端口</label><input id="conn-port" className="field-input mono-input" placeholder="22" value={connPort} onChange={e => setConnPort(e.target.value)}/></div></div><div><label className="field-label" htmlFor="conn-user">用户名</label><input id="conn-user" className="field-input mono-input" placeholder="root" value={connUser} onChange={e => setConnUser(e.target.value)}/></div><div className="auth-block"><div className="auth-row"><span className="field-label">认证方式</span><div className="auth-switch" role="group" aria-label="认证方式"><button type="button" className={connAuth === 'password' ? 'auth-active' : ''} onClick={() => setConnAuth('password')}>密码</button><button type="button" className={connAuth === 'key' ? 'auth-active' : ''} onClick={() => setConnAuth('key')}>私钥</button></div></div>{connAuth === 'password' ? <div className="password-wrap"><input aria-label="密码" type={showConnPassword ? 'text' : 'password'} className="field-input mono-input" placeholder={editingHostId ? '留空则保留原密码' : '输入登录密码'} value={connPassword} onChange={e => setConnPassword(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') addConnection() }}/><button type="button" className="password-eye" aria-label={showConnPassword ? '隐藏密码' : '显示密码'} onClick={() => setShowConnPassword(v => !v)}>{showConnPassword ? <EyeOff size={16}/> : <Eye size={16}/>}</button></div> : <div className="key-auth-fields"><input aria-label="私钥路径" className="field-input mono-input" placeholder="~/.ssh/id_ed25519" value={connKeyPath} onChange={e => setConnKeyPath(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') addConnection() }}/><div className="password-wrap"><input aria-label="私钥口令（可选）" type={showConnPassphrase ? 'text' : 'password'} className="field-input mono-input" placeholder="私钥口令 Passphrase（可选）" value={connPassphrase} onChange={e => setConnPassphrase(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') addConnection() }}/><button type="button" className="password-eye" aria-label={showConnPassphrase ? '隐藏口令' : '显示口令'} onClick={() => setShowConnPassphrase(v => !v)}>{showConnPassphrase ? <EyeOff size={16}/> : <Eye size={16}/>}</button></div></div>}</div></div>
      <div className="connect-advanced"><button type="button" className="advanced-toggle" onClick={() => setConnAdvancedOpen(v => !v)}>{connAdvancedOpen ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}<span>高级选项</span></button>{connAdvancedOpen && <div className="advanced-fields"><div><label className="field-label" htmlFor="conn-alias">显示名称（可选）</label><input id="conn-alias" className="field-input" placeholder="例如：GPU 开发机（留空默认用主机地址）" value={connAlias} onChange={e => setConnAlias(e.target.value)}/></div><div className="connect-row-even"><div><label className="field-label" htmlFor="conn-jump">跳板机 ProxyJump（可选）</label><input id="conn-jump" className="field-input mono-input" placeholder="bastion@jump.internal" value={connProxyJump} onChange={e => setConnProxyJump(e.target.value)}/></div><div><label className="field-label" htmlFor="conn-keepalive">KeepAlive 间隔（秒）</label><input id="conn-keepalive" className="field-input mono-input" placeholder="30" value={connKeepAlive} onChange={e => setConnKeepAlive(e.target.value)}/></div></div></div>}</div>
      <div className="connect-footer"><Dialog.Close asChild><button type="button" className="connect-cancel">取消</button></Dialog.Close><button type="button" className="connect-submit" disabled={!canSubmitConnection} onClick={addConnection}>{editingHostId ? '保存修改' : '添加并连接'}</button></div>
    </Dialog.Content></Dialog.Portal></Dialog.Root>
    <Dialog.Root open={botOpen} onOpenChange={setBotOpen}><Dialog.Portal><Dialog.Overlay className="dialog-overlay"/><Dialog.Content className="dialog"><div className="dialog-head"><div><Dialog.Title>创建 Bot</Dialog.Title><Dialog.Description>定义自己的 bot，可设为跨项目全局角色或当前项目专属角色。</Dialog.Description></div><Dialog.Close className="icon-btn"><X size={18}/></Dialog.Close></div><label className="field-label" htmlFor="new-bot-name">名称</label><input className="field-input" id="new-bot-name" placeholder="例如：文档助手" value={newBotName} onChange={e => setNewBotName(e.target.value)}/><label className="field-label choose-label" htmlFor="new-bot-role">职责</label><input className="field-input" id="new-bot-role" placeholder="例如：维护项目文档" value={newBotRole} onChange={e => setNewBotRole(e.target.value)}/><div className="field-label choose-label">Bot 作用域</div><div className="scope-selector"><button type="button" className={newBotScope === 'global' || activeProject?.kind === 'general' ? 'scope-opt active' : 'scope-opt'} onClick={() => setNewBotScope('global')}><Globe size={14}/><span><strong>跨项目全局 Bot</strong><small>可被多个项目引入，复用 SOUL 与 Skills</small></span></button>{activeProject?.kind === 'project' && <button type="button" className={newBotScope === 'project' ? 'scope-opt active' : 'scope-opt'} onClick={() => setNewBotScope('project')}><FolderGit2 size={14}/><span><strong>仅「{activeProject.name}」专属</strong><small>只出现在当前项目团队中</small></span></button>}</div><div className="feature-field-title choose-label"><span>运行配置</span><FeatureInfoButton topic="adapter" onOpen={openFeatureInfo}/></div><ModelFields prefix="new-bot" engine={newBotEngine} model={newBotModel} onEngine={engine => { setNewBotEngine(engine); setNewBotModel('') }} onModel={setNewBotModel}/><div className="field-label choose-label">基础头像与配件</div><div className="logo-picker"><span className="avatar-shell">{newBotLogo ? <img className="avatar-image" src={newBotLogo} alt=""/> : <GeneratedAvatar preset={newBotSeed}/>}{(() => { const Badge = accessories.find(a => a.id === newBotAccessory)?.icon; return Badge ? <span className={`avatar-badge accessory-badge accessory-${newBotAccessory}`}><Badge size={13} strokeWidth={2.4}/></span> : null })()}</span><label className="button-secondary upload-button"><Upload size={15}/> 上传图片<input type="file" accept="image/png,image/jpeg,image/webp" onChange={e => { readLogo(e.target.files?.[0], setNewBotLogo); e.target.value = '' }}/></label>{newBotLogo && <button className="text-button" onClick={() => setNewBotLogo('')}>使用生成头像</button>}</div><AvatarChoices selected={newBotLogo ? undefined : newBotSeed} onSelect={seed => { setNewBotSeed(seed); setNewBotLogo('') }}/>{logoError && <p className="logo-error">{logoError}</p>}<div className="accessory-list">{accessories.map(a => <button key={a.id} title={a.label} aria-label={a.label} aria-pressed={newBotAccessory === a.id} className={`accessory-option accessory-${a.id} ${newBotAccessory === a.id ? 'chosen-accessory' : ''}`} onClick={() => setNewBotAccessory(a.id)}>{a.icon ? <a.icon size={19} strokeWidth={2.2}/> : <X size={16}/>}</button>)}</div><div className="dialog-actions"><Dialog.Close asChild><button className="button-secondary">取消</button></Dialog.Close><button className="button-primary" disabled={!newBotName.trim() || Object.values(people).some(p => p.name === newBotName.trim())} onClick={createBot}>创建并私聊 <ArrowRight size={16}/></button></div></Dialog.Content></Dialog.Portal></Dialog.Root>
    <Dialog.Root open={newProjectOpen} onOpenChange={setNewProjectOpen}><Dialog.Portal><Dialog.Overlay className="dialog-overlay"/><Dialog.Content className="dialog"><div className="dialog-head"><div><Dialog.Title>新建项目空间</Dialog.Title><Dialog.Description>项目作为第一层级，绑定代码根目录并按需引入主机中的跨项目 Bot。</Dialog.Description></div><Dialog.Close className="icon-btn"><X size={18}/></Dialog.Close></div><label className="field-label" htmlFor="new-proj-name">项目名称</label><input id="new-proj-name" className="field-input" placeholder="例如：支付网关服务" value={newProjName} onChange={e => setNewProjName(e.target.value)}/><label className="field-label choose-label" htmlFor="new-proj-path">项目代码根目录（rootPath）</label><input id="new-proj-path" className="field-input mono-input" placeholder="例如：~/projects/payment-gateway" value={newProjPath} onChange={e => setNewProjPath(e.target.value)}/><div className="field-label choose-label">引入跨项目全局 Bot <span>{newProjBotIds.length} 已选</span></div><div className="choose-members">{globalBots.map(b => <button key={b.id} type="button" className={`choose-member ${newProjBotIds.includes(b.id) ? 'chosen' : ''}`} onClick={() => setNewProjBotIds(ids => ids.includes(b.id) ? ids.filter(x => x !== b.id) : [...ids, b.id])}><Avatar id={b.id}/><span><strong>{b.name}</strong><small>{b.role} · 跨项目复用</small></span><span className="check-square">{newProjBotIds.includes(b.id) && <Check size={14}/>}</span></button>)}</div><div className="dialog-actions"><Dialog.Close asChild><button className="button-secondary">取消</button></Dialog.Close><button className="button-primary" disabled={!newProjName.trim()} onClick={createProject}>创建项目 <ArrowRight size={16}/></button></div></Dialog.Content></Dialog.Portal></Dialog.Root>
    <Dialog.Root open={projectSettingsOpen} onOpenChange={setProjectSettingsOpen}><Dialog.Portal><Dialog.Overlay className="dialog-overlay"/><Dialog.Content className="dialog project-settings-dialog"><div className="dialog-head"><div><Dialog.Title>{activeProject?.name} · 项目设置</Dialog.Title><Dialog.Description>管理项目根目录、引入跨项目全局 Bot 及项目级共享记忆（与 Bot 个人记忆隔离）。</Dialog.Description></div><Dialog.Close className="icon-btn"><X size={18}/></Dialog.Close></div>{activeProject && activeProject.kind === 'project' && <><div className="bot-fields"><label className="field-label" htmlFor="edit-proj-name">项目名称<input id="edit-proj-name" className="field-input" value={activeProject.name} onChange={e => updateActiveProject({ name: e.target.value })}/></label><label className="field-label" htmlFor="edit-proj-path">代码根目录<input id="edit-proj-path" className="field-input mono-input" placeholder="~/projects/app" value={activeProject.rootPath ?? ''} onChange={e => updateActiveProject({ rootPath: e.target.value })}/></label></div><div className="group-settings-main"><div className="group-settings-label"><strong>引入跨项目全局 Bot</strong><span>复用其 SOUL、模型与 Skills</span></div><div className="group-member-list">{globalBots.map(b => { const inProj = activeProject.botIds.includes(b.id); return <div className={`group-member-row ${inProj ? 'member-selected' : 'member-unselected'}`} key={b.id}><Avatar id={b.id} size="small"/><span><strong>{b.name} <span className="scope-pill is-global">全局</span></strong><small>{b.role}</small></span><button type="button" className={`member-action-btn ${inProj ? 'is-remove' : 'is-add'}`} onClick={() => toggleBotInProject(activeProject.id, b.id)}>{inProj ? '移出项目' : <><Plus size={12}/>引入</>}</button></div> })}</div></div><MarkdownEditor id="project-memory" label="项目共享记忆（projects/<id>/MEMORY.md）" value={activeProject.memory} onChange={value => updateActiveProject({ memory: value })}/><div className="dialog-actions"><Dialog.Close asChild><button className="button-primary">完成 <Check size={16}/></button></Dialog.Close></div></>}</Dialog.Content></Dialog.Portal></Dialog.Root>
    <Dialog.Root open={directOpen} onOpenChange={setDirectOpen}><Dialog.Portal><Dialog.Overlay className="dialog-overlay"/><Dialog.Content className="dialog"><div className="dialog-head"><div><Dialog.Title>发起私聊</Dialog.Title><Dialog.Description>选择一个 bot 开始对话。</Dialog.Description></div><Dialog.Close className="icon-btn"><X size={18}/></Dialog.Close></div><div className="direct-list">{Object.values(people).filter(p => p.id !== 'me').map(p => <button key={p.id} onClick={() => startDirect(p.id)}><Avatar id={p.id}/><span><strong>{p.name}</strong><small>{p.role}</small></span><ArrowRight size={16}/></button>)}{Object.keys(people).length === 1 && <p>还没有 bot，先创建一个吧。</p>}</div><div className="dialog-actions"><button className="button-secondary" onClick={() => { setDirectOpen(false); setBotOpen(true) }}><Plus size={16}/> 创建 Bot</button></div></Dialog.Content></Dialog.Portal></Dialog.Root>

  </div></PeopleContext.Provider>
}
function ConversationItem({ c, active, last, botScope, onClick }: { c: Conversation; active: boolean; last?: Message; botScope?: BotScope; onClick: () => void }) { return <button className={`conversation-item ${active ? 'selected' : ''}`} onClick={onClick}><span className="item-avatar">{c.kind === 'group' ? <GroupAvatar group={c}/> : <Avatar id={c.members[1]}/>}</span><span className="item-content"><span className="item-top"><strong className="item-name-row">{c.name}{c.kind === 'direct' && botScope && <span className={`scope-pill ${botScope === 'global' ? 'is-global' : 'is-project'}`}>{botScope === 'global' ? '全局' : '专属'}</span>}</strong><small>{last?.time ?? ''}</small></span><span className="item-bottom"><span>{last ? (last.sender === 'me' ? '我: ' : '') + last.text : c.subtitle}</span>{!!c.unread && <b>{c.unread}</b>}</span></span></button> }
export default App
