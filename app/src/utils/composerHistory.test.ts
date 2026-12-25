import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  PROMPT_HISTORY_MAX,
  PROMPT_HISTORY_MAX_SESSIONS,
  SCROLL_MEMORY_MAX_SESSIONS,
  SCROLL_STORAGE_KEY,
  QUEUE_STORAGE_KEY,
  clearPersistedQueuedMessages,
  clearPromptHistory,
  clearSessionScrollMemory,
  computeCacheStats,
  computeContextBreakdown,
  computeRestoredScrollTop,
  computeTokensPerSec,
  createPromptHistoryNavState,
  formatTokensPerSec,
  getPromptHistory,
  getSessionScrollPosition,
  isCursorOnFirstLine,
  isCursorOnLastLine,
  loadQueuedMessages,
  pushPromptToList,
  recordPromptHistory,
  saveQueuedMessages,
  saveSessionScrollPosition,
  serializeQueuedMessages,
  stepPromptHistory,
} from './composerHistory'
import {
  extractCodeBlockPreviewPayload,
  handleMarkdownContainerClick,
  injectCodePreviewButtons,
  resolveCodePreviewKind,
} from './markdownDom'
import { useStore } from '@/store'
import { ensureUsageListener } from '@/store/listeners'

class MemoryStorage implements Storage {
  private map = new Map<string, string>()
  get length(): number { return this.map.size }
  clear(): void { this.map.clear() }
  getItem(key: string): string | null { return this.map.has(key) ? this.map.get(key)! : null }
  key(index: number): string | null { return Array.from(this.map.keys())[index] ?? null }
  removeItem(key: string): void { this.map.delete(key) }
  setItem(key: string, value: string): void { this.map.set(key, String(value)) }
}

