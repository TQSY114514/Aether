'use strict'

// In-memory cache of REAL upstream rate-limit headers per provider.
// Never estimates or fabricates quota data: if upstream returns no rate-limit
// headers, `getProviderQuota()` returns null. Errors preserve the last snapshot.
const _quotaCache = new Map() // providerId (number) -> { providerId, updatedAt, windows: Array<{ name, remaining, limit, resetAt }> }

function _readHeader(headers, name) {
  if (!headers) return null
  try {
    if (typeof headers.get === 'function') return headers.get(name)
    const lower = name.toLowerCase()
    for (const k of Object.keys(headers)) {
      if (k.toLowerCase() === lower) return headers[k]
    }
  } catch {}
  return null
}

function _parseNum(raw) {
  if (raw == null || raw === '') return null
  const n = Number(String(raw).trim())
  return Number.isFinite(n) && n >= 0 ? n : null
}

function _parseReset(raw) {
  if (raw == null || raw === '') return null
  const s = String(raw).trim()
  return s ? s.slice(0, 64) : null
}

function parseRateLimitHeaders(headers) {
  if (!headers) return []
  const specs = [
    { name: 'requests',      rem: 'x-ratelimit-remaining-requests',             lim: 'x-ratelimit-limit-requests',             rst: 'x-ratelimit-reset-requests' },
    { name: 'tokens',        rem: 'x-ratelimit-remaining-tokens',               lim: 'x-ratelimit-limit-tokens',               rst: 'x-ratelimit-reset-tokens' },
    { name: 'requests',      rem: 'anthropic-ratelimit-requests-remaining',     lim: 'anthropic-ratelimit-requests-limit',     rst: 'anthropic-ratelimit-requests-reset' },
    { name: 'input_tokens',  rem: 'anthropic-ratelimit-input-tokens-remaining', lim: 'anthropic-ratelimit-input-tokens-limit', rst: 'anthropic-ratelimit-input-tokens-reset' },
    { name: 'output_tokens', rem: 'anthropic-ratelimit-output-tokens-remaining', lim: 'anthropic-ratelimit-output-tokens-limit', rst: 'anthropic-ratelimit-output-tokens-reset' },
    { name: 'tokens',        rem: 'anthropic-ratelimit-tokens-remaining',       lim: 'anthropic-ratelimit-tokens-limit',       rst: 'anthropic-ratelimit-tokens-reset' },
  ]
  const windows = []
  const seen = new Set()
  for (const spec of specs) {
    const remaining = _parseNum(_readHeader(headers, spec.rem))
    const limit = _parseNum(_readHeader(headers, spec.lim))
    const resetAt = _parseReset(_readHeader(headers, spec.rst))
    if (remaining === null && limit === null && resetAt === null) continue
    if (seen.has(spec.name)) continue
    seen.add(spec.name)
    windows.push({ name: spec.name, remaining, limit, resetAt })
  }
  return windows
}

function recordQuotaFromResponse(providerId, headers) {
  const id = Number(providerId)
  if (!Number.isInteger(id) || id <= 0 || !headers) return null
  const windows = parseRateLimitHeaders(headers)
  if (windows.length === 0) return _quotaCache.get(id) || null
  const entry = {
    providerId: id,
    updatedAt: new Date().toISOString(),
    windows,
  }
  _quotaCache.set(id, entry)
  return entry
}

function getProviderQuota(providerId) {
  const id = Number(providerId)
  if (!Number.isInteger(id) || id <= 0) return null
  const entry = _quotaCache.get(id)
  if (!entry) return null
  return {
    providerId: entry.providerId,
    updatedAt: entry.updatedAt,
    windows: entry.windows.map((w) => ({ ...w })),
  }
}

function clearProviderQuotaCache(providerId = null) {
  if (providerId == null) {
    _quotaCache.clear()
    return
  }
  _quotaCache.delete(Number(providerId))
}

module.exports = {
  parseRateLimitHeaders,
  recordQuotaFromResponse,
  getProviderQuota,
  clearProviderQuotaCache,
}
