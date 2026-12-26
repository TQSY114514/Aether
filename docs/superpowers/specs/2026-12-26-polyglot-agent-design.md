# Polyglot Language Pack Registry 设计

日期：2026-12-26
状态：草案（已完成静态代码核对，待 P0-0 基线复测与分阶段落地）

## 范围

这里的“多语言”指两件事：

1. **编程语言（Track A）**：让 agent 在 Python、Go、Rust、Java/Kotlin、C#、C/C++、Ruby、PHP 等语言里，使用各自的原生工具链工作。
2. **实现层分工（Track B）**：Rust、Go、Python、WASM 与 TS/Node 各做自己最擅长的事，按证据触发，不为了多样性新增语言。

UI 界面语言与 LLM 供应商语言不属本文范围。

## 1. 现状诊断（静态核对证据）

> 本节为静态代码核对结论；可复跑的实测矩阵由 P0-0 `app/test/languageBaseline.test.js` 固化。

| 缺口 | 证据 | 后果 |
|---|---|---|
| 同一套语言表在 4 个文件里各写一份 | `app/electron/llm/lintTestRepair.js:35-68`、`app/electron/llm/debugAgent.js:21-37`、`app/electron/llm/testFirst.js:34-46`、`app/electron/ipc/toolLoopCallbacks.js:142,345-351` | 实现逐渐漂移；新增语言要改 4 处 |
| `debugAgent.findTestCommand` 对所有语言失效 | `app/electron/llm/debugAgent.js:51` 用 `require.resolve(cmd.split(/\s+/)[0])` 探测命令 | `require.resolve` 只解析 Node 模块，不查系统 `PATH`；`npm`/`pytest`/`cargo`/`go`/`mvn` 都会被跳过 |
| 多语言仓库被压成单一语言 | `detectProjectType` 按 `package.json` 优先；`find_symbol` 的 `inferLang` 只返回单一语言（`app/electron/tools/registry.js:850-856`） | `package.json`、`go.mod`、`Cargo.toml` 并存时，仓库被当成 Node，Go/Rust 的 LSP 永远不会触发 |
| 自动验证闭环在 Python/Java 等语言上被沙箱拦住 | `app/electron/tools/sandbox.js:467-481` 缺 `pytest`/`mvn`/`gradle`/`dotnet`/`uv`/`poetry`/`ruff`；`lintTestRepair.js:83-84` 把 `[blocked by sandbox]` 当失败返回；`DEFAULTS.go.lint` 仍是已弃用的 `golint`（`:48`）；`DEFAULTS.python.lint` 为 `['flake8', 'ruff check']`（`:40`） | agent 试图修根本不存在的测试失败；`package.json` 缺 `lint` script 时仍会硬跑 `npm run lint` |
| Windows 执行路径与良性命令正则不全 | `lintTestRepair.js:90-94` 仅对 `npm/pnpm/yarn/npx` 套 `cmd.exe /c`；`app/electron/tools/trustEngine.js:39` `BENIGN_SHELL_REGEX` 缺 `uv run`/`poetry run`/`ruff`/`mvn`/`gradle`/`dotnet` | Windows 上 `pytest`/`poetry`/`mvn`/`gradle` 等 `.cmd`/`.bat` shim 直接 `spawn` 会 `ENOENT`；即使白名单放行，`act` 模式仍不视为良性命令 |
| LSP 覆盖面窄且配置未接线 | `app/electron/context/lspClient.js:37-60` 仅含 JS/TS + python/go/rust，语言 ID 9 个扩展名；`configureServer`（`:1338`）无业务调用点 | Java、C#、C/C++、Ruby、PHP 无语义诊断；改 LSP 配置必须改代码 |
| 仓库结构理解偏 Node 生态 | `app/electron/context/codebaseAnalyzer.js:18-96` 仅读 `package.json`；`django`/`flask`/`spring` 仅靠 `indicators` 最高得 1 分，低于阈值 2 | 非 Node 仓库的 `codebase_graph overview` 几乎识别不到框架 |
| 工具链不可见 | `app/electron/system/doctor.js:215-226` 只探 `git`/`node`/`npm`/`pnpm`/`python`/`docker`/`cargo` | 用户不知道 `go`/`rustc`/`java`/`dotnet`/`ruby`/`php`/`uv` 是否就绪 |
| Prompt 不给工具链信息 | `app/electron/llm/toolLoop.js:415-425` 注入 `projectInstructions` 只有 `AGENTS.md` 规则 | 模型只能猜 `npm test` |
| 多语言桥未接入运行时 | `native/pythonBridge.js`、`native/wasmHost.js`、`native/goGateway.js` 仅在 `app/test/polyglotBridges.test.js`、`contractsGen.test.js`、`nativeEngines.test.js` 被引用；仅 `rustEngine` 接进 `registry.js:806,2310` 与 `prePushGuard.js:757` | 只有 Rust 在真实产品路径上 |
| 配方/预设偏 Node | `app/electron/recipes/registry.js:11-90` 硬编码 `npm test` / `pytest` / `vitest` | 非 Node 项目执行配方时命令不匹配 |
| 符号解析为纯正则且漏掉缩进方法 | `app/electron/context/symbolExtractor.js:7-16` 覆盖 9 语系但纯正则；实测 `extractJava`（`:226`）正则带 `^` 且无 `\s*`，漏掉类内缩进方法 `add`（`extractRust` 同理可能漏 `impl` 方法） | 复杂语法与类/模块内方法漏检 |
| npm 打包白名单与 `fastSyntaxCheck` 边界 | `app/package.json:69-98` `files` 不自动追踪跨目录 `require()`；`app/electron/tools/registry.js:125` `fastSyntaxCheck` 仅覆盖 JS/TS/JSON | 新增 `app/electron/languages/` 若漏加 `files`，发布包会 `MODULE_NOT_FOUND` |

