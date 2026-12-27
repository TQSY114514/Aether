// ─────────────────────────────────────────────────────────────────────────────
// app/src/components/chat/input/SessionUsageRollbackBadge.tsx
//
// HUD Control 4: Session Context % Ring, One-Click Compaction & Snapshot Rollback.
// High-contrast industrial monochrome design (Post-Digital Minimalist).
// ─────────────────────────────────────────────────────────────────────────────

import { useState, useMemo, useEffect, useCallback, useRef } from 'react'
import { useStore } from '@/store'
import { RotateCcw, Minimize2, History } from 'lucide-react'
import { estimateMessageTokens, formatTokens } from '@/utils/tokenEstimate'
import {
  computeCacheStats,
  computeContextBreakdown,
  formatTokensPerSec,
  type ContextCategoryKey,
} from '@/utils/composerHistory'
import { DEFAULT_CONTEXT_WINDOW } from '@/utils/constants'
import { t } from '@/utils/i18n'

interface SessionUsageRollbackBadgeProps {
  sessionId?: number | null
}

const RING_RADIUS = 5.5
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

const CATEGORY_COLOR: Record<ContextCategoryKey, string> = {
  user: 'var(--accent)',
  assistant: 'var(--success)',
  tool: 'var(--warning)',
  system: 'var(--text-muted)',
}

function tr(key: string, fallback: string, ...args: (string | number)[]): string {
  const resolved = t(key, ...args)
  if (resolved !== key) return resolved
  return args.length ? fallback.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? '')) : fallback
}