describe('Prompt History Storage & Navigation', () => {
  let storage: MemoryStorage

  beforeEach(() => {
    storage = new MemoryStorage()
  })

  it('stores per-session prompts with global fallback, deduping and capping at 50', () => {
    recordPromptHistory('first global prompt', 1, storage)
    recordPromptHistory('second prompt', 1, storage)
    recordPromptHistory('first global prompt', 1, storage) // dedup moves to newest

    expect(getPromptHistory(1, { storage })).toEqual([
      'first global prompt',
      'second prompt',
    ])

    // Session 2 has no local history -> falls back to global list
    expect(getPromptHistory(2, { storage })).toEqual([
      'first global prompt',
      'second prompt',
    ])

    // Session 2 sends a prompt -> session prompt comes first, then global fallback
    recordPromptHistory('session two prompt', 2, storage)
    expect(getPromptHistory(2, { storage })).toEqual([
      'session two prompt',
      'first global prompt',
      'second prompt',
    ])
    expect(getPromptHistory(2, { storage, includeGlobalFallback: false })).toEqual([
      'session two prompt',
    ])

    // Cap at 50 entries
    for (let i = 0; i < 65; i++) {
      recordPromptHistory(`prompt-${i}`, 3, storage)
    }
    const s3 = getPromptHistory(3, { storage, includeGlobalFallback: false })
    expect(s3).toHaveLength(PROMPT_HISTORY_MAX)
    expect(s3[0]).toBe('prompt-64')
    expect(s3[s3.length - 1]).toBe('prompt-15')
  })

  it('evicts oldest sessions beyond 60 and tolerates corrupt storage', () => {
    for (let sid = 1; sid <= PROMPT_HISTORY_MAX_SESSIONS + 5; sid++) {
      recordPromptHistory(`p-${sid}`, sid, storage)
    }
    expect(getPromptHistory(1, { storage, includeGlobalFallback: false })).toEqual([])
    expect(getPromptHistory(PROMPT_HISTORY_MAX_SESSIONS + 5, { storage, includeGlobalFallback: false })).toEqual([
      `p-${PROMPT_HISTORY_MAX_SESSIONS + 5}`,
    ])

    storage.setItem('aether:prompt-history:v1:global', '{bad json')
    expect(getPromptHistory(null, { storage })).toEqual([])
    expect(pushPromptToList(['a', 'b'], '   ')).toEqual(['a', 'b'])

    clearPromptHistory(null, storage)
    expect(getPromptHistory(PROMPT_HISTORY_MAX_SESSIONS + 5, { storage })).toEqual([])
  })

  it('steps backwards with ArrowUp and restores saved draft with ArrowDown', () => {
    const entries = ['latest prompt', 'older prompt', 'oldest prompt']
    let state = createPromptHistoryNavState()

    // ArrowDown when not navigating is ignored
    const noopDown = stepPromptHistory({
      direction: 'down',
      entries,
      state,
      currentValue: '',
      selectionStart: 0,
    })
    expect(noopDown.handled).toBe(false)

    // ArrowUp from empty composer enters history at index 0
    const s1 = stepPromptHistory({
      direction: 'up',
      entries,
      state,
      currentValue: '',
      selectionStart: 0,
    })
    expect(s1.handled).toBe(true)
    expect(s1.nextValue).toBe('latest prompt')
    expect(s1.state.index).toBe(0)
    expect(s1.cursorPos).toBe('latest prompt'.length)
    state = s1.state

    // ArrowUp again steps to older prompt
    const s2 = stepPromptHistory({
      direction: 'up',
      entries,
      state,
      currentValue: s1.nextValue,
      selectionStart: s1.cursorPos,
    })
    expect(s2.handled).toBe(true)
    expect(s2.nextValue).toBe('older prompt')
    expect(s2.state.index).toBe(1)
    state = s2.state

    // ArrowUp to oldest, then clamp at oldest
    const s3 = stepPromptHistory({
      direction: 'up',
      entries,
      state,
      currentValue: s2.nextValue,
      selectionStart: s2.cursorPos,
    })
    expect(s3.nextValue).toBe('oldest prompt')
    expect(s3.state.index).toBe(2)

    const s4 = stepPromptHistory({
      direction: 'up',
      entries,
      state: s3.state,
      currentValue: s3.nextValue,
      selectionStart: s3.cursorPos,
    })
    expect(s4.handled).toBe(true)
    expect(s4.nextValue).toBe('oldest prompt')
    expect(s4.state.index).toBe(2)

    // Step all the way back down and restore saved draft
    const d1 = stepPromptHistory({ direction: 'down', entries, state: s4.state, currentValue: s4.nextValue, selectionStart: s4.cursorPos })
    expect(d1.nextValue).toBe('older prompt')
    const d2 = stepPromptHistory({ direction: 'down', entries, state: d1.state, currentValue: d1.nextValue, selectionStart: d1.cursorPos })
    expect(d2.nextValue).toBe('latest prompt')
    const d3 = stepPromptHistory({ direction: 'down', entries, state: d2.state, currentValue: d2.nextValue, selectionStart: d2.cursorPos })
    expect(d3.handled).toBe(true)
    expect(d3.nextValue).toBe('')
    expect(d3.state.index).toBe(-1)
  })

  it('preserves unsent draft, respects multiline first/last line cursor bounds, and ignores non-collapsed selections', () => {
    const entries = ['line 1\nline 2', 'single line']

    // Non-empty draft blocks entering when requireEmptyToEnter is true
    const blocked = stepPromptHistory({
      direction: 'up',
      entries,
      state: createPromptHistoryNavState(),
      currentValue: 'unsent draft',
      selectionStart: 12,
    })
    expect(blocked.handled).toBe(false)

    // Saving whitespace or explicit draft restores it on ArrowDown
    const entered = stepPromptHistory({
      direction: 'up',
      entries,
      state: createPromptHistoryNavState(),
      currentValue: '  ',
      selectionStart: 2,
    })
    expect(entered.handled).toBe(true)
    expect(entered.nextValue).toBe('line 1\nline 2')
    // Caret lands at end of first line so repeated ArrowUp works immediately
    expect(isCursorOnFirstLine(entered.nextValue, entered.cursorPos)).toBe(true)
    expect(isCursorOnLastLine(entered.nextValue, entered.cursorPos)).toBe(false)

    // ArrowDown while caret is still on first line of a multiline prompt lets editor move down first
    const downFirstLine = stepPromptHistory({
      direction: 'down',
      entries,
      state: entered.state,
      currentValue: entered.nextValue,
      selectionStart: 2,
    })
    expect(downFirstLine.handled).toBe(false)

    // ArrowUp while caret is on second line lets editor move up first
    const upSecondLine = stepPromptHistory({
      direction: 'up',
      entries,
      state: entered.state,
      currentValue: entered.nextValue,
      selectionStart: entered.nextValue.length,
    })
    expect(upSecondLine.handled).toBe(false)

    // ArrowDown from last line restores saved draft
    const downLastLine = stepPromptHistory({
      direction: 'down',
      entries,
      state: entered.state,
      currentValue: entered.nextValue,
      selectionStart: entered.nextValue.length,
    })
    expect(downLastLine.handled).toBe(true)
    expect(downLastLine.nextValue).toBe('  ')
    expect(downLastLine.state.index).toBe(-1)

    // Non-collapsed selection does not hijack navigation
    expect(isCursorOnFirstLine('abc', 0, 2)).toBe(false)
    expect(isCursorOnLastLine('abc', 0, 2)).toBe(false)
  })
})

