#!/usr/bin/env node
/**
 * Cross-platform staging script for Aether's zero-dependency native sidecars.
 *
 * Builds:
 *   - `native/aether-core` (Rust)      -> `app/resources/bin/aether-core[.exe]`
 *   - `services/aether-gateway` (Go)   -> `app/resources/bin/aether-gateway[.exe]`
 *
 * Flags:
 *   --optional  Skip cleanly (exit 0) when cargo/go toolchains are missing.
 *   --win       Target Windows amd64 (.exe). Cross-compiles Go with GOOS=windows GOARCH=amd64;
 *               for Rust on non-Windows hosts, builds with x86_64-pc-windows-msvc only if installed.
 *   --dry-run   Detect toolchains and print actions without compiling or staging files.
 */

import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const appRoot = path.resolve(__dirname, '..')
const repoRoot = path.resolve(appRoot, '..')
const stageDir = path.join(appRoot, 'resources', 'bin')

const args = new Set(process.argv.slice(2))
const OPTIONAL = args.has('--optional')
const TARGET_WIN = args.has('--win')
const DRY_RUN = args.has('--dry-run')

const isWinOutput = TARGET_WIN || process.platform === 'win32'
const ext = isWinOutput ? '.exe' : ''

/**
 * @param {string} cmd
 * @param {string[]} [cmdArgs]
 * @returns {boolean}
 */
function hasTool(cmd, cmdArgs = ['--version']) {
  const res = spawnSync(cmd, cmdArgs, { stdio: 'ignore', shell: false })
  return res.status === 0
}

/**
 * @param {number} bytes
 * @returns {string}
 */
function formatSize(bytes) {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  }
  return `${(bytes / 1024).toFixed(1)} KB`
}

/**
 * @param {string} src
 * @param {string} dest
 */
function stageBinary(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.copyFileSync(src, dest)
  if (!isWinOutput && process.platform !== 'win32') {
    fs.chmodSync(dest, 0o755)
  }
  const size = fs.statSync(dest).size
  const rel = path.relative(repoRoot, dest).replace(/\\/g, '/')
  console.log(`[build-native] staged ${rel} (${formatSize(size)})`)
}

/**
 * Return installed rustup target triples, or null when rustup is unavailable.
 *
 * @returns {string[] | null}
 */
