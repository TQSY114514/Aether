// ─────────────────────────────────────────────────────────────────────────────
// streamingAndUi.test.js — Regression tests for TUI streaming, UTF-8/SGR stdin,
// parallel TOOL_END currentTool tracking, slash pagination, Markdown, and UI.
// ─────────────────────────────────────────────────────────────────────────────
import { describe, it, expect } from 'vitest'
import { EventEmitter } from 'node:events'
import Module, { createRequire } from 'node:module'
import { createElement as h } from '../../tui/node_modules/react/index.js'
import { renderToString, Box } from '../../tui/node_modules/ink/build/index.js'
import { runSession } from '../../tui/runSession.js'
import { tuiReducer, initialTuiState } from '../../tui/reducer.js'
import { createTuiStdin } from '../../tui/index.mjs'
import { dispatchKey } from '../../tui/keyHandlers.js'
import { SLASH_COMMANDS } from '../../tui/sessionCommands.js'
import { parseInline, parseMarkdownBlocks, MarkdownView } from '../../tui/markdown.js'
import { HeaderBar, WelcomeView, MessageBlock, ToolRow, ThinkingRow, Composer, StatusLine } from '../../tui/components.js'
import { stripAnsi } from '../../tui/toolCards.js'

const cjsRequire = createRequire(import.meta.url)

const stubResolve = () => ({
  provider: { id: 1, name: 'mock', api_url: 'http://127.0.0.1', api_key: 'k', api_format: 'openai' },
  model: { id: 1, model_name: 'mock-model' },
})

class FakeRealStdin extends EventEmitter {
  constructor() { super(); this.isTTY = true }
  resume() { return this }
  setRawMode() { return this }
  setEncoding() { return this }
  ref() { return this }
  unref() { return this }
}

describe('runSession live streaming (onStreamDelta)', () => {
  it('streams onStreamDelta chunks without duplicating onPlanStep or final result.text', async () => {
    const dispatched = []
    await runSession({
      dbPath: null,
      prompt: 'hi',
      textThrottleMs: 0,
      dispatch: (a) => dispatched.push(a),
      resolveImpl: stubResolve,
      runAgentImpl: async ({ onStreamDelta, onPlanStep, onThinkingStart, onToolCall }) => {
        onThinkingStart?.()
        onStreamDelta?.('Checking files')
        onPlanStep?.({ step: 0, depth: 0, remaining: 4, assistantText: 'Checking files', kind: 'act' })
        onToolCall?.({ name: 'read_file', args: { path: 'a.js' }, startedAt: Date.now() })
        onToolCall?.({ name: 'read_file', args: { path: 'a.js' }, result: 'ok', startedAt: Date.now(), latencyMs: 5 })
        onThinkingStart?.()
        onStreamDelta?.('Done.')
        return { text: 'Done.', toolCalls: [] }
      },
    })
    const deltas = dispatched.filter((a) => a.type === 'TEXT_DELTA').map((a) => a.delta)
    expect(deltas.join('')).toBe('Checking files\n\nDone.')
  })

  it('routes split [agent error: ...] chunks to APPEND_SYSTEM instead of assistant text', async () => {
    const dispatched = []
    await runSession({
      dbPath: null,
      prompt: 'hi',
      textThrottleMs: 0,
      dispatch: (a) => dispatched.push(a),
      resolveImpl: stubResolve,
      runAgentImpl: async ({ onStreamDelta }) => {
        onStreamDelta?.('[agent ')
        onStreamDelta?.('error: HTTP 503]')
        return { text: '[agent error: HTTP 503]', toolCalls: [] }
      },
    })
    expect(dispatched.filter((a) => a.type === 'TEXT_DELTA')).toHaveLength(0)
    expect(dispatched.some((a) => a.type === 'APPEND_SYSTEM' && a.text.includes('HTTP 503'))).toBe(true)
  })

  it('forwards AbortSignal to runAgentImpl', async () => {
    const ac = new AbortController()
    let seenSignal = null
    await runSession({
      dbPath: null,
      prompt: 'hi',
      signal: ac.signal,
      textThrottleMs: 0,
      dispatch: () => {},
      resolveImpl: stubResolve,
      runAgentImpl: async ({ signal }) => {
        seenSignal = signal
        return { text: 'ok', toolCalls: [] }
      },
    })
    expect(seenSignal).toBe(ac.signal)
  })
})

