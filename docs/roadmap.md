# Aether Roadmap（2026-08 版）

> 依据 2026-08-12 两份外部 AI 评审（ChatGPT / Grok）提炼，并与代码库现状逐一核对后形成。
> **用户已拍板约束**：跨平台不做（只搞 Windows）、代码签名不买。
> 本文件是「做什么」的指南；AGENTS.md 是「怎么做」的宪法。

## 定位收敛（评审共识）

**Aether 已过"缺功能"阶段，缺的是锋利定位。**

- 现状：Local-first · Multi-model · Agent-native（功能面已很宽：58 个内置工具、Arena、Memory、TUI/CLI/SDK/MCP/Skills）
- 收敛目标：**The AI Workbench for developers —— One workspace. Every model. Every agent.**
- 一句话差异化（对外卖点）：**"不用纠结哪个模型最强，Aether 替你决定。"**
  （Claude Code / OpenCode / Codex 是"选一个强 Agent"，Aether 的机会是多模型 + 评估 + 自动路由）
- ⚠️ README 不要继续写成"功能超市"：首页第一屏直接回答"为什么要下载"，用一个真实工作流证明。

### 三方战略输入定案（2026-08-26，GPT 调研 × OpenClaw × Hermes）

- **架构底座优先级**：明确 S/A/B 级战略底座优先级（Agent Runtime、Permission System、Context Engine）。
- **品类名收敛（采纳 OpenClaw）**：对外统一 **Local-first Agent Workbench (with built-in Arena)** —— 不再用 Multi-Agent 当品类词（最弱关联格），也不再用 Multi-model 充作品类；Arena 是差异点，不是品类。已落 README 双语第一屏与 GitHub About/topics。
- **护城河叙事（GPT）**：Arena → Model Intelligence → Router，一句话讲清「竞技场产生数据 → 数据变建议 → 建议驱动路由」的闭环。
- **GPT P0 四项对账现状**：

| 输入项 | 现状核对（2026-08-26） | 处置 |
|--------|------------------------|------|
| AETHER.md | 项目记忆已有雏形（#50 workspace 作用域 + 注入带为什么） | 归入 P1 #5 Project Intelligence 收口：仓库根约定文件（AETHER.md/AGENTS.md）自动发现并注入 |
| Agent Run Timeline | GUI 无运行时间线视图；auditTrail/agentEvents 数据源已有 | 新增 P1 条目：会话运行时间线（工具序列/审批/预算可视化） |
| Diff Review | 写入显 diff 已有（权限门 + diff 呈现） | 增强：任务级改动集一次审（整任务 diff review 流），挂 P1 |
| Runtime 稳定 | #43/#44/#48/#50 已落地 loopGuard / 缩围重试 / 阶段路由 / Docker 全程预算化 | 持续项，不再单列 |

- **增长钩子（OpenClaw）**：Arena 结果分享卡片评估通过——工作量小到中（前端卡片渲染 + 导出 SVG/PNG），并入下方 P0 #3 Arena 2.0 排期，不单开项目。

## P0 — 现在最该做

### 1. Agent 可靠性（两份评审一致的首选） ✅ 已完成

| 方向 | 现状 | 动作 |
|------|------|------|
| Tool Router（工具路由） | ✅ 阶段路由 (`agent.toolRouter.staged`) 已实现 | 按任务阶段只注入相关工具集（如修 TS 报错 → LSP→grep→read→edit→test），减少 context 膨胀与选错工具 |
| 错误降级统一 | ✅ 已补充 LSP/MCP 统一降级与 `onStatus` | 统一降级 + UI 状态栏可见提示 |
| 失败恢复 | ✅ IterationBudget + checkpoint/rollback 已有 | 失败后自动缩小范围重试 (tryShrinkRetry 已生效) |

### 2. 权限系统做成品牌特色（最能打的卖点） ✅ 已完成

- 现状：已实现基于 Capability 的 3 轴独立控制（`filesystem` / `shell` / `network`，未知工具默认 `unknown` 兜底；见 `app/electron/llm/capabilityPolicy.js`）。
- 升级：动态风险拦截，对于高危命令（如 `npm install`, 删文件）强制返回 `ALWAYS_ASK`，绕过会话级授权，严格保护。
- TUI 与 GUI 权限门统一。

### 2.5 Agent Runtime 与 Context Engine (核心运行时增强) ✅ 已完成

