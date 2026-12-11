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
 * with sufficient visible area so the window never opens off-screen.
 * @param {{ x: number, y: number, width: number, height: number }} win
 * @param {Array<{ workArea?: { x: number, y: number, width: number, height: number }, bounds?: { x: number, y: number, width: number, height: number } }>} displays
 * @returns {boolean}
 */
function isVisibleOnDisplays(win, displays) {
  if (!Array.isArray(displays) || displays.length === 0) return true
  for (const d of displays) {
    const area = (d && (d.workArea || d.bounds)) || null
    if (!area) continue
    const overlapW = Math.min(win.x + win.width, area.x + area.width) - Math.max(win.x, area.x)
    const overlapH = Math.min(win.y + win.height, area.y + area.height) - Math.max(win.y, area.y)
    if (overlapW >= 100 && overlapH >= 60) return true
  }
  return false
}

/**
 * Parse and validate saved window bounds JSON against current displays.
 * @param {string | null | undefined} raw
 * @param {Array} [displays=[]]
 * @returns {{ x?: number, y?: number, width: number, height: number, isMaximized: boolean }}
 */
function parseSavedWindowBounds(raw, displays = []) {
  const fallback = { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT, isMaximized: false }
  if (!raw || typeof raw !== 'string') return fallback
  let parsed = null
  try {
    parsed = JSON.parse(raw)
  } catch {
    return fallback
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback

  const width = Number.isFinite(parsed.width)
    ? Math.max(MIN_WIDTH, Math.round(parsed.width))
    : DEFAULT_WIDTH
  const height = Number.isFinite(parsed.height)
    ? Math.max(MIN_HEIGHT, Math.round(parsed.height))
    : DEFAULT_HEIGHT
  const isMaximized = Boolean(parsed.isMaximized)

  const out = { width, height, isMaximized }
  if (Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) {
    const x = Math.round(parsed.x)
    const y = Math.round(parsed.y)
    if (isVisibleOnDisplays({ x, y, width, height }, displays)) {
      out.x = x
      out.y = y
    }
  }
  return out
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
    x: Number.isFinite(b.x) ? Math.round(b.x) : 0,
    y: Number.isFinite(b.y) ? Math.round(b.y) : 0,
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