describe('Per-Session Reading Scroll Position Memory', () => {
  let storage: MemoryStorage

  beforeEach(() => {
    storage = new MemoryStorage()
    clearSessionScrollMemory(storage)
  })

  it('saves, restores from sessionStorage, and enforces 60-session LRU cap', () => {
    saveSessionScrollPosition(10, { distanceFromBottom: 420, atBottom: false }, { storage })
    saveSessionScrollPosition(11, { distanceFromBottom: 12, atBottom: true }, { storage })

    expect(getSessionScrollPosition(10, storage)).toEqual({ distanceFromBottom: 420, atBottom: false })
    expect(getSessionScrollPosition(11, storage)).toEqual({ distanceFromBottom: 12, atBottom: true })

    // Simulate reload by clearing in-memory map while keeping sessionStorage intact
    const snapshot = storage.getItem(SCROLL_STORAGE_KEY)!
    clearSessionScrollMemory(null)
    storage.setItem(SCROLL_STORAGE_KEY, snapshot)
    expect(getSessionScrollPosition(10, storage)).toEqual({ distanceFromBottom: 420, atBottom: false })

    // LRU cap at 60 sessions
    clearSessionScrollMemory(storage)
    for (let sid = 1; sid <= SCROLL_MEMORY_MAX_SESSIONS + 5; sid++) {
      saveSessionScrollPosition(sid, { distanceFromBottom: sid * 10, atBottom: false }, { storage })
    }
    expect(getSessionScrollPosition(1, storage)).toBeNull()
    expect(getSessionScrollPosition(5, storage)).toBeNull()
    expect(getSessionScrollPosition(6, storage)).toEqual({ distanceFromBottom: 60, atBottom: false })
    expect(getSessionScrollPosition(SCROLL_MEMORY_MAX_SESSIONS + 5, storage)).toEqual({
      distanceFromBottom: (SCROLL_MEMORY_MAX_SESSIONS + 5) * 10,
      atBottom: false,
    })
  })

  it('computes restored scrollTop properly for reading-up vs bottom-pinned sessions', () => {
    // Scrolled up (> 80px from bottom): restore exact reading anchor
    expect(computeRestoredScrollTop(2000, 600, { distanceFromBottom: 450, atBottom: false })).toEqual({
      scrollTop: 950,
      atBottom: false,
    })

    // Clamps cleanly at 0 when content shrank
    expect(computeRestoredScrollTop(700, 600, { distanceFromBottom: 500, atBottom: false })).toEqual({
      scrollTop: 0,
      atBottom: false,
    })

    // Distance <= 80 or atBottom === true pins to bottom
    expect(computeRestoredScrollTop(2000, 600, { distanceFromBottom: 80, atBottom: false })).toEqual({
      scrollTop: 1400,
      atBottom: true,
    })
    expect(computeRestoredScrollTop(2000, 600, { distanceFromBottom: 300, atBottom: true })).toEqual({
      scrollTop: 1400,
      atBottom: true,
    })
    expect(computeRestoredScrollTop(2000, 600, null)).toEqual({
      scrollTop: 1400,
      atBottom: true,
    })
  })
})