describe('agentCore.runAgent forwards onStreamDelta', () => {
  it('passes onStreamDelta through to runToolLoop', async () => {
    const agentCorePath = cjsRequire.resolve('../../electron/llm/agentCore.js')
    const origLoad = Module._load
    const saved = cjsRequire.cache[agentCorePath]
    delete cjsRequire.cache[agentCorePath]
    let capturedOnStreamDelta = null
    Module._load = function patched(request, parent, isMain) {
      if (request === './toolLoop') {
        return {
          runToolLoop: async ({ onStreamDelta }) => {
            capturedOnStreamDelta = onStreamDelta
            onStreamDelta?.('live-chunk')
            return 'live-chunk'
          },
        }
      }
      return origLoad.apply(this, arguments)
    }
    try {
      const { runAgent } = cjsRequire(agentCorePath)
      const chunks = []
      const res = await runAgent({
        prompt: 'test',
        provider: { name: 'mock', api_url: 'http://127.0.0.1', api_key: 'k', api_format: 'openai' },
        model: { model_name: 'mock-model' },
        onStreamDelta: (d) => chunks.push(d),
      })
      expect(typeof capturedOnStreamDelta).toBe('function')
      expect(chunks).toEqual(['live-chunk'])
      expect(res.text).toBe('live-chunk')
    } finally {
      Module._load = origLoad
      if (saved) cjsRequire.cache[agentCorePath] = saved
      else delete cjsRequire.cache[agentCorePath]
    }
  })
})

describe('createTuiStdin UTF-8 and split SGR mouse safety', () => {
  it('decodes multi-byte Chinese UTF-8 split across chunks without corruption', async () => {
    const real = new FakeRealStdin()
    const pt = createTuiStdin(real)
    const received = []
    pt.on('data', (c) => received.push(c.toString('utf8')))
    const buf = Buffer.from('你好世界', 'utf8')
    real.emit('data', buf.subarray(0, 2))
    real.emit('data', buf.subarray(2, 5))
    real.emit('data', buf.subarray(5))
    await new Promise((r) => setImmediate(r))
    pt._cleanup()
    expect(received.join('')).toBe('你好世界')
  })

  it('buffers and strips SGR mouse sequence split across chunks', async () => {
    const real = new FakeRealStdin()
    const pt = createTuiStdin(real)
    const received = []
    const mouse = []
    pt.on('data', (c) => received.push(c.toString('utf8')))
    pt.on('mouse', (b) => mouse.push(b))
    real.emit('data', Buffer.from('\x1b[<64;'))
    real.emit('data', Buffer.from('12;8Mx'))
    await new Promise((r) => setImmediate(r))
    pt._cleanup()
    expect(mouse).toEqual([64])
    expect(received.join('')).toBe('x')
  })
})

