// ─────────────────────────────────────────────────────────────────────────────
// tuiSidebar.test.js — TUI 右侧边栏 & /subagents 子代理检视器单测
// 覆盖：布局计算、会话/文件/子代理纯格式化、斜杠命令解析、reducer 状态迁移、
// runSession 事件转发、Ctrl+B 快捷键、SubagentOverlay 键盘导航与 Ink 渲染。
// ─────────────────────────────────────────────────────────────────────────────
import { describe, it, expect, vi } from 'vitest'
import Module, { createRequire } from 'module'
// h 与 ink 同源（tui/node_modules），避免根目录 React 版本漂移导致双实例冲突（同 test/tui/toolCards.test.js）
import { createElement as h } from '../tui/node_modules/react/index.js'
import { renderToString } from '../tui/node_modules/ink/build/index.js'
import {
  SIDEBAR_MIN_COLUMNS,
  computeSidebarLayout,
  formatCompactTokens,
  formatContextBar,
  buildSessionSummary,
  extractModifiedFiles,
  summarizeModifiedFiles,
  formatSubagentElapsed,
  sortSubagentsForDisplay,
  formatSubagentRow,
  formatSubagentDetail,
  createSubagentOverlayState,
  stepSubagentOverlay,
  SidebarPanel,
  SubagentOverlay,
} from '../tui/sidebar.js'
import { parseSessionCommand, SLASH_COMMANDS } from '../tui/sessionCommands.js'
import { tuiReducer, initialTuiState, summarizeState, SUBAGENT_HISTORY_LIMIT } from '../tui/reducer.js'
import { normalizeKey, resolveMode, dispatchKey } from '../tui/keyHandlers.js'
import { runSession } from '../tui/runSession.js'

describe('computeSidebarLayout — 宽度阈值与窄终端自动隐藏', () => {
  it('sidebarOpen=false 时始终隐藏且无 autoHidden 提示', () => {
    expect(computeSidebarLayout({ sidebarOpen: false, columns: 140 })).toEqual({
      visible: false,
      autoHidden: false,
      sidebarWidth: 0,
      mainWidth: 140,
      columns: 140,
      hint: null,
    })
  })

  it(`columns < ${SIDEBAR_MIN_COLUMNS} 时自动隐藏并返回中文提示`, () => {
    const r = computeSidebarLayout({ sidebarOpen: true, columns: 99 })
    expect(r.visible).toBe(false)
    expect(r.autoHidden).toBe(true)
    expect(r.sidebarWidth).toBe(0)
    expect(r.mainWidth).toBe(99)
    expect(r.hint).toMatch(/100/)
    expect(r.hint).toMatch(/99/)
  })

  it(`columns >= ${SIDEBAR_MIN_COLUMNS} 且打开时显示右侧栏，且主栏+侧栏不超宽`, () => {
    for (const cols of [100, 120, 160, 220]) {
      const r = computeSidebarLayout({ sidebarOpen: true, columns: cols })
      expect(r.visible).toBe(true)
      expect(r.autoHidden).toBe(false)
      expect(r.hint).toBeNull()
      expect(r.sidebarWidth).toBeGreaterThanOrEqual(30)
      expect(r.sidebarWidth).toBeLessThanOrEqual(42)
      expect(r.mainWidth + r.sidebarWidth + 1).toBeLessThanOrEqual(cols)
    }
  })

  it('非法/缺省 columns 安全回退 80（窄屏自动隐藏）', () => {
    const r = computeSidebarLayout({ sidebarOpen: true, columns: undefined })
    expect(r.columns).toBe(80)
    expect(r.autoHidden).toBe(true)
    expect(r.visible).toBe(false)
  })
})

