'use strict'
// ───────────────────────────────────────────────────────────────────────────
// Evolution Loop Ranker & Premature-Stop Watchdog (Electron-free CommonJS).
//
// Combines Alma v0.4.3210 ("better AND simpler wins"), Capy ("blind second
// model verification + hard spend cap"), and Droid ("validator gate").
// ───────────────────────────────────────────────────────────────────────────

const DEFAULT_MAX_PREMATURE_STOP_RETRIES = 2
const DEFAULT_EVOLUTION_SPEND_CAP_USD = 1.0

function _sanitizeNumber(v, fallback = 0) {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

/**
 * Validate launch options for a parallel/evolution run.
 * Requires explicit user confirmation (`confirmed === true`) and positive spend cap.
 */
function validateEvolutionLaunchConfig({ spendCapUsd = DEFAULT_EVOLUTION_SPEND_CAP_USD, allowedModels = [], confirmed = false } = {}) {
  if (confirmed !== true) {
    return { ok: false, error: 'confirmation_required' }
  }
  const cap = Number(spendCapUsd)
  if (!Number.isFinite(cap) || cap <= 0) {
    return { ok: false, error: 'invalid_spend_cap' }
  }
  const models = Array.isArray(allowedModels)
    ? allowedModels.map((m) => String(m || '').trim()).filter(Boolean)
    : []
  return { ok: true, spendCapUsd: cap, allowedModels: models }
}

/**
 * Compute simplicity penalty (lower is simpler).
 */
function computeSimplicityPenalty(candidate = {}) {
  const added = Math.max(0, _sanitizeNumber(candidate.addedLines, 0))
  const deleted = Math.max(0, _sanitizeNumber(candidate.deletedLines, 0))
  const files = Math.max(0, _sanitizeNumber(candidate.changedFiles, 0))
  return added + deleted + files * 10
}

/**
 * Dual-judge ranking order:
 * 1. Host `verifyPassed` (true beats false)
 * 2. Independent cross-family blind review not blocked (`!blindReviewBlocked`)
 * 3. Simplicity penalty (`addedLines + deletedLines + changedFiles * 10`, lower wins)
 * 4. `costUsd` (lower wins)
 * 5. `latencyMs` (lower wins)
 */
function rankEvolutionCandidates(candidates = []) {
  const list = Array.isArray(candidates) ? candidates.filter((c) => c && typeof c === 'object') : []
  return list
    .map((c) => {
      const hasKnownCost = c.costKnown !== false && c.costUsd != null && Number.isFinite(Number(c.costUsd))
      return {
        ...c,
        verifyPassed: c.verifyPassed === true,
        blindReviewBlocked: c.blindReviewBlocked === true,
        simplicityPenalty: computeSimplicityPenalty(c),
        costUsd: hasKnownCost ? Math.max(0, Number(c.costUsd)) : null,
        latencyMs: Math.max(0, _sanitizeNumber(c.latencyMs, 0)),
      }
    })
    .sort((a, b) => {
      if (a.verifyPassed !== b.verifyPassed) return a.verifyPassed ? -1 : 1
      if (a.blindReviewBlocked !== b.blindReviewBlocked) return a.blindReviewBlocked ? 1 : -1
      if (a.simplicityPenalty !== b.simplicityPenalty) return a.simplicityPenalty - b.simplicityPenalty
      const ac = a.costUsd == null ? Infinity : a.costUsd
      const bc = b.costUsd == null ? Infinity : b.costUsd
      if (ac !== bc) return ac - bc
      return a.latencyMs - b.latencyMs
    })
}

/**
 * Select winner only when the top candidate passed host verification AND was not
 * blocked by blind cross-family review. All candidates (incl. losers) are kept
 * for shadow-repo ref archiving (`refs/aether/arena/<runId>/<candidateId>`).
 */
function selectEvolutionWinner(candidates = []) {
  const ranked = rankEvolutionCandidates(candidates)
  const top = ranked[0] || null
  const eligible = Boolean(top && top.verifyPassed && !top.blindReviewBlocked)
  return {
    winner: eligible ? top : null,
    ranked,
    rejectedCount: eligible ? Math.max(0, ranked.length - 1) : ranked.length,
  }
}

/**
 * Premature-stop watchdog: intercept final assistant stop when acceptance criteria
 * exist and verification has not yet run or failed, capped at `maxRetries` (default 2).
 */
function shouldInterceptPrematureStop({
  acceptanceCriteria = '',
  hasRunVerify = false,
  verifyPassed = false,
  retryCount = 0,
  maxRetries = DEFAULT_MAX_PREMATURE_STOP_RETRIES,
} = {}) {
  const count = Math.max(0, Math.floor(_sanitizeNumber(retryCount, 0)))
  const hasCriteria = Boolean(String(acceptanceCriteria || '').trim())
  if (!hasCriteria) return { intercept: false, reason: null, nextRetryCount: count }
  if (verifyPassed) return { intercept: false, reason: null, nextRetryCount: count }
  const cap = Math.max(0, Math.floor(_sanitizeNumber(maxRetries, DEFAULT_MAX_PREMATURE_STOP_RETRIES)))
  if (count >= cap) {
    return { intercept: false, reason: 'watchdog_retries_exhausted', nextRetryCount: count }
  }
  return {
    intercept: true,
    reason: hasRunVerify ? 'verification_failed' : 'verification_not_run',
    nextRetryCount: count + 1,
  }
}

module.exports = {
  DEFAULT_MAX_PREMATURE_STOP_RETRIES,
  DEFAULT_EVOLUTION_SPEND_CAP_USD,
  validateEvolutionLaunchConfig,
  computeSimplicityPenalty,
  rankEvolutionCandidates,
  selectEvolutionWinner,
  shouldInterceptPrematureStop,
}
