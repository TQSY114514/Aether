# Polyglot Language Packs — P2 收尾与验证闭环 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 补齐 Language Pack Registry 的生态缺口（9/9 语言技能、每语言 Arena starter 基准、下一批语言包评估），并把设计文档里的「未验证」项变成可复跑的证据（符号准确度基线、Windows 真机工具链矩阵）。

**Architecture:** 所有产物从 `app/electron/languages/packs/*.js` 派生，不新增第二份语言表：技能文件、Arena 模板、准确度样例、验证脚本都读同一份 registry。语言包保持零依赖、Electron-free、纯 CommonJS。

**Tech Stack:** Electron 主进程（CommonJS）、vitest、Node ≥ 22（`app/package.json` 的 `engines` 是 `>=22.0.0`，锁文件里 `glob` / `minimatch` 等要求 `>=22.12.0`）、Windows `.cmd/.bat` shim。

**Spec:** `docs/superpowers/specs/2026-12-26-polyglot-agent-design.md`

## 现状盘点（2026-12-26 核对，分支 `feat/language-packs-p1` @ `5380e93`）

| 设计项 | 状态 | 证据 |
|---|---|---|
| P0-1 Registry / detect / toolchain | 已落地 | `app/electron/languages/{registry,detect,toolchain}.js`，9 个 pack |
| P0-2 验证闭环 / 沙箱 / Windows shim | 已落地 | `app/test/languageBaseline.test.js` |
| P0-3 `<workspace_toolchain>` / doctor / recipes | 已落地 | `app/test/languagePacks.test.js` P0-3 describe |
| P1-1 LSP / P1-2 codebaseAnalyzer | 已落地 | `languagePacks.test.js` P1-1 & P1-2 describe |
| P1-3 `python_exec` / `wasm_plugin_run` / `gateway_sidecar` | 已落地（默认关） | `languagePacks.test.js` P1-3 describe |
| P1-4 tree-sitter 决策门 | **未测** | 没有符号/导入准确度基线 |
| P2 第二批包 C/C++/C#/Ruby/PHP | 已落地 | 9 个 pack + fixture |
| P2 `lang-<id>` 技能 | **2/9** | 只有 `app/skills/lang-python`、`app/skills/lang-rust` |
| P2 Arena 每语言 starter benchmark | **未做** | `app/electron/ipc/arena.handler.js:438` 仍是 4 个模板 |
| 真机工具链验证 | **未验证** | 现有测试只断言命令解析，不实际执行 |
| 下一批候选 Dart / Shell / SQL / Lua / Elixir | **未评估** | — |
| 设计文档 / CHANGELOG | **未更新** | 文档状态仍是「草案」；CHANGELOG 停在 1.2.1 |

## Global Constraints

- `app/electron/languages/` 下零依赖、Electron-free、纯 CommonJS；禁止 TS 注解与 `import`/`export`。
- 新增顶层目录必须同步进两处 `files` 白名单：`app/package.json`（npm 发布）与 `app/electron-builder.yml`（桌面安装包）；`electron/languages/` 已在 package.json，`skills/lang-*/` 两处都缺。
- `app/src` 渲染层的新用户可见字符串 → `app/src/utils/i18n-en-base.json`，并在 `i18n-translations.json` 的 zh-CN / zh-TW 补齐译文（缺译文 `prompt-perf-i18n.test.ts` 会红）→ `node app/src/utils/gen-i18n.js`；不得手改 `i18n.ts`。主进程返回的数据文案（`arena.handler.js` 的 benchmark 模板、`recipes/registry.js`）沿用现有中文硬编码惯例，不建 i18n 键。
- 顶层常驻工具锁 10 个（`CORE_10_SET`），新工具只走 `call_extended_tool`；本计划不新增工具。
- 沙箱默认拒绝：`sandbox.allow` 只放白名单；wrapper 必须 `subcommandPrefix` + `allowedTargets`；publish/upload/push/deploy 进 `dangerous` 正则。
- Windows `.cmd`/`.bat` shim 一律走 `lspClient.resolveCommandOnPath` / `buildSpawnInvocation`。
- `<workspace_toolchain>`（`cacheHint: 'stable'`）只放静态推导结果，不混实时 PATH 探测。
- LSP server 只给安装提示，不自动安装。
- 每个代码任务结束跑 `cd app && npx vitest run test/languagePacks.test.js <新测试>`；涉及 UI 再跑 `npm run check`；没真跑过的项必须显式标「未验证」。
- 不要 `git add` 工作区里与本计划无关的未暂存改动（`app/src/utils/theme.ts`、`app/src/index.css`、`docs/ui-design.md`、`app/src/components/**` 等）。

