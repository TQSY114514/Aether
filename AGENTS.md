# AGENTS.md

Telegraph style. Read this before touching the repo. It is the project
constitution for human and AI contributors alike — what lives where, what the
hard rules are, and where to look before changing anything.

## What this is

Aether is a local-first, multi-model desktop AI workbench (Electron + React/TS
+ zustand + Tailwind + better-sqlite3). The product is a single-developer app
that treats the LLM provider as a pluggable backend and keeps all user data on
disk. It is a chat client, an agent workbench, and an extensibility platform
(skills / MCP / hooks / local gateway / CLI) in one.

## Start

- App code lives under `app/` (`app/src` renderer,
  `app/electron` main). Do not create a second app tree.
- Run: `start.bat` at repo root, or `cd app && npm run build && npm start`.
- Build installer: `cd app && npm run build:win` (note: host AV may remove the
  unpacked `electron.exe` during packaging — see README).
- Replies / refs use repo-root paths: `app/electron/ipc/chat.handler.js:53`. No
  absolute `D:\` paths in docs or comments meant for public consumption.

## Architecture map

- **Roadmap / 方向**：见 `docs/roadmap.md`（2026-08 外部评审提炼，含 P0/P1/P2 优先级与"明确不做"清单；改动前先对齐优先级）。
- **Renderer** `app/src/`: `store/index.ts` (the big zustand store — all state +
  actions; `store/listeners.ts` isolates `subagentsByMessage` per session via
  `_subagentsBySession`, and `store/sessionSlice.ts` guards async switches with
  `_selectSeq`), `components/` (`chat/`, `sidebar/` incl. `SidebarFooterNav.tsx`,
  `workspace/` incl. `WorkspaceRail.tsx` persistent 38px Activity Rail +
  `OverviewPanel.tsx` / `OverviewSections.tsx` / `overviewHelpers.ts`, `ui/`),
  `pages/` (chat/model/memory/settings/…), `utils/` (i18n generated from
  `gen-i18n.js`, theme, markdown). `index.css` defines unified motion tokens
  (`--ease-out`, `--ease-in-out`, `--ease-drawer`, `--dur-*`).
- **Main** `app/electron/`: `database.js` (better-sqlite3 data layer, WAL
  mode), `ipc/*.js` (one handler module per domain; `git.handler.js` exposes
  async `git:prs` with trusted `gh` lookup and `isAuthorizedWorkspace`), `main.js`
  (window + handler registration), `preload.js` (contextBridge surface — the IPC contract).
- **LLM layer** `app/electron/llm/`: `providerAdapter.js` (dispatch by
  `provider.api_format`) → `openaiAdapter.js` / `anthropicAdapter.js` /
  `responsesAdapter.js` (all streaming paths use resettable `streamTimeout.js`
  `createIdleTimeout` — 120s idle, 30min max cap). `toolLoop.js`
  (Plan→Act→Observe), `toolResultMiddleware.js` (redact+truncate 120k + disk spill),
  `providerTopology.js` (endpoint classification, `<available_providers_and_models>` XML injection, zero-waste TTFT probe),
  `subagentSupervisor.js` (`SubagentLiveBuffer`, `smart_window` spawn, 60s default `stallTimeoutMs`, authoritative `parentSessionId`/`childSessionId` event tagging, O(1) `peekSubagentStream`, state-inheriting `hot_swap_model`),
  `sessionContext.js` (CWD-first `session.cwd || process.cwd()`), `projectInstructions.js` (cascading `AGENTS.md` discovery),
  `reasoning.js` (thinking-effort param shapes), `toolArgs.js`,
  `backgroundTasks.js` (Feature A task manager: queue/priority/retry, persisted
  in the `agent_task` table, crash-recoverable via `restorePendingTasks`).
- **Execution backends** `app/electron/exec/`: `backend.js` (registry +
  contract `execute/status/terminate/pause/resume`), `localBackend.js` (spawn),
  `dockerBackend.js` (docker CLI sandbox), `sshBackend.js` (remote). Assembled
  once in `exec/index.js`; unknown ids fall back to `local`.
- **Language packs** `app/electron/languages/` — zero-dep, Electron-free
  registry (`registry.js` / `detect.js` / `toolchain.js` / `outputParsers/` +
  9 packs under `packs/`). Included in `app/package.json` `files`. Extended
  native-bridge tools (`python_exec`, `wasm_plugin_run`, `gateway_sidecar`)
  stay outside `CORE_10_TOOLS` and default off behind feature flags.
- **Tools** `app/electron/tools/registry.js` (built-in tools, `risk: safe|dangerous`).
- **MCP** `app/electron/mcp/`: `client.js` + `manager.js` — external stdio tool
  servers; their tools merge with built-ins via `getMergedTool(s)`.

## Terminal TUI & SDK (aether-evolution)

- **TUI** `app/tui/` — Ink v5 交互终端（`aether tui`）。局部 `package.json`
  `{"type":"module"}`，组件一律 `react.createElement` 手写（Node 不原生加载
  `.jsx`，且不引入 bundler/loader 依赖 —— 见 issues/ISSUE-01）。纯逻辑放
  `reducer.js` / `keymap.js` / `toolCards.js` / `rollback.js` / `allowRules.js` /
  `sessionCommands.js`，全部可单测；入口 `index.mjs`（Node ≥ 22 自检 + `--smoke`
  状态机驱动）。TUI 不允许 `require('electron')`。
- **SDK** `app/electron/sdk/` — Electron-free 聚合（`aetherai/sdk` exports 子路径）：
  `runAgent` / `openDatabase` / `resolveProviderModel` / `taskDbAdapter` /
  `memory` / `classifyAgentMode` / `rpc` / `sessionContext`。任何被 SDK 聚合的
  模块必须保持 Electron-free。
- **RPC** `app/electron/llm/rpc/` — JSONL 帧协议（`--mode rpc`）。方法宿主显式
  标注在 `server.js` 文件头，禁止另起炉灶重复实现既有业务。
- **i18n 刻意例外**：TUI 的 en/zh 双语文案模块**不入 i18n-en-base 管道**。
  理由：终端多语言收益低，为 TUI 全量铺 15 语言管道不划算。桌面/CLI 用户可见
  字符串仍必须走 i18n base 键（惯例不变）。
- `app/scripts/smoke-rpc.js` 与 `app/scripts/boot-smoke.js` 是 CI 冒烟入口
  （scripts/ 目录在 .gitignore 但脚本被 force-add 跟踪，新脚本同款处理）。

## Hard rules

- **IPC contract is three files**: a handler in `ipc/`, its exposure in
  `preload.js`, and its type in `src/env.d.ts`. Changing one means updating all
  three. A handler that takes params the preload doesn't forward, or returns a
  shape `env.d.ts` doesn't declare, is a bug.
- **SQLite via better-sqlite3**: native driver, WAL mode, synchronous API
  running on the main process's single thread (serialized by construction — no
  cross-handler write races, but long queries block everything: keep hot reads
  indexed). `db.exec()` is for DDL/migrations only; every parameterized read or
  write must be `db.prepare(sql).get/all/run(...)` with `?` bindings. The
  sql.js-era `allRows()` wrapper and `saveDatabase()/flushDatabase()` no-ops
  still exist as compat shims — new code does not need them. `lastInsertRowid`
  may come back as a BigInt from better-sqlite3; `Number()` it before persisting.
- **Main-process changes require full restart**: `electron/` files are not
  hot-reloaded. The renderer rebuilds via `npm run build`, but the main process
  only picks up changes on a clean app restart (including tray). If a fix
  "doesn't work", confirm the user fully restarted.
- **Tools are permission-gated**: `risk: 'dangerous'` tools require confirmation
  in `ask` mode and are blocked in `plan` mode. Never add a mutating tool as
  `safe`. Tool results pass through `toolResultMiddleware` before reaching the
  model — never bypass it.
- **No secrets in source**: API keys, the DB, background image, and chat history
  live in `%APPDATA%/aetherai/` at runtime, never in the repo. `.gitignore`
  excludes `*.db`, `background.img`, `.env`, `dist/`, `node_modules/`. Before
  any commit, assume the repo will be public.
- **Feature flags are centralized**: every capability gate is declared in
  `app/electron/featureFlags.js` (key + default + category + description).
  Persistence is the `settings` table under `feature_flag.<key>` — no new
  tables. Read from main via `featureFlags.isEnabled(db, key)`; from renderer
  via `useFeatureFlag(key)` in `app/src/utils/featureFlags.ts`. Set via
  `flags:set` IPC; main-process consumers subscribe to `flags:changed` on
  ipcMain. Unknown keys and missing DB rows fall back to defaults — flags must
  never throw, and shipping a new feature means adding one registry entry.
- **i18n is generated**: base keys live in `app/src/utils/i18n-en-base.json`
  (+ `i18n-translations.json`); `gen-i18n.js` produces `i18n.ts` for all 15
  languages. Don't hand-edit `i18n.ts`. New user-visible strings → add to
  `i18n-en-base.json` (zh + en at minimum) then regenerate. The `t()`
  placeholder syntax is `{0}` (positional); the generator wires the replace fn.
- **Storage is SQLite**: settings, sessions, messages, providers, models,
  personas, memory, arena votes, model scores — all in `aetherai.db`. The only
  file-on-disk exception is `background.img` (too large for a TEXT column).
  Don't add JSON/JSONL sidecar stores for runtime state — graph memory belongs
  in the `kg_nodes`/`kg_edges` tables. (The old `memoryGraph.js` JSONL module
  was dead code and has been removed; do not revive that approach.)
- **UI must not look AI-generated**: every visual decision in `app/src` must be
  intentional per `docs/ui-design.md` — no indigo/violet/purple gradients, no
  `bg-clip-text` gradient headlines, no reflexive glassmorphism, no oversized
  card corners or colored glow shadows, no emoji iconography, no `→` glyphs in
  copy. New UI ships with all interactive states (hover/focus-visible/active/
  disabled) and a `prefers-reduced-motion` fallback. A generated UI that reads
  as a template is a bug, not a style.

## Known pitfalls (condensed)

- `.js` under `app/electron` is plain CommonJS. No TS type annotations (`: string`, `as X`) and no `import`/`export`: Node's CJS loader throws `SyntaxError`. Deleting a trailing `module.exports` turns `require()` into `{}` and kills LLM/IPC paths.
- Electron APIs (`protocol.handle`, `session.defaultSession`) only after `app.whenReady()`. `nativeImage.createFromDataURL` is removed in Electron 43, use `createFromBuffer`. One IPC channel = one `ipcMain.handle`; a duplicate throws and aborts the whole registration chain in `main.js`.
- DB: `db.exec()` is DDL-only; parameterize every query with `prepare()...` and `?` bindings. `CURRENT_TIMESTAMP` is UTC, use `localNow()`. `lastInsertRowid` BigInt, `Number()` it. Windows Defender can lock the .exe during electron-builder (EPERM), retry or build portable.
- Testing & IPC gates: `vi.mock` does not intercept nested CJS `require()` inside `app/electron/` (hook `Module._load` when mocking internals). Keep `preload.js` top-level namespaces at 2-space indent or `check-ipc` fails to parse them.
- npm publish whitelist: `app/package.json` `files` does NOT auto-follow `require()` across directories. Any new top-level `require('../<dir>/...')` inside `app/electron/llm/` or other published modules must add `electron/<dir>/` to `app/package.json` `files`.
- Security & streaming invariants: path-containment checks must resolve symlinks via `fs.realpathSync` (lexical `path.resolve` alone is bypassable). Stream parsers must branch on event `type` independently of `text` truthiness so empty-payload `done` signals aren't dropped.
- Subagent & sandbox invariants: shadow workspace tracking map is `_sessionShadowOrigins` (not `_shadowOrigins`); reject `/cd` while `_isShadowActive(sid)` is true, and pass `sessionId` to `_isWorkspaceRootEnforced(sid)`. Non-idempotent spawn tools (`spawn_subagent`) must set `noRetry: true` and use `ctx.sessionSignal` (not per-attempt `attemptCtrl.signal`) so early `smart_window` returns stay abort-linked without duplicate spawns on timeout. 影子 Git 仓库必须绑定 `(sessionId, workspaceRoot)` 复合哈希物理隔离，严禁跨工作区复用 bare repo 导致索引污染；补丁与外部 CWD 入参必须经 `isDangerousRoot`、`hasUnsafeWindowsPrefix` 与 `isSensitivePath` 严格校验。
- 评价或对比现有 UI 风格前,先完整读 `app/src/utils/theme.ts`(6 套主题:light/dark/blue/retro/metalheart/postdigital + auto,`retro` 为古典米色/古金)并确认用户当前所用主题;禁止凭 grep 前几行色值下结论。未渲染验收的判断要标明"仅依据代码,未看实际界面"。
- Theme CSS tokens: UI components in `app/src` must use existing theme CSS vars (`--bg-secondary`, `--border`, `--accent`, `--text-*`) — never fixed Tailwind color palettes or undefined tokens like `--bg-tertiary`.
- IPC & 工具入参防御性断言：范围敏感接口（如 `memory:consolidate`）必须显式拒绝顶层数组（`Array.isArray(opts)`）及非字符串范围键，严禁因未捕获的非法入参静默退化为全量/全局破坏性操作。
- 文本行号与引用断言陷阱：依据内容计算文件总行数时（如 `findingsLedger` 的 `verifyCitation`），使用 `split(/\r?\n/)` 必须处理文件尾部换行（`content.endsWith('\n')` 时扣减 1），避免末尾空串引发 off-by-one 导致有效行被拒或伪造行越界通过。
- 全屏模态与祖先包含块陷阱：具有 `position: fixed; inset: 0` 的模态浮层/全屏灯箱严禁直接挂载在带有 CSS `transform`、`animation`（如 `message-enter`）或 `filter` 的组件容器内（祖先变换会创建 Containing Block 导致 `fixed` 视口脱轨），必须通过 `createPortal(..., document.body)` 传送到顶层挂载。
- 画布缩放与手势交互铁律：图片/画布检视器缩放必须以光标为物理锚点（Focal-Point Zoom），原生挂载 `{ passive: false }` 隔离底层滚轮；拖拽与连续滚轮期间必须切为 `transition: none` 以免产生 75ms 输入延迟；平移判定须通过 Ref 绝对坐标过滤（位移 > 3px 屏蔽 click 冒泡），并动态计算视口安全边界防止图片被甩出屏幕。
- 主题切换过渡抑制：`applyTheme()`（`app/src/utils/theme.ts`）通过 `.theme-switching` 屏蔽过渡；强制 style flush（`getComputedStyle`）必须在写入 `data-theme` 与新 CSS 变量**之后**、双 `requestAnimationFrame` 移除类之前执行，且连续切换需取消上一轮 pending rAF。
- New built-in tools & feature flags: every tool in `app/electron/tools/registry.js` MUST have a `TOOL_AXIS` entry in `app/electron/llm/capabilityPolicy.js` (`test/capabilityAxisContract.test.js` enforces this); new feature-flag descriptions need `settings.flags.desc.<key>` in `i18n-en-base.json` AND `zh-CN`/`zh-TW` entries in `i18n-translations.json` before running `node src/utils/gen-i18n.js` (`prompt-perf-i18n.test.ts` only checks keys already present in `i18n-en-base.json` plus literal `t('...')` calls; `FeatureFlagsCard` looks the description up dynamically — ``t(`settings.flags.desc.${flag.key}`, flag.description)`` — so omitting all three passes the test and the row/tooltip render the raw key `settings.flags.desc.<key>`: `t()` falls back to the key itself and only uses extra args for `{0}` placeholder substitution, not as an English fallback).
- Extended-tool feature-flag gating must cover all 4 surfaces: `call_extended_tool` dispatcher, `toolsPayload()`, `mcp/manager.js:getMergedToolsPayload()`, and the tool's own `run()` (while still permitting `stop` for an already-running sidecar after toggling its flag off).
- Mode & trust fail-closed traps: `normalizeAgentMode('auto')` returns `'act'` (same as `'ask'`/`'act'`), so Docker/auto-only checks must inspect raw `String(ctx?.agentMode || 'act').toLowerCase()`. `isWorkspaceTrusted(db, root)` returns `true` when `db` is absent (`sandbox.js:284-287`); repo-controlled executable/override loaders (`.aether/config.json` `toolchain`/`lsp`) must explicitly fail closed when `!db || typeof db.getSetting !== 'function'`.
- Runtime/store traps from PR #170/#171: inside `ipc/toolLoopCallbacks.js` `applyPreset`, check `persistedRules.has(ruleId)` (there is no `this.list()` method; an empty `catch` silently lets `INSERT OR REPLACE` clobber `deny`/`ask` rules). `goGateway.js` `GoGatewayHandleV2` rejects extra fields like `child` (TS2353) — keep liveness in a `WeakMap` and check `child.signalCode === null` alongside `child.exitCode === null`. Keep `**/test/fixtures/**` excluded in `app/vite.config.ts` so `node:test` fixtures are not collected as Vitest suites.

## Before changing X, read Y

- Before changing chat send/stream → read `ipc/chat.handler.js` AND
  `store/index.ts` `sendMessage` AND `components/chat/ChatWindow.tsx` (the
  chunk listener) — all three coordinate the stream.
- Before changing tools → read `tools/registry.js`, `llm/toolLoop.js`, AND
  `llm/toolResultMiddleware.js`. A new tool needs `risk` set correctly.
- Before changing the IPC surface → read the handler, `preload.js`, AND
  `src/env.d.ts` (see hard rules).
- Before changing themes/background or writing UI → read `utils/theme.ts` (it
  sets CSS vars including `--content-bg`) AND `App.tsx` (background layer +
  main container) AND `DESIGN.md` + `docs/ui-design.md` (Fluent 2 / Carbon
  spacing & anti-AI-slop rules; built-in skill `app/skills/ui-design/SKILL.md`).
- Before changing DB schema → read `database.js` `initDatabase` (CREATE TABLE)
  AND the `addCol` migration block. Add new columns there so old DBs upgrade.
- Before reviewing any change (自审或评审别人的改动) → read `docs/review-checklist.md`. The checklist lists the complexity
  in this repo that is deliberate, so a generic reviewer does not propose
  deleting it.
- Before changing subagents / nesting / supervision → read `docs/subagents.md`.
- Before changing compaction / spills / FindingsLedger → read `docs/context-management.md`.
- Full doc index → `docs/README.md`; release & tagging gate → `docs/releasing.md`.
- **Read-time Maintenance**: if you spot a stale comment or doc while working on a change, fix it in the same PR rather than deferring it. Keep docs lightly layered: Spec (intent/invariants), Doc (current implementation), Note (trade-off rationale).

## Verification

Two lanes. Use `check` while working; `build` only when a step needs a real
artifact.

- **Fast gate (~65 s, everything below passes today):** `cd app && npm run check`
  = `check-ipc` (handler / `preload.js` / `env.d.ts` three-file contract) →
  `check-deps` (main-process externals declared) → `check-architecture`
  (SDK/TUI Electron-free, mutating tool risks, middleware, SQLite storage, CJS purity) →
  `check-ui-tokens` (anti-AI-slop gradients, legacy `hsl(var())`, 650-line component ratchet, no `transition-all`) →
  `check-hygiene` (zero orphaned UI components, renderer contextBridge isolation, zero token leak) →
  `tsc --noEmit`.
- **Full build** `cd app && npm run build` runs those same five gates, then
  `vite build` + `build-icons.js` + `electron-builder` (it produces an
  installer — minutes, not seconds; do not reach for it to check a type error).
- **Unit / smoke / visual audit:** `npm test` (vitest), `npm run smoke:boot`, `npm run smoke:rpc`,
  `npm run test:e2e` (spawns the real Electron against `app/dist` on a throwaway
  user-data dir; needs a build present, otherwise it SKIPs), `npm run audit:ui`
  (headless Chrome multi-theme screenshot audit over `app/dist`).
- **Not covered by static gates:** visual hierarchy, spacing, contrast, and whether
  an interaction state actually renders. `check-ui-tokens` is a string matcher,
  not a renderer. Unless you actually inspected `npm run audit:ui` screenshots,
  say "静态闸门通过，视觉未验收" rather than implying otherwise.
- `node -e "require('./electron/ipc/<file>')"` from `app/` to sanity-check a
  main-process file loads (catches undefined refs like the `logTitle` crash).
- After a renderer change, restart is not required (dev server / rebuild). After
  a main-process change, full restart IS required.
