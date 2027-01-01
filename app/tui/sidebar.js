// ─────────────────────────────────────────────────────────────────────────────
// sidebar.js — TUI 右侧工作台侧边栏 + /subagents 子代理检视器（纯逻辑 + Ink 组件）
// Electron-free，纯 ESM + react.createElement（无 JSX）。
//
// 职责：
//   1. 布局计算（computeSidebarLayout）：终端 >= 100 列展示右侧栏，窄终端自动隐藏并给提示。
//   2. 会话 / 模型 / 模式 / Effort / 上下文占用百分比条（复用 contextInfo.js 估算器）。
//   3. 当前会话修改文件聚合（从 toolCalls / snapshot 提取路径与次数）。
//   4. 活跃与近期子代理列表格式化 + /subagents 交互式检视器（列表 / 完整输出详情）。
// ─────────────────────────────────────────────────────────────────────────────
import { createElement as h } from 'react'
import { Box, Text } from 'ink'
import { estimateMessagesTokens } from './contextInfo.js'
import { T } from './theme.js'

// 侧边栏展示的最小终端宽度（列）
export const SIDEBAR_MIN_COLUMNS = 100
export const SIDEBAR_MIN_WIDTH = 30
export const SIDEBAR_MAX_WIDTH = 42
export const SUBAGENT_OUTPUT_WINDOW = 18

// Shared design tokens from theme.js
const C = {
  primary: T.accent,
  assistant: T.text,
  tool: T.amber,
  error: T.red,
  dim: T.muted,
  bgHighlight: T.surfaceActive,
  warning: T.amber,
  success: T.green,
}

// 子代理状态视觉映射（克制终端符号，无 emoji）
export const SUBAGENT_STATUS_META = Object.freeze({
  running: Object.freeze({ icon: '●', label: 'RUN', color: C.primary }),
  queued: Object.freeze({ icon: '○', label: 'WAIT', color: C.dim }),
  done: Object.freeze({ icon: '✓', label: 'DONE', color: C.success }),
  error: Object.freeze({ icon: '✗', label: 'ERR', color: C.error }),
  cancelled: Object.freeze({ icon: '⊘', label: 'STOP', color: C.warning }),
})

// 修改文件的工具名集合（覆盖内置与扩展文件变更工具）
const MUTATING_FILE_TOOLS = new Set([
  'write_file',
  'edit_file',
  'apply_patch',
  'delete_file',
  'write',
  'edit',
  'patch',
  'create_file',
  'rename_file',
  'move_file',
])

// ── 字符串/数值格式化工具（纯函数）───────────────────────────────────────────