describe('Queue Persistence Serialization', () => {
  let storage: MemoryStorage

  beforeEach(() => {
    storage = new MemoryStorage()
    clearPersistedQueuedMessages(storage)
  })

  it('persists text items and snippets per session while skipping bulky binary attachments', () => {
    const items = [
      {
        id: 1,
        sessionId: 42,
        content: 'Run tests after patch',
        attachments: [{ name: 'big.png', mime: 'image/png', kind: 'image' as const, dataUrl: 'data:image/png;base64,' + 'A'.repeat(2000) }],
        snippets: [{ id: 10, content: 'const a = 1', preview: 'const a = 1' }],
      },
      {
        id: 2,
        sessionId: 42,
        content: '   ',
        attachments: [{ name: 'only-image.png', mime: 'image/png', kind: 'image' as const, dataUrl: 'data:image/png;base64,BBB' }],
      },
      {
        id: 3,
        sessionId: 99,
        content: 'Review PR diff',
      },
    ]

    const serialized = serializeQueuedMessages(items)
    expect(Object.keys(serialized)).toEqual(['42', '99'])
    expect(serialized['42']).toHaveLength(1)
    expect(serialized['42'][0]).toEqual({
      id: 1,
      sessionId: 42,
      content: 'Run tests after patch',
      snippets: [{ id: 10, content: 'const a = 1', preview: 'const a = 1' }],
    })
    expect((serialized['42'][0] as any).attachments).toBeUndefined()

    saveQueuedMessages(items, storage)
    expect(loadQueuedMessages(42, storage)).toHaveLength(1)
    expect(loadQueuedMessages(99, storage)).toEqual([{ id: 3, sessionId: 99, content: 'Review PR diff' }])
    expect(loadQueuedMessages(undefined, storage)).toHaveLength(2)

    // Corrupt storage degrades safely
    storage.setItem(QUEUE_STORAGE_KEY, 'not-json')
    expect(loadQueuedMessages(undefined, storage)).toEqual([])
  })
})

describe('Telemetry Math: Prompt Cache Hit Rate, tok/s & Context Breakdown', () => {
  it('computes cache hit rate accurately using cacheRead / (input + cacheRead)', () => {
    expect(computeCacheStats(null)).toBeNull()
    expect(computeCacheStats({ inputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0 })).toBeNull()

    expect(computeCacheStats({ inputTokens: 200, cacheReadTokens: 800, cacheWriteTokens: 50 })).toEqual({
      hitRatePct: 80,
      cacheReadTokens: 800,
      cacheWriteTokens: 50,
    })

    // Cache write only -> 0% hit rate still surfaced
    expect(computeCacheStats({ inputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 500 })).toEqual({
      hitRatePct: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 500,
    })

    // 100% cache hit when uncached input is 0
    expect(computeCacheStats({ inputTokens: 0, cacheReadTokens: 1200 })).toEqual({
      hitRatePct: 100,
      cacheReadTokens: 1200,
      cacheWriteTokens: 0,
    })
  })

  it('computes and formats throughput (tok/s)', () => {
    expect(computeTokensPerSec(100, 2000)).toBe(50)
    expect(computeTokensPerSec(100, 30)).toBeUndefined()
    expect(computeTokensPerSec(0, 2000)).toBeUndefined()

    expect(formatTokensPerSec(undefined)).toBeNull()
    expect(formatTokensPerSec(0)).toBeNull()
    expect(formatTokensPerSec(42.34)).toBe('42.3 tok/s')
    expect(formatTokensPerSec(148.6)).toBe('149 tok/s')
  })

  it('breaks down context tokens across User, Assistant, Tool Results, and System/Overhead', () => {
    const breakdown = computeContextBreakdown(
      [
        { id: 1, role: 'system', content: 'You are an expert assistant.' },
        { id: 2, role: 'user', content: 'Please inspect main.ts and fix the lint error.' },
        { id: 3, role: 'assistant', content: 'Checking main.ts now.', thinking_content: 'Let me read the file first.' },
        { id: 4, role: 'tool', content: 'export const ok = true\n'.repeat(20) },
      ],
      {
        3: [{ name: 'read_file', args: { path: 'main.ts' }, result: 'console.log("hello world")' }],
      }
    )

    expect(breakdown.totalTokens).toBeGreaterThan(0)
    const byKey = Object.fromEntries(breakdown.segments.map((s) => [s.key, s]))
    expect(byKey.user.tokens).toBeGreaterThan(0)
    expect(byKey.assistant.tokens).toBeGreaterThan(0)
    expect(byKey.tool.tokens).toBeGreaterThan(0)
    expect(byKey.system.tokens).toBeGreaterThan(100)
    expect(
      byKey.user.tokens + byKey.assistant.tokens + byKey.tool.tokens + byKey.system.tokens
    ).toBe(breakdown.totalTokens)
    const pctSum = breakdown.segments.reduce((acc, s) => acc + s.pct, 0)
    expect(pctSum).toBeGreaterThan(99)
    expect(pctSum).toBeLessThanOrEqual(100.5)
  })
})