describe('Section 1 — 上下文占用百分比条与会话摘要', () => {
  it('formatCompactTokens 正确缩写数值', () => {
    expect(formatCompactTokens(0)).toBe('0')
    expect(formatCompactTokens(-5)).toBe('0')
    expect(formatCompactTokens(420)).toBe('420')
    expect(formatCompactTokens(1500)).toBe('1.5k')
    expect(formatCompactTokens(12000)).toBe('12k')
    expect(formatCompactTokens(128000)).toBe('128k')
    expect(formatCompactTokens(1500000)).toBe('1.5M')
  })

  it('formatContextBar 按百分比分级（normal / warning / error）与缺失上限兜底', () => {
    const normal = formatContextBar({ estTokens: 25000, contextLimit: 100000, width: 10 })
    expect(normal.pct).toBe(25)
    expect(normal.level).toBe('normal')
    expect(normal.bar).toMatch(/^\[█+░+\]$/)
    expect(normal.label).toContain('25%')

    const warn = formatContextBar({ estTokens: 70000, contextLimit: 100000, width: 10 })
    expect(warn.level).toBe('warning')

    const err = formatContextBar({ estTokens: 110000, contextLimit: 100000, width: 10 })
    expect(err.pct).toBe(110)
    expect(err.level).toBe('error')
    expect(err.bar).toBe('[██████████]')

    const noLimit = formatContextBar({ estTokens: 3200, contextLimit: null, width: 8 })
    expect(noLimit.pct).toBeNull()
    expect(noLimit.label).toContain('—')
    expect(noLimit.label).toContain('3.2k')
  })

  it('buildSessionSummary 复用消息估算并汇总会话元信息', () => {
    const state = {
      ...initialTuiState,
      dbSessionId: 42,
      sessions: [{ id: 42, title: 'Refactor TUI sidebar layout' }],
      modelName: 'gpt-4o',
      mode: 'auto',
      approvalMode: 'auto-edits',
      effort: 'high',
      usage: { input: 2400, output: 1200 },
      messages: [
        { id: 1, role: 'user', text: 'hello world' },
        { id: 2, role: 'system', text: 'ignored system notice' },
        { id: 3, role: 'assistant', text: 'hi there, let us inspect the code' },
      ],
    }
    const sum = buildSessionSummary({ state, contextLimit: 128000 })
    expect(sum.sessionLabel).toBe('#42')
    expect(sum.sessionTitle).toContain('Refactor TUI')
    expect(sum.model).toBe('gpt-4o')
    expect(sum.mode).toBe('auto')
    expect(sum.approvalMode).toBe('auto-edits')
    expect(sum.effort).toBe('high')
    expect(sum.messageCount).toBe(2)
    expect(sum.estTokens).toBeGreaterThan(0)
    expect(sum.contextBar.pct).toBeTypeOf('number')
  })
})

describe('Section 2 — 修改文件聚合与去重', () => {
  it('提取 write_file / edit_file / apply_patch / snapshot 路径并累计次数', () => {
    const toolCalls = [
      { name: 'read_file', args: { path: 'README.md' }, status: 'done' },
      { name: 'write_file', args: { path: '/repo/src/a.js' }, snapshot: { path: '/repo/src/a.js' }, status: 'done' },
      { name: 'edit_file', args: { path: 'src/a.js' }, snapshot: { path: '/repo/src/a.js' }, status: 'done' },
      {
        name: 'apply_patch',
        args: { patch: '*** Begin Patch\n*** Update File: src/b.js\n@@\n*** Add File: src/c.js\n*** End Patch' },
        status: 'done',
      },
      { name: 'edit_file', args: { path: 'src/fail.js' }, status: 'error' },
      { name: 'write_file', args: { path: 'src/reverted.js' }, status: 'done', rollbackResult: { ok: true, via: 'snapshot' } },
    ]
    const summary = summarizeModifiedFiles(toolCalls, '/repo')
    expect(summary.fileCount).toBe(4)
    expect(summary.editCount).toBe(5) // a.js ×2 + b.js ×1 + c.js ×1 + reverted.js ×1
    expect(summary.files.map((f) => f.displayPath)).toEqual([
      'src/reverted.js',
      'src/c.js',
      'src/b.js',
      'src/a.js',
    ])
    const a = summary.files.find((f) => f.displayPath === 'src/a.js')
    expect(a.count).toBe(2)
    expect(a.hasSnapshot).toBe(true)
    const rev = summary.files.find((f) => f.displayPath === 'src/reverted.js')
    expect(rev.rolledBack).toBe(true)
    expect(summary.files.some((f) => f.displayPath.includes('fail.js'))).toBe(false)
    expect(summary.files.some((f) => f.displayPath.includes('README.md'))).toBe(false)
  })

  it('空或非法 toolCalls 安全返回空列表', () => {
    expect(extractModifiedFiles(null)).toEqual([])
    expect(extractModifiedFiles([])).toEqual([])
  })
})

