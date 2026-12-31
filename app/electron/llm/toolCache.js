'use strict'

// ───────────────────────────────────────────────────────────────────────────
// Tool-result cache — idempotent read-only tool calls return cached results
// within a single tool-loop run, avoiding redundant I/O and LLM context bloat.
//
// Security & concurrency invariant:
//   - Use `createToolCache()` per `runToolLoop` invocation so concurrent
//     sessions and subagents NEVER share, leak, or wipe each other's cache.
//   - Hash full canonical args (SHA-256) scoped by workspace `cwd` so long
//     paths/URLs sharing a prefix or identical relative paths in different
//     repositories can never collide.
// ───────────────────────────────────────────────────────────────────────────

const crypto = require('crypto')

const CACHEABLE_TOOLS = new Set([
  'read_file', 'list_dir', 'glob_find', 'glob_files', 'grep_search',
  'git_status', 'git_diff', 'git_log',
  'web_fetch', 'web_search',
])

const MAX_CACHE_ENTRIES = 50

function canonicalSerialize(value) {
  if (value === null || value === undefined) return String(value)
  if (typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalSerialize).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalSerialize(value[k])}`).join(',')}}`
}

function cacheKey(toolName, args, scope = '') {
  if (!CACHEABLE_TOOLS.has(toolName)) return null
  const scopeStr = scope ? String(scope) : ''
  const rawArgs = canonicalSerialize(args)
  const digest = crypto.createHash('sha256').update(scopeStr).update('\0').update(toolName).update('\0').update(rawArgs).digest('hex')
  return `${toolName}:${digest}`
}

function createToolCache(maxEntries = MAX_CACHE_ENTRIES) {
  const entries = new Map()
  let hits = 0
  let misses = 0

  function clear() {
    entries.clear()
    hits = 0
    misses = 0
  }

  function isEnabled() {
    return entries.size >= 0
  }

  function get(toolName, args, scope = '') {
    const key = cacheKey(toolName, args, scope)
    if (!key) return { hit: false }
    const entry = entries.get(key)
    if (entry) {
      hits++
      return { hit: true, result: entry.result }
    }
    misses++
    return { hit: false }
  }

  function set(toolName, args, result, scope = '') {
    const key = cacheKey(toolName, args, scope)
    if (!key) return
    if (entries.size >= maxEntries && !entries.has(key)) {
      const firstKey = entries.keys().next().value
      if (firstKey !== undefined) entries.delete(firstKey)
    }
    entries.set(key, { result, ts: Date.now() })
  }

  function stats() {
    return {
      entries: entries.size,
      hits,
      misses,
      hitRate: hits + misses > 0 ? `${((hits / (hits + misses)) * 100).toFixed(1)}%` : '0%',
    }
  }

  return { clear, get, set, isEnabled, stats, CACHEABLE_TOOLS }
}

// Legacy module-level default cache (kept for backwards compat with direct callers/tests)
const defaultCache = createToolCache()

module.exports = {
  createToolCache,
  clear: defaultCache.clear,
  get: defaultCache.get,
  set: defaultCache.set,
  isEnabled: defaultCache.isEnabled,
  stats: defaultCache.stats,
  CACHEABLE_TOOLS,
}