## Review Focus

1. **未知/空仓库**：无 manifest、无源码的目录 → `detectWorkspaceLanguages` 返回空，调用方回退旧行为（`npm test` 等），不得抛错。
2. **Windows 含空格路径**：`C:\Users\...\My App\` 这类目录下，`.cmd` shim 与 `cmd.exe /c` 引号仍要生效。
3. **wrapper 绕过**：`uv run`、`bundle exec`、`poetry run` 只放行 `allowedTargets`；`--python 3.11`、绝对路径、`python -c` / `ruby -e` / `php -r` 内联代码必须被拒。
4. **漂移防护**：技能文件、Arena 模板里写死的命令与 pack 不一致时，测试必须红。
5. **跨语言误吃**：`.cpp` 必须走 `extractC`、`.kt` 必须走 `extractJava`，不能被 JS/其他正则先吃掉。

---

### Task 1: 冻结基线

**Files:** 无改动（只验证，记录写进本文件末尾「执行记录」）

**Interfaces:** 无

- [ ] **Step 1: 跑静态闸门**

Run: `cd app && npm run check`
Expected: `check-ipc` / `check-deps` / `check-architecture` / `check-ui-tokens` / `check-hygiene` 与 `tsc --noEmit` 全部退出码 0。失败时只允许修语言包相关文件，不碰无关 WIP 文件。

- [ ] **Step 2: 跑相关单测**

Run: `cd app && npx vitest run test/languagePacks.test.js test/languageBaseline.test.js test/sweBench.test.js`
Expected: 三个文件全绿。

- [ ] **Step 3: 记录基线**

在本文末尾「执行记录」写：`git rev-parse --short HEAD` 的值，以及 `git status --short` 里属于无关 WIP 的文件列表（这些文件本计划不提交）。

---

### Task 2: 补全 7 个 `lang-<id>` 技能 + 打包白名单

**Files:**
- Create: `app/skills/lang-node/SKILL.md`、`lang-go`、`lang-java`、`lang-cpp`、`lang-csharp`、`lang-ruby`、`lang-php` 各一个
- Modify: `app/package.json`（`files` 里补 `skills/lang-*/` 共 9 条，含已有的 python / rust）
- Modify: `app/electron-builder.yml`（`files:` 列表在 `- skills/diagram-design/**/*` 后加 `- skills/lang-*/**/*`；桌面安装包按这份单独白名单打包，只改 package.json 安装包里不会有这些技能）
- Modify: `app/test/languagePacks.test.js`（文件末尾新增 describe）

**Interfaces:**
- Consumes: `registry.listPacks()` → `{ id, displayName, toolchain: { test: string[], lint: string[] }, promptHints: string }`
- Produces: 9 个 `app/skills/lang-<pack.id>/SKILL.md`，frontmatter `name: lang-<pack.id>`；技能加载器（`app/electron/llm/skills.js:129` 读 `app/skills`）自动发现，无需注册

- [ ] **Step 1: 写失败测试**（追加到 `app/test/languagePacks.test.js` 末尾；该文件已有 `fs`、`path`、`__dirname`、`registry` 导入）

```js
describe('P2 ecosystem: bundled lang skills & package whitelist', () => {
  it('ships a lang-<packId> SKILL.md for every registered pack and lists it in package.json + electron-builder.yml files', () => {
    const skillsRoot = path.join(__dirname, '..', 'skills')
    const pkgFiles = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).files
    for (const pack of registry.listPacks()) {
      const dirName = `lang-${pack.id}`
      const file = path.join(skillsRoot, dirName, 'SKILL.md')
      expect(fs.existsSync(file), `missing skill ${dirName}`).toBe(true)
      const md = fs.readFileSync(file, 'utf8')
      expect(md).toMatch(new RegExp(`^name:\\s*${dirName}$`, 'm'))
      expect(md).toMatch(/^description:\s*\S+/m)
      const testCmds = (pack.toolchain.test || []).filter(Boolean)
      expect(testCmds.some((c) => md.includes(c)), `${dirName} must mention a default test command`).toBe(true)
      const lintCmds = (pack.toolchain.lint || []).filter(Boolean)
      if (lintCmds.length) {
        expect(lintCmds.some((c) => md.includes(c)), `${dirName} must mention a default lint command`).toBe(true)
      }
      expect(pkgFiles, `package.json files must include skills/${dirName}/`).toContain(`skills/${dirName}/`)
    }
    const builderYml = fs.readFileSync(path.join(__dirname, '..', 'electron-builder.yml'), 'utf8')
    expect(builderYml, 'electron-builder.yml must ship skills/lang-*/').toContain('skills/lang-*/')
  })
})
```

- [ ] **Step 2: 跑测试确认红**

Run: `cd app && npx vitest run test/languagePacks.test.js -t "bundled lang skills"`
Expected: FAIL — 缺 `lang-node`（以及 `skills/lang-*` 的 whitelist 条目）。

- [ ] **Step 3: 写 7 个 SKILL.md**

每个文件按下面模板；正文以该 pack 的 `promptHints` 为骨架（逐条改成编号约定并加粗小标题），并原样出现 `pack.toolchain.test` 里至少一条命令（有 lint 的 pack 还要出现 `pack.toolchain.lint` 里至少一条）。以 `app/skills/lang-go/SKILL.md` 为例（其余 6 个同构；数据取自 `cd app && node -e "console.log(require('./electron/languages/registry').getPack('go').promptHints)"`——相对 require 以 `app/` 为 cwd，从仓库根直接跑会 `MODULE_NOT_FOUND`）：

```md
---
name: lang-go
description: Go module scoping, go test/go vet defaults, and Windows PATH conventions.
---

