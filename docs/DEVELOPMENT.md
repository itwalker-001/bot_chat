# 开发说明（Development Guide）

本文档记录 **Bot Chat** 从当前浏览器交互原型演进到 Electron 桌面端产品时的架构决策、模块契约、安全边界与实施路线。可直接对照编码落地的详细工程规范（目录结构、Preload IPC 契约、SQLite DDL、Pi RPC 协议映射与分阶段验收清单）见 [TECHNICAL_DESIGN.md](./TECHNICAL_DESIGN.md)。

> **重要约束（原型评审专用元素）**
> 原型界面中位于「运行配置」「开启终端视图」「私聊多开标签栏」「角色与记忆文件」「能力与权限」「Bot 运行状态」旁的 `FileCode2` 图标按钮及弹窗（`featureNotes`）**仅用于原型评审**，不得进入正式桌面版产品。所有实现决策统一维护在本文档中。

---

## 1. 原型现状与正式版边界

当前原型目录（`~/bot-chat/prototype`）是 Vite + React + TypeScript 实现的纯前端交互原型，用于验证多 Bot IM 的信息架构与核心交互：

| 能力域 | 当前原型实现 | 正式桌面版目标 |
| --- | --- | --- |
| 数据持久化 | 浏览器 `localStorage`（`proto-*` 键） | 本地工作空间目录（JSON / SQLite + Markdown 文件） |
| 适配器与模型 | 本地静态示例列表 + 自定义模型 ID | Electron 主进程独立 Adapter，动态探测安装、登录与可用模型 |
| Bot 私聊多开与分屏 | 参考 Orca 的统一标签栏（多开聊天/终端、双击重命名、左右分屏） | 每个标签对应独立 Session 实例，支持按需绑定 Git Worktree 隔离并行任务 |
| 群聊消息 | 仅本地渲染，显示 `@` 路由预览快照 | 真实流式对话、独立中止、状态指示与错误恢复 |
| Bot 终端 | 统一标签栏内多开终端标签，展示「未连接」占位 | `xterm.js`（渲染进程）+ `node-pty`（主进程受限 IPC，按需挂载） |
| 角色与记忆 | `SOUL.md` / `MEMORY.md` 内存草稿与预览 | 按 Bot 落盘为真实 Markdown 文件，启动/对话时注入上下文 |
| Skills / Tools 权限 | 占位项（`后续接入`） | 按 Bot 粒度的工具白名单、目录隔离与人工审批流 |

### 原型核心数据模型（参考 `src/App.tsx`）

- `Person`：本机用户（`id: 'me'`）与各 Bot 的身份、头像/配饰、适配器（`engine: 'pi' | 'claude-code' | 'codex'`）、模型（`model`）、终端开关（`terminalEnabled`）。
- `Conversation`：会话元信息（`kind: 'group' | 'direct'`、成员列表、置顶、未读数、群 Logo）。
- `DirectTab` & `BotPaneState`：单个 Bot 私聊下的统一标签列表（`kind: 'chat' | 'terminal'`）与分屏焦点状态（`activeTabId` / `splitTabId`）。
- `Message`：消息记录（私聊按 `tabId` 隔离上下文；群聊包含 `routes?: RoutePreview[]` 路由预览快照）。
- `soul` / `memory`：按 `botId` 索引的 Markdown 文本。

---

## 2. 桌面版总体架构

正式桌面版采用 Electron 三层隔离架构，渲染进程不直接接触 Node.js、文件系统或子进程：

```mermaid
flowchart LR
  subgraph Renderer["渲染进程 (React + xterm.js)"]
    UI["IM 界面 / Bot 详情"]
    TermUI["xterm.js 终端视图"]
  end

  subgraph Preload["Preload (受限白名单 Bridge)"]
    IPC["window.desktopApi"]
  end

  subgraph Main["Electron 主进程"]
    Router["会话与群聊路由调度器"]
    Adapters["Agent Adapters (Pi / Claude Code / Codex)"]
    PtyMgr["PTY 管理器 (node-pty)"]
    Store["工作空间存储 (Markdown / Session)"]
    Perm["权限检查与审批协调器"]
  end

  UI <--> IPC
  TermUI <--> IPC
  IPC <--> Router
  IPC <--> PtyMgr
  IPC <--> Store
  Router <--> Adapters
  Router <--> Perm
  Adapters <--> Perm
  Adapters <--> Store
  PtyMgr <--> Perm
```

