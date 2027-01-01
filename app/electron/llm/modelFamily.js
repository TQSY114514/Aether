'use strict'
// ───────────────────────────────────────────────────────────────────────────
// Model Family & Second-Opinion Resolver (Electron-free CommonJS).
//
// Powers Amp-style Oracle consultations and Capy-style cross-model-family
// blind verification by reusing Aether's existing Arena ELO leaderboard and
// runner-up model queries.
// ───────────────────────────────────────────────────────────────────────────

const FAMILY_RULES = [
  ['anthropic', /(?:^|[^a-z0-9])claude(?:$|[^a-z0-9])/i],
  ['openai', /(?:^|[^a-z0-9])(?:gpt|o[134]-|codex|chatgpt)(?:$|[^a-z0-9])/i],
  ['google', /(?:^|[^a-z0-9])(?:gemini|palm|bard|gemma)(?:$|[^a-z0-9])/i],
  ['deepseek', /(?:^|[^a-z0-9])deepseek(?:$|[^a-z0-9])/i],
  ['xai', /(?:^|[^a-z0-9])grok(?:$|[^a-z0-9])/i],
  ['qwen', /(?:^|[^a-z0-9])qwen(?:$|[^a-z0-9])/i],
  ['glm', /(?:^|[^a-z0-9])(?:glm|chatglm|zhipu)(?:$|[^a-z0-9])/i],
  ['meta', /(?:^|[^a-z0-9])llama(?:$|[^a-z0-9])/i],
  ['mistral', /(?:^|[^a-z0-9])(?:mistral|mixtral|codestral)(?:$|[^a-z0-9])/i],
]

/**
 * Detect canonical model family from a model name or ID.
 * @param {string} modelName
 * @returns {string}
 */
function detectModelFamily(modelName) {
  const s = String(modelName || '').trim()
  if (!s) return 'unknown'
  for (const [family, re] of FAMILY_RULES) {
    if (re.test(s)) return family
  }
  return 'other'
}

/**
 * Resolve a second-opinion / blind-review model:
 * 1. Explicit `pinnedModel` arg or `db.getSetting('oracle.pinnedModel')`
 * 2. Best ELO-ranked model from a DIFFERENT provider/model family
 * 3. Same-family different model fallback (`degraded: 'same_family'`)
 * 4. `null` with `reason: 'no_alternate_model'`
 *
 * @param {object} opts
 * @param {object} [opts.db]
 * @param {number|string|null} [opts.currentProviderId]
 * @param {number|string|null} [opts.currentModelId]
 * @param {string} [opts.currentModelName]
 * @param {string} [opts.intent='coding']
 * @param {string|null} [opts.pinnedModel]
 * @returns {object|null}
 */
function resolveSecondOpinionModel({
  db = null,
  currentProviderId = null,
  currentModelId = null,
  currentModelName = '',
  intent = 'coding',
  pinnedModel = null,
} = {}) {
  const currentFamily = detectModelFamily(currentModelName || currentModelId)
  const effectivePinned = pinnedModel || (db && typeof db.getSetting === 'function' ? db.getSetting('oracle.pinnedModel') : null)

  // Build candidate pool from DB when available
  let candidates = []
  if (db) {
    if (typeof db.getModelScores === 'function') {
      try {
        const scores = db.getModelScores(intent) || db.getModelScores() || []
        if (Array.isArray(scores)) {
          candidates = scores
            .slice()
            .filter((c) => c && c.enabled !== 0 && c.enabled !== false && c.provider_enabled !== 0 && c.provider_enabled !== false)
            .sort((a, b) => (Number(b.elo ?? b.score ?? 1000) - Number(a.elo ?? a.score ?? 1000)))
        }
      } catch {}
    }
    if (candidates.length === 0 && typeof db.getRunnerUpModel === 'function') {
      try {
        const ru = db.getRunnerUpModel(intent, currentModelId)
        if (ru) candidates = [ru]
      } catch {}
    }
  }

  // 1. Honor pinned model if explicitly configured (check scored candidates and enabled DB models)
  if (effectivePinned && String(effectivePinned).trim()) {
    const pin = String(effectivePinned).trim()
    const matchPin = (c) =>
      c && (String(c.model_id ?? c.id) === pin || String(c.model_name ?? '').toLowerCase() === pin.toLowerCase())
    let match = candidates.find(matchPin)
    if (!match && db && typeof db.getAllModels === 'function') {
      try {
        const all = db.getAllModels() || []
        match = all.find((m) => m && m.enabled !== 0 && matchPin(m)) || null
      } catch {}
    }
    if (match) {
      return {
        providerId: match.provider_id ?? null,
        modelId: match.model_id ?? match.id ?? pin,
        modelName: match.model_name || pin,
        family: detectModelFamily(match.model_name || pin),
        source: 'pinned',
        degraded: null,
      }
    }
    // Pinned model is no longer available among enabled candidates; fall through to alternate selection.
  }

  const isSameCurrent = (c) => {
    const cid = c.model_id ?? c.id
    if (currentModelId != null && cid != null && String(cid) === String(currentModelId)) return true
    if (currentModelName && c.model_name && String(c.model_name).toLowerCase() === String(currentModelName).toLowerCase()) return true
    return false
  }

  const alternates = candidates.filter((c) => c && !isSameCurrent(c))
  if (alternates.length === 0) return null

  const isKnownDistinctFamily = (fam) =>
    currentFamily !== 'unknown' &&
    currentFamily !== 'other' &&
    fam !== 'unknown' &&
    fam !== 'other' &&
    fam !== currentFamily

  // 2. Prefer confirmed different model family (and ideally different provider)
  const crossFamily = alternates.find((c) => {
    const fam = detectModelFamily(c.model_name || c.model_id || c.id)
    const diffProvider = currentProviderId == null || c.provider_id == null || String(c.provider_id) !== String(currentProviderId)
    return isKnownDistinctFamily(fam) && diffProvider
  }) || alternates.find((c) => {
    const fam = detectModelFamily(c.model_name || c.model_id || c.id)
    return isKnownDistinctFamily(fam)
  })

  if (crossFamily) {
    return {
      providerId: crossFamily.provider_id ?? null,
      modelId: crossFamily.model_id ?? crossFamily.id,
      modelName: crossFamily.model_name || String(crossFamily.model_id ?? crossFamily.id),
      family: detectModelFamily(crossFamily.model_name || crossFamily.model_id || crossFamily.id),
      source: 'elo_cross_family',
      degraded: null,
    }
  }

  // 3. Degrade to same-family alternate model
  const fallback = alternates[0]
  return {
    providerId: fallback.provider_id ?? null,
    modelId: fallback.model_id ?? fallback.id,
    modelName: fallback.model_name || String(fallback.model_id ?? fallback.id),
    family: detectModelFamily(fallback.model_name || fallback.model_id || fallback.id),
    source: 'elo_same_family_fallback',
    degraded: 'same_family',
  }
}

module.exports = {
  detectModelFamily,
  resolveSecondOpinionModel,
}
