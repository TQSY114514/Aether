# Super Harness Polyglot Architecture (v2)

This document describes Aether's zero-dependency polyglot core established on `feat/workbench-foundations` and expanded in v2 on `feat/super-harness-polyglot-v2`:

| Layer | Runtime / Path | Responsibility | Security & Build Model |
| --- | --- | --- | --- |
| **Host & Orchestration** | **Node / TypeScript** (`app/electron/`, `app/src/`, `app/shared/`, `app/tsconfig.electron.json`) | Electron desktop host, React renderer, agent tool loop, CLI/SDK/TUI, Electron-free CommonJS bridges with transparent JS fallbacks, incremental `checkJs` type-checking. | `contextBridge` isolation, permission-gated tools, `toolResultMiddleware` redaction/truncation. |
| **Compute Hot Path** | **Rust** (`native/aether-core/`) | Persistent multiplexed `--stdio` NDJSON daemon, `.gitignore`-aware `walk`, multi-threaded `grep`, secret scanner (`scan_secrets`), CJK/code-aware `estimate_tokens`, zero-token local N-gram `predict_next`. | Pure Rust stdlib (zero external crates), offline reproducible, strict secret redaction. |
| **Concurrent Gateway Hub** | **Go** (`services/aether-gateway/`) | Concurrent SSE streaming proxy with circuit-breaker upstream failover, HMAC/redacted webhook ingress, authenticated `/v1/status` + `/v1/broadcast` + `/v1/events` daemon hub. | Pure Go stdlib (zero external modules), all `/v1/*` routes behind `withAuth`, constant-time HMAC, secret header/key redaction. |
| **Ecosystem Sidecar** | **Python (lazy `uv` / `python3`)** (`app/electron/native/pythonBridge.js`) | Opt-in lazy execution for Python-ecosystem tasks (data analysis, PDF, ML, Python MCP servers) over stdin/stdout JSON. | Hermes 1.0 env stripping (removes API keys/tokens/secrets/passwords/private keys/`DATABASE_URL`), `fs.realpathSync` `cwd` validation, bounded output capture, `SIGTERM` → `SIGKILL` timeout kill (process group on POSIX). |
| **Plugin Sandbox** | **WebAssembly** (`app/electron/native/wasmHost.js`, built-in `WebAssembly` + `worker_threads`) | Zero-dependency sandboxed plugin execution for untrusted/third-party compute extensions, plus bounds-checked UTF-8 linear memory ABI helpers. | Deny-by-default host imports (no FS/network/env/`process`/`require`), binary-level memory page cap (default 16 pages = 1 MB, hard cap 256 pages = 16 MB), export guard, `worker_threads` termination timeout for hostile CPU loops. |
| **Durable Storage & Search** | **SQLite FTS5** (`better-sqlite3`, `app/electron/database.js`) | Single-file WAL-mode database for settings, sessions, messages, memory, knowledge graph (`kg_nodes`/`kg_edges`), tasks, and FTS5 full-text search index. | Parameterized `prepare()` queries with `?` bindings, single-writer main process, zero runtime sidecar JSONL stores. |
| **Cross-Language Contracts** | **Schema Codegen** (`shared/contracts.schema.json`, `scripts/gen-contracts.mjs`) | Single source of truth generating TypeScript (`.d.ts`), Rust (`.rs`), and Go (`.go`) types with `--check` drift detection. | Zero-dependency Node ESM generator; CI/local drift check exits non-zero on stale artifacts. |

All native components use **zero external dependencies** (pure Rust stdlib, pure Go stdlib, Node built-in `WebAssembly` and `worker_threads`), keeping builds offline-reproducible and free of supply-chain bloat.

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
| `src/predict.rs` | Zero-token local N-gram / prefix-continuation predictor (`predict_next`) returning ranked suggestions with UTF-8 / CJK boundary safety. |
| `src/contracts_gen.rs` | Generated contract structs and `SCHEMA_VERSION` emitted by `scripts/gen-contracts.mjs`. |
| `src/main.rs` | Dual-mode entrypoint: single-shot CLI (`aether-core <cmd> [--json '<payload>']`) and persistent NDJSON stdio server (`aether-core --stdio`, preserving optional request `id`). |