### 安全与进程原则
- `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`。
- 渲染进程仅能通过 Preload 暴露的显式 IPC 通道发起操作，禁止透传任意 shell 命令或任意绝对路径读写。
- 所有工作目录越界检查、CLI 启动参数构造、权限审批状态机均在主进程内执行。

---

## 3. Agent Adapter 统一契约与 Pi 对接设计（参考 Orca）

> **一期落地边界**：第一期工程**仅对接 `Pi` 作为底层适配器**（通过 `pi --mode rpc` 与目标主机 `models.json`）；同时在主进程中采用 **3 层解耦架构（`ProcessTransport` + `BaseAgentAdapter` + 具体子类）** 与 `AdapterRegistry` 注册表，确保「本机 / 远程 SSH」与「Pi / Claude Code / Codex」两个维度完全正交，后续扩展新引擎无需改动前端 UI、IPC 协议或群聊路由调度层。

### 三层适配器架构

```mermaid
flowchart TB
  Router["会话与群聊路由调度器"] --> Registry["AdapterRegistry"]
  Registry --> Base["BaseAgentAdapter (抽象基类)"]
  Base --> Pi["PiAdapter (一期实现)"]
  Base --> Claude["ClaudeCodeAdapter (后续扩展)"]
  Base --> Codex["CodexAdapter (后续扩展)"]
  Base --> Transport["ProcessTransport (传输层抽象)"]
  Transport --> Local["LocalProcessTransport (child_process)"]
  Transport --> SSH["SshProcessTransport (ssh2 exec)"]
```

### 传输层与统一事件契约

```ts
export type EngineId = 'pi' | 'claude-code' | 'codex' | (string & {})

export interface AdapterCapabilities {
  streaming: boolean
  sessionResume: boolean
  terminalAttach: boolean
  customModelId: boolean
  toolApproval: boolean
}

export interface ProcessTransport {
  writeLine(line: string): void
  onLine(handler: (line: string) => void): () => void
  onStderr(handler: (chunk: string) => void): () => void
  onExit(handler: (code: number | null, signal?: string) => void): () => void
  kill(signal?: NodeJS.Signals): void
}

export type AgentEvent =
  | { type: 'session_ready'; externalSessionId: string }
  | { type: 'turn_start'; runId: string }
  | { type: 'text_delta'; runId: string; delta: string }
  | { type: 'thinking_delta'; runId: string; delta: string }
  | { type: 'tool_start'; runId: string; toolId: string; name: string; target: string }
  | { type: 'tool_end'; runId: string; toolId: string; output: string; ok: boolean }
  | { type: 'interaction_request'; requestId: string; kind: 'confirm' | 'select' | 'input'; title: string; detail?: string; options?: string[] }
  | { type: 'status_notice'; text: string }
  | { type: 'turn_end'; runId: string; aborted?: boolean }
  | { type: 'error'; runId?: string; message: string }
```

### 抽象基类 `BaseAgentAdapter`（模板方法模式）

基类统一负责 **活跃会话池管理（`Map<hostId:tabId, ManagedSession>`）、JSONL 行缓冲、请求超时、空闲回收、统一事件派发与优雅退出**；子类仅需实现引擎专属的 5 个协议钩子：

