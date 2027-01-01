#!/usr/bin/env node
'use strict'

const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

const appDir = path.join(__dirname, '..')

// 1. Always apply the idempotent brace-expansion named export patch.
try {
  require('./patch-brace-expansion.js')
} catch (err) {
  console.warn('[postinstall] patch-brace-expansion warning:', err && err.message ? err.message : err)
}

// 2. Skip electron-rebuild only when better-sqlite3 ships a matching N-API prebuild
//    (including linuxmusl detection) AND no local build/ addon shadows it.
//    This avoids spurious node-abi / missing VS Build Tools errors on Electron 45+.
let sqlitePkgDir = path.join(appDir, 'node_modules', 'better-sqlite3')
try {
  const entry = require.resolve('better-sqlite3', { paths: [appDir] })
  sqlitePkgDir = path.join(path.dirname(entry), '..')
} catch {}

let prebuildPath = null
try {
  const binding = require(path.join(sqlitePkgDir, 'lib', 'binding.js'))
  if (typeof binding.getPrebuildPath === 'function') {
    prebuildPath = binding.getPrebuildPath()
  }
} catch {}
if (!prebuildPath) {
  const flatPrebuild = path.join(sqlitePkgDir, 'prebuilds', `${process.platform}-${process.arch}.node`)
  if (fs.existsSync(flatPrebuild)) prebuildPath = flatPrebuild
}

const debugAddon = path.join(sqlitePkgDir, 'build', 'Debug', 'better_sqlite3.node')
const releaseAddon = path.join(sqlitePkgDir, 'build', 'Release', 'better_sqlite3.node')
const hasLocalAddon = fs.existsSync(debugAddon) || fs.existsSync(releaseAddon)

if (prebuildPath && !hasLocalAddon) {
  console.log(`[Aether] using prebuilt better-sqlite3 (${path.basename(prebuildPath)})`)
  process.exit(0)
}

// 3. Fallback: attempt electron-rebuild when no prebuild is bundled or a local
//    build/ addon exists that would shadow prebuilds/.
//    Note: @electron/rebuild exports only "./lib/main.js", so resolve lib/cli.js directly on disk.
const rebuildCandidates = [
  path.join(appDir, 'node_modules', '@electron', 'rebuild', 'lib', 'cli.js'),
  path.join(appDir, '..', 'node_modules', '@electron', 'rebuild', 'lib', 'cli.js'),
]
const rebuildCli = rebuildCandidates.find((p) => fs.existsSync(p)) || null
if (rebuildCli) {
  const res = spawnSync(process.execPath, [rebuildCli, '-f', '-w', 'better-sqlite3'], {
    cwd: appDir,
    stdio: 'inherit',
    shell: false,
  })
  if (res.status === 0) {
    process.exit(0)
  }
  const hasLocalAddonAfter = fs.existsSync(debugAddon) || fs.existsSync(releaseAddon)
  if (hasLocalAddonAfter) {
    console.warn('[Aether] electron-rebuild failed; existing build/ better_sqlite3.node may be stale or ABI-mismatched (delete it to use the prebuild)')
    process.exit(0)
  }
  if (prebuildPath) {
    console.warn(`[Aether] electron-rebuild failed after clearing build/ - falling back to prebuilt better-sqlite3 (${path.basename(prebuildPath)})`)
    process.exit(0)
  }
  console.error('[Aether] electron-rebuild failed and no compatible better-sqlite3 prebuild or local addon was found')
  process.exit(res.status || 1)
}

if (hasLocalAddon) {
  console.log('[Aether] electron-rebuild not installed - keeping existing local better-sqlite3 addon')
  process.exit(0)
}
console.error('[Aether] no compatible better-sqlite3 prebuild found and @electron/rebuild is not installed')
process.exit(1)
