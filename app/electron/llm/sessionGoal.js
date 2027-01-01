'use strict'

const { shouldInterceptPrematureStop } = require('./evolutionRanker')

const DEFAULT_MAX_RETRIES = 2
const GOAL_KEY_PREFIX = 'session_goal.'

function _goalKey(sessionId) {
  const sid = Number(sessionId)
  if (!Number.isInteger(sid) || sid <= 0) return null
  return `${GOAL_KEY_PREFIX}${sid}`
}

function getSessionGoal(db, sessionId) {
  const key = _goalKey(sessionId)
  if (!key || !db || typeof db.getSetting !== 'function') return null
  try {
    const raw = db.getSetting(key)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const status = parsed.status === 'active' || parsed.status === 'paused' || parsed.status === 'cleared'
      ? parsed.status
      : 'cleared'
    return {
      objective: typeof parsed.objective === 'string' ? parsed.objective : '',
      status,
      retryCount: Math.max(0, Math.floor(Number(parsed.retryCount) || 0)),
      maxRetries: Math.max(0, Math.floor(Number(parsed.maxRetries ?? DEFAULT_MAX_RETRIES))),
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    }
  } catch {
    return null
  }
}

function _saveSessionGoal(db, sessionId, goal) {
  const key = _goalKey(sessionId)
  if (!key || !db || typeof db.setSetting !== 'function') return null
  const normalized = {
    objective: String(goal?.objective || '').trim().slice(0, 1000),
    status: goal?.status === 'active' || goal?.status === 'paused' ? goal.status : 'cleared',
    retryCount: Math.max(0, Math.floor(Number(goal?.retryCount) || 0)),
    maxRetries: Math.max(0, Math.min(5, Math.floor(Number(goal?.maxRetries ?? DEFAULT_MAX_RETRIES)))),
    updatedAt: new Date().toISOString(),
  }
  try {
    db.setSetting(key, JSON.stringify(normalized))
    return normalized
  } catch {
    return null
  }
}

function setSessionGoal(db, sessionId, objective, maxRetries = DEFAULT_MAX_RETRIES) {
  const trimmed = String(objective || '').trim()
  if (!trimmed) return { ok: false, error: 'objective is required' }
  const goal = _saveSessionGoal(db, sessionId, {
    objective: trimmed,
    status: 'active',
    retryCount: 0,
    maxRetries,
  })
  if (!goal) return { ok: false, error: 'failed to save session goal' }
  return { ok: true, goal }
}

function pauseSessionGoal(db, sessionId) {
  const cur = getSessionGoal(db, sessionId)
  if (!cur || cur.status === 'cleared') return { ok: true, goal: cur }
  const goal = _saveSessionGoal(db, sessionId, { ...cur, status: 'paused' })
  return { ok: true, goal }
}

function resumeSessionGoal(db, sessionId) {
  const cur = getSessionGoal(db, sessionId)
  if (!cur || !cur.objective) return { ok: false, error: 'no goal to resume' }
  const goal = _saveSessionGoal(db, sessionId, { ...cur, status: 'active' })
  return { ok: true, goal }
}

function clearSessionGoal(db, sessionId) {
  const key = _goalKey(sessionId)
  if (!key || !db || typeof db.setSetting !== 'function') return { ok: false, error: 'invalid session or db' }
  const goal = _saveSessionGoal(db, sessionId, {
    objective: '',
    status: 'cleared',
    retryCount: 0,
    maxRetries: DEFAULT_MAX_RETRIES,
  })
  return { ok: true, goal }
}

function deleteSessionGoal(db, sessionId) {
  const key = _goalKey(sessionId)
  if (!key || !db) return
  try {
    if (typeof db.prepare === 'function') {
      db.prepare('DELETE FROM settings WHERE key = ?').run(key)
    } else if (typeof db.setSetting === 'function') {
      db.setSetting(key, '')
    }
  } catch {}
}

/**
 * Evaluate whether an active session goal should trigger the premature-stop
 * watchdog (`evolutionRanker.shouldInterceptPrematureStop`). Persists the
 * incremented `retryCount` only when interception fires.
 */
function evaluateGoalWatchdog(db, sessionId, { hasRunVerify = false, verifyPassed = false } = {}) {
  const cur = getSessionGoal(db, sessionId)
  if (!cur || cur.status !== 'active' || !cur.objective) {
    return { intercept: false, reason: null, goal: cur }
  }
  const decision = shouldInterceptPrematureStop({
    acceptanceCriteria: cur.objective,
    hasRunVerify,
    verifyPassed,
    retryCount: cur.retryCount,
    maxRetries: cur.maxRetries,
  })
  if (decision.intercept) {
    const nextGoal = _saveSessionGoal(db, sessionId, { ...cur, retryCount: decision.nextRetryCount })
    return { intercept: true, reason: decision.reason, goal: nextGoal }
  }
  return { intercept: false, reason: decision.reason, goal: cur }
}

module.exports = {
  DEFAULT_MAX_RETRIES,
  GOAL_KEY_PREFIX,
  getSessionGoal,
  setSessionGoal,
  pauseSessionGoal,
  resumeSessionGoal,
  clearSessionGoal,
  deleteSessionGoal,
  evaluateGoalWatchdog,
}