## 2. 目标架构：Language Pack Registry

所有语言能力集中到零依赖、Electron-free 的纯 CommonJS 目录：

```text
app/electron/languages/
  registry.js      # getPack / listPacks
  detect.js        # detectWorkspaceLanguages(root) -> 排序后的语言 + 证据 + monorepo 子项目
  toolchain.js     # 命令解析（lockfile 优先级、脚本探测、PATH/shim 可用性探测）
  outputParsers/   # 测试/Lint 输出 -> { file, line, col, severity, message }
  packs/           # 每语言一个文件
```

> **发布契约**：新增目录时必须同步把 `"electron/languages/"` 加入 `app/package.json` 的 `files` 字段，确保 npm CLI/SDK 发布包完整。

```js
// app/electron/languages/packs/python.js 的形状
module.exports = {
  id: 'python',
  extensions: ['.py', '.pyi'],
  manifests: ['pyproject.toml', 'requirements.txt', 'setup.py'],
  lockfiles: { 'uv.lock': 'uv', 'poetry.lock': 'poetry', 'Pipfile.lock': 'pipenv' },
  toolchain: {
    test: ['uv run pytest', 'poetry run pytest', 'pytest', 'python -m pytest', 'python -m unittest discover'],
    lint: ['ruff check', 'flake8'],
    format: ['ruff format', 'black'],
    typecheck: ['mypy', 'pyright'],
    build: [],
  },
  testPath: 'tests/test_{name}.py',
  lsp: {
    languageIds: { '.py': 'python', '.pyi': 'python' },
    servers: [
      { command: 'pyright-langserver', args: ['--stdio'], installHint: 'npm i -g pyright' },
      { command: 'pylsp', args: [] },
    ],
    rootMarkers: ['pyproject.toml', 'requirements.txt'],
  },
  sandbox: {
    allow: ['pytest', 'uv', 'poetry', 'ruff', 'flake8', 'mypy', 'black', 'pyright'],
    // wrapper 执行器必须递归校验子命令，禁止 `uv run powershell` 类绕过
    wrappers: {
      uv: { subcommandPrefix: ['run'], allowedTargets: ['pytest', 'ruff', 'mypy', 'pyright', 'black', 'flake8', 'python'] },
      poetry: { subcommandPrefix: ['run'], allowedTargets: ['pytest', 'ruff', 'mypy', 'pyright', 'black', 'flake8', 'python'] },
    },
    dangerous: [/* publish/upload/push 类命令与参数正则 */],
  },
  trust: {
    benignPatterns: [/* 同步生成/合并进 trustEngine BENIGN_SHELL_REGEX */],
  },
  symbols: { extractor: 'extractPY', treeSitter: 'python' },
  promptHints: '...', // <= 4 行：虚拟环境/包管理约定、测试框架、常见陷阱
}
```

