# Acknowledgements

Aether draws design ideas, engineering lessons, and tooling from the open-source projects and developer teams below. This page credits conceptual inspiration and ecosystem tooling; npm production dependencies bundled inside the app are listed separately in [THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md).

## Core Agent Runtime & Architecture

- **[Claude Code](https://claude.ai/code) (Anthropic)** — Cascading project-instruction discovery (`AGENTS.md`), lifecycle hooks, and a progressive permission ladder (`Plan / Act / YOLO`).
- **[OpenAI Codex CLI](https://github.com/openai/codex)** — Evidence-based verification loops, single-key approval shortcuts, and checkpoint rewind.
- **[pi (`pi-mono`)](https://github.com/badlogic/pi-mono) (Mario Zechner)** — Decoupling agent messages from wire formats, a unified event stream, and mid-execution steering.
- **[oh-my-pi (`omp`)](https://github.com/can1357/oh-my-pi) & [robomp](https://github.com/can1357/oh-my-pi/tree/main/python/robomp)** (Can Bölük / Stencil Labs, [omp.sh](https://omp.sh)) — Hash-anchored line edits (`hashline`), symbol-aware code intelligence, local word/bigram ghost completion, and multi-worktree subagent orchestration.
- **[Aider](https://github.com/Aider-AI/aider)** — Fault-tolerant `SEARCH/REPLACE` patch application and Git-native editing workflows.
- **[OpenClaw](https://github.com/openclaw/openclaw)** — Context compaction planning, malformed tool-call repair, and secret-redacting tool output middleware.
- **[Hermes Agent](https://github.com/NousResearch/hermes-agent)** — Iteration budgets with graceful wrap-up, SQLite + FTS5 long-term memory, local prompt-cache telemetry, history ghost text with next-prompt prediction, self-evolution trajectories, and OSV-Scanner supply-chain CI checks.
- **[DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness)** — Loopback binding and HTTP `Host` header validation for local gateways, refused-parameter fallback handling, plugin ecosystem ideas, and a dense sidebar workbench layout.
- **[Qwen Code](https://github.com/QwenLM/qwen-code) & [Qwen3-Coder](https://github.com/QwenLM/Qwen3-Coder) (Alibaba Cloud)** — Git-worktree-isolated multi-model evaluation and provider-aware adaptive thinking parameters.
- **[OpenCode](https://github.com/sst/opencode)** — Clean terminal interaction patterns, keyboard chord dispatch, and minimal split-pane agent ergonomics.

## Multi-Agent, Memory & Evaluation

- **Arena & benchmarking**: [LMSYS Chatbot Arena](https://chat.lmsys.org/) · [SWE-bench](https://www.swebench.com/)
- **Orchestration & coding agents**: [OpenHands](https://github.com/All-Hands-AI/OpenHands) · [Paperclip](https://github.com/paperclipai/paperclip) · [Cline](https://github.com/cline/cline) · [Roo Code](https://github.com/RooVetGit/Roo-Code) · [Continue](https://github.com/continuedev/continue) · [Kilo Code](https://kilocode.ai) · [ZCode](https://github.com/zai-org/ZCode) · [Gemini CLI](https://github.com/google-gemini/gemini-cli) · [Crush](https://github.com/charmbracelet/crush) · [aichat](https://github.com/sigoden/aichat) · [Evolver](https://github.com/EvoMap/evolver)
- **Memory & safety research**: [AgentMemoryRepo](https://github.com/AgentMemoryRepo/agentmemoryrepo) · [Wish](https://github.com/WindustH/wish-core) · [Open Math Harness](https://github.com/openmathmodel/open-math-harness)

## UI, Motion & Design Engineering

- **[Alma](https://github.com/yetone/alma) (`yetone/alma`)** — Zero-dependency Go stdlib sidecar gateway, smooth gliding caret, word-level streaming fade, modal entrance polish, and a low-jank sidebar-first desktop shell.
- **[springy-cursor](https://github.com/TQSY114514/springy-cursor)** (based on Neovide-Cursor, MIT) — 4-corner analytical critically-damped spring physics for the composer's HiDPI canvas caret.
- **[Microsoft Fluent 2](https://fluent2.microsoft.design/layout)** & **[IBM Carbon](https://carbondesignsystem.com/building-blocks/foundations/spacing/overview)** — 4px spacing grid, keyboard-first desktop ergonomics, and high-density layout discipline (`DESIGN.md`).
- **[affectUI](https://github.com/flohoeller/affectui)** — Trace Waterfall, Context Map, and container-query patterns for agent UI surfaces.
- **[Emil Kowalski](https://emilkowal.ski)** — Restraint-first motion curves, origin-aware popovers, and tactile press states.
- **[Impeccable](https://github.com/pbakaus/impeccable)** · **[LottieFiles Motion Design Skill](https://github.com/LottieFiles/motion-design-skill)** · **[Anthropic Frontend Aesthetics](https://platform.claude.com/cookbook/coding-prompting-for-frontend-aesthetics)** — Anti-template visual guidelines codified in `docs/ui-design.md`.

## Infrastructure, Polyglot Core & Protocols

- **Desktop, TUI & Web Stack**: [Electron](https://www.electronjs.org) · [better-sqlite3](https://github.com/WiseLibs/better-sqlite3) (Joshua Wise) · [Ink 7](https://github.com/vadimdemedes/ink) (Vadim Demedes) · [React](https://react.dev) · [Zustand](https://github.com/pmndrs/zustand) (Poimandres) · [Tailwind CSS](https://tailwindcss.com) · [Vite](https://vite.dev) / [Rolldown](https://rolldown.rs)
- **Native & Polyglot Core**: [Rust](https://www.rust-lang.org) (`native/aether-core`, zero dependencies) · [Go](https://go.dev) (`services/aether-gateway`, stdlib only) · [Python](https://www.python.org) ([uv](https://docs.astral.sh/uv/)) · [WebAssembly](https://webassembly.org) · [ripgrep](https://github.com/BurntSushi/ripgrep) (Andrew Gallant)
- **Editor & Rendering Pipeline**: [CodeMirror 6](https://codemirror.net) · [TanStack Virtual](https://tanstack.com/virtual) · [Motion](https://motion.dev) · [highlight.js](https://highlightjs.org) · [Lucide Icons](https://lucide.dev) · [DOMPurify](https://github.com/cure53/DOMPurify) · [Marked](https://marked.js.org) · [KaTeX](https://katex.org)
- **Testing & Protocols**: [Vitest](https://vitest.dev) · [Playwright](https://playwright.dev) · [Model Context Protocol (MCP)](https://modelcontextprotocol.io) · [shadcn/ui](https://github.com/shadcn-ui/ui) · [Magic UI](https://github.com/magicuidesign/magicui) · [cc-switch](https://github.com/farion1231/cc-switch) · [new-api](https://github.com/QuantumNous/new-api)

## Additional Workflow References

- [Cursor](https://cursor.com) · [Trae](https://trae.ai) · [Devin Desktop (Windsurf)](https://windsurf.com) · [Warp Agent CLI](https://www.warp.dev/agent-cli) · [Kiro](https://kiro.dev) · [Jules](https://jules.google.com) · [Amp](https://ampcode.com) · [Grok Build](https://x.ai) · [Search](https://github.com/driceroland/Search) · [Google DeepMind Antigravity](https://deepmind.google)

## Automated Review & Security Tooling

Thanks also to the static analysis, supply-chain security, and PR review tools running across this repository:

- **Security & Supply Chain**: [GitHub CodeQL](https://codeql.github.com/) · [OSV-Scanner](https://github.com/google/osv-scanner) (Google) · `npm audit`
- **Automated PR Review**: [CodeRabbit](https://coderabbit.ai) · [Greptile](https://greptile.com) · [Sourcery](https://sourcery.ai) · [Amazon Q Developer](https://aws.amazon.com/q/developer/)
