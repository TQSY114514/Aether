// ───────────────────────────────────────────────────────────────────────────
// File Scanner — asynchronously walks a workspace tree and collects metadata.
// Uses bounded concurrency for stat/readdir, early maxFiles stop, and a short
// TTL cache so repeated scans in a turn (repoMap, indexer, scheduler) stay fast.
// ───────────────────────────────────────────────────────────────────────────

const fs = require('fs')
const os = require('os')
const path = require('path')

const DEFAULT_IGNORE = [
  'node_modules', '.git', 'dist', 'build', '__pycache__',
  '.next', 'coverage', '.venv', 'venv', 'vendor',
]
const MAX_FILES = 20000
const MAX_FILE_BYTES = 512 * 1024 // skip files > 512KB (binary/large assets)
const DEFAULT_CACHE_TTL_MS = 8000
const STAT_BATCH_SIZE = 32
const DIR_CONCURRENCY = 8
const MAX_SCAN_DEPTH = 20
const MAX_CACHE_ENTRIES = 24
const MAX_DIR_MTIME_CHECKS = 128

function isGuardedRootDir(rootDir) {
  if (!rootDir) return true
  const resolved = path.resolve(String(rootDir))
  const norm = process.platform === 'win32' ? resolved.toLowerCase() : resolved
  const parsedRoot = path.parse(resolved).root
  const normRoot = process.platform === 'win32' ? parsedRoot.toLowerCase() : parsedRoot
  if (norm === normRoot) return true
  try {
    const home = path.resolve(os.homedir())
    const normHome = process.platform === 'win32' ? home.toLowerCase() : home
    if (norm === normHome) return true
  } catch {}
  try {
    const { isDangerousRoot, isSystemCriticalDir } = require('../tools/sandbox')
    if (isDangerousRoot(resolved) || isSystemCriticalDir(resolved)) return true
  } catch {}
  return false
}

const _scanCache = new Map()
const _inFlightScans = new Map()

function _makeCacheKey(rootDir, maxFiles, ignoreList) {
  const resolved = path.resolve(String(rootDir || ''))
  const normRoot = process.platform === 'win32' ? resolved.toLowerCase() : resolved
  return `${normRoot}::${maxFiles}::${ignoreList.slice().sort().join(',')}`
}

function clearScanCache() {
  _scanCache.clear()
}

function invalidateScanCache(rootDir) {
  if (!rootDir) return
  const resolved = path.resolve(String(rootDir))
  const prefix = (process.platform === 'win32' ? resolved.toLowerCase() : resolved) + '::'
  for (const key of _scanCache.keys()) {
    if (key.startsWith(prefix)) _scanCache.delete(key)
  }
}

async function _areDirMtimesUnchanged(dirMtimes) {
  if (!Array.isArray(dirMtimes) || dirMtimes.length === 0) return false
  for (let i = 0; i < dirMtimes.length; i += STAT_BATCH_SIZE) {
    const batch = dirMtimes.slice(i, i + STAT_BATCH_SIZE)
    const checks = await Promise.all(batch.map(async ([dirPath, prevMtime]) => {
      try {
        const st = await fs.promises.stat(dirPath)
        return st.mtimeMs === prevMtime
      } catch {
        return false
      }
    }))
    if (checks.some(ok => !ok)) return false
  }
  return true
}

/**
 * Scan a workspace directory.
 * @param {string} rootDir - Absolute path to the workspace root.
 * @param {{ ignore?: string[], maxFiles?: number, cacheTtlMs?: number, noCache?: boolean }} [options]
 * @returns {Promise<{ relPath: string, absPath: string, size: number, ext: string, modified: number }[]>}
 */