```mermaid
flowchart LR
  WS[Workspace] --> DET[detect.js<br/>manifests + lockfiles + extensions]
  DET --> REG[Language Pack Registry]
  REG --> TC[toolchain.js<br/>test / lint / build / format / typecheck]
  REG --> LSP[LSP server + languageId]
  REG --> SB[sandbox + trustEngine 策略<br/>允许命令 + wrapper 递归校验 + 危险参数]
  REG --> CTX[system prompt<br/>静态 workspace_toolchain]
  REG --> SYM[符号提取<br/>regex -> tree-sitter WASM]
  REG --> ECO[recipes / skills / starter benchmarks]
  TC --> LOOP[Agent loop<br/>run_command + lintTestRepair + debugAgent + testFirst]
  LSP --> LOOP
  SB --> LOOP
  CTX --> LLM[LLM]
  SYM --> MAP[repoMap / find_symbol / codebase_graph]
```

### 实现层语言分工（Track B）

| 实现语言与运行时 | 最擅长 | 现状 | 下一步 |
|---|---|---|---|
| TypeScript/Node | 编排、UI、IPC、工具循环 | Electron 宿主、agent、Language Pack Registry | 保持 CJS 纯净与 `typecheck:electron` |
| Rust (`native/aether-core`) | 计算热路径 | walk/grep/secrets/tokens/predict 已接入 | 仅当基线测出大仓库符号提取是瓶颈时才加 `outline`；契约经 `shared/` schema + `gen-contracts.mjs --check` |
| Go (`services/aether-gateway`) | 高并发网络/SSE | SSE 代理、熔断、webhook；sidecar 未接线 | 新增 feature flag `gateway.sidecar`（默认关），与现有 `gateway.enabled`（默认开，控制本地 Node OpenAI 兼容服务）明确区分 |
| Python (`native/pythonBridge.js`) | 数据/ML/PDF 等结构化 JSON 任务 | 仅测试引用 | 仅在确需无 shell 引号转义的结构化 JSON I/O 时，作为 extended tool `python_exec`（`dangerous`）接入；不重复造 `exec.js` 已有的 env 脱敏与 `killTree` |
| WASM (`native/wasmHost.js`) | 不可信插件沙箱、无原生编译语法运行时 | 仅测试引用 | 作为 extended tool `wasm_plugin_run` 接入；复用 `registry.js:55` `.aether/` 只读防篡改不变量，阻止模型自写自执行 |
| C/C++/Zig | 低层/SIMD | 无 | 无实测缺口前不引入 |

固定约束：顶层常驻工具 Schema 锁定 10 个（`app/electron/llm/toolRouter.js:218-230`），新工具一律走 `call_extended_tool`（`app/electron/tools/registry.js:1316`）并同步检查 `check-architecture.js` Gate 2 与 `STAGE_TOOL_POOLS`。

## 3. 分阶段路线图

### P0-0 基线测量（已启动）
- 在 `app/test/fixtures/languages/` 建 5 个 P0 语言 + 1 个 monorepo 的最小 fixture：`node`、`python`、`go`、`rust`、`java`、`monorepo`（每个含 manifest、源码、测试文件）。不提前为 P2 语言维护长期红灯 fixture。
- 新增 `app/test/languageBaseline.test.js`，固化当前行为矩阵：
  - `lintTestRepair.detectProjectType` / `resolveLintCommand` / `resolveTestCommand`
  - `debugAgent.detectProjectType` / `findTestCommand`（记录 `require.resolve` bug）
  - `testFirst` 路径建议行为
  - `sandbox.checkCommand`（记录 `pytest`/`mvn`/`gradle`/`uv` 阻断现状）
  - `trustEngine.isBenignCommand`（记录良性命令覆盖缺口）
  - `codebaseAnalyzer.detectFrameworks`（记录 `django`/`spring` 未达阈值 2）
  - `lspClient.extToLanguage`（记录 `.java`/`.kt`/`.cs`/`.cpp`/`.rb`/`.php` 缺失）

### P0-1 Registry + 检测（PR 1）
- 新建 `app/electron/languages/{registry,detect,toolchain}.js` + `packs/{node,python,go,rust,java-kotlin}.js`。
- **同步把 `"electron/languages/"` 加入 `app/package.json` `files`。**
- `detectWorkspaceLanguages`：manifest 得分 + 文件计数排序；lockfile 决定包管理器；monorepo 识别 `pnpm-workspace.yaml` / `go.work` / `Cargo.toml [workspace]` / Maven `<modules>`。
- 零依赖、Electron-free、纯 CommonJS；未知仓库回退到原有行为。

