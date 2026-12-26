'use strict'

/**
 * Multi-language workspace & monorepo detector.
 * Returns ranked languages with evidence, lockfile-derived package manager,
 * and discovered subprojects instead of collapsing polyglot repos to a single
 * language.
 *
 * Strictly zero-dependency, Electron-free plain CommonJS.
 */

const fs = require('fs')
const path = require('path')
const { listPacks, getPackByManifest } = require('./registry')

const IGNORE_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  '.tox',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  'vendor',
  '.gradle',
  '.idea',
  '.aether',
  'fixtures',
  '__fixtures__',
])

const DEFAULT_MAX_FILES = 1500
const DEFAULT_MAX_DEPTH = 4
const MANIFEST_SCORE = 100
const LOCKFILE_BONUS = 15
const SUBPROJECT_MANIFEST_BONUS = 20

function existsFile(p) {
  try {
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

function readTextSafe(p, maxBytes = 64 * 1024) {
  try {
    const st = fs.statSync(p)
    if (!st.isFile()) return ''
    const buf = Buffer.alloc(Math.min(st.size, maxBytes))
    const fd = fs.openSync(p, 'r')
    try {
      const n = fs.readSync(fd, buf, 0, buf.length, 0)
      return buf.subarray(0, n).toString('utf8')
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return ''
  }
}

function detectLockfile(dir, pack) {
  const lockfiles = pack.lockfiles || {}
  for (const [fileName, manager] of Object.entries(lockfiles)) {
    if (existsFile(path.join(dir, fileName))) {
      return { lockfile: fileName, packageManager: manager }
    }
  }
  return { lockfile: null, packageManager: null }
}

/**
 * Shallow bounded walk collecting relative file paths and extensions.
 * Skips symlinks and common build/cache directories.
 */
function scanFiles(rootDir, maxFiles = DEFAULT_MAX_FILES, maxDepth = DEFAULT_MAX_DEPTH) {
  const files = []
  function walk(dir, depth) {
    if (depth > maxDepth || files.length >= maxFiles) return
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      if (files.length >= maxFiles) break
      if (ent.isSymbolicLink()) continue
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        if (IGNORE_DIRS.has(ent.name)) continue
        walk(full, depth + 1)
      } else if (ent.isFile()) {
        files.push({
          abs: full,
          rel: path.relative(rootDir, full).replace(/\\/g, '/'),
          name: ent.name,
          ext: path.extname(ent.name).toLowerCase(),
          dir,
          depth,
        })
      }
    }
  }
  walk(rootDir, 0)
  return files
}

function parseCargoWorkspaceMembers(rootDir) {
  const text = readTextSafe(path.join(rootDir, 'Cargo.toml'))
  if (!text || !/\[workspace\]/.test(text)) return []
  const m = text.match(/members\s*=\s*\[([\s\S]*?)\]/)
  if (!m) return []
  const out = []
  const re = /["']([^"']+)["']/g
  let match
  while ((match = re.exec(m[1])) !== null) {
    out.push(match[1])
  }
  return out
}

function parseGoWorkUses(rootDir) {
  const text = readTextSafe(path.join(rootDir, 'go.work'))
  if (!text) return []
  const seen = new Set()
  const add = (val) => {
    let clean = String(val || '').trim()
    if ((clean.startsWith('"') && clean.endsWith('"')) || (clean.startsWith("'") && clean.endsWith("'"))) {
      clean = clean.slice(1, -1).trim()
    } else {
      clean = clean.split(/\s+/)[0]
    }
    if (clean && !clean.includes('..')) seen.add(clean)
  }

  let inUseBlock = false
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\/\/.*$/, '').trim()
    if (!line) continue
    if (inUseBlock) {
      if (line.startsWith(')')) {
        inUseBlock = false
        continue
      }
      add(line)
      continue
    }
    if (/^use\s*\(\s*$/.test(line)) {
      inUseBlock = true
      continue
    }
    if (/^use\s+/.test(line)) {
      const rest = line.slice(3).trim()
      if (rest.startsWith('(') && rest.endsWith(')')) {
        const inner = rest.slice(1, -1).trim()
        if (inner) add(inner)
      } else if (!rest.startsWith('(')) {
        add(rest)
      }
    }
  }
  return Array.from(seen)
}

function parseMavenModules(rootDir) {
  const text = readTextSafe(path.join(rootDir, 'pom.xml'))
  if (!text) return []
  const out = []
  const re = /<module>\s*([^<\s]+)\s*<\/module>/g
  let match
  while ((match = re.exec(text)) !== null) {
    out.push(match[1])
  }
  return out
}

function parsePnpmWorkspacePackages(rootDir) {
  const text = readTextSafe(path.join(rootDir, 'pnpm-workspace.yaml'))
  if (!text) return []
  const out = []
  let inPackages = false
  for (const rawLine of text.split(/\r?\n/)) {
    if (/^\s*packages\s*:/.test(rawLine)) {
      inPackages = true
      continue
    }
    if (inPackages) {
      const m = rawLine.match(/^\s*-\s*["']?([^"'#]+?)["']?\s*$/)
      if (m) {
        out.push(m[1].trim())
      } else if (/^\S/.test(rawLine)) {
        inPackages = false
      }
    }
  }
  return out
}