```ts
export abstract class BaseAgentAdapter {
  abstract readonly id: EngineId
  abstract getCapabilities(): AdapterCapabilities
  abstract checkHealth(host: HostRuntimeContext): Promise<{ available: boolean; reason?: string; version?: string }>
  abstract listModels(host: HostRuntimeContext): Promise<{ id: string; label: string; isDefault?: boolean }[]>

  protected sessions = new Map<string, ManagedSession>()

  async sendMessage(input: SendMessageInput, emit: (ev: AgentEvent) => void): Promise<string> { /* ensureSession -> dispatchPrompt */ }
  async abort(sessionKey: string): Promise<void> { /* dispatchAbort */ }
  async replyInteraction(sessionKey: string, reply: InteractionReply): Promise<void> { /* dispatchInteractionReply */ }
  async disposeSession(sessionKey: string): Promise<void> { /* abort -> SIGTERM -> SIGKILL */ }

  protected abstract buildSpawnSpec(input: SendMessageInput): SpawnSpec
  protected abstract dispatchPrompt(session: ManagedSession, input: SendMessageInput, runId: string): Promise<void>
  protected abstract dispatchAbort(session: ManagedSession): Promise<void>
  protected abstract dispatchInteractionReply(session: ManagedSession, reply: InteractionReply): Promise<void>
  protected abstract handleProtocolLine(session: ManagedSession, line: string, emit: (ev: AgentEvent) => void): void
}
```

### 一期 `PiAdapter` 对接要点（`pi --mode rpc`）
1. **常驻子进程 + 严格 JSONL over Stdio**：
   - 使用 `pi --mode rpc` 启动长生命周期进程（`cwd` 绑定 Bot/标签工作目录），`stdin` 发送带唯一 `id` 的 JSONL 控制命令，`stdout` 严格按 `\n` 行缓冲解析，`stderr` 单独归入诊断日志。
   - 区分 `type: "response"`（通过 `pendingRequests` 关联 `id`）与无 `id` 的异步生命周期事件。
2. **运行态控制与事件映射**：
   - 支持 `prompt`、`steer`（运行中插话纠偏）、`follow_up`（轮次结束排队）、`abort`（干净中止不杀进程）。
   - 将 `agent_start`/`turn_end`、`message_update`、`tool_execution_*`、`auto_compaction_*`/`auto_retry_*` 归一化为 `AgentEvent`。
3. **双轨模型发现与热切换**：
   - 未启动进程时直接读取目标主机 `~/.pi/agent/models.json`（支持监听变更刷新）；运行中通过 `get_available_models` 校准，切换模型时直接发送 `set_model` / `set_thinking_level` 热更新。
4. **双向审批与交互接管**：
   - 拦截 `stdout` 的 `extension_ui_request` 转为前端审批/交互卡片，用户确认后经 `stdin` 回写同 `id` 的 `extension_ui_response`。
5. **按需挂载、PATH 探测与进程清理**：
   - 仅在发消息或恢复会话时按需 spawn，SQLite `direct_tabs` 保存 `externalSessionId` 以便 `switch_session` 恢复。
   - Electron 打包环境下主动探测 login shell `PATH`（或允许自定义 `pi` 路径）；标签/窗口关闭或 SSH 断开时按 `abort` → `SIGTERM` → 超时 `SIGKILL` 彻底清理。
6. **模型隔离与单一数据源**：
   - 各 Adapter 独立管理模型发现与鉴权，**不得跨适配器借用模型列表**；创建 Bot、私聊快捷切换器与 Bot 详情页共用同一份持久化配置。

---

## 4. 群聊路由与多 Bot 有效接续方案（参考 Orca）

### 核心边界
- **群无全局模型**：群聊不提供全局适配器或模型选择器；被触发的每个 Bot 均使用自身配置的适配器与模型执行。
- **显式 `@` 触发**：群聊消息仅路由给被 `@` 提及的成员 Bot；未提及任何 Bot 时仅记录为普通人类消息，不自动触发全员回复。

### `@Bot` 时的群聊上下文带入（让 Bot 了解真实前情）
如果只把触发它的那一句 `@开发 按这个方向推进` 发给 Bot，Bot 无法了解前文讨论了什么。桌面版在主进程为每个被 `@` 的 Bot 动态打包 **结构化交接信封（Handoff Envelope）**：

