// ─────────────────────────────────────────────────────────────────────────────
// components.js — High-contrast, expressive TUI components
// (OpenCode × Claude Code × OMP aesthetic)
// Key invariants:
//   - flexShrink: 0 on EVERY message / tool / thinking / modal node so Yoga 3.2
//     NEVER crushes or overlaps multi-line messages inside a fixed-height frame.
//   - High-contrast colors tuned for dark terminals (zero unreadable dim text).
//   - Leaf-isolated spinner & timer components so ticks never re-render history.
// ─────────────────────────────────────────────────────────────────────────────
import { createElement as h, memo, useEffect, useState } from 'react'
import { Box, Text } from 'ink'
import { T, GLYPHS, SPINNER, THINK_FRAMES, TOOL_FRAMES, MODE_BADGE, APPROVAL_BADGE, shortCwd, fmtElapsed, fmtTokens, buildGauge, truncateMid, approxDisplayWidth } from './theme.js'
import { MarkdownView } from './markdown.js'
import { messageDisplay, THINKING_BUFFER_LIMIT } from './reducer.js'
import { summarizeArgs } from './toolCards.js'

// ── Isolated high-frequency ticker leaf (state-specific motion) ─────────────
export function LiveSpinner({ color = T.cyan, intervalMs = 140, frames = SPINNER }) {
  const [idx, setIdx] = useState(0)
  useEffect(() => {
    const t = setInterval(() => setIdx((x) => (x + 1) % frames.length), intervalMs)
    return () => clearInterval(t)
  }, [intervalMs, frames.length])
  return h(Text, { color, bold: true }, frames[idx])
}

export function LiveElapsed({ running, color = T.textSoft }) {
  const [sec, setSec] = useState(0)
  useEffect(() => {
    if (!running) { setSec(0); return }
    const t0 = Date.now()
    const t = setInterval(() => setSec(Math.floor((Date.now() - t0) / 1000)), 1000)
    return () => clearInterval(t)
  }, [running])
  if (!running) return null
  return h(Text, { color }, fmtElapsed(sec))
}

// ── Slim single-line top header with solid brand pill ───────────────────────
export const HeaderBar = memo(function HeaderBar({ title, cwd, running, subagentRunning = 0, sessionId, width = 80 }) {
  const dirLabel = shortCwd(cwd, Math.max(16, Math.floor(width * 0.28)))
  const sessionLabel = sessionId != null ? `#${sessionId}` : null
  const ruleW = Math.max(20, width)
  return h(Box, { flexDirection: 'column', flexShrink: 0, width },
    h(Box, { justifyContent: 'space-between', paddingX: 1, flexShrink: 0 },
      h(Box, { flexDirection: 'row', flexShrink: 1 },
        h(Text, { bold: true, color: T.badgeText, backgroundColor: T.accent }, ' AETHER '),
        sessionLabel ? h(Text, { color: T.cyan, bold: true }, ` ${sessionLabel}`) : null,
        title ? h(Text, { color: T.textStrong }, `  ${truncateMid(title, Math.max(14, Math.floor(width * 0.42)))}`) : null,
      ),
      h(Box, { flexDirection: 'row', flexShrink: 0 },
        subagentRunning > 0
          ? h(Text, { color: T.lavender, bold: true }, `${GLYPHS.active} ${subagentRunning} agent${subagentRunning > 1 ? 's' : ''}  `)
          : null,
        running
          ? h(Box, { flexDirection: 'row' },
            h(LiveSpinner, { color: T.cyan }),
            h(Text, { color: T.textStrong }, ' '),
            h(LiveElapsed, { running, color: T.cyan }),
          )
          : (dirLabel ? h(Text, { color: T.cyan }, dirLabel) : null),
      ),
    ),
    h(Text, { color: T.subtle }, GLYPHS.rule.repeat(ruleW)),
  )
})

