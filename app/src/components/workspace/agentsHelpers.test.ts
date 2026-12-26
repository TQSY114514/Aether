import { describe, it, expect } from 'vitest'
import {
  classifySubagentStatus,
  isSubagentActive,
  isSubagentTerminal,
  getSubagentStatusLabel,
  getSubagentStatusTone,
  truncateProviderName,
  getEndpointKindLabel,
  formatTtftMs,
  formatElapsedMs,
  formatIdleMs,
  isIdleWarning,
  formatCompactCount,
  formatTokenSummary,
  formatCostUsd,
  formatIntervalMs,
  formatSwapPills,
  toneBadgeStyle,
  tl,
  mergeSubagentRecord,
  mergeStreamEventLists,
  mergeLiveStreamEvents,
  mergeTailText,
  flattenStoreSubagents,
  mergeSubagentSources,
  groupSubagents,
  applySubagentStreamDelta,
  applySubagentToolDelta,
  applySubagentProgressDelta,
  normalizeToolEvents,
  type SubagentRecord,
} from './agentsHelpers'

describe('agentsHelpers — status classification', () => {
  it('classifies running, stalled, done, error, and cancelled statuses accurately', () => {
    expect(classifySubagentStatus('running')).toBe('running')
    expect(classifySubagentStatus('swapping_model')).toBe('running')
    expect(classifySubagentStatus('stalled_suspected')).toBe('stalled')
    expect(classifySubagentStatus('done')).toBe('done')
    expect(classifySubagentStatus('completed')).toBe('done')
    expect(classifySubagentStatus('error')).toBe('error')
    expect(classifySubagentStatus('failed')).toBe('error')
    expect(classifySubagentStatus('timeout')).toBe('error')
    expect(classifySubagentStatus('cancelled')).toBe('cancelled')
    expect(classifySubagentStatus('')).toBe('running')
  })

  it('distinguishes active vs terminal and derives labels and tones', () => {
    expect(isSubagentActive('running')).toBe(true)
    expect(isSubagentActive('stalled_suspected')).toBe(true)
    expect(isSubagentTerminal('completed')).toBe(true)
    expect(isSubagentTerminal('failed')).toBe(true)
    expect(isSubagentTerminal('cancelled')).toBe(true)

    expect(getSubagentStatusLabel('swapping_model')).toBe('Swapping Model')
    expect(getSubagentStatusLabel('timeout')).toBe('Timeout')
    expect(getSubagentStatusLabel('stalled_suspected')).toBe('Stalled')
    expect(getSubagentStatusTone('running')).toBe('accent')
    expect(getSubagentStatusTone('stalled_suspected')).toBe('warning')
    expect(getSubagentStatusTone('done')).toBe('success')
    expect(getSubagentStatusTone('failed')).toBe('error')
    expect(getSubagentStatusTone('cancelled')).toBe('muted')
  })
})