describe('reducer parallel TOOL_END and TEXT_DELTA safety', () => {
  it('Enter through dispatchKey -> tuiReducer -> runSession actually creates user+assistant messages and streams output', async () => {
    let state = initialTuiState
    const dispatch = (a) => { state = tuiReducer(state, a) }
    let startedPrompt = null
    const ctx = {
      get state() { return state },
      dispatch,
      slashIdx: 0,
      setSlashIdx: () => {},
      historyRef: { current: [] },
      historyIdxRef: { current: -1 },
      setScrollOffset: () => {},
      escArmedRef: { current: false },
      startSession: (t) => { startedPrompt = t },
    }
    dispatchKey(ctx, 'hello', {})
    dispatchKey(ctx, '', { return: true })
    expect(startedPrompt).toBe('hello')
    expect(state.input).toBe('')
    expect(state.running).toBe(true)
    expect(state.messages).toHaveLength(2)
    expect(state.messages[0]).toMatchObject({ role: 'user', text: 'hello' })
    expect(state.messages[1]).toMatchObject({ role: 'assistant', text: '' })

    await runSession({
      dbPath: null,
      prompt: 'hello',
      textThrottleMs: 0,
      dispatch,
      resolveImpl: stubResolve,
      runAgentImpl: async ({ onStreamDelta }) => {
        onStreamDelta?.('world')
        return { text: 'world', toolCalls: [] }
      },
    })
    expect(state.running).toBe(false)
    expect(state.messages[1].text).toBe('world')
  })

  it('SUBMIT accepts explicit action.text fallback for startPlan when input is empty', () => {
    const s = tuiReducer(initialTuiState, { type: 'SUBMIT', text: 'execute plan' })
    expect(s.running).toBe(true)
    expect(s.messages).toHaveLength(2)
    expect(s.messages[0].text).toBe('execute plan')
  })

  it('appends TEXT_DELTA to the latest assistant message even after an interleaved system message', () => {
    let s = tuiReducer(initialTuiState, { type: 'INPUT', value: 'hi' })
    s = tuiReducer(s, { type: 'SUBMIT' })
    s = tuiReducer(s, { type: 'APPEND_SYSTEM', text: 'warning: retry' })
    s = tuiReducer(s, { type: 'TEXT_DELTA', delta: 'still visible' })
    const assistant = s.messages.find((m) => m.role === 'assistant')
    expect(assistant.text).toBe('still visible')
  })

  it('preserves per-turn thinking and tool history across multiple turns and cycles detailMode via Ctrl+O', () => {
    let s = initialTuiState
    // Turn 1
    s = tuiReducer(s, { type: 'INPUT', value: 'q1' })
    s = tuiReducer(s, { type: 'SUBMIT' })
    s = tuiReducer(s, { type: 'THINKING_START' })
    s = tuiReducer(s, { type: 'THINKING_DELTA', delta: 'first reasoning' })
    s = tuiReducer(s, { type: 'THINKING_END' })
    s = tuiReducer(s, { type: 'TOOL_START', entry: { name: 'read_file', args: { path: 'a.js' } } })
    s = tuiReducer(s, { type: 'TOOL_END', entry: { name: 'read_file', result: 'ok', latencyMs: 12 } })
    s = tuiReducer(s, { type: 'TEXT_DELTA', delta: 'answer 1' })
    s = tuiReducer(s, { type: 'AGENT_END' })

    // Turn 2 must NOT erase Turn 1's thinking or tools!
    s = tuiReducer(s, { type: 'INPUT', value: 'q2' })
    s = tuiReducer(s, { type: 'SUBMIT' })
    s = tuiReducer(s, { type: 'THINKING_START' })
    s = tuiReducer(s, { type: 'THINKING_DELTA', delta: 'second reasoning' })
    s = tuiReducer(s, { type: 'THINKING_END' })
    s = tuiReducer(s, { type: 'TEXT_DELTA', delta: 'answer 2' })
    s = tuiReducer(s, { type: 'AGENT_END' })

    const assistants = s.messages.filter((m) => m.role === 'assistant')
    expect(assistants).toHaveLength(2)
    expect(assistants[0].thinking).toBe('first reasoning')
    expect(assistants[0].toolCalls).toHaveLength(1)
    expect(assistants[0].toolCalls[0].status).toBe('done')
    expect(assistants[0].text).toBe('answer 1')
    expect(assistants[1].thinking).toBe('second reasoning')
    expect(assistants[1].text).toBe('answer 2')

    // Ctrl+O cycles compact -> expanded -> hidden -> compact
    const ctx = {
      get state() { return s },
      dispatch: (a) => { s = tuiReducer(s, a) },
      historyRef: { current: [] },
      historyIdxRef: { current: -1 },
      setScrollOffset: () => {},
      escArmedRef: { current: false },
    }
    dispatchKey(ctx, 'o', { ctrl: true })
    expect(s.detailMode).toBe('expanded')
    dispatchKey(ctx, 'o', { ctrl: true })
    expect(s.detailMode).toBe('hidden')
    dispatchKey(ctx, 'o', { ctrl: true })
    expect(s.detailMode).toBe('compact')
  })

  it('keeps remaining running tool name when another parallel tool finishes', () => {
    let s = tuiReducer(initialTuiState, { type: 'TOOL_START', entry: { name: 'read_a', args: {} } })
    s = tuiReducer(s, { type: 'TOOL_START', entry: { name: 'read_b', args: {} } })
    expect(s.currentTool).toBe('read_b')
    s = tuiReducer(s, { type: 'TOOL_END', entry: { name: 'read_b', result: 'ok' } })
    expect(s.currentTool).toBe('read_a')
    s = tuiReducer(s, { type: 'TOOL_END', entry: { name: 'read_a', result: 'ok' } })
    expect(s.currentTool).toBeNull()
  })
})

