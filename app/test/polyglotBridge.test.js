import { describe, expect, it, afterAll } from 'vitest'
import Module, { createRequire } from 'module'

const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return { ipcMain: { handle: () => {}, on: () => {} } }
  }
  return origLoad.call(this, request, parent, isMain)
}

const require = createRequire(import.meta.url)
const rustEngine = require('../electron/native/rustEngine')
const localGateway = require('../electron/llm/localGateway')

afterAll(() => {
  Module._load = origLoad
})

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
