import { describe, expect, it } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const powerBlocker = require('../electron/powerBlocker')

describe('powerBlocker reference counting', () => {
  it('starts once on first acquire, keeps running for concurrent holds, and stops on last release', () => {
    const events: string[] = []
    let started = false
    powerBlocker._setBackendForTest({
      start: (mode: string) => {
        events.push(`start:${mode}`)
        started = true
        return 42
      },
      isStarted: (id: number) => started && id === 42,
      stop: (id: number) => {
        events.push(`stop:${id}`)
        started = false
      },
    })

    const r1 = powerBlocker.acquire('turn-1')
    const r2 = powerBlocker.acquire('bg-2')
    expect(powerBlocker.isActive()).toBe(true)
    expect(powerBlocker.activeCount()).toBe(2)
    expect(events).toEqual(['start:prevent-app-suspension'])

    r1()
    r1() // idempotent double release
    expect(powerBlocker.isActive()).toBe(true)
    expect(powerBlocker.activeCount()).toBe(1)
    expect(events).toEqual(['start:prevent-app-suspension'])

    r2()
    expect(powerBlocker.isActive()).toBe(false)
    expect(powerBlocker.activeCount()).toBe(0)
    expect(events).toEqual(['start:prevent-app-suspension', 'stop:42'])
    powerBlocker._setBackendForTest(undefined)
  })

  it('releaseAll clears every active hold and safely no-ops without an Electron backend', () => {
    const stopped: number[] = []
    powerBlocker._setBackendForTest({
      start: () => 7,
      isStarted: () => true,
      stop: (id: number) => stopped.push(id),
    })
    powerBlocker.acquire('a')
    powerBlocker.acquire('b')
    powerBlocker.releaseAll()
    expect(stopped).toEqual([7])
    expect(powerBlocker.activeCount()).toBe(0)
    expect(powerBlocker.isActive()).toBe(false)

    // No-op backend (e.g. headless Node/SDK)
    powerBlocker._setBackendForTest(null)
    const rel = powerBlocker.acquire('headless')
    expect(powerBlocker.isActive()).toBe(false)
    expect(() => rel()).not.toThrow()
    powerBlocker._setBackendForTest(undefined)
  })
})
