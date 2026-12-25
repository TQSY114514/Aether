import { useState, useEffect } from 'react'
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  AlertCircle,
  AlertTriangle,
  Ban,
  PanelRightOpen,
} from 'lucide-react'
import { t } from '@/utils/i18n'
import { taskApi } from '@/store'

function tr(key: string, fallback: string): string {
  const resolved = t(key)
  return resolved !== key ? resolved : fallback
}

function dispatchInspectSubagent(subagentId?: string) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
  window.dispatchEvent(new CustomEvent('aether:inspect-subagent', { detail: { subagentId } }))
}

export type EndpointKind = 'official_direct' | 'major_aggregator' | 'third_party_relay' | 'local_engine'

export type SwapHistoryEntry = {
  from?: string
  to?: string
  swappedAt?: string
  providerId?: string | number
  modelId?: string
  assignedAt?: string
  reason?: string
}

export type SubagentItem = {
  id: string
  name?: string
  task: string
  status: 'running' | 'done' | 'error' | 'cancelled' | 'timeout' | 'completed' | 'failed' | 'stalled_suspected'
  latencyMs?: number
  startedAt?: number
  output?: string
  error?: string
  taskId?: number
  currentTool?: string
  currentStatus?: string
  // Feature 25 additions
  providerName?: string
  providerId?: string | number
  endpointKind?: EndpointKind
  baseUrlCategory?: EndpointKind
  modelId?: string
  ttftMs?: number | null
  idleSinceLastActivityMs?: number
  idleSeconds?: number
  swapHistory?: SwapHistoryEntry[]
  recentThinkingTail?: string
  recentTextTail?: string
  thinking?: string
  liveThinkingTail?: string
  liveOutputTail?: string
  streamEvents?: any[]
  events?: any[]
}

export const SUBAGENT_PEEK_POLL_INTERVAL_MS = 500
export const STREAM_TABS = ['thinking', 'output', 'tools'] as const
export type StreamTab = (typeof STREAM_TABS)[number]

/**
 * Truncate provider name in UI badge per T2-F25-03:
 * Long provider name (>15 chars) truncated to 12 chars + '...'.
 */
export function truncateProviderName(name?: string): string {
  if (!name) return ''
  return name.length > 15 ? name.slice(0, 12) + '...' : name
}

/**
 * Formats idle time in seconds per T1-F25-03, T2-F25-01, T2-F25-02.
 */
export function formatIdleDisplay(ms?: number | null, seconds?: number | null): string {
  if (seconds != null) {
    return `${Math.floor(seconds)}s`
  }
  if (ms != null) {
    return `${Math.floor(ms / 1000)}s`
  }
  return '0s'
}

/**
 * Formats TTFT badge per T1-F25-02:
 * Number ms => `${ms}ms`, null/undefined => 'pending'.
 */
export function formatTtftBadge(ms?: number | null): string {
  return ms != null ? `${ms}ms` : 'pending'
}

/**
 * Human-readable label for endpoint kind.
 */
export function getEndpointKindLabel(kind: string): string {
  switch (kind) {
    case 'official_direct':
      return 'Official Direct'
    case 'major_aggregator':
      return 'Aggregator'
    case 'third_party_relay':
      return 'Relay'
    case 'local_engine':
      return 'Local Engine'
    default:
      return kind
  }
}

/**
 * Category tag styling (Anti-AI slop: zero gradients, solid neutral/theme-compatible colors).
 */
export function getCategoryTagClass(kind: string): string {
  switch (kind) {
    case 'official_direct':
      return 'border-[var(--accent)] text-[var(--accent)] bg-[var(--bg-secondary)]'
    case 'major_aggregator':
      return 'border-[var(--border)] text-[var(--text-primary)] bg-[var(--bg-secondary)]'
    case 'third_party_relay':
      return 'border-[var(--border)] text-[var(--text-secondary)] bg-[var(--bg-secondary)]'
    case 'local_engine':
      return 'border-[var(--border)] text-[var(--text-muted)] bg-[var(--bg-secondary)]'
    default:
      return 'border-[var(--border)] text-[var(--text-muted)] bg-[var(--bg-secondary)]'
  }
}