export function truncateText(str, maxLen = 40) {
  const clean = String(str ?? '').replace(/\s+/g, ' ').trim()
  if (maxLen <= 1) return clean.slice(0, Math.max(0, maxLen))
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen - 1)}…`
}

export function formatCompactTokens(n) {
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

// ── 布局计算（宽屏显示 / 窄屏自动隐藏并提示）─────────────────────────────────

/**
 * 计算侧边栏布局：仅当 sidebarOpen=true 且终端列数 >= SIDEBAR_MIN_COLUMNS 时显示。
 * 窄终端下 autoHidden=true 并返回非空 hint，供状态栏/底部提示。
 * @param {{ sidebarOpen?: boolean, columns?: number }} [opts]
 */
export function computeSidebarLayout({ sidebarOpen = false, columns = 80 } = {}) {
  const cols = Number.isFinite(columns) && columns > 0 ? Math.floor(columns) : 80
  if (!sidebarOpen) {
    return {
      visible: false,
      autoHidden: false,
      sidebarWidth: 0,
      mainWidth: cols,
      columns: cols,
      hint: null,
    }
  }
  if (cols < SIDEBAR_MIN_COLUMNS) {
    return {
      visible: false,
      autoHidden: true,
      sidebarWidth: 0,
      mainWidth: cols,
      columns: cols,
      hint: `侧边栏已自动隐藏 (需 ≥${SIDEBAR_MIN_COLUMNS} 列，当前 ${cols} 列 · Ctrl+B 关闭)`,
    }
  }
  const sidebarWidth = Math.max(
    SIDEBAR_MIN_WIDTH,
    Math.min(SIDEBAR_MAX_WIDTH, Math.floor(cols * 0.3)),
  )
  const mainWidth = Math.max(40, cols - sidebarWidth - 1)
  return {
    visible: true,
    autoHidden: false,
    sidebarWidth,
    mainWidth,
    columns: cols,
    hint: null,
  }
}

// ── Section 1: 会话 / 模型 / 模式 / Effort & 上下文占用条 ────────────────────

/**
 * 构建上下文占用百分比条（纯函数）。
 * @param {{ estTokens?: number, contextLimit?: number|null, width?: number }} [opts]
 */
export function formatContextBar({ estTokens = 0, contextLimit = null, width = 14 } = {}) {
  const barWidth = Math.max(4, Number.isFinite(width) ? Math.floor(width) : 14)
  const est = Number.isFinite(estTokens) && estTokens > 0 ? Math.floor(estTokens) : 0
  const limit = Number.isFinite(contextLimit) && contextLimit > 0 ? Math.floor(contextLimit) : null
  if (!limit) {
    const bar = `[${'░'.repeat(barWidth)}]`
    return {
      pct: null,
      bar,
      level: 'normal',
      label: `${bar} — (${formatCompactTokens(est)})`,
    }
  }
  const rawPct = Math.round((est / limit) * 100)
  const clampedPct = Math.max(0, Math.min(100, rawPct))
  const filled = Math.round((clampedPct / 100) * barWidth)
  const bar = `[${'█'.repeat(filled)}${'░'.repeat(Math.max(0, barWidth - filled))}]`
  const level = rawPct >= 85 ? 'error' : rawPct >= 65 ? 'warning' : 'normal'
  return {
    pct: rawPct,
    bar,
    level,
    label: `${bar} ${rawPct}% (${formatCompactTokens(est)}/${formatCompactTokens(limit)})`,
  }
}

/**
 * 组装侧边栏 Section 1 会话与上下文摘要（复用 contextInfo.js 估算器）。
 * @param {{ state?: object, contextLimit?: number|null, estTokens?: number|null, barWidth?: number }} [opts]
 */
export function buildSessionSummary({ state = {}, contextLimit = null, estTokens = null, barWidth = 12 } = {}) {
  const s = state || {}
  const messages = Array.isArray(s.messages) ? s.messages : []
  const uaCount = messages.filter((m) => m && (m.role === 'user' || m.role === 'assistant')).length
  const tokens = Number.isFinite(estTokens) ? estTokens : estimateMessagesTokens(messages)
  const sid = s.dbSessionId ?? s.currentSessionId ?? null
  const sessionRow = sid != null && Array.isArray(s.sessions)
    ? s.sessions.find((row) => row && row.id === sid)
    : null
  const sessionLabel = sid != null ? `#${sid}` : '(new)'
  const sessionTitle = sessionRow && sessionRow.title ? truncateText(sessionRow.title, 22) : ''
  const u = s.usage || {}
  return {
    sessionId: sid,
    sessionLabel,
    sessionTitle,
    model: s.modelName || '(auto)',
    mode: s.mode || 'ask',
    approvalMode: s.approvalMode || 'manual',
    effort: s.effort || 'medium',
    messageCount: uaCount,
    estTokens: tokens,
    contextLimit: Number.isFinite(contextLimit) && contextLimit > 0 ? contextLimit : null,
    contextBar: formatContextBar({ estTokens: tokens, contextLimit, width: barWidth }),
    usage: {
      input: Number.isFinite(u.input) ? u.input : 0,
      output: Number.isFinite(u.output) ? u.output : 0,
    },
  }
}

// ── Section 2: 当前会话修改文件聚合 ──────────────────────────────────────────

