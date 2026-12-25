# Super Harness Polyglot Architecture

This document describes Aether's zero-dependency polyglot core introduced on `feat/workbench-foundations`:

- **Rust (`native/aether-core/`)**: fast local filesystem walking, multi-threaded workspace grep, secret scanning with strict redaction, and CJK/ASCII/code-aware token estimation.
- **Go (`services/aether-gateway/`)**: concurrent SSE streaming proxy with circuit-breaker upstream failover, HMAC-authenticated webhook ingress with secret stripping/redaction, and SSE event fan-out hub.
- **Node/TypeScript (`app/electron/native/`, `app/shared/`, `app/tsconfig.electron.json`)**: Electron-free CommonJS bridges with transparent pure-JS fallbacks and incremental `checkJs` type-checking for main-process code.

All native components use **zero external dependencies** (pure Rust stdlib and pure Go stdlib), keeping builds 100% offline-reproducible and free of supply-chain bloat.

---

## 1. Rust Native Engine (`native/aether-core/`)

### Modules
| File | Responsibility |
| --- | --- |
| `Cargo.toml` | Edition 2021, empty `[dependencies]`, release profile (`opt-level = 3`, `lto = "thin"`, `codegen-units = 1`, `strip = true`). |
| `src/json.rs` | Minimal pure-Rust recursive-descent JSON parser and escaping serializer (supports Unicode surrogate pairs). |
| `src/walk.rs` | Workspace walker respecting `.gitignore` rules (comments, `!` negation, trailing `/`, anchored paths, `*`/`**`/`?`) and skipping `.git`, `node_modules`, `target`, `dist`, `release`, and symlinks. |
| `src/grep.rs` | Multi-threaded search via `std::thread::scope` (capped at 8 threads), binary NUL-byte skipping, case-sensitive/insensitive substring matching, extension filter, line truncation at 400 chars. |
| `src/secrets.rs` | Detects OpenAI (`sk-...`), Anthropic (`sk-ant-...`), GitHub (`ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_`/`github_pat_`), AWS (`AKIA`/`ASIA`), private key headers, bearer tokens, and generic secret assignments. Always redacts raw values in `preview`. |
| `src/tokens.rs` | CJK/ASCII/code-aware token estimator returning `{ tokens, chars, lines }`. |
| `src/main.rs` | Dual-mode entrypoint: single-shot CLI (`aether-core <cmd> [--json '<payload>']`) and persistent NDJSON stdio server (`aether-core --stdio`, preserving optional request `id`). |

### Node Bridge (`app/electron/native/rustEngine.js`)
- Plain CommonJS, Electron-free, `// @ts-check` enabled.
- Binary lookup order: `AETHER_CORE_BIN` env override → `process.resourcesPath/bin/aether-core[.exe]` → `native/aether-core/target/release/aether-core[.exe]`.
- Transparent pure-JS fallback for every command (`ping`, `walk`, `grep`, `scanSecrets`, `estimateTokens`) so CI, npm CLI, and developer machines without Rust installed continue working seamlessly.

---

## 2. Go Gateway Sidecar (`services/aether-gateway/`)

### Modules
| File | Responsibility |
| --- | --- |
| `go.mod` | `module aether-gateway`, `go 1.24`, zero external `require` entries. |
| `main.go` | CLI flags (`--listen`, `--token`, `--upstreams`, `--webhook-secret`, `--cooldown-ms`, `--parent-watch`), JSON ready line on stdout, graceful shutdown on `SIGINT`/`SIGTERM`/stdin EOF. |
| `proxy.go` | `UpstreamPool` with round-robin selection, 429/5xx/network failure circuit-breaker cooldown, and zero-buffer `http.Flusher` SSE streaming proxy (`POST /v1/proxy`). |
| `redact.go` | Constant-time HMAC-SHA256 verification, secret header stripping (`Authorization`, `Proxy-Authorization`, `X-Api-Key`, `X-Webhook-Secret`, `Cookie`, `Set-Cookie`, `X-Hub-Signature*`, `X-Aether-Gateway-Token`), and recursive JSON payload key redaction. |
| `events.go` | Non-blocking SSE pub/sub fan-out hub (`GET /v1/events`) with 15s keep-alive heartbeats. |
| `main_test.go` | Unit tests covering `/healthz`, SSE streaming + 502 failover/cooldown, HMAC rejection/acceptance, secret redaction, and `/v1/events` fan-out. |

### Node Lifecycle Manager (`app/electron/native/goGateway.js`)
- Plain CommonJS, Electron-free, `// @ts-check` enabled.
- Binary lookup order: `AETHER_GATEWAY_BIN` env override → `process.resourcesPath/bin/aether-gateway[.exe]` → `services/aether-gateway/aether-gateway[.exe]`.
- `startGateway(opts)` spawns the sidecar with `--parent-watch`, parses the stdout `ready` JSON event, verifies liveness via `GET /healthz`, and returns `{ addr, url, pid, binPath, healthz(), stop() }`.

---

## 3. Verified Build, Test, and Benchmark Results

Measured on Linux x86_64 (`go1.24.3`, `rustc 1.100.0`, `node v22.23.5`):

### Binary Sizes
| Artifact | Size | Notes |
| --- | --- | --- |
| `native/aether-core/target/release/aether-core` | 535 KB | Stripped, LTO thin, zero external crates |
| `services/aether-gateway/aether-gateway` | 9.1 MB | Linux amd64, zero external modules |
| `aether-gateway-win-check.exe` (cross-compile check) | 9.1 MB | `GOOS=windows GOARCH=amd64`, deleted after check |

