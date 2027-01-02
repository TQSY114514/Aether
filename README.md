<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/readme-hero-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./assets/readme-hero-light.png" />
  <img src="./assets/readme-hero.png" width="900" alt="Aether — Local-first AI coding workbench with Arena 2.0, Plan/Act/YOLO gate, pre-write snapshots, and AutoMemory" />
</picture>

# Aether

### Local-first AI coding workbench with built-in multi-model Arena, pre-write snapshots, and `<2ms` SQLite memory.

Desktop (Windows) · Terminal TUI · Headless CLI · Electron-free SDK — one shared agent runtime and local SQLite store.

[![release](https://img.shields.io/github/v/release/TQSY114514/Aether.svg?style=flat-square&color=8250df&labelColor=161b22&label=release)](https://github.com/TQSY114514/Aether/releases)
[![downloads](https://img.shields.io/github/downloads/TQSY114514/Aether/total?style=flat-square&color=3fb950&labelColor=161b22&logo=github&logoColor=white&label=downloads)](https://github.com/TQSY114514/Aether/releases)
[![npm downloads](https://img.shields.io/npm/dt/aetherai.svg?style=flat-square&color=3fb950&labelColor=161b22&logo=npm&logoColor=white&label=downloads)](https://www.npmjs.com/package/aetherai)
[![npm](https://img.shields.io/npm/v/aetherai.svg?style=flat-square&color=cb3837&labelColor=161b22&logo=npm&logoColor=white)](https://www.npmjs.com/package/aetherai)
[![ci](https://img.shields.io/github/actions/workflow/status/TQSY114514/Aether/ci.yml?branch=master&event=push&style=flat-square&label=ci&labelColor=161b22&logo=githubactions&logoColor=white)](https://github.com/TQSY114514/Aether/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-8b949e?style=flat-square&labelColor=161b22&label=license)](./LICENSE)
[![platform](https://img.shields.io/badge/platform-Windows-0078d4?style=flat-square&labelColor=161b22&logo=windows&logoColor=white)](#1-windows-desktop-primary-edition)

**[English](./README.md)** · [简体中文](./README.zh-CN.md) · [日本語](./README.ja.md)

</div>

---

## Why Aether

Most coding agents ask you to pick one model and trust it blindly. Aether treats models as pluggable engines and closes the loop between **evaluating models on your own tasks**, **keeping project context local**, and **making edits safely reversible**.

- **Compare models on real tasks (Arena 2.0)**: Run the same prompt concurrently across 2–4 models, vote blindly to update per-intent local ELO (`Coding`, `Reasoning`, `Translation`), run built-in benchmark suites, and apply the winning diff straight to disk (`arena:apply-patch`).
- **Edit fast, revert cleanly (`Plan / Act / YOLO`)**: `Plan` stays strictly read-only. `Act` runs normal workspace and user-directory edits (Soft-CWD) without constant modal prompts, captures pre-write Git-tree/incremental snapshots before modifying files, renders inline red/green Diff cards with 1-click `[Revert]`, and still asks before touching secrets (`.env*`, `*.pem`, `*.key`) or running destructive shell commands. `YOLO` skips confirmation prompts while keeping system-wipe and pre-push guards.
- **Zero-roundtrip local memory (AutoMemory)**: SQLite WAL + FTS5 + knowledge graph prefetch injects relevant context in `<2ms` with no extra LLM tool call. A compact `[Memory · X hits]` capsule exposes *Why Injected* provenance, 1-click removal, `AGENTS.md` pinning (realpath/symlink-safe), `<untrusted_memory>` sandboxing, and inline `SKILL.md` distillation.
- **Cache-friendly agent runtime across GUI, TUI & SDK**: 10 fixed top-level tool schemas keep API prompt prefix caches stable across turns (`~100%` prefix-cache reuse), backed by role-scoped subagent pools, `call_extended_tool`, 5-tier thinking depth, hash-anchored edits, live cost/iteration circuit breakers, MCP stdio servers, and Local / Docker execution backends (with an SSH backend module under `app/electron/exec/`).

---

## Where Aether Fits

| Capability | Typical single-model CLI agent | Cloud IDE assistant | **Aether** |
| :--- | :--- | :--- | :--- |
| Model choice & comparison | Usually locked to 1 provider/model | Managed subscriptions | **BYO API / Ollama + built-in Arena 2.0** |
| Apply winning comparison diff to disk | Manual copy/paste | Manual | **1-click `arena:apply-patch`** |
| Edit safety & rollback | Git undo / manual checkpoints | Editor history | **Pre-write snapshot + inline `[Revert]`** |
| Persistent local memory | Flat markdown rules only | Cloud or workspace rules | **SQLite FTS5 + KG (`<2ms`) + `AGENTS.md`** |
| Clients sharing one runtime & DB | CLI only | Editor only | **Windows GUI + Ink TUI + CLI + Node SDK** |

Aether is local-first: sessions, memories, evaluation data, and encrypted provider credentials live in your local SQLite database. Prompts and code sent to a hosted model provider remain subject to that provider's data-handling policy.

---

## Quick Start

### 1. Windows Desktop (Primary Edition)

Download from [GitHub Releases](https://github.com/TQSY114514/Aether/releases):

- **`aetherai-setup-x.y.z.exe`** — Standard installer with shortcuts and auto-updates (**recommended**).
- **`aetherai-x.y.z.exe`** — Portable single-file executable (no installation).

> **Windows SmartScreen**: Aether is maintained by an independent developer without a commercial code-signing certificate. If Windows Defender shows *"Windows protected your PC"*, click **More info → Run anyway** (details: [docs/smart-screen-faq.md](./docs/smart-screen-faq.md)).

### 2. Terminal TUI, Headless CLI & SDK (Node.js ≥ 22)

```bash
# Install CLI and Electron-free SDK globally
npm install -g aetherai

# List configured models
aether --list-models

# Run a one-shot task
aether "run test suite and fix failing unit tests" --model deepseek

# Preview command permission decision (dry-run; excludes runtime sandbox checks)
aether rules check "npm test" --mode plan

# Start the headless JSONL RPC server
aether --mode rpc

# From a source checkout (install both app/ and app/tui/ deps once first):
cd app && npm install
cd tui && npm install && cd ..
node cli.js tui
node cli.js tui --session 42
```

> **Note**: The interactive Ink 7 terminal TUI (`app/tui/`) currently runs from a source checkout after installing dependencies in both `app/` (for `better-sqlite3` and the shared runtime) and `app/tui/`. See [docs/tui-keys.md](./docs/tui-keys.md) for TUI shortcuts (`Shift+Tab`, `Ctrl+O`, `/diff`, `/undo`, `/compact`, `/compress-fast`). The published `aetherai` npm tarball ships the headless CLI and Electron-free SDK (`aetherai/sdk`).

### 3. Configure Providers

Open **Settings → Providers** and add one or more endpoints (supports OpenAI Chat `/chat/completions`, Anthropic `/messages`, and OpenAI Responses `/responses`; Gemini works via OpenAI-compatible endpoints such as OpenRouter):

| Provider | Wire Format | Base URL Example | Typical Use |
| :--- | :--- | :--- | :--- |
| **DeepSeek API** | OpenAI-compatible | `https://api.deepseek.com/v1` | Low-cost daily coding and debugging |
| **OpenRouter** | OpenAI-compatible | `https://openrouter.ai/api/v1` | One key for Claude, GPT, Gemini, Qwen; ideal for **Arena** |
| **Ollama / LM Studio** | OpenAI-compatible | `http://127.0.0.1:11434/v1` | Fully offline local inference with zero API cost |

### 4. Build from Source or Try the Local Demo

```bash
git clone https://github.com/TQSY114514/Aether.git
cd Aether

# Windows: installs deps, builds frontend, launches Electron
.\start.bat          # PowerShell (auto-rebuilds when git HEAD changes; pass --build to force)

# macOS / Linux: install TUI deps once (start.sh handles app/), then launch TUI (add --desktop for GUI)
(cd app/tui && npm install)
./start.sh
./start.sh --desktop
```

An in-repo browser showcase (`45s Interactive Workbench Demo`) also lives under [website/](./website/README.md) (install `app/` dependencies first, then run `cd website && npm ci && npm run dev`).

---

## Architecture at a Glance

```mermaid
flowchart LR
  Input["User Input"] --> Router["Prefix-Cache-Safe Router<br/>(10 Fixed Schemas, ~100% Cache Hit)"]
  Router --> ModeCheck{"Plan / Act / YOLO Gate"}
  ModeCheck -- "Plan Mode" --> ReadOnly["Read & Search Tools<br/>+ Structured session_plan"]
  ModeCheck -- "Act Mode" --> RiskCheck{"High-Risk Checks<br/>(Secrets / Destructive Shell)"}
  ModeCheck -- "YOLO Mode" --> Snap["Pre-Write Snapshot<br/>(Git Tree / Incremental)"]
  RiskCheck -- "High Risk Detected" --> Confirm["Manual Confirmation Card"]
  RiskCheck -- "Safe / Soft-CWD" --> Snap
  Confirm -- "Approved" --> Snap
  Snap --> Exec["Execution Backend<br/>(Local / Docker)"]
  Exec --> InlineDiff["Inline Diff Preview<br/>+ 1-Click [Revert] Button"]
  InlineDiff --> Sanitize["toolResultMiddleware<br/>(Secret Redaction + Disk Spill)"]
  Sanitize --> Loop["Next Turn Loop"]
```

The 10 fixed top-level schemas in `CORE_10_TOOLS` are:
`read_file`, `edit_file`, `write_file`, `grep_search`, `glob_files`, `run_command`, `ask_user`, `session_plan`, `dispatch_subagent`, `call_extended_tool`.

---

## Core Subsystems

<details>
<summary><strong>1. Workbench UI, Soft-CWD & Themes</strong></summary>

- **2×3 Sidebar Navigation + 38px Activity Rail**: Left sidebar footer gives 1-click access to `Chat`, `Arena`, `Models`, `Memory`, `Plugins`, and `Settings`. Right persistent Activity Rail exposes `Overview` (quick actions, live GitHub PRs via async `gh`, per-session isolated subagents, artifacts, Git snapshot), `Changes`, `Agents`, `Files`, `Preview`, and `Terminal`.
- **Priority-Sorted Virtualized Sidebar**: Sessions sort automatically by `needsInput` → `running` → `attention` → `pinned` → date groups, backed by `@tanstack/react-virtual` and FTS5 global search (`Ctrl+K`).
- **Soft-CWD & Free Path Jumping**: Set a lightweight starting `cwd` (`favorites`, Explorer reveal, `cd` copy) while freely browsing parent/arbitrary directories and jumping directly from file paths in chat or tool cards.
- **CodeMirror 6 Ghost Completion & 4-Control Composer HUD**: IME-safe inline ghost hints (`Decoration.widget`), chained slash arguments (`/mode`, `/effort`, `/role`), `@`/`#`/`!` references, opt-in next-prompt prediction (`composer.nextPromptPrediction`), and a compact composer HUD (`Plan / Act / YOLO`, Model, Effort, Tokens/Rollback).
- **6 Built-in Themes + Auto**: Including **Archival Atelier (Light)**, **Obsidian Foundry (Dark)**, and **Drafting Ledger** (plus blue, retro, and metalheart palettes), resettable 120s streaming idle timeouts for reasoning models, and unified motion tokens (`docs/ui-design.md`).

</details>

<details>
<summary><strong>2. AutoMemory · Long-Term Memory & Project Brain</strong></summary>

Two-pass **Prefetch (`<2ms`) + Debounced Async Sync** backed by SQLite WAL, FTS5 full-text indexing, and relational graph tables (`kg_nodes` / `kg_edges`).

| Type | Scope & Injection Policy | Examples |
| :--- | :--- | :--- |
| **`project`** | Scoped to active `workspace`; **always pinned at top** | Architecture rules, build/test commands, module boundaries |
| **`preference`** | Global; injected on topic match | Code formatting rules, verbosity, preferred libraries |
| **`fact`** | Global or workspace-scoped; FTS5 match | Ports, environment conventions, verified domain rules |
| **`context`** | Cross-session summary index | Prior milestones, compacted conclusions |
| **`review`** | Conflict resolution queue | Newly extracted statements contradicting prior entries |

Safety & provenance controls:
- Automatic root `AGENTS.md` / `AETHER.md` discovery.
- `[Memory · X hits]` header capsule with *Why Injected* popover, `[Remove]`, and `[Pin to AGENTS.md]` (canonical realpath validation).
- Fail-closed workspace isolation (`getMemoriesScoped`).
- External tool/web memories tagged `origin='external'`, capped, and wrapped in `<untrusted_memory>`.
- Recurring workflow clustering into reusable `SKILL.md` drafts (`memorySkillBridge`).

</details>

<details>
<summary><strong>3. Arena 2.0 · Empirical Evaluation & Winner Patch Apply</strong></summary>

| Feature | Mechanism |
| :--- | :--- |
| **Concurrent Blind Streaming** | Send one prompt to 2–4 models (or multiple temperatures / system prompts on one model) side by side. |
| **Per-Intent ELO** | Auto-classifies prompts (`Coding`, `Reasoning`, `Translation`) into separate local ELO leaderboards. |
| **Objective & Agent Suites** | Built-in suites (`objectiveArena.js` / `agentArena.js`) tracking latency, token cost, and accuracy. |
| **Winner Patch Apply** | Apply the winning candidate's diff directly into your repository (`arena:apply-patch`). |
| **Report Export** | Export side-by-side comparisons as structured Markdown reports or summary cards. |

</details>

<details>
<summary><strong>4. Plan / Act / YOLO Gate, Thinking Depth & Runtime Resilience</strong></summary>

| Mode | Enforcement Behavior | Typical Scenario |
| :--- | :--- | :--- |
| **`Plan`** | Read-only tools and structured `session_plan`; blocks file writes and mutating shell commands | Architecture review, task scoping |
| **`Act` (default)** | Auto-executes normal workspace & Soft-CWD operations with pre-write snapshots and inline `[Revert]`; prompts only on credentials (`.env*`, `*.pem`, `*.key`) and destructive shell commands (`rm -rf`, `git reset --hard`, `git push --force`, piped external scripts) | Feature development, debugging, refactoring |
| **`YOLO`** | Skips interactive confirmation prompts while keeping critical system-wipe and pre-push credential guards | Trusted local automation |

Additional runtime capabilities:
- **5-Tier Thinking Depth**: `minimal 1k`, `low 2k`, `medium 8k`, `high 16k`, `max 32k tokens` (token-budget and `enable_thinking` toggle models).
- **Hashline Edits**: Content-hash line anchoring in `patchEngine.js` prevents drift across concurrent edits.
- **Orphan Tool-Call Self-Healing**: Cleans unclosed `tool_calls` on session reload to avoid persistent HTTP 400 errors.
- **Live Cost & Iteration Circuit Breaker**: Tracks iterations, estimated tokens, and cumulative USD cost with automatic budget stop.

</details>

<details>
<summary><strong>5. Extensibility & Native Multimodal Persistence</strong></summary>

- **Skills (`SKILL.md`)**: Declarative `permissions:` frontmatter (`filesystem`, `network`, `shell`) enforced by the permission engine.
- **MCP**: Stdio MCP servers with automatic `server__tool` namespacing; all outputs flow through `toolResultMiddleware`.
- **Execution Backends**: Switch between **Local (`local`)** and **Docker (`docker`)** for `run_command` (an `ssh` backend module also exists under `app/electron/exec/`).
- **Multimodal Attachments**: Clipboard paste & drag-and-drop images persisted in SQLite `message.attachment`, preserved across session switches, forks, and restarts without third-party image hosts.

</details>

<details>
<summary><strong>6. Polyglot Native Core, Multi-Agent Mailbox & Provider Hardening</strong></summary>

- **Zero-Dependency Rust & Go Core**: Optional `native/aether-core` (Rust, zero crates) speeds up `grep` (`6.8×`), 160 KB `estimateTokens` (`2.7×`), `scanSecrets` (`1.7×`), and `walk` (`1.6×`) on `app/src`, with a `<4096`-char JS fast-path; `services/aether-gateway` is a zero-dependency Go stdlib sidecar.
- **Subagent Mailbox, Teams & Tombstones**: Non-interrupting unread inbox notices (`send_agent_message` / `read_inbox` behind `agent.subagentMailbox`), explicit collaborating teams, write-lease conflict guards (`fileOwnership.js`), and persistent `subagent_tombstones` across restarts.
- **Provider-Aware Reasoning & Self-Healing**: Handles Moonshot/Kimi, Z.ai/GLM, Volcengine/Doubao, DeepSeek v3.1–v4, Claude 4+ `output_config.effort`, explicit `off`/`disabled`, HTTP 400/422 refused-parameter strip-and-retry-once (`refusedParams.js`), and transient EOF/socket retries without retrying `AbortError`.
- **Localization & Visual QA**: 14 generated locales (`en`, `zh-CN`, `zh-TW` at 100%; community coverage tracked by `app/scripts/check-i18n.js`), RTL code blocks forced LTR, and an 8-scenario headless Chrome multi-theme audit (`cd app && npm run build && npm run audit:ui`).

</details>

<details>
<summary><strong>Optional Sidebar Companion (Aether-chan)</strong></summary>

<p align="center">
  <img src="./assets/readme-mascot.webp" width="220" alt="Aether-chan — optional sidebar desktop companion" />
</p>

<p align="center">
  Off by default or toggleable anytime via <code>ux.mascotCompanion</code> in Settings.
</p>

</details>

---

## Acknowledgements

Aether draws core runtime, multi-agent, and UX inspiration from [Claude Code](https://claude.ai/code), [OpenAI Codex CLI](https://github.com/openai/codex), [pi (`pi-mono`)](https://github.com/badlogic/pi-mono), [oh-my-pi (`omp`)](https://github.com/can1357/oh-my-pi), [Aider](https://github.com/Aider-AI/aider), [OpenClaw](https://github.com/openclaw/openclaw), [Hermes Agent](https://github.com/NousResearch/hermes-agent), [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness), [Qwen Code](https://github.com/QwenLM/qwen-code), [OpenCode](https://github.com/sst/opencode), [Alma](https://github.com/yetone/alma), and [springy-cursor](https://github.com/TQSY114514/springy-cursor).

Thanks also to [GitHub CodeQL](https://codeql.github.com/), [OSV-Scanner](https://github.com/google/osv-scanner), [CodeRabbit](https://coderabbit.ai), [Greptile](https://greptile.com), [Sourcery](https://sourcery.ai), and [Amazon Q Developer](https://aws.amazon.com/q/developer/) for security and PR review tooling. Full ecosystem credits live in [docs/acknowledgements.md](./docs/acknowledgements.md) and bundled npm production dependencies in [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md).

---

## Contributing & License

- **Bug Reports & Feature Requests**: [GitHub Issues](https://github.com/TQSY114514/Aether/issues/new)
- **Guides**: [CONTRIBUTING.md](./CONTRIBUTING.md) · [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) · [AGENTS.md](./AGENTS.md) · [docs/README.md](./docs/README.md) · [docs/roadmap.md](./docs/roadmap.md)
- **License**: [MIT](./LICENSE) © 2025–2026 Aether
