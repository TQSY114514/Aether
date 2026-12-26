import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const {
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  createIdleTimeout,
} = require('../electron/llm/streamTimeout')

describe('streamTimeout.createIdleTimeout', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('uses a generous 120s default idle timeout', () => {
    expect(DEFAULT_STREAM_IDLE_TIMEOUT_MS).toBeGreaterThanOrEqual(120000)
  })

  it('keeps an actively streaming request alive past idleMs when touch() is called', () => {
    vi.useFakeTimers()
    const idle = createIdleTimeout(null, { idleMs: 60, maxMs: 500 })
    try {
      for (let i = 0; i < 4; i++) {
        vi.advanceTimersByTime(30)
        idle.touch()
      }
      expect(idle.signal.aborted).toBe(false)
    } finally {
      idle.cleanup()
    }
  })

  it('aborts with STREAM_IDLE_TIMEOUT when no bytes arrive within idleMs', () => {
    vi.useFakeTimers()
    const idle = createIdleTimeout(null, { idleMs: 40, maxMs: 500 })
    try {
      vi.advanceTimersByTime(45)
      expect(idle.signal.aborted).toBe(true)
      expect(idle.signal.reason?.name).toBe('TimeoutError')
      expect(idle.signal.reason?.code).toBe('STREAM_IDLE_TIMEOUT')
      expect(String(idle.signal.reason?.message || '')).toMatch(/idle timeout/i)
    } finally {
      idle.cleanup()
    }
  })

  it('aborts with STREAM_MAX_TIMEOUT when maxMs cap is reached despite touch()', () => {
    vi.useFakeTimers()
    const idle = createIdleTimeout(null, { idleMs: 60, maxMs: 120 })
    try {
      vi.advanceTimersByTime(40)
      idle.touch()
      vi.advanceTimersByTime(40)
      idle.touch()
      vi.advanceTimersByTime(45)
      expect(idle.signal.aborted).toBe(true)
      expect(idle.signal.reason?.name).toBe('TimeoutError')
      expect(idle.signal.reason?.code).toBe('STREAM_MAX_TIMEOUT')
      expect(String(idle.signal.reason?.message || '')).toMatch(/max duration/i)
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