function normalizeDisplayPath(filePath, cwd = '') {
  const raw = String(filePath || '').trim()
  if (!raw) return ''
  const norm = raw.replace(/\\/g, '/')
  if (cwd) {
    const normCwd = String(cwd).replace(/\\/g, '/').replace(/\/+$/, '')
    if (normCwd && norm.toLowerCase().startsWith(`${normCwd.toLowerCase()}/`)) {
      return norm.slice(normCwd.length + 1)
    }
  }
  return norm.replace(/^\.\//, '')
}

function extractPathsFromPatch(patchText) {
  const out = []
  const s = String(patchText || '')
  if (!s) return out
  const lines = s.split(/\r?\n/)
  for (const line of lines) {
    const m1 = line.match(/^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(.+)$/)
    if (m1 && m1[1]) {
      out.push(m1[1].trim())
      continue
    }
    const m2 = line.match(/^\+\+\+\s+(?:b\/)?(.+)$/)
    if (m2 && m2[1] && m2[1].trim() !== '/dev/null') {
      out.push(m2[1].trim())
    }
  }
  return out
}

function extractCardModifiedPaths(card) {
  if (!card || typeof card !== 'object') return []
  const name = String(card.name || '').trim()
  const hasSnapshot = Boolean(card.snapshot && card.snapshot.path)
  if (!MUTATING_FILE_TOOLS.has(name) && !hasSnapshot) return []
  // 失败的工具调用未真正修改文件，不计入变更列表
  if (card.status === 'error') return []

  const paths = []
  if (hasSnapshot) paths.push(String(card.snapshot.path))

  const args = card.args && typeof card.args === 'object' ? card.args : {}
  const direct = args.path || args.filePath || args.file_path || args.target || args.destination
  if (typeof direct === 'string' && direct.trim()) {
    paths.push(direct.trim())
  }
  if ((name === 'apply_patch' || name === 'patch') && (args.patch || args.input || args.diff)) {
    paths.push(...extractPathsFromPatch(args.patch || args.input || args.diff))
  }
  // 单张卡内部去重（防止 snapshot.path 与 args.path 重复计数）
  const seen = new Set()
  const unique = []
  for (const p of paths) {
    const key = String(p).replace(/\\/g, '/')
    if (!key || seen.has(key)) continue
    seen.add(key)
    unique.push(p)
  }
  return unique
}

/**
 * 从 toolCalls / snapshot 提取当前会话修改过的文件与次数（纯函数，最近修改在前）。
 * @param {Array<object>} toolCalls
 * @param {string} [cwd]
 * @returns {Array<{ path: string, displayPath: string, count: number, lastTool: string, status: string, hasSnapshot: boolean, rolledBack: boolean }>}
 */
export function extractModifiedFiles(toolCalls, cwd = '') {
  if (!Array.isArray(toolCalls) || toolCalls.length === 0) return []
  const byKey = new Map()
  let seq = 0
  for (const card of toolCalls) {
    const paths = extractCardModifiedPaths(card)
    if (!paths.length) continue
    // 单张工具卡内按归一化路径去重：防止 snapshot.path（绝对）与 args.path（相对）重复计次
    const cardSeen = new Set()
    for (const rawPath of paths) {
      const displayPath = normalizeDisplayPath(rawPath, cwd)
      if (!displayPath) continue
      const key = displayPath.toLowerCase()
      if (cardSeen.has(key)) continue
      cardSeen.add(key)
      const existing = byKey.get(key)
      const rolledBack = Boolean(card.rollbackResult && card.rollbackResult.ok)
      const hasSnapshot = Boolean(card.snapshot)
      seq += 1
      if (existing) {
        existing.count += 1
        existing.lastTool = card.name || existing.lastTool
        existing.status = card.status || existing.status
        existing.hasSnapshot = existing.hasSnapshot || hasSnapshot
        existing.rolledBack = rolledBack
        existing._seq = seq
      } else {
        byKey.set(key, {
          path: rawPath,
          displayPath,
          count: 1,
          lastTool: card.name || 'edit',
          status: card.status || 'done',
          hasSnapshot,
          rolledBack,
          _seq: seq,
        })
      }
    }
  }
  return [...byKey.values()]
    .sort((a, b) => b._seq - a._seq)
    .map(({ _seq, ...rest }) => rest)
}

/**
 * 汇总修改文件列表及计数（文件数 + 修改总次数）。
 * @param {Array<object>} toolCalls
 * @param {string} [cwd]
 */
export function summarizeModifiedFiles(toolCalls, cwd = '') {
  const files = extractModifiedFiles(toolCalls, cwd)
  const editCount = files.reduce((sum, f) => sum + f.count, 0)
  return { files, fileCount: files.length, editCount }
}

// ── Section 3: 子代理列表格式化 & /subagents 检视器纯逻辑 ────────────────────

export function normalizeSubagentStatus(status) {
  const s = String(status || '').toLowerCase()
  if (s === 'running' || s === 'active' || s === 'in_progress') return 'running'
  if (s === 'queued' || s === 'pending' || s === 'waiting') return 'queued'
  if (s === 'done' || s === 'completed' || s === 'success') return 'done'
  if (s === 'error' || s === 'failed' || s === 'timeout') return 'error'
  if (s === 'cancelled' || s === 'canceled' || s === 'aborted' || s === 'stopped') return 'cancelled'
  return 'running'
}

/**
 * 格式化子代理耗时（优先终态 latencyMs，运行中用 now - startedAt）。
 * @param {object} subagent
 * @param {number} [now]
 */
export function formatSubagentElapsed(subagent, now = Date.now()) {
  if (!subagent || typeof subagent !== 'object') return '—'
  const status = normalizeSubagentStatus(subagent.status)
  const isTerminal = status === 'done' || status === 'error' || status === 'cancelled'
  let ms = null
  if (isTerminal && Number.isFinite(subagent.latencyMs) && subagent.latencyMs >= 0) {
    ms = subagent.latencyMs
  } else if (Number.isFinite(subagent.startedAt)) {
    const end = isTerminal && Number.isFinite(subagent.finishedAt) ? subagent.finishedAt : now
    ms = Math.max(0, end - subagent.startedAt)
  } else if (Number.isFinite(subagent.latencyMs) && subagent.latencyMs >= 0) {
    ms = subagent.latencyMs
  }
  if (ms == null) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  const sec = ms / 1000
  if (sec < 10) return `${sec.toFixed(1)}s`
  const wholeSec = Math.floor(sec)
  if (wholeSec < 60) return `${wholeSec}s`
  const m = Math.floor(wholeSec / 60)
  const r = wholeSec % 60
  if (m < 60) return `${m}m ${String(r).padStart(2, '0')}s`
  const hrs = Math.floor(m / 60)
  return `${hrs}h ${String(m % 60).padStart(2, '0')}m`
}

/**
 * 子代理展示排序：活跃（running/queued）置顶，其余按最近更新时间倒序。
 * 纯函数，不修改原数组。
 * @param {Array<object>} subagents
 */
export function sortSubagentsForDisplay(subagents) {
  if (!Array.isArray(subagents) || subagents.length === 0) return []
  const rank = (s) => {
    const st = normalizeSubagentStatus(s?.status)
    if (st === 'running') return 0
    if (st === 'queued') return 1
    return 2
  }
  return subagents
    .filter((s) => s && typeof s === 'object' && s.id)
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const ra = rank(a.item)
      const rb = rank(b.item)
      if (ra !== rb) return ra - rb
      const ta = Number.isFinite(a.item.updatedAt) ? a.item.updatedAt : (Number.isFinite(a.item.startedAt) ? a.item.startedAt : 0)
      const tb = Number.isFinite(b.item.updatedAt) ? b.item.updatedAt : (Number.isFinite(b.item.startedAt) ? b.item.startedAt : 0)
      if (tb !== ta) return tb - ta
      return b.idx - a.idx
    })
    .map((x) => x.item)
}