describe('Code-Block Artifact Preview Trigger (markdownDom)', () => {
  it('resolves previewable languages and ignores non-previewable code languages', () => {
    expect(resolveCodePreviewKind('html')).toBe('html')
    expect(resolveCodePreviewKind('HTM')).toBe('html')
    expect(resolveCodePreviewKind('svg')).toBe('svg')
    expect(resolveCodePreviewKind('mermaid')).toBe('mermaid')
    expect(resolveCodePreviewKind('csv')).toBe('csv')
    expect(resolveCodePreviewKind('markdown')).toBe('markdown')
    expect(resolveCodePreviewKind('md')).toBe('markdown')
    expect(resolveCodePreviewKind('typescript')).toBeNull()
    expect(resolveCodePreviewKind('python')).toBeNull()
  })

  it('dispatches aether:preview-artifact on [data-preview-code] click with derived title and content', () => {
    const dispatched: CustomEvent[] = []
    const prevWin = (globalThis as any).window
    ;(globalThis as any).window = {
      dispatchEvent: (ev: CustomEvent) => {
        dispatched.push(ev)
        return true
      },
    }
    try {
      const copyBtn = {
        getAttribute: (name: string) =>
          name === 'data-code' ? '<html><head><title>Sales Chart</title></head><body>Hi</body></html>' : null,
      }
      const pre = {
        querySelector: (sel: string) => (sel.includes('.code-copy') ? copyBtn : null),
      } as unknown as HTMLElement
      const triggerBtn = {
        getAttribute: (name: string) => {
          if (name === 'data-preview-kind') return 'html'
          if (name === 'data-preview-lang') return 'html'
          return null
        },
        closest: (sel: string) => {
          if (sel === '[data-preview-code]') return triggerBtn
          if (sel === 'pre.code-block') return pre
          return null
        },
      } as unknown as HTMLElement

      const payload = extractCodeBlockPreviewPayload(triggerBtn, pre)
      expect(payload).toEqual({
        kind: 'html',
        title: 'Sales Chart',
        content: '<html><head><title>Sales Chart</title></head><body>Hi</body></html>',
        language: 'html',
      })

      const stopPropagation = vi.fn()
      const handled = handleMarkdownContainerClick(
        { target: triggerBtn, stopPropagation } as unknown as React.MouseEvent,
        null,
        vi.fn()
      )
      expect(handled).toBe(true)
      expect(stopPropagation).toHaveBeenCalledTimes(1)
      expect(dispatched).toHaveLength(1)
      expect(dispatched[0].type).toBe('aether:preview-artifact')
      expect(dispatched[0].detail).toEqual(payload)
      // injectCodePreviewButtons safely returns 0 without DOM
      expect(injectCodePreviewButtons(null)).toBe(0)
    } finally {
      ;(globalThis as any).window = prevWin
    }
  })
})