describe('Section 3 — 子代理排序、耗时与详情格式化', () => {
  it('running > queued > terminal 且同类按 updatedAt 倒序', () => {
    const items = [
      { id: 'done-old', status: 'done', updatedAt: 1000 },
      { id: 'run-1', status: 'running', updatedAt: 500 },
      { id: 'done-new', status: 'done', updatedAt: 3000 },
      { id: 'wait-1', status: 'queued', updatedAt: 400 },
      { id: 'err-1', status: 'error', updatedAt: 2000 },
    ]
    const sorted = sortSubagentsForDisplay(items)
    expect(sorted.map((s) => s.id)).toEqual(['run-1', 'wait-1', 'done-new', 'err-1', 'done-old'])
  })

  it('formatSubagentElapsed 支持 ms / s / m / h 格式', () => {
    expect(formatSubagentElapsed({ status: 'done', latencyMs: 420 })).toBe('420ms')
    expect(formatSubagentElapsed({ status: 'done', latencyMs: 3250 })).toBe('3.3s')
    expect(formatSubagentElapsed({ status: 'done', latencyMs: 42000 })).toBe('42s')
    expect(formatSubagentElapsed({ status: 'done', latencyMs: 125000 })).toBe('2m 05s')
    expect(formatSubagentElapsed({ status: 'running', startedAt: 1000 }, 61000)).toBe('1m 00s')
    expect(formatSubagentElapsed({})).toBe('—')
  })

  it('formatSubagentRow 展示状态符号、角色名、当前工具/摘要与耗时', () => {
    const row = formatSubagentRow({
      id: 'sub_1',
      role: 'explore',
      name: 'scanner',
      status: 'running',
      currentTool: 'grep',
      startedAt: 1000,
    }, { maxWidth: 36, now: 5500, tick: '⠋' })
    expect(row.icon).toBe('⠋')
    expect(row.title).toContain('explore/scanner')
    expect(row.detail).toBe('tool:grep')
    expect(row.elapsed).toBe('4.5s')
  })

  it('formatSubagentDetail 输出完整元信息与多行 output', () => {
    const detail = formatSubagentDetail({
      id: 'sub_2',
      role: 'review',
      name: 'review',
      task: 'Audit security boundaries',
      status: 'done',
      toolCount: 4,
      childSessionId: 99,
      latencyMs: 8500,
      output: 'Line 1: all clear\nLine 2: 0 issues',
    })
    expect(detail.header).toContain('[DONE]')
    expect(detail.header).toContain('review')
    expect(detail.metaLines.join('\n')).toContain('tools: 4')
    expect(detail.metaLines.join('\n')).toContain('#99')
    expect(detail.outputLines).toEqual(['Line 1: all clear', 'Line 2: 0 issues'])
  })
})

