import { describe, expect, it } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)

describe('modelFamily & blind review (PR #202)', () => {
  it('detectModelFamily classifies major model families accurately', () => {
    const { detectModelFamily } = require('../electron/llm/modelFamily')
    expect(detectModelFamily('claude-sonnet-4-5')).toBe('anthropic')
    expect(detectModelFamily('gpt-5-codex')).toBe('openai')
    expect(detectModelFamily('gemini-3-pro')).toBe('google')
    expect(detectModelFamily('deepseek-r1')).toBe('deepseek')
    expect(detectModelFamily('grok-4')).toBe('xai')
    expect(detectModelFamily('custom-local')).toBe('other')
  })

  it('resolveSecondOpinionModel prefers cross-family ELO leader, honors pin, and degrades gracefully', () => {
    const { resolveSecondOpinionModel } = require('../electron/llm/modelFamily')
    const db = {
      getSetting: () => null,
      getModelScores: () => [
        { provider_id: 1, model_id: 'm1', model_name: 'claude-opus-4', elo: 1250 },
        { provider_id: 1, model_id: 'm2', model_name: 'claude-sonnet-4', elo: 1220 },
        { provider_id: 2, model_id: 'm3', model_name: 'gpt-5', elo: 1210 },
      ],
    }

    const picked = resolveSecondOpinionModel({
      db,
      currentProviderId: 1,
      currentModelId: 'm1',
      currentModelName: 'claude-opus-4',
    })
    expect(picked.modelId).toBe('m3')
    expect(picked.family).toBe('openai')
    expect(picked.degraded).toBeNull()

    const pinned = resolveSecondOpinionModel({
      db,
      currentProviderId: 1,
      currentModelId: 'm1',
      currentModelName: 'claude-opus-4',
      pinnedModel: 'm2',
    })
    expect(pinned.modelId).toBe('m2')
    expect(pinned.source).toBe('pinned')

    const sameFamDb = {
      getSetting: () => null,
      getModelScores: () => [
        { provider_id: 1, model_id: 'm1', model_name: 'claude-opus-4', elo: 1250 },
        { provider_id: 1, model_id: 'm2', model_name: 'claude-sonnet-4', elo: 1200 },
      ],
    }
    const degraded = resolveSecondOpinionModel({
      db: sameFamDb,
      currentProviderId: 1,
      currentModelId: 'm1',
      currentModelName: 'claude-opus-4',
    })
    expect(degraded.modelId).toBe('m2')
    expect(degraded.degraded).toBe('same_family')
  })

  it('reviewer fingerprints, suppresses dismissed findings, and detects blocking confirmed issues', () => {
    const rev = require('../electron/llm/reviewer')
    const issue = {
      severity: 'high',
      dimension: 'security',
      file: 'app/foo.js',
      line: 12,
      issue: 'Unsanitized path read',
    }
    const fp1 = rev.computeFindingFingerprint(issue)
    const fp2 = rev.computeFindingFingerprint({ ...issue, line: 18 })
    expect(fp1).toBe(fp2)

    const store = {}
    const db = {
      getSetting: (k) => store[k] || null,
      setSetting: (k, v) => { store[k] = v },
    }
    expect(rev.dismissFinding(db, fp1, 'false positive').ok).toBe(true)
    expect(rev.getDismissedFindings(db)[fp1].reason).toBe('false positive')

    expect(rev.hasBlockingConfirmedFinding([{ ...issue, confidence: 'confirmed' }])).toBe(true)
    expect(rev.hasBlockingConfirmedFinding([{ ...issue, confidence: 'investigate' }])).toBe(false)
    expect(rev.hasBlockingConfirmedFinding([{ severity: 'low', dimension: 'style', confidence: 'confirmed' }])).toBe(false)
  })
})