/**
 * 格式化单条子代理摘要行（供侧边栏与 /subagents 列表复用）。
 * @param {object} subagent
 * @param {{ maxWidth?: number, now?: number, tick?: string|null }} [opts]
 */
export function formatSubagentRow(subagent, { maxWidth = 32, now = Date.now(), tick = null } = {}) {
  const s = subagent || {}
  const status = normalizeSubagentStatus(s.status)
  const meta = SUBAGENT_STATUS_META[status] || SUBAGENT_STATUS_META.running
  const icon = status === 'running' && tick ? tick : meta.icon
  const role = s.role ? String(s.role).trim() : ''
  const name = s.name ? String(s.name).trim() : ''
  const title = role && name && role.toLowerCase() !== name.toLowerCase()
    ? `${role}/${name}`
    : (name || role || String(s.id || 'subagent'))
  const elapsed = formatSubagentElapsed(s, now)
  const detailRaw = (status === 'running' && s.currentTool)
    ? `tool:${s.currentTool}`
    : (status === 'error' && s.error)
      ? `err: ${s.error}`
      : (s.summary || s.task || (s.currentTool ? `tool:${s.currentTool}` : ''))
  const budgetTitle = Math.max(8, maxWidth - elapsed.length - 4)
  const shortTitle = truncateText(title, budgetTitle)
  const detail = truncateText(detailRaw, Math.max(8, maxWidth - 2))
  return {
    id: String(s.id || ''),
    status,
    icon,
    statusLabel: meta.label,
    color: meta.color,
    title: shortTitle,
    fullTitle: title,
    detail,
    elapsed,
    line: `${icon} ${shortTitle} (${elapsed})`,
  }
}

