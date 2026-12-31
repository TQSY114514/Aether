// ─────────────────────────────────────────────────────────────────────────────
// SubagentDetailView.tsx — Full subagent inspector with Markdown transcript,
// structured collapsible tool cards, thinking stream, and live intervention
// controls (Steer, Hot-Swap Model, Cancel).
// ─────────────────────────────────────────────────────────────────────────────

import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import {
  ArrowLeft, ArrowRight, ArrowLeftRight, Loader2, CheckCircle2, AlertCircle, AlertTriangle, Ban,
  Wrench, ChevronDown, ChevronRight, Send, RefreshCw, Copy, Check, Compass, Search, X,
} from 'lucide-react'
import { useStore, taskApi } from '@/store'
import { renderMarkdown, sanitizeHtml } from '@/utils/markdown'
import { t } from '@/utils/i18n'
import { showToast } from '@/components/ui/feedback'
import TraceWaterfall from './TraceWaterfall'
import {
  getSubagentApi, isSubagentActive, getSubagentStatusLabel, getSubagentStatusTone,
  truncateProviderName, getEndpointKindLabel, formatTtftMs, formatElapsedMs, formatIdleMs,
  isIdleWarning, formatTokenSummary, formatCostUsd, formatSwapPills, normalizeToolEvents,
  mergeStreamEventLists, mergeLiveStreamEvents, mergeTailText, toneBadgeStyle, tl,
  type SubagentRecord, type SubagentTranscriptMessage, type RawStreamEvent, type NormalizedToolCard,
} from './agentsHelpers'

type DetailTab = 'transcript' | 'tools' | 'thinking'
type BusyAction = 'steer' | 'cancel' | 'swap' | null
const DETAIL_TABS: DetailTab[] = ['transcript', 'tools', 'thinking']

interface TranscriptState {
  messages: SubagentTranscriptMessage[]; toolCalls: RawStreamEvent[]; streamEvents: RawStreamEvent[]
  thinkingTail: string; outputTail: string
}

const EMPTY_TRANSCRIPT: TranscriptState = { messages: [], toolCalls: [], streamEvents: [], thinkingTail: '', outputTail: '' }

export interface SubagentDetailViewProps {
  subagent: SubagentRecord
  onBack: () => void
  onSubagentUpdated?: (patch: Partial<SubagentRecord> & { id: string }) => void
}

const FOCUS_ACCENT = 'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]'
const TRANSITION = 'transition-colors motion-reduce:transition-none'
const BTN_SURFACE = `rounded-md border border-[var(--border)] bg-[var(--bg-primary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer ${TRANSITION} ${FOCUS_ACCENT}`
const META_CHIP = 'px-1.5 py-0.5 rounded-md border border-[var(--border)] bg-[var(--bg-primary)]'
const EMPTY_CLS = 'rounded-[10px] border border-[var(--border)] bg-[var(--bg-secondary)] p-4 text-center text-xs text-[var(--text-muted)]'

function StatusIcon({ status, size = 13 }: { status: string; size?: number }) {
  const tone = getSubagentStatusTone(status)
  if (tone === 'accent') return <Loader2 size={size} className="animate-spin motion-reduce:animate-none shrink-0" style={{ color: 'var(--accent)' }} />
  if (tone === 'warning') return <AlertTriangle size={size} className="shrink-0" style={{ color: 'var(--warning)' }} />
  if (tone === 'success') return <CheckCircle2 size={size} className="shrink-0" style={{ color: 'var(--success)' }} />
  if (tone === 'error') return <AlertCircle size={size} className="shrink-0" style={{ color: 'var(--error)' }} />
  return <Ban size={size} className="shrink-0" style={{ color: 'var(--text-muted)' }} />
}

const copyTextSafe = (text: string) => {
  window.electronAPI?.system?.clipboardWrite?.(text).catch(() => navigator.clipboard?.writeText(text).catch(() => {}))
}

function MarkdownBody({ content }: { content: string }) {
  const html = useMemo(() => sanitizeHtml(renderMarkdown(content || '')), [content])
  return <div className="mc text-xs leading-relaxed text-[var(--text-primary)] break-words" dangerouslySetInnerHTML={{ __html: html }} />
}