# Go Workflow Conventions

1. **Test & lint**: run `go test ./...`; lint with `go vet ./...` (`golint` is deprecated and removed).
2. **Test layout**: keep tests colocated as `*_test.go` in the same package.
3. **Workspaces**: in a `go.work` repo, run commands from the module dir that owns the changed `go.mod`.
4. **Never publish from the agent loop**: install/publish commands are approval-gated; do not bypass the sandbox.
```

其余 pack 的默认命令（来自 registry，写技能时必须命中其一）：
- node：test `pnpm test` / `npm test`；lint `pnpm run lint` / `npm run lint`
- java：test `mvn test` / `gradle test`；lint `mvn checkstyle:check` / `gradle check`
- cpp：test `ctest --no-tests=error --output-on-failure`；无 lint
- csharp：test `dotnet test`；lint `dotnet format --verify-no-changes`
- ruby：test `bundle exec rspec` / `bundle exec rake test`；lint `bundle exec rubocop`
- php：test `composer test` / `./vendor/bin/phpunit`；lint `composer lint` / `php -l`

- [ ] **Step 4: 补 `app/package.json` 与 `app/electron-builder.yml` 的 `files`**

`app/package.json`：在 `"skills/diagram-design/"` 后追加 9 行：`"skills/lang-node/"`, `"skills/lang-python/"`, `"skills/lang-go/"`, `"skills/lang-rust/"`, `"skills/lang-java/"`, `"skills/lang-cpp/"`, `"skills/lang-csharp/"`, `"skills/lang-ruby/"`, `"skills/lang-php/"`（保持现有缩进与逗号风格）。

`app/electron-builder.yml`：`files:` 列表里 `- skills/diagram-design/**/*` 之后加一行 `- skills/lang-*/**/*`（桌面安装包按这份白名单打包）。

- [ ] **Step 5: 跑测试确认绿**

Run: `cd app && npx vitest run test/languagePacks.test.js -t "bundled lang skills"`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add app/skills/lang-* app/package.json app/electron-builder.yml app/test/languagePacks.test.js
git commit -m "feat(languages): ship bundled lang-<id> skills for all 9 packs"
```

---

