import { describe, expect, it } from 'vitest'
import { buildTraceWaterfallRows } from './TraceWaterfall'
import type { NormalizedToolCard } from './agentsHelpers'

function makeCard(overrides: Partial<NormalizedToolCard> & { id: string }): NormalizedToolCard {
  return {
    kind: 'tool',
    toolName: 'read_file',
    summary: 'read src/index.ts',
    argsPreview: [],
    status: 'done',
    latencyMs: 100,
    ...overrides,
  }
}

describe('buildTraceWaterfallRows', () => {
  it('returns empty summary for empty input', () => {
    expect(buildTraceWaterfallRows([])).toEqual({
      rows: [],
      totalDurationMs: 0,
      errorCount: 0,
      runningCount: 0,
    })
  })

  it('computes proportional offsets, widths, totals, and status counts in fallback cursor mode', () => {
    const res = buildTraceWaterfallRows([
      makeCard({ id: 'a', toolName: 'glob_files', latencyMs: 250, status: 'done' }),
      makeCard({ id: 'b', toolName: 'run_command', latencyMs: 500, status: 'error' }),
      makeCard({ id: 'c', toolName: 'grep_search', latencyMs: 250, status: 'running' }),
    ])

    expect(res.totalDurationMs).toBe(1000)
    expect(res.errorCount).toBe(1)
    expect(res.runningCount).toBe(1)
    expect(res.rows[0].offsetPct).toBeCloseTo(0)
    expect(res.rows[0].widthPct).toBeCloseTo(25)
    expect(res.rows[0].tone).toBe('success')
    expect(res.rows[1].offsetPct).toBeCloseTo(25)
    expect(res.rows[1].widthPct).toBeCloseTo(50)
    expect(res.rows[1].tone).toBe('error')
    expect(res.rows[2].offsetPct).toBeCloseTo(75)
    expect(res.rows[2].widthPct).toBeCloseTo(25)
    expect(res.rows[2].tone).toBe('accent')
  })

  it('distinguishes measured 0ms tool latency from missing/unmeasured latency', () => {
    const res = buildTraceWaterfallRows([
      makeCard({ id: 'x', latencyMs: null, elapsedMs: undefined, status: 'running' }),
      makeCard({ id: 'z', latencyMs: 0, status: 'done' }),
      makeCard({ id: 'y', kind: 'status', latencyMs: null, status: 'info' }),
    ])

    expect(res.totalDurationMs).toBe(0)
    expect(res.rows[0].hasMeasuredLatency).toBe(false)
    expect(res.rows[0].durationLabel).toBeNull()
    expect(res.rows[0].widthPct).toBeGreaterThanOrEqual(6)
    expect(res.rows[1].hasMeasuredLatency).toBe(true)
    expect(res.rows[1].durationLabel).toBe('0ms')
    expect(res.rows[2].hasMeasuredLatency).toBe(false)
    expect(res.rows[2].durationLabel).toBeNull()
    expect(res.rows[2].tone).toBe('muted')
  })

  it('never treats elapsedMs as tool duration and excludes non-tool events from totalDurationMs', () => {
    const res = buildTraceWaterfallRows([
      makeCard({ id: 't1', kind: 'tool', latencyMs: null, elapsedMs: 30_000, status: 'running' }),
      makeCard({ id: 's1', kind: 'steer', toolName: 'Steering Instruction', latencyMs: 9999, elapsedMs: 45_000, status: 'info' }),
      makeCard({ id: 'h1', kind: 'hot_swap', toolName: 'Model Hot-Swap', latencyMs: undefined, elapsedMs: 60_000, status: 'info' }),
      makeCard({ id: 't2', kind: 'tool', latencyMs: 500, elapsedMs: 61_000, status: 'done' }),
    ])

    expect(res.totalDurationMs).toBe(500)
    expect(res.rows[0].hasMeasuredLatency).toBe(false)
    expect(res.rows[0].durationMs).toBe(0)
    expect(res.rows[1].hasMeasuredLatency).toBe(false)
    expect(res.rows[1].durationMs).toBe(0)
    expect(res.rows[2].hasMeasuredLatency).toBe(false)
    expect(res.rows[3].hasMeasuredLatency).toBe(true)
    expect(res.rows[3].durationLabel).toBe('500ms')
  })

  it('positions bars using real wall-clock timestamps preserving gaps and overlaps', () => {
    const res = buildTraceWaterfallRows([
      makeCard({ id: 'a', timestamp: 1000, latencyMs: 200 }),
      makeCard({ id: 'b', timestamp: 1100, latencyMs: 300 }), // overlaps 'a'
      makeCard({ id: 'c', timestamp: 1800, latencyMs: 200 }), // gap from 1400..1800
    ])

    // span: 1000..2000 (1000ms)
    expect(res.rows[0].offsetPct).toBeCloseTo(0)
    expect(res.rows[0].widthPct).toBeCloseTo(20)
    expect(res.rows[1].offsetPct).toBeCloseTo(10)
    expect(res.rows[1].widthPct).toBeCloseTo(30)
    expect(res.rows[2].offsetPct).toBeCloseTo(80)
    expect(res.rows[2].widthPct).toBeCloseTo(20)
  })

  it('clamps ultra-fast steps and 20 zero-latency cards without overflowing 100%', () => {
    const fastRes = buildTraceWaterfallRows([
      makeCard({ id: 'slow', latencyMs: 10000 }),
      makeCard({ id: 'fast', latencyMs: 5 }),
    ])
    expect(fastRes.rows[1].widthPct).toBeGreaterThanOrEqual(6)
    expect(fastRes.rows[1].offsetPct + fastRes.rows[1].widthPct).toBeLessThanOrEqual(100)

    const singleZero = buildTraceWaterfallRows([makeCard({ id: 'only', latencyMs: 0 })])
    expect(singleZero.rows[0].durationLabel).toBe('0ms')
    expect(singleZero.rows[0].widthPct).toBe(6)

    const manyZero = Array.from({ length: 20 }, (_, i) => makeCard({ id: `z-${i}`, latencyMs: 0 }))
    const zeroRes = buildTraceWaterfallRows(manyZero)
    for (const row of zeroRes.rows) {
      expect(row.offsetPct).toBeGreaterThanOrEqual(0)
      expect(row.widthPct).toBeGreaterThanOrEqual(6)
      expect(row.offsetPct + row.widthPct).toBeLessThanOrEqual(100)
    }
  })
})