describe('sessionCommands — /sidebar 与 /subagents 解析', () => {
  it('SLASH_COMMANDS 补全表包含 /sidebar 和 /subagents', () => {
    expect(SLASH_COMMANDS).toContain('/sidebar')
    expect(SLASH_COMMANDS).toContain('/subagents')
  })

  it('/sidebar 支持切换及 on/off/open/close/show/hide', () => {
    expect(parseSessionCommand('/sidebar')).toEqual({ type: 'sidebar' })
    expect(parseSessionCommand('/sidebar on')).toEqual({ type: 'sidebar', open: true })
    expect(parseSessionCommand('/sidebar show')).toEqual({ type: 'sidebar', open: true })
    expect(parseSessionCommand('/sidebar off')).toEqual({ type: 'sidebar', open: false })
    expect(parseSessionCommand('/sidebar hide')).toEqual({ type: 'sidebar', open: false })
  })

  it('/subagents 支持无参与指定 id', () => {
    expect(parseSessionCommand('/subagents')).toEqual({ type: 'subagents' })
    expect(parseSessionCommand('/subagents sub_42')).toEqual({ type: 'subagents', subagentId: 'sub_42' })
  })
})

describe('tuiReducer — SIDEBAR_* 与 SUBAGENT_UPDATE 状态迁移', () => {
  it('SIDEBAR_TOGGLE 与 SIDEBAR_SET 正确切换状态并反映在 summarizeState', () => {
    expect(initialTuiState.sidebarOpen).toBe(false)
    let s = tuiReducer(initialTuiState, { type: 'SIDEBAR_TOGGLE' })
    expect(s.sidebarOpen).toBe(true)
    expect(summarizeState(s).sidebarOpen).toBe(true)
    s = tuiReducer(s, { type: 'SIDEBAR_SET', open: false })
    expect(s.sidebarOpen).toBe(false)
  })

  it('SUBAGENT_UPDATE 完整生命周期：start → tool_call → text delta → done', () => {
    let s = tuiReducer(initialTuiState, {
      type: 'SUBAGENT_UPDATE',
      event: { type: 'start', id: 'sa_1', role: 'explore', task: 'Scan repo', startedAt: 1000, updatedAt: 1000 },
    })
    expect(s.subagents).toHaveLength(1)
    expect(s.subagents[0]).toMatchObject({ id: 'sa_1', role: 'explore', status: 'running', task: 'Scan repo' })

    s = tuiReducer(s, {
      type: 'SUBAGENT_UPDATE',
      event: { type: 'tool_call', id: 'sa_1', tool: { name: 'grep', args: { pattern: 'foo' } }, updatedAt: 1500 },
    })
    expect(s.subagents[0].currentTool).toBe('grep')
    expect(s.subagents[0].toolCount).toBe(1)

    s = tuiReducer(s, {
      type: 'SUBAGENT_UPDATE',
      event: { type: 'tool_call', id: 'sa_1', tool: { name: 'grep', result: '3 hits' }, updatedAt: 1800 },
    })
    expect(s.subagents[0].currentTool).toBeNull()

    s = tuiReducer(s, {
      type: 'SUBAGENT_UPDATE',
      event: { type: 'text', id: 'sa_1', delta: 'Found 3 files\n', updatedAt: 2000 },
    })
    s = tuiReducer(s, {
      type: 'SUBAGENT_UPDATE',
      event: { type: 'text', id: 'sa_1', delta: 'All verified.', updatedAt: 2200 },
    })
    expect(s.subagents[0].output).toBe('Found 3 files\nAll verified.')

    s = tuiReducer(s, {
      type: 'SUBAGENT_UPDATE',
      event: { type: 'done', id: 'sa_1', finishedAt: 3500, updatedAt: 3500 },
    })
    expect(s.subagents[0].status).toBe('done')
    expect(s.subagents[0].latencyMs).toBe(2500)
    expect(s.subagents[0].summary).toBe('Found 3 files')
    expect(summarizeState(s).subagents).toBe(1)
  })

  it('SUBAGENT_UPDATE 处理 error / 非法负载 / 历史上限淘汰 / SUBAGENT_CLEAR / RESET', () => {
    expect(tuiReducer(initialTuiState, { type: 'SUBAGENT_UPDATE', event: null })).toBe(initialTuiState)
    expect(tuiReducer(initialTuiState, { type: 'SUBAGENT_UPDATE', event: { type: 'start' } })).toBe(initialTuiState)

    let s = tuiReducer(initialTuiState, {
      type: 'SUBAGENT_UPDATE',
      event: { type: 'error', id: 'sa_err', error: 'timeout after 30s', startedAt: 100, finishedAt: 30100 },
    })
    expect(s.subagents[0].status).toBe('error')
    expect(s.subagents[0].summary).toBe('timeout after 30s')

    // 超过历史上限时优先保留 running 项，淘汰旧终态项
    let capped = tuiReducer(initialTuiState, {
      type: 'SUBAGENT_UPDATE',
      event: { type: 'start', id: 'live_0', status: 'running', startedAt: 1, updatedAt: 1 },
    })
    for (let i = 0; i < SUBAGENT_HISTORY_LIMIT + 5; i++) {
      capped = tuiReducer(capped, {
        type: 'SUBAGENT_UPDATE',
        event: { type: 'done', id: `done_${i}`, status: 'done', startedAt: i, updatedAt: i },
      })
    }
    expect(capped.subagents).toHaveLength(SUBAGENT_HISTORY_LIMIT)
    expect(capped.subagents.some((x) => x.id === 'live_0')).toBe(true)

    const cleared = tuiReducer(capped, { type: 'SUBAGENT_CLEAR' })
    expect(cleared.subagents).toEqual([])

    const reset = tuiReducer(s, { type: 'RESET' })
    expect(reset.subagents).toEqual([])
    expect(reset.sidebarOpen).toBe(false)
  })
})

