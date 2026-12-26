// ─────────────────────────────────────────────────────────────────────────────
// TraceWaterfall.tsx — affectUI-inspired compact tool-call latency waterfall
// using strictly Aether semantic theme tokens and tabular numerals.
// ─────────────────────────────────────────────────────────────────────────────

import { formatElapsedMs, type NormalizedToolCard } from './agentsHelpers'

export type WaterfallTone = 'accent' | 'success' | 'error' | 'warning' | 'muted'

export interface TraceWaterfallRow {
  id: string
  toolName: string
  summary: string
  durationMs: number
  hasMeasuredLatency: boolean
  offsetPct: number
  widthPct: number
  tone: WaterfallTone
  durationLabel: string
}

export interface TraceWaterfallSummary {
  rows: TraceWaterfallRow[]
  totalDurationMs: number
  errorCount: number
  runningCount: number
}

function toneForStatus(status: NormalizedToolCard['status']): WaterfallTone {
  if (status === 'error') return 'error'
  if (status === 'running') return 'accent'
  if (status === 'done') return 'success'
  return 'muted'
}

const TONE_COLOR_MAP: Record<WaterfallTone, string> = {
  accent: 'var(--accent)',
  success: 'var(--success)',
  error: 'var(--error)',
  warning: 'var(--warning)',
  muted: 'var(--text-muted)',
}

const MIN_BAR_WIDTH_PCT = 6

export function buildTraceWaterfallRows(cards: NormalizedToolCard[]): TraceWaterfallSummary {
  if (!Array.isArray(cards) || cards.length === 0) {
    return { rows: [], totalDurationMs: 0, errorCount: 0, runningCount: 0 }
  }

  let totalDurationMs = 0
  let errorCount = 0
  let runningCount = 0

  const durations = cards.map((card) => {
    if (card.status === 'error') errorCount++
    if (card.status === 'running') runningCount++
    const raw = card.latencyMs ?? card.elapsedMs
    const valid = typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0
    totalDurationMs += valid
    return valid
  })

  const denominator = totalDurationMs > 0 ? totalDurationMs : cards.length
  let cursor = 0
  const rows: TraceWaterfallRow[] = cards.map((card, i) => {
    const durationMs = durations[i]
    const hasMeasuredLatency = durationMs > 0
    const rawOffset = totalDurationMs > 0 ? (cursor / denominator) * 100 : (i / denominator) * 100
    const rawWidth = totalDurationMs > 0
      ? (durationMs / denominator) * 100
      : (100 / denominator)
    cursor += durationMs

    const widthPct = Math.max(MIN_BAR_WIDTH_PCT, Math.min(100, rawWidth))
    const offsetPct = Math.max(0, Math.min(100 - widthPct, rawOffset))

    return {
      id: card.id,
      toolName: card.toolName,
      summary: card.summary,
      durationMs,
      hasMeasuredLatency,
      offsetPct,
      widthPct,
      tone: toneForStatus(card.status),
      durationLabel: hasMeasuredLatency
        ? formatElapsedMs(durationMs)
        : (card.status === 'running' ? 'live' : '—'),
    }
  })

  return { rows, totalDurationMs, errorCount, runningCount }
}

export interface TraceWaterfallProps {
  cards: NormalizedToolCard[]
  selectedId?: string | null
  onSelectCard?: (id: string) => void
}

export default function TraceWaterfall({ cards, selectedId, onSelectCard }: TraceWaterfallProps) {
  const { rows, totalDurationMs, errorCount, runningCount } = buildTraceWaterfallRows(cards)
  if (rows.length === 0) return null

  return (
    <section
      aria-label="Tool trace waterfall"
      className="rounded-[10px] border border-[var(--border)] bg-[var(--elevated-bg,var(--bg-primary))] p-2.5 space-y-2"
    >
      <div className="flex items-center justify-between gap-2 text-[10.5px]">
        <span className="font-medium text-[var(--text-secondary)]">Trace timeline</span>
        <span className="flex items-center gap-2 font-mono tabular-nums text-[var(--text-muted)]">
          <span>{rows.length} steps</span>
          {runningCount > 0 && <span style={{ color: 'var(--accent)' }}>{runningCount} live</span>}
          {errorCount > 0 && <span style={{ color: 'var(--error)' }}>{errorCount} err</span>}
          {totalDurationMs > 0 && <span>{formatElapsedMs(totalDurationMs)}</span>}
        </span>
      </div>

      <div className="max-h-40 overflow-y-auto space-y-1 pr-0.5">
        {rows.map((row) => {
          const selected = selectedId === row.id
          const barColor = TONE_COLOR_MAP[row.tone]
          return (
            <button
              key={row.id}
              type="button"
              onClick={() => onSelectCard?.(row.id)}
              title={`${row.toolName}: ${row.summary} (${row.durationLabel})`}
              aria-pressed={selected}
              className={`w-full grid grid-cols-[minmax(80px,112px)_1fr_48px] items-center gap-2 px-1.5 py-1 rounded-[6px] border text-left cursor-pointer transition-[background-color,border-color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] active:scale-[0.99] motion-reduce:scale-100 motion-reduce:transform-none motion-reduce:transition-none disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] ${
                selected
                  ? 'bg-[var(--bg-secondary)] border-[var(--accent)]'
                  : 'bg-transparent border-transparent hover:bg-[var(--bg-secondary)] hover:border-[var(--border)]'
              }`}
            >
              <span className="font-mono text-[10.5px] font-medium text-[var(--text-primary)] truncate">
                {row.toolName}
              </span>
              <span className="relative h-2 rounded-full bg-[var(--bg-secondary)] overflow-hidden">
                <span
                  aria-hidden="true"
                  className="absolute top-0 bottom-0 rounded-full transition-[width,left] duration-[var(--dur-base)] ease-[var(--ease-out)] motion-reduce:transition-none"
                  style={{
                    left: `${row.offsetPct}%`,
                    width: `${row.widthPct}%`,
                    backgroundColor: barColor,
                    opacity: row.hasMeasuredLatency ? 0.9 : 0.45,
                  }}
                />
              </span>
              <span className="font-mono text-[10px] tabular-nums text-right text-[var(--text-muted)] shrink-0">
                {row.durationLabel}
              </span>
            </button>
          )
        })}
      </div>
    </section>
  )
}