/**
 * 格式化单个子代理的完整详情（供 /subagents Enter 详情视图）。
 * @param {object} subagent
 * @param {{ now?: number }} [opts]
 */
export function formatSubagentDetail(subagent, { now = Date.now() } = {}) {
  const s = subagent || {}
  const status = normalizeSubagentStatus(s.status)
  const meta = SUBAGENT_STATUS_META[status] || SUBAGENT_STATUS_META.running
  const role = s.role ? String(s.role).trim() : ''
  const name = s.name ? String(s.name).trim() : ''
  const title = role && name && role.toLowerCase() !== name.toLowerCase()
    ? `${role}/${name}`
    : (name || role || String(s.id || 'subagent'))
  const elapsed = formatSubagentElapsed(s, now)
  const metaLines = [
    `status: ${status} (${meta.label}) · elapsed: ${elapsed}${Number.isFinite(s.toolCount) && s.toolCount > 0 ? ` · tools: ${s.toolCount}` : ''}`,
  ]
  if (s.task) metaLines.push(`task: ${truncateText(s.task, 120)}`)
  if (s.currentTool) metaLines.push(`current tool: ${s.currentTool}`)
  if (s.childSessionId != null) metaLines.push(`child session: #${s.childSessionId}`)
  if (s.error) metaLines.push(`error: ${String(s.error)}`)

  const rawOutput = typeof s.output === 'string' && s.output.trim()
    ? s.output
    : (typeof s.summary === 'string' && s.summary.trim() ? s.summary : '')
  const outputLines = rawOutput
    ? rawOutput.replace(/\r\n/g, '\n').split('\n')
    : ['(暂无输出 / no output yet)']

  return {
    id: String(s.id || ''),
    header: `${meta.icon} [${meta.label}] ${title} (${s.id || 'unknown'})`,
    status,
    statusMeta: meta,
    metaLines,
    outputLines,
  }
}

// ── /subagents 检视器纯导航状态机 ────────────────────────────────────────────

/**
 * 创建 /subagents 检视器初始状态。若指定 subagentId 且存在，则直接进入其详情视图。
 * @param {string|null} [subagentId]
 * @param {Array<object>} [subagents]
 */