describe('runSession — 子代理事件转发到 reducer', () => {
  it('转发单对象 (evt) 与 supervisor (channel, payload) 到 SUBAGENT_UPDATE', async () => {
    const dispatched = []
    const forwarded = []
    await runSession({
      dbPath: null,
      prompt: 'delegate',
      textThrottleMs: 0,
      dispatch: (a) => dispatched.push(a),
      onSubagentEvent: (...args) => forwarded.push(args),
      resolveImpl: () => ({
        provider: { id: 1, name: 'mock', api_url: 'http://127.0.0.1', api_key: 'k', api_format: 'openai' },
        model: { id: 1, model_name: 'mock-model' },
        db: null,
      }),
      runAgentImpl: async ({ onSubagentEvent }) => {
        onSubagentEvent({ type: 'start', id: 'sub_a', role: 'explore', task: 'check files' })
        onSubagentEvent('subagent:tool', { subagentId: 'sub_a', tool: { name: 'read_file' } })
        onSubagentEvent({ type: 'done', id: 'sub_a', output: 'ok', latencyMs: 1200 })
        return { text: 'all done', toolCalls: [] }
      },
    })
    const saActions = dispatched.filter((a) => a.type === 'SUBAGENT_UPDATE')
    expect(saActions).toHaveLength(3)
    expect(forwarded).toHaveLength(3)
    const finalState = dispatched.reduce(tuiReducer, initialTuiState)
    expect(finalState.subagents).toHaveLength(1)
    expect(finalState.subagents[0]).toMatchObject({
      id: 'sub_a',
      role: 'explore',
      status: 'done',
      output: 'ok',
      toolCount: 1,
      latencyMs: 1200,
    })
  })
})

