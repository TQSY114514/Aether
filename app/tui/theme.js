// ─────────────────────────────────────────────────────────────────────────────
// theme.js — High-contrast dark-terminal palette (OpenCode × Catppuccin × OMP)
// Every text token is tuned for legibility on dark terminals (#000000–#1e1e1e).
// Pure ESM, zero deps.
// ─────────────────────────────────────────────────────────────────────────────

export const T = Object.freeze({
  // Primary accents (vivid yet balanced on dark backgrounds)
  accent: '#7aa2f7',
  accentDim: '#5273c7',
  cyan: '#7dcfff',
  teal: '#73daca',
  lavender: '#bb9af7',
  peach: '#ff9e64',

  // Foreground hierarchy (WCAG-readable on #0c0c0c / #18181b)
  textStrong: '#f8fafc',   // ~19:1 — headings, bold, user prompt, active items
  text: '#e2e8f0',         // ~15:1 — assistant prose
  textSoft: '#cbd5e1',     // ~12:1 — code text, secondary labels
  muted: '#94a3b8',        // ~7.5:1 — metadata, hints, tree previews, thinking
  subtle: '#64748b',       // ~4.5:1 — borders, rules, rails (clearly visible!)

  // Surfaces (visibly lifted above terminal black)
  surface: '#24293d',       // user prompt block tint
  surfaceActive: '#323954', // selection row, keycaps
  codeBg: '#22273a',        // inline code chip & code header
  badgeText: '#0f172a',     // crisp dark ink on solid colored pill badges

  // Semantics
  green: '#9ece6a',
  amber: '#e0af68',
  red: '#f7768e',
  magenta: '#bb9af7',
})

export const GLYPHS = Object.freeze({
  prompt: '❯',
  assistant: '◆',
  userRail: '┃',
  codeRail: '│',
  think: '◇',
  thinkDone: '▸',
  toolRun: '●',
  toolOk: '✔',
  toolErr: '✖',
  tree: '└',
  treeMid: '├',
  rule: '─',
  dot: '·',
  bullet: '•',
  cursor: ' ',
  selected: '❯',
  warn: '△',
  check: '✔',
  wait: '○',
  active: '◐',
  stop: '⊘',
  gaugeFull: '█',
  gaugeEmpty: '░',
})

// Distinct motion vocabularies inspired by benjilx/cli-kit (MIT):
// - breathing orb for thinking (calm, organic)
// - braille for live streaming / active agent
// - rotating quadrant for active tool / shell execution
export const SPINNER = Object.freeze(['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'])
export const THINK_FRAMES = Object.freeze(['◌', '○', '◎', '◉', '●', '◉', '◎', '○'])
export const TOOL_FRAMES = Object.freeze(['◐', '◓', '◑', '◒'])

export const MODE_BADGE = Object.freeze({
  ask: Object.freeze({ label: 'ASK', color: T.accent, fg: T.badgeText }),
  plan: Object.freeze({ label: 'PLAN', color: T.amber, fg: T.badgeText }),
  auto: Object.freeze({ label: 'AUTO', color: T.green, fg: T.badgeText }),
})

export const APPROVAL_BADGE = Object.freeze({
  manual: Object.freeze({ label: 'manual', color: T.muted, fg: T.badgeText }),
  'auto-edits': Object.freeze({ label: 'auto-edits', color: T.green, fg: T.badgeText }),
  plan: Object.freeze({ label: 'plan-ro', color: T.amber, fg: T.badgeText }),
  dontask: Object.freeze({ label: 'dontask', color: T.red, fg: T.badgeText }),
})

export function shortCwd(cwd, maxLen = 28) {
  if (!cwd) return ''
  const raw = String(cwd).replace(/\\/g, '/')
  const norm = raw.length > 1 ? raw.replace(/\/+$/, '') || '/' : raw
  if (norm === '/') return '/'
  const parts = norm.split('/').filter(Boolean)
  if (!parts.length) return norm
  const home = (process.env.USERPROFILE || process.env.HOME || '').replace(/\\/g, '/').replace(/\/+$/, '')
  let display = norm
  if (home) {
    const isWin = process.platform === 'win32'
    const nCmp = isWin ? norm.toLowerCase() : norm
    const hCmp = isWin ? home.toLowerCase() : home
    if (nCmp === hCmp) {
      display = '~'
    } else if (nCmp.startsWith(hCmp + '/')) {
      display = '~' + norm.slice(home.length)
    }
  }
  if (display.length <= maxLen) return display
  if (parts.length >= 2) {
    const tail = parts.slice(-2).join('/')
    if (tail.length + 2 <= maxLen) return `…/${tail}`
  }
  const base = parts[parts.length - 1]
  return base.length <= maxLen ? base : `${base.slice(0, maxLen - 1)}…`
}