export function createSubagentOverlayState(subagentId = null, subagents = []) {
  const ordered = sortSubagentsForDisplay(subagents)
  if (subagentId) {
    const q = String(subagentId).trim()
    const matchIdx = ordered.findIndex((s) => String(s.id) === q || String(s.name || '') === q)
    if (matchIdx >= 0) {
      return { idx: matchIdx, selectedId: String(ordered[matchIdx].id), scrollOffset: 0 }
    }
  }
  return { idx: 0, selectedId: null, scrollOffset: 0 }
}

/**
 * 纯函数导航步进：驱动 /subagents 列表选择、详情展开、输出滚动与关闭。
 * @param {{ idx: number, selectedId: string|null, scrollOffset: number }|null} overlay
 * @param {'up'|'down'|'pageup'|'pagedown'|'enter'|'back'|'close'} action
 * @param {Array<object>} [subagents]
 * @param {number} [maxVisibleLines]
 */
export function stepSubagentOverlay(overlay, action, subagents = [], maxVisibleLines = SUBAGENT_OUTPUT_WINDOW) {
  if (!overlay) return null
  if (action === 'close') return null

  const ordered = sortSubagentsForDisplay(subagents)
  const selected = overlay.selectedId
    ? ordered.find((s) => String(s.id) === String(overlay.selectedId)) || null
    : null

  // 详情视图
  if (overlay.selectedId && selected) {
    if (action === 'back' || action === 'enter') {
      return { ...overlay, selectedId: null, scrollOffset: 0 }
    }
    const detail = formatSubagentDetail(selected)
    const maxScroll = Math.max(0, detail.outputLines.length - Math.max(1, maxVisibleLines))
    const cur = Math.min(maxScroll, Math.max(0, overlay.scrollOffset || 0))
    if (action === 'up') return { ...overlay, scrollOffset: Math.max(0, cur - 1) }
    if (action === 'down') return { ...overlay, scrollOffset: Math.min(maxScroll, cur + 1) }
    if (action === 'pageup') return { ...overlay, scrollOffset: Math.max(0, cur - 10) }
    if (action === 'pagedown') return { ...overlay, scrollOffset: Math.min(maxScroll, cur + 10) }
    return overlay
  }

  // 选中项已不存在时自动退回列表态
  const base = overlay.selectedId ? { ...overlay, selectedId: null, scrollOffset: 0 } : overlay
  const len = ordered.length
  if (len === 0) {
    return { idx: 0, selectedId: null, scrollOffset: 0 }
  }
  const safeIdx = Math.max(0, Math.min(base.idx || 0, len - 1))
  if (action === 'up') {
    return { ...base, idx: (safeIdx - 1 + len) % len }
  }
  if (action === 'down') {
    return { ...base, idx: (safeIdx + 1) % len }
  }
  if (action === 'enter') {
    const target = ordered[safeIdx]
    return target ? { ...base, idx: safeIdx, selectedId: String(target.id), scrollOffset: 0 } : base
  }
  return base
}

// ── Ink 组件（纯 react.createElement，无 JSX）────────────────────────────────

function SectionHeader({ title, right }) {
  return h(Box, { justifyContent: 'space-between', marginTop: 1 },
    h(Text, { bold: true, color: C.primary }, title),
    right ? h(Text, { color: C.dim }, right) : null,
  )
}

/**
 * TUI 右侧工作台侧边栏组件：
 *   - 仅当 state.sidebarOpen && columns >= 100 时渲染；否则返回 null。
 *   - 分区：Session/Model/Mode/Effort + Context 条 / Modified Files / Live & Recent Subagents。
 */