- **Checklist Runtime**：计划任务 (Plan) 现已持久化至 SQLite `session_plan`，应用重启后自动恢复未完成的任务列表，真正实现 "Task State -> Agent Runtime -> UI"。
- **Agent Loop 闭环**：LLM 系统提示词已强制约束 `Plan -> Inspect -> Act -> Observe -> Verify -> Fix` 验证与修复流。
- **Context Engine**：智能检测并注入 `AGENTS.md` 知识库，配合既有 `codebase_graph` 达成项目全局感知。

### 3. Arena 2.0 —— 从"多模型回答"变"模型评估平台" ✅ 已完成

- 现状：并发回答、投票、ELO、按 intent 分类
- 升级：用户可建**个人 benchmark**（自己的任务集），模型更新后一键重跑 →
  **"你的工作负载的模型排行榜"**（准确率 / 延迟 / 成本 / 工具成功率）
- 增强细节：同模型多温度 / 多 system prompt 对比、匿名投票后揭示、导出对比报告
- 分享卡片（增长钩子）：Arena 对比结果已实现一键导出分享图（Markdown 报告与纯文本），见上「三方战略输入定案」
- 这是 OpenCode / Claude Code 都没有的差异化，直接支撑"Aether 替你决定"定位

### 3.5 2026-11 架构大收敛与极简工作台（v1.1.0） ✅ 已完成

- **Prefix-Cache-Safe 前缀缓存安全双层路由**：锁定 10 个顶层常驻工具 Schema，杜绝动态增删导致的 API Prompt Cache 抖动，缓存命中率稳定在 ~100%；专精子代理按需挂载专属工具池，非核心工具经 `call_extended_tool` 网关转发。
- **二元 Plan / Act 门禁与写前快照一键回退**：砍掉繁琐的 6 轴矩阵与确认疲劳，收敛为 `Plan`（只读规划）与 `Act`（常规操作自动执行零打扰）。写前轻量快照（Git 树对象 / 增量备份）配合内联红绿 Diff 一键安全回滚；仅对越界、敏感凭证与破坏性 Shell 弹窗拦截。
- **AutoMemory 零打扰隐形化与技能蒸馏**：砍掉独立管理页，对话流以极简黑白胶囊展示 `[Memory · X hits]` + Why Injected Popover + Pin 到 `AGENTS.md`（带符号链接防穿越校验）；自动检测重复模式并在对话底部内联提示生成 `SKILL.md`。
- **单主线黑白工业风工作台**：一级导航收敛为三项主线（`Workspace` / `Arena` / `Settings`）；输入框 HUD 合一（`[Plan/Act]`、`[主模型]`、`[思考强度]`、`[Token/费用与一键快照回退]`）；严格遵循反 AI-Slop 工业风设计。

## P1 — 下一阶段

### 4. 统一 Agent Runtime（单一会话，多客户端） ✅ 已完成

- 现状：GUI / TUI / CLI 各自起会话，易变两套 Agent
- 目标：`Aether Core`（统一运行时）+ Electron / TUI / SDK 多客户端；
  GUI 做到一半 → `aether tui` 继续同一会话
- 复用已有 agentEvents 事件流与 steering 机制

### 5. Project Intelligence（记忆 → 项目大脑） ✅ 已完成

- 现状：记忆是"记得你喜欢 Claude"
- 升级：记录项目级知识（架构 / 约定 / 决策 / 已知问题，即 AGENTS.md 语义化），
  Agent 进入项目不再从零开始；记忆注入时显示"为什么注入这条"
- 细节：用户可手动编辑/删除记忆与 KG 节点；会话级 vs 全局记忆明确切换

### 5.5 Context 与 Compaction 增强 ✅ 已完成

- 按 provider/model 切换 tokenizer（不同模型 token 算法差异大）
- Compaction 保留"关键决策 / 用户偏好 / 当前计划"显式摘要，而非只留工具对
- GUI 补长对话"手动压缩 / 分叉会话"入口（TUI 已有 `/fork`）
- `run_command` / `web_fetch` / `grep` 长结果智能截断 + 摘要注入（减少 token 浪费）

### 6. Skills 生态化 + 权限声明 ✅ 已完成

- SKILL.md 增加 `permissions:` 字段（filesystem/network/shell 声明）
  → 与 capability-based permission 打通
- 官方精选 Skills 包一键导入 + 使用/成功率统计

### 7. Onboarding 收尾 ✅ 已完成

- ✅ 首次运行向导已在 2026-08-12 落地（见 CHANGELOG / W32 开发日志）
- 剩余：启动首屏四选（Chat / Code / Compare Models / Use Local Model）+
  "从 Claude Code / OpenCode 导入配置"

## P2 — 性能与工程债