describe('keyHandlers & SubagentOverlay — Ctrl+B 与浮层导航', () => {
  const sampleSubagents = [
    { id: 'sa_run', role: 'build', name: 'worker-1', status: 'running', currentTool: 'edit_file', startedAt: 1000, updatedAt: 2000, output: 'working...' },
    {
      id: 'sa_done',
      role: 'review',
      name: 'reviewer',
      status: 'done',
      startedAt: 500,
      finishedAt: 3500,
      updatedAt: 3500,
      output: Array.from({ length: 30 }, (_, i) => `output line ${i + 1}`).join('\n'),
    },
  ]

  function makeCtx(overrides = {}) {
    return {
      state: { ...initialTuiState, subagents: sampleSubagents },
      dispatch: vi.fn(),
      setSubagentOverlay: vi.fn(),
      setTodoOpen: vi.fn(),
      setPaletteOpen: vi.fn(),
      setPaletteIdx: vi.fn(),
      setPaletteFilter: vi.fn(),
      setModelPicker: vi.fn(),
      setTimeline: vi.fn(),
      setHelpOpen: vi.fn(),
      setRewindOpen: vi.fn(),
      setLeaderArmed: vi.fn(),
      setScrollOffset: vi.fn(),
      setSlashIdx: vi.fn(),
      historyRef: { current: [] },
      historyIdxRef: { current: -1 },
      escArmedRef: { current: false },
      PALETTE_ITEMS: ['New chat', 'Sidebar', 'Subagents', 'Quit'],
      ...overrides,
    }
  }

  it('Ctrl+B 归一为 ctrl-b 并在 base 模式下切换侧边栏（无论输入框是否为空）', () => {
    expect(normalizeKey('b', { ctrl: true })).toBe('ctrl-b')
    expect(normalizeKey('', { ctrl: true, name: 'b' })).toBe('ctrl-b')

    const toggleSidebar = vi.fn()
    const ctx = makeCtx({ toggleSidebar, state: { ...initialTuiState, input: 'draft text' } })
    dispatchKey(ctx, 'b', { ctrl: true })
    expect(toggleSidebar).toHaveBeenCalledTimes(1)

    // 无 toggleSidebar 注入时直接派发 SIDEBAR_TOGGLE
    const ctxFallback = makeCtx()
    dispatchKey(ctxFallback, 'b', { ctrl: true })
    expect(ctxFallback.dispatch).toHaveBeenCalledWith({ type: 'SIDEBAR_TOGGLE' })
  })

  it('SubagentOverlay 导航：↑↓ 选择 → Enter 查看详情 → ↑↓/PgDn 滚动 → Backspace 返回 → Esc 关闭', () => {
    let overlay = createSubagentOverlayState()
    expect(overlay).toEqual({ idx: 0, selectedId: null, scrollOffset: 0 })

    // 列表下移选中第二个（sa_done）
    overlay = stepSubagentOverlay(overlay, 'down', sampleSubagents, 10)
    expect(overlay.idx).toBe(1)

    // 再下移循环回 0
    overlay = stepSubagentOverlay(overlay, 'down', sampleSubagents, 10)
    expect(overlay.idx).toBe(0)

    // 上移循环到末尾（idx 1 = sa_done）
    overlay = stepSubagentOverlay(overlay, 'up', sampleSubagents, 10)
    expect(overlay.idx).toBe(1)

    // Enter 进入 sa_done 详情视图
    overlay = stepSubagentOverlay(overlay, 'enter', sampleSubagents, 10)
    expect(overlay.selectedId).toBe('sa_done')
    expect(overlay.scrollOffset).toBe(0)

    // 详情视图向下滚动与翻页
    overlay = stepSubagentOverlay(overlay, 'down', sampleSubagents, 10)
    expect(overlay.scrollOffset).toBe(1)
    overlay = stepSubagentOverlay(overlay, 'pagedown', sampleSubagents, 10)
    expect(overlay.scrollOffset).toBe(11)
    overlay = stepSubagentOverlay(overlay, 'pageup', sampleSubagents, 10)
    expect(overlay.scrollOffset).toBe(1)

    // Backspace 返回列表视图
    overlay = stepSubagentOverlay(overlay, 'back', sampleSubagents, 10)
    expect(overlay.selectedId).toBeNull()

    // Esc 关闭浮层
    expect(stepSubagentOverlay(overlay, 'close', sampleSubagents, 10)).toBeNull()
  })

  it('dispatchKey 在 subagentOverlay 模态下正确路由 ↑↓ / Enter / Backspace / Esc', () => {
    let current = createSubagentOverlayState()
    const setSubagentOverlay = vi.fn((next) => {
      current = typeof next === 'function' ? next(current) : next
    })
    const ctx = makeCtx({
      get subagentOverlay() { return current },
      setSubagentOverlay,
    })
    expect(resolveMode(ctx)).toBe('subagentOverlay')

    dispatchKey(ctx, '', { downArrow: true })
    expect(current.idx).toBe(1)

    dispatchKey(ctx, '', { return: true })
    expect(current.selectedId).toBe('sa_done')

    dispatchKey(ctx, '', { backspace: true })
    expect(current.selectedId).toBeNull()

    dispatchKey(ctx, '', { escape: true })
    expect(current).toBeNull()
  })
})

