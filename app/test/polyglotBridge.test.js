import { describe, expect, it } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const rustEngine = require('../electron/native/rustEngine')
const localGateway = require('../electron/llm/localGateway')

describe('polyglot bridge helpers (PR #197)', () => {
  it('reports Go gateway sidecar status gated by feature flag gateway.sidecar', () => {
    const dbOff = { getSetting: () => null }
    const offStatus = localGateway.getSidecarStatus(dbOff)
    expect(offStatus.enabled).toBe(false)
    expect(typeof offStatus.available).toBe('boolean')

    const dbOn = { getSetting: (k) => (k === 'feature_flag.gateway.sidecar' ? 'true' : null) }
    const onStatus = localGateway.getSidecarStatus(dbOn)
    expect(onStatus.enabled).toBe(true)
    expect(typeof onStatus.available).toBe('boolean')
  })

  it('produces zero-token local N-gram suggestions via rustEngine.predictNext (native or fallback)', async () => {
    const res = await rustEngine.predictNext({
      history: ['run tests and check lint', 'fix failing tests and check lint', 'run tests and'],
      prefix: '',
      maxSuggestions: 3,
    })
    expect(res.ok).toBe(true)
    expect(Array.isArray(res.suggestions)).toBe(true)
  })
})
