# Context Management & Tool Output Horizon

Long-running coding sessions are managed in layers so prompt caching stays hot, context windows do not overflow, and error signals are never dropped.

## 1. Prefix-Cache Stability

- `app/electron/llm/toolRouter.js` locks the core top-level tool schema (`CORE_10_TOOLS`) to preserve provider prompt caches.
- Extended tools live behind `call_extended_tool` (gated by feature flags across dispatcher, `toolsPayload()`, `mcp/manager.js:getMergedToolsPayload()`, and each tool's `run()`).
- Dynamic per-turn context (repo map, experience replay, background task notifications) is appended at the end of the leading system block (`cacheHint: 'dynamic'`) or immediately before the live steering message, never mutating the static prefix.

## 2. Three-Stage Context Horizon (PR #196)

| Threshold | Mechanism | Module | Behavior |
|---|---|---|---|
| **78%** | Local Microcompact | `app/electron/llm/microcompact.js` | Provider-aware `estimatedTokenCount` trimming of bulky old tool outputs while preserving error markers (`[error:`, `[blocked]`, `[blocked:`, `[failed`). Zero LLM calls. |
| **90%** | LLM Compaction | `app/electron/llm/compaction.js` | Summarizes older turns via the configured fast auxiliary model, visibly escalating to the primary model on failure (`modelRouter.recordTierEscalation`). Keeps recent live tool-call/result pairs intact. |
| **95%** | Wrap-Up Budget | `app/electron/llm/toolLoop.js` | Triggered by **iteration budget usage** (`IterationBudget._checkThreshold`, when `maxTotal >= 10`, rounded with `Math.ceil`), emits `budget:wrap_up`, and nudges the agent to summarize verified state and next steps instead of abruptly hitting the cap. (Context pressure alone triggers compaction above, not `budget:wrap_up`.) |

Session deletion and subagent auto-deletion call `clearCompactionState` to release cached compaction metadata.

## 3. Tool Result Middleware & Disk Spills

Every tool output passes through `app/electron/llm/toolResultMiddleware.js` (`applyMiddleware`) before reaching the model:

- Secret redaction (API keys, tokens, credentials).
- Inline truncation at 120k characters with a pointer to the spilled log file.
- **Session-isolated spill directory**: `os.tmpdir()/aether-spills/<sessionId>/` with filename pattern `aether-output-<8hex>.log`.
- Cleanup runs with `lstat` + symlink checks and a 24h TTL (`cleanupSessionSpills`).

## 4. Background Task Notification Drain

Completed background tasks (`app/electron/llm/backgroundTasks.js`) are coalesced via `dequeueCompletedBatch` / `formatNotificationBatch`, wrapped in `<external_task_result>`, injected before user steering, and re-enqueued on transient errors (note: if an unrecoverable `compact_retry` error throws after dequeueing, that batch may not be re-enqueued — tracked as a follow-up hardening item). On `content_filter` errors, notifications degrade to a sanitized stub (`title: '[omitted]'`, cleared content).

## 5. FindingsLedger

`app/electron/llm/findingsLedger.js` tracks verified evidence and citations (capped at 30 entries) using `fs.realpathSync.native`, line-boundary truncation, and EOF-newline-safe line counting so stale or fabricated citations are rejected.
