# Tauri 2 Migration Feasibility Assessment

> Status: Assessment only (NO migration code planned in this wave).
> Metrics verified against `origin/master` (`6f8f5ee`, `aetherai@1.2.1`).

## 1. Executive Recommendation

**Recommendation: NO-GO on a full Electron → Tauri 2 rewrite today.**

Keep Electron as the desktop host while harvesting the highest-ROI wins from Aether's existing polyglot architecture:
1. Package and ship the already-written `native/aether-core` (Rust) and `services/aether-gateway` (Go) binaries in `app/electron-builder.yml` `extraResources` (currently neither binary is built/bundled in CI releases, so installed users fall back to pure JS).
2. Split `app/src/utils/i18n.ts` (~1.3 MB, 19,608 lines across 15 locales) into lazy per-locale chunks — taking the renderer entry chunk from `2,095 kB` down to roughly `700–800 kB`.
3. Revisit Tauri only if installer size (< 20 MB) or idle RAM (< 80 MB) becomes a hard product blocker after the above wins land.

## 2. Codebase Footprint to Migrate

| Surface | Verified repo metric | Migration implication |
| :--- | :--- | :--- |
| Main-process IPC handlers | `245` `ipcMain.handle()` across `33` modules (`app/electron/ipc/*.js` + `main.js`) | Every handler must be ported to Tauri Rust commands or routed through a bundled Node sidecar |
| Preload / IPC contract | `247` `ipcRenderer.invoke()` calls (`412` lines in `app/electron/preload.js`) | Full rewrite of the bridge layer + `env.d.ts` contract parity |
| SQLite data layer | `3,090` lines (`app/electron/database.js`), `50` `CREATE TABLE` statements, `8` migrations (`app/electron/migrations/`) | Either rewrite `better-sqlite3` queries in `rusqlite` / `sqlx` or keep a Node sidecar owning SQLite |
| Agent runtime (`app/electron/llm/`) | `102` JS modules, `32,564` LOC (Electron-free for CLI/SDK/TUI) | Strong candidate for Node sidecar reuse, **not** manual Rust translation |
| Built-in tools (`app/electron/tools/`) | `9,853` LOC (Node CJS, `56` registered tools) | Same: keeping Node sidecar preserves parity with `aether` CLI & `aetherai/sdk` |
| Renderer (`app/src/`) | `67,942` LOC (React 19 + TS + Tailwind v4 + CodeMirror 6 + Motion) | Mostly portable, but CSS/font/scroll/clipboard behavior must be re-verified on WebView2 / WebKit |
| Existing native engines | `native/aether-core` (zero-dep Rust `--stdio` daemon), `services/aether-gateway` (Go 1.24 HTTP/SSE sidecar) | Already decoupled and Electron-free |

## 3. Electron vs Tauri 2 Tradeoffs

| Dimension | Electron (Current: v45) | Tauri 2 (System WebView) | Notes |
| :--- | :--- | :--- | :--- |
| Installer size (Windows x64) | ~100–140 MB (bundled Chromium + Node) | ~12–25 MB (uses Edge WebView2) — **~35–60 MB if bundling a Node sidecar** | If Node is kept as a sidecar for `electron/llm` + `better-sqlite3`, most of the size advantage shrinks |
| Idle RAM | ~180–320 MB (Chromium renderer + main) | ~60–140 MB (shared WebView2 + Rust host; add ~50–80 MB with Node sidecar) | Meaningful win, though smaller with a persistent Node sidecar |
| Cold startup (time-to-first-frame) | Improved in Wave 2 (`index.js` `2,967 → 2,095 kB`, deferred init) | Typically faster shell launch, but sidecar + SQLite init still dominate time-to-interactive | Splitting `i18n.ts` closes much of the JS parse gap cheaply |
| Rendering consistency | Identical Chromium across Win/macOS/Linux | WebView2 (Win), WKWebView (macOS), WebKitGTK (Linux) | High risk of subtle regressions in CSS masks, `inert`, fonts, CodeMirror IME, Canvas DPR, and Motion frame pacing |
| Dev & CI velocity | Mature single-repo JS/TS workflow (`npm run check`, `smoke:boot`, `audit:ui`) | Requires Rust toolchain + WebView2/WebKitGTK headers on every dev machine & CI runner | Higher maintenance bar for a single-developer project |
| CLI / SDK / TUI parity | Shares exact `electron/llm` + `better-sqlite3` runtime directly | Dual-runtime risk if business logic migrates to Rust | Violates single-source-of-truth unless Node sidecar stays authoritative |