function getInstalledRustTargets() {
  const res = spawnSync('rustup', ['target', 'list', '--installed'], { encoding: 'utf8', shell: false })
  if (res.status !== 0 || typeof res.stdout !== 'string') return null
  return res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

/**
 * @returns {{ ok: boolean, skipped?: boolean }}
 */
function buildRustCore() {
  const coreDir = path.join(repoRoot, 'native', 'aether-core')
  const rawTargetDir = process.env.CARGO_TARGET_DIR ? process.env.CARGO_TARGET_DIR.trim() : ''
  const targetDir = rawTargetDir ? path.resolve(coreDir, rawTargetDir) : path.join(coreDir, 'target')
  const binName = `aether-core${ext}`
  const dest = path.join(stageDir, binName)

  if (!hasTool('cargo', ['--version'])) {
    const msg = '[build-native] cargo not found — skipping aether-core (JS fallback active)'
    if (OPTIONAL || DRY_RUN) {
      console.log(msg)
      return { ok: true, skipped: true }
    }
    console.error(msg)
    return { ok: false }
  }

  const cargoArgs = ['build', '--release']
  let builtPath = path.join(targetDir, 'release', binName)

  if (TARGET_WIN) {
    const targets = getInstalledRustTargets()
    const hasMsvc = targets ? targets.includes('x86_64-pc-windows-msvc') : false
    const hasGnu = targets ? targets.includes('x86_64-pc-windows-gnu') : false
    if ((targets && !hasMsvc && !hasGnu) || (!targets && process.platform !== 'win32')) {
      const msg = '[build-native] Windows x86_64 Rust target not installed on this host — skipping aether-core.exe'
      if (OPTIONAL || DRY_RUN) {
        console.log(msg)
        return { ok: true, skipped: true }
      }
      console.error(msg)
      return { ok: false }
    }
    // Always target x86_64 explicitly when --win is set so Go (amd64) and Cargo never mix architectures (e.g. Windows ARM64).
    const triple = !hasMsvc && hasGnu ? 'x86_64-pc-windows-gnu' : 'x86_64-pc-windows-msvc'
    cargoArgs.push('--target', triple)
    builtPath = path.join(targetDir, triple, 'release', binName)
  }

  if (DRY_RUN) {
    const artifactRel = path.relative(repoRoot, builtPath).replace(/\\/g, '/')
    console.log(`[build-native] [dry-run] cargo ${cargoArgs.join(' ')} (cwd=${path.relative(repoRoot, coreDir)}, artifact=${artifactRel}) -> ${path.relative(repoRoot, dest)}`)
    return { ok: true, skipped: true }
  }

  const cargoEnv = { ...process.env }
  if (!TARGET_WIN) {
    // Keep host Rust builds aligned with the host Go binary even if CARGO_BUILD_TARGET is set.
    delete cargoEnv.CARGO_BUILD_TARGET
  }

  console.log(`[build-native] building aether-core: cargo ${cargoArgs.join(' ')}`)
  const res = spawnSync('cargo', cargoArgs, { cwd: coreDir, env: cargoEnv, stdio: 'inherit', shell: false })
  if (res.status !== 0) {
    console.error(`[build-native] aether-core build failed (exit ${res.status})`)
    return { ok: false }
  }
  stageBinary(builtPath, dest)
  return { ok: true }
}

/**
 * @returns {{ ok: boolean, skipped?: boolean }}
 */
function buildGoGateway() {
  const gwDir = path.join(repoRoot, 'services', 'aether-gateway')
  const binName = `aether-gateway${ext}`
  const dest = path.join(stageDir, binName)

  if (!hasTool('go', ['version'])) {
    const msg = '[build-native] go not found — skipping aether-gateway'
    if (OPTIONAL || DRY_RUN) {
      console.log(msg)
      return { ok: true, skipped: true }
    }
    console.error(msg)
    return { ok: false }
  }

  const env = { ...process.env }
  if (TARGET_WIN) {
    env.GOOS = 'windows'
    env.GOARCH = 'amd64'
  }
  const goArgs = ['build', '-o', dest, '.']

  if (DRY_RUN) {
    const prefix = TARGET_WIN ? 'GOOS=windows GOARCH=amd64 ' : ''
    console.log(`[build-native] [dry-run] ${prefix}go ${goArgs.join(' ')} (cwd=${path.relative(repoRoot, gwDir)})`)
    return { ok: true, skipped: true }
  }

  fs.mkdirSync(stageDir, { recursive: true })
  console.log(`[build-native] building aether-gateway${TARGET_WIN ? ' (windows/amd64)' : ''}`)
  const res = spawnSync('go', goArgs, { cwd: gwDir, env, stdio: 'inherit', shell: false })
  if (res.status !== 0) {
    console.error(`[build-native] aether-gateway build failed (exit ${res.status})`)
    return { ok: false }
  }
  if (!isWinOutput && process.platform !== 'win32') {
    fs.chmodSync(dest, 0o755)
  }
  const size = fs.statSync(dest).size
  const rel = path.relative(repoRoot, dest).replace(/\\/g, '/')
  console.log(`[build-native] staged ${rel} (${formatSize(size)})`)
  return { ok: true }
}

function main() {
  const mode = [DRY_RUN && 'dry-run', TARGET_WIN && 'win', OPTIONAL && 'optional'].filter(Boolean).join(', ') || 'host'
  console.log(`[build-native] mode=${mode} stageDir=${path.relative(repoRoot, stageDir)}`)
  const rust = buildRustCore()
  const go = buildGoGateway()
  if (!rust.ok || !go.ok) {
    process.exit(1)
  }
  console.log('[build-native] done')
}

main()