// ── Expressive, high-contrast Welcome canvas (geometric banner + keycaps) ───
const BANNER = [
  '█▀▀█ █▀▀▀ ▀▀█▀▀ █  █ █▀▀▀ █▀▀█',
  '█▀▀█ █▀▀    █   █▀▀█ █▀▀  █▄▄▀',
  '▀  ▀ ▀▀▀▀   ▀   ▀  ▀ ▀▀▀▀ ▀  ▀',
]

function KeyCap({ keys, label }) {
  return h(Box, { flexDirection: 'row', marginLeft: 1, marginRight: 1 },
    h(Text, { bold: true, color: T.textStrong, backgroundColor: T.surfaceActive }, ` ${keys} `),
    h(Text, { color: T.textSoft }, ` ${label}`),
  )
}

export const WelcomeView = memo(function WelcomeView({ modelName, mode, cwd, width = 80 }) {
  const badge = MODE_BADGE[mode] || MODE_BADGE.ask
  const dirLabel = shortCwd(cwd, Math.max(20, width - 20))
  const bannerColors = [T.cyan, T.accent, T.lavender]
  const showBanner = width >= 44

  return h(Box, {
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    flexGrow: 1,
    paddingY: 1,
  },
    showBanner
      ? h(Box, { flexDirection: 'column', alignItems: 'center', flexShrink: 0 },
        ...BANNER.map((line, i) => h(Text, { key: i, bold: true, color: bannerColors[i] }, line)),
      )
      : h(Text, { bold: true, color: T.accent }, '◆ AETHER'),
    h(Box, { marginTop: 1, flexDirection: 'row', flexShrink: 0 },
      h(Text, { bold: true, color: badge.fg, backgroundColor: badge.color }, ` ${badge.label} `),
      h(Text, { color: T.subtle }, '  '),
      h(Text, { bold: true, color: T.textStrong }, modelName || 'auto model'),
      dirLabel ? h(Text, { color: T.muted }, `  ${GLYPHS.dot}  `) : null,
      dirLabel ? h(Text, { color: T.cyan }, dirLabel) : null,
    ),
    h(Box, { marginTop: 1, flexDirection: 'row', flexShrink: 0 },
      h(KeyCap, { keys: '/', label: 'commands' }),
      h(KeyCap, { keys: '@', label: 'files' }),
      h(KeyCap, { keys: '!cmd', label: 'shell' }),
      h(KeyCap, { keys: '^P', label: 'palette' }),
    ),
    h(Box, { marginTop: 1, flexShrink: 0 },
      h(Text, { color: T.muted }, 'Shift+Tab approval  ·  Ctrl+B sidebar  ·  Ctrl+X leader  ·  ? help'),
    ),
  )
})

// ── Color-coded inline tool formatter ───────────────────────────────────────
const TOOL_META = {
  read_file: { label: 'Read', color: T.cyan },
  list_dir: { label: 'List', color: T.cyan },
  view_file: { label: 'Read', color: T.cyan },
  write_file: { label: 'Write', color: T.amber },
  edit_file: { label: 'Edit', color: T.amber },
  apply_patch: { label: 'Patch', color: T.amber },
  delete_file: { label: 'Delete', color: T.red },
  run_command: { label: 'Shell', color: T.green },
  grep_search: { label: 'Grep', color: T.lavender },
  glob: { label: 'Glob', color: T.lavender },
  find_files: { label: 'Find', color: T.lavender },
  search_web: { label: 'Search', color: T.lavender },
  todo_write: { label: 'Todo', color: T.peach },
  spawn_subagent: { label: 'Agent', color: T.accent },
  ask_user: { label: 'Ask', color: T.accent },
}

function getToolMeta(name) {
  return TOOL_META[name] || { label: name || 'Tool', color: T.peach }
}