### Task 3: Arena 每语言 Starter Benchmark（从 pack 派生）

**Files:**
- Create: `app/electron/languages/starterBenchmarks.js`
- Modify: `app/electron/ipc/arena.handler.js:438-500`（`arena:benchmark-templates` 返回数组尾部展开新模板）
- Test: `app/test/sweBench.test.js`（`provides SWE-bench core templates...` 那个 describe 里追加用例）

**Interfaces:**
- Produces: `const { buildLanguageBenchmarks } = require('./starterBenchmarks')` → `buildLanguageBenchmarks(): Array<{ id: string, name: string, category: string, prompt: string, description: string, tasks: string[] }>`，`id` 恒为 `` `starter-${pack.id}-repair` ``。`category` / `prompt` 是必填字段：`ArenaPage.tsx:35` 的 `BenchmarkTemplate` 接口要求二者，回放按钮读 `tpl.prompt`（`setPrompt(tpl.prompt)`），角标读 `tpl.category`
- Consumes: `registry.listPacks()`；每个 pack 的 `id`、`displayName`、`toolchain.test[0]`（缺失就跳过该 pack，不要拼出 `undefined`）与可选的 `toolchain.lint[0]`（C/C++ 的 `lint` 是空数组，不能拿 `test[0]` 顶上）
- i18n: 模板的 `name` / `description` / `tasks` 是主进程返回的数据文案，跟 `arena.handler.js` 现有 4 个模板一样中文硬编码，不进 `i18n-en-base.json`（那里只收 `app/src` 的 `t()` 字面量键）

- [ ] **Step 1: 写失败测试**（`app/test/sweBench.test.js`，在现有 `provides SWE-bench core templates via arena:benchmark-templates` 用例之后；该文件用 `createRequire` 的 `require`，测试里这样取 registry：`const langRegistry = require('../electron/languages/registry')`）

```js
it('provides one starter benchmark per language pack, derived from registry commands', async () => {
  const templates = await handlers['arena:benchmark-templates']()
  for (const pack of langRegistry.listPacks()) {
    const t = templates.find((x) => x.id === `starter-${pack.id}-repair`)
    expect(t, `missing starter template for ${pack.id}`).toBeDefined()
    expect(t.name).toContain(pack.displayName)
    expect(typeof t.category).toBe('string')
    expect(t.category.length).toBeGreaterThan(0)
    expect(typeof t.prompt).toBe('string')
    expect(t.prompt.length).toBeGreaterThan(0)
    expect(Array.isArray(t.tasks)).toBe(true)
    expect(t.tasks.length).toBeGreaterThanOrEqual(3)
    expect(pack.toolchain.test[0]).toBeDefined()
    expect(t.tasks.join('\n')).toContain(pack.toolchain.test[0])
    if (pack.toolchain.lint[0]) expect(t.tasks.join('\n')).toContain(pack.toolchain.lint[0])
  }
})
```

- [ ] **Step 2: 跑测试确认红**

Run: `cd app && npx vitest run test/sweBench.test.js -t "one starter benchmark per language pack"`
Expected: FAIL — `missing starter template for node`。

- [ ] **Step 3: 实现 `app/electron/languages/starterBenchmarks.js`**

```js
'use strict'

/**
 * Per-language Arena starter benchmarks, derived from the Language Pack
 * Registry so commands can never drift from `packs/*.js`.
 * Zero-dependency, Electron-free plain CommonJS.
 */

const { listPacks } = require('./registry')

function buildLanguageBenchmarks() {
  return listPacks().flatMap((pack) => {
    const testCmd = (pack.toolchain.test || [])[0]
    if (!testCmd) return []
    const lintCmd = (pack.toolchain.lint || [])[0] || null
    const checkCmd = (pack.toolchain.typecheck || [])[0] || (pack.toolchain.build || [])[0] || null
    const tasks = [
      `使用 <workspace_toolchain> 中的测试命令（默认 ${testCmd}）定位并修复失败用例，保持对外 API 不变`,
      lintCmd
        ? `修复 lint 告警（默认 ${lintCmd}），不引入新的警告`
        : `确认编译告警为零（默认 ${checkCmd}），不引入新的告警`,
      `为修改点补一个覆盖边界分支的测试，并让 ${testCmd} 全部通过`,
    ]
    return [{
      id: `starter-${pack.id}-repair`,
      name: `Starter: ${pack.displayName} 修复基准`,
      category: 'starter',
      description: `${pack.displayName} 项目的默认测试与检查修复（命令取自 Language Pack Registry）`,
      prompt: tasks.join('\n'),
      tasks,
    }]
  })
}

