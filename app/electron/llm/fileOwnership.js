'use strict'
// ─────────────────────────────────────────────────────────────────────────────
// app/electron/llm/fileOwnership.js
//
// Lightweight in-memory file/directory ownership lease registry for parallel
// subagents within the same root session. Prevents two concurrent writers from
// silently clobbering the same file or module subtree.
//
// Pure CommonJS, zero Electron dependency.
// ─────────────────────────────────────────────────────────────────────────────

const path = require('path')

// Map<rootSessionId, Map<normPattern, { holderId: string, pattern: string, acquiredAt: number }>>
const _leasesByRoot = new Map()

function normalizeTarget(rawPath, workspaceRoot = null) {
  if (!rawPath || typeof rawPath !== 'string') return ''
  let target = rawPath.trim()
  if (!target) return ''
  if (workspaceRoot && path.isAbsolute(target)) {
    const rel = path.relative(path.resolve(workspaceRoot), path.resolve(target))
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      target = rel
    }
  }
  let normalized = target
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
  normalized = path.posix.normalize(normalized)
    .replace(/^\.\//, '')
    .replace(/\/$/, '')
  if (normalized === '.') normalized = ''
  return (process.platform === 'win32' || process.platform === 'darwin') ? normalized.toLowerCase() : normalized
}

function patternsOverlap(a, b) {
  if (!a || !b) return false
  if (a === b) return true
  return a.startsWith(`${b}/`) || b.startsWith(`${a}/`)
}

function pathMatchesPattern(filePath, pattern) {
  if (!filePath || !pattern) return false
  return filePath === pattern || filePath.startsWith(`${pattern}/`)
}

function getRootMap(rootSessionId, create = false) {
  const key = String(rootSessionId ?? '')
  if (!key) return null
  if (!_leasesByRoot.has(key) && create) _leasesByRoot.set(key, new Map())
  return _leasesByRoot.get(key) || null
}

/**
 * Attempt to acquire exclusive write leases for `paths` on behalf of `holderId`.
 * Atomic: if any path conflicts with another live holder, nothing is claimed.
 */
function claimLeases({ rootSessionId, holderId, paths = [], workspaceRoot = null }) {
  const list = (Array.isArray(paths) ? paths : [paths])
    .map((p) => normalizeTarget(p, workspaceRoot))
    .filter(Boolean)
  if (list.length === 0) return { ok: true, claimed: [] }
  if (!rootSessionId || !holderId) return { ok: false, error: 'missing_scope', conflicts: [] }

  const map = getRootMap(rootSessionId, true)
  const holder = String(holderId)
  const conflicts = []

  for (const norm of list) {
    for (const entry of map.values()) {
      if (entry.holderId !== holder && patternsOverlap(norm, entry.pattern)) {
        conflicts.push({ path: norm, heldBy: entry.holderId, heldPattern: entry.pattern })
      }
    }
  }

  if (conflicts.length > 0) {
    return { ok: false, error: 'lease_conflict', conflicts }
  }

  const now = Date.now()
  for (const norm of list) {
    map.set(norm, { holderId: holder, pattern: norm, acquiredAt: now })
  }
  return { ok: true, claimed: list }
}

/**
 * Check whether `holderId` is permitted to write `targetPath` under active leases.
 * - If no leases exist for `rootSessionId`, always allows (zero friction opt-in).
 * - If another agent holds an overlapping lease, blocks with `heldBy`.
 * - If `holderId` holds its own lease(s), writes outside them are blocked only
 *   when `strictOwnScope` is true.
 */
function checkWriteLease({ rootSessionId, holderId, targetPath, workspaceRoot = null, strictOwnScope = false }) {
  const map = getRootMap(rootSessionId, false)
  if (!map || map.size === 0) return { allowed: true }

  const norm = normalizeTarget(targetPath, workspaceRoot)
  if (!norm) return { allowed: true }

  const holder = String(holderId || 'root')
  let holderHasLease = false
  let matchedOwnLease = false

  for (const entry of map.values()) {
    if (entry.holderId === holder) {
      holderHasLease = true
      if (pathMatchesPattern(norm, entry.pattern)) matchedOwnLease = true
    } else if (pathMatchesPattern(norm, entry.pattern) || patternsOverlap(norm, entry.pattern)) {
      return {
        allowed: false,
        reason: 'file_leased_by_other_agent',
        heldBy: entry.holderId,
        heldPattern: entry.pattern,
        path: norm,
      }
    }
  }

  if (strictOwnScope && holderHasLease && !matchedOwnLease) {
    return {
      allowed: false,
      reason: 'outside_owned_lease_scope',
      path: norm,
    }
  }

  return { allowed: true }
}

function releaseAgentLeases({ rootSessionId, holderId }) {
  const map = getRootMap(rootSessionId, false)
  if (!map || !holderId) return 0
  const holder = String(holderId)
  let released = 0
  for (const [k, entry] of map.entries()) {
    if (entry.holderId === holder) {
      map.delete(k)
      released += 1
    }
  }
  if (map.size === 0) _leasesByRoot.delete(String(rootSessionId))
  return released
}

function listLeases(rootSessionId) {
  const map = getRootMap(rootSessionId, false)
  if (!map) return []
  return Array.from(map.values()).map((e) => ({ ...e }))
}

function clearRootLeases(rootSessionId) {
  const map = getRootMap(rootSessionId, false)
  if (!map) return 0
  const count = map.size
  _leasesByRoot.delete(String(rootSessionId))
  return count
}

module.exports = {
  normalizeTarget,
  patternsOverlap,
  claimLeases,
  checkWriteLease,
  releaseAgentLeases,
  listLeases,
  clearRootLeases,
}