export function SidebarPanel({ state = {}, columns = 80, contextLimit = null, estTokens = null, cwd = '', tick = null, now = Date.now() }) {
  const layout = computeSidebarLayout({ sidebarOpen: Boolean(state.sidebarOpen), columns })
  if (!layout.visible) return null

  const innerWidth = Math.max(20, layout.sidebarWidth - 4)
  const barWidth = Math.max(8, Math.min(14, innerWidth - 18))
  const session = buildSessionSummary({ state, contextLimit, estTokens, barWidth })
  const mod = summarizeModifiedFiles(state.toolCalls, cwd)
  const orderedSubagents = sortSubagentsForDisplay(state.subagents)
  const runningSubagents = orderedSubagents.filter((s) => normalizeSubagentStatus(s.status) === 'running').length

  const ctxColor = session.contextBar.level === 'error'
    ? C.error
    : session.contextBar.level === 'warning'
      ? C.warning
      : C.success

  const maxFilesShown = 6
  const maxSubagentsShown = 6

  return h(Box, {
    width: layout.sidebarWidth,
    flexShrink: 0,
    flexDirection: 'column',
    borderStyle: 'round',
    borderColor: T.subtle,
    paddingX: 1,
    marginLeft: 1,
  },
    h(Box, { justifyContent: 'space-between' },
      h(Text, { bold: true, color: C.primary }, 'SIDEBAR'),
      h(Text, { color: C.dim }, 'Ctrl+B'),
    ),

    // Section 1: Session / Model / Mode / Effort & Context %
    h(SectionHeader, { title: 'SESSION', right: session.sessionLabel }),
    session.sessionTitle
      ? h(Text, { color: C.assistant }, truncateText(session.sessionTitle, innerWidth))
      : null,
    h(Text, { color: C.assistant }, truncateText(`model: ${session.model}`, innerWidth)),
    h(Text, { color: C.dim }, truncateText(`mode: ${session.mode} · ${session.approvalMode}`, innerWidth)),
    h(Text, { color: C.dim }, truncateText(`effort: ${session.effort} · msgs: ${session.messageCount}`, innerWidth)),
    h(Text, { color: ctxColor }, truncateText(`ctx ${session.contextBar.label}`, innerWidth)),
    (session.usage.input > 0 || session.usage.output > 0)
      ? h(Text, { color: C.dim }, truncateText(`tok in/out: ${formatCompactTokens(session.usage.input)}/${formatCompactTokens(session.usage.output)}`, innerWidth))
      : null,

    // Section 2: Modified Files
    h(SectionHeader, {
      title: 'MODIFIED FILES',
      right: mod.fileCount > 0 ? `${mod.fileCount} (${mod.editCount})` : '0',
    }),
    mod.fileCount === 0
      ? h(Text, { color: C.dim }, '  (none)')
      : [
        ...mod.files.slice(0, maxFilesShown).map((f) => {
          const suffix = `${f.count > 1 ? ` ×${f.count}` : ''}${f.rolledBack ? ' [reverted]' : ''}`
          const pathBudget = Math.max(8, innerWidth - suffix.length - 4)
          return h(Text, {
            key: f.displayPath,
            color: f.rolledBack ? C.dim : (f.status === 'running' ? C.tool : C.assistant),
          }, `  M ${truncateText(f.displayPath, pathBudget)}${suffix}`)
        }),
        mod.fileCount > maxFilesShown
          ? h(Text, { key: '__more_files', color: C.dim }, `  … +${mod.fileCount - maxFilesShown} more`)
          : null,
      ],

    // Section 3: Live & Recent Subagents
    h(SectionHeader, {
      title: 'SUBAGENTS',
      right: runningSubagents > 0 ? `${runningSubagents}/${orderedSubagents.length}` : String(orderedSubagents.length),
    }),
    orderedSubagents.length === 0
      ? h(Text, { color: C.dim }, '  (none)')
      : [
        ...orderedSubagents.slice(0, maxSubagentsShown).map((sa) => {
          const row = formatSubagentRow(sa, { maxWidth: innerWidth, now, tick })
          return h(Box, { key: row.id, flexDirection: 'column' },
            h(Text, { color: row.color }, row.line),
            row.detail ? h(Text, { color: C.dim }, `  ${truncateText(row.detail, Math.max(8, innerWidth - 2))}`) : null,
          )
        }),
        orderedSubagents.length > maxSubagentsShown
          ? h(Text, { key: '__more_sa', color: C.dim }, `  … +${orderedSubagents.length - maxSubagentsShown} more`)
          : null,
      ],
    h(Box, { marginTop: 1 },
      h(Text, { color: C.dim, wrap: 'truncate' }, '/subagents 检视 · /sidebar 切换'),
    ),
  )
}