## 4. Platform API Mapping (`app/electron/main.js` & `ipc/`)

| Electron API used today | Tauri 2 equivalent | Risk / effort |
| :--- | :--- | :--- |
| `BrowserWindow` (frameless + WCO `titleBarOverlay`) | Window config + `tauri-plugin-window-state` + custom Windows titlebar controls | Medium — re-test drag regions and maximize/snap behavior |
| `Tray`, `Menu`, `nativeImage` | `tauri::tray::TrayIconBuilder` + `tauri::menu` | Low–Medium |
| `globalShortcut` (`Ctrl+Alt+A`) | `tauri-plugin-global-shortcut` | Low |
| `protocol.handle('aetherai://...')` | Custom URI protocol via `register_uri_scheme_protocol` | Low–Medium (CSP / range requests) |
| `safeStorage` (API key encryption at rest) | OS keychain via `keyring` crate or Windows DPAPI wrapper | **High** — must preserve backward migration for existing `safeStorage`-encrypted user DBs |
| `electron-updater` (GitHub releases) | `tauri-plugin-updater` (signed manifest required) | Medium — new signing key pipeline and migration path for existing installed users |
| `shell.openExternal` / `openPath` / `showItemInFolder` | `tauri-plugin-opener` | Low |
| `clipboard` (incl. image buffer paste) | `tauri-plugin-clipboard-manager` | Low–Medium |
| `better-sqlite3` (`database.js`, WAL, FTS5) | Keep in Node sidecar **or** rewrite to `rusqlite` (bundled SQLite + FTS5) | **Very High** if rewritten; Low if kept in sidecar |

## 5. Phased Effort Estimate (If Ever Revisited)

### Option A — Tauri Shell + Bundled Node Sidecar (Recommended *if* migrating)
Keeps `electron/llm/`, `electron/tools/`, `database.js`, CLI, SDK, and TUI untouched; Tauri replaces only the Chromium window shell and OS chrome.
- **Phase 1 (2–3 weeks)**: Tauri 2 scaffold, window chrome/tray/shortcuts, JSON-RPC bridge over stdio/named pipe to headless Node sidecar (`app/electron/llm/rpc/`).
- **Phase 2 (2–3 weeks)**: Port remaining OS-only IPC channels (`safeStorage` compat shim, `clipboard`, `dialog`, `opener`, `aetherai://` protocol).
- **Phase 3 (2–4 weeks)**: Cross-platform WebView QA (CodeMirror IME, Motion springs, Canvas caret, 6 themes, updater migration path, CI matrix).
- **Total**: ~6–10 weeks, medium-high regression risk, moderate RAM win.

### Option B — Full Rust Rewrite (`rusqlite` + native LLM/tool loop)
- **Estimated effort**: 4–8+ months for a solo developer.
- **Risk**: Very High — forks the `aether` CLI / SDK runtime (`42k+` LOC) and duplicates 56 tool permission gates and 240+ test suites. **Not recommended.**

## 6. Decision Trigger for Re-Evaluation

Revisit Option A only when all three hold:
1. `native/aether-core` and `services/aether-gateway` are already built and bundled in CI releases.
2. `app/src/utils/i18n.ts` is split into lazy per-locale chunks and renderer startup has been profiled on target Windows hardware.
3. Users explicitly report Electron's disk footprint or idle RAM as a top-3 adoption blocker.
