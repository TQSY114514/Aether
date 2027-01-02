'use strict'

// ───────────────────────────────────────────────────────────────────────────
// Refused-parameter fallback helper (inspired by Alma PM-889).
//
// Some OpenAI/Anthropic-compatible proxies, Ollama models, and vendor gateways
// reject reasoning/thinking fields (e.g. `reasoning_effort`, `thinking`,
// `enable_thinking`, `output_config`) with HTTP 400/422. Instead of failing
// the whole turn, detect the refused key(s) present in the request body,
// strip only those keys, and retry the request once.
//
// Electron-Free Boundary: Plain CommonJS module. Zero 'electron' imports.
// ───────────────────────────────────────────────────────────────────────────

const REFUSABLE_REASONING_KEYS = Object.freeze([
  'reasoning_effort',
  'thinking',
  'thinking_config',
  'enable_thinking',
  'thinking_budget',
  'reasoning',
  'output_config',
])

const RE_REFUSAL_HINT = /unknown\s+(?:parameter|field|argument|key|property)|unrecognized\s+(?:parameter|field|argument|request)|extra\s+inputs?\s+(?:are\s+)?not\s+permitted|not\s+supported|unsupported|does\s+not\s+support|invalid\s+(?:parameter|field|value|argument)|cannot\s+be\s+set|unexpected\s+(?:parameter|field|keyword)/i

/**
 * Inspect an HTTP 400/422 error payload and return reasoning keys that are both
 * present in `body` and explicitly mentioned as rejected by the provider.
 *
 * @param {number} status
 * @param {string} errorText
 * @param {object} body
 * @returns {string[]}
 */
function detectRefusedReasoningKeys(status, errorText, body) {
  if (status !== 400 && status !== 422) return []
  if (!body || typeof body !== 'object') return []
  const msg = String(errorText || '')
  if (!msg || !RE_REFUSAL_HINT.test(msg)) return []

  const refused = []
  for (const key of REFUSABLE_REASONING_KEYS) {
    if (!(key in body) || body[key] === undefined) continue
    const keyRe = new RegExp(`(?:^|[^a-zA-Z0-9_])${key}(?:[^a-zA-Z0-9_]|$)`, 'i')
    if (keyRe.test(msg)) {
      refused.push(key)
    }
  }
  return refused
}

/**
 * Return a shallow copy of `body` with the listed keys removed.
 * If `thinking` is removed, leaves other unrelated fields untouched.
 *
 * @param {object} body
 * @param {string[]} keys
 * @returns {object}
 */
function stripKeys(body, keys) {
  const next = { ...body }
  for (const k of keys) delete next[k]
  return next
}

/**
 * Execute a JSON POST `fetch` and, if the provider rejects reasoning/thinking
 * parameters with HTTP 400/422, strip only those refused keys and retry once.
 * Returns `{ res, strippedKeys, retried }`. If no retry occurred, `res` is the
 * original Response untouched so the caller can read its error body normally.
 *
 * @param {string} url
 * @param {object} init      Fetch init options (headers, signal, method, etc.).
 * @param {object} body      JSON-serializable request body.
 * @param {{ fetchFn?: Function }} [opts]
 * @returns {Promise<{ res: Response, strippedKeys: string[], retried: boolean }>}
 */
async function fetchWithRefusedParamsFallback(url, init, body, opts = {}) {
  const doFetch = typeof opts.fetchFn === 'function' ? opts.fetchFn : fetch
  const res = await doFetch(url, {
    ...init,
    body: JSON.stringify(body),
  })
  if (res.ok || (res.status !== 400 && res.status !== 422)) {
    return { res, strippedKeys: [], retried: false }
  }

  let errText = ''
  try {
    const cloned = typeof res.clone === 'function' ? res.clone() : null
    if (cloned) errText = await cloned.text()
  } catch {
    return { res, strippedKeys: [], retried: false }
  }

  const refused = detectRefusedReasoningKeys(res.status, errText, body)
  if (refused.length === 0) {
    return { res, strippedKeys: [], retried: false }
  }

  // Drain original body best-effort before retrying.
  try { await res.text() } catch {}
  const patchedBody = stripKeys(body, refused)
  const retryRes = await doFetch(url, {
    ...init,
    body: JSON.stringify(patchedBody),
  })
  return { res: retryRes, strippedKeys: refused, retried: true }
}

module.exports = {
  REFUSABLE_REASONING_KEYS,
  detectRefusedReasoningKeys,
  stripKeys,
  fetchWithRefusedParamsFallback,
}