/**
 * /subagents 交互式子代理检视器浮层（列表视图 + Enter 查看完整输出详情视图）。
 */
export function SubagentOverlay({ subagents = [], overlay = null, now = Date.now(), tick = null }) {
  if (!overlay) return null
  const ordered = sortSubagentsForDisplay(subagents)
  const selected = overlay.selectedId
    ? ordered.find((s) => String(s.id) === String(overlay.selectedId)) || null
    : null

  // 详情视图
  if (selected) {
    const detail = formatSubagentDetail(selected, { now })
    const totalLines = detail.outputLines.length
    const maxScroll = Math.max(0, totalLines - SUBAGENT_OUTPUT_WINDOW)
    const start = Math.min(maxScroll, Math.max(0, overlay.scrollOffset || 0))
    const visibleLines = detail.outputLines.slice(start, start + SUBAGENT_OUTPUT_WINDOW)

    return h(Box, {
      marginTop: 1,
      borderStyle: 'single',
      borderColor: detail.statusMeta.color,
      paddingX: 1,
      flexDirection: 'column',
    },
      h(Text, { bold: true, color: detail.statusMeta.color }, detail.header),
      ...detail.metaLines.map((line, i) => h(Text, { key: `m-${i}`, color: C.dim }, `  ${line}`)),
      h(Box, { marginTop: 1 },
        h(Text, { bold: true, color: C.assistant }, 'output:'),
      ),
      ...visibleLines.map((line, i) => h(Text, { key: `o-${start + i}`, color: C.assistant }, `  ${line}`)),
      totalLines > SUBAGENT_OUTPUT_WINDOW
        ? h(Text, { color: C.dim }, `  … 行 ${start + 1}-${Math.min(totalLines, start + SUBAGENT_OUTPUT_WINDOW)} / 共 ${totalLines} 行`)
        : null,
      h(Text, { color: C.dim }, '  ↑↓/PgUp/PgDn 滚动 · Backspace/Enter 返回列表 · Esc 关闭'),
    )
  }

  // 列表视图
  const runningCount = ordered.filter((s) => normalizeSubagentStatus(s.status) === 'running').length
  const W = 10
  const safeIdx = ordered.length ? Math.min(overlay.idx || 0, ordered.length - 1) : 0
  const start = Math.max(0, Math.min(safeIdx - Math.floor(W / 2), Math.max(0, ordered.length - W)))
  const visible = ordered.slice(start, start + W)

  return h(Box, {
    marginTop: 1,
    borderStyle: 'single',
    borderColor: C.primary,
    paddingX: 1,
    flexDirection: 'column',
  },
    h(Text, { bold: true, color: C.primary },
      `Subagents (${ordered.length}${runningCount ? ` · ${runningCount} running` : ''})`),
    ordered.length === 0
      ? h(Text, { color: C.dim }, '  暂无子代理记录 — agent 派发子代理后将在此实时显示')
      : visible.map((sa, vi) => {
        const realIdx = start + vi
        const isSelected = realIdx === safeIdx
        const row = formatSubagentRow(sa, { maxWidth: 68, now, tick })
        const label = `${row.icon} [${row.statusLabel}] ${row.fullTitle} (${row.elapsed})${row.detail ? ` — ${truncateText(row.detail, 36)}` : ''}`
        return h(Text, {
          key: row.id,
          color: isSelected ? C.primary : row.color,
          backgroundColor: isSelected ? C.bgHighlight : undefined,
        }, `  ${isSelected ? '❯ ' : '  '}${label}`)
      }),
    ordered.length > W
      ? h(Text, { color: C.dim }, `  … 共 ${ordered.length} 个，显示 ${start + 1}-${start + visible.length}`)
      : null,
    h(Text, { color: C.dim }, '  ↑↓ 选择 · Enter 查看完整输出/状态 · Esc 关闭'),
  )
}