module.exports = { buildLanguageBenchmarks }
```

- [ ] **Step 4: 接线到 handler**

`app/electron/ipc/arena.handler.js` 顶部（其它 require 旁边）加 `const { buildLanguageBenchmarks } = require('../languages/starterBenchmarks')`；`ipcMain.handle('arena:benchmark-templates', () => { return [ ...现有 4 个模板..., ...buildLanguageBenchmarks() ] })`。

- [ ] **Step 5: 跑测试确认绿 + 闸门**

Run: `cd app && npx vitest run test/sweBench.test.js test/languagePacks.test.js`
Expected: PASS。
Run: `cd app && npm run check`
Expected: 全绿。注意 `check-architecture` 的 Gate 1（Electron-free）只扫 `electron/sdk/` 和 `tui/`，不覆盖 `electron/languages/`；`languages/` 只有 Gate 5 的 CommonJS 纯净检查。`starterBenchmarks.js` 里不要 `require('electron')`，这条靠 review 把关。

- [ ] **Step 6: 提交**

```bash
git add app/electron/languages/starterBenchmarks.js app/electron/ipc/arena.handler.js app/test/sweBench.test.js
git commit -m "feat(languages): derive per-language Arena starter benchmarks from registry"
```

---

### Task 4: 符号 / 导入准确度基线（P1-4 决策门）

**Files:**
- Create: `app/test/fixtures/languages/symbols/sample.{js,py,go,rs,java,cpp,cs,php,rb}`（9 个样例文件）
- Create: `app/test/symbolAccuracy.test.js`
- Modify: `docs/superpowers/specs/2026-12-26-polyglot-agent-design.md`（新增「P1-4 决策记录」小节，附实测表）

**Interfaces:**
- Consumes: `symbolExtractor.extractFile(filePath, content)` → `{ symbols: string[], imports: string[] }`
- Produces: 每语言 `recall` / `falsePositiveRate`；判定式：任一语言 `recall < 0.9` 或 `falsePositiveRate > 0.1` → 决策门「触发」

- [ ] **Step 1: 写样例与失败测试**

每个样例覆盖该语言最常见但正则容易漏的构造（多行 import 块、enum/trait、带多个修饰符的方法、`impl` 内方法、`::` 限定定义、`namespace` 包裹类）；**样例里声明的符号与导入必须与下面 `CASES` 的期望集合一字不差**（多一个少一个都会影响 recall / precision）。测试用「期望集合」对照抽取结果，先写测试：

```js
// app/test/symbolAccuracy.test.js
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'
import symbolExtractor from '../electron/context/symbolExtractor'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SAMPLES = path.join(__dirname, 'fixtures', 'languages', 'symbols')

// 决策门触发后改成 true：测量和 console.log 照常跑，只跳过断言（见 Step 3）。
// 不要用 describe.skip —— 连测量和 console.log 也会被跳过。
const GATE_TRIGGERED = false

// 期望值 = 样例文件里人为声明的符号与导入（不是当前抽取器的输出）
const CASES = [
  { id: 'node', file: 'sample.js', symbols: ['Sample', 'add', 'helper', 'internal'], imports: ['node:fs'] },
  { id: 'python', file: 'sample.py', symbols: ['Sample', 'add', 'helper'], imports: ['os', 'typing'] },
  { id: 'go', file: 'sample.go', symbols: ['Shape', 'Rect', 'Area', 'NewRect', 'helper'], imports: ['fmt', 'strings'] },
  { id: 'rust', file: 'sample.rs', symbols: ['Counter', 'Kind', 'Shape', 'new', 'inc', 'main'], imports: ['std'] },
  { id: 'java', file: 'sample.java', symbols: ['Sample', 'add', 'name'], imports: ['List'] },
  { id: 'cpp', file: 'sample.cpp', symbols: ['demo', 'Sample', 'add'], imports: ['vector'] },
  { id: 'csharp', file: 'sample.cs', symbols: ['Sample', 'Add', 'Name'], imports: ['System'] },
  { id: 'php', file: 'sample.php', symbols: ['Sample', 'add', 'name'], imports: [] },
  { id: 'ruby', file: 'sample.rb', symbols: ['Demo', 'Sample', 'add', 'name'], imports: ['json'] },
]