```ts
export interface GroupHandoffEnvelope {
  sourceGroupId: string
  sourceGroupName: string
  targetBotId: string
  triggeredBy: { id: string; name: string; role: string }
  triggerMessage: { id: string; time: string; text: string }
  contextScope: 'sinceLast' | 'recent6' | 'all'
  compactedSummary?: string // 超长历史时的滚动压缩摘要
  deltaMessages: Array<{
    senderName: string
    senderRole: string
    time: string
    text: string
  }>
  artifacts?: Array<{
    type: 'worktree' | 'commit' | 'file' | 'doc'
    ref: string
    summary: string
    access: 'read-only' | 'branch-from'
  }>
  hopCount: number
  maxHops: number
}
```

- **默认策略：`自上次参与起（Delta）`** — 仅带入自该 Bot 上一次发言或被 `@` 之后的新增群消息（若首次参与则取近 6 条），每条消息标注 `[发送者 · 职责 · 时间]`，让 Bot 清晰区分人类决策与其他 Bot 的产出，同时避免重复消费已看过的历史。
- **可控切换与透明预览**：用户输入 `@Bot` 时可显式切换带入范围（`自上次参与起` / `近 6 条群消息` / `全部群消息`），发送后在消息下方的路由预览卡片中可展开查看实际打包的前情内容。