describe('Ink 组件渲染（react.createElement，无 JSX）', () => {
  it('SidebarPanel 在宽终端渲染全部三个分区，窄终端返回空字符串', () => {
    const state = {
      ...initialTuiState,
      sidebarOpen: true,
      dbSessionId: 7,
      modelName: 'claude-sonnet-4',
      mode: 'ask',
      effort: 'high',
      messages: [{ id: 1, role: 'user', text: 'inspect sidebar' }],
      toolCalls: [{ name: 'edit_file', args: { path: 'app/tui/sidebar.js' }, status: 'done' }],
      subagents: [{ id: 'sa_1', role: 'explore', name: 'scout', status: 'running', currentTool: 'grep', startedAt: 1000 }],
    }
    const narrow = renderToString(h(SidebarPanel, { state, columns: 80, contextLimit: 128000, now: 5000 }))
    expect(narrow).toBe('')

    const wide = renderToString(h(SidebarPanel, { state, columns: 120, contextLimit: 128000, now: 5000 }))
    expect(wide).toContain('SESSION')
    expect(wide).toContain('claude-sonnet-4')
    expect(wide).toContain('MODIFIED FILES')
    expect(wide).toContain('sidebar.js')
    expect(wide).toContain('SUBAGENTS')
    expect(wide).toContain('scout')
  })

  it('SubagentOverlay 正确渲染列表态与详情态', () => {
    const subagents = [
      { id: 'sa_1', role: 'review', name: 'auditor', status: 'done', latencyMs: 2400, output: 'Audit passed cleanly.' },
    ]
    const listStr = renderToString(h(SubagentOverlay, { subagents, overlay: createSubagentOverlayState() }))
    expect(listStr).toContain('Subagents (1)')
    expect(listStr).toContain('auditor')

    const detailStr = renderToString(h(SubagentOverlay, {
      subagents,
      overlay: createSubagentOverlayState('sa_1', subagents),
    }))
    expect(detailStr).toContain('[DONE]')
    expect(detailStr).toContain('Audit passed cleanly.')
  })
})

