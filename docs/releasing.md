# Releasing Aether

Aether follows a strict **local-verification-before-tag** release flow.

## 1. Pre-Release Gates (CI + Automated)

Before considering a release candidate:

1. All target PRs are merged to `master` with green checks (for docs-only PRs, build/test jobs are intentionally skipped by path detection; verify the latest code-bearing commit is green).
2. Install dependencies and run the fast gate plus Electron `checkJs` inside `app/`:
   ```bash
   cd app && npm ci --ignore-scripts && node scripts/patch-brace-expansion.js && npm run check && npx tsc -p tsconfig.electron.json --noEmit
   # Note: for Section 3 desktop launch/packaging, run plain `npm ci` (or `node node_modules/electron/install.js && npm rebuild better-sqlite3 --runtime=electron`) so Electron binaries and the Electron ABI native addon are present; for stock-Node `smoke:rpc`, run in a separate Node-ABI install (like CI).
   ```
3. Unit tests and smoke scripts pass:
   ```bash
   cd app && npm test && npm run smoke:boot && npm run smoke:rpc
   ```
4. Multi-theme screenshot audit (when UI changed):
   ```bash
   cd app && npx vite build && npm run audit:ui
   ```

## 2. Version Bump & Changelog

1. Move verified entries from `## [Unreleased]` in `CHANGELOG.md` into `## [X.Y.Z] - YYYY-MM-DD`.
2. Bump `version` in `app/package.json` (and lockfile if needed).
3. Sync any feature/acknowledgement updates across `README.md`, `README.zh-CN.md`, and `README.ja.md`.

## 3. Mandatory Local Windows Verification

> Do **not** push a release tag (e.g. `v1.3.0`) until the maintainer confirms local Windows verification passes on the exact commit SHA to be tagged.

On Windows:

```powershell
git pull origin master
git rev-parse HEAD   # record VERIFIED_SHA
.\start.bat --build
```

Spot-check:
- Cold start, session switching, and streaming across configured providers.
- All 6 themes (`light`, `dark`, `blue`, `retro`, `metalheart`, `postdigital`) and high-refresh motion feel.
- Feature flags card descriptions (no raw `settings.flags.desc.*` keys).
- Build packaging (`cd app && npm run build:win`; ensure native Rust/Go binaries are built first if bundling locally, or rely on the CI release workflow; note Windows Defender may lock unpacked `electron.exe` — see `README.md` / `docs/smart-screen-faq.md`).

## 4. Tag & Publish

Only after explicit confirmation from step 3, tag the **exact verified commit SHA** (not a moving `HEAD`):

```bash
git tag -a vX.Y.Z <VERIFIED_SHA> -m "Release vX.Y.Z"
git push origin vX.Y.Z
```

Verify the GitHub Release workflow completes cleanly and attaches the expected installer artifacts.
