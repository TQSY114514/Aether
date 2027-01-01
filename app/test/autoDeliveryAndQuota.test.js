import { describe, it, expect, beforeEach } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)

describe('PR-E: providerQuota & git.autoDelivery', () => {
  beforeEach(() => {
    const pq = require('../electron/llm/providerQuota')
    pq.clearProviderQuotaCache()
  })

  it('parses real OpenAI & Anthropic rate-limit headers, returns null when absent, and preserves cache', () => {
    const pq = require('../electron/llm/providerQuota')
    expect(pq.getProviderQuota(1)).toBeNull()

    // Headers without rate-limit fields never fabricate quota data
    expect(pq.recordQuotaFromResponse(1, new Headers({ 'content-type': 'application/json' }))).toBeNull()
    expect(pq.getProviderQuota(1)).toBeNull()

    // OpenAI headers
    const oai = pq.recordQuotaFromResponse(1, new Headers({
      'x-ratelimit-remaining-requests': '42',
      'x-ratelimit-limit-requests': '60',
      'x-ratelimit-reset-requests': '15s',
      'x-ratelimit-remaining-tokens': '8000',
      'x-ratelimit-limit-tokens': '10000',
    }))
    expect(oai.windows).toHaveLength(2)
    expect(oai.windows[0]).toMatchObject({ name: 'requests', remaining: 42, limit: 60, resetAt: '15s' })

    // Subsequent error/empty response preserves cached snapshot
    pq.recordQuotaFromResponse(1, new Headers({}))
    expect(pq.getProviderQuota(1).windows[0].remaining).toBe(42)

    // Anthropic headers (requests + input_tokens + output_tokens)
    const anth = pq.recordQuotaFromResponse(2, {
      'anthropic-ratelimit-requests-remaining': '9',
      'anthropic-ratelimit-requests-limit': '10',
      'anthropic-ratelimit-requests-reset': '2027-01-01T00:00:00Z',
      'anthropic-ratelimit-input-tokens-remaining': '5000',
      'anthropic-ratelimit-input-tokens-limit': '40000',
      'anthropic-ratelimit-output-tokens-remaining': '1200',
      'anthropic-ratelimit-output-tokens-limit': '8000',
    })
    expect(anth.windows).toHaveLength(3)
    expect(anth.windows[0]).toMatchObject({ name: 'requests', remaining: 9, limit: 10 })
    expect(anth.windows[1]).toMatchObject({ name: 'input_tokens', remaining: 5000, limit: 40000 })
    expect(anth.windows[2]).toMatchObject({ name: 'output_tokens', remaining: 1200, limit: 8000 })
  })

  it('evaluates PR Auto Delivery state machine and drops stale pending actions', () => {
    const ad = require('../electron/llm/autoDelivery')

    expect(ad.evaluateAutoDeliveryStep({ enabled: false, pr: { number: 1, state: 'OPEN', ciStatus: 'failure' } }).action).toBe('none')
    expect(ad.evaluateAutoDeliveryStep({ enabled: true, sessionBusy: true, pr: { number: 1, state: 'OPEN', ciStatus: 'failure' } }).reason).toBe('session_busy')
    expect(ad.evaluateAutoDeliveryStep({ enabled: true, pr: { number: 1, state: 'MERGED' } })).toMatchObject({ action: 'none', dropStale: true, reason: 'pr_merged' })
    expect(ad.evaluateAutoDeliveryStep({ enabled: true, pr: { number: 1, state: 'OPEN', ciStatus: 'failure' } }).action).toBe('fix_ci')
    expect(ad.evaluateAutoDeliveryStep({ enabled: true, pr: { number: 1, state: 'OPEN', ciStatus: 'success', mergeable: 'CONFLICTING' } }).action).toBe('resolve_conflict')
    expect(ad.evaluateAutoDeliveryStep({ enabled: true, pr: { number: 1, state: 'OPEN', isDraft: true, ciStatus: 'success' } }).action).toBe('mark_ready')
    expect(ad.evaluateAutoDeliveryStep({ enabled: true, allowAutoMerge: false, pr: { number: 1, state: 'OPEN', isDraft: false, ciStatus: 'success', mergeable: 'MERGEABLE' } }).action).toBe('none')
    // Must NOT suggest merge when mergeable is UNKNOWN or isDraft is omitted
    expect(ad.evaluateAutoDeliveryStep({ enabled: true, allowAutoMerge: true, pr: { number: 1, state: 'OPEN', isDraft: false, ciStatus: 'success', mergeable: 'UNKNOWN' } }).action).toBe('none')
    expect(ad.evaluateAutoDeliveryStep({ enabled: true, allowAutoMerge: true, pr: { number: 1, state: 'OPEN', ciStatus: 'success', mergeable: 'MERGEABLE' } }).action).toBe('none')
    expect(ad.evaluateAutoDeliveryStep({ enabled: true, allowAutoMerge: true, pr: { number: 1, state: 'OPEN', isDraft: false, ciStatus: 'success', mergeable: 'MERGEABLE' } }).action).toBe('suggest_merge')

    // Reconcile drops stale instructions when PR state advances, preserves when PR missing
    expect(ad.reconcilePendingDelivery({ action: 'fix_ci', prNumber: 5 }, { number: 5, state: 'OPEN', ciStatus: 'success' })).toBeNull()
    expect(ad.reconcilePendingDelivery({ action: 'fix_ci', prNumber: 5 }, { number: 5, state: 'OPEN', ciStatus: 'passing' })).toBeNull()
    expect(ad.reconcilePendingDelivery({ action: 'resolve_conflict', prNumber: 5 }, { number: 5, state: 'OPEN', mergeable: 'MERGEABLE' })).toBeNull()
    expect(ad.reconcilePendingDelivery({ action: 'mark_ready', prNumber: 5 }, { number: 5, state: 'OPEN', isDraft: false })).toBeNull()
    expect(ad.reconcilePendingDelivery({ action: 'fix_ci', prNumber: 5 }, { number: 5, state: 'MERGED' })).toBeNull()
    expect(ad.reconcilePendingDelivery({ action: 'fix_ci', prNumber: 5 }, null)).toMatchObject({ action: 'fix_ci', prNumber: 5 })
    expect(ad.reconcilePendingDelivery({ action: 'fix_ci', prNumber: 5 }, { number: 5, state: 'OPEN', ciStatus: 'failure' })).not.toBeNull()
  })

  it('surfaces rejected async db.setSetting errors from setSessionAutoDeliveryConfig', async () => {
    const ad = require('../electron/llm/autoDelivery')
    const failingDb = {
      getSetting: () => null,
      setSetting: () => Promise.reject(new Error('disk full')),
    }
    const res = await ad.setSessionAutoDeliveryConfig(failingDb, 9, { enabled: true })
    expect(res.ok).toBe(false)
    expect(res.error).toContain('disk full')
  })

  it('gates git:auto-delivery-* behind git.autoDelivery, enforces prNumber & dedup, and clears provider quota cache on update/delete', async () => {
    const handlers = new Map()
    const settings = new Map()
    const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn), on: () => {} }
    const db = {
      getSetting: (k) => (settings.has(k) ? settings.get(k) : null),
      setSetting: async (k, v) => { settings.set(k, String(v)) },
      updateProvider: () => ({ ok: true }),
      deleteProvider: () => ({ ok: true }),
    }
    require('../electron/ipc/provider.handler').registerProviderHandlers(ipcMain, db)
    require('../electron/ipc/git.handler').registerGitHandlers(ipcMain, db)

    const pq = require('../electron/llm/providerQuota')
    pq.recordQuotaFromResponse(7, new Headers({ 'x-ratelimit-remaining-requests': '11', 'x-ratelimit-limit-requests': '20' }))
    expect(handlers.get('provider:quota')(null, 7).windows[0].remaining).toBe(11)
    expect(handlers.get('provider:quota')(null, 999)).toBeNull()

    // Updating or deleting provider clears stale cached quota
    handlers.get('provider:update')(null, 7, { api_url: 'https://other.example' })
    expect(handlers.get('provider:quota')(null, 7)).toBeNull()
    pq.recordQuotaFromResponse(7, new Headers({ 'x-ratelimit-remaining-requests': '5', 'x-ratelimit-limit-requests': '20' }))
    handlers.get('provider:delete')(null, 7)
    expect(handlers.get('provider:quota')(null, 7)).toBeNull()

    // Flag off: fail closed
    const offRes = await handlers.get('git:auto-delivery-set')(null, { sessionId: 4, enabled: true })
    expect(offRes.ok).toBe(false)
    expect(offRes.disabled).toBe(true)

    // Flag on: persist opt-in and evaluate
    settings.set('feature_flag.git.autoDelivery', '1')
    const setRes = await handlers.get('git:auto-delivery-set')(null, { sessionId: 4, enabled: true, allowAutoMerge: true, prNumber: 211 })
    expect(setRes.ok).toBe(true)

    // Mismatched PR number is rejected
    const mismatchRes = await handlers.get('git:auto-delivery-evaluate')(null, { sessionId: 4, pr: { number: 999, state: 'OPEN', ciStatus: 'failure' } })
    expect(mismatchRes.ok).toBe(false)
    expect(mismatchRes.reason).toBe('pr_mismatch')

    // First evaluation emits action and persists pendingAction
    const evalRes = await handlers.get('git:auto-delivery-evaluate')(null, { sessionId: 4, pr: { number: 211, state: 'OPEN', ciStatus: 'failure' } })
    expect(evalRes.ok).toBe(true)
    expect(evalRes.action).toBe('fix_ci')
    expect(evalRes.pendingAction).toMatchObject({ action: 'fix_ci', prNumber: 211 })

    // Repeated evaluation with same condition deduplicates instead of re-emitting
    const dupRes = await handlers.get('git:auto-delivery-evaluate')(null, { sessionId: 4, pr: { number: 211, state: 'OPEN', ciStatus: 'failure' } })
    expect(dupRes.ok).toBe(true)
    expect(dupRes.action).toBe('none')
    expect(dupRes.reason).toBe('pending_exists')

    // Turning the feature flag off clears stored pendingAction on evaluate
    settings.set('feature_flag.git.autoDelivery', '0')
    const disabledEval = await handlers.get('git:auto-delivery-evaluate')(null, { sessionId: 4, pr: { number: 211, state: 'OPEN', ciStatus: 'failure' } })
    expect(disabledEval.ok).toBe(false)
    expect(disabledEval.dropStale).toBe(true)
    expect(disabledEval.pendingAction).toBeNull()
    expect(handlers.get('git:auto-delivery-get')(null, { sessionId: 4 }).config.pendingAction).toBeNull()
  })
})
