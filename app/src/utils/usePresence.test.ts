import { describe, expect, it } from 'vitest'
import { computeScrollEdgeMask } from './usePresence'

describe('computeScrollEdgeMask', () => {
  it('hides both edge fades when content does not overflow', () => {
    expect(computeScrollEdgeMask(0, 400, 400)).toEqual({ top: false, bottom: false })
    expect(computeScrollEdgeMask(0, 403, 400)).toEqual({ top: false, bottom: false })
  })

  it('shows only bottom fade at the top of a scrollable list', () => {
    expect(computeScrollEdgeMask(0, 800, 400)).toEqual({ top: false, bottom: true })
    expect(computeScrollEdgeMask(3, 800, 400)).toEqual({ top: false, bottom: true })
  })

  it('shows both fades in the middle of a scrollable list', () => {
    expect(computeScrollEdgeMask(120, 800, 400)).toEqual({ top: true, bottom: true })
  })

  it('shows only top fade at the bottom of a scrollable list', () => {
    expect(computeScrollEdgeMask(400, 800, 400)).toEqual({ top: true, bottom: false })
    expect(computeScrollEdgeMask(398, 800, 400)).toEqual({ top: true, bottom: false })
  })
})