- ✅ Feature Flag 默认保守：所有 Experimental 默认关 + UI 一键"安全模式 / 完整模式"
- ✅ **后端 `.js` 关键路径渐进补 JSDoc/TS**（toolLoop / permissions / adapters / schema）
- ✅ **IPC 契约集中化** + preload 运行时校验（通过 check-ipc.js 静态校验实现）
- 依赖升级**分批**（React 19 / Zustand 5 / Tailwind 4）：先建 CI 门禁再逐个升，
  **不吞 Dependabot 16 包大 PR**
- ✅ 长会话/记忆/KG 列表虚拟滚动（复用 `@tanstack/react-virtual`）
- ✅ 启动性能：延迟加载非核心模块（evolution / cron / backgroundTasks / LSP pool）
- ✅ **高频写入批量事务**（tool metrics / audit log）
- ✅ **成本可见性**：聊天界面实时显示本轮预估 token + 累计成本 + 预算上限（达到停止 Agent）
- ✅ **全局并发上限**（API 请求数 / 子 Agent 数，防打爆本机或 API 限额）
- ✅ **可回滚 migration** + Settings 导出配置 / 重置到安全默认
- ✅ **状态栏统一**：Agent 运行中显示当前迭代 / 预算剩余 / 已用 token / 最近工具耗时
- ✅ **工具失败自动注入错误摘要**到下一轮（而非只显示原始 stderr）
- ✅ **导出/导入配置**时提示 API Key 加密状态与目标机器 safeStorage 差异
- ✅ **TUI/GUI 快捷键与命令对齐**（减少两套心智）

## P2 — 开发者体验与社区

- ✅ 文档：单独维护「Agent 安全与权限最佳实践」「从 Claude Code / Cursor 迁移指南」「FAQ（杀软 / SmartScreen / MCP 安装）」
- ✅ 贡献门槛：最小可复现环境、如何只跑某个模块的单元测试、feature flag 开发约定
- ✅ README 放精简版公开 Roadmap + 当前重点（稳定 > 新功能）

## P3 — 智能提升与生态扩展 (Intelligence & Ecosystem)

结合行业调研，在稳固了基础架构后，我们将重点突破以下高级特性：

1. **项目级全局认知 (Repo Map & Semantic Context)**
   - 引入类似 Aider 的 Tree-sitter/AST 代码结构索引，生成压缩版的项目拓扑图 (Repo Map) 注入上下文，替代昂贵的全局正则搜索。
   - 实现**智能上下文裁剪 (Context Pruning)**，自动折叠不相关文件的变更。

2. **MCP (Model Context Protocol) 深度集成与市场**
   - 现状虽然支持 MCP，但需手动配置。计划在 GUI 中添加 **MCP 插件市场/管理面板**，一键安装常见服务器 (如 Postgres, GitHub, Puppeteer)。
   - 在 Tool Router 中实现本地工具与 MCP 工具的无缝统一调度。

3. **影子工作区 (Shadow Workspace) / 安全沙盒执行**
   - 复杂修改先在 `.aether/shadow/` 或 Docker 沙盒中运行与编译测试，验证通过（无报错）后再整体应用 (Apply) 到主工作区，避免弄脏开发环境。

4. **Web 视觉与终端双重验证 (Autonomous Validation)** ✅ 已完成
   - 落地 Agent 专用受控浏览器环境（Web ACI `agent_browser`，基于 Electron 内部 Chromium）：支持 open/snapshot/click/type/scroll/console/close，配合 Set-of-Marks 语义化交互与控制台诊断，真正做到“写代码 -> 跑起来 -> 看结果 -> 自动修”的闭环。

## 2026-10 外部战略评审（Kimi 吸收与攻坚规划）

> 依据 2026-10-24 外部 AI 深度评审（Kimi），聚焦「传播信任、场景锋利度、生态冷启动」三大破局点。

### 1. 核心定位与坐标锁定
- **坚决不挤框架编排**（LangChain/Dify）：Aether 是桌面级 Workbench，非云端流式框架。
- **坚决不追完整 IDE**（Cursor/Windsurf）：做独立 Workbench + Agent Runtime，不打劣势仗。
- **差异化坐标**：**"多模型证据驱动 + 本地数据所有权 + Windows 可信 Agent 工作台"**。

### 2. 优先级再校准（P0/P1/P2 重排）