describe('slash command pagination', () => {
  it('pages slash command menu with PgUp/PgDn and completes the selected command on Tab', () => {
    let slashIdx = 0
    const dispatched = []
    const ctx = {
      state: { ...initialTuiState, input: '/' },
      slashIdx,
      setSlashIdx: (fn) => { slashIdx = typeof fn === 'function' ? fn(slashIdx) : fn; ctx.slashIdx = slashIdx },
      dispatch: (a) => dispatched.push(a),
      historyRef: { current: [] },
      historyIdxRef: { current: -1 },
      setScrollOffset: () => {},
      escArmedRef: { current: false },
    }
    dispatchKey(ctx, '', { pageDown: true })
    expect(slashIdx).toBe(10)
    dispatchKey(ctx, '', { pageDown: true })
    expect(slashIdx).toBe(20)
    dispatchKey(ctx, '', { pageUp: true })
    expect(slashIdx).toBe(10)
    dispatchKey(ctx, '', { tab: true })
    expect(dispatched).toContainEqual({ type: 'INPUT', value: SLASH_COMMANDS[10], replace: true })
    expect(slashIdx).toBe(0)
  })
})

describe('markdown parser and Ink components', () => {
  it('parses inline markers and fenced code blocks including unclosed streaming fences', () => {
    const segs = parseInline('Use `foo()` and **bold** text')
    expect(segs.some((s) => s.kind === 'code' && s.value === 'foo()')).toBe(true)
    expect(segs.some((s) => s.kind === 'bold' && s.value === 'bold')).toBe(true)

    const blocks = parseMarkdownBlocks('# Title\n\n- item 1\n\n```js\nconst x = 1')
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'blank', 'ul', 'blank', 'code'])
    expect(blocks[4].closed).toBe(false)
    expect(blocks[4].lang).toBe('js')
  })

  it('renders WelcomeView, MarkdownView, ToolRow, ThinkingRow, Composer (multiline cursor), and StatusLine', () => {
    const W = 90
    const welcome = stripAnsi(renderToString(h(Box, { flexDirection: 'column', width: W },
      h(HeaderBar, { cwd: 'D:\\Aether', running: false, width: W }),
      h(WelcomeView, { modelName: 'claude-sonnet-4', mode: 'ask', cwd: 'D:\\Aether', width: W }),
      h(Composer, { input: 'line1\nline2', inputCursor: 5, running: false, width: W }),
      h(StatusLine, { mode: 'ask', approvalMode: 'manual', modelName: 'claude-sonnet-4', effort: 'medium', running: false, estTokens: 12000, contextLimit: 100000, width: W }),
    ), { columns: W }))
    expect(welcome).toContain('█▀▀█ █▀▀▀ ▀▀█▀▀')
    expect(welcome).toContain('line1')
    expect(welcome).toContain('line2')
    expect(welcome).toContain('12%')

    const md = stripAnsi(renderToString(h(MarkdownView, { text: '## Heading\n\n- bullet\n\n```ts\nconst a = 1\n```' }), { columns: W }))
    expect(md).toContain('Heading')
    expect(md).toContain('bullet')
    expect(md).toContain('const a = 1')

    const tool = stripAnsi(renderToString(h(ToolRow, {
      card: { name: 'read_file', args: { path: 'app/tui/App.mjs' }, status: 'done', summary: 'ok', latencyMs: 12 },
    }), { columns: W }))
    expect(tool).toContain('Read')
    expect(tool).toContain('app/tui/App.mjs')
    expect(tool).toContain('12ms')

    const think = stripAnsi(renderToString(h(ThinkingRow, {
      thinking: { open: false, text: 'deep thought' },
      running: false,
    }), { columns: W }))
    expect(think).toContain('Thought')
    expect(think).toContain('Enter to expand')

    const userMsg = stripAnsi(renderToString(h(MessageBlock, {
      msg: { id: 1, role: 'user', text: 'hello' },
      width: W,
    }), { columns: W }))
    expect(userMsg).toContain('┃ hello')
  })

  it('guards TRUNCATE inline tools, clears approval override on Shift+Tab, clamps diff scroll, and guards narrow StatusLine', () => {
    const msgs = [{ id: 10, role: 'assistant', text: 'done', toolCalls: [{ name: 'read_file', status: 'done' }] }]
    const kept = tuiReducer({ ...initialTuiState, messages: msgs, toolCalls: [{ name: 'read_file' }] }, {
      type: 'TRUNCATE', messages: msgs, toolCalls: [],
    })
    expect(kept.messages[0].toolCalls).toHaveLength(1)

    const cleared = tuiReducer({ ...initialTuiState, messages: msgs, toolCalls: [{ name: 'read_file' }] }, {
      type: 'TRUNCATE', messages: msgs, toolCalls: [], clearInlineTools: true,
    })
    expect(cleared.messages[0].toolCalls).toHaveLength(0)

    // Shift+Tab must clear approval mode override
    let overrideCleared = false
    const dispatched = []
    dispatchKey({
      state: { ...initialTuiState, approvalMode: 'auto-edits' },
      dispatch: (a) => dispatched.push(a),
      clearApprovalModeOverride: () => { overrideCleared = true },
    }, '', { tab: true, shift: true })
    expect(overrideCleared).toBe(true)
    expect(dispatched.find((a) => a.type === 'APPROVAL_MODE_SET')?.mode).toBe('plan')

    // diffView downward scroll must clamp to diffMaxScroll
    let dv = { files: [{ path: 'a.js', lines: [] }], idx: 0, mode: 'file', scroll: 3 }
    dispatchKey({
      state: initialTuiState,
      diffView: dv,
      diffMaxScroll: 5,
      setDiffView: (fn) => { dv = fn(dv) },
    }, '', { pageDown: true })
    expect(dv.scroll).toBe(5)

    // ToolRow hides rollback hint when allowRollback is false
    const noRb = stripAnsi(renderToString(h(ToolRow, {
      card: { name: 'read_file', args: { path: 'a.js' }, status: 'done', summary: 'ok' },
      expanded: true,
      allowRollback: false,
    }), { columns: 80 }))
    expect(noRb).not.toContain('r: rollback')

    // Narrow 40-col StatusLine preserves mode badge and gauge without clipping
    const narrow = stripAnsi(renderToString(h(StatusLine, {
      mode: 'plan',
      approvalMode: 'manual',
      note: 'a very long status note here',
      extraLabel: 'custom-status',
      width: 40,
      estTokens: 1200,
      contextWindow: 10000,
    }), { columns: 40 }))
    expect(narrow).toContain('PLAN')
    expect(narrow).not.toContain('custom-status')
  })
})