describe('agentCore.runAgent — onSubagentEvent 透传（runToolLoop + orchestrate）', () => {
  const cjsRequire = createRequire(import.meta.url)
  const agentCorePath = cjsRequire.resolve('../electron/llm/agentCore.js')

  async function withStubbedAgentCore(stubs, fn) {
    const origLoad = Module._load
    const savedCache = cjsRequire.cache[agentCorePath]
    delete cjsRequire.cache[agentCorePath]
    Module._load = function patchedLoad(request, parent, isMain) {
      if (parent && parent.filename === agentCorePath && Object.prototype.hasOwnProperty.call(stubs, request)) {
        return stubs[request]
      }
      return origLoad.call(this, request, parent, isMain)
    }
    try {
      const agentCore = cjsRequire(agentCorePath)
      return await fn(agentCore)
    } finally {
      Module._load = origLoad
      delete cjsRequire.cache[agentCorePath]
      if (savedCache) cjsRequire.cache[agentCorePath] = savedCache
    }
  }

  it('单循环路径将 onSubagentEvent 原样透传给 runToolLoop 而不丢弃', async () => {
    const received = []
    const onSubagentEvent = vi.fn((...args) => received.push(args))
    const runToolLoop = vi.fn(async (opts) => {
      expect(opts.onSubagentEvent).toBe(onSubagentEvent)
      opts.onSubagentEvent({ type: 'start', id: 'sa_loop', role: 'explore', task: 'scan' })
      opts.onSubagentEvent('subagent:tool', { subagentId: 'sa_loop', tool: { name: 'grep' } })
      opts.onSubagentEvent({ type: 'done', id: 'sa_loop', output: 'ok' })
      return 'loop-result'
    })

    const res = await withStubbedAgentCore(
      {
        './toolLoop': { runToolLoop },
        '../tools/sandbox': { setWorkspaceRoot: vi.fn() },
      },
      ({ runAgent }) => runAgent({
        prompt: 'scan repo',
        provider: { name: 'mock', api_url: 'http://127.0.0.1', api_key: 'k', api_format: 'openai' },
        model: { model_name: 'mock-model' },
        onSubagentEvent,
      }),
    )

    expect(res.text).toBe('loop-result')
    expect(runToolLoop).toHaveBeenCalledTimes(1)
    expect(onSubagentEvent).toHaveBeenCalledTimes(3)
    expect(received[0][0]).toMatchObject({ type: 'start', id: 'sa_loop' })
    expect(received[1]).toEqual(['subagent:tool', { subagentId: 'sa_loop', tool: { name: 'grep' } }])
    expect(received[2][0]).toMatchObject({ type: 'done', id: 'sa_loop', output: 'ok' })
  })

  it('编排器路径将 onSubagentEvent 原样透传进 orchestrate({ callbacks })', async () => {
    const received = []
    const onSubagentEvent = vi.fn((evt) => received.push(evt))
    const runToolLoop = vi.fn(async () => 'fallback-should-not-run')
    const orchestrate = vi.fn(async ({ callbacks }) => {
      expect(callbacks.onSubagentEvent).toBe(onSubagentEvent)
      callbacks.onSubagentEvent({ type: 'start', id: 'sa_orc', role: 'build', task: 'step 1' })
      callbacks.onSubagentEvent({ type: 'done', id: 'sa_orc', output: 'step 1 ok' })
      return { ok: true, summary: 'orchestrated-summary' }
    })

    const res = await withStubbedAgentCore(
      {
        './toolLoop': { runToolLoop },
        '../tools/sandbox': { setWorkspaceRoot: vi.fn() },
        './sessionContext': { buildSessionContext: () => ({ prefix: [], memoryCount: 0 }) },
        '../featureFlags': { isEnabled: () => true },
        './planning': { isComplexRequest: () => true },
        './orchestrator': { orchestrate },
      },
      ({ runAgent }) => runAgent({
        db: {},
        prompt: 'complex multi-module task',
        provider: { name: 'mock', api_url: 'http://127.0.0.1', api_key: 'k', api_format: 'openai' },
        model: { model_name: 'mock-model' },
        injectMemory: false,
        onSubagentEvent,
      }),
    )

    expect(res.text).toBe('orchestrated-summary')
    expect(orchestrate).toHaveBeenCalledTimes(1)
    expect(runToolLoop).not.toHaveBeenCalled()
    expect(received).toEqual([
      { type: 'start', id: 'sa_orc', role: 'build', task: 'step 1' },
      { type: 'done', id: 'sa_orc', output: 'step 1 ok' },
    ])
  })
})