| 优先级 | 任务方向 | 具体落地项 | 状态 |
|---|---|---|---|
| **P0** | **竞技场评测闭环与证据路由** | ① 胜者补丁一键落盘（`ArenaResultsDeck` + `arena:apply-patch`）<br/>② 3 套开箱即用 Starter Benchmark（TS修复、单测自愈、重构基准）<br/>③ 置信度感知 ELO（`±σ (n=X)` 与证据不足回退提示）<br/>④ 报告与胜率卡片一键导出 | ①已落地<br/>②推进中<br/>③推进中<br/>④已落地 |
| **P1** | **编码深度最短路径（从 P3 提升至 P1）** | ① 原 Roadmap P3-1 提前：Tree-sitter/AST Repo Map 项目骨架生成<br/>② 任务级改动 Patch Dry-run 预检与测试验证闭环（依托 4 层权限 `auto_review` TDD 自愈）<br/>③ 轻量 VS Code Bridge（基于 `aether --mode rpc` 暴露状态与审批） | 规划中 |
| **P1** | **可信 Windows Agent 工作台** | ① 坚守 Windows 专注约束（不做跨平台，不买高昂签名）<br/>② “未签名但可验证”资产化：CI 自动生成 SHA-256、VirusTotal 报告链接、SLSA 出处证明<br/>③ Windows 本地沙箱智能引导：一键识别 Docker Desktop / WSL2 / Job Object 并提供无痛 Bootstrap 指引 | 规划中 |
| **P2** | **生态冷启动：10 个开箱即用 Presets** | ① 内置 10 个工业级高水准预置单元（DeepSeek/OpenRouter/Ollama、Vitest/Jest 修复、Pytest 修复、Git 提交前秘密扫描、Playwright 页面审计等）<br/>② 附带权限声明、示例任务与基准成功率，避免空市场尴尬 | 规划中 |
| **P2** | **可对外证明的质量指标与叙事** | ① 建立本地可复现效能指标（单改动成本、单测通过率、Diff 采纳率）<br/>② README 首屏重塑：从“功能超市”改为 45s 工作流证明（盲测 → 投票 → 报告 → 赢家一键修代码） | 规划中 |

## 2026-12 工作台底座与多语言 Super Harness（`feat/workbench-foundations`）

> 以下记录本分支已落地能力、外部竞品吸收结论与未验收边界。静态闸门与单测通过，视觉与 Electron 实机交互未渲染验收。

### 1. Workbench Foundations（已落地）
- **左侧 Sidebar**：项目分组、归档/取消归档、未读筛选、内联重命名、拖拽调宽、批量删除与 DSH 悬停滚动条。
- **右侧 `WorkspaceRail`**：聚合 Changes / Review、Agents / Tasks、Files（内联查看/编辑/行号引用）、Preview（HTML/SVG/Markdown/Mermaid/CSV 与会话产物）及集成终端 `TerminalPane`（`Ctrl+J`，区分 Hide 保留状态 vs Close 释放）。
- **顶部快捷菜单 `WorkspaceQuickMenu`**：Antigravity 风格右上角工作区入口（搜索/URL 预览、文件、审查、子代理、插件与终端）。
- **命令面板 `CommandPalette`**：ZCode 风格多标签筛选与工作区文件快速跳转。
- **下一句预测（OMP 风格）**：默认开启，支持 `Tab` / `ArrowRight` 采纳、备选切换，以及 `poorMode` / `plan` 模式自动跳过。
- **Prompt Cache 遥测与终端安全**：Hermes 1.0 风格缓存命中/写入统计（含 `cache_write_tokens` 字段对齐）与 5 分钟保活倒计时；终端子进程启动剥离敏感环境变量。
- **TUI 侧边栏**：新增 `/sidebar`、`/subagents` 与 `Ctrl+B` 快捷切换。

### 2. Polyglot Super Harness Foundations（已落地）
详见 `docs/super-harness-architecture.md`：
- **Rust `native/aether-core/`**：纯标准库零外部依赖，Release 产物 535 KB（stripped, LTO thin）；实测 800 文件 `walk` 提速 ~17.5×、`grep` 提速 ~3.9×（相对纯 JS 回退）。
- **Go `services/aether-gateway/`**：纯标准库零外部依赖，Linux / Windows amd64 交叉编译产物 9.1 MB；提供 SSE 流式代理与熔断故障转移、Webhook HMAC 校验与敏感头/字段脱敏、`/v1/events` SSE 事件扇出。
- **渐进式 TS 校验与透明 JS 回退**：新增 `app/tsconfig.electron.json`（`allowJs` + `checkJs`）与 `app/shared/workbench-contracts.d.ts`；`rustEngine.js` / `goGateway.js` 在无原生二进制环境下无感回退纯 JS 实现。
- **下一步（Language Pack Registry 规划）**：见 [2026-12-26-polyglot-agent-design.md](superpowers/specs/2026-12-26-polyglot-agent-design.md)（统一语言包、沙箱/Windows shim/wrapper 守卫、LSP 扩展与多语言桥接线）。

