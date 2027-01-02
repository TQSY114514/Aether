<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/readme-hero-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./assets/readme-hero-light.png" />
  <img src="./assets/readme-hero.png" width="900" alt="Aether — 本地优先 AI 编码工作台：Arena 2.0、Plan/Act/YOLO 门禁、写前快照回滚与 AutoMemory" />
</picture>

# Aether

### 本地优先的 AI 编码工作台：内置多模型 Arena 实测、写前快照回滚与 `<2ms` SQLite 记忆。

Windows 桌面端 · 终端 TUI · 无头 CLI · 无 Electron SDK —— 共用同一套 Agent 运行时与本地 SQLite 数据库。

[![release](https://img.shields.io/github/v/release/TQSY114514/Aether.svg?style=flat-square&color=8250df&labelColor=161b22&label=release)](https://github.com/TQSY114514/Aether/releases)
[![downloads](https://img.shields.io/github/downloads/TQSY114514/Aether/total?style=flat-square&color=3fb950&labelColor=161b22&logo=github&logoColor=white&label=downloads)](https://github.com/TQSY114514/Aether/releases)
[![npm downloads](https://img.shields.io/npm/dt/aetherai.svg?style=flat-square&color=3fb950&labelColor=161b22&logo=npm&logoColor=white&label=downloads)](https://www.npmjs.com/package/aetherai)
[![npm](https://img.shields.io/npm/v/aetherai.svg?style=flat-square&color=cb3837&labelColor=161b22&logo=npm&logoColor=white)](https://www.npmjs.com/package/aetherai)
[![ci](https://img.shields.io/github/actions/workflow/status/TQSY114514/Aether/ci.yml?branch=master&event=push&style=flat-square&label=ci&labelColor=161b22&logo=githubactions&logoColor=white)](https://github.com/TQSY114514/Aether/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-8b949e?style=flat-square&labelColor=161b22&label=license)](./LICENSE)
[![platform](https://img.shields.io/badge/platform-Windows-0078d4?style=flat-square&labelColor=161b22&logo=windows&logoColor=white)](#1-windows-桌面端主力形态--推荐)

[English](./README.md) · **[简体中文](./README.zh-CN.md)** · [日本語](./README.ja.md)

</div>

---

## 为什么做 Aether

大多数编码 Agent 要求你只选一个模型并无条件相信它。Aether 把模型当成可插拔的推理引擎，把 **真实任务评测**、**本地项目记忆** 与 **可随时撤回的受控执行** 串成一个闭环：

- **用真实任务测模型（Arena 2.0）**：同一提示词并发盲测 2～4 个模型，按任务意图（`编程 / 推理 / 翻译`）累积本地 ELO 榜单；内置自动基准套件，并支持将胜者模型的 Diff 一键写入本地磁盘（`arena:apply-patch`）。
- **放心让 Agent 动手改代码（`Plan / Act / YOLO` + 写前快照）**：`Plan` 严格只读规划；`Act` 在工作区与常规用户目录（Soft-CWD）默认无弹窗自动执行，写操作前自动捕获轻量 Git 树对象 / 增量快照并渲染内联红绿 Diff 与一键 `[Revert]` 撤回，仅在敏感凭证（`.env*`、`*.pem`、`*.key`）和破坏性 Shell 命令时弹出确认；`YOLO` 跳过交互确认但保留系统擦除与推送守卫。
- **零打扰本地长期记忆（AutoMemory）**：SQLite WAL + FTS5 + 知识图谱预取耗时 `<2ms`，不额外消耗 LLM 工具轮次。对话头部 `[Memory · X hits]` 胶囊展示注入原因（*Why Injected*），支持一键移除、Pin 到 `AGENTS.md`（真实路径防穿越校验）、`<untrusted_memory>` 外部内容沙箱与 `SKILL.md` 技能蒸馏。
- **缓存友好、多端统一运行时**：固定 10 个顶层工具 Schema 稳定 API Prompt 前缀缓存命中率（`~100%`），配合按角色隔离的子代理工具池、`call_extended_tool`、5 档思考深度、Hashline 锚定编辑、实时成本熔断、MCP stdio 服务器与 Local / Docker 执行后端（`app/electron/exec/` 下同时提供 SSH 后端模块）——桌面端、`aether tui`、CLI 与 `aetherai/sdk` 共用同一套运行时。

---

## 定位对比

| 能力维度 | 常见单模型 CLI Agent | 云端 IDE 助手 | **Aether** |
| :--- | :--- | :--- | :--- |
| 模型选择与横向对比 | 通常绑定单一服务商/模型 | 订阅制托管 | **自带 API / Ollama + 内置 Arena 2.0** |
| 胜出对比结果应用到代码 | 手动复制粘贴 | 手动处理 | **一键 `arena:apply-patch` 落盘** |
| 改动安全与一键回滚 | Git 撤销 / 手动检查点 | 编辑器历史 | **写前自动快照 + 内联 `[Revert]`** |
| 本地长期记忆 | 纯 Markdown 规则文件 | 云端或工作区规则 | **SQLite FTS5 + KG（`<2ms`）+ `AGENTS.md`** |
| 共用同一运行时的客户端 | 仅 CLI | 仅编辑器 | **Windows 桌面端 + Ink TUI + CLI + Node SDK** |

Aether 采用本地优先存储：会话、记忆、评测数据与加密后的提供商凭据保存在本地 SQLite 数据库中。调用托管模型时，发送的提示词、代码或上下文仍受对应服务商的数据处理政策约束。

---

## 快速上手

### 1. Windows 桌面端（主力形态 · 推荐）

前往 [GitHub Releases](https://github.com/TQSY114514/Aether/releases) 下载：

- **`aetherai-setup-x.y.z.exe`**：标准安装程序（含桌面快捷方式与自动更新，**推荐日常使用**）。
- **`aetherai-x.y.z.exe`**：单文件便携版（免安装，双击即用）。

> **Windows SmartScreen 提示**：本项目由独立开发者维护，未购买商业代码签名证书。首次运行若提示「Windows 已保护你的电脑」，点击 **更多信息 → 仍要运行** 即可（详见 [docs/smart-screen-faq.md](./docs/smart-screen-faq.md)）。

### 2. 终端 TUI、无头 CLI 与 Node SDK（Node.js ≥ 22）

```bash
# 全局安装无头 CLI 与 Node SDK
npm install -g aetherai

# 列出已配置模型
aether --list-models

# 单次命令执行任务
aether "运行测试套件并修复失败的单元测试" --model deepseek

# 预览命令的权限判定（dry-run，不含运行时沙箱完整校验）
aether rules check "npm test" --mode plan

# 启动无头 JSONL RPC 服务
aether --mode rpc

# 从源码启动交互式 Ink 7 终端 TUI（首次需先安装 app/ 与 app/tui/ 依赖）：
cd app && npm install
cd tui && npm install && cd ..
node cli.js tui
node cli.js tui --session 42
```

> **说明**：交互式 Ink 7 终端 TUI（`app/tui/`）目前通过源码检出并在 `app/`（含 `better-sqlite3` 与共享运行时）及 `app/tui/` 安装依赖后运行。快捷键见 [docs/tui-keys.md](./docs/tui-keys.md)（`Shift+Tab`、`Ctrl+O`、`/diff`、`/undo`、`/compact`、`/compress-fast`）。已发布的 `aetherai` npm 包包含无头 CLI 与无 Electron 依赖的 SDK（`aetherai/sdk`）。

### 3. 配置模型提供商

打开 **设置 → 模型提供商 (Providers)** 添加至少一个接口（支持 OpenAI Chat `/chat/completions`、Anthropic `/messages`、OpenAI Responses `/responses`；Gemini 可通过 OpenRouter 等 OpenAI 兼容接口接入）：

| 接入方式 | 协议格式 | Base URL 示例 | 适用场景 |
| :--- | :--- | :--- | :--- |
| **DeepSeek 官方** | OpenAI 兼容 | `https://api.deepseek.com/v1` | 国内直连稳定，日常编码性价比高 |
| **OpenRouter / 聚合接口** | OpenAI 兼容 | `https://openrouter.ai/api/v1` | 单密钥调用 Claude / GPT / Gemini / Qwen，适合 **Arena** 对比 |
| **Ollama / LM Studio** | OpenAI 兼容 | `http://127.0.0.1:11434/v1` | 纯本地推理，无需 API Key，支持离线运行 |

### 4. 从源码构建或体验本地 Demo

```bash
git clone https://github.com/TQSY114514/Aether.git
cd Aether

# Windows：自动安装依赖、编译前端并启动 Electron
.\start.bat          # PowerShell（检测到 git HEAD 变更自动重编前端；加 --build 强制重编）

# macOS / Linux：首次安装 TUI 依赖（start.sh 自动处理 app/）后启动终端 TUI；加 --desktop 启动桌面 GUI
(cd app/tui && npm install)
./start.sh
./start.sh --desktop
```

仓库内还包含浏览器端交互演示页（`45s Interactive Workbench Demo`），位于 [website/](./website/README.md)（先在 `app/` 安装依赖，再执行 `cd website && npm ci && npm run dev`）。

---

## 架构一览

```mermaid
flowchart LR
  Input["用户输入"] --> Router["前缀缓存安全 Router<br/>(10 个固定顶层 Schema, ~100% 缓存命中)"]
  Router --> ModeCheck{"Plan / Act / YOLO 门禁"}
  ModeCheck -- "Plan 模式" --> ReadOnly["只读/检索工具<br/>+ 结构化 session_plan"]
  ModeCheck -- "Act 模式" --> RiskCheck{"高危门禁检测<br/>(凭证/破坏性Shell)"}
  ModeCheck -- "YOLO 模式" --> Snap["写前轻量快照<br/>(Git 树对象 / 增量备份)"]
  RiskCheck -- "存在高危操作" --> Confirm["人工确认卡片"]
  RiskCheck -- "安全 / Soft-CWD" --> Snap
  Confirm -- "批准执行" --> Snap
  Snap --> Exec["执行后端<br/>(Local / Docker)"]
  Exec --> InlineDiff["内联红绿 Diff 卡片<br/>+ 一键 [Revert] 撤回"]
  InlineDiff --> Sanitize["toolResultMiddleware<br/>(脱敏 + 大输出溢出落盘)"]
  Sanitize --> Loop["下一轮循环"]
```

`CORE_10_TOOLS` 固定的 10 个顶层 Schema：
`read_file`, `edit_file`, `write_file`, `grep_search`, `glob_files`, `run_command`, `ask_user`, `session_plan`, `dispatch_subagent`, `call_extended_tool`。

---

## 核心子系统详情

<details>
<summary><strong>1. 工作台 UI、Soft-CWD 与主题系统</strong></summary>

- **2×3 侧栏底部导航 + 常驻 38px 活动栏**：左侧底部直达 `对话 / 竞技场 / 模型 / 记忆 / 插件 / 设置`；右侧常驻活动栏提供 `概览`（快捷入口、异步 `gh` Pull Request、按会话隔离的子智能体、产物与 Git 快照）、`变更`、`子智能体`、`文件`、`预览`、`终端`。
- **侧栏优先级排序与全文检索**：按 `needsInput` → `running` → `attention` → `pinned` → 日期分组排序，配合 `@tanstack/react-virtual` 虚拟滚动与 FTS5 全局检索（`Ctrl+K`）。
- **Soft-CWD 与跨目录自由跳转**：保留轻量起点目录（收藏 ⭐、资源管理器定位、`cd` 复制），不锁死文件树，点击消息或工具块中的路径即可直达。
- **CodeMirror 6 行内灰字补全与合一 HUD**：支持中文输入法 `isComposing` 保护、斜杠离散参数链式补全（`/mode`、`/effort`、`/role`）、`@`/`#`/`!` 引用预览与默认关闭的下一句预测（`composer.nextPromptPrediction`）；底栏集中放置 `[Plan / Act / YOLO]`、`[主模型]`、`[思考强度]`、`[Token/费用与回退]`。
- **6 套内置主题 + Auto**：含 **暖纸墨稿（Archival Atelier）**、**暖炭黄铜（Obsidian Foundry）**、**瑞士工图（Drafting Ledger）** 以及蓝/复古/金属心等主题，流式回复支持可重置空闲超时（默认 120s，适配推理模型长输出），遵循 [docs/ui-design.md](./docs/ui-design.md) 统一动效规范。

</details>

<details>
<summary><strong>2. AutoMemory · 结构化长期记忆与项目大脑</strong></summary>

基于 SQLite WAL、FTS5 全文索引与本地知识图谱（`kg_nodes` / `kg_edges`），采用 **预取（`<2ms`）+ 后台防抖同步** 双通道架构。

| 类型 | 作用域与注入策略 | 内容示例 |
| :--- | :--- | :--- |
| **`project`** | 绑定当前 `workspace`，**固定置顶注入** | 仓库架构约定、构建命令、模块边界 |
| **`preference`** | 全局生效，按相关性匹配注入 | 代码风格、回复详略、偏好库 |
| **`fact`** | 全局或工作区隔离，按 FTS5 匹配注入 | 端口约定、环境位置、已确认规则 |
| **`context`** | 跨会话摘要索引 | 阶段进度、长对话压缩结论 |
| **`review`** | 冲突复核队列 | 与既有记忆矛盾、待裁决条目 |

安全与透明化：
- 自动发现并注入根目录 `AGENTS.md` / `AETHER.md`。
- 回复头部 `[Memory · X hits]` 胶囊展示命中原因（*Why Injected*），支持一键移除与「Pin 固定到 AGENTS.md」（真实路径防穿越校验）。
- `getMemoriesScoped` 跨工作区严格隔离，防止项目记忆串味。
- 网页/外部工具写入的记忆自动标记 `origin='external'`，用 `<untrusted_memory>` 隔离以防间接提示词注入。
- 重复模式聚类为可复用 `SKILL.md` 草稿（`memorySkillBridge`）。

</details>

<details>
<summary><strong>3. Arena 2.0 · 多模型并发评测与胜者补丁落盘</strong></summary>

| 功能模块 | 工作机制 |
| :--- | :--- |
| **同屏并发盲测** | 单条提示词同时下发至 2～4 个模型（或同模型多 Temperature / System Prompt），并排流式渲染。 |
| **分意图 ELO 计分** | 自动归类任务意图（`编程 Coding` / `推理 Reasoning` / `翻译写作 Translation`），分别累计本地 ELO。 |
| **客观与 Agent 基准套件** | 内置 `objectiveArena.js` / `agentArena.js`，量化准确率、首字延迟、Token 成本与工具成功率。 |
| **胜者补丁一键落盘** | 盲测分出胜负后一键应用获胜模型的 Diff 至本地工作区（`arena:apply-patch`）。 |
| **报告导出** | 导出结构化 Markdown 报告或可视化对比卡片。 |

</details>

<details>
<summary><strong>4. Plan / Act / YOLO 门禁、思考深度与运行时自愈</strong></summary>

| 模式 | 行为规则 | 适用场景 |
| :--- | :--- | :--- |
| **`Plan`** | 禁用写文件与状态变更命令，仅放行只读检索与结构化 `session_plan` | 架构评估、任务拆解 |
| **`Act`（默认）** | 工作区及 Soft-CWD 常规操作默认自动执行，写前快照 + 内联 `[Revert]`；仅对敏感凭证（`.env*`、`*.pem`、`*.key`）与破坏性命令（`rm -rf`、`git reset --hard`、`git push --force`、管道执行未知脚本）确认 | 日常编码、重构、排错 |
| **`YOLO`** | 跳过高危确认弹窗，保留系统关键目录擦除拦截与推送守卫 | 受信任的本地自动化 |

其他运行时特性：
- **5 档自适应思考深度**：`minimal 1k`、`low 2k`、`medium 8k`、`high 16k`、`max 32k tokens`（兼容 Token 预算与 `enable_thinking` 开关模型）。
- **Hashline 哈希锚定编辑**：`patchEngine.js` 按行内容哈希锚定，减少多文件/长上下文并发编辑时的行号漂移。
- **孤儿工具调用自愈**：重载会话时自动清理未闭合 `tool_calls`，避免永久触发 HTTP 400。
- **实时成本与预算熔断**：状态栏实时展示迭代步数、预估 Token、累计成本，达上限自动停止循环。

</details>

<details>
<summary><strong>5. 扩展体系与多模态原生持久化</strong></summary>

- **Skills（`SKILL.md`）**：通过 `permissions:` 声明所需权限（`filesystem` / `network` / `shell`）并与权限引擎联动。
- **MCP**：挂载外部 stdio MCP 服务器，自动添加 `server__tool` 命名空间前缀，结果统一经过 `toolResultMiddleware` 脱敏。
- **多执行后端**：`run_command` 支持在 **本地 (`local`)** 与 **Docker 容器 (`docker`)** 间切换（`app/electron/exec/` 另提供 `ssh` 后端模块）。
- **多模态原生持久化**：剪贴板粘贴或拖拽多图直接落盘 SQLite `message.attachment`，会话切换、分叉与重启不丢失，无需第三方图床。

</details>

<details>
<summary><strong>6. 零依赖原生内核、子代理收件箱与多厂商自愈</strong></summary>

- **零依赖 Rust & Go 内核**：可选 `native/aether-core`（Rust 零第三方 crate）实测 `app/src`（197 文件）加速：`grep` **6.8×**、160 KB `estimateTokens` **2.7×**（`<4096` 字符走 JS 快路径）、`scanSecrets` **1.7×**、`walk` **1.6×**；`services/aether-gateway` 为纯 Go 标准库侧车网关。
- **子代理收件箱、协作团队与墓碑**：非打断式未读信封（`send_agent_message` / `read_inbox`，由 `agent.subagentMailbox` 控制）、显式协作团队、写入租约冲突保护（`fileOwnership.js`）以及跨重启持久化的 `subagent_tombstones`。
- **分厂商自适应思考与拒参自愈**：覆盖 Moonshot/Kimi、Z.ai/GLM、Volcengine/Doubao、DeepSeek v3.1–v4、Claude 4+ `output_config.effort` 与显式 `off`/`disabled`；支持 HTTP 400/422 剔除拒收参数重试一次（`refusedParams.js`），以及流式 EOF/断连重试（绝不重试 `AbortError`）。
- **国际化与视觉审计**：生成 14 种语言（`en`/`zh-CN`/`zh-TW` 已达 100%，其余社区语种由 `app/scripts/check-i18n.js` 持续追踪），RTL 下代码块强制 LTR，并配备 8 场景无头 Chrome 多主题截图审计（`cd app && npm run build && npm run audit:ui`）。

</details>

<details>
<summary><strong>可选侧栏桌面伙伴（Aether 娘）</strong></summary>

<p align="center">
  <img src="./assets/readme-mascot.webp" width="220" alt="Aether 娘 — 可选侧栏桌面陪伴角色" />
</p>

<p align="center">
  可通过设置中的 <code>ux.mascotCompanion</code> 按需开启或关闭。
</p>

</details>

---

## 致谢 (Acknowledgements)

Aether 的核心架构、多代理编排与交互启发自 [Claude Code](https://claude.ai/code)、[OpenAI Codex CLI](https://github.com/openai/codex)、[pi (`pi-mono`)](https://github.com/badlogic/pi-mono)、[oh-my-pi (`omp`)](https://github.com/can1357/oh-my-pi)、[Aider](https://github.com/Aider-AI/aider)、[OpenClaw](https://github.com/openclaw/openclaw)、[Hermes Agent](https://github.com/NousResearch/hermes-agent)、[DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness)、[Qwen Code](https://github.com/QwenLM/qwen-code)、[OpenCode](https://github.com/sst/opencode)、[Alma](https://github.com/yetone/alma) 与 [springy-cursor](https://github.com/TQSY114514/springy-cursor)。

同时感谢 [GitHub CodeQL](https://codeql.github.com/)、[OSV-Scanner](https://github.com/google/osv-scanner)、[CodeRabbit](https://coderabbit.ai)、[Greptile](https://greptile.com)、[Sourcery](https://sourcery.ai) 与 [Amazon Q Developer](https://aws.amazon.com/q/developer/) 提供的安全扫描与 PR 审查支持。完整的启发项目与基础设施生态清单见 [docs/acknowledgements.md](./docs/acknowledgements.md)；随包分发的 npm 生产依赖详见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)。

---

## 参与贡献与许可

- **问题反馈与建议**：[GitHub Issues](https://github.com/TQSY114514/Aether/issues/new)
- **相关文档**：[CONTRIBUTING.md](./CONTRIBUTING.md) · [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) · [AGENTS.md](./AGENTS.md) · [docs/README.md](./docs/README.md) · [docs/roadmap.md](./docs/roadmap.md)
- **开源协议**：[MIT](./LICENSE) © 2025–2026 Aether
