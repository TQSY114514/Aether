import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  resolveInitialBackgroundColor,
  parseSavedWindowBounds,
  serializeWindowBounds,
  THEME_BG_MAP,
} = require('../electron/windowState.js')

describe('windowState', () => {
  it('resolves initial background colors for named, glass, and auto themes', () => {
    expect(resolveInitialBackgroundColor('dark', false)).toBe(THEME_BG_MAP.dark)
    expect(resolveInitialBackgroundColor('glass', false)).toBe(THEME_BG_MAP.dark)
    expect(resolveInitialBackgroundColor('retro', false)).toBe(THEME_BG_MAP.retro)
    expect(resolveInitialBackgroundColor('auto', true)).toBe(THEME_BG_MAP.dark)
    expect(resolveInitialBackgroundColor('auto', false)).toBe(THEME_BG_MAP.light)
    expect(resolveInitialBackgroundColor('system', true)).toBe(THEME_BG_MAP.dark)
    expect(resolveInitialBackgroundColor('unknown-theme', true)).toBe(THEME_BG_MAP.light)
  })

  it('returns default bounds for empty or corrupt JSON', () => {
    expect(parseSavedWindowBounds(null)).toEqual({ width: 1200, height: 800, isMaximized: false })
    expect(parseSavedWindowBounds('{bad json')).toEqual({ width: 1200, height: 800, isMaximized: false })
    expect(parseSavedWindowBounds('[]')).toEqual({ width: 1200, height: 800, isMaximized: false })
  })

  it('clamps minimum window size and preserves valid position on display', () => {
    const displays = [{ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }]
    const parsed = parseSavedWindowBounds(
      JSON.stringify({ x: 120, y: 80, width: 640, height: 420, isMaximized: true }),
      displays
    )
    expect(parsed).toEqual({
      x: 120,
      y: 80,
      width: 900,
      height: 600,
      isMaximized: true,
    })
  })

  it('drops off-screen coordinates when no display intersects sufficiently', () => {
    const displays = [{ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }]
    const parsed = parseSavedWindowBounds(
      JSON.stringify({ x: -3000, y: 100, width: 1100, height: 700, isMaximized: false }),
      displays
    )
    expect(parsed).toEqual({
      width: 1100,
      height: 700,
      isMaximized: false,
    })
    expect(parsed.x).toBeUndefined()
    expect(parsed.y).toBeUndefined()
  })

  it('serializes bounds with rounding and min-size clamping', () => {
    const raw = serializeWindowBounds({ x: 10.6, y: 20.4, width: 800, height: 500 }, true)
    expect(JSON.parse(raw)).toEqual({
      x: 11,
      y: 20,
      width: 900,
      height: 600,
      isMaximized: true,
    })
  })
})