function isInsideRealDir(candidate, realRoot) {
  try {
    const realCand = fs.realpathSync(candidate)
    const rel = path.relative(realRoot, realCand)
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
  } catch {
    return false
  }
}

/**
 * Resolve simple workspace member globs (e.g. `apps/*`, `crates/core`) into existing dirs
 * strictly contained inside `rootDir` (symlink-safe).
 */
function expandSimpleMemberDir(rootDir, pattern) {
  const norm = String(pattern || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
  if (!norm || norm.includes('..') || path.isAbsolute(norm)) return []
  let realRoot
  try {
    realRoot = fs.realpathSync(rootDir)
  } catch {
    return []
  }
  if (!norm.includes('*')) {
    const full = path.resolve(rootDir, norm)
    try {
      return fs.statSync(full).isDirectory() && isInsideRealDir(full, realRoot) ? [full] : []
    } catch {
      return []
    }
  }
  // Only handle single trailing `/*` safely without pulling in a glob dependency.
  if (norm.endsWith('/*')) {
    const base = path.resolve(rootDir, norm.slice(0, -2))
    if (!isInsideRealDir(base, realRoot) && path.resolve(base) !== path.resolve(rootDir)) return []
    let entries
    try {
      entries = fs.readdirSync(base, { withFileTypes: true })
    } catch {
      return []
    }
    return entries
      .filter((e) => e.isDirectory() && !e.isSymbolicLink() && !IGNORE_DIRS.has(e.name))
      .map((e) => path.join(base, e.name))
      .filter((d) => isInsideRealDir(d, realRoot))
  }
  return []
}

/**
 * Detect monorepo subprojects by declared workspace members AND discovered
 * nested manifest files.
 * @param {string} rootDir
 * @param {Array<{ abs: string, rel: string, name: string, dir: string, depth: number }>} files
 * @returns {Array<{ root: string, relRoot: string, language: string, manifest: string, packageManager: string | null }>}
 */
function detectSubprojects(rootDir, files) {
  const byKey = new Map()
  const addSub = (dir, manifestName, pack) => {
    const abs = path.resolve(dir)
    if (abs === path.resolve(rootDir)) return
    const key = `${abs}|${pack.id}`
    if (byKey.has(key)) return
    const { packageManager } = detectLockfile(abs, pack)
    byKey.set(key, {
      root: abs,
      relRoot: path.relative(rootDir, abs).replace(/\\/g, '/'),
      language: pack.id,
      manifest: manifestName,
      packageManager,
    })
  }

  // 1. Explicit workspace member declarations
  const declared = [
    ...parsePnpmWorkspacePackages(rootDir),
    ...parseCargoWorkspaceMembers(rootDir),
    ...parseGoWorkUses(rootDir),
    ...parseMavenModules(rootDir),
  ]
  for (const pat of declared) {
    for (const dir of expandSimpleMemberDir(rootDir, pat)) {
      for (const pack of listPacks()) {
        for (const mf of pack.manifests || []) {
          if (existsFile(path.join(dir, mf))) {
            addSub(dir, mf, pack)
            break
          }
        }
      }
    }
  }

  // 2. Any nested manifest discovered during the bounded scan
  for (const f of files) {
    if (f.depth === 0) continue
    const pack = getPackByManifest(f.name)
    if (pack) addSub(f.dir, f.name, pack)
  }

  return Array.from(byKey.values()).sort((a, b) => a.relRoot.localeCompare(b.relRoot))
}

/**
 * Detect all languages present in a workspace root, sorted by descending score.
 * @param {string} rootDir
 * @param {{ maxFiles?: number, maxDepth?: number }} [opts]
 * @returns {{
 *   root: string,
 *   isMonorepo: boolean,
 *   languages: Array<{
 *     id: string,
 *     displayName: string,
 *     score: number,
 *     evidence: string[],
 *     rootManifests: string[],
 *     lockfile: string | null,
 *     packageManager: string | null,
 *     fileCount: number,
 *   }>,
 *   subprojects: Array<{ root: string, relRoot: string, language: string, manifest: string, packageManager: string | null }>,
 * }}
 */
function findPackManifestsInDir(dir, pack) {
  const found = (pack.manifests || []).filter((m) => existsFile(path.join(dir, m)))
  if (pack.manifestExtensions && pack.manifestExtensions.length > 0) {
    try {
      const exts = new Set(pack.manifestExtensions.map((e) => e.toLowerCase()))
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!ent.isFile()) continue
        if (exts.has(path.extname(ent.name).toLowerCase())) found.push(ent.name)
      }
    } catch {}
  }
  return found
}