function rate(expected, actual) {
  const exp = new Set(expected)
  const act = new Set(actual)
  const hit = [...exp].filter((x) => act.has(x)).length
  return {
    recall: exp.size ? hit / exp.size : 1,
    falsePositive: act.size ? (act.size - hit) / act.size : 0,
  }
}

describe('P1-4 decision gate: symbol & import accuracy baseline', () => {
  for (const c of CASES) {
    it(`${c.id}: recall >= 0.9 and false-positive rate <= 0.1`, () => {
      const content = fs.readFileSync(path.join(SAMPLES, c.file), 'utf8')
      const res = symbolExtractor.extractFile(path.join(SAMPLES, c.file), content)
      expect(res).not.toBeNull()
      const s = rate(c.symbols, res.symbols)
      const i = rate(c.imports, res.imports)
      console.log(`[symbol-accuracy] ${c.id}: symbols recall=${s.recall.toFixed(2)} fp=${s.falsePositive.toFixed(2)}; imports recall=${i.recall.toFixed(2)} fp=${i.falsePositive.toFixed(2)}`)
      if (GATE_TRIGGERED) return
      expect(s.recall, `${c.id} symbols recall`).toBeGreaterThanOrEqual(0.9)
      expect(s.falsePositive, `${c.id} symbols fp`).toBeLessThanOrEqual(0.1)
      expect(i.recall, `${c.id} imports recall`).toBeGreaterThanOrEqual(0.9)
      expect(i.falsePositive, `${c.id} imports fp`).toBeLessThanOrEqual(0.1)
    })
  }
})
```

- [ ] **Step 2: 跑测量**

Run: `cd app && npx vitest run test/symbolAccuracy.test.js`
Expected: 打印 9 行 `[symbol-accuracy] ...`。**已知大概率会红**（静态核对：Go 多行 `import (...)` 抽不到 → imports recall 0；Rust `enum` 未解析 → 5/6；C# `private static string Name()` 未解析 → 2/3）。

- [ ] **Step 3: 写下决策记录**

把 9 行实测值抄成表，写进 `docs/superpowers/specs/2026-12-26-polyglot-agent-design.md` 的 `### P1-4 tree-sitter WASM（决策门）` 小节下新增的「决策记录（2026-12-26）」段落：触发 → 结论「触发」，并列出触发语言与漏检项；全部达标 → 结论「不触发，维持正则」并把测试保留为回归护栏。

**触发时不要在本计划里改正则或上 tree-sitter**：把测试文件顶部的 `GATE_TRIGGERED` 改成 `true`，并在旁边注释写明触发语言与漏检项。不要改成 `describe.skip`——那会把测量和 `console.log` 一起跳掉，手动跑就复测不了了；`GATE_TRIGGERED = true` 时测量与日志照跑，只是跳过四条 `expect`。下一步另开 spec 评估 `web-tree-sitter`；不触发则保持 `false`，断言继续当回归护栏。

- [ ] **Step 4: 提交**

```bash
git add app/test/symbolAccuracy.test.js app/test/fixtures/languages/symbols docs/superpowers/specs/2026-12-26-polyglot-agent-design.md
git commit -m "test(languages): measure symbol/import accuracy and record P1-4 gate decision"
```

---

### Task 5: Windows 真机工具链验证矩阵

**Files:**
- Create: `app/scripts/verify-language-toolchains.js`（scripts/ 被 .gitignore，需 `git add -f`）
- Modify: `docs/superpowers/specs/2026-12-26-polyglot-agent-design.md`（新增「真机验证矩阵（Windows）」小节）

