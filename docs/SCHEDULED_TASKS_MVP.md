# Bot 定时任务：一期极简方案

状态：讨论稿，尚未实施。

## 1. 目标与范围

到点自动向指定项目中的 Bot 发送一条指令，沿用现有私聊能力执行，在聊天会话中查看结果和继续追问。

一期采用 Electron 主进程内置调度，SQLite 保存任务与运行记录，仅新增 `croner` 依赖。桌面端负责调度，本地或 SSH 主机负责执行现有 CLI；不向目标主机安装服务。

包含：任务增删改、启停、预设频率与自定义 Cron、未来三次时间预览、立即运行、最近运行记录、跳转会话。

暂不包含：群聊投递、一次性任务、固定间隔规则、RRULE、Precheck/Postcheck、Checkpoint、任务模板、自动 Worktree、托盘、系统通知、自动重试、错过补跑、远程 Daemon。

## 2. 用户流程

入口：当前项目菜单增加「定时任务」，打开独立弹窗，不新增主工作区页面。

列表显示：名称、Bot、频率、启用状态、下次执行时间、最近结果，以及「立即运行 / 编辑 / 删除」。选中任务后显示最近 20 次运行，点击有会话的记录进入对应 Bot 私聊标签。

创建表单：

| 字段 | 一期行为 |
| --- | --- |
| 名称 | 必填 |
| 项目 | 默认当前项目 |
| Bot | 选择项目中的 Bot |
| 频率 | 每小时、每天、工作日、每周、自定义 Cron |
| 时间 | 按预设显示时间或星期选择器 |
| 时区 | 默认系统 IANA 时区，保存后固定；可修改 |
| 指令 | 多行文本，必填，原样发送 |
| 输出位置 | 默认每次新建会话；也可选择该项目、该 Bot 的已有聊天会话 |
| 启用 | 默认开启 |

保存前显示未来三次执行的当地时间及对应时区。Cron 仅接受标准五位表达式，最小频率为每分钟。无有效未来时间时拒绝保存。

每次新建会话：名称为「任务名 · 执行时间」，继承执行时 Bot 的引擎、模型和思考等级；不恢复其他会话上下文。

指定已有会话：沿用标签的模型配置和上下文；只接受同项目、同 Bot 的聊天标签。目标已删除时明确报错并暂停任务，不自动换到默认标签。

指令前展示独立的来源标记，如「定时任务 · 每日巡检」，不把展示文字拼入用户指令。任务可直接在指令中要求调用 Bot 已安装的 Skill。

## 3. 执行规则

| 场景 | 处理 |
| --- | --- |
| 正常到点 | 每 30 秒检查一次，通常在计划时间后 30 秒内发起；不承诺精确到秒 |
| 启动、系统唤醒 | 将过去的触发点跳过，从当前时间计算下一次；不唤起 AI 补跑 |
| 正常运行时延迟 | 允许 90 秒触发宽限；超过宽限跳过，不补跑历史触发点 |
| 时钟变化 | 检测明显时间跳变后重新计算；不回放已经处理的触发点 |
| 上次同一任务未结束 | 本次记为 skipped，推进下一次时间 |
| 指定会话有人正在使用 | 记为 skipped；不插入消息、不打断人工执行 |
| 自动任务并发 | 一期全局最多一个定时任务执行中；其他到期任务跳过，不建立队列 |
| 立即运行 | 经过相同防重入和执行校验，不改变原计划；暂停的任务也可以手动试跑 |
| 网络、认证或 CLI 失败 | 记为 failed，保留错误摘要；不自动重试 |
| 审批或补充问题 | 保留现有聊天交互，列表提示「等待处理」，用户进入会话处理；不自动放行 |
| 单次最长运行 | 固定 30 分钟，含交互等待；到期请求现有 abort，记为 failed/timeout |
| 用户停止 | 复用聊天停止功能，记录 failed/cancelled |
| 禁用任务 | 停止后续触发；当前执行继续，可到会话中停止 |
| 删除任务 | 运行中先禁用，结束后可删除；删除任务连同运行索引，不删除聊天记录 |
| 项目、Bot 或目标会话失效 | 暂停任务并显示原因，避免每次重复报错；删除项目/Bot 时同步清理其任务 |