describe('agentsHelpers — formatting utilities', () => {
  it('formats elapsed time across ms, seconds, minutes, hours, and live startedAt', () => {
    expect(formatElapsedMs(0)).toBe('0s')
    expect(formatElapsedMs(420)).toBe('420ms')
    expect(formatElapsedMs(12_340)).toBe('12.3s')
    expect(formatElapsedMs(125_000)).toBe('2m 5s')
    expect(formatElapsedMs(180_000)).toBe('3m')
    expect(formatElapsedMs(3_720_000)).toBe('1h 2m')
    expect(formatElapsedMs(null, 10_000, true, 14_500)).toBe('4.5s')
    expect(formatElapsedMs(null, 10_000, false, 14_500)).toBe('0s')
  })

  it('formats idle duration and computes 15s idle warning threshold', () => {
    expect(formatIdleMs(500)).toBe('0s')
    expect(formatIdleMs(14_999)).toBe('14s')
    expect(formatIdleMs(65_000)).toBe('1m 5s')
    expect(isIdleWarning(14_999, true)).toBe(false)
    expect(isIdleWarning(15_000, true)).toBe(true)
    expect(isIdleWarning(20_000, false)).toBe(false)
  })

  it('formats TTFT, provider truncation, endpoint labels, tokens, cost, and cron intervals', () => {
    expect(formatTtftMs(null)).toBe('pending')
    expect(formatTtftMs(320)).toBe('320ms')
    expect(formatTtftMs(1450)).toBe('1.5s')
    expect(truncateProviderName('OpenAI')).toBe('OpenAI')
    expect(truncateProviderName('Very Long Custom Relay Provider')).toBe('Very Long Cu...')
    expect(getEndpointKindLabel('official_direct')).toBe('Official Direct')
    expect(getEndpointKindLabel('local_engine')).toBe('Local Engine')

    expect(formatCompactCount(950)).toBe('950')
    expect(formatCompactCount(12_400)).toBe('12.4k')
    expect(formatCompactCount(1_500_000)).toBe('1.5M')
    expect(formatTokenSummary(1200, 480)).toBe('1.2k in / 480 out')
    expect(formatTokenSummary(null, 500)).toBe('500 tok')
    expect(formatTokenSummary(0, 0)).toBe('')

    expect(formatCostUsd(0)).toBe('')
    expect(formatCostUsd(0.00004)).toBe('<$0.0001')
    expect(formatCostUsd(0.0042)).toBe('$0.0042')
    expect(formatCostUsd(0.125)).toBe('$0.125')
    expect(formatCostUsd(2.5)).toBe('$2.50')

    expect(formatIntervalMs(30_000)).toBe('Every 30s')
    expect(formatIntervalMs(900_000)).toBe('Every 15m')
    expect(formatIntervalMs(7_200_000)).toBe('Every 2h')
    expect(formatIntervalMs(86_400_000)).toBe('Every 1d')
  })

  it('extracts swap pills skipping initial_spawn and keeps label copy arrow-free', () => {
    const pills = formatSwapPills([
      { providerId: 1, modelId: 'gpt-4o-mini', reason: 'initial_spawn' },
      { from: '1/gpt-4o-mini', to: '2/claude-sonnet-4', reason: 'stalled' },
    ])
    expect(pills).toHaveLength(1)
    expect(pills[0]).toMatchObject({ index: 1, label: 'Swap 1', fromLabel: '1/gpt-4o-mini', toLabel: '2/claude-sonnet-4', reason: 'stalled' })
  })

  it('returns theme-token badge styles and localizes with fallback interpolation', () => {
    expect(toneBadgeStyle('error').color).toBe('var(--error)')
    expect(toneBadgeStyle('muted').backgroundColor).toBe('var(--bg-secondary)')
    const fakeT = (k: string) => (k === 'known.key' ? 'Localized' : k)
    expect(tl(fakeT, 'known.key', 'Fallback')).toBe('Localized')
    expect(tl(fakeT, 'missing.key', 'Swapped to {0}', 'o3-mini')).toBe('Swapped to o3-mini')
  })
})