function detectWorkspaceLanguages(rootDir, opts = {}) {
  const root = rootDir ? path.resolve(String(rootDir)) : ''
  if (!root) {
    return { root: '', isMonorepo: false, languages: [], subprojects: [] }
  }
  try {
    if (!fs.statSync(root).isDirectory()) {
      return { root, isMonorepo: false, languages: [], subprojects: [] }
    }
  } catch {
    return { root, isMonorepo: false, languages: [], subprojects: [] }
  }

  const maxFiles = typeof opts.maxFiles === 'number' && opts.maxFiles > 0 ? opts.maxFiles : DEFAULT_MAX_FILES
  const maxDepth = typeof opts.maxDepth === 'number' && opts.maxDepth >= 0 ? opts.maxDepth : DEFAULT_MAX_DEPTH
  const files = scanFiles(root, maxFiles, maxDepth)
  const subprojects = detectSubprojects(root, files)

  const extCounts = new Map()
  for (const f of files) {
    if (!f.ext) continue
    extCounts.set(f.ext, (extCounts.get(f.ext) || 0) + 1)
  }

  const languages = []
  let hasMonorepoMarker = false

  for (const pack of listPacks()) {
    const rootManifests = findPackManifestsInDir(root, pack)
    const { lockfile, packageManager } = detectLockfile(root, pack)
    let fileCount = 0
    for (const ext of pack.extensions || []) {
      fileCount += extCounts.get(ext.toLowerCase()) || 0
    }
    const matchingSubs = subprojects.filter((s) => s.language === pack.id)
    const monorepoMarkers = (pack.monorepoMarkers || []).filter((m) => existsFile(path.join(root, m)))
    if (monorepoMarkers.length > 0) hasMonorepoMarker = true

    if (pack.id === 'rust' && rootManifests.includes('Cargo.toml')) {
      const cargoText = readTextSafe(path.join(root, 'Cargo.toml'))
      if (/\[workspace\]/.test(cargoText)) hasMonorepoMarker = true
    }

    const evidence = []
    let score = 0

    if (rootManifests.length > 0) {
      score += MANIFEST_SCORE
      evidence.push(...rootManifests.map((m) => `manifest:${m}`))
    }
    if (lockfile) {
      score += LOCKFILE_BONUS
      evidence.push(`lockfile:${lockfile}`)
    }
    if (matchingSubs.length > 0) {
      score += SUBPROJECT_MANIFEST_BONUS
      evidence.push(...matchingSubs.slice(0, 5).map((s) => `subproject:${s.relRoot}/${s.manifest}`))
    }
    if (fileCount > 0) {
      score += Math.min(fileCount, 50)
      evidence.push(`files:${fileCount}`)
    }

    if (score > 0) {
      languages.push({
        id: pack.id,
        displayName: pack.displayName,
        score,
        evidence,
        rootManifests,
        lockfile,
        packageManager,
        fileCount,
      })
    }
  }

  languages.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    if (b.fileCount !== a.fileCount) return b.fileCount - a.fileCount
    return a.id.localeCompare(b.id)
  })

  const uniqueSubLangs = new Set(subprojects.map((s) => s.language))
  const isMonorepo = hasMonorepoMarker || subprojects.length > 0 || uniqueSubLangs.size > 1 || languages.filter((l) => l.rootManifests.length > 0).length > 1

  return { root, isMonorepo, languages, subprojects }
}

/**
 * Convenience helper returning the highest-ranked language id or null.
 * @param {string} rootDir
 * @returns {string | null}
 */
function detectPrimaryLanguage(rootDir) {
  const res = detectWorkspaceLanguages(rootDir)
  return res.languages[0]?.id || null
}

/**
 * Walk upward from `startDir` (or a file path) to `stopRoot` and return the
 * nearest directory containing a known language manifest.
 * Useful in monorepos for scoping lint/test commands to the edited subproject.
 * @param {string} startPath
 * @param {string} [stopRoot]
 * @returns {{ dir: string, manifest: string, language: string, pack: object } | null}
 */
function findNearestManifest(startPath, stopRoot) {
  if (!startPath) return null
  let cur = path.resolve(String(startPath))
  try {
    if (fs.statSync(cur).isFile()) cur = path.dirname(cur)
  } catch {
    if (path.extname(cur)) cur = path.dirname(cur)
  }
  const bound = stopRoot ? path.resolve(String(stopRoot)) : null
  const boundCmp = bound && process.platform === 'win32' ? bound.toLowerCase() : bound

  while (true) {
    for (const pack of listPacks()) {
      const found = findPackManifestsInDir(cur, pack)
      if (found.length > 0) {
        return { dir: cur, manifest: found[0], language: pack.id, pack }
      }
    }
    const curCmp = process.platform === 'win32' ? cur.toLowerCase() : cur
    if (boundCmp && curCmp === boundCmp) break
    const parent = path.dirname(cur)
    if (parent === cur) break
    // Never escape above stopRoot when provided
    if (bound) {
      const rel = path.relative(bound, parent)
      if (rel.startsWith('..') || path.isAbsolute(rel)) break
    }
    cur = parent
  }
  return null
}

module.exports = {
  detectWorkspaceLanguages,
  detectPrimaryLanguage,
  findNearestManifest,
  IGNORE_DIRS,
}