关闭应用或休眠期间不调度；一期不保证远程进程在桌面端退出后继续执行或自动重接。超时终止不回滚已经发生的文件修改或外部操作。

并发限制只覆盖定时任务，以及指定会话的互斥；不提供项目目录的全局写锁。代码修改仍发生在现有项目目录，独立会话不等于目录隔离。

## 4. 数据模型

沿用 `LocalSqliteHostStore` 的数据库及迁移机制，不引入第二个数据库。区分存储主机与项目执行主机：任务使用显式存储作用域，执行主机从其项目解析，不依赖当前界面选中了哪个主机或项目。当前新建项目使用本地存储，SSH 主机用于执行。

### scheduled_tasks

| 字段 | 说明 |
| --- | --- |
| id | UUID |
| project_id / bot_id | 所属项目与执行身份 |
| name / prompt | 名称与指令 |
| cron / timezone | 五位 Cron 与 IANA 时区 |
| target_mode | new_session / existing_session |
| target_tab_id | 仅指定会话时填写 |
| enabled / disabled_reason | 启停及失效原因 |
| next_run_at | UTC 毫秒时间戳，禁用时为空 |
| created_at / updated_at | 创建与更新时间 |

### scheduled_task_runs

| 字段 | 说明 |
| --- | --- |
| id / task_id | 运行 UUID 与所属任务 |
| trigger | schedule / manual |
| scheduled_for | 定时触发对应的 UTC 时间；手动为空 |
| status | running / succeeded / failed / skipped |
| tab_id / user_message_id / assistant_message_id | 关联应用内部会话及消息；尚未创建或已删除时可为空 |
| started_at / finished_at | 起止 UTC 时间 |
| reason / error | busy、missed、timeout、interrupted 等原因及有限长度错误摘要 |

索引：启用任务的到期时间、任务运行时间倒序。同一任务最多一条 running 记录；定时运行的 `(task_id, scheduled_for)` 唯一，手动运行不受该唯一键限制。记录不复制完整聊天或工具日志。

`succeeded` 表示 Agent 本轮正常结束，不代表已验证指令中的业务目标达成。未启动 AI 的忙碌、错过记录使用 skipped；启动、断线、模型错误、中断及超时使用 failed。

重启时将遗留 running 记录标为 failed/interrupted，不自动重发指令。长期离线产生的多个错过点合并为一条 skipped/missed，不逐分钟生成记录。

## 5. 调度和执行链路

```mermaid
flowchart LR
  UI[任务弹窗] --> IPC[主进程 IPC]
  IPC --> DB[(现有 SQLite)]
  Tick[30 秒检查与唤醒事件] --> Scheduler[SchedulerService]
  Scheduler --> DB
  Scheduler --> Runner[ScheduledTaskRunner]
  Runner --> Chat[ChatOrchestrator]
  Chat --> CLI[本地或 SSH 引擎]
  Chat --> Messages[现有聊天存档]
  Chat --> Result[结束事件与结果]
  Result --> DB
  Runner --> Sync[同步会话和初始消息到界面]
```

每次检查：

1. 读取到期任务，按计划时间排序；tick、立即运行和唤醒检查共用主进程执行锁。
2. SQLite 同步事务内确认版本、启用状态和原 `next_run_at`，写入运行记录并推进到当前时间之后的下一次触发；不得在事务内等待 SSH 或模型。
3. 需要跳过时记录原因即结束。允许执行时，校验项目/Bot/会话及配置，获取会话互斥，创建或定位标签，调用现有消息存储方法写入任务指令。
4. 在发起前建立生命周期监听，调用 `runDirectTurn`，按内部消息 ID 关联事件。不能把此方法 resolve 当作任务完成。
5. 将新标签、用户消息、助手占位消息发送到前端，再复用流式事件；处理事件先到的缓存，避免界面漏显示。
6. Agent 结束、启动异常或超时后更新运行终态，释放互斥；终态更新幂等，迟到事件不能把 timeout 覆盖为 succeeded。