### 3. 竞品参考裁决（采纳 / 延后 / 跳过）

| 参考对象 | 裁决 | 落地 / 原因 |
|---|---|---|
| **Hermes Agent v1.0.0** ("The Olympus Release") | 采纳 | Prompt Cache 遥测与 5 分钟保活倒计时、终端敏感环境变量剥离、`cache_write_tokens` 对齐。 |
| **Alma (`yetone/alma`)** | 采纳 | 参考 Go+MyGo + `server-go` 演进模式，落地纯 stdlib Go `aether-gateway` sidecar 与平滑迁移路径。 |
| **DeepSeek Harness** | 采纳 | 悬停滚动条、侧边栏工程密度与工作区面板组织。 |
| **ZCode** | 采纳 | `CommandPalette` 分类标签与工作区文件快速跳转。 |
| **Oh My Pi (`omp`)** | 采纳 | 默认开启的下一句预测与 `poorMode`/`plan` 自动跳过策略。 |
| **OpenMausBot** | 延后 | 暂不引入额外 Bot 编排层，保持桌面 Workbench 聚焦。 |
| **agentmemoryrepo** | 采纳（轻量） | 吸收出处溯源思路，在 `app/electron/llm/memoryProjector.js` 落地 `[source: session:<id>; added: YYYY-MM-DD]` 无损往返。 |
| **Hermes-Bot-Mode** | 跳过 | 上游已归档，不作为长期依赖参考。 |
| **esbuild** | 跳过 | 保留 Vite 8 / Rolldown 构建链；改为将纯渲染端依赖移入 `devDependencies` 以瘦身 ASAR。 |

### 4. AGY 风格概览面板、去模板化主题、会话隔离与流式稳定性（PR #163 / #164，已落地）
- **概览面板与常驻活动栏（PR #163）**：右侧 `WorkspaceRail` 升级为常驻 38px 活动栏（含 2px `--accent` 指示条），新增 `OverviewPanel`（快捷入口：审查/文件/终端/插件；`Pull Request`、`子智能体`、`产物` 及 Git/工作区快照卡）；`SidebarFooterNav` 展开为 2×3 直达网格。
- **非 Codex 主题体系与动效规范（PR #163 + 本轮）**：`light` 暖纸墨稿（Archival Atelier）、`dark` 暖炭黄铜（Obsidian Foundry）、`postdigital` 瑞士工图（Drafting Ledger）全面落地，补齐浅色代码块 WCAG-AA 配色与统一 `--accent-fg` 前景；建立 `--ease-out` / `--ease-in-out` / `--ease-drawer` 与 `--dur-*` 动效 token 及 origin-aware popover。
- **跨会话子代理严格隔离（PR #164）**：主进程 `subagentSupervisor.js` 全量事件附带权威 `parentSessionId`/`childSessionId`；渲染端按会话分桶缓存并引入 `_selectSeq` 防快速切换错配；`deleteSession` 仅在 DB 删除成功后清理缓存与屏蔽延迟事件。
- **流式空闲超时修复与 `start.bat` 自动重编（本轮）**：`chat-send.handler.js`、`responsesAdapter.js`、`openaiChatHandler.js` 全部切换为可重置 `createIdleTimeout`（默认 120s 空闲、30min 上限），`subagentSupervisor.js` `stallTimeoutMs` 默认升至 60s，杜绝 DeepSeek 官方长回复/推理模型被硬总时长误掐断；`start.bat` 记录 `dist\.build-sha` 实现 `git pull` 后自动重编。

## 明确不做（用户约束 + 评审共识）

- ❌ 跨平台（macOS / Linux）— 只搞 Windows，官方定位不变
- ❌ 代码签名购买 — SmartScreen/杀软误报用文档 + 排除项指引缓解
- ❌ 追 Cursor 完整 IDE — Aether 定位是 Workspace + Agent，不是 Editor
- ❌ 无脑堆模型/工具数量 — 让已有 58 个内置工具更聪明，不新增数量
- ❌ 洋葱模型中间件 / 完整 Effect 重写 / 断点续传改核心循环（价值筛选）

## 验证门禁（改动落地前）

- `cd app && npm run build` 必须通过
- 新功能必须带测试（工具循环 / 权限 / compaction 完整性 / DB migration 脏数据）
- Feature flag 新键：`app/electron/featureFlags.js` 注册 + 默认保守
- TUI/CLI 改动：`node cli.js tui --smoke` + TUI 测试套件
