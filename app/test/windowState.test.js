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

  it('serializes bounds with rounding, min-size clamping, and omits missing coordinates', () => {
    const raw = serializeWindowBounds({ x: 10.6, y: 20.4, width: 800, height: 500 }, true)
    expect(JSON.parse(raw)).toEqual({
      x: 11,
      y: 20,
      width: 900,
      height: 600,
      isMaximized: true,
    })

    const noPos = serializeWindowBounds({ width: 1024, height: 768 }, false)
    const parsedNoPos = JSON.parse(noPos)
    expect(parsedNoPos).toEqual({ width: 1024, height: 768, isMaximized: false })
    expect('x' in parsedNoPos).toBe(false)
    expect('y' in parsedNoPos).toBe(false)
  })

  it('clamps oversized saved dimensions to display workArea and rejects unreachable titlebar y', () => {
    const displays = [{ workArea: { x: 0, y: 0, width: 1280, height: 720 } }]
    const oversized = parseSavedWindowBounds(
      JSON.stringify({ x: 20, y: 10, width: 2400, height: 1400, isMaximized: false }),
      displays
    )
    expect(oversized).toEqual({
      x: 20,
      y: 10,
      width: 1280,
      height: 720,
      isMaximized: false,
    })

    const unreachable = parseSavedWindowBounds(
      JSON.stringify({ x: 100, y: -120, width: 1000, height: 700, isMaximized: false }),
      displays
    )
    expect(unreachable).toEqual({ width: 1000, height: 700, isMaximized: false })
  })
})