消息创建和 CLI 启动无法组成 SQLite 事务。一期采用崩溃后不自动重放的策略，避免重复执行；不承诺严格的 exactly-once。运行记录需要保留「指令已创建、执行被中断」的可追溯关系。

只允许一个应用实例承担同一数据目录的调度。启动时使用 Electron 单实例机制；暂不支持多个桌面实例共享数据目录调度。

## 6. 与现有代码的对接

核对代码后，有三项必须处理，不能仅加一个 timer：

- `runDirectTurn` 返回的是助手占位消息和 sessionKey，实际执行异步完成。需要增加主进程生命周期订阅，基于归一化的结束结果更新运行状态，并确保助手最终消息落库后再报告完成。
- 当前手动发送由 IPC 返回初始消息，前端再写入 Zustand。定时任务没有这个调用方，需要新增「后台会话/消息已创建」事件，才能复用既有流式界面；切换项目或重新打开窗口后从数据库恢复。
- 现有 direct 执行路径还需补启动预留及忙碌检查，人工发送和任务执行共同使用，覆盖异步准备阶段，防止同一 sessionKey 被覆盖。

建议文件改动：

| 文件 | 改动 |
| --- | --- |
| `desktop/package.json` 与锁文件 | 新增 croner |
| `desktop/src/shared/scheduled-tasks.ts`（新增） | 任务、运行、输入及变更事件类型 |
| `desktop/src/main/storage/host-store.ts` | 两张表迁移、CRUD、事务认领及运行状态更新 |
| `desktop/src/main/scheduler/schedule.ts`（新增） | Cron 校验、时区及 nextRun 计算，供主进程预览与执行共用 |
| `desktop/src/main/scheduler/service.ts`（新增） | tick、恢复、触发宽限、并发及生命周期 |
| `desktop/src/main/scheduler/task-runner.ts`（新增） | 会话准备、消息写入、调用编排层、超时及结果记录 |
| `desktop/src/main/router/chat-orchestrator.ts` | direct 互斥、生命周期通知和结果关联，复用现有提示词及适配器 |
| `desktop/src/main/index.ts` | 初始化、单实例、休眠/唤醒及退出清理 |
| `desktop/src/shared/ipc.ts`、`desktop/src/main/ipc/register.ts`、`desktop/src/preload/index.ts` | list/save/delete/setEnabled/runNow/listRuns/preview，以及变更事件 |
| `desktop/src/renderer/components/ScheduledTasksDialog.tsx`（新增） | 列表、表单和最近运行记录 |
| `desktop/src/renderer/store/useWorkspaceStore.ts`、`desktop/src/renderer/App.tsx`、样式 | 入口、后台消息同步、会话跳转 |

任务 API 显式传入存储主机和项目 ID；主进程验证项目、Bot、会话归属。Cron 和时区由主进程复验。运行事件携带作用域，不强制切走用户当前会话。

修改数据目录前暂停调度并等待正在启动的准备操作结束；有运行中的任务时阻止本次切换并提示先停止。切换后重建调度作用域，避免旧数据库计时器继续写入。

## 7. 实施顺序与验收

1. 完成共享类型、数据库迁移、Cron 预览和主进程手动试跑，验证「写消息 → 执行 → 结束落库 → 跳转会话」。
2. 增加周期调度、互斥、超时、启停及启动/唤醒恢复。
3. 接入项目弹窗和后台消息同步，完成本地、SSH 与窗口重开验收。

核心验收：

- 正常到点只执行一次，显示完整流式回复，记录可直接跳转并人工追问。
- 重启和休眠不补跑；恢复后未来触发正确，时区和跨日计算正确。
- 立即运行与 tick 同时触发不会重入；人工占用目标会话时正确跳过。
- 模型错误、SSH 失败、审批等待、停止、超时均有可见且准确的状态。
- 未聚焦项目及新建后台标签也能收到消息；切换项目和重开窗口后结果仍可查看。
- 项目/Bot/目标会话删除及数据目录切换不会让任务跑到其他环境。
- 对时间计算、事务认领、重复结束及中断恢复做针对性验证；完成 `npm run typecheck` 与 `npm run build`，另做真实桌面端本地/SSH 验收。

本阶段只形成设计，不安装依赖、不改业务代码、不启用任何定时任务。