function formatToolTarget(name, args = {}) {
  const a = args && typeof args === 'object' ? args : {}
  if (a.command) return truncateMid(String(a.command), 72)
  if (a.path || a.filePath || a.file_path) return truncateMid(String(a.path || a.filePath || a.file_path), 72)
  if (a.pattern) return truncateMid(`${a.pattern}${a.path ? ` in ${a.path}` : ''}`, 72)
  if (a.query) return truncateMid(String(a.query), 72)
  if (a.url) return truncateMid(String(a.url), 72)
  return truncateMid(summarizeArgs(a), 64)
}

function toolPreviewLine(card) {
  if (card.status === 'running') return ''
  const raw = String(card.summary || '').replace(/\r\n/g, '\n').trim()
  if (!raw) return ''
  const lines = raw.split('\n')
  if (card.status === 'error') return truncateMid(lines[0], 84)
  if (lines.length > 3) return `${truncateMid(lines[0], 56)}  (+${lines.length - 1} lines)`
  return truncateMid(lines.join('  '), 84)
}

export const DiffView = memo(function DiffView({ diff, maxLines = 40 }) {
  const rows = Array.isArray(diff) ? diff.slice(0, maxLines) : []
  const hidden = Array.isArray(diff) ? diff.length - rows.length : 0
  return h(Box, { flexDirection: 'column', marginLeft: 3, flexShrink: 0 },
    ...rows.map((d, i) => {
      const color = d.type === 'add' ? T.green : d.type === 'del' ? T.red : d.type === 'meta' ? T.cyan : T.muted
      const prefix = d.type === 'add' ? '+' : d.type === 'del' ? '-' : ' '
      return h(Text, { key: i, color }, `${prefix} ${d.line}`)
    }),
    hidden > 0 ? h(Text, { color: T.muted }, `… (${hidden} more lines)`) : null,
  )
})

export const ToolRow = memo(function ToolRow({ card, expanded, isLast = true }) {
  const isRun = card.status === 'running'
  const isErr = card.status === 'error'
  const meta = getToolMeta(card.name)
  const dotColor = isRun ? T.amber : isErr ? T.red : T.green
  const target = formatToolTarget(card.name, card.args)
  const preview = toolPreviewLine(card)
  const reviewable = card.status === 'done' && (card.snapshot || card.rollbackResult)
  const latency = card.latencyMs != null ? ` ${card.latencyMs}ms` : ''
  const branch = isLast ? GLYPHS.tree : GLYPHS.treeMid
  const trunk = isLast ? ' ' : GLYPHS.codeRail

  return h(Box, { flexDirection: 'column', paddingLeft: 2, flexShrink: 0 },
    h(Box, { flexDirection: 'row', flexShrink: 0 },
      h(Text, { color: T.subtle }, `${branch} `),
      isRun
        ? h(LiveSpinner, { color: T.amber, intervalMs: 120, frames: TOOL_FRAMES })
        : h(Text, { color: dotColor, bold: true }, isErr ? GLYPHS.toolErr : GLYPHS.toolOk),
      h(Text, { bold: true, color: isErr ? T.red : meta.color }, ` ${meta.label}`),
      target ? h(Text, { color: T.textSoft }, ` ${target}`) : null,
      latency ? h(Text, { color: T.muted }, latency) : null,
      expanded
        ? h(Text, { color: T.cyan }, '  [r: rollback · Esc: close]')
        : (reviewable ? h(Text, { color: T.cyan }, '  [v: diff]') : null),
    ),
    preview && !expanded
      ? h(Text, { color: isErr ? T.red : T.muted }, `${trunk}   ${GLYPHS.tree} ${preview}`)
      : null,
    card.rollbackResult
      ? h(Text, { color: card.rollbackResult.ok ? T.green : T.red },
        `${trunk}   ${GLYPHS.tree} rollback: ${card.rollbackResult.ok ? `restored (${card.rollbackResult.via})` : `failed (${card.rollbackResult.error || 'unknown'})`}`)
      : null,
    expanded && card.diff ? h(DiffView, { diff: card.diff }) : null,
  )
})