### Node Bridge (`app/electron/native/rustEngine.js`)
- Plain CommonJS, Electron-free, `// @ts-check` enabled.
- Binary lookup order: `AETHER_CORE_BIN` env override → `process.resourcesPath/bin/aether-core[.exe]` → `native/aether-core/target/release/aether-core[.exe]`.
- v2 upgrades from one-shot `execFile` to a **persistent multiplexed NDJSON `--stdio` daemon** (monotonic `id` matching, single shared child process across concurrent calls, `unref()`'d idle auto-shutdown, bounded crash-restart cooldown, `shutdownDaemon()`, `getDaemonStats()`).
- Transparent pure-JS fallback for every command (`ping`, `walk`, `grep`, `scanSecrets`, `estimateTokens`, `predictNext`) so CI, npm CLI, and machines without Rust continue working seamlessly.
- Wired into `glob_files` / `grep_search` hot paths in `app/electron/tools/registry.js` (with seamless fallback to `rg`/JS) and additive secret scanning in `app/electron/tools/prePushGuard.js`.

---

## 2. Go Gateway Sidecar (`services/aether-gateway/`)

### Modules
| File | Responsibility |
| --- | --- |
| `go.mod` | `module aether-gateway`, `go 1.24`, zero external `require` entries. |
| `main.go` | CLI flags (`--listen`, `--token`, `--upstreams`, `--webhook-secret`, `--cooldown-ms`, `--parent-watch`), JSON ready line on stdout, graceful shutdown on `SIGINT`/`SIGTERM`/stdin EOF. Wires all `/v1/*` routes through `s.withAuth`. |
| `proxy.go` | `UpstreamPool` with round-robin selection, 429/5xx/network failure circuit-breaker cooldown, and zero-buffer `http.Flusher` SSE streaming proxy (`POST /v1/proxy`). |
| `redact.go` | Constant-time HMAC-SHA256 verification, secret header stripping (`Authorization`, `Proxy-Authorization`, `X-Api-Key`, `X-Webhook-Secret`, `Cookie`, `Set-Cookie`, `X-Hub-Signature*`, `X-Aether-Gateway-Token`), and recursive JSON payload key redaction. |
| `events.go` | Non-blocking SSE pub/sub fan-out hub (`GET /v1/events`) with 15s keep-alive heartbeats. |
| `daemon.go` | Authenticated daemon hub endpoints: `GET /v1/status` (`GatewayStatus` telemetry) and `POST /v1/broadcast` (1 MB body cap, recursive payload redaction, atomic event counter, fan-out to SSE subscribers). |
| `contracts_gen.go` | Generated Go structs with `json` tags and `SchemaVersion` emitted by `scripts/gen-contracts.mjs`. |
| `main_test.go`, `daemon_test.go` | Unit tests covering `/healthz`, SSE streaming + 502 failover/cooldown, HMAC rejection/acceptance, secret redaction, `/v1/events` fan-out, `/v1/status`, `/v1/broadcast`, and 401 auth enforcement. |

### Node Lifecycle Manager (`app/electron/native/goGateway.js`)
- Plain CommonJS, Electron-free, `// @ts-check` enabled.
- Binary lookup order: `AETHER_GATEWAY_BIN` env override → `process.resourcesPath/bin/aether-gateway[.exe]` → `services/aether-gateway/aether-gateway[.exe]`.
- `startGateway(opts)` spawns the sidecar with `--parent-watch`, parses the stdout `ready` JSON event, verifies liveness via `GET /healthz`, and returns a handle exposing `healthz()`, `status()`, `broadcast()`, and `stop()`.
- Also exports standalone `getStatus()` and `broadcastEvent()` helpers.

---

## 3. Lazy Python Sidecar Bridge (`app/electron/native/pythonBridge.js`)

Designed strictly for **Python-ecosystem-exclusive tasks** (data science, PDF extraction, ML scripts, Python MCP servers) without bundling Python or bloating Aether's installer.

- Plain CommonJS, Electron-free, `// @ts-check` enabled, zero external dependencies.
- **Lazy runtime discovery** (`detectPythonRuntime()`, cached with `clearCache()`):
  1. Respects `AETHER_PYTHON_BIN` override (no silent fallback when explicitly set to a missing path).
  2. Auto-probes `uv` (`uv run --no-project python`), then `python3`, then `python`.
  3. Never throws when absent: `runPythonJson()` returns `{ ok: false, error: 'python_unavailable' }`.
- **Execution & security invariants** (`runPythonJson({ code, input, cwd, timeoutMs, maxOutputBytes })`):
  - **Secret env stripping (Hermes 1.0 invariant)**: strips `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `DEEPSEEK_API_KEY`, `GH_TOKEN`, `GITHUB_TOKEN`, `AWS_SECRET_ACCESS_KEY`, `DATABASE_URL`, and any variable matching `/_(API_KEY|TOKEN|SECRET|PASSWORD|PRIVATE_KEY)$/i`.
  - **Symlink-safe `cwd` check**: resolves `cwd` with `fs.realpathSync` and verifies it is an existing directory before spawning.
  - **Bounded I/O**: passes `input` as JSON on stdin, caps stdout and stderr independently at `maxOutputBytes` (default 256 KB), sets truncation flags while draining streams to avoid pipe deadlocks.
  - **Clean timeout kill**: `SIGTERM` followed by `SIGKILL` fallback (detaches and signals `-pid` process group on POSIX so child Python processes spawned by `uv` cannot linger; sets `windowsHide: true` on Windows).
  - Parses full or trailing JSON output into `data` (`hasJson: true`) while preserving raw `stdout`, `stderr`, `exitCode`, `timedOut`, and `runtime`.

---

## 4. Zero-Dependency WebAssembly Plugin Sandbox (`app/electron/native/wasmHost.js`)

Uses Node's built-in `WebAssembly` and `worker_threads` APIs — zero external runtime dependencies and zero native addons.

- Plain CommonJS, Electron-free, `// @ts-check` enabled.
- **API**:
  - `validateWasmModule(bytes, opts)` — checks byte-size cap (`maxModuleBytes`, default 4 MB), parses binary import/memory sections directly via LEB128 to enforce `maxMemoryPages` (default 16 pages = 1 MB, hard cap 256 pages = 16 MB), and validates deny-by-default host imports (own-property check only, preventing prototype-inherited leaks).
  - `loadWasmPlugin(bytes, opts)` — validates, instantiates with a clean null-prototype import table, and verifies exported `WebAssembly.Memory` size against the same page cap.
  - `callWasmExport(bytes, exportName, args, opts)` — export guard requiring an own-property function export; catches traps into `{ ok: false, error: 'runtime_trap' }`.
  - `runWasmInWorker(bytes, exportName, args, { timeoutMs })` — executes inside an isolated `worker_threads` Worker with V8 heap `resourceLimits` and terminates runaway loops reliably via `worker.terminate()`.
  - `readUtf8FromMemory(memory, ptr, len)` / `writeUtf8ToMemory(memory, ptr, text)` — bounds-checked UTF-8 linear-memory ABI helpers returning structured `{ ok: false, error: 'out_of_bounds' }` instead of throwing unguarded range errors.
- **Honest security limitation**: Node's built-in `WebAssembly` enforces **memory and capability isolation** (no host FS, network, env vars, `process`, or `require` unless explicitly imported), **not CPU gas metering**. For untrusted plugins that could execute an infinite CPU loop, always use `runWasmInWorker()` so `worker.terminate()` enforces a hard wall-clock kill.

---

## 5. Cross-Language Schema Codegen (`shared/contracts.schema.json`)

- `shared/contracts.schema.json` defines canonical cross-language payloads (`PingResponse`, `WalkFileEntry`, `WalkResult`, `GrepMatch`, `GrepResult`, `SecretFinding`, `SecretsResult`, `TokensResult`, `PredictResult`, `GatewayHealthz`, `GatewayStatus`, `GatewayEvent`, `BroadcastRequest`).
- `scripts/gen-contracts.mjs` (zero-dependency Node ESM) emits:
  - `app/shared/workbench-contracts.gen.d.ts` (TypeScript interfaces)
  - `native/aether-core/src/contracts_gen.rs` (pure-stdlib Rust structs + `SCHEMA_VERSION`)
  - `services/aether-gateway/contracts_gen.go` (Go structs with `json` tags + `SchemaVersion`)
- Run `node scripts/gen-contracts.mjs --check` to fail fast (exit 1) if any generated artifact drifts from `shared/contracts.schema.json`.

---

## 6. Why C++ / Zig Are Intentionally Omitted

Adding C++ or Zig to this stack is **intentionally deferred** unless a concrete, measured low-level OS or SIMD gap emerges that Rust, Go, and WASM cannot solve cleanly:

- **Rust (`aether-core`)** already delivers native-speed file walking, multi-threaded grep, secret scanning, token estimation, and N-gram prediction with zero unsafe C/C++ memory-safety surface and clean cross-compilation.
- **Go (`aether-gateway`)** covers concurrent HTTP/SSE proxying, circuit breaking, and webhook fan-out with trivial static-binary distribution (`GOOS=windows GOARCH=amd64`).
- **Node built-in `WebAssembly`** provides sandboxed extensibility without linking a native C++ embedding engine (e.g., Wasmtime/Wasmer C API) or maintaining per-OS ABI builds.
- Adding C++/Zig would introduce toolchain friction, MSVC/Clang matrix maintenance, and memory-safety audit overhead without solving any current bottleneck in Aether.

---

## 7. Baseline Benchmarks & Packaging Notes

### Baseline v1 Metrics (`feat/workbench-foundations`)
Measured on Linux x86_64 (`go1.24.3`, `rustc 1.100.0`, `node v22.23.5`):

| Artifact | Size | Notes |
| --- | --- | --- |
| `native/aether-core/target/release/aether-core` | 535 KB | Stripped, LTO thin, zero external crates |
| `services/aether-gateway/aether-gateway` | 9.1 MB | Linux amd64, zero external modules |
| `aether-gateway-win-check.exe` (cross-compile check) | 9.1 MB | `GOOS=windows GOARCH=amd64`, deleted after check |

Repo benchmark (Aether repo: 800 indexed files, query `toolResultMiddleware`, 60 matches):

| Operation | Rust (`aether-core`) | Pure-JS Fallback | Speedup |
| --- | --- | --- | --- |
| `walk` (800 files) | 33.8 ms | 592.3 ms | ~17.5× |
| `grep` (60 matches) | 292.5 ms (285 ms internal) | 1,126.7 ms | ~3.9× |

*(v2 `rustHotpath.test.js`, `contractsGen.test.js`, `daemon_test.go`, and `polyglotBridges.test.js` suites cover the new v2 components; re-run benchmarks on the combined v2 branch after integration.)*

### Packaging & Windows Distribution Notes
- Compiled binaries are excluded from git via root `.gitignore` (`native/aether-core/target/`, `services/aether-gateway/aether-gateway`, `services/aether-gateway/aether-gateway.exe`).
- `app/scripts/build-native.mjs` builds and stages platform binaries into `app/resources/bin/` for packaged Electron builds (`extraResources` in `app/electron-builder.yml`).
- On Windows, build `aether-core.exe` with MSVC (`cargo build --release`) and `aether-gateway.exe` with `GOOS=windows GOARCH=amd64 go build -o aether-gateway.exe .`. `goGateway.js`, `rustEngine.js`, and `pythonBridge.js` pass `windowsHide: true` to prevent flashing console windows.
- `app/package.json` `files` includes `electron/native/` so the npm CLI/SDK package ships all polyglot bridges (`rustEngine.js`, `goGateway.js`, `pythonBridge.js`, `wasmHost.js`) with zero extra npm dependencies.

---

## 8. Reference-Scout Quick Wins Included (v1)

1. **ASAR Dependency Slimming (`app/package.json`)**:
   - Moved strictly renderer-only packages bundled by Vite into `devDependencies`: `@codemirror/commands`, `@codemirror/state`, `@codemirror/view`, `@tanstack/react-virtual`, `dompurify`, `highlight.js`, `lucide-react`, `react-dom`, `zustand`.
   - Kept runtime-required packages in `dependencies`: `@electron/asar`, `better-sqlite3`, `electron-updater`, `js-tiktoken`, and `react`.
2. **Webhook Secret Redaction (`app/electron/gateway/index.js`)**:
   - `WebhookChannel.normalizeMessage(raw, headers)` strips secret headers and recursively replaces sensitive payload keys with `[REDACTED]` before routing text into the LLM agent.
3. **Cron Overlap-Skip & Timeout Guard (`app/electron/cron/scheduler.js`)**:
   - Added `_inFlight` `Set` guard and configurable per-job timeout (`DEFAULT_TASK_TIMEOUT_MS = 5 * 60 * 1000`) wrapped with `Promise.race` and `.unref()`.
4. **Memory Provenance (`app/electron/llm/memoryProjector.js`)**:
   - Projects `[source: session:<id>; added: YYYY-MM-DD]` when metadata is present and strips the trailing provenance suffix inside `parseMarkdownToMemories()` for lossless roundtrips.

---

## 9. Incremental CJS → TypeScript Migration Roadmap

1. **Phase 0 (complete)**: `app/shared/workbench-contracts.d.ts` (and v2 generated `app/shared/workbench-contracts.gen.d.ts`) define shared interfaces for Rust engine, Go gateway, Terminal IPC, and Prediction API. `app/tsconfig.electron.json` enables `allowJs` + `checkJs` + `noEmit` over `shared/**/*.d.ts` and `electron/native/**/*.js` (`npm run typecheck:electron`).
2. **Phase 1**: Add `// @ts-check` + JSDoc `@type`/`@param` annotations to leaf Electron-free modules (`electron/cron/`, `electron/gateway/`, `electron/context/`, `electron/sdk/`) and expand `tsconfig.electron.json` `include` progressively.
3. **Phase 2**: Introduce typed IPC handler contracts backed by `shared/workbench-contracts.d.ts` / `.gen.d.ts` and verify parity with `scripts/check-ipc.js`.
4. **Phase 3**: Enable `strictNullChecks: true` once core leaf modules pass cleanly, optionally promoting new modules to `.ts` compiled alongside `dist-electron/` without breaking the existing CommonJS `npm run check` gate.
