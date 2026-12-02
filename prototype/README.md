# Bot chat prototype

Desktop-first IM interface prototype. Run `npm install` and `npm run dev -- --port 5178`.

- The `我` identity represents the active **Runtime Host** (Local Host or Remote SSH Hosts). Use the sidebar footer host switcher or the Host & Identity dialog to switch between Local and Remote hosts or add/remove remote SSH host entries (prototype stores configs locally without opening real SSH connections).
- Create bots and group/direct chats; choose each bot's adapter first (Phase 1 integrates `Pi` only while preserving a generic Adapter base interface for future CLIs like Claude Code or Codex), then a model from that adapter's local example list or enter a custom model ID (in the desktop app, `Pi`'s model list is loaded directly from Pi's `models.json` config file). Private chat supports Orca-style multi-session tabs (open multiple independent AI chats and CLI terminal tabs per Bot, double-click to rename, and toggle side-by-side split panes) with a compact model picker synced with the bot details; group chat has no model picker.
- Group settings let you stage changes to the logo, name and membership, then save or cancel them. Groups have no model selector or configurable message rules; only mentioned member Bots receive a routing preview.
- New group messages mentioning `@Bot` let you choose the group context carry-over scope (`since last turn`, `recent 6`, or `all`), display an expandable route & context snapshot preview, and let you open a dedicated Orca-style handoff tab inside that Bot's direct workspace. No CLI is started and no reply is generated.
- CLI terminal tabs are always available for every Bot via the `+ 新会话` menu (`AI 对话` / `CLI`), with no opt-in switch required. The terminal view currently shows a disconnected placeholder. Contextual code-document buttons (`FileCode2`) beside prototype features (adapter/model, terminal, multi-chat tabs, group routing, SOUL/MEMORY, and skills/permissions) are **prototype-only developer notes**. They must not be implemented or shown in the production desktop app; keep the implementation decisions in [../docs/DEVELOPMENT.md](../docs/DEVELOPMENT.md) instead.
- Bot identity, SOUL.md/MEMORY.md draft text, conversations and messages persist in this browser's localStorage, not on disk as Pi session or Markdown files.

This is **not yet** an Electron app or a functional agent integration. Pi RPC, other CLI adapters, permissions, actual PTY terminals, scheduling, worktrees, skills, session recovery and cross-bot execution are not implemented.

Avatar presets are generated locally with [boring-avatars](https://github.com/boringdesigners/boring-avatars) (MIT). Bot accessories use [Lucide](https://lucide.dev/) icons with local CSS styling. The Guardian group logo is provided for this prototype.
