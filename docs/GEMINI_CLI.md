# Gemini CLI 适配器

## 使用前提

- 在 Bot 所选执行主机安装官方 `@google/gemini-cli`，确保 `gemini` 位于 PATH，并先在该主机完成 CLI 登录或 API 凭据配置。
- 本次按 Gemini CLI **0.69.0** 的 `--help` 与实际 `stream-json` 协议实现；其他版本需支持 `--output-format stream-json`、stdin 非交互输入、`--resume <UUID>` 和 `--approval-mode`。
- Bot Chat 的模型选择器会检测当前主机上的 Gemini CLI；SSH 主机需先连接。选中「Gemini CLI」后选择模型或填写自定义模型 ID。
- 凭据由 Gemini CLI 自己管理，不在 Bot Chat 中复制 API key 或 OAuth 文件。

## 实现

- 引擎 ID：`gemini`；适配器：`desktop/src/main/adapters/gemini-adapter.ts`。
- 每轮启动 `gemini --output-format stream-json --model <id> --approval-mode <mode>`，通过 stdin 发送上下文与用户提示后关闭 stdin。下一轮使用 `--resume <init.session_id>`。
- 复用 `BaseAgentAdapter` 的本机进程 / SSH 传输、主机隔离和错误处理。会话 ID 由既有编排层按引擎及主机存储，不使用 `latest` 或数字索引恢复。
- 解析 `init`、`message`、`tool_use`、`tool_result`、`error`、`result`，映射为统一聊天事件；忽略用户消息回显及非 JSON 诊断。
- 模型列表优先查询目标主机 `gemini --list-models`，解析其 `id (label)` 列表；失败或旧版不支持该命令时回退至 Auto / Gemini 2.5 Pro / Gemini 2.5 Flash，同时保留自定义 ID。
- 系统角色与托管记忆作为 `<system_context>` 文本注入每轮提示，不覆盖 CLI 内置 system prompt，不在业务目录生成 `GEMINI.md`。
- 附件通过编排层传递执行主机可访问的路径（包括图片）；由 Gemini 工具读取，不直接向 CLI 发送 base64 图片。

## 权限与边界

- `allow-all` 映射至 `--approval-mode yolo`，将自动批准 CLI 工具操作，仅在用户明确配置完全放行时使用。
- `allow-read-ask-write` 和 `ask` 使用 CLI 的 `default` 模式。**目前不支持桌面审批回传**：CLI 在非交互模式下拒绝需要确认的工具，而不是弹出可批准卡片，也不会自动切换为允许写入的 `auto_edit`。
- 非交互 CLI 的默认读取许可由 Gemini 自身策略决定；`ask` 不等同于逐个读取弹窗，`allowTools` 不会额外放行工具。
- 非空 `denyTools` 暂不支持映射，适配器会拒绝启动，避免静默忽略禁用规则。后续可通过独立策略文件或 ACP 协议扩展。
- 思考深度由 CLI 自己管理，前端不显示 Gemini 的思考等级控件，不传不存在的 effort 参数。暂不保证输出独立思考流。
- 本次未实现 Bot 专属技能目录的 Gemini 原生挂载；不会向全局 Gemini 技能目录复制文件。
- 检测到可执行文件不代表凭据有效或模型可用；应在实际聊天中验证账号、网络及模型权限。

## 验证

在 `desktop/` 下执行：

```bash
node scripts/test-gemini-adapter.cjs
npm run typecheck
npm run build
```

回归脚本不发起模型请求，使用模拟进程 / SSH 覆盖模型解析、权限参数、严格 UUID 恢复、流式文本与工具事件、错误去重、停止、异常退出及旧进程退出不干扰新会话。

人工验收建议：本机与 SSH 各发送两轮消息，确认历史恢复、工具输出、停止及重新发送；再验证未登录、不可用模型和默认权限下拒绝写入的提示。真实模型调用需要目标主机的有效凭据，不能仅凭协议测试认定端到端已验收。