**Interfaces:**
- Consumes: `registry.listPacks()`、`toolchain.resolveToolchain(dir, { language: pack.id, commandExists })`、`lspClient.resolveCommandOnPath(bin)`、`lspClient.buildSpawnInvocation(file, args)`
- Produces: stdout 每个 pack 一行 `PASS|FAIL|SKIP <id> <command> (exit <n>, <ms>ms)`，紧跟一行 `  evidence: <stdout 最后一行>`（测试计数证据）；存在 FAIL 时退出码 1，否则 0；支持 `node scripts/verify-language-toolchains.js go node` 只跑指定 id

- [ ] **Step 1: 写脚本**

`app/scripts/verify-language-toolchains.js` 骨架：

```js
// Run from app/: node scripts/verify-language-toolchains.js [packId...]
const path = require('path')
const { spawnSync } = require('child_process')
const { listPacks } = require('../electron/languages/registry')
const toolchain = require('../electron/languages/toolchain')
const lspClient = require('../electron/context/lspClient')

const FIXTURES = path.join(__dirname, '..', 'test', 'fixtures', 'languages')
const only = process.argv.slice(2).filter((a) => !a.startsWith('-'))
let failed = 0

// "python -m pytest" -> ['python', ['-m', 'pytest']]（不经过 shell）
function splitCmd(cmd) {
  const parts = String(cmd).match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || []
  return [parts[0], parts.slice(1).map((a) => a.replace(/^["']|["']$/g, ''))]
}

const lastLine = (s) => String(s || '').trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] || ''

for (const pack of listPacks()) {
  if (only.length && !only.includes(pack.id)) continue
  const dir = path.join(FIXTURES, pack.id)
  // 传 commandExists：首选 runner 不在 PATH 时，resolveToolchain 会选已安装的替代（如 pytest 缺失时用 python -m pytest）
  const tc = toolchain.resolveToolchain(dir, {
    language: pack.id,
    commandExists: (bin) => Boolean(lspClient.resolveCommandOnPath(bin)),
  })
  const cmd = tc && tc.test
  if (!cmd) { console.log(`SKIP ${pack.id} (no test command on PATH)`); continue }
  const [prog, args] = splitCmd(cmd)
  const resolved = lspClient.resolveCommandOnPath(prog)
  if (!resolved) { console.log(`SKIP ${pack.id} ${cmd} (missing ${prog} on PATH)`); continue }
  // 走生产同款的 .cmd/.bat shim 解析（cmd.exe /c + 引号），不要 shell: true 绕开它
  const inv = lspClient.buildSpawnInvocation(resolved, args)
  if (!inv) { console.log(`SKIP ${pack.id} ${cmd} (buildSpawnInvocation returned null)`); continue }
  const started = Date.now()
  const res = spawnSync(inv.file, inv.args, {
    ...inv.options,
    cwd: dir,
    timeout: 120000,
    encoding: 'utf8',
    env: { ...process.env, ...(inv.options.env || {}), CI: '1' },
  })
  const ms = Date.now() - started
  const ok = res.status === 0
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${pack.id} ${cmd} (exit ${res.status ?? 'null'}, ${ms}ms)`)
  console.log(`  evidence: ${(lastLine(res.stdout) || lastLine(res.stderr)).slice(0, 300)}`)
  if (!ok) console.log((res.stdout || '').slice(-800), (res.stderr || '').slice(-800))
}