### 参考 Orca 实现多 Bot 有效接续（设计 → 开发 → 审计 → 部署）
参考 [stablyai/orca](https://github.com/stablyai/orca) 的 **独立 Session + Git Worktree 隔离 + 统一标签页** 模型，多 Bot 协作接续分三层落地：

1. **群任务专属 Session（不污染私聊主会话）**：
   - 每个 Bot 在参与某群聊时，主进程为其维护独立的群任务会话（或直接在 Bot 私聊的多开标签栏中生成 `群接续 · <群名>` 标签页），与该 Bot 的日常 `主会话` 隔离；用户可随时点开该接续标签查看/追问细节，或通过 Orca 风格分屏并排对照两个会话。
2. **Worktree / 产物引用接续（而非聊天框贴大段代码）**：
   - 上游 Bot（如 `@开发`）在自己的独立 Git Worktree 中完成实现并产生 checkpoint commit，在群里仅同步简洁结论 + 分支/commit 引用。
   - 下游 Bot（如 `@安全审计`）被 `@` 时，主进程将其交接信封的 `artifacts` 指向该 Worktree/commit（以只读方式挂载供审计，或基于该 ref 拉出新 worktree 供后续修复），实现零冲突的精准接续。
3. **调度并发与防循环闸门**：
   - 一次 `@` 多个 Bot 时允许各自独立流式输出并单独中止。
   - 若允许 Bot 在群内 `@` 下一个 Bot 自动流转，主进程强制维护 `hopCount / maxHops`（默认上限 2 跳），并在跨阶段高危操作（如 `@部署` 触发发布）前强制插入人工审批卡片，避免 Bot 之间无限互 `@` 死循环。

---

## 5. Bot 私聊多开、分屏与终端视图（参考 Orca）

参考 [stablyai/orca](https://github.com/stablyai/orca) 的多 Agent 并行工作区设计，与单个 Bot 的私聊不再局限于单一时间线，而是采用**统一标签页 + 分屏视图**架构：

### 统一标签模型与分屏布局
- **多开独立会话**：每个 Bot 私聊顶部维护统一的标签栏，点击「+ 新会话」可直接选择新建 **AI 对话** 或 **CLI** 终端标签（CLI 终端为常驻内置能力，无需额外开关）；支持双击重命名、关闭及跨 Bot 切换后保持标签状态。
- **左右分屏并排**：支持一键将当前 Bot 的两个标签左右分屏展示（如「两个并行聊天会话」或「左聊天 + 右终端」），点击任意面板即切换焦点，顶部标签栏同步高亮当前聚焦面板对应的标签。
- **独立上下文与草稿**：每个标签拥有独立的 `sessionId`、消息流与未发送草稿；同一 Bot 下的所有标签共享该 Bot 的 `SOUL.md`、`MEMORY.md` 与运行配置（未来可按需允许单会话覆盖工作目录/Worktree）。

### Worktree 隔离与按需挂载
- **按会话绑定 Git Worktree**：当同一 Bot 并行处理多个编码任务时，主进程可为不同标签创建独立的 Git worktree，避免多个并行会话相互覆盖文件修改。
- **PTY 按需渲染**：参考 Orca 的性能优化策略，不一次性为所有历史终端标签启动 `node-pty`，仅在标签被激活或有后台运行任务时按需挂载 PTY。

### 终端进程分工与会话接续规则
- **渲染进程**：使用 `xterm.js` 渲染终端画布，监听按键输入与容器尺寸变化（`FitAddon`），通过 IPC 发送 `terminal:write` 与 `terminal:resize`。
- **主进程**：使用 `node-pty` 启动受控伪终端，维护 `tabId -> pty` 映射表，负责工作目录校验、输出缓冲限流、窗口关闭/标签关闭/Bot 删除时的子进程清理。
- **会话接续条件**：仅当对应 Adapter 的 `capabilities.sessionResume === true` 且存在有效 `sessionId` 时，才允许在聊天标签与终端标签之间接续同一上下文；否则终端必须新开独立会话，并在状态栏明确提示「当前终端与聊天上下文不共享」。

---

## 6. 主机模型（1:1 显示资料与按主机独立 SQLite）

在产品概念中，**「我」与当前运行主机（Host）一一对应**，且**主机仅代表运行环境与连接端点（本机或远程 SSH 主机），与具体项目目录解耦**；代码目录与 Git Worktree 按 Bot / 会话维度独立管理。

### 核心设计原则
1. **主机与显示资料 1:1 绑定**：每台主机拥有独立的显示名称、头像与身份配置；切换主机时，界面左下角身份、会话列表、Bot 列表与多开标签整体切换。
2. **按主机独立 SQLite（完全隔离）**：
   - Electron 主进程为每台主机分配独立的本地 SQLite 数据库文件（如 `hosts/<hostId>/bot-chat.sqlite`，开启 WAL 模式），保存该主机的 Bots、Conversations、Messages、群聊路由快照、多开标签与分屏状态。
   - 切换主机时主进程挂载对应 `hostId` 的 SQLite 句柄并通知渲染进程重新水合状态；删除远程主机时可安全移除对应 SQLite 文件，彻底避免跨主机数据污染。
3. **本机 / 远程运行时（参考 Orca）**：
   - **本机模式**：直接调用本地 `PiAdapter`、读取本机 Pi `models.json` 与本地 `node-pty`。
   - **远程 SSH 模式**：通过「新建连接」配置主机、端口、用户名、密码/私钥及高级选项（别名、`ProxyJump`、`KeepAlive`）；主进程通过 SSH 通道透明代理远端 `PiAdapter`（Pi RPC）、读取远端 `models.json` 与远端 PTY 流。
   - **凭据安全**：密码与私钥口令仅存入系统安全凭据库（OS Keychain / Electron `safeStorage`），不落盘明文。

---

## 7. 本地存储结构与可配置数据目录（避免系统盘耗尽）

正式桌面版将浏览器 `localStorage` 迁移至按主机隔离的本地 SQLite 与工作空间文件，并**支持用户自定义桌面端数据工作目录（`dataDir`）**（如 Windows 下改为 `D:\BotChatData`，避免 SQLite、聊天记录、会话缓存与日志占满 C 盘）：

- **引导指针文件**：仅在 Electron 默认 `app.getPath('userData')` 下保留一个极小的 `bootstrap.json`（仅记录 `{ "dataDir": "D:\\BotChatData" }`）。
- **实际数据根目录（`<dataDir>`）**：所有大体积持久化数据统一落盘到用户指定的 `<dataDir>`：

```text
<dataDir>/
  hosts.json                      # 主机注册表与 1:1 显示资料（凭据存 OS Keychain / safeStorage）
  logs/                           # 桌面端运行日志与 Adapter 调试日志
  hosts/
    <hostId>/
      bot-chat.sqlite             # 该主机独立 SQLite（bots / conversations / messages / tabs / panes）
      bots/
        <botId>/
          SOUL.md                 # 角色设定（系统提示词来源）
          MEMORY.md               # 长期记忆摘要
          sessions/               # Adapter 会话句柄、附件与恢复元数据
```

### 数据目录切换与迁移约定
- **目录选择**：渲染进程通过 Preload IPC 调用主进程 `dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })`，主进程校验目标目录可读写且非自身子目录。
- **安全切换**：切换 `<dataDir>` 时，主进程先对当前打开的 SQLite 执行 `PRAGMA wal_checkpoint(TRUNCATE)` 并关闭句柄；若用户选择「迁移已有数据并切换」，则原子复制到新目录并校验后再更新 `bootstrap.json` 并重新挂载数据库；若选择「仅切换路径」，则保留旧目录文件并从新目录加载或初始化空库。

### `SOUL.md` 与 `MEMORY.md` 规范
- **编辑与同步**：渲染进程通过 IPC 读写文件；主进程可监听外部文件变更（`fs.watch`），在发生并发编辑冲突时提示用户保留本地或重新加载。
- **上下文注入**：每次发起会话或恢复会话时，Adapter 读取 `SOUL.md` 作为角色设定，并按 token 预算注入 `MEMORY.md`。
- **受控写入**：若允许 Bot 更新自身 `MEMORY.md`，需通过主进程受控工具执行，并保留变更记录以便人工回溯。

---

## 8. Skills 与 Tools 权限模型

### 权限分级（按 Bot 粒度配置）
- **工作目录边界**：每个 Bot 绑定允许访问的根目录（可选 Git worktree 隔离），禁止越界读写。
- **工具审批策略**：支持按工具类别配置 `自动允许` / `每次确认` / `禁止`：
  - 只读操作（读文件、搜索代码）：可按需设为自动允许。
  - 写入与执行操作（改文件、运行 Shell、外部网络请求）：默认需人工审批。
- **审批交互**：主进程拦截工具调用并挂起执行，向聊天流推送结构化审批卡片（含目标路径/命令与风险摘要），用户确认或拒绝后再向 Adapter 返回结果。

### Skills 挂载
- 主进程扫描本机全局与项目级 Skill 目录（读取各 Skill 的 `SKILL.md` 元数据）。
- 用户在 Bot 详情页按需勾选启用的 Skills，Adapter 在初始化会话时仅透传已启用清单。

---

## 9. 演进路线与代码重构建议

### 阶段规划
1. **Phase 1 — 前端结构拆分**：将当前的单文件 [prototype/src/App.tsx](../prototype/src/App.tsx) 拆分为 `types/`、`store/`、`components/`（Sidebar、ChatTimeline、Composer、DetailsPanel、Dialogs）与格式化后的样式文件，引入存储层抽象接口以便平滑替换 `localStorage`。
2. **Phase 2 — Electron 壳与文件持久化**：接入 Electron 主进程、Preload 受限 IPC 与本地工作空间目录，完成 `SOUL.md`/`MEMORY.md` 与会话落盘，移除原型专用的 `FileCode2` 开发说明按钮。
3. **Phase 3 — 通用 Adapter 底座与 Pi 一期对接**：落地通用 `AgentAdapter` 接口与 `AdapterRegistry`，第一期仅实现 `PiAdapter`（接入 Pi RPC 并读取本机 `models.json` 模型配置），打通私聊流式对话、多开会话与群聊 `@` 路由接续。
4. **Phase 4 — PTY 终端与多 Adapter 扩展**：接入 `xterm.js` + `node-pty` 实现常驻 CLI 终端标签，并基于通用底座按需扩展 `ClaudeCodeAdapter`、`CodexAdapter` 等其他引擎。
5. **Phase 5 — 权限审批、Skills 与 Worktree**：完善工具审批卡片、Skill 发现挂载与多 Bot 并行工作的 Git worktree 隔离。