// ── Compact turn receipt strip (inspired by cli-kit receipt.js, 1-line) ─────
export const TurnReceipt = memo(function TurnReceipt({ toolCount = 0, totalMs = 0, usage }) {
  const parts = []
  if (toolCount > 0) parts.push(`${toolCount} tool${toolCount > 1 ? 's' : ''}`)
  if (totalMs > 0) parts.push(totalMs >= 1000 ? `${(totalMs / 1000).toFixed(1)}s` : `${totalMs}ms`)
  if (usage && (usage.input > 0 || usage.output > 0)) {
    parts.push(`${fmtTokens(usage.input)}→${fmtTokens(usage.output)} tok`)
  }
  if (!parts.length) return null
  return h(Box, { paddingLeft: 2, flexShrink: 0 },
    h(Text, { color: T.cyan }, `${GLYPHS.dot} `),
    h(Text, { color: T.muted }, parts.join(` ${GLYPHS.dot} `)),
  )
})

// ── Breathing-orb collapsible thinking row (cli-kit think.js style) ─────────
export const ThinkingRow = memo(function ThinkingRow({ thinking, running }) {
  if (!thinking || !thinking.text) return null
  const len = thinking.text.length
  const collapsed = !thinking.open
  if (collapsed) {
    return h(Box, { paddingLeft: 2, flexShrink: 0 },
      h(Text, { color: T.lavender, bold: true }, `${GLYPHS.thinkDone} Thought`),
      h(Text, { color: T.muted }, ` ${GLYPHS.dot} ${len} chars ${GLYPHS.dot} Enter to expand`),
    )
  }
  const normalized = thinking.text.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  const maxLines = 4
  const shown = lines.length > maxLines ? lines.slice(-maxLines) : lines
  const hiddenCount = lines.length - shown.length
  const truncated = len >= THINKING_BUFFER_LIMIT
  const label = running ? 'Thinking' : 'Thought'

  return h(Box, { flexDirection: 'column', paddingLeft: 2, flexShrink: 0 },
    h(Box, { flexDirection: 'row', flexShrink: 0 },
      running
        ? h(LiveSpinner, { color: T.lavender, intervalMs: 120, frames: THINK_FRAMES })
        : h(Text, { color: T.lavender, bold: true }, GLYPHS.thinkDone),
      h(Text, { color: T.lavender, bold: true }, ` ${label}`),
      running ? h(Box, { flexDirection: 'row' }, h(Text, { color: T.muted }, '  '), h(LiveElapsed, { running, color: T.muted })) : null,
      h(Text, { color: T.muted }, ` ${GLYPHS.dot} ${len} chars${truncated ? ' (tail)' : ''} ${GLYPHS.dot} Enter to fold`),
    ),
    hiddenCount > 0
      ? h(Text, { color: T.subtle }, `  ${GLYPHS.codeRail} … (${hiddenCount} earlier lines)`)
      : null,
    ...shown.map((line, i) => h(Text, { key: i, color: T.textSoft },
      `  ${GLYPHS.codeRail} ${line}`)),
  )
})

