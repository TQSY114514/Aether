import { describe, expect, it } from 'vitest'
import { SPRINGY_CARET_PRESETS, stepAnalyticalSpring } from './smoothCaret'

describe('stepAnalyticalSpring', () => {
  it('converges monotonically to zero with no overshoot across 60Hz, 120Hz, and 240Hz', () => {
    for (const hz of [60, 120, 240]) {
      const dt = 1 / hz
      let pos = 120
      let vel = 0
      let prevAbs = Math.abs(pos)
      for (let i = 0; i < 60; i++) {
        const next = stepAnalyticalSpring(pos, vel, SPRINGY_CARET_PRESETS.subtle.animationLength, dt)
        expect(next.position).toBeGreaterThanOrEqual(0)
        expect(Math.abs(next.position)).toBeLessThanOrEqual(prevAbs + 1e-6)
        pos = next.position
        vel = next.velocity
        prevAbs = Math.abs(pos)
        if (!next.moving) break
      }
      expect(Math.abs(pos)).toBeLessThan(0.05)
    }
  })

  it('snaps cleanly when dt >= animationLength (GC pause safety)', () => {
    const res = stepAnalyticalSpring(80, -400, 0.032, 0.05)
    expect(res).toEqual({ position: 0, velocity: 0, moving: false })
  })

  it('handles negative displacement symmetrically without overshoot', () => {
    let pos = -100
    let vel = 0
    for (let i = 0; i < 40; i++) {
      const next = stepAnalyticalSpring(pos, vel, SPRINGY_CARET_PRESETS.neovide.animationLength, 1 / 120)
      expect(next.position).toBeLessThanOrEqual(0)
      pos = next.position
      vel = next.velocity
      if (!next.moving) break
    }
    expect(Math.abs(pos)).toBeLessThan(0.05)
  })
})