describe('agentsHelpers — pure merging & real-time deltas', () => {
  it('merges IPC list, store subagentsByMessage, and live deltas without duplicates or lost fields', () => {
    const ipcItems = [
      {
        id: 'sub_1',
        childSessionId: 42,
        parentSessionId: 10,
        name: 'Explorer',
        role: 'explore',
        task: 'Audit IPC handlers',
        status: 'running',
        providerName: 'Anthropic',
        modelId: 'claude-sonnet-4',
        ttftMs: 410,
        startedAt: 1000,
        inputTokens: 1200,
        outputTokens: 300,
        costUsd: 0.0081,
      },
      {
        id: 'sub_2',
        childSessionId: 43,
        parentSessionId: 99,
        name: 'OtherSessionAgent',
        task: 'Other work',
        status: 'completed',
        startedAt: 2000,
      },
    ]

    const storeByMessage = {
      501: [
        {
          id: 'sub_1',
          name: 'Explorer',
          task: 'Audit IPC handlers',
          status: 'running',
          taskId: 77,
          currentTool: 'grep_search',
        },
      ],
    }

    let deltas = {}
    deltas = applySubagentStreamDelta(deltas, { subagentId: 'sub_1', type: 'thinking', delta: 'Inspecting handlers...' })
    deltas = applySubagentStreamDelta(deltas, { subagentId: 'sub_1', type: 'text', delta: 'Found 3 handlers.' })
    deltas = applySubagentToolDelta(deltas, {
      subagentId: 'sub_1',
      tool: { name: 'read_file', args: { path: 'app/electron/preload.js' } },
      timestamp: 1500,
    })

    const all = mergeSubagentSources({
      ipcItems,
      storeByMessage,
      liveDeltas: deltas,
      activeSessionId: 10,
      filterScope: 'all',
    })
    expect(all).toHaveLength(2)
    expect(all[0].id).toBe('sub_1') // Active sorted before completed
    expect(all[0].taskId).toBe(77) // Preserved from storeByMessage
    expect(all[0].messageId).toBe(501)
    expect(all[0].providerName).toBe('Anthropic') // Preserved from IPC
    expect(all[0].inputTokens).toBe(1200)
    expect(all[0].liveThinkingTail).toBe('Inspecting handlers...')
    expect(all[0].liveOutputTail).toBe('Found 3 handlers.')
    expect(all[0].currentTool).toBe('read_file') // Live delta overrides earlier store currentTool
    expect(all[0].streamEvents).toHaveLength(1)

    const currentOnly = mergeSubagentSources({
      ipcItems,
      storeByMessage,
      liveDeltas: deltas,
      activeSessionId: 10,
      filterScope: 'current',
    })
    expect(currentOnly.map((x) => x.id)).toEqual(['sub_1'])
  })

  it('deduplicates records sharing childSessionId across DB rows and store items', () => {
    const merged = mergeSubagentSources({
      ipcItems: [{ id: 'session_88', childSessionId: 88, parentSessionId: 5, name: 'Worker', task: 'Fix bug', status: 'completed', output: 'Done' }],
      storeByMessage: { 12: [{ id: 'sub_abc', childSessionId: 88, name: 'Worker', task: 'Fix bug', status: 'running', taskId: 9 }] },
      activeSessionId: 5,
      filterScope: 'current',
    })
    expect(merged).toHaveLength(1)
    expect(merged[0].status).toBe('completed') // Must not regress back to running!
    expect(merged[0].taskId).toBe(9)
    expect(merged[0].output).toBe('Done')
  })

  it('does not regress terminal IPC subagent when status-less live tool/stream deltas exist', () => {
    let deltas = applySubagentStreamDelta({}, { subagentId: 'sub_done', type: 'text', delta: 'final token' })
    deltas = applySubagentToolDelta(deltas, { subagentId: 'sub_done', tool: { name: 'read_file', result: 'ok' } })
    deltas = applySubagentProgressDelta(deltas, { subagentId: 'sub_done', text: 'Wrapping up' })

    const items = mergeSubagentSources({
      ipcItems: [{ id: 'sub_done', name: 'Finisher', task: 'Ship', status: 'completed', output: 'All good' }],
      liveDeltas: deltas,
      filterScope: 'all',
    })
    expect(items).toHaveLength(1)
    expect(items[0].name).toBe('Finisher')
    expect(items[0].status).toBe('completed')
    expect(items[0].currentTool).toBeNull()
  })

  it('preserves IPC name, error, and currentTool when partial progress deltas arrive and routes stream-typed progress', () => {
    let deltas = applySubagentProgressDelta({}, { subagentId: 'sub_err', text: 'Retrying step' })
    deltas = applySubagentProgressDelta(deltas, { subagentId: 'sub_err', type: 'thinking_delta', delta: 'Check logs' })
    deltas = applySubagentProgressDelta(deltas, { subagentId: 'sub_err', type: 'text_delta', delta: 'Done.' })

    const items = mergeSubagentSources({
      ipcItems: [{ id: 'sub_err', name: 'Auditor', task: 'Verify', status: 'running', currentTool: 'grep_search', error: 'Transient 429' }],
      liveDeltas: deltas,
      filterScope: 'all',
    })
    expect(items[0].name).toBe('Auditor')
    expect(items[0].currentTool).toBe('grep_search')
    expect(items[0].error).toBe('Transient 429')
    expect(items[0].currentStatus).toBe('Retrying step')
    expect(items[0].liveThinkingTail).toBe('Check logs')
    expect(items[0].liveOutputTail).toBe('Done.')
  })

  it('clears currentTool on tool completion and groups active vs completed cleanly', () => {
    let deltas = applySubagentToolDelta({}, { subagentId: 's1', tool: { name: 'run_command', args: { command: 'npm test' } } })
    expect(deltas.s1.currentTool).toBe('run_command')
    deltas = applySubagentToolDelta(deltas, { subagentId: 's1', tool: { name: 'run_command', result: 'PASS', latencyMs: 820 } })
    expect(deltas.s1.currentTool).toBeNull()

    const base: SubagentRecord = { id: 'a', name: 'A', task: 't', status: 'running', startedAt: 100 }
    const stalled: SubagentRecord = { id: 'b', name: 'B', task: 't', status: 'stalled_suspected', startedAt: 200 }
    const done: SubagentRecord = { id: 'c', name: 'C', task: 't', status: 'done', startedAt: 300 }
    const grouped = groupSubagents([base, stalled, done])
    expect(grouped.active.map((x) => x.id)).toEqual(['a', 'b'])
    expect(grouped.completed.map((x) => x.id)).toEqual(['c'])

    const updated = mergeSubagentRecord(stalled, { status: 'running', idleSinceLastActivityMs: 0 })
    expect(updated.status).toBe('running')
    expect(flattenStoreSubagents({ 1: [{ id: 'x', task: 'hi', status: 'done' }] }, 7)[0].parentSessionId).toBe(7)
  })
})