export default function SessionUsageRollbackBadge({ sessionId }: SessionUsageRollbackBadgeProps) {
  const messages = useStore((s) => s.messages)
  const toolCallsByMessage = useStore((s) => s.toolCallsByMessage)
  const setCheckpointsOpen = useStore((s) => s.setCheckpointsOpen)
  const loadMessages = useStore((s) => s.loadMessages)
  const allModels = useStore((s) => s.allModels)
  const sessionConfigs = useStore((s) => s.sessionConfigs)
  const usageBySession = useStore((s) => s.usageBySession)
  const sessionUsage = sessionId ? usageBySession[sessionId] : undefined

  const [hasCheckpoints, setHasCheckpoints] = useState(false)
  const [checkpointCount, setCheckpointCount] = useState(0)
  const [latestCheckpointId, setLatestCheckpointId] = useState<number | null>(null)
  const [rollingBack, setRollingBack] = useState(false)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [compacting, setCompacting] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const containerRef = useRef<HTMLDivElement>(null)
  const lastTurnAtBySessionRef = useRef<Record<number, number>>({})
  const prevUsageSigBySessionRef = useRef<Record<number, string>>({})

  // Track timestamp of the latest usage update per session (Hermes 5-min warm cache window)
  const usageSig = sessionUsage
    ? `${sessionUsage.turns}:${sessionUsage.inputTokens}:${sessionUsage.outputTokens}:${sessionUsage.cacheReadTokens || 0}`
    : ''
  useEffect(() => {
    if (!sessionId || !sessionUsage) return
    if ((sessionUsage.cacheReadTokens || 0) <= 0 && (sessionUsage.inputTokens || 0) <= 0) return
    if (prevUsageSigBySessionRef.current[sessionId] !== usageSig) {
      prevUsageSigBySessionRef.current[sessionId] = usageSig
      lastTurnAtBySessionRef.current[sessionId] = Date.now()
    }
  }, [sessionId, sessionUsage, usageSig])

  // Tick every 1s ONLY while the popover is open (zero idle CPU cost)
  useEffect(() => {
    if (!popoverOpen) return
    setNowMs(Date.now())
    const id = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [popoverOpen])

  // Context window calculation
  const cfg = sessionId ? sessionConfigs[sessionId] : null
  const activeModel = useMemo(() => {
    if (cfg?.modelId) {
      const found = allModels.find((m) => m.id === cfg.modelId)
      if (found) return found
    }
    const primary = allModels.find((m) => m.is_primary)
    return primary || allModels[0] || null
  }, [cfg, allModels])

  const contextWindow = activeModel?.context_window || DEFAULT_CONTEXT_WINDOW

  // Token estimate (memoized per message object for O(1) incremental appends)
  const usedTokens = useMemo(() => {
    let total = 0
    for (const m of messages) {
      total += estimateMessageTokens(m, { system: 100, tool: 20, default: 20 })
    }
    return total
  }, [messages])

  // Compute detailed category breakdown only while popover is open (zero cost when closed)
  const contextBreakdown = useMemo(
    () => (popoverOpen ? computeContextBreakdown(messages, toolCallsByMessage) : null),
    [popoverOpen, messages, toolCallsByMessage]
  )

  const cacheStats = useMemo(() => computeCacheStats(sessionUsage), [sessionUsage])
  const throughputLabel = useMemo(
    () => formatTokensPerSec(sessionUsage?.lastTokensPerSec),
    [sessionUsage?.lastTokensPerSec]
  )

  const PROMPT_CACHE_WINDOW_MS = 5 * 60 * 1000
  const lastTurnAt = sessionId ? lastTurnAtBySessionRef.current[sessionId] : undefined
  const hasCacheActivity = Boolean(
    sessionUsage && ((sessionUsage.cacheReadTokens || 0) > 0 || (sessionUsage.inputTokens || 0) > 0)
  )
  const cacheRemainingSec =
    popoverOpen && hasCacheActivity && typeof lastTurnAt === 'number'
      ? Math.max(0, Math.ceil((PROMPT_CACHE_WINDOW_MS - (nowMs - lastTurnAt)) / 1000))
      : 0
  const cacheCountdownLabel = cacheRemainingSec > 0
    ? `${Math.floor(cacheRemainingSec / 60)}m ${String(cacheRemainingSec % 60).padStart(2, '0')}s remaining`
    : ''

  const pct = Math.min(100, Math.round((usedTokens / contextWindow) * 100))
  const strokeDashoffset = RING_CIRCUMFERENCE * (1 - pct / 100)
  const ringColor = pct >= 90 ? 'var(--error)' : pct >= 75 ? 'var(--warning)' : 'var(--text-secondary)'
  const labelColor = pct >= 90 ? 'var(--error)' : pct >= 75 ? 'var(--warning)' : 'var(--text-muted)'

  // Check recent checkpoints for session on mount/session switch and when popover opens
  // (avoids firing an IPC call on every optimistic user message append).
  const lastCheckpointFetchRef = useRef<{ sid: number | null; wasOpen: boolean }>({ sid: null, wasOpen: false })
  useEffect(() => {
    let cancelled = false
    if (!sessionId) {
      lastCheckpointFetchRef.current = { sid: null, wasOpen: false }
      setHasCheckpoints(false)
      setCheckpointCount(0)
      setLatestCheckpointId(null)
      return
    }
    const prev = lastCheckpointFetchRef.current
    if (prev.sid === sessionId && (!popoverOpen || prev.wasOpen)) {
      lastCheckpointFetchRef.current = { sid: sessionId, wasOpen: popoverOpen }
      return
    }
    lastCheckpointFetchRef.current = { sid: sessionId, wasOpen: popoverOpen }
    window.electronAPI.agentCheckpoint?.list?.({ sessionId })
      .then((list: any[]) => {
        if (cancelled) return
        if (Array.isArray(list) && list.length > 0) {
          const activeCheckpoints = list.filter((cp: any) => !cp.rolled_back_at)
          const restorableCheckpoints = activeCheckpoints.filter((cp: any) => !cp.skipped_only)
          setCheckpointCount(activeCheckpoints.length)
          if (activeCheckpoints.length > 0) {
            const sorted = restorableCheckpoints.slice().sort((a, b) => b.id - a.id)
            setHasCheckpoints(true)
            setLatestCheckpointId(sorted.length > 0 ? sorted[0].id : null)
          } else {
            setHasCheckpoints(false)
            setLatestCheckpointId(null)
          }
        } else {
          setHasCheckpoints(false)
          setCheckpointCount(0)
          setLatestCheckpointId(null)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHasCheckpoints(false)
          setCheckpointCount(0)
          setLatestCheckpointId(null)
        }
      })
    return () => {
      cancelled = true
    }
  }, [sessionId, popoverOpen])

  // Close popover on outside click or Escape
  useEffect(() => {
    if (!popoverOpen) return
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setPopoverOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPopoverOpen(false)
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [popoverOpen])

  const handleCompact = useCallback(async () => {
    if (!sessionId || compacting || messages.length === 0) return
    const targetSessionId = sessionId
    setCompacting(true)
    try {
      const res = await window.electronAPI.chat.compact(targetSessionId)
      if (useStore.getState().currentSessionId !== targetSessionId) return
      if (res?.ok) {
        await loadMessages(targetSessionId)
        if (useStore.getState().currentSessionId !== targetSessionId) return
        useStore.getState().triggerToast(
          t('chat.compact_success', res.beforeCount ?? 0, res.afterCount ?? 0),
          'success'
        )
        setPopoverOpen(false)
      } else {
        useStore.getState().triggerToast(
          res?.error || t('chat.compact_unnecessary'),
          'info'
        )
      }
    } catch (err: any) {
      useStore.getState().triggerToast(err?.message || t('chat.compact_error'), 'error')
    } finally {
      setCompacting(false)
    }
  }, [sessionId, compacting, messages.length, loadMessages])

  const handleQuickRollback = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation()
      if (rollingBack) return
      if (sessionId == null) {
        setCheckpointsOpen(true)
        return
      }
      // Fetch the freshest checkpoint: a new one may have been written since the
      // badge last refreshed, and rolling back an older id conflicts in main.
      let targetId: number | null = latestCheckpointId ?? null
      try {
        const list = await window.electronAPI.agentCheckpoint?.list?.({ sessionId })
        if (Array.isArray(list)) {
          const newest = list
            .filter((cp: { rolled_back_at?: unknown; skipped_only?: boolean }) => !cp.rolled_back_at && !cp.skipped_only)
            .reduce((max: number, cp: { id: number }) => Math.max(max, Number(cp.id) || 0), 0)
          targetId = newest > 0 ? newest : null
        }
      } catch {}
      if (!targetId) {
        setCheckpointsOpen(true)
        return
      }
      setRollingBack(true)
      try {
        const res = await window.electronAPI.agentCheckpoint.rollback({
          id: targetId,
        })
        if (res.success) {
          useStore.getState().triggerToast(t('hud.rollback_success'), 'success')
        } else if (res.conflict) {
          useStore.getState().triggerToast(res.error || t('hud.rollback_failed'), 'warning')
          setCheckpointsOpen(true)
        } else {
          useStore.getState().triggerToast(res.error || t('hud.rollback_failed'), 'warning')
        }
      } catch (err: any) {
        useStore.getState().triggerToast(err.message || t('hud.rollback_failed'), 'warning')
      } finally {
        setRollingBack(false)
      }
    },
    [latestCheckpointId, rollingBack, sessionId, setCheckpointsOpen]
  )

  const tooltipText = t('hud.context_usage', formatTokens(usedTokens), formatTokens(contextWindow), pct)

  return (
    <div ref={containerRef} className="relative flex items-center gap-0.5 shrink-0 select-none">
      {/* Context % Ring Icon Trigger (clean icon when normal; compact % badge only at >=75% warning) */}
      <button
        type="button"
        onClick={() => setPopoverOpen((v) => !v)}
        aria-expanded={popoverOpen}
        aria-label={tooltipText}
        title={tooltipText}
        className={
          pct >= 75
            ? 'h-6.5 px-1.5 rounded-[6px] text-[10.5px] font-mono flex items-center gap-1 hover:bg-[var(--bg-secondary)] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer'
            : 'h-6.5 w-6.5 rounded-[6px] flex items-center justify-center hover:bg-[var(--bg-secondary)] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer'
        }
        style={{ color: labelColor }}
      >
        <svg width="13.5" height="13.5" viewBox="0 0 16 16" className="shrink-0 -rotate-90" aria-hidden="true">
          <circle
            cx="8"
            cy="8"
            r={RING_RADIUS}
            fill="none"
            stroke="var(--border)"
            strokeWidth="2"
          />
          <circle
            cx="8"
            cy="8"
            r={RING_RADIUS}
            fill="none"
            stroke={ringColor}
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={strokeDashoffset}
            className="transition-[stroke-dashoffset] duration-[var(--dur-base)] ease-[var(--ease-out)] motion-reduce:transition-none"
          />
        </svg>
        {pct >= 75 && <span className="tabular-nums font-medium">{pct}%</span>}
        {sessionUsage && sessionUsage.costUsd > 0 && (
          <span className="tabular-nums text-[10px] opacity-85" style={{ color: 'var(--text-secondary)' }}>
            ${sessionUsage.costUsd < 0.01 ? sessionUsage.costUsd.toFixed(4) : sessionUsage.costUsd.toFixed(2)}
          </span>
        )}
      </button>

      {/* Popover: Token details, Cache & Throughput Telemetry, Context Breakdown, Compact & Rollback */}
      {popoverOpen && (
        <div
          className="absolute bottom-full right-0 mb-2 w-72 rounded-[10px] border p-3 shadow-md z-30 popover-scale-up"
          style={{
            backgroundColor: 'var(--bg-primary)',
            borderColor: 'var(--border)',
          }}
        >
          <div className="flex items-center justify-between text-[11px] font-mono mb-1.5" style={{ color: 'var(--text-secondary)' }}>
            <span className="tabular-nums">{formatTokens(usedTokens)} / {formatTokens(contextWindow)}</span>
            <span className="tabular-nums font-semibold" style={{ color: ringColor }}>{pct}%</span>
          </div>

          <div className="h-1.5 w-full rounded-[4px] overflow-hidden mb-2.5" style={{ backgroundColor: 'var(--bg-secondary)' }}>
            <div
              className="h-full w-full origin-left rtl:origin-right rounded-[4px] transition-transform duration-[var(--dur-base)] ease-[var(--ease-out)] motion-reduce:transition-none"
              style={{ transform: `scaleX(${Math.max(0, Math.min(1, pct / 100))})`, backgroundColor: ringColor }}
            />
          </div>

          {/* Session Telemetry: Totals, Prompt Cache Hit Rate, Throughput */}
          {((sessionUsage && (sessionUsage.costUsd > 0 || sessionUsage.inputTokens > 0 || sessionUsage.outputTokens > 0)) || cacheStats || throughputLabel) && (
            <div
              className="rounded-[6px] border px-2 py-1.5 mb-2.5 space-y-1 text-[10.5px] font-mono"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)' }}
            >
              {sessionUsage && (sessionUsage.costUsd > 0 || sessionUsage.inputTokens > 0 || sessionUsage.outputTokens > 0) && (
                <div className="flex items-center justify-between gap-2" style={{ color: 'var(--text-secondary)' }}>
                  <span style={{ color: 'var(--text-muted)' }}>{tr('usage.session_total', 'Session')}</span>
                  <span className="tabular-nums">
                    {formatTokens((sessionUsage.inputTokens || 0) + (sessionUsage.outputTokens || 0))} tok
                    {sessionUsage.costUsd > 0 ? ` · $${sessionUsage.costUsd < 0.01 ? sessionUsage.costUsd.toFixed(4) : sessionUsage.costUsd.toFixed(2)}` : ''}
                  </span>
                </div>
              )}
              {cacheStats && (
                <div className="flex items-center justify-between gap-2" style={{ color: 'var(--text-secondary)' }}>
                  <span style={{ color: 'var(--text-muted)' }}>{tr('usage.cache_hit_rate', 'Prompt Cache')}</span>
                  <span className="tabular-nums">
                    <span className="font-semibold" style={{ color: cacheStats.hitRatePct >= 50 ? 'var(--success)' : 'var(--text-primary)' }}>
                      {cacheStats.hitRatePct}%
                    </span>
                    {' '}
                    <span style={{ color: 'var(--text-muted)' }}>
                      ({formatTokens(cacheStats.cacheReadTokens)} hit)
                    </span>
                  </span>
                </div>
              )}
              {cacheCountdownLabel && (
                <div className="flex items-center justify-between gap-2" style={{ color: 'var(--text-secondary)' }}>
                  <span style={{ color: 'var(--text-muted)' }}>{tr('usage.cache_window', 'Prompt Cache Window')}</span>
                  <span
                    className="tabular-nums font-medium"
                    style={{ color: cacheRemainingSec <= 60 ? 'var(--warning)' : 'var(--success)' }}
                  >
                    {cacheCountdownLabel}
                  </span>
                </div>
              )}
              {throughputLabel && (
                <div className="flex items-center justify-between gap-2" style={{ color: 'var(--text-secondary)' }}>
                  <span style={{ color: 'var(--text-muted)' }}>{tr('usage.throughput', 'Throughput')}</span>
                  <span className="tabular-nums font-medium" style={{ color: 'var(--text-primary)' }}>
                    {throughputLabel}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Context Category Breakdown */}
          {contextBreakdown && contextBreakdown.totalTokens > 0 && (
            <div className="mb-3">
              <div className="flex items-center justify-between text-[10.5px] mb-1">
                <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {tr('usage.context_breakdown', 'Context Breakdown')}
                </span>
                <span className="font-mono text-[10px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  {formatTokens(contextBreakdown.totalTokens)} est
                </span>
              </div>
              <div
                className="h-1.5 w-full rounded-[4px] overflow-hidden flex gap-px mb-1.5"
                style={{ backgroundColor: 'var(--bg-secondary)' }}
                role="img"
                aria-label={tr('usage.context_breakdown', 'Context Breakdown')}
              >
                {contextBreakdown.segments.map((seg) =>
                  seg.tokens > 0 ? (
                    <div
                      key={seg.key}
                      style={{
                        width: `${Math.max(2, seg.pct)}%`,
                        backgroundColor: CATEGORY_COLOR[seg.key],
                      }}
                      title={`${seg.label}: ${formatTokens(seg.tokens)} (${seg.pct}%)`}
                    />
                  ) : null
                )}
              </div>
              <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-[10px]">
                {contextBreakdown.segments.map((seg) => (
                  <div key={seg.key} className="flex items-center justify-between gap-1 min-w-0">
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="w-1.5 h-1.5 rounded-[2px] shrink-0"
                        style={{ backgroundColor: CATEGORY_COLOR[seg.key] }}
                        aria-hidden="true"
                      />
                      <span className="truncate" style={{ color: 'var(--text-secondary)' }}>
                        {seg.label}
                      </span>
                    </span>
                    <span className="font-mono tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
                      {formatTokens(seg.tokens)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-1">
            <button
              type="button"
              onClick={handleCompact}
              disabled={!sessionId || compacting || messages.length === 0}
              className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-[6px] border text-[11px] font-medium hover:bg-[var(--bg-secondary)] active:scale-[0.99] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none cursor-pointer"
              style={{ borderColor: 'var(--border)', color: 'var(--text-primary)', backgroundColor: 'var(--content-bg)' }}
            >
              <span className="flex items-center gap-1.5">
                <Minimize2 size={12} className="shrink-0 text-[var(--accent)]" />
                <span>{compacting ? t('hud.compacting') : t('hud.compact_now')}</span>
              </span>
              <span className="font-mono text-[10px]" style={{ color: 'var(--text-muted)' }}>/compact</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setPopoverOpen(false)
                setCheckpointsOpen(true)
              }}
              className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-[6px] text-[11px] hover:bg-[var(--bg-secondary)] active:scale-[0.99] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <span className="flex items-center gap-1.5">
                <History size={12} className="shrink-0" />
                <span>{t('hud.open_outputs')}</span>
              </span>
              {checkpointCount > 0 && (
                <span className="font-mono text-[10px] tabular-nums px-1 rounded-[4px]" style={{ backgroundColor: 'var(--bg-secondary)', color: 'var(--text-muted)' }}>
                  {checkpointCount}
                </span>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Snapshot Rollback Trigger (compact icon button when checkpoints exist) */}
      {hasCheckpoints && (
        <button
          type="button"
          onClick={handleQuickRollback}
          disabled={rollingBack}
          className="h-6.5 w-6.5 rounded-[6px] flex items-center justify-center hover:bg-[var(--bg-secondary)] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-40 disabled:cursor-not-allowed text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors motion-reduce:transition-none cursor-pointer"
          title={t('hud.rollback_tooltip')}
          aria-label={t('hud.rollback_btn')}
        >
          <RotateCcw size={12.5} className={`shrink-0 ${rollingBack ? 'animate-spin motion-reduce:animate-none' : ''}`} />
        </button>
      )}
    </div>
  )
}