async function scanWorkspace(rootDir, options = {}) {
  if (!options.allowRoot && isGuardedRootDir(rootDir)) return []
  const ignoreList = options.ignore || DEFAULT_IGNORE
  const ignore = new Set(ignoreList)
  const maxFiles = options.maxFiles || MAX_FILES
  const maxDepth = Number.isFinite(options.maxDepth) ? options.maxDepth : MAX_SCAN_DEPTH
  const ttlMs = options.noCache ? 0 : (Number.isFinite(options.cacheTtlMs) ? options.cacheTtlMs : DEFAULT_CACHE_TTL_MS)
  const cacheKey = _makeCacheKey(rootDir, maxFiles, ignoreList)

  if (ttlMs > 0) {
    const hit = _scanCache.get(cacheKey)
    if (hit && Date.now() < hit.expiresAt) {
      if (await _areDirMtimesUnchanged(hit.dirMtimes)) {
        return hit.results.slice()
      }
      _scanCache.delete(cacheKey)
    }
    const inflight = _inFlightScans.get(cacheKey)
    if (inflight) {
      const shared = await inflight
      return shared.slice()
    }
  }

  const shouldSkip = (name, isDir) => {
    const base = path.basename(name)
    if (ignore.has(base)) return true
    if (!isDir && name.startsWith('.')) return true
    return false
  }

  const runScan = async () => {
    const results = []
    const dirMtimes = []
    const dirQueue = [{ dir: rootDir, depth: 0 }]
    let activeWorkers = 0

    const processDir = async (dir, depth) => {
      if (results.length >= maxFiles || depth > maxDepth) return
      let entries
      try {
        if (dirMtimes.length < MAX_DIR_MTIME_CHECKS) {
          const dirStat = await fs.promises.stat(dir)
          dirMtimes.push([dir, dirStat.mtimeMs])
        }
        entries = await fs.promises.readdir(dir, { withFileTypes: true })
      } catch { return }

      const fileEntries = []
      const subDirs = []
      for (const ent of entries) {
        if (shouldSkip(ent.name, ent.isDirectory())) continue
        if (ent.isDirectory()) subDirs.push(path.join(dir, ent.name))
        else if (ent.isFile()) fileEntries.push(ent)
      }

      // Bounded parallel stat batches with early LIMIT exit.
      for (let i = 0; i < fileEntries.length && results.length < maxFiles; i += STAT_BATCH_SIZE) {
        const batch = fileEntries.slice(i, i + STAT_BATCH_SIZE)
        const stats = await Promise.all(batch.map(async (ent) => {
          const full = path.join(dir, ent.name)
          try {
            const st = await fs.promises.stat(full)
            return { ent, full, st }
          } catch {
            return null
          }
        }))
        for (const item of stats) {
          if (!item) continue
          if (results.length >= maxFiles) break
          if (item.st.size > MAX_FILE_BYTES) continue
          results.push({
            relPath: path.relative(rootDir, item.full),
            absPath: item.full,
            size: item.st.size,
            ext: path.extname(item.ent.name).toLowerCase(),
            modified: item.st.mtimeMs,
          })
        }
      }

      if (results.length < maxFiles && depth < maxDepth) {
        for (const sub of subDirs) {
          dirQueue.push({ dir: sub, depth: depth + 1 })
        }
      }
    }

    // Shared bounded-concurrency dispatcher across the entire walk so subdirectories
    // fan out up to DIR_CONCURRENCY without recursive multiplication or premature exit.
    await new Promise((resolveAll) => {
      const pump = () => {
        if (results.length >= maxFiles) {
          dirQueue.length = 0
        }
        while (activeWorkers < DIR_CONCURRENCY && dirQueue.length > 0 && results.length < maxFiles) {
          const next = dirQueue.shift()
          if (!next) break
          activeWorkers++
          processDir(next.dir, next.depth)
            .catch(() => {})
            .finally(() => {
              activeWorkers--
              pump()
            })
        }
        if (activeWorkers === 0 && (dirQueue.length === 0 || results.length >= maxFiles)) {
          resolveAll()
        }
      }
      pump()
    })

    if (ttlMs > 0) {
      if (_scanCache.size >= MAX_CACHE_ENTRIES) {
        const oldest = _scanCache.keys().next().value
        if (oldest !== undefined) _scanCache.delete(oldest)
      }
      _scanCache.set(cacheKey, { expiresAt: Date.now() + ttlMs, results, dirMtimes })
    }
    return results
  }

  const p = runScan()
  if (ttlMs > 0) _inFlightScans.set(cacheKey, p)
  try {
    const res = await p
    return res.slice()
  } finally {
    if (ttlMs > 0) _inFlightScans.delete(cacheKey)
  }
}

module.exports = {
  scanWorkspace,
  clearScanCache,
  invalidateScanCache,
  isGuardedRootDir,
  MAX_FILES,
  DEFAULT_IGNORE,
  DEFAULT_CACHE_TTL_MS,
}