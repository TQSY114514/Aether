# Documentation Index

Aether keeps architecture, security, design, and release guides under `docs/`. Start with [AGENTS.md](../AGENTS.md) for repo invariants and fast verification commands.

## Architecture & Runtime

- [super-harness-architecture.md](super-harness-architecture.md) — overall runtime, tool loop, polyglot core, and extension design
- [subagents.md](subagents.md) — subagent isolation, nesting limits, fail-closed auth, and supervision
- [context-management.md](context-management.md) — microcompact, LLM compaction, wrap-up budget, disk spills, and FindingsLedger
- [rpc.md](rpc.md) — JSONL `--mode rpc` protocol surface
- [extension-map.md](extension-map.md) — MCP servers, skills, hooks, and plugins
- [tui-keys.md](tui-keys.md) — terminal UI keymap reference
- [tauri-migration-assessment.md](tauri-migration-assessment.md) — rationale for staying on Electron

## Quality, Security & Design

- [ui-design.md](ui-design.md) — anti-AI-slop rules, Fluent 2 / Carbon grid, motion tokens, and theme system
- [security-practices.md](security-practices.md) — sandbox, symlink guards, secret scanning, and IPC safety
- [review-checklist.md](review-checklist.md) — deliberate complexity not to remove during code review
- [pitfalls.md](pitfalls.md) — historical traps and debugging lessons
- [smart-screen-faq.md](smart-screen-faq.md) — Windows SmartScreen FAQ for unsigned builds

## Planning & Releases

- [roadmap.md](roadmap.md) — prioritized P0/P1/P2 roadmap and non-goals
- [releasing.md](releasing.md) — verification gate, tagging, and installer build workflow
- [acknowledgements.md](acknowledgements.md) — full list of design inspirations and ecosystem credits
- [evals/](evals/) — evaluation harnesses and notes

## Maintenance

- **Read-time Maintenance**: when touching code whose nearby comments or docs have drifted, update them in the same PR instead of leaving stale notes behind.
- **Light layering**: keep *Specs* (intent and invariants), *Docs* (how the code currently works), and *Notes* (why a trade-off was chosen) clearly distinct.