describe('agentsHelpers — structured tool-event normalizer', () => {
  it('coalesces JSON-encoded SubagentLiveBuffer start + result pairs and filters text/thinking chunks', () => {
    const cards = normalizeToolEvents({
      streamEvents: [
        { seq: 1, type: 'thinking', content: 'Let me inspect package.json' },
        { seq: 2, type: 'text', content: 'Checking dependencies...' },
        { seq: 3, type: 'tool_call_start', content: JSON.stringify({ name: 'read_file', args: { path: 'app/package.json', startLine: 1 } }) },
        { seq: 4, type: 'tool_result', content: JSON.stringify({ name: 'read_file', result: '{"name":"aether"}', latencyMs: 42 }) },
        { seq: 5, type: 'parent_steer', content: 'Focus only on workspace components.' },
        { seq: 6, type: 'model_hot_swap', content: 'Swapped to 2/claude-sonnet-4' },
        { seq: 7, type: 'tool_call_start', content: JSON.stringify({ name: 'run_command', args: { command: 'npm test' } }) },
        { seq: 8, type: 'tool_error', content: JSON.stringify({ name: 'run_command', error: 'Exit code 1' }) },
      ],
    })

    expect(cards).toHaveLength(4)
    expect(cards[0]).toMatchObject({
      kind: 'tool',
      toolName: 'read_file',
      summary: 'app/package.json',
      status: 'done',
      latencyMs: 42,
      resultText: '{"name":"aether"}',
    })
    expect(cards[0].argsPreview[0]).toEqual({ key: 'path', value: 'app/package.json' })
    expect(cards[1]).toMatchObject({ kind: 'steer', toolName: 'Steering Instruction', status: 'info' })
    expect(cards[2]).toMatchObject({ kind: 'hot_swap', toolName: 'Model Hot-Swap', status: 'info' })
    expect(cards[3]).toMatchObject({ kind: 'tool', toolName: 'run_command', summary: 'npm test', status: 'error', errorText: 'Exit code 1' })
  })

  it('deduplicates persisted toolCalls against overlapping live events while keeping repeated calls and currentTool', () => {
    const cards = normalizeToolEvents({
      toolCalls: [
        { id: 'p1', name: 'read_file', args: { path: 'src/a.ts' }, result: 'v1', latencyMs: 10 },
      ],
      streamEvents: [
        { seq: 1, type: 'tool_result', name: 'read_file', args: { path: 'src/a.ts' }, result: 'v1', latencyMs: 10 },
        { seq: 2, type: 'tool_result', name: 'read_file', args: { path: 'src/a.ts' }, result: 'v2', latencyMs: 12 },
        { seq: 3, type: 'tool_result', content: '{not-valid-json' },
      ],
      currentTool: 'grep_search',
    })

    const readCards = cards.filter((c) => c.toolName === 'read_file')
    expect(readCards).toHaveLength(2)
    expect(readCards[1].resultText).toBe('v2')
    expect(cards.some((c) => c.toolName === 'grep_search' && c.status === 'running')).toBe(true)
  })

  it('coalesces parseLiveToolEvents-shaped toolCalls pairs and recovers toolName from truncated JSON payloads', () => {
    const cards = normalizeToolEvents({
      toolCalls: [
        { seq: 1, type: 'tool_call_start', name: 'read_file', args: { path: 'src/app.ts' }, result: null, error: null },
        { seq: 2, type: 'tool_result', name: 'read_file', args: { path: 'src/app.ts' }, result: 'ok', error: null, latencyMs: 18 },
      ],
      streamEvents: [
        { seq: 1, type: 'tool_call_start', content: JSON.stringify({ name: 'read_file', args: { path: 'src/app.ts' } }) },
        { seq: 2, type: 'tool_result', content: JSON.stringify({ name: 'read_file', args: { path: 'src/app.ts' }, result: 'ok', latencyMs: 18 }) },
        { seq: 3, type: 'tool_call_start', content: JSON.stringify({ name: 'grep_search', args: { query: 'TODO' } }) },
        { seq: 4, type: 'tool_result', content: '{"name":"grep_search","result":"truncated-at-2000-chars' },
      ],
    })

    expect(cards).toHaveLength(2)
    expect(cards[0]).toMatchObject({ toolName: 'read_file', status: 'done', latencyMs: 18, resultText: 'ok' })
    expect(cards[1]).toMatchObject({ toolName: 'grep_search', status: 'done', summary: 'TODO' })
    expect(cards[1].resultText).toContain('truncated-at-2000-chars')
  })

  it('merges snapshot streamEvents with fresher real-time deltas without duplicating earlier events or truncating tails', () => {
    const combined = mergeStreamEventLists(
      [{ seq: 1, type: 'tool_call_start', timestamp: 1000 }, { seq: 2, type: 'tool_result', timestamp: 1100 }],
      [{ seq: 2, type: 'tool_result', timestamp: 1100 }, { seq: 3, type: 'tool_call_start', timestamp: 1500 }],
    )
    expect(combined?.map((e) => e.seq)).toEqual([1, 2, 3])

    const live = mergeLiveStreamEvents(
      [{ seq: 1, type: 'tool_call_start', name: 'read_file', timestamp: 1000 }],
      [
        { id: 'old', type: 'tool_call_start', name: 'read_file', timestamp: 1005 },
        { id: 'fresh', type: 'tool_call_start', name: 'grep_search', timestamp: 2200 },
      ],
      1800,
    )
    expect(live.map((e) => e.name)).toEqual(['read_file', 'grep_search'])
    expect(mergeTailText('Full prior output and done.', 'done.')).toBe('Full prior output and done.')
  })

  it('strictly isolates current-session subagents and never leaks unknown or other-session live deltas', () => {
    let deltas = applySubagentStreamDelta({}, { subagentId: 'sub_no_parent', type: 'text', delta: 'mystery' })
    deltas = applySubagentToolDelta(deltas, { subagentId: 'sub_other', parentSessionId: 99, childSessionId: 199, tool: { name: 'bash' } })
    deltas = applySubagentStreamDelta(deltas, { subagentId: 'sub_same', parentSessionId: 10, childSessionId: 110, type: 'text', delta: 'hello' })

    expect(deltas.sub_other.parentSessionId).toBe(99)
    expect(deltas.sub_other.childSessionId).toBe(199)
    expect(deltas.sub_same.parentSessionId).toBe(10)
    expect(deltas.sub_same.childSessionId).toBe(110)

    // Unsaved/empty chat (activeSessionId = null) must never show other sessions' subagents.
    expect(mergeSubagentSources({
      ipcItems: [{ id: 'sub_other', parentSessionId: 99, name: 'B', task: 'run', status: 'running' }],
      liveDeltas: deltas,
      activeSessionId: null,
      filterScope: 'current',
    })).toEqual([])

    // Chat A (session 10) sees only sub_same, never sub_no_parent or sub_other.
    const chatA = mergeSubagentSources({
      ipcItems: [{ id: 'sub_other_ipc', parentSessionId: 99, name: 'B', task: 'run', status: 'running' }],
      liveDeltas: deltas,
      activeSessionId: 10,
      filterScope: 'current',
    })
    expect(chatA.map((s) => s.id)).toEqual(['sub_same'])

    // Explicit "all" scope still exposes all subagents.
    const all = mergeSubagentSources({
      ipcItems: [{ id: 'sub_other_ipc', parentSessionId: 99, name: 'B', task: 'run', status: 'running' }],
      liveDeltas: deltas,
      activeSessionId: 10,
      filterScope: 'all',
    })
    expect(all.map((s) => s.id).sort()).toEqual(['sub_no_parent', 'sub_other', 'sub_other_ipc', 'sub_same'])
  })
})