### P0-2 验证闭环 + 沙箱 + Windows Shim（PR 1）
- `lintTestRepair.js`：删除 `DEFAULTS`/`detectProjectType`，改用 registry；按**改动文件最近 manifest 向上定位子项目**；跳过缺失脚本（如无 `lint` script 的 `package.json`）；Windows 下复用 `lspClient.js` 已导出的 `resolveCommandOnPath` / `buildSpawnInvocation` 处理 `.cmd`/`.bat` shim；保留 `test_command`/`lint_command` 设置最高优先级；`.aether/config.json` 增加 `toolchain` 覆盖。
- `debugAgent.js`、`testFirst.js`：删除重复表；修复 `debugAgent.js:51` 的 `require.resolve` bug（改用 `resolveCommandOnPath`）；测试路径由 pack `testPath` 提供。
- `tools/sandbox.js`：白名单 = 基础命令 + 所有 pack `allow`（保持默认拒绝）；新增 **wrapper 递归校验**（`uv run` / `poetry run` 仅放行受限子命令或递归走 `checkCommand`）；补充危险参数拦截（`cargo publish`/`npm publish`/`twine upload`/`gem push`/`dotnet nuget push`/`mvn deploy`/`gradle publish`）与新解释器内联代码守卫。
- `tools/trustEngine.js`：扩展 `BENIGN_SHELL_REGEX`（或由 pack 汇总），纳入 `uv run`/`poetry run`/`ruff`/`mvn`/`gradle`/`dotnet` 等非破坏性检查/测试命令。
- `llm/capabilityPolicy.js:91`：安装类命令识别补齐 `go install`/`dotnet add`/`gem install`/`composer require`。
- `ipc/toolLoopCallbacks.js:142,345-351`：补齐新工具审批 `ruleKey` 与 `test_runners` 预设。

### P0-3 静态上下文注入 + 医生探测 + 配方改正（PR 2）
- `projectInstructions.buildProjectContextMessage`（`toolLoop.js:415` 标为 `cacheHint: 'stable'`）**只注入由 manifest/lockfile 推导的静态 `<workspace_toolchain>` 块**（<= 250 token：语言、包管理器、默认 test/lint/build/typecheck 命令），**不混入实时 `PATH` 探测结果**，避免用户装工具或缓存 TTL 过期引起 Prompt Cache 前缀抖动。
- 实时二进制就绪/缺失/安装提示统一放到 `system/doctor.js`（及工具报错降级信息），按检测到的语言输出“就绪/降级/缺失 + 安装提示”。
- `recipes/registry.js` 提示词改为引用 `<workspace_toolchain>` 的命令，不再硬编码 `npm test` / `vitest`。
- 新增 `outputParsers/` 并保留 `app/test/lintTestRepair.test.js` 锁定的 `changedFiles` 窄化输出行为。

### P1-1 LSP 扩展与可配置
- 把 `LANGUAGE_SERVER_CANDIDATES`、`LSP_LANGUAGE_IDS` 迁入 pack，`lspClient.js` 只消费 registry；扩展覆盖 Java/Kotlin、C#、C/C++、Ruby、PHP、Dart、Shell。
- 新增候选与安装提示：`clangd`、`jdtls`、`kotlin-language-server`、`csharp-ls`、`solargraph`、`intelephense`/`phpactor`、`dart`、`bash-language-server`。缺失仅提示，**不自动安装**。
- 持久化 `configureServer`：`.aether/config.json` 的 `lsp` 映射（全局设置再走 IPC 三文件契约）。
- `find_symbol`：按检测到的语言逐个 LSP 查询 + 全支持语法正则回退并去重。
- 明确 `registry.js:125` `fastSyntaxCheck` 的边界：保持 JS/TS/JSON 内存零开销快检，不往里堆外部进程。

### P1-2 项目理解多语言化
- `codebaseAnalyzer.js` 增加 manifest 解析：`pyproject.toml`/`requirements.txt` → django/flask/fastapi；`go.mod` → gin/echo/fiber；`Cargo.toml` → actix/axum/tauri；`pom.xml`/`build.gradle` → spring；`*.csproj` → aspnet；`Gemfile` → rails；`composer.json` → laravel。入口点检测同步补齐。

