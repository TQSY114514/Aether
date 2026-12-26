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

  it('computes proportional offsets, widths, totals, and status counts', () => {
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

  it('handles missing or zero latency gracefully with minimum visible bar width', () => {
    const res = buildTraceWaterfallRows([
      makeCard({ id: 'x', latencyMs: null, elapsedMs: undefined, status: 'running' }),
      makeCard({ id: 'y', latencyMs: 0, status: 'info' }),
    ])

    expect(res.totalDurationMs).toBe(0)
    expect(res.rows[0].hasMeasuredLatency).toBe(false)
    expect(res.rows[0].durationLabel).toBe('live')
    expect(res.rows[0].widthPct).toBeGreaterThanOrEqual(6)
    expect(res.rows[1].durationLabel).toBe('—')
    expect(res.rows[1].tone).toBe('muted')
  })

  it('clamps ultra-fast steps to minimum visible width without overflowing 100%', () => {
    const res = buildTraceWaterfallRows([
      makeCard({ id: 'slow', latencyMs: 10000 }),
      makeCard({ id: 'fast', latencyMs: 5 }),
    ])

    expect(res.rows[1].widthPct).toBeGreaterThanOrEqual(6)
    expect(res.rows[1].offsetPct + res.rows[1].widthPct).toBeLessThanOrEqual(100)
  })
})