/**
 * Extracts sequential hot-swap entries from swapHistory per T1-F25-04 and T2-F25-05.
 */
export function extractSwaps(history?: SwapHistoryEntry[]): { index: number; label: string; details?: string }[] {
  if (!Array.isArray(history) || history.length === 0) return []
  const swapEntries = history.filter((h, idx) => h.from || (h.reason && h.reason !== 'initial_spawn') || idx > 0)
  if (swapEntries.length > 0) {
    return swapEntries.map((h, i) => {
      const origIdx = history.indexOf(h)
      const prev = origIdx > 0 ? history[origIdx - 1] : undefined
      const fromPart = h.from || (prev ? (prev.providerId && prev.modelId ? `${prev.providerId}/${prev.modelId}` : prev.modelId) : undefined)
      const toPart = h.to || (h.providerId && h.modelId ? `${h.providerId}/${h.modelId}` : h.modelId)
      const details = fromPart && toPart ? `${fromPart} -> ${toPart}` : (toPart ? String(toPart) : undefined)
      return {
        index: i + 1,
        label: `swap ${i + 1}`,
        details,
      }
    })
  }
  return []
}

function useSubagentTick(active: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => {
      setNow(Date.now())
    }, SUBAGENT_PEEK_POLL_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [active])
  return now
}

function SubagentElapsedBadge({
  latencyMs,
  startedAt,
  isRunning,
}: {
  latencyMs?: number
  startedAt?: number
  isRunning: boolean
}) {
  const needsTick = isRunning && latencyMs == null && startedAt != null
  const now = useSubagentTick(needsTick)
  const elapsedMs = latencyMs != null
    ? latencyMs
    : startedAt != null
    ? Math.max(0, now - startedAt)
    : undefined
  const display = elapsedMs != null ? `${(elapsedMs / 1000).toFixed(1)}s` : '0s'
  return (
    <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums shrink-0">
      {display}
    </span>
  )
}

function SubagentIdleBadge({
  idleSinceLastActivityMs,
  idleSeconds,
  startedAt,
  isRunning,
  isExpanded,
}: {
  idleSinceLastActivityMs?: number
  idleSeconds?: number
  startedAt?: number
  isRunning: boolean
  isExpanded: boolean
}) {
  const needsTick = isRunning && idleSinceLastActivityMs == null && idleSeconds == null && startedAt != null
  const now = useSubagentTick(needsTick)
  const effectiveIdleMs = idleSinceLastActivityMs != null
    ? idleSinceLastActivityMs
    : idleSeconds != null
    ? idleSeconds * 1000
    : isRunning && startedAt
    ? Math.max(0, now - startedAt)
    : undefined
  const showIdleWarning = (effectiveIdleMs ?? 0) >= 15000
  if (!((isRunning && (effectiveIdleMs ?? 0) >= 3000) || showIdleWarning || isExpanded)) {
    return null
  }
  const idleDisplay = formatIdleDisplay(effectiveIdleMs, idleSeconds)
  return (
    <span
      className="px-1.5 py-0.5 rounded border tabular-nums shrink-0"
      style={
        showIdleWarning
          ? {
              borderColor: 'color-mix(in srgb, var(--warning) 40%, var(--border))',
              color: 'var(--warning)',
              backgroundColor: 'color-mix(in srgb, var(--warning) 10%, transparent)',
            }
          : {
              borderColor: 'var(--border)',
              color: 'var(--text-muted)',
              backgroundColor: 'var(--bg-secondary)',
            }
      }
      title="Idle time elapsed since last token"
    >
      Idle: {idleDisplay}
    </span>
  )
}

