# Bot Chat 桌面端技术开发文档（Technical Design Specification）

> 本文档是 **Bot Chat** Electron 桌面端（`desktop/`）的详细工程实现规范，面向实际开发与代码审查。
> 产品原型位于 [prototype/](file:///home/walker/bot-chat/prototype)，总体产品演进背景见 [DEVELOPMENT.md](file:///home/walker/bot-chat/docs/DEVELOPMENT.md)。

---

## 1. 技术栈与工程结构

### 1.1 核心技术选型

| 层级 | 技术选型 | 说明 |
| --- | --- | --- |
| 桌面壳与构建 | `Electron` + `electron-vite` + `electron-builder` | Main / Preload / Renderer 独立打包，支持热更新 |
| 渲染进程 UI | `React 19` + `TypeScript 5.7` + `Tailwind CSS v4` + `Radix UI` + `Lucide` | 复用原型已定稿的 Linear/Cursor（Zinc + Indigo）浅/深双主题体系 |
| 状态管理 | `Zustand`（按域拆分 Slice） | 替代原型单文件 `useState`，与 IPC 事件推送解耦 |
| 本地数据库 | `better-sqlite3`（WAL 模式） | 按主机独立 SQLite 文件，同步高性能读写、零外部依赖 |
| 远程 SSH | `ssh2` | 支持密码 / 私钥 / Passphrase / `ProxyJump` / `KeepAlive` / `exec` / `shell` |
| 终端视图 | `xterm.js`（渲染进程）+ `node-pty`（本机）/ `ssh2.shell`（远端） | 按需挂载，支持窗口 resize 与输出限流 |
| 凭据安全 | Electron `safeStorage` | 加密存储 SSH 密码与私钥口令，严禁明文落盘 |
| 包管理器 | `npm` | 与 `prototype/` 保持一致 |

### 1.2 `desktop/` 目录规划

```text
desktop/
├── package.json
├── electron.vite.config.ts
├── tsconfig.json
├── src/
│   ├── shared/                       # Main / Preload / Renderer 共享契约（纯类型与常量）
│   │   ├── types.ts                  # Host / Bot / Conversation / Message / Tab / Artifact
│   │   ├── ipc.ts                    # DesktopApi 通道名、请求/响应类型、事件流类型
│   │   └── events.ts                 # 统一 AgentEvent 定义
│   ├── preload/
│   │   └── index.ts                  # contextBridge.exposeInMainWorld('desktopApi', ...)
│   ├── main/
│   │   ├── index.ts                  # Electron 入口、窗口创建、生命周期与优雅清理
│   │   ├── ipc/                      # 按业务域注册 ipcMain.handle 处理器
│   │   │   ├── storage.ipc.ts
│   │   │   ├── host.ipc.ts
│   │   │   ├── workspace.ipc.ts      # bots / conversations / tabs / messages / artifacts
│   │   │   ├── chat.ipc.ts           # 发送、中止、审批回复
│   │   │   └── terminal.ipc.ts       # PTY 创建、输入、resize、销毁
│   │   ├── storage/
│   │   │   ├── bootstrap.ts          # <userData>/bootstrap.json 读写与 dataDir 校验/迁移
│   │   │   ├── db-manager.ts         # 按 hostId 管理 better-sqlite3 连接与 migration
│   │   │   ├── schema.sql            # SQLite 建表与索引 DDL
│   │   │   ├── host-store.ts         # 异步 HostStore 抽象（一期本地 SQLite 实现）
│   │   │   └── file-store.ts         # SOUL.md / MEMORY.md / 群 artifacts 读写与 fs.watch
│   │   ├── runtime/
│   │   │   ├── host-runtime.ts       # HostRuntime 统一抽象（Local / SSH）
│   │   │   ├── ssh-pool.ts           # ssh2 连接池、KeepAlive、ProxyJump、safeStorage 解密
│   │   │   ├── path-resolver.ts      # Electron 打包态 login shell PATH 探测
│   │   │   └── pty-manager.ts        # 本地 node-pty 与远端 ssh2.shell 统一管理
│   │   ├── adapters/
│   │   │   ├── transport.ts          # ProcessTransport（Local / SSH JSONL 行流）
│   │   │   ├── base-adapter.ts       # BaseAgentAdapter 抽象基类（模板方法）
│   │   │   ├── pi-adapter.ts         # 一期 PiAdapter（pi --mode rpc + models.json）
│   │   │   └── registry.ts           # AdapterRegistry（预留 claude-code / codex 扩展位）
│   │   └── router/
│   │       ├── group-router.ts       # 群聊 @Bot 解析、Delta 上下文 + Artifact 信封打包
│   │       └── approval-hub.ts       # 人工审批挂起队列与超时/结果回写
│   └── renderer/
│       ├── index.html
│       ├── main.tsx
│       ├── styles/theme.css          # Linear Zinc + Indigo 浅/深双主题变量与组件样式
│       ├── store/                    # Zustand stores（ui / host / workspace / stream）
│       └── components/               # Sidebar / ChatPane / TabBar / Details / Dialogs / Terminal
```

> **原型清理约束**：迁移 `prototype/src/App.tsx` 到 `desktop/src/renderer/` 时，**必须彻底移除**原型专用的 `FileCode2` 开发说明按钮（`FeatureInfoButton` / `featureNotes`）与模拟流式回复定时器。

---

## 2. 安全边界与 Preload IPC 契约

### 2.1 Electron 窗口安全配置
```ts
new BrowserWindow({
  width: 1280,
  height: 820,
  minWidth: 920,
  minHeight: 560,
  webPreferences: {
    preload: path.join(__dirname, '../preload/index.js'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
  },
})
```
* 渲染进程**禁止**直接访问 `fs`、`child_process`、`better-sqlite3` 或透传任意 shell 字符串。
* 所有文件路径读写均在主进程内做 `path.resolve` 越界校验，仅允许操作当前 `<dataDir>` 或该 Bot 授权的 `cwd`。

### 2.2 `window.desktopApi` 接口契约（`src/shared/ipc.ts`）

```ts
export interface DesktopApi {
  // 1. 数据目录管理（避免 C 盘耗尽）
  storage: {
    getInfo(): Promise<{ dataDir: string; defaultDataDir: string }>
    pickDirectory(): Promise<string | null>
    changeDataDir(input: { nextDir: string; mode: 'move' | 'switch' }): Promise<{ ok: boolean; dataDir: string; error?: string }>
  }

  // 2. 主机与 SSH 连接管理
  hosts: {
    list(): Promise<{ hosts: HostConfig[]; activeHostId: string }>
    switch(hostId: string): Promise<HostDbSnapshot>
    upsert(input: UpsertHostInput): Promise<HostConfig> // 含 password / passphrase，主进程加密存储
    remove(hostId: string): Promise<void>
    updateProfile(hostId: string, patch: HostProfilePatch): Promise<HostConfig>
    connect(hostId: string): Promise<{ status: HostStatus; error?: string }>
    disconnect(hostId: string): Promise<void>
    onStatusChange(cb: (ev: { hostId: string; status: HostStatus; reason?: string }) => void): () => void
  }

  // 3. 工作空间数据（当前活跃主机）
  workspace: {
    loadSnapshot(hostId: string): Promise<HostDbSnapshot>
    createBot(input: CreateBotInput): Promise<{ bot: Person; conversation: Conversation; defaultTab: DirectTab }>
    updateBot(botId: string, patch: Partial<Person>): Promise<Person>
    deleteBot(botId: string): Promise<void>
    createGroup(input: CreateGroupInput): Promise<Conversation>
    updateGroup(groupId: string, patch: GroupDraft): Promise<Conversation>
    deleteGroup(groupId: string): Promise<void>
    upsertTab(tab: DirectTab): Promise<DirectTab>
    closeTab(botId: string, tabId: string): Promise<void>
    updatePaneState(botId: string, pane: BotPaneState): Promise<void>
    readBotDoc(botId: string, kind: 'soul' | 'memory'): Promise<string>
    writeBotDoc(botId: string, kind: 'soul' | 'memory', content: string): Promise<void>
    onBotDocChanged(cb: (ev: { hostId: string; botId: string; kind: 'soul' | 'memory'; content: string }) => void): () => void
  }

  // 4. 适配器、模型与流式对话
  chat: {
    checkAdapterHealth(engine: EngineId): Promise<{ available: boolean; version?: string; reason?: string }>
    listModels(engine: EngineId): Promise<{ id: string; label: string; isDefault?: boolean }[]>
    sendDirect(input: { botId: string; tabId: string; text: string }): Promise<{ userMessage: Message; runId: string }>
    sendGroup(input: { groupId: string; text: string; scope: ContextScope; pinnedArtifactIds: string[] }): Promise<{ userMessage: Message; runIds: Record<string, string> }>
    abort(input: { sessionKey: string }): Promise<void>
    resolveApproval(input: { messageId: string; approvalId: string; decision: 'approved' | 'rejected' }): Promise<void>
    onAgentEvent(cb: (ev: ScopedAgentEvent) => void): () => void
  }

  // 5. PTY 终端
  terminal: {
    attach(input: { botId: string; tabId: string; cols: number; rows: number }): Promise<{ connected: boolean; cwd: string; error?: string }>
    write(input: { tabId: string; data: string }): void
    resize(input: { tabId: string; cols: number; rows: number }): void
    detach(input: { tabId: string }): Promise<void>
    onData(cb: (ev: { tabId: string; data: string }) => void): () => void
    onExit(cb: (ev: { tabId: string; code: number | null }) => void): () => void
  }
}
```

---

## 3. 可配置数据目录（`dataDir`）与 SQLite 数据库设计

### 3.1 磁盘目录与引导指针
* **引导文件**：Electron 默认 `app.getPath('userData')/bootstrap.json` 仅存不足 1 KB 的指针：
  ```json
  { "dataDir": "D:\\BotChatData", "version": 1 }
  ```
* **数据根目录（`<dataDir>`）**：所有大体积数据落盘在此，默认路径为 `path.join(app.getPath('home'), 'BotChatData')`：
  ```text
  <dataDir>/
  ├── hosts.json                        # 主机注册表、activeHostId、1:1 显示资料、密文凭据（base64）
  ├── logs/                             # 主进程与 Adapter 诊断日志（按日轮转）
  └── hosts/
      └── <hostId>/
          ├── bot-chat.sqlite           # 该主机独立 SQLite（WAL 模式）
          ├── bots/
          │   └── <botId>/
          │       ├── SOUL.md           # 角色设定
          │       ├── MEMORY.md         # 长期记忆
          │       └── sessions/         # Adapter 外部会话恢复元数据
          └── groups/
              └── <groupId>/
                  └── artifacts/        # 群共享产物目录（文档、报告、补丁等）
  ```

### 3.2 `dataDir` 安全切换与迁移流程
1. 校验 `nextDir` 非空、可创建/可写，且不等于当前 `dataDir` 也不是其子目录（防递归复制）。
2. 对所有打开的 SQLite 实例执行 `PRAGMA wal_checkpoint(TRUNCATE)` 并 `db.close()`，暂停文件监听器。
3. 若 `mode === 'move'`：将当前 `<dataDir>` 下的 `hosts.json` 与 `hosts/` 复制到 `nextDir`（使用临时标记校验完整性），保留旧目录或按需清理。
4. 原子写入 `bootstrap.json`（先写 `.tmp` 再 `fs.renameSync`）。
5. 重新初始化 `DbManager` 与文件监听，通知渲染进程重新加载快照。

### 3.3 SQLite 建表 DDL（`src/main/storage/schema.sql`）

每个 `bot-chat.sqlite` 打开时强制执行：
```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
```

核心表结构：
```sql
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);

-- Bot 配置（含默认工作目录与运行引擎）
CREATE TABLE IF NOT EXISTS bots (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT 'blue',
  initials TEXT NOT NULL,
  logo TEXT,
  avatar_seed TEXT,
  accessory TEXT NOT NULL DEFAULT 'none',
  engine TEXT NOT NULL DEFAULT 'pi',
  model TEXT NOT NULL DEFAULT '',
  cwd TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 会话（群聊 / 私聊）
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('group', 'direct')),
  name TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  logo TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  unread INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL, -- 'me' 或 bots.id
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (conversation_id, member_id)
);

-- Bot 私聊多开标签页（统一 AI 对话与 CLI 终端）
CREATE TABLE IF NOT EXISTS direct_tabs (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('chat', 'terminal')),
  cwd TEXT,                      -- 可选覆盖 bot.cwd
  branch TEXT,                   -- 可选 Git Worktree / 分支标识
  external_session_id TEXT,      -- Pi / Adapter 外部 session 句柄
  handoff_json TEXT,             -- GroupHandoff 快照（JSON）
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- Bot 左右分屏布局状态
CREATE TABLE IF NOT EXISTS bot_panes (
  bot_id TEXT PRIMARY KEY REFERENCES bots(id) ON DELETE CASCADE,
  active_tab_id TEXT NOT NULL,
  split_tab_id TEXT
);

-- 消息记录（私聊按 tab_id 隔离，群聊 tab_id 为 NULL）
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  tab_id TEXT,
  sender TEXT NOT NULL,          -- 'me' 或 bots.id
  text TEXT NOT NULL,
  time_label TEXT NOT NULL,
  routes_json TEXT,              -- 群聊 @Bot 路由快照 JSON
  tools_json TEXT,               -- ToolCallItem[] JSON
  approval_json TEXT,            -- ApprovalCard JSON
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_conv_tab_created
  ON messages(conversation_id, tab_id, created_at);

-- 跨 Bot 成果产物表
CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
  producer_bot_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('doc', 'commit', 'worktree', 'file')),
  title TEXT NOT NULL,
  ref TEXT NOT NULL,             -- 文件路径或 worktree/commit 引用
  summary TEXT NOT NULL DEFAULT '',
  access TEXT NOT NULL CHECK (access IN ('read-only', 'branch-from')),
  preview TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_artifacts_conv_created
  ON artifacts(conversation_id, created_at DESC);
```

---

## 4. `HostRuntime` 抽象与 SSH 远程连接

### 4.1 为什么抽象异步 `HostStore` / `HostRuntime`
一期所有主机的 SQLite 都落在本地 `<dataDir>/hosts/<hostId>/bot-chat.sqlite`，但业务层（IPC、Router、Adapter）**全部通过异步 `HostStore` 与 `HostRuntime` 接口访问**：
* 本机主机：`LocalHostRuntime`（`child_process.spawn` + `node-pty` + 本机 `fs`）
* 远程 SSH 主机：`SshHostRuntime`（`ssh2` `exec` + `ssh2.shell` + SFTP/远端 `cat` 读远端 `models.json`）
* **二期平滑演进**：若未来需要把远端主机的 SQLite 也搬到远端 `bot-chat-agent`，只需新增一个 `RemoteAgentHostStore` 实现同一异步接口，前端与业务调度层零改动。

### 4.2 SSH 连接池（`src/main/runtime/ssh-pool.ts`）
* **凭据解密**：保存主机时用 `safeStorage.encryptString()` 加密密码与私钥 Passphrase，仅存 base64 密文于 `hosts.json`；连接时在主进程内存即时解密。
* **支持特性**：
  * 密码认证 / 私钥认证（支持 `~` 展开 + 可选 Passphrase）
  * `ProxyJump`：先连接跳板机，通过 `jumpClient.forwardOut()` 拿到 stream 作为目标机 `sock` 参数
  * `KeepAlive`：`keepaliveInterval = keepAliveSec * 1000`、`keepaliveCountMax = 3`
  * 状态机：`disconnected → connecting → connected → disconnected`，状态变化实时通过 `hosts:statusChanged` 推给渲染进程，断开时自动清理该主机下所有活跃的 `SshProcessTransport` 和远端 PTY。

---

## 5. 三层 Agent Adapter 架构与 `PiAdapter` 实现规范

### 5.1 传输层抽象（`src/main/adapters/transport.ts`）
```ts
export interface ProcessTransport {
  writeLine(line: string): void
  onLine(handler: (line: string) => void): () => void
  onStderr(handler: (chunk: string) => void): () => void
  onExit(handler: (code: number | null, signal?: string) => void): () => void
  kill(signal?: NodeJS.Signals): void
}
```
* **严格行缓冲（Line Buffer）**：`LocalProcessTransport` 与 `SshProcessTransport` 均内置 UTF-8 行缓冲器，按 `\n` 切分完整 JSONL 行再回调 `onLine`，彻底避免半包/粘包导致 `JSON.parse` 崩溃；`stderr` 仅写入 `logs/`，不进入协议流。

### 5.2 抽象基类 `BaseAgentAdapter`（`src/main/adapters/base-adapter.ts`）
统一封装所有引擎共用的基础设施：
* **会话池**：`Map<string, ManagedSession>`（`sessionKey = ${hostId}:${tabId}`），按需 spawn，支持空闲超时回收（默认 15 分钟无活动自动释放）。
* **请求-响应匹配**：维护 `pendingRequests: Map<string, { resolve, reject, timer }>`，默认请求超时 30s。
* **优雅销毁**：`disposeSession()` 按 `dispatchAbort()` → `SIGTERM` → 3s 后 `SIGKILL` 清理，杜绝孤儿进程。
* **子类钩子**：`buildSpawnSpec()`、`dispatchPrompt()`、`dispatchAbort()`、`dispatchInteractionReply()`、`handleProtocolLine()`、`checkHealth()`、`listModels()`。

### 5.3 一期 `PiAdapter`（`pi --mode rpc`）协议映射

#### 启动参数与环境
* 命令：`pi --mode rpc`（可选附加 `--session <sessionFile>` 或 `--session-dir <dir>`）
* `cwd`：优先取 `tab.cwd`，为空则取 `bot.cwd`，再为空则取主机 home 目录
* **PATH 探测**：macOS/Linux GUI 启动 Electron 时通过 `login shell`（`$SHELL -lc 'printf %s "$PATH"'`）探测一次完整 `PATH`，确保能找到 nvm / volta / homebrew 安装的 `pi`。

#### 控制命令（主进程 → Pi `stdin`）
| 场景 | Pi RPC 命令 (`JSONL`) |
| --- | --- |
| 发送消息 | `{"id":"req-1","type":"prompt","message":"..."}` |
| 运行中插话 | `{"id":"req-2","type":"steer","message":"..."}` |
| 轮次后排队 | `{"id":"req-3","type":"follow_up","message":"..."}` |
| 停止生成 | `{"id":"req-4","type":"abort"}` |
| 查询模型 | `{"id":"req-5","type":"get_available_models"}` |
| 热切模型 | `{"id":"req-6","type":"set_model","provider":"...","model":"..."}` |
| 审批/交互回复 | `{"id":"<reqId>","type":"extension_ui_response","value":true}` |

#### 事件流映射（Pi `stdout` → 统一 `AgentEvent`）
| Pi `stdout` 事件 | 映射为 `AgentEvent` | UI 表现 |
| --- | --- | --- |
| `agent_start` | `turn_start` | 切换停止按钮、Bot 状态灯变蓝闪烁 |
| `message_update` (text delta) | `text_delta` | 增量拼接 Markdown 气泡 + 光标 |
| `message_update` (thinking delta) | `thinking_delta` | 折叠思考区（可选） |
| `tool_execution_start` | `tool_start` | 插入执行中的折叠工具块 |
| `tool_execution_end` | `tool_end` | 工具块标记「已完成」并填充输出 |
| `extension_ui_request` | `interaction_request` | 渲染人工审批/选择卡片并挂起等待用户点击 |
| `auto_compaction_*` / `auto_retry_*` | `status_notice` | 轻提示“压缩上下文中 / 自动重试中” |
| `agent_end` / `turn_end` | `turn_end` | 落盘最终消息到 SQLite，恢复发送按钮 |

#### 模型列表双轨发现
1. **静态快速读取**：本机直接读 `~/.pi/agent/models.json`（并 `fs.watch` 监听刷新），远程主机通过 SSH 读取远端 `~/.pi/agent/models.json`。
2. **动态校准**：会话启动后可调用 `get_available_models` 校准实际可用模型；切换模型时直接对活跃会话发 `set_model`，无需重启进程。

---

## 6. 群聊 `@Bot` 路由与跨 Bot 成果（Artifact）交换

### 6.1 路由触发规则
* 群无全局模型，仅解析消息中的 `@<BotName>`，未 `@` 任何成员时仅落盘为普通消息。
* 一次 `@` 多个 Bot 时并行调度，每个 Bot 拥有独立 `runId` 与独立停止按钮。

### 6.2 交接信封（`GroupHandoffEnvelope`）打包算法
1. **群聊前情（Delta）**：
   * `sinceLast`（默认）：取自目标 Bot 上一次发言或被 `@` 之后的新增群消息（首次参与则取近 6 条）。
   * `recent6`：取最近 6 条群消息。
   * `all`：取全部群消息（超 token 预算时保留摘要 + 尾部原文）。
2. **成果引用（`artifacts[]`）**：
   * 合并用户显式点击「引用交接」附加的产物 + 最近 2 条上游 Bot 消息产出的产物（按 `id` 去重）。
   * **文档/报告类**：落盘在 `<dataDir>/hosts/<hostId>/groups/<groupId>/artifacts/`，信封中只传文件路径 + 摘要 + `access: 'read-only'`。
   * **代码改动类**：上游 Bot 在独立 Git Worktree 提交 checkpoint commit，信封中传 `branch@sha` + `cwd` + `access: 'read-only' | 'branch-from'`。
3. **防循环闸门**：若后续开放 Bot 自动 `@` 下一个 Bot，主进程维护 `hopCount / maxHops`（默认上限 2 跳），超限或命中高危操作前强制插入人工审批。

---

## 7. 私聊多开、分屏与 PTY 终端子系统

* **标签隔离**：每个 `DirectTab` 在 SQLite 中独立保存 `cwd`、`branch`、`external_session_id` 与消息流；点击「分屏」只更新 `bot_panes.split_tab_id`，不重复创建会话。
* **按需 PTY 挂载**：
  * 仅当用户切换到某 CLI 标签时调用 `terminal.attach()` 启动 `node-pty`（本机）或 `ssh2.shell()`（远端），初始目录为 `tab.cwd || bot.cwd || home`。
  * 主进程对高频终端输出做 `16ms` 批处理节流后再通过 IPC 推送给 `xterm.js`，防止大输出卡死渲染进程。
  * 标签关闭、Bot 删除或应用退出时立即 `pty.kill()` 释放句柄。

---

## 8. 分阶段实施路线与验收清单

### Phase 1 — 工程骨架与前端拆分（`desktop/`）
* 初始化 `desktop/`（`electron-vite` + React 19 + TS + Tailwind v4 + Radix UI + Zustand）。
* 将原型拆分迁移为模块化组件与 Linear Zinc + Indigo 浅/深双主题，**彻底移除 `FileCode2` 开发说明按钮与模拟定时器**。
* **验收**：`npm run dev` 正常拉起 Electron 窗口，浅/深主题、多开标签、左右分屏、弹窗交互与原型一致，控制台 0 报错。

### Phase 2 — 本地存储、可配置 `dataDir` 与文件持久化
* 实现 `bootstrap.json` 引导指针、`dataDir` 选择/迁移与 `DbManager`（`better-sqlite3` 按主机建库 + WAL）。
* 实现 `SOUL.md` / `MEMORY.md` 真实磁盘读写与 `fs.watch` 同步。
* 实现 `hosts.json` + `safeStorage` 凭据加密。
* **验收**：新建/编辑 Bot、群聊、消息、分屏、自定义 `dataDir` 重启应用后 100% 恢复；切换 `dataDir` 后数据完整迁移且旧 C 盘不再增长。

### Phase 3 — 通用 Adapter 底座与 `PiAdapter` 一期对接
* 落地 `ProcessTransport`、`BaseAgentAdapter`、`AdapterRegistry` 与 `PiAdapter`（`pi --mode rpc` + 本机 `models.json`）。
* 打通私聊真实流式对话、停止生成、工具调用折叠、`extension_ui_request` 人工审批卡片与群聊 `@Bot` 交接信封 + Artifact 引用。
* **验收**：本机真实调用 Pi 完成多轮私聊流式回复、中途停止、模型热切换与群聊 `@Bot` 接续。

### Phase 4 — 远程 SSH 运行时与 PTY 终端
* 实现 `SshPool`（密码/私钥/Passphrase/ProxyJump/KeepAlive）与 `SshProcessTransport`。
* 接入 `xterm.js` + `node-pty` / `ssh2.shell` 实现本机与远端 CLI 终端标签。
* **验收**：连上远端 SSH 主机后可读取远端 `models.json`、运行远端 Pi RPC 并打开远端交互式 CLI 终端。

### Phase 5 — 权限白名单、Skills 挂载与 Git Worktree 自动化
* 完善按 Bot 粒度的工具审批策略、Skill 目录扫描挂载与一键为标签创建/清理 Git Worktree。
* **验收**：多标签并行修改同一仓库零文件冲突，高危写/执行操作 100% 触发人工审批拦截。