function ToolCardRow({ card, selected, onToggle }: {
  card: NormalizedToolCard
  selected?: boolean
  onToggle?: (id: string, nextOpen: boolean) => void
}) {
  const [open, setOpen] = useState(card.status === 'error')
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current) }, [])
  useEffect(() => { if (selected) setOpen(true) }, [selected])

  const icon = card.kind === 'steer' ? <Compass size={12} style={{ color: 'var(--accent)' }} className="shrink-0" />
    : card.kind === 'hot_swap' ? <ArrowLeftRight size={12} style={{ color: 'var(--warning)' }} className="shrink-0" />
    : card.status === 'running' ? <Loader2 size={12} className="animate-spin motion-reduce:animate-none shrink-0" style={{ color: 'var(--accent)' }} />
    : card.status === 'error' ? <AlertCircle size={12} className="shrink-0" style={{ color: 'var(--error)' }} />
    : card.status === 'done' ? <CheckCircle2 size={12} className="shrink-0" style={{ color: 'var(--success)' }} />
    : <Wrench size={12} className="shrink-0" style={{ color: 'var(--text-muted)' }} />

  const handleCopy = () => {
    const text = card.errorText || card.resultText || card.argsFormatted || card.summary
    if (!text) return
    copyTextSafe(text); setCopied(true)
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => setCopied(false), 1400)
  }

  return (
    <div
      id={`sa-tool-${card.id}`}
      className={`rounded-lg border bg-[var(--bg-primary)] overflow-hidden transition-colors duration-[var(--dur-fast)] motion-reduce:transition-none ${
        selected ? 'border-[var(--accent)]' : 'border-[var(--border)]'
      }`}
    >
      <button type="button" onClick={() => setOpen((v) => { const next = !v; onToggle?.(card.id, next); return next })} aria-expanded={open}
        className={`w-full flex items-center gap-2 px-2.5 py-2 text-left text-xs hover:bg-[var(--bg-secondary)] active:opacity-85 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer ${TRANSITION} focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent)]`}>
        {open ? <ChevronDown size={12} className="text-[var(--text-muted)] shrink-0" /> : <ChevronRight size={12} className="text-[var(--text-muted)] shrink-0" />}
        {icon}
        <span className="font-mono text-[11px] font-medium text-[var(--text-primary)] shrink-0">{card.toolName}</span>
        <span className="text-[11px] text-[var(--text-secondary)] truncate flex-1 min-w-0" title={card.summary}>{card.summary !== card.toolName ? card.summary : ''}</span>
        {card.latencyMs != null && <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums shrink-0">{formatElapsedMs(card.latencyMs)}</span>}
      </button>
      <div className="disclosure-grid" data-open={open ? 'true' : 'false'} aria-hidden={!open}>
        <div style={{ visibility: open ? 'visible' : 'hidden' }}>
          <div className="border-t border-[var(--border)] px-2.5 py-2 space-y-2 bg-[var(--bg-secondary)] text-[11px]">
            {card.argsPreview.length > 0 && (
              <div className="space-y-1">
                <div className="text-[10px] font-medium uppercase tracking-wide text-[var(--text-muted)]">{tl(t, 'subagent.tool_args', 'Arguments')}</div>
                {card.argsPreview.map((arg) => (
                  <div key={arg.key} className="flex items-start gap-1.5 font-mono text-[10px] bg-[var(--bg-primary)] border border-[var(--border)] rounded-md px-2 py-1">
                    <span className="text-[var(--text-muted)] shrink-0">{arg.key}:</span>
                    <span className="text-[var(--text-primary)] break-all">{arg.value}</span>
                  </div>
                ))}
              </div>
            )}
            {card.errorText && <div className="rounded-md border p-2 font-mono text-[11px] whitespace-pre-wrap break-words" style={toneBadgeStyle('error')}>{card.errorText}</div>}
            {card.resultText && (
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-medium uppercase tracking-wide text-[var(--text-muted)]">{card.kind === 'tool' ? tl(t, 'subagent.tool_result', 'Result') : tl(t, 'subagent.details', 'Details')}</span>
                  <button type="button" onClick={handleCopy} className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-primary)] active:scale-95 motion-reduce:scale-100 motion-reduce:transform-none disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer ${TRANSITION} ${FOCUS_ACCENT}`}>
                    {copied ? <Check size={10} style={{ color: 'var(--success)' }} /> : <Copy size={10} />}
                    <span>{copied ? tl(t, 'common.copied', 'Copied') : tl(t, 'common.copy', 'Copy')}</span>
                  </button>
                </div>
                <pre className="max-h-56 overflow-auto rounded-md border border-[var(--border)] bg-[var(--bg-primary)] p-2 font-mono text-[10.5px] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-words">{card.resultText}</pre>
              </div>
            )}
            {!card.argsPreview.length && !card.resultText && !card.errorText && (
              <div className="text-[10.5px] text-[var(--text-muted)]">{card.status === 'running' ? tl(t, 'subagent.tool_running', 'Tool execution in progress...') : tl(t, 'subagent.tool_no_payload', 'No structured payload recorded.')}</div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

export default function SubagentDetailView({ subagent, onBack, onSubagentUpdated }: SubagentDetailViewProps) {
  const allModels = useStore((s) => s.allModels)
  const providers = useStore((s) => s.providers)
  const [activeTab, setActiveTab] = useState<DetailTab>('transcript')
  const [selectedToolId, setSelectedToolId] = useState<string | null>(null)
  const [scrollSeq, setScrollSeq] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [transcript, setTranscript] = useState<TranscriptState>(EMPTY_TRANSCRIPT)
  const [collapsedThinking, setCollapsedThinking] = useState<Record<string, boolean>>({})
  const [steerInput, setSteerInput] = useState('')
  const [busyAction, setBusyAction] = useState<BusyAction>(null)
  const [swapOpen, setSwapOpen] = useState(false)
  const [modelSearch, setModelSearch] = useState('')
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const popoverRef = useRef<HTMLDivElement>(null)
  const fetchGenRef = useRef(0)
  const prevIdRef = useRef(subagent.id)
  const hasDataRef = useRef(false)
  const lastSnapshotAtRef = useRef(0)
  const active = isSubagentActive(subagent.status)

  const reportFeedback = useCallback((kind: 'success' | 'error', text: string, toastType?: 'success' | 'error' | 'info') => {
    setFeedback({ kind, text }); showToast(text, { type: toastType || kind })
  }, [])
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  useEffect(() => {
    if (!swapOpen) return
    const onDown = (e: MouseEvent) => { if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) setSwapOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSwapOpen(false) }
    document.addEventListener('mousedown', onDown); window.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey) }
  }, [swapOpen])

  const loadTranscript = useCallback(async (silent = false) => {
    const api = getSubagentApi()
    if (!api?.transcript) return
    const gen = ++fetchGenRef.current
    const fetchStart = Date.now()
    if (!silent) { setLoading(true); setError(null) }
    try {
      const res = await api.transcript({
        parentSessionId: subagent.parentSessionId ?? undefined,
        subagentId: subagent.id,
        childSessionId: subagent.childSessionId ?? undefined,
      })
      if (gen !== fetchGenRef.current) return
      if (!res?.ok) { if (!silent) setError(res?.error || tl(t, 'subagent.transcript_failed', 'Failed to load subagent transcript.')); return }
      const msgs = Array.isArray(res.messages) ? res.messages : []
      const calls = Array.isArray(res.toolCalls) ? res.toolCalls : []
      const evts = Array.isArray(res.streamEvents) ? res.streamEvents : []
      if (evts.length > 0) lastSnapshotAtRef.current = fetchStart
      hasDataRef.current = msgs.length > 0 || calls.length > 0 || evts.length > 0
      setTranscript((prev) => ({
        messages: msgs, toolCalls: calls, streamEvents: mergeStreamEventLists(prev.streamEvents, evts) || evts,
        thinkingTail: typeof res.liveThinkingTail === 'string' ? res.liveThinkingTail : prev.thinkingTail,
        outputTail: typeof res.liveOutputTail === 'string' ? res.liveOutputTail : prev.outputTail,
      }))
      setError(null)
    } catch (err) {
      if (gen === fetchGenRef.current && !silent) setError(err instanceof Error ? err.message : tl(t, 'subagent.transcript_failed', 'Failed to load subagent transcript.'))
    } finally { if (gen === fetchGenRef.current && !silent) setLoading(false) }
  }, [subagent.id, subagent.childSessionId, subagent.parentSessionId])

  useEffect(() => {
    const idChanged = prevIdRef.current !== subagent.id
    prevIdRef.current = subagent.id
    if (idChanged) {
      hasDataRef.current = false; lastSnapshotAtRef.current = 0
      setTranscript(EMPTY_TRANSCRIPT); setFeedback(null); setSwapOpen(false)
      void loadTranscript(false)
    } else void loadTranscript(hasDataRef.current)
  }, [subagent.id, subagent.status, loadTranscript])

  useEffect(() => {
    if (!active) return
    const api = getSubagentApi()
    if (!api?.peek) return
    const iv = setInterval(async () => {
      try {
        const fetchStart = Date.now()
        const res = await api.peek({
          parentSessionId: subagent.parentSessionId ?? undefined,
          subagentIds: [subagent.id],
          tailCount: 60,
        })
        const rep = res?.ok && Array.isArray(res.reports) ? res.reports[0] : null
        if (!rep || rep.status === 'not_found') return
        if (Array.isArray(rep.streamEvents) && rep.streamEvents.length > 0) lastSnapshotAtRef.current = fetchStart
        setTranscript((prev) => ({
          ...prev,
          thinkingTail: typeof rep.liveThinkingTail === 'string' ? rep.liveThinkingTail : prev.thinkingTail,
          outputTail: typeof rep.liveOutputTail === 'string' ? rep.liveOutputTail : prev.outputTail,
          streamEvents: Array.isArray(rep.streamEvents) ? (mergeStreamEventLists(prev.streamEvents, rep.streamEvents) || prev.streamEvents) : prev.streamEvents,
        }))
        onSubagentUpdated?.({
          id: subagent.id, status: rep.status ?? subagent.status,
          providerId: rep.providerId ?? subagent.providerId, modelId: rep.modelId ?? subagent.modelId,
          ttftMs: rep.ttftMs ?? subagent.ttftMs, latencyMs: rep.elapsedMs ?? rep.latencyMs ?? subagent.latencyMs,
          idleSinceLastActivityMs: rep.idleSinceLastActivityMs, currentTool: rep.currentTool,
          swapHistory: rep.swapHistory, output: rep.output, error: rep.error,
        })
      } catch {}
    }, 1800)
    return () => clearInterval(iv)
  }, [active, subagent.id, subagent.parentSessionId, subagent.status, subagent.providerId, subagent.modelId, subagent.ttftMs, subagent.latencyMs, onSubagentUpdated])

  const providerMap = useMemo(() => new Map(providers.map((p) => [p.id, p])), [providers])
  const selectableModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase()
    return allModels.filter((m) => {
      const prov = providerMap.get(m.provider_id)
      if (prov && prov.enabled === 0) return false
      if (!q) return true
      const pName = (prov?.name || m.provider_name || '').toLowerCase()
      return m.model_name.toLowerCase().includes(q) || (m.display_name || '').toLowerCase().includes(q) || pName.includes(q)
    }).slice(0, 60)
  }, [allModels, providerMap, modelSearch])

  const mergedStreamEvents = useMemo(() => mergeLiveStreamEvents(transcript.streamEvents, subagent.streamEvents, lastSnapshotAtRef.current), [transcript.streamEvents, subagent.streamEvents])
  const toolCards = useMemo(() => {
    const raw = normalizeToolEvents({ toolCalls: transcript.toolCalls, streamEvents: mergedStreamEvents, currentTool: active ? subagent.currentTool : null })
    if (active) return raw
    return raw.map((card) => (card.status === 'running' ? { ...card, status: 'info' as const } : card))
  }, [transcript.toolCalls, mergedStreamEvents, active, subagent.currentTool])

  useEffect(() => {
    if (activeTab !== 'tools' || !selectedToolId || scrollSeq === 0) return
    const reduced = typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
    let timer: ReturnType<typeof setTimeout> | null = null
    const raf = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        document.getElementById(`sa-tool-${selectedToolId}`)?.scrollIntoView({
          block: 'nearest',
          behavior: reduced ? 'auto' : 'smooth',
        })
      }, reduced ? 0 : 210)
    })
    return () => {
      cancelAnimationFrame(raf)
      if (timer) clearTimeout(timer)
    }
  }, [selectedToolId, scrollSeq, activeTab])
  const visibleMessages = useMemo(() => transcript.messages.filter((m) => m.role !== 'system'), [transcript.messages])
  const liveOutput = mergeTailText(transcript.outputTail, subagent.liveOutputTail) || ''
  const liveThinking = mergeTailText(transcript.thinkingTail, subagent.liveThinkingTail) || ''
  const thinkingTurns = useMemo(() => visibleMessages.filter((m) => typeof m.thinking_content === 'string' && m.thinking_content.trim().length > 0), [visibleMessages])
  const showLiveTail = Boolean(liveOutput.trim() && (active || !visibleMessages.length) && !visibleMessages.some((m) => m.role === 'assistant' && m.content.trim() === liveOutput.trim()))
  const showLiveThinking = Boolean(liveThinking.trim() && !thinkingTurns.some((m) => (m.thinking_content || '').trim() === liveThinking.trim()))

  const runIntervention = async (action: Exclude<BusyAction, null>, failFallback: string, fn: () => Promise<void>) => {
    if (busyAction) return
    setBusyAction(action); setFeedback(null)
    try { await fn() } catch (err) { reportFeedback('error', err instanceof Error ? err.message : failFallback) } finally { setBusyAction(null) }
  }

  const handleCancel = () => runIntervention('cancel', tl(t, 'subagent.cancel_failed', 'Unable to cancel subagent.'), async () => {
    const res = await getSubagentApi()?.intervene?.({ parentSessionId: subagent.parentSessionId ?? undefined, subagentId: subagent.id, action: 'cancel' })
    let ok = Boolean(res?.ok)
    if (!ok && subagent.taskId != null && taskApi()) ok = Boolean((await taskApi()!.cancel(subagent.taskId))?.ok)
    if (ok) { onSubagentUpdated?.({ id: subagent.id, status: 'cancelled', currentTool: null }); reportFeedback('success', tl(t, 'subagent.cancelled_msg', 'Subagent cancelled.'), 'info') }
    else reportFeedback('error', res?.error || tl(t, 'subagent.cancel_failed', 'Unable to cancel subagent.'))
  })

  const handleSteer = () => {
    const message = steerInput.trim()
    if (!message) return
    return runIntervention('steer', tl(t, 'subagent.steer_failed', 'Failed to send steering instruction.'), async () => {
      const api = getSubagentApi()
      if (!api?.intervene) { reportFeedback('error', tl(t, 'subagent.ipc_unavailable', 'Subagent intervention IPC is unavailable.')); return }
      const res = await api.intervene({ parentSessionId: subagent.parentSessionId ?? undefined, subagentId: subagent.id, action: 'steer', message })
      if (res?.ok) { setSteerInput(''); reportFeedback('success', tl(t, 'subagent.steer_sent', 'Steering instruction injected.')); void loadTranscript(true) }
      else reportFeedback('error', res?.error || tl(t, 'subagent.steer_failed', 'Failed to send steering instruction.'))
    })
  }

  const handleHotSwap = (providerId: number, modelName: string, providerLabel: string) =>
    runIntervention('swap', tl(t, 'subagent.swap_failed', 'Model hot-swap failed.'), async () => {
      const api = getSubagentApi()
      if (!api?.intervene) { reportFeedback('error', tl(t, 'subagent.ipc_unavailable', 'Subagent intervention IPC is unavailable.')); return }
      const res = await api.intervene({ parentSessionId: subagent.parentSessionId ?? undefined, subagentId: subagent.id, action: 'hot_swap_model', providerId, modelId: modelName })
      if (res?.ok) {
        setSwapOpen(false); setModelSearch('')
        onSubagentUpdated?.({ id: subagent.id, providerId, providerName: providerLabel, modelId: modelName, status: res.report?.status || 'running', swapHistory: res.report?.swapHistory ?? subagent.swapHistory })
        reportFeedback('success', tl(t, 'subagent.swapped_msg', 'Model swapped to {0}.', modelName)); void loadTranscript(true)
      } else reportFeedback('error', res?.error || tl(t, 'subagent.swap_failed', 'Model hot-swap failed.'))
    })

  const providerDisplay = truncateProviderName(subagent.providerName || (subagent.providerId != null ? String(subagent.providerId) : ''))
  const endpointLabel = getEndpointKindLabel(subagent.endpointKind)
  const tokenText = formatTokenSummary(subagent.inputTokens, subagent.outputTokens)
  const costText = formatCostUsd(subagent.costUsd)
  const swapPills = formatSwapPills(subagent.swapHistory)
  const idleWarn = isIdleWarning(subagent.idleSinceLastActivityMs, active)
  const onTabKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    setActiveTab(DETAIL_TABS[(DETAIL_TABS.indexOf(activeTab) + (e.key === 'ArrowRight' ? 1 : DETAIL_TABS.length - 1)) % DETAIL_TABS.length])
  }

  return (
    <div className="flex flex-col h-full min-h-0 bg-[var(--bg-primary)] text-[var(--text-primary)]">
      {/* Header & Metadata */}
      <div className="shrink-0 border-b border-[var(--border)] bg-[var(--bg-secondary)] px-3 py-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <button type="button" onClick={onBack} className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium shrink-0 ${BTN_SURFACE}`}>
              <ArrowLeft size={12} /><span>{tl(t, 'common.back', 'Back')}</span>
            </button>
            <StatusIcon status={subagent.status} size={13} />
            <span className="text-xs font-semibold truncate text-[var(--text-primary)]" title={subagent.name}>{subagent.name}</span>
            {subagent.role && <span className={`${META_CHIP} font-mono text-[10px] text-[var(--text-secondary)] shrink-0`}>{subagent.role}</span>}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-md border" style={toneBadgeStyle(getSubagentStatusTone(subagent.status))}>
              {getSubagentStatusLabel(subagent.status)}
            </span>
            {active && (
              <button type="button" disabled={busyAction !== null} onClick={handleCancel}
                style={{ borderColor: 'color-mix(in srgb, var(--error) 40%, var(--border))', color: 'var(--error)' }}
                className={`px-2 py-0.5 rounded-md border bg-[var(--bg-primary)] text-[10.5px] font-medium hover:bg-[var(--bg-secondary)] active:scale-95 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer ${TRANSITION} focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--error)]`}>
                {busyAction === 'cancel' ? tl(t, 'subagent.cancelling', 'Cancelling...') : tl(t, 'task.cancel', 'Cancel')}
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] tabular-nums">
          <span className={`${META_CHIP} text-[var(--text-secondary)]`}>{formatElapsedMs(subagent.latencyMs, subagent.startedAt, active, now)}</span>
          {providerDisplay && <span className={`${META_CHIP} text-[var(--text-secondary)]`} title={subagent.providerName}>{providerDisplay}</span>}
          {subagent.modelId && <span className={`${META_CHIP} text-[var(--text-primary)] max-w-[170px] truncate`} title={subagent.modelId}>{subagent.modelId}</span>}
          {endpointLabel && <span className={`${META_CHIP} text-[var(--text-muted)]`}>{endpointLabel}</span>}
          <span className={`${META_CHIP} text-[var(--text-muted)]`} title="Time to first token">TTFT: {formatTtftMs(subagent.ttftMs)}</span>
          {(idleWarn || (active && (subagent.idleSinceLastActivityMs ?? 0) >= 3000)) && (
            <span className="px-1.5 py-0.5 rounded-md border" style={toneBadgeStyle(idleWarn ? 'warning' : 'muted')}>Idle: {formatIdleMs(subagent.idleSinceLastActivityMs)}</span>
          )}
          {tokenText && <span className={`${META_CHIP} text-[var(--text-secondary)]`}>{tokenText}</span>}
          {costText && <span className={`${META_CHIP} text-[var(--text-secondary)]`}>{costText}</span>}
          {swapPills.map((sw) => (
            <span key={sw.index} className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border" style={toneBadgeStyle('warning')} title={sw.reason || sw.label}>
              <span>{sw.label}:</span>
              {sw.fromLabel && <span className="truncate max-w-[80px]">{sw.fromLabel}</span>}
              {sw.fromLabel && sw.toLabel && <ArrowRight size={9} className="shrink-0" />}
              {sw.toLabel && <span className="truncate max-w-[80px]">{sw.toLabel}</span>}
            </span>
          ))}
        </div>

        <div className="flex items-center justify-between gap-2 pt-0.5">
          <div className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--bg-primary)] p-0.5" role="tablist" aria-label={tl(t, 'subagent.detail_tabs', 'Subagent views')} onKeyDown={onTabKeyDown}>
            {([
              { id: 'transcript' as const, label: tl(t, 'subagent.tab_transcript', 'Transcript'), count: 0 },
              { id: 'tools' as const, label: tl(t, 'chat.tools', 'Tools'), count: toolCards.length },
              { id: 'thinking' as const, label: tl(t, 'chat.thinking', 'Thinking'), count: 0 },
            ]).map((tab) => {
              const sel = activeTab === tab.id
              return (
                <button key={tab.id} type="button" role="tab" aria-selected={sel} onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[5px] text-[11px] font-medium active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer ${TRANSITION} ${FOCUS_ACCENT} ${sel ? 'bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]'}`}>
                  <span>{tab.label}</span>
                  {tab.count > 0 && <span className={`font-mono text-[10px] tabular-nums ${sel ? 'opacity-90' : 'text-[var(--text-muted)]'}`}>{tab.count}</span>}
                </button>
              )
            })}
          </div>
          <button type="button" disabled={loading} onClick={() => void loadTranscript(false)} title={tl(t, 'common.refresh', 'Refresh')} aria-label={tl(t, 'common.refresh', 'Refresh')} className={`p-1.5 ${BTN_SURFACE}`}>
            <RefreshCw size={12} className={loading ? 'animate-spin motion-reduce:animate-none' : ''} />
          </button>
        </div>
      </div>

      {/* Tabbed Body */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-2.5">
        {loading && !visibleMessages.length && !toolCards.length && !liveOutput.trim() && (
          <div className="flex items-center gap-2 py-8 justify-center text-xs text-[var(--text-muted)]">
            <Loader2 size={14} className="animate-spin motion-reduce:animate-none" />
            <span>{tl(t, 'subagent.loading_transcript', 'Loading subagent details...')}</span>
          </div>
        )}
        {error && (
          <div role="alert" className="rounded-lg border p-2.5 text-xs flex items-center justify-between gap-2" style={toneBadgeStyle('error')}>
            <span className="break-words">{error}</span>
            <button type="button" onClick={() => void loadTranscript(false)} className={`px-2 py-1 text-[11px] shrink-0 ${BTN_SURFACE}`}>{tl(t, 'common.retry', 'Retry')}</button>
          </div>
        )}

        {activeTab === 'transcript' && (
          <div className="space-y-2.5">
            {subagent.task && !visibleMessages.length && (
              <div className="rounded-[10px] border border-[var(--border)] bg-[var(--bg-secondary)] p-2.5 space-y-1">
                <div className="text-[10px] font-mono uppercase tracking-wide text-[var(--text-muted)]">{tl(t, 'subagent.task_prompt', 'Assigned Task')}</div>
                <div className="text-xs text-[var(--text-primary)] whitespace-pre-wrap break-words">{subagent.task}</div>
              </div>
            )}
            {visibleMessages.map((msg, idx) => (
              <div key={msg.id ?? idx} className={`rounded-[10px] border border-[var(--border)] p-2.5 space-y-1.5 ${msg.role === 'user' ? 'bg-[var(--bg-secondary)]' : 'bg-[var(--bg-primary)]'}`}>
                <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-[var(--text-muted)]">
                  <span className="uppercase tracking-wide font-medium text-[var(--text-secondary)]">{msg.role}</span>
                  {msg.created_at && <span>{msg.created_at}</span>}
                </div>
                <MarkdownBody content={msg.content || ''} />
              </div>
            ))}
            {!visibleMessages.length && subagent.output && !showLiveTail && (
              <div className="rounded-[10px] border border-[var(--border)] bg-[var(--bg-primary)] p-2.5 space-y-1.5">
                <div className="text-[10px] font-mono uppercase tracking-wide text-[var(--text-muted)]">{tl(t, 'subagent.final_output', 'Output')}</div>
                <MarkdownBody content={subagent.output} />
              </div>
            )}
            {showLiveTail && (
              <div className="rounded-[10px] border border-[var(--border)] bg-[var(--bg-primary)] p-2.5 space-y-1.5">
                <div className="flex items-center gap-1.5 text-[10px] font-mono text-[var(--accent)]">
                  {active && <Loader2 size={10} className="animate-spin motion-reduce:animate-none" />}
                  <span className="uppercase tracking-wide font-medium">{tl(t, 'subagent.live_output', 'Live Output')}</span>
                </div>
                <MarkdownBody content={liveOutput} />
              </div>
            )}
            {subagent.error && <div role="alert" className="rounded-lg border p-2.5 font-mono text-[11px] whitespace-pre-wrap break-words" style={toneBadgeStyle('error')}>{subagent.error}</div>}
            {!loading && !visibleMessages.length && !subagent.output && !showLiveTail && !subagent.error && (
              <div className={EMPTY_CLS}>{active ? tl(t, 'chat.subagent_streaming_live', 'Waiting for output stream...') : tl(t, 'chat.subagent_no_output', 'No transcript messages recorded.')}</div>
            )}
          </div>
        )}

        {activeTab === 'tools' && (
          <div className="space-y-2">
            {toolCards.length > 0 ? (
              <>
                <TraceWaterfall
                  cards={toolCards}
                  selectedId={selectedToolId}
                  onSelectCard={(id) => {
                    setSelectedToolId(id)
                    setScrollSeq((n) => n + 1)
                  }}
                />
                {toolCards.map((card) => (
                  <ToolCardRow
                    key={card.id}
                    card={card}
                    selected={selectedToolId === card.id}
                    onToggle={(id, nextOpen) => {
                      if (!nextOpen && selectedToolId === id) setSelectedToolId(null)
                    }}
                  />
                ))}
              </>
            ) : (
              <div className={EMPTY_CLS}>{tl(t, 'chat.subagent_no_events', 'No tool calls or intervention events recorded.')}</div>
            )}
          </div>
        )}

        {activeTab === 'thinking' && (
          <div className="space-y-2">
            {thinkingTurns.map((msg, idx) => {
              const key = String(msg.id ?? idx)
              const collapsed = Boolean(collapsedThinking[key])
              return (
                <div key={key} className="rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] overflow-hidden">
                  <button type="button" aria-expanded={!collapsed} onClick={() => setCollapsedThinking((p) => ({ ...p, [key]: !p[key] }))}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-primary)] active:opacity-85 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer ${TRANSITION} focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent)]`}>
                    <span className="inline-flex items-center gap-1.5 font-mono">
                      {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}<span>Turn {idx + 1} reasoning</span>
                    </span>
                    {msg.created_at && <span className="font-mono text-[10px] text-[var(--text-muted)]">{msg.created_at}</span>}
                  </button>
                  {!collapsed && <pre className="p-2.5 max-h-64 overflow-auto font-mono text-[11px] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-words">{msg.thinking_content}</pre>}
                </div>
              )
            })}
            {showLiveThinking && (
              <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] overflow-hidden">
                <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 bg-[var(--bg-secondary)] border-b border-[var(--border)] font-mono text-[10.5px] text-[var(--accent)]">
                  <span className="inline-flex items-center gap-1.5">
                    {active && <Loader2 size={10} className="animate-spin motion-reduce:animate-none" />}
                    <span>{tl(t, 'subagent.live_thinking', 'Live Reasoning Stream')}</span>
                  </span>
                  <button type="button" onClick={() => { copyTextSafe(liveThinking); showToast(tl(t, 'common.copied', 'Copied'), { type: 'info' }) }}
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-primary)] active:scale-95 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer ${TRANSITION} ${FOCUS_ACCENT}`}>
                    <Copy size={10} /><span>{tl(t, 'common.copy', 'Copy')}</span>
                  </button>
                </div>
                <pre className="p-2.5 max-h-72 overflow-auto font-mono text-[11px] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-words">{liveThinking}</pre>
              </div>
            )}
            {!thinkingTurns.length && !showLiveThinking && (
              <div className={EMPTY_CLS}>{active ? tl(t, 'chat.subagent_thinking_live', 'Waiting for reasoning stream...') : tl(t, 'chat.subagent_no_thinking', 'No thinking content recorded.')}</div>
            )}
          </div>
        )}
      </div>

      {/* Live Intervention Footer */}
      {active && (
        <div className="shrink-0 border-t border-[var(--border)] bg-[var(--bg-secondary)] px-3 py-2.5 space-y-2 relative">
          {feedback && (
            <div role={feedback.kind === 'error' ? 'alert' : 'status'} className="flex items-center justify-between gap-2 rounded-md border px-2 py-1 text-[11px]" style={toneBadgeStyle(feedback.kind === 'success' ? 'success' : 'error')}>
              <span className="truncate">{feedback.text}</span>
              <button type="button" onClick={() => setFeedback(null)} className={`p-0.5 rounded hover:opacity-80 active:scale-95 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer ${TRANSITION} ${FOCUS_ACCENT}`} aria-label={tl(t, 'common.dismiss', 'Dismiss')}><X size={11} /></button>
            </div>
          )}

          <div className="flex items-center gap-1.5">
            <div className="relative shrink-0" ref={popoverRef}>
              <button type="button" disabled={busyAction !== null} aria-expanded={swapOpen} aria-haspopup="listbox" onClick={() => setSwapOpen((v) => !v)}
                className={`inline-flex items-center gap-1 px-2 py-1.5 text-[11px] font-medium ${BTN_SURFACE}`}
                title={tl(t, 'subagent.hot_swap_title', 'Hot-swap model while preserving subagent state')}>
                {busyAction === 'swap' ? <Loader2 size={12} className="animate-spin motion-reduce:animate-none" /> : <ArrowLeftRight size={12} />}
                <span>{tl(t, 'subagent.hot_swap', 'Swap Model')}</span>
              </button>
              {swapOpen && (
                <div className="absolute bottom-full left-0 mb-1.5 w-72 rounded-[10px] border border-[var(--border)] bg-[var(--bg-primary)] z-30 overflow-hidden" style={{ boxShadow: 'var(--shadow-card)' }}>
                  <div className="p-2 border-b border-[var(--border)] bg-[var(--bg-secondary)] flex items-center gap-1.5 focus-within:ring-1 focus-within:ring-inset focus-within:ring-[var(--accent)]">
                    <Search size={12} className="text-[var(--text-muted)] shrink-0" />
                    <input type="text" value={modelSearch} disabled={busyAction !== null} onChange={(e) => setModelSearch(e.target.value)}
                      aria-label={tl(t, 'subagent.search_model', 'Filter models')} placeholder={tl(t, 'subagent.search_model', 'Filter models...')}
                      className="w-full bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] disabled:opacity-50 focus-visible:outline-none" autoFocus />
                  </div>
                  <div role="listbox" aria-label={tl(t, 'subagent.hot_swap', 'Swap Model')} className="max-h-56 overflow-y-auto p-1 space-y-0.5">
                    {selectableModels.length > 0 ? selectableModels.map((m) => {
                      const provName = providerMap.get(m.provider_id)?.name || m.provider_name || `Provider ${m.provider_id}`
                      const isCurrent = subagent.modelId === m.model_name && String(subagent.providerId) === String(m.provider_id)
                      return (
                        <button key={m.id} type="button" role="option" aria-selected={isCurrent} disabled={busyAction !== null || isCurrent} onClick={() => void handleHotSwap(m.provider_id, m.model_name, provName)}
                          className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-left text-[11px] active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${TRANSITION} ${FOCUS_ACCENT} ${isCurrent ? 'bg-[var(--bg-secondary)] text-[var(--accent)]' : 'text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]'}`}>
                          <div className="min-w-0">
                            <div className="font-mono text-[11px] truncate">{m.display_name || m.model_name}</div>
                            <div className="text-[10px] text-[var(--text-muted)] truncate">{provName}</div>
                          </div>
                          {isCurrent && <Check size={12} className="shrink-0" style={{ color: 'var(--accent)' }} />}
                        </button>
                      )
                    }) : <div className="p-3 text-center text-[11px] text-[var(--text-muted)]">{tl(t, 'subagent.no_models', 'No available models match your filter.')}</div>}
                  </div>
                </div>
              )}
            </div>
            <input type="text" value={steerInput} disabled={busyAction !== null} onChange={(e) => setSteerInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void handleSteer() } }}
              aria-label={tl(t, 'subagent.steer_label', 'Steering instruction')} placeholder={tl(t, 'subagent.steer_placeholder', 'Steer subagent with a new instruction...')}
              className={`flex-1 min-w-0 px-2.5 py-1.5 rounded-md border border-[var(--border)] bg-[var(--bg-primary)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] hover:border-[var(--text-muted)] disabled:opacity-50 disabled:cursor-not-allowed ${TRANSITION} ${FOCUS_ACCENT}`} />
            <button type="button" disabled={busyAction !== null || !steerInput.trim()} onClick={() => void handleSteer()}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[var(--accent)] text-[var(--accent-fg)] text-[11px] font-medium hover:bg-[var(--accent-hover)] active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer shrink-0 ${TRANSITION} ${FOCUS_ACCENT}`}>
              {busyAction === 'steer' ? <Loader2 size={12} className="animate-spin motion-reduce:animate-none" /> : <Send size={12} />}
              <span>{tl(t, 'subagent.steer_send', 'Steer')}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
