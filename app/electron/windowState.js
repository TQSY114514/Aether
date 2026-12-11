// ───────────────────────────────────────────────────────────────────────────
// Window State Persistence & Theme-Matched Launch Background (plain CommonJS)
// ───────────────────────────────────────────────────────────────────────────

const THEME_BG_MAP = {
  light: '#FAFAFA',
  dark: '#0D0D10',
  blue: '#F7F9FC',
  retro: '#F6F2EA',
  metalheart: '#F5F7FA',
  postdigital: '#F2F2F0',
}

const DEFAULT_WIDTH = 1200
const DEFAULT_HEIGHT = 800
const MIN_WIDTH = 900
const MIN_HEIGHT = 600

/**
 * Resolve the initial BrowserWindow backgroundColor from the saved theme name.
 * @param {string | null | undefined} theme
 * @param {boolean} [shouldUseDarkColors=false]
 * @returns {string}
 */
function resolveInitialBackgroundColor(theme, shouldUseDarkColors = false) {
  const key = typeof theme === 'string' ? theme.trim().toLowerCase() : ''
  if (key === 'glass') return THEME_BG_MAP.dark
  if (key === 'auto' || key === 'system') {
    return shouldUseDarkColors ? THEME_BG_MAP.dark : THEME_BG_MAP.light
  }
  return THEME_BG_MAP[key] || THEME_BG_MAP.light
}

/**
 * Check whether saved window bounds intersect at least one display workArea/bounds
 * with sufficient visible area and reachable title bar so the window never opens off-screen.
 * @param {{ x: number, y: number, width: number, height: number }} win
 * @param {Array<{ workArea?: { x: number, y: number, width: number, height: number }, bounds?: { x: number, y: number, width: number, height: number } }>} displays
 * @returns {{ x: number, y: number, width: number, height: number } | null}
 */
function fitBoundsToDisplay(win, displays) {
  if (!Array.isArray(displays) || displays.length === 0) return win
  for (const d of displays) {
    const area = (d && (d.workArea || d.bounds)) || null
    if (!area) continue
    const clampedW = Math.min(win.width, Math.max(MIN_WIDTH, Math.round(area.width)))
    const clampedH = Math.min(win.height, Math.max(MIN_HEIGHT, Math.round(area.height)))
    const overlapW = Math.min(win.x + clampedW, area.x + area.width) - Math.max(win.x, area.x)
    const overlapH = Math.min(win.y + clampedH, area.y + area.height) - Math.max(win.y, area.y)
    const titlebarReachable = win.y >= area.y - 20 && win.y <= area.y + area.height - 60
    if (overlapW >= 100 && overlapH >= 60 && titlebarReachable) {
      return { x: win.x, y: win.y, width: clampedW, height: clampedH }
    }
  }
  return null
}

/**
 * Parse and validate saved window bounds JSON against current displays.
 * @param {string | null | undefined} raw
 * @param {Array} [displays=[]]
 * @returns {{ x?: number, y?: number, width: number, height: number, isMaximized: boolean }}
 */
function parseSavedWindowBounds(raw, displays = []) {
  const primaryArea = Array.isArray(displays) && displays[0]
    ? (displays[0].workArea || displays[0].bounds || null)
    : null
  const clampToArea = (w, h, area) => {
    if (!area) return { width: w, height: h }
    return {
      width: Math.min(w, Math.max(MIN_WIDTH, Math.round(area.width))),
      height: Math.min(h, Math.max(MIN_HEIGHT, Math.round(area.height))),
    }
  }
  const fallbackSize = clampToArea(DEFAULT_WIDTH, DEFAULT_HEIGHT, primaryArea)
  const fallback = { width: fallbackSize.width, height: fallbackSize.height, isMaximized: false }
  if (!raw || typeof raw !== 'string') return fallback
  let parsed = null
  try {
    parsed = JSON.parse(raw)
  } catch {
    return fallback
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback

  const rawWidth = Number.isFinite(parsed.width)
    ? Math.max(MIN_WIDTH, Math.round(parsed.width))
    : DEFAULT_WIDTH
  const rawHeight = Number.isFinite(parsed.height)
    ? Math.max(MIN_HEIGHT, Math.round(parsed.height))
    : DEFAULT_HEIGHT
  const isMaximized = Boolean(parsed.isMaximized)

  if (Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) {
    const x = Math.round(parsed.x)
    const y = Math.round(parsed.y)
    const fitted = fitBoundsToDisplay({ x, y, width: rawWidth, height: rawHeight }, displays)
    if (fitted) {
      return {
        x: fitted.x,
        y: fitted.y,
        width: fitted.width,
        height: fitted.height,
        isMaximized,
      }
    }
  }
  const clamped = clampToArea(rawWidth, rawHeight, primaryArea)
  return { width: clamped.width, height: clamped.height, isMaximized }
}

/**
 * Serialize window bounds + maximized flag into a JSON string for SQLite settings.
 * @param {{ x?: number, y?: number, width: number, height: number }} bounds
 * @param {boolean} [isMaximized=false]
 * @returns {string}
 */
function serializeWindowBounds(bounds, isMaximized = false) {
  const b = bounds && typeof bounds === 'object' ? bounds : {}
  const payload = {
    ...(Number.isFinite(b.x) ? { x: Math.round(b.x) } : {}),
    ...(Number.isFinite(b.y) ? { y: Math.round(b.y) } : {}),
    width: Number.isFinite(b.width) ? Math.max(MIN_WIDTH, Math.round(b.width)) : DEFAULT_WIDTH,
    height: Number.isFinite(b.height) ? Math.max(MIN_HEIGHT, Math.round(b.height)) : DEFAULT_HEIGHT,
    isMaximized: Boolean(isMaximized),
  }
  return JSON.stringify(payload)
}

module.exports = {
  THEME_BG_MAP,
  resolveInitialBackgroundColor,
  parseSavedWindowBounds,
  serializeWindowBounds,
}
