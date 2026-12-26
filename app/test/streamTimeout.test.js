import { describe, expect, it } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const {
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  createIdleTimeout,
} = require('../electron/llm/streamTimeout')

describe('streamTimeout.createIdleTimeout', () => {
  it('uses a generous 120s default idle timeout', () => {
    expect(DEFAULT_STREAM_IDLE_TIMEOUT_MS).toBeGreaterThanOrEqual(120000)
  })

  it('keeps an actively streaming request alive past idleMs when touch() is called', async () => {
    const idle = createIdleTimeout(null, { idleMs: 60, maxMs: 500 })
    try {
      for (let i = 0; i < 4; i++) {
        await new Promise((r) => setTimeout(r, 30))
        idle.touch()
      }
      expect(idle.signal.aborted).toBe(false)
    } finally {
      idle.cleanup()
    }
  })

  it('aborts with TimeoutError when no bytes arrive within idleMs', async () => {
    const idle = createIdleTimeout(null, { idleMs: 40, maxMs: 500 })
    try {
      await new Promise((r) => setTimeout(r, 90))
      expect(idle.signal.aborted).toBe(true)
      expect(idle.signal.reason?.name).toBe('TimeoutError')
      expect(String(idle.signal.reason?.message || '')).toMatch(/idle timeout/i)
    } finally {
      idle.cleanup()
    }
  })

  it('propagates parent AbortController cancellation without TimeoutError', () => {
    const parent = new AbortController()
    const idle = createIdleTimeout(parent.signal, { idleMs: 5000, maxMs: 10000 })
    try {
      const cancelErr = new Error('user cancelled')
      cancelErr.name = 'AbortError'
      parent.abort(cancelErr)
      expect(idle.signal.aborted).toBe(true)
      expect(idle.signal.reason?.name).toBe('AbortError')
    } finally {
      idle.cleanup()
    }
  })
})
