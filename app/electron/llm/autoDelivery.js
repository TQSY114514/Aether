'use strict'

const DELIVERY_KEY_PREFIX = 'auto_delivery.'

function _deliveryKey(sessionId) {
  const sid = Number(sessionId)
  if (!Number.isInteger(sid) || sid <= 0) return null
  return `${DELIVERY_KEY_PREFIX}${sid}`
}

function getSessionAutoDeliveryConfig(db, sessionId) {
  const key = _deliveryKey(sessionId)
  if (!key || !db || typeof db.getSetting !== 'function') {
    return { enabled: false, allowAutoMerge: false, prNumber: null, pendingAction: null }
  }
  try {
    const raw = db.getSetting(key)
    if (!raw) return { enabled: false, allowAutoMerge: false, prNumber: null, pendingAction: null }
    const parsed = JSON.parse(raw)
    return {
      enabled: Boolean(parsed?.enabled),
      allowAutoMerge: Boolean(parsed?.allowAutoMerge),
      prNumber: parsed?.prNumber != null ? Number(parsed.prNumber) : null,
      pendingAction: parsed?.pendingAction && typeof parsed.pendingAction === 'object' ? parsed.pendingAction : null,
    }
  } catch {
    return { enabled: false, allowAutoMerge: false, prNumber: null, pendingAction: null }
  }
}

async function setSessionAutoDeliveryConfig(db, sessionId, patch = {}) {
  const key = _deliveryKey(sessionId)
  if (!key || !db || typeof db.setSetting !== 'function') return { ok: false, error: 'invalid session or db' }
  const cur = getSessionAutoDeliveryConfig(db, sessionId)
  const next = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled,
    allowAutoMerge: patch.allowAutoMerge !== undefined ? Boolean(patch.allowAutoMerge) : cur.allowAutoMerge,
    prNumber: patch.prNumber !== undefined ? (patch.prNumber != null ? Number(patch.prNumber) : null) : cur.prNumber,
    pendingAction: patch.pendingAction !== undefined ? patch.pendingAction : cur.pendingAction,
  }
  try {
    await db.setSetting(key, JSON.stringify(next))
    return { ok: true, config: next }
  } catch (e) {
    return { ok: false, error: String(e?.message || e) }
  }
}

/**
 * Pure state machine evaluating at most one next Auto Delivery instruction for
 * an idle session (inspired by LodyAI/Lody specs/session-auto-delivery.md).
 */
function evaluateAutoDeliveryStep({ enabled = false, allowAutoMerge = false, sessionBusy = false, pr = null } = {}) {
  if (!enabled) return { action: 'none', dropStale: true, reason: 'disabled', prompt: null }
  if (!pr || typeof pr !== 'object') return { action: 'none', dropStale: false, reason: 'no_pr', prompt: null }
  const state = String(pr.state || '').toUpperCase()
  if (state !== 'OPEN') {
    return { action: 'none', dropStale: true, reason: state === 'MERGED' ? 'pr_merged' : 'pr_closed', prompt: null }
  }
  if (sessionBusy) return { action: 'none', dropStale: false, reason: 'session_busy', prompt: null }

  const num = pr.number != null ? `#${pr.number}` : 'PR'
  const ci = String(pr.ciStatus || '').toLowerCase()
  const mergeable = String(pr.mergeable || '').toUpperCase()

  if (ci === 'failure' || ci === 'failed' || ci === 'error') {
    return {
      action: 'fix_ci',
      dropStale: false,
      reason: 'ci_failed',
      prompt: `CI checks failed on ${num}. Inspect the failing checks, fix the root cause, re-verify locally, and push an update.`,
    }
  }
  if (mergeable === 'CONFLICTING') {
    return {
      action: 'resolve_conflict',
      dropStale: false,
      reason: 'merge_conflict',
      prompt: `PR ${num} has merge conflicts. Rebase or merge the base branch, resolve conflicts cleanly, verify tests, and push.`,
    }
  }
  if (pr.isDraft && (ci === 'success' || ci === 'passing')) {
    return {
      action: 'mark_ready',
      dropStale: false,
      reason: 'draft_ci_green',
      prompt: `Draft PR ${num} has green CI. Consider marking it ready for review (gh pr ready ${pr.number}).`,
    }
  }
  if (pr.isDraft === false && (ci === 'success' || ci === 'passing') && mergeable === 'MERGEABLE' && allowAutoMerge) {
    return {
      action: 'suggest_merge',
      dropStale: false,
      reason: 'ready_to_merge',
      prompt: `PR ${num} is open, non-draft, green, and conflict-free. Confirm review comments are resolved before merging.`,
    }
  }
  return { action: 'none', dropStale: false, reason: 'waiting', prompt: null }
}

function reconcilePendingDelivery(pending, pr) {
  if (!pending) return null
  if (!pr || typeof pr !== 'object') return pending
  if (String(pr.state || '').toUpperCase() !== 'OPEN') return null
  if (pending.prNumber != null && pr.number != null && Number(pending.prNumber) !== Number(pr.number)) return null
  const ci = String(pr.ciStatus || '').toLowerCase()
  if (pending.action === 'fix_ci' && (ci === 'success' || ci === 'passing')) return null
  if (pending.action === 'resolve_conflict' && String(pr.mergeable || '').toUpperCase() === 'MERGEABLE') return null
  if (pending.action === 'mark_ready' && !pr.isDraft) return null
  return pending
}

module.exports = {
  DELIVERY_KEY_PREFIX,
  getSessionAutoDeliveryConfig,
  setSessionAutoDeliveryConfig,
  evaluateAutoDeliveryStep,
  reconcilePendingDelivery,
}