describe('Queue Pause-on-Stop Protection & Usage Telemetry Wiring', () => {
  it('pauses queue automatically on stopGeneration and blocks flush until resumed', async () => {
    const sent: string[] = []
    const prevWin = (globalThis as any).window
    ;(globalThis as any).window = {
      electronAPI: {
        chat: { stop: vi.fn(async () => {}) },
        arena: { stop: vi.fn(async () => {}) },
        message: { list: vi.fn(async () => []) },
      },
    }
    try {
      useStore.setState({
        currentSessionId: 7,
        sessions: [{ id: 7, title: 'S7', created_at: '', updated_at: '', pinned: 0 } as any],
        streamingBySession: { 7: { content: 'partial', messageId: 70 } },
        queuedMessages: [{ id: 1, sessionId: 7, content: 'next turn' }],
        queuePaused: false,
        sendMessage: (async (c: string) => { sent.push(c) }) as any,
      })

      await useStore.getState().stopGeneration()
      expect(useStore.getState().queuePaused).toBe(true)
      expect(useStore.getState().queuedMessages).toHaveLength(1)

      // Flushing while paused does nothing
      await useStore.getState().flushNextQueued()
      expect(sent).toEqual([])
      expect(useStore.getState().queuedMessages).toHaveLength(1)

      // Resuming and flushing sends the queued message
      useStore.getState().setQueuePaused(false)
      await useStore.getState().flushNextQueued()
      expect(sent).toEqual(['next turn'])
      expect(useStore.getState().queuedMessages).toHaveLength(0)
    } finally {
      ;(globalThis as any).window = prevWin
    }
  })

  it('forwards cache & tok/s from toolLoopCallbacks.onUsage and accumulates in SessionUsage via ensureUsageListener', async () => {
    const { createRequire } = await import('node:module')
    const req = createRequire(import.meta.url)
    const { buildToolLoopCallbacks } = req('../../electron/ipc/toolLoopCallbacks.js') as {
      buildToolLoopCallbacks: (opts: Record<string, unknown>) => { onUsage: (u: Record<string, unknown>) => void }
    }
    const emitted: Array<{ channel: string; payload: any }> = []
    const cb = buildToolLoopCallbacks({
      db: {},
      send: (channel: string, payload: any) => emitted.push({ channel, payload }),
      sessionId: 88,
      msgId: 8801,
      controller: new AbortController(),
      source: 'chat',
      allowRules: null,
      model: { input_price_per_1k: 0.003, output_price_per_1k: 0.015 },
    })

    // Anthropic-style cache fields + latencyMs
    cb.onUsage({
      input: 1000,
      output: 120,
      cache_read_input_tokens: 600,
      cache_creation_input_tokens: 150,
      latencyMs: 2000,
    })

    // OpenAI-style prompt_tokens_details.cached_tokens + defaults when absent
    cb.onUsage({
      input: 1500,
      output: 120,
      prompt_tokens_details: { cached_tokens: 900 },
    })

    const usageEvts = emitted.filter((e) => e.channel === 'chat:usage')
    expect(usageEvts).toHaveLength(2)
    expect(usageEvts[0].payload).toMatchObject({
      sessionId: 88,
      messageId: 8801,
      inputTokens: 1000,
      outputTokens: 120,
      cacheReadTokens: 600,
      cacheWriteTokens: 150,
      tokensPerSec: 60,
    })
    expect(usageEvts[1].payload).toMatchObject({
      sessionId: 88,
      messageId: 8801,
      inputTokens: 1500,
      outputTokens: 120,
      cacheReadTokens: 900,
      cacheWriteTokens: 0,
    })

    // Now test ensureUsageListener accumulation across rounds
    let usageCb: ((p: any) => void) | null = null
    const prevWin = (globalThis as any).window
    ;(globalThis as any).window = {
      electronAPI: {
        chat: {
          onUsage: (fn: (p: any) => void) => {
            usageCb = fn
            return () => {}
          },
        },
      },
    }
    try {
      useStore.setState({ usageBySession: {}, turnUsageBySession: {} })
      ensureUsageListener()
      if (usageCb) {
        // Round 1 of message 9001
        ;(usageCb as (p: any) => void)({
          sessionId: 88,
          messageId: 9001,
          inputTokens: 1000,
          outputTokens: 100,
          costUsd: 0.01,
          cacheReadTokens: 600,
          cacheWriteTokens: 100,
          tokensPerSec: 50,
        })
        // Round 2 of message 9001 (cumulative loop totals)
        ;(usageCb as (p: any) => void)({
          sessionId: 88,
          messageId: 9001,
          inputTokens: 2200,
          outputTokens: 250,
          costUsd: 0.025,
          cacheReadTokens: 1500,
          cacheWriteTokens: 100,
          tokensPerSec: 62.5,
        })
        const u = useStore.getState().usageBySession[88]
        expect(u.inputTokens).toBe(2200)
        expect(u.outputTokens).toBe(250)
        expect(u.cacheReadTokens).toBe(1500)
        expect(u.cacheWriteTokens).toBe(100)
        expect(u.lastTokensPerSec).toBe(62.5)
      }
    } finally {
      ;(globalThis as any).window = prevWin
    }
  })
})