export function fmtElapsed(sec) {
  const s = Number.isFinite(sec) && sec >= 0 ? Math.floor(sec) : 0
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  const r = s % 60
  if (m < 60) return `${m}m ${String(r).padStart(2, '0')}s`
  const hrs = Math.floor(m / 60)
  return `${hrs}h ${String(m % 60).padStart(2, '0')}m`
}

export function fmtTokens(n) {
  if (!Number.isFinite(n) || n <= 0) return '0'
  const v = Math.floor(n)
  if (v < 1000) return String(v)
  if (v < 100000) {
    const k = (v / 1000).toFixed(1)
    return k.endsWith('.0') ? `${k.slice(0, -2)}k` : `${k}k`
  }
  if (v < 1000000) return `${Math.round(v / 1000)}k`
  const m = (v / 1000000).toFixed(1)
  return m.endsWith('.0') ? `${m.slice(0, -2)}M` : `${m}M`
}

export function buildGauge(estTokens, contextLimit, width = 8) {
  const w = Math.max(4, width)
  const est = Number.isFinite(estTokens) && estTokens > 0 ? estTokens : 0
  const limit = Number.isFinite(contextLimit) && contextLimit > 0 ? contextLimit : null
  if (!limit) {
    return { text: `${fmtTokens(est)} tok`, pct: null, color: T.cyan }
  }
  const pct = Math.max(0, Math.round((est / limit) * 100))
  const filled = Math.min(w, Math.round((Math.min(100, pct) / 100) * w))
  const bar = GLYPHS.gaugeFull.repeat(filled) + GLYPHS.gaugeEmpty.repeat(w - filled)
  const color = pct > 80 ? T.red : pct > 50 ? T.amber : T.green
  return { text: `${bar} ${pct}%`, pct, color }
}

export function truncateMid(str, maxLen = 40) {
  const s = String(str ?? '').replace(/\s+/g, ' ').trim()
  if (maxLen <= 1) return s.slice(0, Math.max(0, maxLen))
  if (s.length <= maxLen) return s
  return `${s.slice(0, maxLen - 1)}…`
}

// Rough visual display width (CJK/fullwidth = 2 cols, ASCII = 1 col) for wrapping estimates.
export function approxDisplayWidth(str) {
  const s = String(str ?? '')
  let w = 0
  for (const ch of s) {
    const code = ch.codePointAt(0) || 0
    w += (code >= 0x1100 && (
      code <= 0x115f || code === 0x2329 || code === 0x232a ||
      (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe19) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      code >= 0x1f300
    )) ? 2 : 1
  }
  return w
}

// Estimate rendered row count of a conversation message so we can slice cleanly from the tail
// instead of letting Yoga shrink/overlap children inside an overflow container.
export function estimateMessageRows(msg, maxWidth = 80, detailMode = 'compact', expanded = false) {
  const inner = Math.max(20, maxWidth - 6)
  const text = String(msg?.text ?? '')
  let rows = 1 // marginTop: 1
  if (msg?.role === 'assistant') {
    const isExp = detailMode === 'expanded' || expanded
    const think = typeof msg.thinking === 'string' ? msg.thinking : ''
    if (think && detailMode !== 'hidden') {
      const showThinkBody = isExp || Boolean(msg.thinkingActive)
      if (showThinkBody) {
        const allLines = think.replace(/\r\n/g, '\n').split('\n').length
        const tLines = isExp ? allLines : Math.min(4, allLines)
        const hiddenNote = !isExp && allLines > 4 ? 1 : 0
        rows += 1 + tLines + hiddenNote
      } else {
        rows += 1
      }
    }
    const tools = Array.isArray(msg.toolCalls) ? msg.toolCalls : []
    if (tools.length && detailMode !== 'hidden') {
      const shownTools = isExp ? tools : tools.slice(-6)
      rows += shownTools.length + (tools.length > shownTools.length ? 1 : 0) + 1
      for (const c of shownTools) {
        if (c && c.summary) rows += 1
      }
    }
  }
  if (!text) return rows + 1
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  for (const line of lines) {
    const w = approxDisplayWidth(line)
    rows += Math.max(1, Math.ceil(Math.max(1, w) / inner))
  }
  return Math.min(rows, 200)
}
