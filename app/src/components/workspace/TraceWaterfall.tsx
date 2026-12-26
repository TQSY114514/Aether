// ─────────────────────────────────────────────────────────────────────────────
// TraceWaterfall.tsx — affectUI-inspired compact tool-call latency waterfall
// using strictly Aether semantic theme tokens, real timeline placement,
// GPU-only bar transforms, localized labels, and tabular numerals.
// ─────────────────────────────────────────────────────────────────────────────

import { AlertCircle, Loader2 } from 'lucide-react'
import { t } from '@/utils/i18n'
import { formatElapsedMs, type NormalizedToolCard } from './agentsHelpers'

export type WaterfallTone = 'accent' | 'success' | 'error' | 'warning' | 'muted'

export interface TraceWaterfallRow {
  id: string
  toolName: string
  summary: string
  status: NormalizedToolCard['status']
  durationMs: number
  hasMeasuredLatency: boolean
  offsetPct: number
  widthPct: number
  tone: WaterfallTone
  durationLabel: string | null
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

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function formatMeasuredDuration(ms: number): string {
  return ms === 0 ? '0ms' : formatElapsedMs(ms)
}

export function buildTraceWaterfallRows(cards: NormalizedToolCard[]): TraceWaterfallSummary {
  if (!Array.isArray(cards) || cards.length === 0) {
    return { rows: [], totalDurationMs: 0, errorCount: 0, runningCount: 0 }
  }

  let totalDurationMs = 0
  let errorCount = 0
  let runningCount = 0

  const measured = cards.map((card) => {
    if (card.status === 'error') errorCount++
    if (card.status === 'running') runningCount++
    // Only tool cards with explicit latencyMs represent measured tool duration.
    // Never fall back to elapsedMs (which measures time since subagent start).
    const hasMeasuredLatency = card.kind === 'tool' && isFiniteNonNegative(card.latencyMs)
    const durationMs = hasMeasuredLatency ? (card.latencyMs as number) : 0
    totalDurationMs += durationMs
    return { hasMeasuredLatency, durationMs }
  })

  const allHaveTimestamp = cards.every((c) => typeof c.timestamp === 'number' && Number.isFinite(c.timestamp))
  const allHaveElapsed = cards.every((c) => isFiniteNonNegative(c.elapsedMs))

  let mode: 'timestamp' | 'elapsed' | 'cursor' = 'cursor'
  let origin = 0
  let span = 0

  if (allHaveTimestamp) {
    let minStart = Infinity
    let maxEnd = -Infinity
    for (let i = 0; i < cards.length; i++) {
      const start = cards[i].timestamp as number
      const end = start + measured[i].durationMs
      if (start < minStart) minStart = start
      if (end > maxEnd) maxEnd = end
    }
    if (maxEnd > minStart) {
      mode = 'timestamp'
      origin = minStart
      span = maxEnd - minStart
    }
  }

  if (mode === 'cursor' && allHaveElapsed) {
    let maxEnd = 0
    for (let i = 0; i < cards.length; i++) {
      const end = (cards[i].elapsedMs as number) + measured[i].durationMs
      if (end > maxEnd) maxEnd = end
    }
    if (maxEnd > 0) {
      mode = 'elapsed'
      origin = 0
      span = maxEnd
    }
  }

  const denominator = totalDurationMs > 0 ? totalDurationMs : cards.length
  let cursor = 0
  const rows: TraceWaterfallRow[] = cards.map((card, i) => {
    const { hasMeasuredLatency, durationMs } = measured[i]
    let rawOffset = 0
    let rawWidth = 0

    if (mode === 'timestamp') {
      const start = card.timestamp as number
      rawOffset = ((start - origin) / span) * 100
      rawWidth = hasMeasuredLatency ? (durationMs / span) * 100 : 0
    } else if (mode === 'elapsed') {
      const start = card.elapsedMs as number
      rawOffset = (start / span) * 100
      rawWidth = hasMeasuredLatency ? (durationMs / span) * 100 : 0
    } else {
      rawOffset = totalDurationMs > 0 ? (cursor / denominator) * 100 : (i / denominator) * 100
      rawWidth = totalDurationMs > 0 ? (durationMs / denominator) * 100 : (100 / denominator)
      cursor += durationMs
    }

    const widthPct = Math.max(MIN_BAR_WIDTH_PCT, Math.min(100, rawWidth))
    const offsetPct = Math.max(0, Math.min(100 - widthPct, rawOffset))

    return {
      id: card.id,
      toolName: card.toolName,
      summary: card.summary,
      status: card.status,
      durationMs,
      hasMeasuredLatency,
      offsetPct,
      widthPct,
      tone: toneForStatus(card.status),
      durationLabel: hasMeasuredLatency ? formatMeasuredDuration(durationMs) : null,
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
      aria-label={t('subagent.trace_aria')}
      className="rounded-[10px] border border-[var(--border)] bg-[var(--elevated-bg,var(--bg-primary))] p-2.5 space-y-2"
    >
      <div className="flex items-center justify-between gap-2 text-[10.5px]">
        <span className="font-medium text-[var(--text-secondary)]">{t('subagent.trace_title')}</span>
        <span className="flex items-center gap-2 font-mono tabular-nums text-[var(--text-muted)]">
          <span>{t('subagent.trace_steps', rows.length)}</span>
          {runningCount > 0 && <span style={{ color: 'var(--accent)' }}>{t('subagent.trace_live_count', runningCount)}</span>}
          {errorCount > 0 && <span style={{ color: 'var(--error)' }}>{t('subagent.trace_err_count', errorCount)}</span>}
          {totalDurationMs > 0 && <span>{formatElapsedMs(totalDurationMs)}</span>}
        </span>
      </div>

      <div className="max-h-40 overflow-y-auto space-y-1 pr-0.5">
        {rows.map((row) => {
          const selected = selectedId === row.id
          const barColor = TONE_COLOR_MAP[row.tone]
          const displayDuration = row.durationLabel ?? (row.status === 'running' ? t('subagent.trace_live') : '—')
          const statusLabel = t(`subagent.trace_status_${row.status}`)
          const a11yText = `${row.toolName} (${statusLabel}): ${row.summary} (${displayDuration})`

          return (
            <button
              key={row.id}
              type="button"
              onClick={() => onSelectCard?.(row.id)}
              title={a11yText}
              aria-label={a11yText}
              aria-pressed={selected}
              className={`w-full grid grid-cols-[minmax(84px,118px)_1fr_52px] items-center gap-2 px-1.5 py-1 rounded-[6px] border text-left cursor-pointer transition-[background-color,border-color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] active:scale-[0.99] motion-reduce:scale-100 motion-reduce:transform-none motion-reduce:transition-none disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] ${
                selected
                  ? 'bg-[var(--bg-secondary)] border-[var(--accent)]'
                  : 'bg-transparent border-transparent hover:bg-[var(--bg-secondary)] hover:border-[var(--border)]'
              }`}
            >
              <span className="inline-flex items-center gap-1 min-w-0">
                {row.status === 'error' && (
                  <AlertCircle size={10} aria-hidden="true" className="shrink-0" style={{ color: 'var(--error)' }} />
                )}
                {row.status === 'running' && (
                  <Loader2 size={10} aria-hidden="true" className="shrink-0 animate-spin motion-reduce:animate-none" style={{ color: 'var(--accent)' }} />
                )}
                <span className="font-mono text-[10.5px] font-medium text-[var(--text-primary)] truncate">
                  {row.toolName}
                </span>
              </span>
              <span className="relative h-2 rounded-full bg-[var(--bg-secondary)] overflow-hidden">
                <span
                  aria-hidden="true"
                  className="absolute inset-0 origin-left rounded-full transition-[transform,opacity] duration-[var(--dur-base)] ease-[var(--ease-out)] motion-reduce:transition-none"
                  style={{
                    transform: `translateX(${row.offsetPct}%) scaleX(${row.widthPct / 100})`,
                    backgroundColor: barColor,
                    opacity: row.hasMeasuredLatency ? 0.9 : 0.45,
                  }}
                />
              </span>
              <span className="font-mono text-[10px] tabular-nums text-right text-[var(--text-muted)] shrink-0">
                {displayDuration}
              </span>
            </button>
          )
        })}
      </div>
    </section>
  )
}