process.exit(failed ? 1 : 0)
```

- [ ] **Step 2: 在本机跑**

Run: `cd app && node scripts/verify-language-toolchains.js`
Expected: 至少跑完 9 行（PASS/FAIL/SKIP）。本机 2026-12-26 核对：`node`/`python`/`go`/`java`/`dotnet`/`docker` 在 PATH，`pytest`/`cargo`/`mvn`/`gradle`/`ruby`/`php` 不在 → 首选 runner 缺二进制的必须 SKIP 而不是 FAIL（`commandExists` 会先挑已装好的替代命令）。

**退出码 0 不等于真的跑了测试**：`dotnet test`（项目没有 test SDK）、`mvn test`（pom 没有测试依赖）都可能在 0 测试时也退出 0。每行都要看紧跟的 `evidence:` 里有没有测试计数（`Tests run: N`、`N passed`、`100% tests passed`、`ok  <pkg>`、`N examples, 0 failures`、`OK (N tests)`）；看不到测试计数的一律记「未验证（无测试证据）」，不能算 PASS。

**已知 fixture 缺口**（2026-12-26 静态核对；本计划只记录，不改 fixture）：`test/fixtures/languages/cpp` 只有 `CMakeLists.txt`，`ctest` 之前要先 `cmake -S . -B build && cmake --build build`；`java/pom.xml` 只有 spring-boot-starter、没有 JUnit Jupiter（`src/test/java/AppTest.java` 依赖它）；`csharp/Fixture.csproj` 是 `Microsoft.NET.Sdk.Web`、没有 `Microsoft.NET.Test.Sdk` / 测试框架，`dotnet test` 可能发现 0 个测试。

- [ ] **Step 3: 记录矩阵**

把完整输出（含每行 `evidence:` 与 FAIL 的尾部日志摘要）写进设计文档新增的「真机验证矩阵（Windows）」小节：`语言 | 命令 | 结果 | 证据（测试计数） | 说明`。只有退出码 0、看不到测试计数的记「未验证（无测试证据）」；FAIL 若不是语言包数据问题（如本机缺 pytest 模块导致 `python -m pytest` 失败），不修，记为「未验证/环境缺失」。

- [ ] **Step 4: 提交**

```bash
git add -f app/scripts/verify-language-toolchains.js
git add docs/superpowers/specs/2026-12-26-polyglot-agent-design.md
git commit -m "chore(languages): add Windows real-toolchain verification harness and matrix"
```

---

### Task 6: 下一批语言包评估记录（Dart / Shell / SQL / Lua / Elixir）

**Files:**
- Create: `docs/superpowers/specs/2026-12-26-next-language-packs.md`
- 不改运行时代码

**Interfaces:** 无

- [ ] **Step 1: 逐项收集事实**（每条都要有文件/命令证据，不许猜）

对每个候选填：`manifest / lockfile`、默认 `test` / `lint`、LSP server 与 `lspClient.LSP_LANGUAGE_IDS` 是否已预留（已知 `.dart`→dart、`.sh`→shellscript 已在）、Windows 上命令是否 `.cmd` shim、沙箱风险（wrapper / 内联代码 / 会执行仓库代码的命令）、是否已有 `symbols.extractor`。

- [ ] **Step 2: 写评估文档**

文档里给每个候选一个结论（`建议下一批` / `待定` / `不做`）和一句理由；结论规则：没有稳定 manifest 或没有约定俗成的测试命令 → `待定`；沙箱无法在不放宽白名单的前提下约束 → `不做`；其余有真实用户语言诉求 → `建议下一批`。文档末尾列出「若采纳，按 `2026-12-26-polyglot-agent-design.md` §4 DoD 的 checklist」。

- [ ] **Step 3: 提交**

```bash
git add docs/superpowers/specs/2026-12-26-next-language-packs.md
git commit -m "docs(languages): evaluate next-batch language pack candidates"
```

---

### Task 7: 文档与 CHANGELOG 收尾

**Files:**
- Modify: `docs/superpowers/specs/2026-12-26-polyglot-agent-design.md`（顶部「状态」从「草案」改为按实际进度：P0/P1/P2 已落地项 + 未验证项列表）
- Modify: `CHANGELOG.md`（新增 unreleased 小节：Language Packs 系列）
- Modify: `docs/roadmap.md:185`（「下一步」链接旁补当前状态一行）

**Interfaces:** 无

- [ ] **Step 1: 更新设计文档状态** —— 写「已落地 / 未验证（引用 Task 4/5 记录）」两行，不写未发生的事。
- [ ] **Step 2: 写 CHANGELOG 条目** —— 只列本计划完成的东西，未验证项明确标「未验证」。
- [ ] **Step 3: 提交**

```bash
git add docs/superpowers/specs/2026-12-26-polyglot-agent-design.md CHANGELOG.md docs/roadmap.md
git commit -m "docs: update polyglot language pack status and changelog"
```

---

## 执行记录

（Task 1 Step 3 填写：HEAD、无关 WIP 文件列表、各 Task 完成日期）
