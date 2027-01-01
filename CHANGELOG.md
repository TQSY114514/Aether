# Changelog

All notable changes to AetherAI are documented here.

## [Unreleased]

### Added

- **Alma Inbox, FileSummaryDeck Fold & External Sessions (#194):**
  - Added Alma-inspired inbox interactions, collapsible `FileSummaryDeck`, and external session viewing.
- **Polyglot Bridge & Expanded `checkJs` (#197):**
  - Added `localGateway.getSidecarStatus(db)` (gated by `gateway.sidecar`), expanded `tsconfig.electron.json` coverage (`toolCache`, `findingsLedger`, `microcompact`, `toolResultMiddleware`), and added `app/test/polyglotBridge.test.js`.
- **Native Binaries & Startup Polish (#188, #191):**
  - Bundled native binaries, lazy-loaded i18n locale chunks, and added `powerSaveBlocker` integration.
- **Documentation & Governance (#200):**
  - Added `CODE_OF_CONDUCT.md`, `docs/README.md`, `docs/subagents.md`, `docs/context-management.md`, and `docs/releasing.md`.
- **Harness Evolution & Guardrails (#201–#204, #206):**
  - Added `agent.runtimeGuardrails` (vertical subagent reporting, `tailCount=12` compact reads, `$1.00` hard spend cap, allowed models, atomic task claims via `claimTaskAtomic`, `chat:permissions:dry-run`, `PermissionRulesDryRun`, and `aether rules check` CLI).
  - Added `agent.oracleAndBlindReview` (`consult_oracle` extended tool gated across all 4 surfaces, cross-family ELO resolver with removed-pin fallback, blind diff review, persistent finding dismissal via `review:dismiss-finding`).
  - Added `arena.evolutionLoop` (`inferVerifyCommands`, `runEvolutionLoop`, dual-judge simplicity ranking, shadow bare-repo candidate ref archiving, `EvolutionLoopModal`, and `/evolve`).
  - Added `ux.sessionInsights` (`session:insights`, `session:digest`, `SessionInsightsModal`, `/insights`, `@session:<id>` digest expansion, `DiffChaptersView` Guided Diff chapter view, and Dream consolidation snapshot history/rollback in SQLite `settings`).

### Changed

- **Context Horizon & Prompt Cleanup (#196):**
  - Added local microcompact at 78% before LLM compaction at 90% and wrap-up budget nudge at 95% (`budget:wrap_up`).
  - Wrapped background task notifications in `<external_task_result>`, injected before user steering, and sanitized `content_filter` retry stubs.
  - Isolated disk spills under `os.tmpdir()/aether-spills/<sessionId>/` with 24h TTL and symlink-safe cleanup.
  - Hardened `FindingsLedger` (cap 30, `realpathSync.native`, line-boundary truncation) and removed dead modules (`llm/cleanup.js`, `evolution/schemas/capsule.js`, `evolution/schemas/gene.js`).
- **UI Tokens & Motion Cleanup (#198):**
  - Unified `--z-*` layering tokens, aliased legacy motion tokens to canonical `--dur-*`/`--ease-out`, removed duplicate hardcoded blue focus ring, dropped redundant `!important`, and added `motion-reduce:` fallbacks in `EmptyState.tsx`.

### Fixed & Hardened

- **Subagent Isolation, Nesting & CI Fixes (#195):**
  - Enforced `MAX_SUBAGENT_DEPTH = 2`, `MAX_ACTIVE_PER_ROOT = 8`, fail-closed `callerSessionId = null` across peek/transcript/intervene IPC and registry tools, `canAccessSubagent` ownership checks, per-loop cwd-scoped `toolCache`, and `PermissionDialog` focus handling.
- **Security Audit & Dependency Fixes (#192, #193, #205):**
  - Applied security audit hardening and fixed `asar3` / `glob7` / `brace-expansion` dependency issues.
  - Hardcoded `shell: false` in `app/electron/tools/exec.js` (`runCommand`), rejected truthy `opts.shell` (resolving CodeQL #167), and upgraded `github/codeql-action` to `@v4` in `.github/workflows/codeql.yml`.
- **Live Wiring & Dead-Feature Audit Fixes (#199):**
  - Fixed broken requires in `app/electron/tools/registry.js` (`review_code` with `realpathSync`, workspace/sensitive checks, and `applyMiddleware` redaction; `debug_loop` capped to 1 cycle until inter-cycle edits exist), restored `visualVerifier` project allowlist & `applyMiddleware`, fixed `toolLoop` flag checks & `wsRoot`-scoped `repoMap`, fixed `replay.recordPattern` `NaN` count & ISO UTC ordering, `agentCore` single-loop empty `done` event (while suppressing premature child `done`), `orchestrator` topological labels, `FeatureFlagsCard` `t()` placeholder clobbering, `MemoryEvolutionDomain` `pendingTraces`, `undoLastAction` `sessionId`, `ChatInput` drag-overlay portal, and `ArenaPage` listener cleanup.

## [1.2.1] - 2026-11-29

### Fixed & Hardened

- **`run_command` 取消语义加固 (#146):**
  - 修复 Windows 冷启动时 `spawn()` 被 AV 扫描阻塞、abort 事件在监听器注册前丢失，导致取消失效或测试超时的问题：注册监听后立即复查 `signal.aborted`。
  - 流式执行在 `close` 与 abort 竞速时按 `AbortError` 拒绝；被终止进程保留 `exitCode: null`，不再被 `code || 0` 伪装成成功退出。
  - 早期取消不再遗留 timeout 定时器，避免稍后对可能复用的 PID 调用 `killTree`。
  - Docker 后端接收 `AbortSignal`，取消时终止并清理容器，不再跑满超时。
  - 回归测试改为“收到首个 chunk 后取消”，安全计时器触发即失败，并在 `afterEach` 恢复 `Module._load`。

## [1.2.0] - 2026-11-28

### Added

- **Unified Inline Steps Card & Collapsible Activity Timeline (#142):**
  - 智能体执行过程收敛为统一的 `AgentTimeline` + `InlineStepsCard`：流式内联步骤卡、`Worked for Xm` 折叠摘要、完成/失败状态与逐步跳过/重试，时间线内工具结果支持多图画廊与键盘放大；移除 `AgentTaskDeck` / `TaskCard` / `AgentPlanTrace` 旧组件。

- **YOLO Mode & Soft-CWD (Unjail Workspace) Runtime (`Plan / Act / YOLO`):**
  - `toolLoopUtils.js` 保留 `'yolo'` / `'unrestricted'` 为独立的 `'yolo'` 规范模式，`trustEngine.js`、`toolLoop.js` 与 `permissions.js` 支持显式选择 `YOLO` 后免弹窗高速执行，同时保留系统盘擦除拦截、系统关键目录保护与 `prePushGuard` 密钥扫描。
  - 移除 `outside_workspace` 弹窗拦截，在 `sandbox.js` / `registry.js` 落地 Soft-CWD：工作区路径作为起始上下文提示，常规用户目录可无缝读写与切换，同时严格保持 `isDangerousRoot` / `isSystemCriticalDir` / `hasUnsafeWindowsPrefix` / `isSensitivePath` / `hasDangerousExtension` / `isReparsePoint` 守卫，并为 `fileScanner.js` / `repoMap.js` 增加盘符根与 `~` 目录遍历熔断。

- **Composer Ghost Text, Tab Completion & Idle Prompt Prediction (输入灰字提示与 Tab 补全):**
  - 新增 `GhostTextMirror` 与 `ghostCompletion` 引擎：支持斜杠命令后缀补全、`/mode`/`/effort`/`/role` 离散参数链式补全、`@`/`#`/`!` 引用后缀预览以及当前会话历史用户消息前缀灰字复现；严格防抖竞态与中文 IME `isComposing` 保护，`Tab` / 文末 `ArrowRight` 一键采纳。
  - 新增默认关闭的 `composer.nextPromptPrediction` Feature Flag 与 `chat:predict-next` IPC：开启后在助手回复完成且输入框为空时异步预测下一轮建议提示。
- **Basic Chat Ergonomics, Lightbox Wiring & Settings/Sidebar Polish (基础聊天体验与工作台打磨):**
  - 全链路打通 `ImageLightboxModal` 点击放大至 Markdown 图片、流式输出、时间线与浏览器/工具截图（修复多图覆盖、真图片剪贴板复制、1:1 比例与安全本地图片路径预览）。
  - 前端接入后端 FTS5 全文搜索（`Ctrl+K` 全局跳转 + `Ctrl+F` 扩展匹配思考与工具输出）、任意楼层 `regenerate(messageId)`、非破坏性「编辑并分支」、引用回复、`/export` 与侧边栏 Markdown 导出、纯文本复制及队列附件保留。
  - 侧边栏会话列表接入 `@tanstack/react-virtual` 虚拟滚动；设置页新增 Feature Flag 安全模式/完整模式预设面板，拍平嵌套滚动并补全 `FirstRunWizard` 交互式默认模式选择与多语言本地化。

### Fixed & Hardened

- **CWD Roaming & Persona Settings Review Fixes (#139):**
  - 会话目录切换与 Persona 写入改为先校验/提交目录再落库，失败不再留下「前端已切换、后端仍旧」的半写状态；删除 Persona 时先清理默认引用，删除失败可恢复，删除成功后的列表刷新失败不再写回已删 ID。
  - `@`/`#`/`!` 引用补全对含空格名称自动加引号；POSIX 路径比较不再把尾部反斜杠吞掉；补齐会话切换期间的 SOUL 加载竞态保护与对应单测。

- **Send-Path Freeze, Runner-Up Review & Core Runtime Hardening (发送/主进程卡顿与 PR #143 审查修复):**
  - 消除每次 `chat:send` 的主线程 DPAPI 密钥解密风暴（新增有界解密缓存与非解密元数据查询），移除阻塞首字的 `autoMemory.recall` 同步等待与并发抢占，异步化 `codeUnderstanding` / `repoMap` / `checkpoints` Git 快照、`main.js` 静态资源服务、`backgroundReview` 文件读取及 `fileScanner` 全局并发信号量控制；为 `chat:tool-stream` 增加 50ms leading 批处理，将 `mcpManager.connectAll` 改为并行连接，并在 `shadowGit.js` 合并配置写入与批量 `ls-files` 探测。
  - 修复 `database.getRunnerUpModel` 将 embedding / reranker / whisper / tts / dall-e 等非对话模型误选为第二名复核模型的缺陷，并为 `toolLoop` 复核请求增加 8s 超时 `AbortController`；修复 `system.handler.js` 远程图片抓取改用流式字节计数越界即断、`readFileSliced` 单行 >64KB 与超长行内存边界、`getMemories`/`getMemoriesScoped` 参数化 `LIMIT ?`、`chat:predict-next` 跳过禁用 Provider、`compaction` `force=true` 严格预算裁剪、POSIX 进程组 `detached` 清理与 `runCommandStreaming` 超时兜底结算。
  - 新增 SQLite 复合索引、`db.startup_backfill_v1` 冷启动整理去重标记与 `knowledgeGraph.searchGraph` 有界查询；`checkpointManager` 改按步数/Token 增量保存。
- **Agent Protocol, Tool & Compaction Reliability (协议、工具与压缩可靠性修复):**
  - 修复 `anthropicAdapter` 多工具并发结果未合并进单条 `user` 消息导致的 400 报错；修复 `read_file` 先截断 64KB 再切片导致的后半段不可读及 UTF-8 跨块截裂问题；为 `run_command` 绑定 `AbortSignal` 秒级 `killTree` 并标记超时 `noRetry`。
  - 修复 `compaction.js` 将整次摘要请求与 3s 连接超时竞速的假超时 Bug，重构保留策略以维持 `tool_call`/`tool_result` 成对与时间序，加入图片 Token 计价；适配器改用 120s chunk 空闲重置超时与按需 `stream_options`；去掉系统前缀分钟级时间并稳定 KV-Cache。
  - 修复 `ChatInput` 中文输入法 `isComposing` 回车误发与 `Ctrl+Z`/`Ctrl+K` 冲突，为无模型/发送失败补充明确 Toast 提示，并为 `/clear` 补充确认弹窗。

- **Super-Harness Upgrades: LSP Semantic Radar, Fast Syntax Guard, Process Tap & Shadow Rollback (#134):**
  - **LSP 语义雷达激活与降级**：默认开启 `lsp.full`，修复 `find_symbol` 调用不存在方法的问题（改用 `lsp.searchWorkspace` 并支持 Rust/Go/Python/JS 语言推断），重构 `lsp_definition` / `lsp_references` / `lsp_diagnostics` / `lsp_code_actions` / `lsp_rename` 入参 Schema 与正则/语法检查优雅降级，并修复 `grepWithRipgrep` 漏传 `pattern` 及相对路径基准错乱问题。
  - **毫秒级内存语法看门狗 (`fastSyntaxCheck`)**：基于 Node 内置 `JSON.parse`（含 `tsconfig*.json`/`jsconfig*.json` 注释与尾逗号 JSONC 剥离）、`vm.Script`（含 `#!` shebang 与 BOM 剥离）及 `module.stripTypeScriptTypes`（豁免合法 `enum`/`namespace`）提供零外部依赖写后语法校验。
  - **结构化进程崩溃提取器 (`processTap.js`)**：自动解析 TypeScript、Vitest/Jest、Node 运行时、Rust 与 Python 错误定位与根因摘要，接入 `run_command`（含跨平台 shell 修复与 Docker 失败路径）和 `localBackend.js`。
  - **Shadow Git 熔断自动回滚**：加固 `shadowGit.commitCheckpoint` 对未跟踪缺失路径与已跟踪删除的区分处理；在 `toolLoop.js` 中按路径记录首改前基线并在连续修复失败后执行带符号链接防穿越校验的原子回滚。

- **Native Multimodal Image Persistence & In-Bubble Previews (多模态图片原生持久化与富媒体气泡渲染):**
  - 支持直接在输入框粘贴、拖拽或选择单张/多张图片，发送后即时在用户消息气泡中以自适应紧凑网格展示缩略图预览（多于 4 张自动采用 `+N` 截断折叠，杜绝大图铺满屏幕）。
  - 全新上线全功能 Lightbox 画廊式模态查看器（`ImageLightboxModal`）：支持非被动滚轮无级缩放（彻底解决缩放时背景跟随滚动的串扰）、双击 200% 切换、放大拖拽平移、键盘 `←`/`→` 快速切图与一键图片下载保存。
  - SQLite `message` 表新增 `attachment TEXT` 列并支持启动平滑动态迁移 (`addCol`)，图片附件以纯本地数据完整落盘。
  - 分叉会话 (`forkSession`)、会话切换以及应用重启后完整恢复图片附件，无需任何外部图床依赖。

### Fixed & Hardened

- 修复中断生成 (`stopGeneration`) 与加载消息 (`loadMessages`) 的附件反序列化不一致问题，统一由 `normalizeLoadedMessages` 处理。
- 增强乐观更新消息的状态判定，确保存在图片附件时 `attachment.kind` 精确维持为 `'image'`。
- 更新项目文档中的第三方开源致谢（补充 Sourcery、Amazon Q Developer、CodeQL、Vitest、Lucide Icons 等审查与生态项目）。

## [1.1.0] - 2026-11-14

### Added

- **Prefix-Cache-Safe Two-Layer Tool Routing (前缀缓存安全双层路由):**
  - 主 Agent 顶层工具固定为 10 个常驻 Schema（`read_file`, `edit_file`, `write_file`, `grep_search`, `glob_files`, `run_command`, `ask_user`, `session_plan`, `dispatch_subagent`, `call_extended_tool`），彻底杜绝阶段切换导致的 LLM Prompt Cache 抖动，Prefix-Cache 命中率稳定提升至 ~100%。
  - 二级扩展工具通过 `call_extended_tool` 网关转发与并发/权限校验调用，并在 System Prompt 尾部提供精简目录索引。
  - 子代理工具池解耦：`dispatch_subagent` 根据角色能力挂载专属工具子集。

- **Binary Plan / Act Gate & Pre-Write Snapshots (二元 Plan/Act 门禁与写前快照回退):**
  - 砍掉繁琐的 6-Axis 权限矩阵，简化为 `Plan`（只读规划探索）与 `Act`（工作区常规操作默认自动执行）二元模式。
  - 引入写前轻量快照机制（Git 仓库优先调用 `git stash create` 生成树对象，非 Git 目录增量备份至 `.aether/snapshots/<turnId>`）。
  - 内联红绿 Diff 卡片支持右上角一键安全回退；仅对工作区外越权、敏感凭证（`.env*` / `*.key` / `*.pem`）和高危破坏性 Shell 命令执行人工拦截弹窗。

- **AutoMemory Zero-Disturbance Invisibility (AutoMemory 隐形化与零打扰沉淀):**
  - 移除侧栏冗余的独立 Memory 管理页，对话流以极简黑白胶囊展示 `[Memory · X hits]`，点击弹出轻量 Popover 查看命中原因（Why Injected），支持一键移除与「Pin 固定到 AGENTS.md」（内置真实路径防越界守卫）。
  - 自动检测高频复用工作流，对话底部内联提示生成 `SKILL.md` 草稿。

- **Post-Digital Minimalist Consolidated Workbench (后数字黑白工业风工作台):**
  - 一级导航收敛为 3 项主线：`Workspace`（核心对话 + 内联子代理 Deck + 内联 Diff 回退 + 同屏对比）、`Arena`（同屏多模型竞技场评测与基准回放）、`Settings`（统一服务商与配置）。
  - 输入框底栏 HUD 合一：精简为 `[Plan/Act]`、`[主模型]`、`[思考强度 Effort]`、`[Token/费用与一键快照回退]` 4 个纯粹控件。

### Fixed & Hardened

- 修复 Windows CI 环境下 Git 真实物理路径与 8.3 短路径不匹配导致的快照回退跳过问题。
- 修复子代理执行流中解构参数引用异常。
- 加固 `call_extended_tool` 的 Plan/Act 权限门禁、禁用列表检查、串行并发限制与多模态透传。
- 修复 `memory:pin-to-agents-md` 路径穿越校验与技能蒸馏工作区范围隔离。

## [1.0.0] - 2026-11-01

### Added

- **Aether 2.0 Core Architecture Upgrade (全架构跨越升级):**
  - **First-Class Projects Hub & Streamlined Workspace (独立项目中心与极简侧边栏):** 新增全视口独立项目中心（`ProjectPage`），支持项目全局概览、Git 状态监测、内置文件树、运行时预设模型/模式、项目关联会话流与全局工作区矩阵；侧边栏收敛为 34px 极简顶栏卡片，彻底消除设置面板与侧栏多处配置的认知割裂。
  - **In-Place Project Instructions & 3-File IPC Contract (就地项目指令编辑与严密安全契约):** 支持就地创建和编辑 `AGENTS.md` / `AETHER.md`，实现严格的跨平台三文件契约（`project.handler.js` / `preload.js` / `env.d.ts`），内置严密的路径遍历阻断与白名单防护。
  - **Multi-Workspace & 4-Tier Agent Permission Modes (多工作区沙箱与四级安全执行模式):** 全面升级执行权限体系（Ask / Auto / Plan / Bypass），危险操作强制拦截与用户确认弹窗。
  - **Thinking Persistence Migration 007 & Observability (持久化思考链追踪):** 思考链痕迹写入 SQLite，重载与重启不丢失，支持折叠展开与精确毫秒耗时。
  - **Agent Dedicated Browser & Web ACI (受控浏览器沙箱与智能感知):** 基于内置 Chromium 的 Set-of-Marks 视觉语义降维，支持 Agent 自主验证页面交互与控制台自愈闭环。
  - **Hashline Intelligent Patch Engine (Hashline 精准差异应用):** 引入 oh-my-pi 与 roboomp 启发的 Hashline 代码锚定算法，消除大文件改动的幻觉漂移。
  - **Model Arena 2.0 & Starter Benchmarks (模型竞技场与胜者补丁一键应用):** 结构化 SWE-bench 评测与置信度自适应 ELO 评级，支持竞技场胜者方案一键应用至当前工作区。

### Changed

- **Industrial Anti-AI-Slop Design System (去 AI Slop 工业风设计重构):**
  - 清理所有浮夸的紫粉渐变与伪毛玻璃滤镜，严格执行矩形圆角梯度（`rounded-[5px]` / `rounded-[6px]`）；
  - 全站按钮与交互元素补充完整的 `hover` / `focus-visible` / `active` / `disabled` 状态反馈；
  - 实施 650 行巨石组件防线（Ratchet），单文件规模大幅精简。
- **Debris Elimination & Bundle Pruning (无效代码大瘦身):**
  - 彻底清理 23 个废弃历史组件与 4 个孤立无用页面，瘦身超 4,000 行冗余代码。
- **Complete 100% i18n Localization (1,226 词条 14 种语言全量覆盖):**
  - 完善多语言字典，支持动态回退与参数安全格式化，彻底消除点分原生键裸露。
- **Core Dependencies Upgrade:**
  - 升级 Electron 至 45.0.0，升级 React 19，全面加固供应链依赖。

## [0.9.2] - 2026-10-17

### Added

- **Inline Subagent Loop & Live Observability (内联子代理执行流与实时推理):**
  - 在聊天消息中以内联卡片形式直接呈现子代理执行进度与结果，可折叠展开并实时反馈执行详情。
  - 实时推理思考耗时追踪（`Thought for X.Xs`），基于 `requestAnimationFrame` 的流式 Markdown 渲染。
  - 工具调用文件变更徽章（`+X −Y`）与清晰统一的 Unified Diff 预览。
- **Autonomous Self-Evolution & Strategy Memory (自进化策略持久化):**
  - 整合自主学习流至 `STRATEGY.md` 反思机制，新增记忆页面「策略」Tab 管理自进化策略。
  - 沉淀至持久化规则库，并在设置页提供统一学习状态大屏。
- **Lean MCP & Progressive Skills (按需加载与渐进式发现):**
  - 支持按需加载 MCP 工具以节约 Context Window 消耗，引入渐进式技能引用与稳定的 Prompt Cache 桶排序。
- **Interactive UI & Workflow Enhancements:**
  - 旁支提问抽屉（BTW Drawer）、可调控排队队列（QueueDock）、本地 Gateway 配置面板支持外部 IDE 集成。
- **Localization (多语言 100% 覆盖):**
  - 14 种受支持语言全量 100% 键覆盖同步。

### Changed

- **Git diff 安全与质量扫描兼容性修复。** 显式关闭推送前秘密扫描中的 ANSI 颜色，并让 TUI diff 解析器剥离彩色控制序列，避免用户的 `color.ui=always` 配置导致密钥漏报或质量审查结果为空。
- **升级 DOMPurify 至 3.4.16。** 修复上游 DOM XSS 安全公告对应的依赖漏洞。
- **依赖供应链加固。** 升级 `wait-on`、`axios`、`joi`、`undici`、`fast-uri`、`minimatch` 与 `brace-expansion` 的安全版本，并将 Tailwind CSS 迁移至 4.x，消除完整依赖树中的已知漏洞。
- **License: MIT → Apache-2.0.** From this release onward the project is licensed under the
  Apache License 2.0 — see `LICENSE` (full text) and `NOTICE` (attribution). The change adds an
  explicit patent grant, a trademark clause, and a NOTICE mechanism. Versions released before
  the change (**v0.9.1 and earlier**) remain available under the MIT License for everyone who
  already obtained them; only future releases are Apache-2.0.
- **Third-party notices now ship with the product.** `THIRD-PARTY-NOTICES.md` lists every
  third-party component bundled with the desktop app (BSD-3-Clause / ISC / MPL-2.0 / Python-2.0 /
  BlueOak-1.0.0 / MIT) together with its license text. It is included in the npm package and in
  the packaged desktop app.

## [0.9.0] - 2026-09-13

### Added

- **Aether UI/UX V2 Redesign (桌面原生转录流与现代化设计系统):**
  - **Real-Time Markdown Streaming (基于 RAF 节流的实时 Markdown 渲染):** 引入 `requestAnimationFrame` 调度机制，在流式生成期间每帧实时渲染公式、标题、加粗、表格与语法高亮代码块，杜绝主线程卡顿。
  - **Live Thinking & Tool Observability (实时推理思考与工具调用可视化):** `messageId` 状态机强同步，流式期间自动展开 `ThinkingBlock` 并实时展示 `ToolCallBlock`，告别生成后才突现的体验断层。
  - **Transcript Flow Layout (去 AI Slop 转录流):** 全面废除传统 SMS 气泡框与浮夸渐变光晕，采用工整严密的桌面工作台转录流（Transcript）风格。
  - **Pixel-Perfect Windows WCO Alignment (标题栏等高对齐):** 将 Windows 沉浸式 `titleBarOverlay.height` 从 34px 提升至 48px，与全站顶栏 `h-12` 像素级 1:1 贴合，消除系统三键错位与悬停底色断层。
  - **Sidebar GPU Acceleration:** 侧边栏宽度过渡加入 GPU 硬件加速，彻底消除折叠/展开动画卡顿。
- **Autonomous Self-Evolution (全自动静默自进化看板):**
  - 后台静默运转 Hermes Loop + GEP 遗传进化协议反思提炼，每 20 次工具调用轨迹触发一次自主经验沉淀；
  - 移除了繁琐的手动执行与策略单选按钮，升级为单总开关（`skills.selfEvolution`）全局受控；
  - 实时监视 `STRATEGY.md` 规则库与历史进化胶囊（Evolution Capsules）时间线。
- **Settings Page 4-Tab Reorganization (设置页 4 大现代分类 Tab 架构):**
  - 将既有 18 个功能模块重构为 4 大顶级分类 Tab：`通用与外观`、`会话与智能体`、`能力与扩展`、`系统与高级`，消除长卷轴频繁滚动的痛点。
- **Git Worktree Shadow Workspaces (全自动物理隔离影子工作区):**
  - Auto 模式下基于 Git Worktree 在独立物理目录执行变动，分支漂移自动拦截，失败彻底回滚，成功安全合入主分支。
- **2026-09 Honest Self-Assessment Radar (20 款竞品全景自评雷达):**
  - 对标范围扩充至 20 款主流 Agent 工具（新增 Roo Code、Continue、Amp、Gemini Code Assist）；
  - 全量重新渲染 14 种语言的 1000x760 高清矢量图。
- **Sidebar File Tree (侧边文件树):** Browse workspace, copy absolute paths, insert `@reference`.
- **Global Undo / Redo (全局撤销/重做):** `Ctrl+Z` / `Ctrl+Shift+Z` 跨会话撤销与历史恢复。
- **RepoMap ↔ Memory Linkage:** Project map digest written into long-term memory after artifact builds.
- **Three-Step First-Run Wizard:** Smooth onboarding flow surviving provider setup.

### Security & Hardening

- **Expanded security regression suite:** 22 new cases for DNS rebinding containment, Unicode steganography detection, and homoglyph apostrophe prompts.
- **electron-builder China-mirror fix:** Binary downloads backed by mirror configuration for mainland networks.

## [0.8.2] - 2026-09-05

### Added

- **3-Tier Defense Sandbox & Execution Security (三层纵深防御沙箱与执行安全).**
  - Implemented 3-tier defense architecture for tool execution (Tier 1: Read-only observation & inspection, Tier 2: Pre-execution Unified Diff preview with explicit user approval for filesystem mutations, Tier 3: Isolated environment boundary for system-level executions).
  - Dynamic Taint Tracking (`isTainted`): External network content / untrusted inputs (web search, URLs) are dynamically marked with taint status to prevent indirect prompt injection.
  - Unified Diff Previews in Permission Dialog: Granular, line-by-line diff previews for file write, edit, and patch actions directly inside the authorization modal before confirmation.
  - Agent Run Timeline Drawer (`AgentRunTimeline`): Full auditability and post-execution visual inspection of tool parameters, unified diffs, taint markers, and execution timing persisted in SQLite `agent_execution_log`.
- **CJK-Safe Unicode Sanitization & Process Hardening (CJK 友好的 Unicode 隐写防御与边界加固).**
  - Defended against `unicode_hidden` injection attacks (zero-width spaces, BiDi override controls, modifier homoglyphs) while strictly preserving CJK fullwidth punctuation (`，`、`。`、`“”`).
  - Hardened external MCP stdio processes with `sanitizeProcessEnv` to prevent leakage of host API keys and tokens.
  - Webhook & local gateway socket isolation: Enforced loopback binding (`127.0.0.1`) and timing-safe token validation (`crypto.timingSafeEqual`).
- **2026-09 Honest Self-Assessment Radar & 14-Language Anti-Collision Layout (2026-09 诚实自评雷达与多语言防重叠工业级排版).**
  - Comprehensive peer benchmark expanded to 16 leading agent tools across Terminal, IDE/Desktop, and Autonomous platforms.
  - Upgraded SVG layout from 960x740 to 1000x760 with dedicated vertical legend card, 31px safety margins, structured 2-row category matrix, and adaptive text wrapping, completely eliminating text overlap across all 14 supported languages.
- **Narrative & Dual-Mode Positioning Enhancement (双形态架构定位跃升).**
  - Replaced legacy experimental warnings with clear "Two Form Factors, One Brain" architecture narrative (GUI Desktop + CLI/TUI/SDK sharing one SQLite brain and 3-tier sandbox).

### Fixed

- **CI/CD Workflow Compatibility (CI/CD 流水线加固).** Installed official OSV-Scanner binary with standard SARIF upload and updated GitHub Actions labeler to v5 syntax.

## [0.8.1] - 2026-09-04

### Fixed

- **Main Process Startup Crash Fix & Native Glob Migration (主进程启动崩溃根治与原生 Glob 迁移).** Replaced external `glob` dependency with Node.js built-in `fs.promises.glob` (Node >= 22 native support). Eliminates the missing module startup crash in packaged distributions and resolves callback-vs-promise asynchronous incompatibility (`m.slice is not a function`).
- **Production Dependency Verification Gate (生产依赖构建门禁).** Added `scripts/check-deps.js` into the build pipeline to statically audit all `electron/` requires, ensuring all main-process runtime dependencies are strictly declared in `package.json` `dependencies`.
- **Supply Chain Security & Dependabot Remediation (依赖安全加固).** Resolved all high/medium Dependabot advisories by updating overrides (`fast-uri` to 3.1.7, `browserslist` to 4.28.9, `@xmldom/xmldom` to 0.8.15). Fixed OSV scanner action to official `v2.5.1` with standard SARIF upload.

### Added

- **Agent Mode Convergence & Unified HUD (Agent 模式收敛与统一任务看板).** Simplified runtime agent modes (ask/plan/auto/yolo), resolved HUD overlapping, and refined docked task dashboard.
- **Mid-Task Steering & Semantic Undo (任务中途干预纠偏与语义级撤销).** Interactive mid-task steering controls and `/undo` execution rollback.
- **Roadmap P2 & P3 Capabilities (P2/P3 路线图能力落地).** TUI/GUI alignment, Shadow Workspace isolation, Repo Map code indexing, and token usage ledger visualizations on TokenPage.

## [0.8.0] - 2026-08-27

### Added

- **True Character-by-Character Streaming & Thought Process (真·逐字流式打字机与深度思考).** End-to-end character streaming across chat UI and reasoning blocks. Thought processes stream live with foldable collapsible cards, ensuring immediate, low-latency visual feedback for reasoning-heavy models (e.g. DeepSeek-R1, Claude 3.7 Sonnet Thinking, OpenAI o-series).
- **Bubble Tool Cards & Docked Task Deck (气泡内工具卡片归位与输入框吸顶 HUD).** Tool execution cards are now embedded directly within their contextual message bubbles rather than displaced, and the active task dashboard / HUD docks cleanly above the input box for effortless monitoring of ongoing multi-step plans.
- **Parallel Sub-Agent Matrix & Task Execution (多子代理并行矩阵).** Multi-agent execution matrix with live concurrent state reporting, allowing complex sub-tasks to run in parallel with clear progress indicators and aggregated summaries.
- **Staged Tool Routing & Shrink-Retry Recovery (分阶段工具路由与自动恢复).** Enhanced tool routing dynamically manages token budgets; when context constraints are encountered, intelligent shrink-retry recovers without failing the task.
- **Project-Scoped Memory & Docker Safe Defaults (项目作用域记忆与安全沙箱).** Structured memory can now be isolated per workspace/project, and containerized tool execution defaults to non-root safe isolation.
- **Capability Axis Ask Reasons & Arena Metrics Board.** Enhanced permission prompt clarity with granular capability-axis reasons for every gated operation, plus public benchmark and Arena model score tracking.

### Fixed

- **Windows Taskbar & System Tray Logo.** Resolved icon rendering glitches in the Windows taskbar and system tray across high-DPI displays.
- **Strict IPC Contract & Memory Dedup.** Hardened IPC channel integrity between main/preload/renderer and eliminated potential duplicate memory edge insertions.

## [0.7.4] - 2026-08-18

### Added

- **Parallel multi-agent orchestration, now active.** The orchestrator (plan → dependency-aware parallel sub-agents → summary) was implemented but never wired into the main loop; complex requests silently fell through to a single agent loop. It now routes complex requests through parallel sub-agents. Sub-agents inherit the parent's permission mode — in `ask` they can execute but still prompt for confirmation, in `plan` they stay read-only, in `auto` they run autonomously, `yolo` degrades to `auto`. Any orchestration failure falls back to the single loop, so the chat thread never breaks. Gated by `agent.orchestrator` (default on).
- **Experience replay (long-term memory loop).** Successful trajectories are recorded to the `skill_patterns` pool; before a new task, similar past-success patterns are injected back into context (`Experience replay` block) so the agent reuses what worked. Gated by `memory.experienceReplay` (default on).
- **Skill self-evolution wired + GEP capsules loadable.** Repeated tool sequences now auto-draft `SKILL.md` recipes (gated by `skills.selfEvolution`, default on, driven by the cron `skill-autodraft` task), and the GEP evolution engine's capsule output is now scanned by the skills loader — learned evolution strategies finally reach the agent context.
- **Code understanding on by default.** The workspace's structure is persisted into the knowledge graph on each tool-looped turn so cross-session "how does X reach Y" queries work out of the box.

### Fixed

- **Chinese multi-step requests now trigger orchestration.** The planner's complexity heuristic only matched English phrases (`implement … test`, `refactor … then` …), so CJK requests like "重构这个模块，拆成子任务并行处理" always fell through to a single loop. Added Chinese multi-step patterns (重构/拆分/并行/多个文件/子任务/修复…同时…).
- **Chinese experience replay now matches.** The replay similarity used space-tokenized Jaccard, which collapses contiguous CJK into one token and made Chinese pattern matching fail almost always. Signatures now split each CJK character and a Chinese function-word (的/了/时…) stoplist is applied — similar Chinese past-success tasks are now matched and injected.

- **NSIS installer is back.** Releases since 0.5.x shipped only a single exe: the global `win.artifactName` gave both the NSIS and portable targets the same filename, and the portable build (constructed last) silently overwrote the installer. Each target now has its own artifact name matching the README download table — `aetherai-setup-x.y.z.exe` (NSIS, per-user, auto-update) and `aetherai-x.y.z.exe` (portable) — and the NSIS target builds last so `latest.yml` points electron-updater at the setup exe instead of the portable one.
- **npm publish on tag push** now syncs `package.json` with the tag version (0.7.2 never reached npm because the workflow saw the stale 0.7.1 and idempotently skipped); the deprecate step targets the actual previous `latest` instead of a hardcoded version.

## [0.7.2] - 2026-08-18

### Changed

- **README — all 14 languages synced.** The two-product restructure (npm `aetherai` CLI download section, "Two products, one repo" preamble) now lands in every translated README; the SmartScreen trust banner is translated into all languages (was English / simplified-Chinese only); localized download-section anchors fixed (`#download` → per-language anchors); CLI pin example updated to `aetherai@0.7.1`.
- **README.md (English)** — removed the stale "VS Code Extension & Headless CLI" section left behind by the 0.7.1 rewrite (it referenced the deleted `extension/` and `extensions/vscode-aether/` directories).

## [0.7.1] - 2026-08-17

### Removed (BREAKING for users who used the VS Code extension)

- **VS Code extension (`extension/`) — REMOVED.** The CLI-backed variant that spawned `app/cli.js --json-lines` from a chat Webview is gone. Two reasons: (1) the model name "Aether" appears in many other open-source projects and the user-facing extension would have collided in the marketplace; (2) the existing desktop GUI already provides every feature the extension offered (file diff cards, revert, ask selection, etc.) plus a richer agent tool loop. If you relied on the extension, switch to the `aetherai` npm package + a terminal workflow, or use the desktop app's "Open with Aether" context menu.
- **Second extension (`extensions/vscode-aether/`) — REMOVED.** The gateway-backed variant was only used by a handful of users; the desktop app's local gateway (`127.0.0.1:35791`) still ships for browser / external consumers.

### Added

- **`aetherai` npm package** — the headless CLI, Ink v5 TUI, and Electron-free SDK now publish as a single npm package. Install with `npm install -g aetherai` (or `npx aetherai "..."`). The `aether` bin is the same package. Published from the same git tag (`v*`) as the desktop release.
- **`.github/workflows/npm-publish.yml`** — automated npm publish on `v*` tag. Requires `NPM_TOKEN` secret. Uses `--provenance` for supply-chain integrity.
- **`files` whitelist in `app/package.json`** — the npm tarball excludes Electron, the renderer (`src/`, `dist/`), `resources/`, `e2e/`, and the electron-builder config, so `npm install aetherai` doesn't pull down a 100 MB desktop installer.
- **`Two products, one repo` section in README** — explicitly tells users they can install just one of the two artifacts.

### Changed

- **Distribution model** — `aetherai` is now a single repo with two products: desktop (Windows NSIS + portable, GitHub Releases) and CLI / TUI / SDK (npm). Both products share the agent runtime and SQLite session store.
- **`README.md`** — rewritten to lead with the two-product matrix. The "VS Code Extension & Headless CLI" section is gone; "Terminal TUI, RPC & SDK" is unchanged.
- **TUI** — injected context (persona / memory / skills prefixes) is now persisted to the session log, so model-visible content always equals logged content.

### Fixed

- **js-yaml upgraded to 4.3.1** (CVE-2026-59870) and dependabot grouping fixed.
- **Local gateway** no longer leaks internal error details / stack traces to HTTP clients (CodeQL `js/stack-trace-exposure`).
- **Code block line numbers** rendered via CSS `::before` instead of text (no longer copied to clipboard / read by screen readers).

## [0.7.0] - 2026-08-11

### TUI — opencode 级交互重构

- 全屏 alt-screen 终端 UI:Logo、Tokyo Night 配色、消息窗口化渲染、PgUp/PgDn 与鼠标滚轮翻页、placeholder/meta 行
- **opencode 架构对齐**:模式栈键盘调度(`keyHandlers.js`,纯函数可测)、`Shift+Tab` 审批模式循环(`manual → auto-edits → plan`)、plan 模式三选项退出、`Ctrl+X` leader 快捷键(m/n/l/g/r/q)、`Ctrl+P` 命令面板、`?` 帮助屏、`x` 菜单
- 模型选择器(↑↓ 循环/输入过滤/按 provider 分组/当前模型 ●)、会话时间线(祖先链)、rewind 检查点(恢复快照+截断对话)
- 交互修复:真实退格(`\x7f`→key.delete)、移除单字母快捷键(m/q/v → Alt+m/Alt+v)、双击 Esc 退出、斜杠补全(Tab 填入)、命令历史回填、Esc 草稿入历史
- 审批单键 `y/a/n`、只读工具自动放行、`/apikey` 持久化(auth.json, 0600)、键位重绑(`keybindings.json`)、自定义状态栏(`--status-line`)、实时 token 用量(`tok:in/out`)、`/export` JSONL、`/status` 诊断、`/permissions` 规则查看

### 核心可靠性修复

- 三 adapter 请求超时 60s→120s(API 挂起不再无限 spinner)、planning 失败不再静默、推理模型思考过程可见(状态栏)、空回复给出明确提示
- **safeStorage key 迁移**:headless 回退链(环境变量 `AETHER_API_KEY` → `auth.json` → `provider_credential` 明文表)、`npm run migrate-keys` 一键迁移桌面版 key
- 鼠标序列剥离层(CSI 不卡 ink parser)、spinner 降频、`--tui-log` 事件诊断

### 记忆 — Wave 6 (self-evolving memory & code intelligence)

- **LSP workspace API** — new `app/electron/lsp/lspClient.js` exposes a
  single-project LSP client (`lsp_definition` / `lsp_references` /
  `lsp_diagnostics` / `lsp_code_actions` / `lsp_rename`), managed by a shared
  server pool; five `lsp_*` tools wired into the registry behind the `lsp.full`
  feature flag (42 tools total). Degrades to null on defunct servers.
- **Background code review** — `app/electron/llm/backgroundReview.js` enqueues
  a review task into the `agent_task` table after `git_commit`, runs pending
  reviews at app startup (fire-and-forget) using the existing reviewer, and
  persists structured findings. Gated by `agent.backgroundReview`.
- **Code understanding → knowledge graph** — `app/electron/context/
  codeUnderstanding.js` scans a repo (import/require/symbol extraction),
  builds a structural graph and persists it into `kg_nodes`/`kg_edges` (same
  tables as knowledgeGraph.js, SELECT-before-INSERT idempotent upsert).
  Wired via the `memory.codeUnderstanding` flag.
- **Experience replay** — `app/electron/llm/replay.js` records successful
  agent trajectories into the `skill_patterns` pool and injects similar
  patterns back into context for new tasks (word-similarity ranking). Gated by
  `memory.experienceReplay`.
- **Network allowlist policy** — `app/electron/llm/networkPolicy.js` layers a
  host allowlist (`network.policy` / `network.whitelist` settings) over the
  existing SSRF guard; `web_fetch` / `web_search` enforce it progressively
  (only bites once the flag is on AND a whitelist is configured).
- **Plugin SDK** — `app/electron/plugins/sdk.js` factory with
  `registerTool` / `registerSkill` / `registerAgent` / `registerProvider` and
  directory loading (`<dir>/*/plugin.js`, isolation + merge). Gated by
  `plugin.sdk`.
- **Manager orchestration** — `app/electron/llm/orchestrator.js` decomposes a
  complex request via `planning.generatePlan`, executes the plan in
  dependency-aware parallel batches through `subAgent.runParallel`, and
  summarizes the results. Gated by `agent.orchestrator`.

### Infrastructure — Phase 0 (feature flags & observability)
- **Centralized feature-flag registry** — new `app/electron/featureFlags.js`
  is the single source of truth for capability gates: flags are declared once
  (key + default + category + description), persisted in the `settings` table
  under `feature_flag.<key>`, and read through `isEnabled(db, key)`. Unknown
  keys and broken DBs are safe no-ops (defaults apply), so old data and old
  DB files keep working. Shipped with flags for the roadmap: repo-map,
  docker/ssh/cloud execution backends, scheduler queue, worktree isolation,
  background review, full LSP, experience replay, skill self-evolution and the
  plugin SDK.
- **Flags IPC contract** — `flags:list` / `flags:set` handlers in
  `app/electron/ipc/flags.handler.js`, exposed on `window.electronAPI.flags`
  (preload) with types in `src/env.d.ts`; changes emit `flags:changed` on
  ipcMain so main-process consumers react without renderer involvement.
- **Renderer flag hooks** — `app/src/utils/featureFlags.ts` provides
  `useFeatureFlag(key)` / `getFeatureFlag(key)` / `setFeatureFlag()` with a
  cached snapshot kept in sync via the `flags:changed` event.
- **Logger upgrades** — `logger.js` gains a runtime file-logging switch
  (`setFileLogging`, driven by the `debug.fileLog` flag) and an
  `addEntryListener` API that forwards `{level,time,msg}` entries to the
  renderer (`main:log`) when the `debug.logForward` flag is on — the basis
  for an in-app debug/log panel. All existing log call sites unchanged.

### Infrastructure — Phase 1 (execution backends & task scheduler)

- **Execution backend registry** — new `app/electron/exec/backend.js`
  abstracts agent task execution behind one contract
  (`execute/status/terminate/pause/resume`): `localBackend.js` (spawn),
  `dockerBackend.js` (docker CLI sandbox), and `sshBackend.js` (remote).
  Assembled once in `exec/index.js`; unknown backend ids fall back to local.
- **Queue-based task scheduler** — `app/electron/llm/backgroundTasks.js`
  rewritten around a real scheduler: tasks get a `priority`-ordered queue
  with automatic retry up to `maxRetry`, persist to the `agent_task` table,
  and are crash-recoverable — `restorePendingTasks()` re-queues running/
  pending tasks on app restart so work survives a kill.
- **Task IPC contract** — `task:start` forwards `priority`/`maxRetry` to the
  scheduler in `app/electron/ipc/task.handler.js`, exposed on
  `window.electronAPI.task` with types in `src/env.d.ts`.

### 记忆 — Wave 5 (knowledge graph 产品化收尾)

- **KG 存取修复(迁移 better-sqlite3)** — `knowledgeGraph.js` 的
  `buildGraph`/`searchGraph` 原用 sql.js 时代 API(`db.exec()[0].values`),
  在 better-sqlite3 下永远返回空 → 图从未真正写入/检索。现改用
  `db.allRows` 参数化查询: buildGraph 以 SELECT-before-INSERT 实现
  kg_nodes 幂等 upsert(重复构建不产生重复节点), relation 记忆写出
  kg_edges(INSERT OR REPLACE);searchGraph 经 1-hop 邻接实体扩展关键词,
  命中图内实体的间接记忆也能被检索。
- **KG 数据接入可视化** — 新增 `kg:graph` IPC 通道
  (`ipc/kg.handler.js` → `window.electronAPI.kg.graph`),LearningGraphPage
  优先渲染后端 kg_nodes/kg_edges 数据(实体/关系节点),后端图为空或不可
  用时回退到原有 memories×skills×sessions 前端 buildGraph — 页面在无图谱
  数据时保持原样。新增 `adaptKgData` 适配器(实体类型落入 memory 桶)。

## [0.6.0] — 2026-08-06

### Agent
- **Test-first (RED→GREEN) workflow** — new `test_first` tool: asks the model to write a failing test for the goal, runs the project's test command, then loops the model through implementation attempts (up to 3 cycles) until the test passes. Skips cleanly (falls back to debug_loop) when the workspace has no test framework. Sandbox-guarded: writes go through the workspace path check, commands through the sandbox command guard.
- **Symbol location tracking (LSP-lite)** — `symbolExtractor` now records brace-balanced `locStart`/`locEnd` line ranges for every symbol across JS/TS/Python/Rust/Go/Java; the dependency graph carries them; new `find_symbol` tool resolves where a function/class/const is defined with file:line results.
- **Tool-loop observability** — new `toolLoopMetrics` module persists one row per agent run (iterations, tokens, duration, error kind) and one per tool call (`tool_loop_run` / `tool_call_sample` tables); TokenPage gains an "Agent Tool Loop" section (run count, avg iterations/duration, error rate, per-tool table); audit log now reports real average tool latency instead of a hardcoded 0.
- **Live tool-call timer + long-result collapse** — the loop emits a "started" placeholder before each tool runs; ToolCallBlock renders a live elapsed timer (0.1s ticks) while running, and long results collapse to a single click-to-expand line instead of flooding the chat.

### Local Gateway & VS Code
- **Local Gateway** — HTTP API on 127.0.0.1 (token-protected, enabled by default) exposing `chat:complete` (synchronous completion for external clients) plus connection info in Settings; the gateway auto-starts with the app and its token is generated once and persisted.
- **CLI `--json-lines`** — headless mode streams NDJSON events (`status` / `plan` / `tool:start` / `tool:end` / `text` / `done`) line-by-line, so external consumers get live status, tool calls and streamed output.
- **VS Code extension (CLI-backed)** — `extension/`: spawns the Aether CLI (`--json-lines`) as a child process and hosts a chat Webview streaming status, tool calls and code live.
- **VS Code extension (gateway-backed)** — `extensions/vscode-aether/`: connects to the desktop app's Local Gateway for inline chat, ask/explain selection, fix file errors, and code generation; host/token configured in VS Code settings.

### Backup & Security
- **Config export/import** — full backup/restore of providers, models, personas, sessions, messages, memory, settings, arena votes, model scores and (optionally) the background image; `merge` mode appends safely, `overwrite` mode rebuilds runtime data; API keys are re-encrypted through the target machine's safeStorage on import.
- **API key encryption migration** — startup migration re-encrypts any legacy plaintext API keys via safeStorage (base64 heuristic detects leftovers); a one-time warning is logged when system encryption is unavailable.

### Skills & MCP
- **Skills directory import** — import a skill folder (or a folder of skills) from disk into the user-global skills root; SkillsPage gains the import UI.
- **MCP market browser** — McpSettings can list, search and install MCP servers from a marketplace registry.

### CI / Chore
- **E2E launch smoke test** — `npm run test:e2e` spawns the real Electron binary against the built renderer in a throwaway user-data dir and asserts it stays alive; wired into CI as a non-blocking step (electron binary fetched explicitly).
- Removed the MOA module; i18n base keys extended; `runOne` exported from `lintTestRepair` (test-first RED run previously crashed on the missing export).

### Bug Fixes
- **testFirst unit tests** — the `providerAdapter` mock now lives at the CJS `Module._load` layer so both the test and `testFirst.js`'s `require('./providerAdapter')` see the same mocked `completeChatMessage` (a `vi.mock` factory output is invisible to native CJS requires, which made RED call the real adapter and fail with a URL parse error).

## [0.5.0] — 2026-07-23

### Agent
- **Parallel tool execution** — each tool call can run in parallel or sequentially (configurable per-tool, OpenClaw pattern)
- **Tool lifecycle hooks** — `prepareArguments` → `beforeToolCall` → execute → `afterToolCall`
- **Tool call repair** — auto-fix malformed JSON, missing args, and truncated calls before execution
- **Extended hook system** — added `SessionStart`, `SessionEnd`, `SubagentStop` hooks
- **Context compaction** — pair-preserving split keeps tool-call/result pairs intact; UUIDs/paths/IPs preserved verbatim

### Bug Fixes
- **Double-submit prevention** — disabled the Send button during streaming so rapid clicks don't queue duplicate requests
- **New chat not disappearing** — fixed race condition where `createSession` re-fetched the session list before the new session was persisted, causing it to be pruned immediately
- **Missing pinSession on session:list** — pin status was lost when the renderer received the session list
- **Prune races** — moved empty-session pruning into the `session:list` IPC handler so the renderer never sees placeholder sessions, eliminating startup race conditions
- **Current session dangles after prune** — if the active session was pruned as empty, the selection now clears instead of showing a ghost chat window
- **Timezone-correct timestamps** — replaced `CURRENT_TIMESTAMP` (UTC) with local time so new chats don't appear in the wrong date group
- **Removed TypeScript type annotation** from `localNow()` pad function in a `.js` file
- **Removed useless persona 'use' button** — was wired to a no-op that never applied the persona

### Chore
- README optimization: table of contents, badges, roadmap, categorized acknowledgements, beautified all 13 translated READMEs

## [0.4.5] — 2026-07-23

### Bug Fixes
- **Session timestamps use local time** — replaced UTC `CURRENT_TIMESTAMP` with local-time strings so new sessions appear in the correct date group regardless of timezone
- **Prevent blank chat entries** — `createSession` no longer adds an empty placeholder to the local sessions list; `loadSessions()` fetches the clean pruned list from DB instead

## [0.4.4] — 2026-07-22

### Bug Fixes
- **Fixed streaming display** — output now appears in a proper message bubble that grows with content, instead of only showing after completion
- **Fixed background streaming** — switching to another chat no longer shows "aborted"; the stream continues in the background
- **Fixed sidebar pinned group** — pinned sessions now appear in their own group at the very top (above all date groups), sorted by most recently updated
- **Removed auto-pin on send** — sessions are only pinned when the user manually clicks the Pin button

### Features
- **Visible Pin/Unpin button** — each sidebar session item now has a Pin icon button (amber when pinned, appears on hover)
- **Streaming indicator** — spinning icon on sidebar sessions that are actively generating
- **Completion toast** — clickable notification appears when assistant finishes responding

## [0.4.3] — 2026-07-22

### Bug Fixes
- **Fixed new chat creation** — `createSession` no longer requires a pre-configured model; sessions can now be created even when no provider is set up
- **Fixed JS syntax error in `database.js`** — TypeScript annotation `(s: any)` was present in a `.js` file, crashing the main process on startup
- **Fixed `ErrorBoundary` crash on startup** — `EffortControl`, `StreamingStatusBar`, and `ModelSelector` components were accidentally deleted from `ChatInput.tsx` but still referenced in JSX, causing a runtime `ReferenceError`

### Features
- **Auto-pin on send** — when the user sends a message, the session is automatically pinned to the top of the sidebar during the active exchange
- **Auto-unpin on completion** — when streaming finishes, the session is unpinned so it returns to its time-sorted position (not permanently pinned)
- **Completion toast notification** — a clickable toast appears when the assistant finishes responding; clicking it navigates to that session
- **Sidebar streaming indicator** — a spinning icon appears next to sessions that are currently generating a response

### Improvements
- **Smooth streaming display** — removed the `< 4` character skip threshold that caused laggy CJK text rendering; content now updates on every animation frame for true character-by-character display
- **Fixed streaming bubble rendering** — the chunk listener now stores the real `messageId` in the buffer on the first chunk, so the streaming placeholder renders from the first token (previously only appeared after completion)
- **Sidebar sorting** — removed the separate "Pinned" group; pinned sessions now sort to the top within their date group (today/yesterday/week/older) via `pinned DESC, updated_at DESC`
- **Streamlined session creation** — consolidated `session:create-and-select` into a single IPC handler replacing 7+ sequential calls
- **Cross-session streaming** — messages completed while viewing another session now appear correctly when switching back

## [0.4.2] — 2026-07-21

### Bug Fixes
- **Critical: Fixed modelId assignment bug** in `sendMessage` — `resolveModelId()` returned `{providerId, modelId}` but the destructuring assigned `providerId` to the local `modelId` variable, causing the model to be `null` in API requests when auto-resolving
- **Critical: Implemented `ensureToolCallListener`** — tool-call events from the main process were never consumed by the store, so `toolCallsByMessage` was always empty and tool-call blocks never rendered in the UI
- **Fixed logger `isDev` logic** — the double-negation was correct but had been accidentally reverted in a prior edit
- **Fixed `lastId()` crash** — added optional chaining to prevent `TypeError` when `last_insert_rowid()` returns an empty result set

### Maintenance
- Removed dead code: `llmShared.js` duplicated `computeCost` and `withRetry` (already in `utils/cost.js` and `utils/retry.js`)
- Removed unused `fallbackModels` variable in chat handler
- Cleaned 500+ MB of cache/build artifacts (`.tmp_fetch`, `release/`, `.electron-builder-cache/`, `dist-out/`)
- Fixed TS errors: added missing `ruby` language import, removed stale `@ts-expect-error`
- Restored empty CI workflow files from git history

## [0.4.0] — 2026-07-20

### Features
- **Auto-detect theme**: new "Auto (system)" option follows OS dark/light preference via `prefers-color-scheme`. Set in Settings → Theme or from the theme switcher.
- **Session context menu**: right-click any session in the sidebar for Rename, Pin/Unpin, Export conversation (JSON), and Delete. No more hunting for the small trash icon.
- **MemoryPage upgrades**: search/filter memories, import from JSON, type badges (entity / fact / context) with color coding, type selector when adding new memories.
- **Vim-style editing shortcuts** in ChatInput: Ctrl+U deletes from cursor to line start, Ctrl+K cuts from cursor to line end (to clipboard).
- **Code block line numbers**: every multi-line code block now shows line numbers via numbered spans — no toggle needed.

### UX Polish
- Session context menu uses fixed positioning with viewport clamping so it never renders off-screen.
- MemoryPage type summary badges with per-type color coding and counts.
- MemoryPage now supports import in addition to export.

### Tests
- **19 new tests** for `compaction.js`: estimateTextTokens (English, CJK, mixed), estimateMessageTokens (string, multimodal, null), estimateMessagesTokens (safety margin), safeSplitIndex (boundary logic), maybeCompact (under-budget pass-through, budget-0 pass-through, system-message preservation, tool-pair integrity on hard-truncate).
- Total test count: 24 (5 existing + 19 new). All passing.

### Maintenance
- Fixed `start.bat` version fallback (was 0.2.0, now correctly reads 0.3.1+).
- Bumped version to 0.4.0 across package.json and electron-builder.yml.
- Vite production build verified (14.7s, 36KB CSS + 450KB JS gzip 134KB).

## [0.3.0] — 2026-07-20

### Security
- **XSS fix**: markdown renderer now strips `on*` event handler attributes from rendered HTML — blocks injected JS via malicious markdown content (defense-in-depth beyond the existing `<script>` tag stripping)

### Syntax Highlighting
- Code blocks now render with syntax highlighting via highlight.js — supports 40+ languages with the atom-one-dark theme
- Language aliases (js→javascript, ts→typescript, py→python, etc.) for common shorthand
- Auto-detection fallback when the language isn't explicitly named

### UX Polish
- **Streaming indicator**: replaced the single blinking cursor with a 3-dot bounce animation during streaming
- **Empty state**: hero icon now has a pulsing glow animation; example cards lift on hover with icon scale; staggered entrance animations
- **Message bubbles**: added `hover:shadow-lg` (user) and `hover:shadow-soft` (AI) for depth on hover; copy feedback now shows "Copied!" instead of localized text; timestamp and action buttons fade in together on hover
- **Keyboard shortcuts overlay**: press `?` or `Shift+/` to see all shortcuts; also accessible via the command palette
- **Sidebar**: session count badge on the header; search result count badge; improved hover states with subtle border transitions; group count labels

### Performance
- highlight.js code-split into its own chunk (code-split at ~940KB gzipped to ~312KB — loaded only when markdown is rendered)

## [0.2.0] — 2026-07-20

### Markdown Rendering
- Task lists: `- [ ]` and `- [x]` render as interactive checkboxes with strikethrough for completed items
- Strikethrough: `~~text~~` now renders as `<del>`
- Lists: consecutive `<li>` elements are wrapped in `<ul>` with proper bullet/numbered styling
- Links: styled with accent color + underline offset for better readability
- Headings: added proper font-weight and margin hierarchy for h2–h5
- Blockquotes: refined border-left accent color
- Code spans: consistent sizing and background
- Images: border-radius and margin for visual breathing room

### UX Improvements
- ToolCallBlock: auto-expands when a tool errors, so the user sees the failure without manual clicking
- ChatInput textarea: auto-resize now reacts to sending state, slash menu visibility, attachments, and snippets (was only on `input` changes)
- ContextBar: uses shared `DEFAULT_CONTEXT_WINDOW` constant instead of magic `128000`

### Maintenance
- Bumped version to 0.2.0 across package.json, electron-builder.yml, and start.bat
- Cleaned up 7 stale local branches and 4 worktrees
- Removed stale `_ref/` directory

## [0.1.27] — 2026-07-20

### DRY & Refactor
- Extracted `computeCost` to shared `electron/utils/cost.js` — eliminates copy-paste between `chat.handler.js` and `arena.handler.js`
- Extracted credential-rotation retry to shared `electron/utils/retry.js` — `retryStream`/`retryPromise` used by both `openaiAdapter.js` and `anthropicAdapter.js`
- Extracted shared LLM utilities (`baseUrl`, `normalizeUsage`) to `electron/utils/llmShared.js` — single source of truth for usage normalization
- Store: DRY'd `setXxx` setters — `setMaxTokens`, `setTemperature`, `setTopP`, `setSystemPrefix`, `setTitleLanguage`, `setBackgroundOpacity`, `setBackgroundBlur` now use a shared `setSetting` helper
- ChatInput: removed hardcoded `TEXT_EXTS` array and `MAX_BYTES`/`PASTE_COLLAPSE_*` constants — imported from shared `src/utils/constants.ts`
- ContextBar: uses shared `DEFAULT_CONTEXT_WINDOW` constant instead of magic `128000`

### Error Handling
- Store: `loadMemories`, `loadSettings`, `resolveModelId`, `dismissHint` catch blocks now log warnings instead of silently swallowing errors
- ChatInput: `handleFileSelect` FileReader errors properly reported via state

### Security
- Markdown `safeUrl`: now explicitly blocks `javascript:` and `vbscript:` URLs — closes a potential XSS vector

### Performance
- ScoresPage: `byIntent` grouping wrapped in `useMemo` — eliminates recompute on every render

### Maintenance
- Updated `electron-builder.yml` copyright year to 2026

## [0.1.26] — 2026-07-20

### Performance & Refactor
- Store: extracted `resolveModelId()` helper — DRY's up the 3-step model fallback (allModels → primary → listAll) that was copy-pasted in `createSession`, `selectSession`, and `sendMessage`
- Store: replaced all inline `console.error/warn` with the centralized `@/utils/logger` ring-buffer logger for consistent log formatting
- ChatInput: memoized slash-command filtering with `useMemo` — stops calling `t()` on every keystroke when the menu is hidden; ID-only filter when querying
- Sidebar: pre-computed `lowerQuery` once outside the `useMemo` dependency chain — avoids calling `.toLowerCase()` per-session per-filter evaluation
- ChatWindow: streaming scroll switched to `behavior: 'auto'` — eliminates animation-frame queue buildup during rapid token streaming (was `smooth`, which queued overlapping scroll animations)

### Maintenance
- Updated `electron-builder.yml` copyright year to 2026

## [0.1.25] — 2026-07-20

### Performance & Fixes
- Markdown renderer: single-slot memoization wrapped in `renderInner()` — avoids redundant re-parses when the same committed bubble re-renders after a sibling update
- App.tsx: keyboard shortcuts effect dependency array corrected to `[]` — eliminates unnecessary re-binding on every store change
- Removed dead LRU cache array (`_cache[]`) and unused `CACHE_SIZE` constant from markdown.ts

## [0.1.24] — 2026-07-20

### Performance & Maintenance
- Centralized logging: all `console.log/warn/error` in `electron/` replaced with `electron/logger.js` ring-buffer logger (500-entry in-memory history, structured levels, dev/prod gating)
- Vitest test infrastructure: 9 passing tests for logger ring buffer and memory keyword extraction
- Re-enabled npm postinstall scripts in `start.bat` (was `--ignore-scripts`, broke `sharp` native module)

### Reliability
- Fixed stale version string in `start.bat` (was v0.1.15, now reads package.json)

## [0.1.23] — 2026-07-20

### Performance
- rAF-batched streaming updates: chunk listener accumulates deltas and flushes at most 60Hz via requestAnimationFrame instead of triggering a zustand setState per token (~100+ Hz)
- Habit promotion skips disk rescan: direct in-memory index update instead of re-reading all skill dirs (O(skills) stat calls eliminated)
- Search highlight RegExp memoized in MessageBubble (was re-created per render per bubble)

### Security & UX
- Strip `<script>` tags in markdown renderer (defense-in-depth XSS prevention)
- ErrorBoundary localized + dev-mode stack trace display

### Reliability
- autoMemory sync: last-args-wins debounce (rapid messages no longer lose latest exchange facts)
- Full-app ErrorBoundary wraps sidebar + dialogs (crashes don't blank the entire UI)
- Credential rotation retry: 429/5xx/network → retry with next key (max 3 per request)
- CredentialPool require cached in both adapters (one lookup per process)
- user_habit ALTER TABLE moved to database.js init

## [0.1.22] — 2026-07-20

### Performance
- chat.handler.js: cache 5 rarely-changing settings at handler registration — eliminates repeated synchronous sql.js reads on every message send
- store/index.ts: collapse 8+ scattered get() calls in sendMessage/regenerate/editMessage into a single destructuring — reduces redundant store reads
- ChatWindow.tsx: StreamingBubble receives isAtBottom prop, skips scrollIntoView when user has scrolled up to read history
- database.js: saveDatabase/flushDatabase now use async writeFile (was writeFileSync blocking main process during streaming)
- autoMemory.js: prefetch uses in-memory cache with version invalidation — avoids repeated full-table scans on consecutive turns
- ContextBar: import shared estimateTextTokens from tokenEstimate.ts (unified 6-range CJK coverage vs local single-range copy)
- chat.handler.js: await flushDatabase (was fire-and-forget, could lose data on crash)

### Refactor
- database.js: move user_habit CREATE TABLE to init (was re-issued every turn in habitLearner.js)
- reasoning.js: remove dead CLAUDE_BUDGETS constant (exported but never consumed)

## [0.1.19] — 2026-07-20

### Bug fixes & refactor
- **Critical**: MessageBubble search highlight now works for assistant messages (rendered markdown HTML)
- ChatWindow search: 200ms debounce to avoid filter+scroll on every keystroke
- DRY up chat.send params — extracted chatSendBase() + clearStreamingOnError() helpers
- Removed duplicate session config loading in ChatPage.tsx
- Standardized error log prefix to `[AetherAI]` across sendMessage/regenerate/editMessage

## [0.1.18] — 2026-07-18

### Performance
- StreamingBubble: rAF-throttled scrollIntoView + content-length guard (skip <2 char deltas)
- ContextBar: memoize token estimation (O(1) when messages array is stable during streaming)
- ChatPage/ChatInput: useMemo for model-group computation (O(P*M) only recomputes on providers/allModels change)
- Sidebar: date boundaries as timestamps (no new Date() allocation per group)
- i18n `t()`: fast path for English — skip redundant fallback lookup
- reasoning.js: pre-compile regexes at module level (was re-compiled per call)
- toolLoop.js: pre-compute planToolsPayload outside the while loop

### Bug Fixes
- Fixed editMessage finalContent closure bug
- Removed duplicate config loading in ChatPage.tsx
- Cleaned up redundant console.error calls

## [0.1.17] — 2026-07-18

### Features
- Auto long-term memory: fire-and-forget fact extraction after each turn (Hermes-style)
- Habit learner: proposes repeatable actions as inline cards
- ChatWindow streaming perf bypass: direct DOM writes instead of React re-render per chunk
- toolLoop heartbeat + error classify improvements
- Parallel startup: load providers/models/sessions concurrently

## [0.1.16] — 2026-07-18

### Fixes
- Purged diagnostic log files and cleanup code
- Fixed 12 bugs (context compaction, tool-loop, session navigation, etc.)
