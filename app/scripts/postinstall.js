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

// 2. Skip electron-rebuild when better-sqlite3 already ships a matching N-API prebuild
//    (avoids spurious node-abi / missing VS Build Tools errors on Electron 45+).
const prebuildPath = path.join(
  appDir,
  'node_modules',
  'better-sqlite3',
  'prebuilds',
  `${process.platform}-${process.arch}.node`
)
if (fs.existsSync(prebuildPath)) {
  console.log(`[Aether] using prebuilt better-sqlite3 (${process.platform}-${process.arch})`)
  process.exit(0)
}

// 3. Fallback: attempt electron-rebuild when no prebuild is bundled.
let rebuildCli = null
try { rebuildCli = require.resolve('@electron/rebuild/lib/cli.js', { paths: [appDir] }) } catch {}
if (rebuildCli) {
  const res = spawnSync(process.execPath, [rebuildCli, '-f', '-w', 'better-sqlite3'], {
    cwd: appDir,
    stdio: 'inherit',
    shell: false,
  })
  if (res.status !== 0) {
    console.warn('[Aether] electron-rebuild unavailable - continuing with prebuilt better-sqlite3')
  }
} else {
  console.log('[Aether] electron-rebuild not installed - skipping native rebuild')
}
process.exit(0)