// ── Inline per-turn thinking block (dsh-tui / OpenCode style) ───────────────
export const InlineThinking = memo(function InlineThinking({ text, active = false, open = false, ms = null, maxLines = 4 }) {
  if (!text) return null
  const len = text.length
  const dur = Number.isFinite(ms) && ms >= 0
    ? (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`)
    : null
  const metaParts = [dur, `${len} chars`].filter(Boolean).join(` ${GLYPHS.dot} `)
  if (!open && !active) {
    return h(Box, { paddingLeft: 2, flexShrink: 0 },
      h(Text, { color: T.lavender, bold: true }, `${GLYPHS.thinkDone} Thought`),
      h(Text, { color: T.muted }, ` ${GLYPHS.dot} ${metaParts}`),
    )
  }
  const normalized = text.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  const shown = lines.length > maxLines ? lines.slice(-maxLines) : lines
  const hiddenCount = lines.length - shown.length
  return h(Box, { flexDirection: 'column', paddingLeft: 2, flexShrink: 0 },
    h(Box, { flexDirection: 'row', flexShrink: 0 },
      active
        ? h(LiveSpinner, { color: T.lavender, intervalMs: 140, frames: THINK_FRAMES })
        : h(Text, { color: T.lavender, bold: true }, GLYPHS.thinkDone),
      h(Text, { color: T.lavender, bold: true }, active ? ' Thinking' : ' Thought'),
      active ? h(Box, { flexDirection: 'row' }, h(Text, { color: T.muted }, ' '), h(LiveElapsed, { running: true, color: T.muted })) : null,
      h(Text, { color: T.muted }, ` ${GLYPHS.dot} ${metaParts}`),
    ),
    hiddenCount > 0
      ? h(Text, { color: T.subtle }, `  ${GLYPHS.codeRail} … (${hiddenCount} earlier lines)`)
      : null,
    ...shown.map((line, i) => h(Text, { key: i, color: T.textSoft },
      `  ${GLYPHS.codeRail} ${line}`)),
  )
})

// ── High-contrast message block (per-turn inline thinking + tools + reply) ──
export const MessageBlock = memo(function MessageBlock({
  msg,
  selected,
  expanded,
  width = 80,
  detailMode = 'compact',
  isStreaming = false,
}) {
  const isUser = msg.role === 'user'
  const isAssistant = msg.role === 'assistant'
  const rawText = String(msg.text || '')
  const isError = msg.role === 'system' && /^error|\[agent error:|!shell (?:blocked|denied)/i.test(rawText.trim())
  const isWarn = msg.role === 'system' && /未返回文本回复|超时|denied|blocked/i.test(rawText)
  const display = messageDisplay(rawText, expanded)
  const bg = selected ? T.surfaceActive : (isUser ? T.surface : undefined)
  const contentWidth = Math.max(24, width - 6)

  if (isUser) {
    const userLines = String(display || '').replace(/\r\n/g, '\n').split('\n')
    const isShell = userLines[0]?.startsWith('!') && userLines.length > 1
    return h(Box, {
      flexDirection: 'column',
      flexShrink: 0,
      marginTop: 1,
      paddingLeft: 1,
      paddingRight: 1,
      backgroundColor: bg,
    },
      ...userLines.map((line, i) => h(Box, { key: i, flexDirection: 'row', flexShrink: 0 },
        h(Text, { color: selected ? T.cyan : T.green, bold: true }, `${GLYPHS.userRail} `),
        h(Text, { color: isShell && i > 0 ? T.textSoft : T.textStrong, backgroundColor: bg }, line || ' '),
      )),
    )
  }

  if (isAssistant) {
    const thinkText = typeof msg.thinking === 'string' ? msg.thinking : ''
    const turnTools = Array.isArray(msg.toolCalls) ? msg.toolCalls : []
    const showDetails = detailMode !== 'hidden'
    const thinkOpen = detailMode === 'expanded' || Boolean(expanded)
    const maxThinkLines = (detailMode === 'expanded' || expanded) ? 10 : 4
    const maxToolsShown = detailMode === 'expanded' || expanded ? turnTools.length : 6
    const shownTools = turnTools.slice(-maxToolsShown)
    const hiddenTools = turnTools.length - shownTools.length
    const totalToolMs = turnTools.reduce((sum, c) => sum + (Number.isFinite(c?.latencyMs) ? c.latencyMs : 0), 0)

    const hasInlineThink = Boolean(showDetails && thinkText)
    const hasInlineTools = Boolean(showDetails && turnTools.length > 0)

    return h(Box, {
      flexDirection: 'column',
      flexShrink: 0,
      marginTop: 1,
      paddingLeft: 1,
      paddingRight: 1,
      backgroundColor: selected ? T.surfaceActive : undefined,
    },
      hasInlineThink
        ? h(InlineThinking, {
          text: thinkText,
          active: Boolean(isStreaming && msg.thinkingActive),
          open: thinkOpen,
          ms: msg.thinkingMs,
          maxLines: maxThinkLines,
        })
        : null,
      hasInlineTools
        ? h(Box, { flexDirection: 'column', flexShrink: 0, marginTop: hasInlineThink ? 0 : 0 },
          hiddenTools > 0
            ? h(Text, { color: T.muted }, `  ${GLYPHS.dot} ${hiddenTools} earlier tool call${hiddenTools > 1 ? 's' : ''}`)
            : null,
          ...shownTools.map((card, ti) => h(ToolRow, {
            key: `${card.name}-${ti}`,
            card,
            expanded: false,
            isLast: ti === shownTools.length - 1,
          })),
          !isStreaming && turnTools.length > 0
            ? h(TurnReceipt, { toolCount: turnTools.length, totalMs: totalToolMs })
            : null,
        )
        : null,
      !rawText
        ? (hasInlineThink || hasInlineTools
          ? null
          : h(Box, { flexDirection: 'row', flexShrink: 0 },
            h(LiveSpinner, { color: T.cyan }),
            h(Text, { color: T.textSoft }, ' thinking…'),
          ))
        : h(Box, { flexDirection: 'row', alignItems: 'flex-start', flexShrink: 0, marginTop: (hasInlineThink || hasInlineTools) ? 1 : 0 },
          h(Text, { color: T.accent, bold: true }, `${GLYPHS.assistant} `),
          h(Box, { flexDirection: 'column', flexGrow: 1, flexShrink: 1 },
            h(MarkdownView, { text: isStreaming ? `${display} ▍` : display, baseColor: T.text, maxWidth: contentWidth }),
          ),
        ),
    )
  }

  if (isError) {
    return h(Box, {
      flexDirection: 'row',
      flexShrink: 0,
      marginTop: 1,
      paddingLeft: 1,
      backgroundColor: selected ? T.surfaceActive : undefined,
    },
      h(Text, { color: T.red, bold: true }, `${GLYPHS.userRail} `),
      h(Text, { color: T.red }, display),
    )
  }

  if (isWarn) {
    return h(Box, {
      flexDirection: 'row',
      flexShrink: 0,
      marginTop: 1,
      paddingLeft: 1,
      backgroundColor: selected ? T.surfaceActive : undefined,
    },
      h(Text, { color: T.amber, bold: true }, `${GLYPHS.warn} `),
      h(Text, { color: T.amber }, display),
    )
  }

  return h(Box, {
    flexDirection: 'row',
    flexShrink: 0,
    paddingLeft: 2,
    backgroundColor: selected ? T.surfaceActive : undefined,
  },
    h(Text, { color: T.muted }, `${GLYPHS.dot} ${display}`),
  )
})

// ── Crisp rounded Composer (high-contrast border + safe multiline cursor) ───
export const Composer = memo(function Composer({ input, inputCursor, running, leaderArmed, steeringMode, width = 80 }) {
  const borderColor = steeringMode ? T.amber : (leaderArmed ? T.cyan : (running ? T.accent : T.subtle))
  const promptColor = steeringMode ? T.amber : (running ? T.cyan : T.green)
  const text = String(input || '')
  const cur = Math.max(0, Math.min(inputCursor || 0, text.length))

  let contentNode
  if (!text) {
    const placeholder = steeringMode
      ? 'Type follow-up instruction and press Enter…'
      : running
        ? 'Type to queue follow-up… (Enter or Tab)'
        : 'Ask anything…  (/ commands, @ files, ! shell)'
    contentNode = h(Text, { color: T.muted }, placeholder)
  } else {
    const before = text.slice(0, cur)
    const ch = text[cur]
    const after = text.slice(cur + 1)
    const cursorIsNewline = ch === '\n'
    const rendered = before + (cursorIsNewline ? '\u0000\n' : '') + (ch === undefined ? '\u0000' : (cursorIsNewline ? '' : `\u0001${ch}\u0002`)) + after
    const lines = rendered.split('\n')
    contentNode = h(Box, { flexDirection: 'column', flexGrow: 1 },
      ...lines.map((line, li) => {
        if (line.includes('\u0000')) {
          const [pre, post] = line.split('\u0000')
          return h(Text, { key: li, color: T.textStrong },
            pre,
            h(Text, { backgroundColor: T.cyan, color: T.badgeText }, ' '),
            post || '',
          )
        }
        if (line.includes('\u0001')) {
          const start = line.indexOf('\u0001')
          const end = line.indexOf('\u0002', start + 1)
          if (end > start) {
            return h(Text, { key: li, color: T.textStrong },
              line.slice(0, start),
              h(Text, { backgroundColor: T.cyan, color: T.badgeText }, line.slice(start + 1, end)),
              line.slice(end + 1),
            )
          }
        }
        return h(Text, { key: li, color: T.textStrong }, line || ' ')
      }),
    )
  }

  return h(Box, {
    flexShrink: 0,
    borderStyle: 'round',
    borderColor,
    paddingX: 1,
    flexDirection: 'row',
    width: Math.max(24, width),
  },
    h(Text, { color: promptColor, bold: true }, `${GLYPHS.prompt} `),
    h(Box, { flexGrow: 1, flexDirection: 'column' }, contentNode),
  )
})

// ── OMP / OpenCode powerline-clean footer bar with solid pill badges ────────
export const StatusLine = memo(function StatusLine({
  mode,
  approvalMode,
  modelName,
  effort,
  running,
  currentTool,
  todoCount,
  subagentCount,
  subagentRunning,
  estTokens,
  contextLimit,
  usage,
  statusLine,
  extra,
  leaderArmed,
  detailMode = 'compact',
  width = 80,
}) {
  const modeBadge = MODE_BADGE[mode] || MODE_BADGE.ask
  const apprBadge = APPROVAL_BADGE[approvalMode] || APPROVAL_BADGE.manual
  const gauge = buildGauge(estTokens, contextLimit, width >= 96 ? 10 : 6)

  const note = statusLine && statusLine !== 'idle' && statusLine !== 'running'
    ? truncateMid(statusLine, Math.max(14, Math.floor(width * 0.28)))
    : (extra || '')

  const leftItems = []
  leftItems.push(h(Text, { key: 'mode', bold: true, color: modeBadge.fg, backgroundColor: modeBadge.color }, ` ${modeBadge.label} `))
  if (approvalMode !== 'manual') {
    leftItems.push(h(Text, { key: 'ap-sp' }, ' '))
    leftItems.push(h(Text, { key: 'ap', bold: true, color: apprBadge.fg, backgroundColor: apprBadge.color }, ` ${apprBadge.label} `))
  }
  if (modelName) {
    leftItems.push(h(Text, { key: 'm-sp' }, ' '))
    leftItems.push(h(Text, { key: 'm', bold: true, color: T.cyan }, `${GLYPHS.assistant} ${truncateMid(modelName, 26)}`))
  }
  if (effort && effort !== 'medium') {
    leftItems.push(h(Text, { key: 'ef', color: T.peach }, ` · ${effort}`))
  }
  if (detailMode && detailMode !== 'compact') {
    leftItems.push(h(Text, { key: 'dm', color: detailMode === 'expanded' ? T.lavender : T.muted }, ` · ${detailMode}`))
  }
  if (running && currentTool) {
    const tMeta = getToolMeta(currentTool)
    leftItems.push(h(Text, { key: 't-sep', color: T.subtle }, ` ${GLYPHS.dot} `))
    leftItems.push(h(Text, { key: 't', bold: true, color: tMeta.color }, tMeta.label))
  }
  if (todoCount > 0) {
    leftItems.push(h(Text, { key: 'td', color: T.peach }, ` ${GLYPHS.dot} todo:${todoCount}`))
  }
  if (subagentCount > 0) {
    leftItems.push(h(Text, { key: 'sa', color: subagentRunning > 0 ? T.lavender : T.muted },
      ` ${GLYPHS.dot} ag:${subagentRunning > 0 ? `${subagentRunning}/${subagentCount}` : subagentCount}`))
  }

  const rightItems = []
  if (leaderArmed) {
    rightItems.push(h(Text, { key: 'lead', bold: true, color: T.cyan }, 'leader: m/n/l/g/r/e/q'))
  } else if (note) {
    rightItems.push(h(Text, { key: 'note', color: T.textSoft }, note))
  } else if (width >= 76) {
    rightItems.push(h(Text, { key: 'hint', color: T.muted }, width >= 104 ? '^O details · ^P cmds · ? help' : '^P cmds · ? help'))
  }
  if (usage && (usage.input > 0 || usage.output > 0) && width >= 92) {
    rightItems.push(h(Text, { key: 'u-sep', color: T.subtle }, ` ${GLYPHS.dot} `))
    rightItems.push(h(Text, { key: 'u', color: T.textSoft }, `${fmtTokens(usage.input)}/${fmtTokens(usage.output)}`))
  }
  rightItems.push(h(Text, { key: 'g-sep', color: T.subtle }, ` ${GLYPHS.dot} `))
  rightItems.push(h(Text, { key: 'g', bold: true, color: gauge.color }, gauge.text))

  return h(Box, {
    flexShrink: 0,
    justifyContent: 'space-between',
    paddingX: 1,
    width: Math.max(24, width),
  },
    h(Box, { flexDirection: 'row', flexShrink: 1 }, ...leftItems),
    h(Box, { flexDirection: 'row', flexShrink: 0 }, ...rightItems),
  )
})

// ── Embedded-title rounded modal shell (cli-kit allow.js / ask.js style) ────
// Saves 1 vertical row and gives every overlay a crisp, unified framed header:
//   ╭─ Commands ─────────────────────────── 11/34 · p2/4 ─╮
//   │ ...                                                 │
//   ╰─────────────────────────────────────────────────────╯
export function ModalShell({ title, hint, borderColor = T.accent, width, children }) {
  const w = Math.max(30, Number.isFinite(width) && width > 0 ? Math.floor(width) : 80)
  const inner = w - 2
  const titleStr = ` ${String(title || '')} `
  const hintStr = hint ? ` ${String(hint)} ` : ''
  const titleW = approxDisplayWidth(titleStr)
  const hintW = approxDisplayWidth(hintStr)
  const fillCount = Math.max(1, inner - 1 - titleW - hintW)
  const topLeft = `╭─`
  const topFill = GLYPHS.rule.repeat(fillCount)
  const topRight = `╮`

  return h(Box, {
    flexShrink: 0,
    flexDirection: 'column',
    width: w,
  },
    h(Box, { flexDirection: 'row', flexShrink: 0 },
      h(Text, { color: borderColor }, topLeft),
      h(Text, { bold: true, color: borderColor }, titleStr),
      h(Text, { color: borderColor }, topFill),
      hintStr ? h(Text, { color: T.muted }, hintStr) : null,
      h(Text, { color: borderColor }, topRight),
    ),
    h(Box, {
      flexDirection: 'column',
      borderStyle: 'round',
      borderTop: false,
      borderColor,
      paddingX: 1,
      flexShrink: 0,
      width: w,
    },
      ...(Array.isArray(children) ? children : [children]),
    ),
  )
}