export default function SubagentDeck({ items }: { items: SubagentItem[] }) {
  const [userToggled, setUserToggled] = useState(false)
  const [manualOpen, setManualOpen] = useState(true)
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null)
  const [activeTabs, setActiveTabs] = useState<Record<number, StreamTab>>({})

  if (!items || items.length === 0) return null

  const total = items.length
  const completed = items.filter((x) => x.status === 'done' || x.status === 'completed').length
  const hasError = items.some((x) => x.status === 'error' || x.status === 'failed' || x.status === 'timeout')
  const hasCancelled = items.some((x) => x.status === 'cancelled')
  const isAllDone = items.length > 0 && items.every((x) => x.status === 'done' || x.status === 'completed')
  const isFinished = items.length > 0 && items.every((x) => x.status !== 'running')

  // Stay open while running or if an error occurred; auto-collapse into a quiet summary row once all succeed
  const open = userToggled ? manualOpen : !isAllDone

  const accentColor = hasError
    ? 'var(--error)'
    : hasCancelled
    ? 'var(--text-muted)'
    : isAllDone
    ? 'var(--success)'
    : 'var(--accent)'

  const titleText = isAllDone
    ? t('chat.subagent_completed', '子代理执行完成')
    : isFinished && hasError
    ? t('chat.subagent_failed', '子代理执行失败')
    : isFinished && hasCancelled
    ? t('task.status.cancelled', 'Cancelled')
    : t('chat.subagent_running', '子代理运行中')

  const primaryInspectTarget = items.find((x) => x.status === 'running') || items[0]
  const inspectBtnCls =
    'inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-medium rounded border border-[var(--border)] bg-[var(--bg-primary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--accent)] active:scale-95 disabled:opacity-45 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer shrink-0'

  return (
    <div
      className="rounded-lg border mb-2 overflow-hidden transition-colors motion-reduce:transition-none"
      style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)' }}
    >
      <div className="w-full flex items-center gap-1 pr-2">
        <button
          type="button"
          onClick={() => { setUserToggled(true); setManualOpen(!open) }}
          className="flex-1 min-w-0 flex items-center gap-2 px-3 py-1.5 text-xs hover:bg-[var(--border)]/40 transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] active:scale-[0.99] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
        >
          {open ? <ChevronDown size={12} style={{ color: accentColor }} /> : <ChevronRight size={12} style={{ color: accentColor }} />}
          <Bot size={13} style={{ color: accentColor }} />
          <span className="font-medium shrink-0" style={{ color: 'var(--text-primary)' }} aria-live="polite">{titleText}</span>
          <span
            className="text-[10px] px-1.5 py-0.5 rounded-md tabular-nums shrink-0 border font-mono"
            style={{ borderColor: accentColor, color: accentColor, backgroundColor: 'transparent' }}
          >
            {completed}/{total}
          </span>
          {!open && items.length > 0 && (
            <span className="text-[11px] truncate ml-1" style={{ color: 'var(--text-muted)' }}>
              {items.map((it) => it.name || it.task).filter(Boolean).join(' · ')}
            </span>
          )}
        </button>
        {primaryInspectTarget && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); dispatchInspectSubagent(primaryInspectTarget.id) }}
            className={inspectBtnCls}
            title={tr('subagent.inspect_panel', 'Inspect in Workspace panel')}
          >
            <PanelRightOpen size={10} />
            <span>{tr('subagent.inspect', 'Inspect')}</span>
          </button>
        )}
      </div>

      {open && (
        <div className="px-3 pb-2 pt-1 space-y-2 border-t border-[var(--border)]/50">
          {items.map((item, idx) => {
            const isDone = item.status === 'done' || item.status === 'completed'
            const isRunning = item.status === 'running'
            const isItemError = item.status === 'error' || item.status === 'failed' || item.status === 'timeout'
            const isCancelled = item.status === 'cancelled'
            const isStalled = item.status === 'stalled_suspected'
            const isExpanded = expandedIndex === idx
            const activeTab: StreamTab = activeTabs[idx] || (item.output ? 'output' : item.recentThinkingTail || item.thinking ? 'thinking' : 'output')

            const rawProvider = item.providerName || (item.providerId != null ? String(item.providerId) : undefined)
            const providerDisplay = truncateProviderName(rawProvider)
            const endpointKind = item.endpointKind || item.baseUrlCategory
            const swaps = extractSwaps(item.swapHistory)
            const hasSwapped = (item.swapHistory && item.swapHistory.length > 0) || swaps.length > 0

            const thinkingContent = item.recentThinkingTail || item.liveThinkingTail || item.thinking || ''
            const outputContent = item.output || item.recentTextTail || item.liveOutputTail || ''
            const streamEvents = Array.isArray(item.streamEvents) ? item.streamEvents : Array.isArray(item.events) ? item.events : []
            const showIdleHint = (item.idleSinceLastActivityMs ?? (item.idleSeconds != null ? item.idleSeconds * 1000 : 0)) >= 3000 || (isRunning && item.startedAt != null)

            return (
              <div
                key={item.id || idx}
                className="rounded-md border border-[var(--border)]/70 bg-[var(--bg-primary)] p-2.5 text-xs space-y-1.5"
              >
                {/* Header Row: Status Icon, Index, Task Title, Active Tool, Inspect, Cancel, Elapsed */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {isRunning && <Loader2 size={12} className="animate-spin motion-reduce:animate-none text-[var(--accent)] shrink-0" />}
                    {isDone && <CheckCircle2 size={12} className="shrink-0" style={{ color: 'var(--success)' }} />}
                    {isItemError && <AlertCircle size={12} className="shrink-0" style={{ color: 'var(--error)' }} />}
                    {isCancelled && <Ban size={12} className="text-[var(--text-muted)] shrink-0" />}
                    {isStalled && <AlertTriangle size={12} className="shrink-0" style={{ color: 'var(--warning)' }} />}
                    <span className="font-mono text-[10px] text-[var(--text-muted)] shrink-0">#{idx + 1}</span>
                    {item.name && (
                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded border border-[var(--border)] bg-[var(--bg-secondary)] text-[var(--text-secondary)] shrink-0">
                        {item.name}
                      </span>
                    )}
                    <span className="font-medium truncate text-[var(--text-primary)]" title={item.task}>
                      {item.task}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {isRunning && item.currentTool && (
                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded border border-[var(--border)] text-[var(--accent)] bg-[var(--bg-secondary)] shrink-0">
                        {t('chat.subagent_running_tool', item.currentTool)}
                      </span>
                    )}

                    <button
                      type="button"
                      disabled={!item.id}
                      onClick={(e) => { e.stopPropagation(); dispatchInspectSubagent(item.id) }}
                      className={inspectBtnCls}
                      title={tr('subagent.inspect_detail', 'Open full inspector, transcript & steering')}
                    >
                      <PanelRightOpen size={10} />
                      <span>{tr('subagent.inspect', 'Inspect')}</span>
                    </button>

                    {isRunning && item.taskId != null && (
                      <button
                        type="button"
                        onClick={async (e) => {
                          e.stopPropagation()
                          const api = taskApi()
                          if (api && item.taskId != null) await api.cancel(item.taskId).catch(() => {})
                        }}
                        style={{ color: 'var(--error)', borderColor: 'var(--border)' }}
                        className="px-2 py-0.5 text-[10px] rounded border hover:bg-[var(--bg-secondary)] active:scale-95 transition-colors motion-reduce:transition-none shrink-0 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--error)] disabled:opacity-50 disabled:pointer-events-none cursor-pointer"
                        title={t('chat.cancel', '取消')}
                      >
                        {t('chat.cancel', '取消')}
                      </button>
                    )}

                    <SubagentElapsedBadge latencyMs={item.latencyMs} startedAt={item.startedAt} isRunning={isRunning} />
                  </div>
                </div>

                {/* Feature 25 Metadata Bar: Provider, baseUrl Category, ModelId, TTFT, Idle, Swaps */}
                {(providerDisplay || endpointKind || item.modelId || item.ttftMs != null || isExpanded || showIdleHint || hasSwapped) && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[10px] font-mono">
                    {providerDisplay && (
                      <span className="px-1.5 py-0.5 rounded border border-[var(--border)] bg-[var(--bg-secondary)] text-[var(--text-secondary)] shrink-0 font-medium" title={rawProvider}>
                        {providerDisplay}
                      </span>
                    )}
                    {endpointKind && (
                      <span className={`px-1.5 py-0.5 rounded border font-medium shrink-0 ${getCategoryTagClass(endpointKind)}`} title={`Endpoint category: ${endpointKind}`}>
                        {getEndpointKindLabel(endpointKind)}
                      </span>
                    )}
                    {item.modelId && (
                      <span className="px-1.5 py-0.5 rounded border border-[var(--border)] bg-[var(--bg-secondary)] text-[var(--text-muted)] truncate max-w-[150px] shrink-0" title={item.modelId}>
                        {item.modelId}
                      </span>
                    )}
                    {(item.ttftMs != null || isExpanded) && (
                      <span className="px-1.5 py-0.5 rounded border border-[var(--border)] bg-[var(--bg-secondary)] text-[var(--text-muted)] tabular-nums shrink-0" title="Time To First Token">
                        TTFT: {formatTtftBadge(item.ttftMs)}
                      </span>
                    )}
                    <SubagentIdleBadge
                      idleSinceLastActivityMs={item.idleSinceLastActivityMs}
                      idleSeconds={item.idleSeconds}
                      startedAt={item.startedAt}
                      isRunning={isRunning}
                      isExpanded={isExpanded}
                    />
                    {hasSwapped && swaps.length > 0 && swaps.map((sw, sIdx) => (
                      <span
                        key={sIdx}
                        className="px-1.5 py-0.5 rounded border font-medium shrink-0"
                        style={{
                          borderColor: 'color-mix(in srgb, var(--warning) 35%, var(--border))',
                          color: 'var(--warning)',
                          backgroundColor: 'color-mix(in srgb, var(--warning) 10%, transparent)',
                        }}
                        title={sw.details ? `Swapped: ${sw.details}` : 'Hot-swap occurred'}
                      >
                        {sw.details && sw.details.includes(' -> ') ? `Swapped: ${sw.details} (${sw.label})` : sw.label}
                      </span>
                    ))}
                    {hasSwapped && swaps.length === 0 && (
                      <span
                        className="px-1.5 py-0.5 rounded border font-medium shrink-0"
                        style={{
                          borderColor: 'color-mix(in srgb, var(--warning) 35%, var(--border))',
                          color: 'var(--warning)',
                          backgroundColor: 'color-mix(in srgb, var(--warning) 10%, transparent)',
                        }}
                        title="Hot-swap occurred"
                      >
                        swap 1
                      </span>
                    )}
                  </div>
                )}

                {isRunning && item.currentStatus && (
                  <div className="text-[10px] text-[var(--text-muted)] italic truncate pl-4">{item.currentStatus}</div>
                )}

                {thinkingContent && (
                  <div className="text-[10px] text-[var(--text-muted)] truncate pl-4 font-mono" title={thinkingContent}>
                    Thinking: {thinkingContent.replace(/\s+/g, ' ').trim().slice(-140)}
                  </div>
                )}

                {isItemError && item.error && (
                  <div
                    className="text-[11px] p-2 rounded border font-mono break-all"
                    style={{
                      color: 'var(--error)',
                      borderColor: 'color-mix(in srgb, var(--error) 35%, var(--border))',
                      backgroundColor: 'color-mix(in srgb, var(--error) 8%, transparent)',
                    }}
                  >
                    {item.error}
                  </div>
                )}

                {isCancelled && (
                  <div className="text-[11px] text-[var(--text-muted)] bg-[var(--bg-secondary)] p-2 rounded font-mono break-all border border-[var(--border)]">
                    {item.output || t('task.status.cancelled', 'Cancelled')}
                  </div>
                )}

                {/* Expand / Collapse Stream Details Toggle */}
                <div>
                  <button
                    type="button"
                    onClick={() => setExpandedIndex(isExpanded ? null : idx)}
                    className="text-[10px] text-[var(--accent)] hover:underline flex items-center gap-1 mt-0.5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] rounded active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none cursor-pointer"
                  >
                    {isExpanded ? t('chat.subagent_hide_output', '收起详情') : t('chat.subagent_view_output', '查看执行结果')}
                  </button>

                  {/* Expanded Stream Inspection Tabs (T1-F25-05: thinking, output, tools) */}
                  {isExpanded && (
                    <div className="mt-1.5 p-2 rounded bg-[var(--bg-secondary)] border border-[var(--border)] text-[11px] space-y-1.5">
                      <div className="flex items-center gap-1 border-b border-[var(--border)] pb-1">
                        {STREAM_TABS.map((tab) => (
                          <button
                            key={tab}
                            type="button"
                            onClick={() => setActiveTabs((prev) => ({ ...prev, [idx]: tab }))}
                            className={`px-2 py-0.5 text-[10px] rounded font-medium transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] active:scale-95 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer ${
                              activeTab === tab
                                ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-primary)]'
                            }`}
                          >
                            {tab === 'thinking'
                              ? t('chat.thinking', 'Thinking')
                              : tab === 'output'
                              ? t('chat.output', 'Output')
                              : t('chat.tools', 'Tools')}
                          </button>
                        ))}
                      </div>

                      {activeTab === 'thinking' && (
                        <div className="text-[11px] text-[var(--text-secondary)] whitespace-pre-wrap max-h-48 overflow-y-auto font-mono">
                          {thinkingContent || (
                            <span className="italic text-[var(--text-muted)]">
                              {isRunning
                                ? t('chat.subagent_thinking_live', '(Thinking stream active...)')
                                : t('chat.subagent_no_thinking', '(No thinking content recorded)')}
                            </span>
                          )}
                        </div>
                      )}

                      {activeTab === 'output' && (
                        <div className="text-[11px] text-[var(--text-secondary)] whitespace-pre-wrap max-h-48 overflow-y-auto font-mono">
                          {outputContent || (
                            <span className="italic text-[var(--text-muted)]">
                              {isRunning
                                ? t('chat.subagent_streaming_live', '(Output streaming...)')
                                : t('chat.subagent_no_output', '(No output produced yet)')}
                            </span>
                          )}
                        </div>
                      )}

                      {activeTab === 'tools' && (
                        <div className="space-y-1 max-h-48 overflow-y-auto font-mono text-[10px]">
                          {item.currentTool && (
                            <div className="p-1 rounded bg-[var(--bg-primary)] border border-[var(--border)] text-[var(--accent)]">
                              Active tool: <span className="font-semibold">{item.currentTool}</span>
                            </div>
                          )}
                          {streamEvents.length > 0 ? (
                            streamEvents.map((evt, eIdx) => (
                              <div
                                key={evt.seq || evt.id || eIdx}
                                className="p-1 rounded bg-[var(--bg-primary)] border border-[var(--border)] text-[var(--text-muted)] flex items-center justify-between gap-2"
                              >
                                <span className="truncate">
                                  <span className="font-semibold text-[var(--text-secondary)]">
                                    {evt.type || 'event'}:
                                  </span>{' '}
                                  {typeof evt.content === 'string'
                                    ? evt.content.slice(0, 200)
                                    : JSON.stringify(evt).slice(0, 200)}
                                </span>
                                {evt.latencyMs != null && (
                                  <span className="tabular-nums shrink-0 text-[var(--text-muted)]">
                                    {evt.latencyMs}ms
                                  </span>
                                )}
                              </div>
                            ))
                          ) : (
                            !item.currentTool && (
                              <div className="italic text-[var(--text-muted)] py-1">
                                {t('chat.subagent_no_events')}
                              </div>
                            )
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
