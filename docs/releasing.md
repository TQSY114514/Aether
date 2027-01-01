# Releasing Aether

Aether follows a strict **local-verification-before-tag** release flow.

## 1. Pre-Release Gates (CI + Automated)

Before considering a release candidate:

1. All target PRs are merged to `master` with green checks (`build`, `smoke`, `tests (ubuntu-latest)`, `tests (windows-latest)`, `typecheck-ipc`, `CodeQL`, `analyze`, and review bots resolved).
2. Local fast gate passes inside `app/`:
   ```bash
   cd app && npm run check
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

> Do **not** push a release tag (e.g. `v1.3.0`) until the maintainer confirms local Windows verification passes.

On Windows:

```powershell
git pull origin master
.\start.bat --build
```

Spot-check:
- Cold start, session switching, and streaming across configured providers.
- All 6 themes (`light`, `dark`, `blue`, `retro`, `metalheart`, `postdigital`) and high-refresh motion feel.
- Feature flags card descriptions (no raw `settings.flags.desc.*` keys).
- Build packaging (`cd app && npm run build:win`; note Windows Defender may lock unpacked `electron.exe` — see `README.md` / `docs/smart-screen-faq.md`).

## 4. Tag & Publish

Only after explicit confirmation from step 3:

```bash
git tag -a vX.Y.Z -m "Release vX.Y.Z"
git push origin vX.Y.Z
```

Verify the GitHub Release workflow completes cleanly and attaches the expected installer artifacts.
