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

    // Anthropic headers
    const anth = pq.recordQuotaFromResponse(2, {
      'anthropic-ratelimit-requests-remaining': '9',
      'anthropic-ratelimit-requests-limit': '10',
      'anthropic-ratelimit-requests-reset': '2027-01-01T00:00:00Z',
    })
    expect(anth.windows).toHaveLength(1)
    expect(anth.windows[0]).toMatchObject({ name: 'requests', remaining: 9, limit: 10 })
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
    expect(ad.evaluateAutoDeliveryStep({ enabled: true, allowAutoMerge: true, pr: { number: 1, state: 'OPEN', isDraft: false, ciStatus: 'success', mergeable: 'MERGEABLE' } }).action).toBe('suggest_merge')

    // Reconcile drops stale instructions when PR state advances
    expect(ad.reconcilePendingDelivery({ action: 'fix_ci', prNumber: 5 }, { number: 5, state: 'OPEN', ciStatus: 'success' })).toBeNull()
    expect(ad.reconcilePendingDelivery({ action: 'resolve_conflict', prNumber: 5 }, { number: 5, state: 'OPEN', mergeable: 'MERGEABLE' })).toBeNull()
    expect(ad.reconcilePendingDelivery({ action: 'mark_ready', prNumber: 5 }, { number: 5, state: 'OPEN', isDraft: false })).toBeNull()
    expect(ad.reconcilePendingDelivery({ action: 'fix_ci', prNumber: 5 }, { number: 5, state: 'MERGED' })).toBeNull()
    expect(ad.reconcilePendingDelivery({ action: 'fix_ci', prNumber: 5 }, { number: 5, state: 'OPEN', ciStatus: 'failure' })).not.toBeNull()
  })

  it('gates git:auto-delivery-* behind git.autoDelivery and returns provider:quota snapshot', async () => {
    const handlers = new Map()
    const settings = new Map()
    const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn), on: () => {} }
    const db = {
      getSetting: (k) => (settings.has(k) ? settings.get(k) : null),
      setSetting: (k, v) => settings.set(k, String(v)),
    }
    require('../electron/ipc/provider.handler').registerProviderHandlers(ipcMain, db)
    require('../electron/ipc/git.handler').registerGitHandlers(ipcMain, db)

    const pq = require('../electron/llm/providerQuota')
    pq.recordQuotaFromResponse(7, new Headers({ 'x-ratelimit-remaining-requests': '11', 'x-ratelimit-limit-requests': '20' }))
    expect(handlers.get('provider:quota')(null, 7).windows[0].remaining).toBe(11)
    expect(handlers.get('provider:quota')(null, 999)).toBeNull()

    // Flag off: fail closed
    const offRes = handlers.get('git:auto-delivery-set')(null, { sessionId: 4, enabled: true })
    expect(offRes.ok).toBe(false)
    expect(offRes.disabled).toBe(true)

    // Flag on: persist opt-in and evaluate
    settings.set('feature_flag.git.autoDelivery', '1')
    const setRes = handlers.get('git:auto-delivery-set')(null, { sessionId: 4, enabled: true, allowAutoMerge: true, prNumber: 211 })
    expect(setRes.ok).toBe(true)
    const evalRes = handlers.get('git:auto-delivery-evaluate')(null, { sessionId: 4, pr: { number: 211, state: 'OPEN', ciStatus: 'failure' } })
    expect(evalRes.ok).toBe(true)
    expect(evalRes.action).toBe('fix_ci')
  })
})