### Test Results
- `cargo test` (`native/aether-core`): 8 passed, 0 failed (0.01s), zero warnings.
- `go test -v ./...` (`services/aether-gateway`): 3/3 tests passed (`TestHealthz`, `TestProxySSEStreamingAndFailover`, `TestWebhookHMACAndSecretRedactionAndEventFanout`, 0.017s).
- `npx vitest run test/nativeEngines.test.js`: 8/8 passed (covers real Rust binary, NDJSON `--stdio`, JS fallbacks, real Go gateway sidecar, webhook redaction, memory provenance, cron timeout metadata).
- Regression suites: `test/localGateway.hardening.test.js` (20/20), `test/idleGate.test.js` (7/7), `test/fileContracts.test.js` (20/20) — 47/47 passed.
- Static gates: `npm run typecheck:electron`, `node scripts/check-deps.js`, `node scripts/check-architecture.js`, `node scripts/boot-smoke.js`, and `node cli.js tui --smoke` all exited 0.

### Quick Repo Benchmark (Aether repo: 800 indexed files, query `toolResultMiddleware`, 60 matches)
| Operation | Rust (`aether-core`) | Pure-JS Fallback | Speedup |
| --- | --- | --- | --- |
| `walk` (800 files) | 33.8 ms | 592.3 ms | ~17.5× |
| `grep` (60 matches) | 292.5 ms (285 ms internal) | 1,126.7 ms | ~3.9× |

---

## 4. Packaging & Windows Distribution Notes

- Both binaries are excluded from git via root `.gitignore` (`native/aether-core/target/`, `services/aether-gateway/aether-gateway`, `services/aether-gateway/aether-gateway.exe`).
- For packaged Electron builds (`app/electron-builder.yml`), copy platform binaries outside ASAR into `resources/bin/` via `extraResources` so `process.resourcesPath/bin/...` resolves directly without unpacking ASAR.
- On Windows, build `aether-core.exe` with MSVC (`cargo build --release`) and `aether-gateway.exe` with `GOOS=windows GOARCH=amd64 go build -o aether-gateway.exe .`. `goGateway.js` passes `windowsHide: true` to prevent flashing console windows.
- `app/package.json` `files` includes `electron/native/` so the npm CLI/SDK package ships the bridges (and relies on transparent JS fallback when native binaries are absent).

---

## 5. Reference-Scout Quick Wins Included

1. **ASAR Dependency Slimming (`app/package.json`)**:
   - Moved strictly renderer-only packages bundled by Vite into `devDependencies`: `@codemirror/commands`, `@codemirror/state`, `@codemirror/view`, `@tanstack/react-virtual`, `dompurify`, `highlight.js`, `lucide-react`, `react-dom`, `zustand`.
   - Kept runtime-required packages in `dependencies`: `@electron/asar` (`tools/reverseEngineer.js`), `better-sqlite3` (main/CLI/TUI), `electron-updater` (`updater.js`), `js-tiktoken` (`llm/tokenizer.js`), and `react` (`app/tui/*.mjs|js`).
   - Verified with `check-deps.js`, `boot-smoke.js`, and `cli.js tui --smoke`.
2. **Webhook Secret Redaction (`app/electron/gateway/index.js`)**:
   - `WebhookChannel.normalizeMessage(raw, headers)` strips secret headers (`authorization`, `proxy-authorization`, `x-api-key`, `x-webhook-secret`, `cookie`, `set-cookie`, `x-hub-signature*`) and recursively replaces sensitive payload keys with `[REDACTED]` before routing text into the LLM agent.
3. **Cron Overlap-Skip & Timeout Guard (`app/electron/cron/scheduler.js`)**:
   - Added `_inFlight` `Set` guard across `runTask`, `runNow`, `nudgeIdleTask`, `runUserTaskNow`, and `listTasks`/`listUserTasks` so slow jobs never pile up across ticks.
   - Added configurable per-job timeout (`DEFAULT_TASK_TIMEOUT_MS = 5 * 60 * 1000`, overridable via `opts.timeoutMs` or DB `timeout_ms`) wrapped with `Promise.race` and `.unref()`.
4. **Memory Provenance (`app/electron/llm/memoryProjector.js`)**:
   - Projects `[source: session:<id>; added: YYYY-MM-DD]` when `source_session_id` / `created_at` metadata are present, and strips the trailing provenance suffix inside `parseMarkdownToMemories()` so bidirectional `MEMORY.md` sync roundtrips losslessly.

*(Note: `memoryProjector.js` lives at `app/electron/llm/memoryProjector.js` in this repository rather than `app/electron/context/memoryProjector.js`.)*

---

## 6. Incremental CJS → TypeScript Migration Roadmap

1. **Phase 0 (complete)**: `app/shared/workbench-contracts.d.ts` defines shared interfaces for Rust engine, Go gateway, Terminal IPC, and Prediction API. `app/tsconfig.electron.json` enables `allowJs` + `checkJs` + `noEmit` over `shared/**/*.d.ts` and `electron/native/**/*.js` (`npm run typecheck:electron`).
2. **Phase 1**: Add `// @ts-check` + JSDoc `@type`/`@param` annotations to leaf Electron-free modules (`electron/cron/`, `electron/gateway/`, `electron/context/`, `electron/sdk/`) and expand `tsconfig.electron.json` `include` progressively.
3. **Phase 2**: Introduce typed IPC handler contracts backed by `shared/workbench-contracts.d.ts` and verify parity with `scripts/check-ipc.js`.
4. **Phase 3**: Enable `strictNullChecks: true` once core leaf modules pass cleanly, optionally promoting new modules to `.ts` compiled alongside `dist-electron/` without breaking the existing CommonJS `npm run check` gate.
