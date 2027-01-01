# Subagents & Supervision

Aether supports isolated child agent sessions managed by `app/electron/llm/subagentSupervisor.js` and invoked via `spawn_subagent`, `dispatch_subagent`, `delegate_task`, `run_agent`, `run_workflow`, and `run_arena`.

## Core Isolation Guarantees (PR #164, PR #195)

- **Strict per-session ownership**: Renderer state (`subagentsByMessage`) is isolated per session in `app/src/store/listeners.ts` via `_subagentsBySession`. Async session switches are guarded with `_selectSeq` in `app/src/store/sessionSlice.ts`.
- **Fail-closed IPC & tool access**: `callerSessionId` defaults to `null` (fail-closed) across `subagent.handler.js` (`peek`, `transcript`, `intervene`) and registry tools. Transcript access validates ownership via `canAccessSubagent`, including persisted `parent_session_id` in SQLite.
- **Nesting & concurrency caps**:
  - `MAX_SUBAGENT_DEPTH = 2` (checked via `isAtMaxSubagentDepth` on every spawn tool and inside `call_extended_tool`).
  - `MAX_ACTIVE_PER_ROOT = 8` (caps live children per root session, including a null-root cap).
- **Abort linkage & idempotency**: Non-idempotent spawn tools (`spawn_subagent`) set `noRetry: true` and bind to `ctx.sessionSignal` rather than per-attempt timeout controllers, preventing duplicate spawns while keeping `smart_window` returns abort-linked.
- **Lifecycle cleanup**: Dead `childIds` are pruned automatically, `activeTools` are cleared on restart, and session deletion cleans up both compaction state and session-scoped spill directories.

## Supervision & Live Streaming

- `SubagentLiveBuffer` maintains an O(1) ring buffer accessible via `peekSubagentStream`.
- Default `stallTimeoutMs` is `60000` (60s) to catch hung children without killing legitimate long builds.
- `hot_swap_model` inherits live state when switching a subagent's provider/model mid-run.
- Events carry authoritative `parentSessionId` and `childSessionId` tags so UI updates never bleed across tabs.

## Shadow Workspace Safety

- Shadow workspace origin mapping lives in `_sessionShadowOrigins`.
- `/cd` is rejected while `_isShadowActive(sid)` is true.
- `_isWorkspaceRootEnforced(sid)` always receives the explicit `sessionId`.
- Shadow bare Git repos (`app/electron/llm/shadowGit.js`) are isolated by a composite `(sessionId, workspaceRoot)` hash so concurrent workspaces never share an index.

## Planned Runtime Guardrails (`agent.runtimeGuardrails`)

Upcoming harness PRs will add opt-in enforcement behind `featureFlags.js`:
- Vertical reporting (blocking sibling-to-sibling spam).
- One-way `no_reply` handoffs between pipeline stages.
- Compact parent reads (`tailCount = 12` + header + artifact paths) as the default.
- Hard per-step Spend Cap (100% hard stop, `$1.00` default confirmed upfront) and allowed-model allowlists.
- Premature-stop watchdog (max 2 automatic retries when acceptance criteria have not passed).