### P1-3 接入多语言桥
- `python_exec`（`dangerous`）：确认需结构化 JSON I/O 时再接，走 `pythonBridge.runPythonJson`；明确不重复实现 `exec.js` 的 env 脱敏与 `killTree`。
- `wasm_plugin_run`（`dangerous`）：只跑 `.aether/plugins/` 下带清单的模块，worker 超时、拒绝宿主导入，依赖 `registry.js:55` `.aether/` 只读防篡改不变量。
- `gateway.sidecar` feature flag（默认关）：管理 `goGateway.startGateway` 生命周期，文档和设置 UI 显式区分 `gateway.enabled`（Node 本地 OpenAI 兼容服务）。
- Rust `outline`：等 P0 基线测出大仓库 `repoMap` 瓶颈后再加，并扩展 `shared/` 契约与 `--check`。

### P1-4 tree-sitter WASM（决策门）
- 仅当 P0 基线中任一语言符号/导入漏误检 >10% 或用户反馈严重失真时触发。
- 触发后评估 `web-tree-sitter`（MIT，WASM）在 `worker_threads` 内运行；grammar 放 `app/resources/grammars/` 并登记 `THIRD-PARTY-NOTICES.md`；正则始终作回退。

### P2 语言广度 + 生态
- 第二批 pack：C/C++、C#、Ruby、PHP，再评估 Dart、Shell、SQL、Lua、Elixir；遵循 `docs/roadmap.md` Windows 优先约束（Swift 低优）。
- Arena 每语言 starter benchmark（`app/electron/ipc/arena.handler.js:451`）与 `app/skills/lang-<id>/SKILL.md` 按需加载技能。

## 4. 每个语言包的完成定义（DoD）

- [ ] fixture + 测试断言：检测、lockfile 优先级、命令解析、缺失脚本跳过、沙箱放行、wrapper 递归校验、`trustEngine` 良性判定、LSP 候选、`testPath`、`promptHints`
- [ ] 默认 test/lint/format/typecheck/build 命令均通过 `checkCommand`，不用已弃用工具（去 `golint`，用 `go vet`）
- [ ] publish/upload/push/install 类危险命令与参数被拦截；wrapper 命令与新解释器内联代码有守卫
- [ ] Windows `.cmd`/`.bat` shim 走 `resolveCommandOnPath` / `buildSpawnInvocation`
- [ ] LSP `languageIds` + server 候选 + 安装提示
- [ ] `codebaseAnalyzer` 框架/入口识别 + `doctor` 工具链探测
- [ ] `promptHints` <= 4 行
- [ ] `app/package.json` `files` 包含 `"electron/languages/"`
- [ ] `cd app && npm run check`、`npm run typecheck:electron`、相关 vitest 用例全绿；未跑真实工具链的项明确标“未验证”

## 5. 风险与约束

- **沙箱放宽与 wrapper 绕过**：`uv run`/`poetry run`/`mvn`/`gradle`/`dotnet` 可执行任意仓库代码或子进程；必须配合 wrapper 递归校验 + 危险参数拦截 + 审批模式 + 可选 Docker 后端。
- **Prompt Cache 前缀稳定**：`cacheHint: 'stable'` 块内只放静态推导结果，不混入实时 `PATH` 探测。
- **Windows-only 现实约束**：项目当前仅面向 Windows，LSP 与 CLI shim 优先测通 Windows `.cmd`/`.bat`/`.exe`。
- **LSP server 不随应用分发**：只给安装提示，不静默安装。
- **Monorepo**：按改动文件向上找最近 manifest，不盲用仓库根命令。

## 6. 建议的拆分 PR

- **PR 0（本轮）**：本文档 + P0-0 五语言与 monorepo fixture + `app/test/languageBaseline.test.js` 基线矩阵。
- **PR 1（`feat/language-packs-core`）**：P0-1 + P0-2（含 `app/package.json` `files`、`debugAgent` bug 修复、Windows shim、wrapper 递归校验、`trustEngine`、`capabilityPolicy`、`toolLoopCallbacks`）。
- **PR 2（`feat/language-packs-context`）**：P0-3（静态 `<workspace_toolchain>`、`doctor`、`recipes`、`outputParsers`）。
- **后续**：P1-1（LSP）→ P1-2（codebaseAnalyzer）→ P1-3（桥接入）→ P2（更多语言包与生态）。
