// ─────────────────────────────────────────────────────────────────────────────
// AgentsTasksPanel.tsx — Workspace right-rail panel for Subagents inspection
// and Background Tasks / Scheduled Cron Jobs management.
// ─────────────────────────────────────────────────────────────────────────────

import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import {
  Bot, ListChecks, Clock, Loader2, CheckCircle2, AlertCircle, AlertTriangle, Ban,
  Pause, Play, XCircle, Wrench, RefreshCw, ChevronDown, ChevronRight, ArrowLeft,
} from 'lucide-react'
import { useStore, taskApi, ensureTaskListeners, type TaskInfo, type TaskStatus } from '@/store'
import { renderMarkdown, sanitizeHtml } from '@/utils/markdown'
import { t } from '@/utils/i18n'
import { showToast } from '@/components/ui/feedback'
import { usePresence } from '@/utils/usePresence'
import SubagentDetailView from './SubagentDetailView'
import {
  getSubagentApi, mergeSubagentSources, groupSubagents,
  applySubagentStreamDelta, applySubagentToolDelta, applySubagentProgressDelta,
  isSubagentActive, getSubagentStatusTone, truncateProviderName, formatTtftMs,
  formatElapsedMs, formatIdleMs, isIdleWarning, formatTokenSummary, formatCostUsd,
  formatIntervalMs, toneBadgeStyle, tl,
  type SubagentRecord, type SubagentFilterScope, type SubagentStatusTone, type CronTaskItem,
} from './agentsHelpers'

type PanelTab = 'subagents' | 'tasks'

export interface AgentsTasksPanelProps {
  sessionId?: number | null
  selectedSubagentId?: string | null
  onSelectSubagent?: (id: string | null) => void
  onRunningCountChange?: (count: number) => void
  initialSection?: 'subagents' | 'tasks'
  sectionNonce?: number
}

const FOCUS_ACCENT = 'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]'
const TRANSITION = 'transition-colors motion-reduce:transition-none'
const BTN_SURFACE = `rounded-md border border-[var(--border)] bg-[var(--bg-primary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer ${TRANSITION} ${FOCUS_ACCENT}`
const BTN_DANGER = `rounded-md border bg-[var(--bg-primary)] font-medium hover:bg-[var(--bg-secondary)] active:scale-95 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer ${TRANSITION} focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--error)]`
const DANGER_STYLE = { borderColor: 'color-mix(in srgb, var(--error) 40%, var(--border))', color: 'var(--error)' } as const
const CHIP = 'px-1.5 py-0.5 rounded-md border border-[var(--border)] bg-[var(--bg-secondary)] font-mono text-[10px] tabular-nums'

function SubagentIcon({ status }: { status: string }) {
  const tone = getSubagentStatusTone(status)
  if (tone === 'accent') return <Loader2 size={13} className="animate-spin motion-reduce:animate-none shrink-0" style={{ color: 'var(--accent)' }} />
  if (tone === 'warning') return <AlertTriangle size={13} className="shrink-0" style={{ color: 'var(--warning)' }} />
  if (tone === 'success') return <CheckCircle2 size={13} className="shrink-0" style={{ color: 'var(--success)' }} />
  if (tone === 'error') return <AlertCircle size={13} className="shrink-0" style={{ color: 'var(--error)' }} />
  return <Ban size={13} className="shrink-0" style={{ color: 'var(--text-muted)' }} />
}

const TASK_STATUS_MAP: Record<string, [string, string, SubagentStatusTone]> = {
  running: ['task.status.running', 'Running', 'accent'], paused: ['task.status.paused', 'Paused', 'warning'],
  plan: ['task.status.plan', 'Planning', 'warning'], queued: ['task.status.queued', 'Queued', 'muted'],
  pending: ['task.status.queued', 'Queued', 'muted'], done: ['task.status.done', 'Done', 'success'],
  error: ['task.status.error', 'Error', 'error'],
}
const taskStatusMeta = (s: TaskStatus): { label: string; tone: SubagentStatusTone } => {
  const [k, fb, tone] = TASK_STATUS_MAP[s] || ['task.status.cancelled', 'Cancelled', 'muted']
  return { label: tl(t, k, fb), tone }
}

function ErrorBanner({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="rounded-lg border p-2 text-xs flex items-center justify-between gap-2" style={toneBadgeStyle('error')}>
      <span className="break-words">{message}</span>
      <button type="button" onClick={onRetry} className={`px-2 py-0.5 text-[11px] shrink-0 ${BTN_SURFACE}`}>{tl(t, 'common.retry', 'Retry')}</button>
    </div>
  )
}

function MarkdownPreview({ content }: { content: string }) {
  const html = useMemo(() => sanitizeHtml(renderMarkdown(content)), [content])
  return <div className="mc text-xs leading-relaxed text-[var(--text-primary)] break-words" dangerouslySetInnerHTML={{ __html: html }} />
}

function SubagentCard({ item, now, cancelling, onSelect, onCancel }: {
  item: SubagentRecord; now: number; cancelling: boolean; onSelect: () => void; onCancel: (e: React.MouseEvent) => void
}) {
  const active = isSubagentActive(item.status)
  const prov = truncateProviderName(item.providerName || (item.providerId != null ? String(item.providerId) : ''))
  const tokens = formatTokenSummary(item.inputTokens, item.outputTokens)
  const cost = formatCostUsd(item.costUsd)
  const idleWarn = isIdleWarning(item.idleSinceLastActivityMs, active)

  return (
    <div role="button" tabIndex={0} onClick={onSelect}
      onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === 'Enter') { e.preventDefault(); onSelect() } else if (e.key === ' ') e.preventDefault() }}
      onKeyUp={(e) => { if (e.target === e.currentTarget && e.key === ' ') onSelect() }}
      className={`rounded-[10px] border border-[var(--border)] bg-[var(--bg-primary)] hover:bg-[var(--bg-secondary)] active:scale-[0.995] motion-reduce:active:scale-100 p-2.5 space-y-1.5 cursor-pointer ${TRANSITION} ${FOCUS_ACCENT}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <SubagentIcon status={item.status} />
          <span className="text-xs font-semibold text-[var(--text-primary)] truncate" title={item.name}>{item.name}</span>
          {item.role && <span className={`${CHIP} text-[var(--text-secondary)] shrink-0`}>{item.role}</span>}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">{formatElapsedMs(item.latencyMs, item.startedAt, active, now)}</span>
          {active && (
            <button type="button" disabled={cancelling} onClick={onCancel} style={DANGER_STYLE} className={`px-1.5 py-0.5 text-[10px] ${BTN_DANGER}`}>
              {cancelling ? '...' : tl(t, 'task.cancel', 'Cancel')}
            </button>
          )}
        </div>
      </div>
      {item.task && <p className="text-[11.5px] leading-snug text-[var(--text-secondary)] line-clamp-2 break-words">{item.task}</p>}
      {active && item.currentTool ? (
        <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border border-[var(--border)] bg-[var(--bg-secondary)] font-mono text-[10px] text-[var(--accent)] max-w-full">
          <Wrench size={10} className="shrink-0" /><span className="truncate">{item.currentTool}</span>
        </div>
      ) : active && item.currentStatus ? (
        <div className="text-[10.5px] text-[var(--text-muted)] truncate">{item.currentStatus}</div>
      ) : null}
      <div className="flex flex-wrap items-center gap-1 pt-0.5">
        {(prov || item.modelId) && (
          <span className={`${CHIP} text-[var(--text-secondary)] max-w-[180px] truncate`} title={[item.providerName, item.modelId].filter(Boolean).join(' / ')}>
            {prov && item.modelId ? `${prov} / ${item.modelId}` : (item.modelId || prov)}
          </span>
        )}
        {(item.ttftMs != null || active) && <span className={`${CHIP} text-[var(--text-muted)]`}>TTFT {formatTtftMs(item.ttftMs)}</span>}
        {idleWarn && <span className="px-1.5 py-0.5 rounded-md border font-mono text-[10px] tabular-nums" style={toneBadgeStyle('warning')}>Idle {formatIdleMs(item.idleSinceLastActivityMs)}</span>}
        {tokens && <span className={`${CHIP} text-[var(--text-secondary)]`}>{tokens}</span>}
        {cost && <span className={`${CHIP} text-[var(--text-secondary)]`}>{cost}</span>}
      </div>
      {item.error && <div className="rounded-md border px-2 py-1 font-mono text-[10px] truncate" style={toneBadgeStyle('error')} title={item.error}>{item.error}</div>}
    </div>
  )
}

export default function AgentsTasksPanel({
  sessionId, selectedSubagentId, onSelectSubagent, onRunningCountChange, initialSection, sectionNonce,
}: AgentsTasksPanelProps) {
  const storeSessionId = useStore((s) => s.currentSessionId)
  const subagentsByMessage = useStore((s) => s.subagentsByMessage)
  const storeTasks = useStore((s) => s.tasks)
  const upsertTask = useStore((s) => s.upsertTask)
  const effectiveSessionId = sessionId !== undefined ? sessionId : storeSessionId

  const [activeTab, setActiveTab] = useState<PanelTab>(() => (selectedSubagentId ? 'subagents' : (initialSection || 'subagents')))
  const [filterScope, setFilterScope] = useState<SubagentFilterScope>('current')
  const [internalSelectedId, setInternalSelectedId] = useState<string | null>(null)
  const effectiveSelectedId = selectedSubagentId !== undefined ? selectedSubagentId : internalSelectedId

  const selectSubagent = useCallback((id: string | null) => {
    if (selectedSubagentId === undefined) setInternalSelectedId(id)
    onSelectSubagent?.(id)
  }, [selectedSubagentId, onSelectSubagent])

  const [ipcSubagents, setIpcSubagents] = useState<Array<Record<string, any>>>([])
  const [liveDeltas, setLiveDeltas] = useState<Record<string, Partial<SubagentRecord>>>({})
  const [subagentsLoading, setSubagentsLoading] = useState(false)
  const [subagentsError, setSubagentsError] = useState<string | null>(null)
  const [cancellingIds, setCancellingIds] = useState<Record<string, boolean>>({})

  const [tasksLoading, setTasksLoading] = useState(false)
  const [tasksError, setTasksError] = useState<string | null>(null)
  const [taskBusyIds, setTaskBusyIds] = useState<Record<number, boolean>>({})
  const [expandedTaskResults, setExpandedTaskResults] = useState<Record<number, { open: boolean; loading?: boolean; content?: string | null; error?: string | null }>>({})

  const [cronJobs, setCronJobs] = useState<CronTaskItem[]>([])
  const [cronLoading, setCronLoading] = useState(false)
  const [cronError, setCronError] = useState<string | null>(null)
  const [cronRunningIds, setCronRunningIds] = useState<Record<number, boolean>>({})
  const [now, setNow] = useState(() => Date.now())
  const mountedRef = useRef(true)
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false } }, [])

  useEffect(() => { if (initialSection) setActiveTab(initialSection) }, [initialSection, sectionNonce])
  useEffect(() => { if (selectedSubagentId) setActiveTab('subagents') }, [selectedSubagentId])
  useEffect(() => {
    const onOpenTasks = () => setActiveTab('tasks')
    window.addEventListener('aether:open-tasks-panel', onOpenTasks)
    return () => window.removeEventListener('aether:open-tasks-panel', onOpenTasks)
  }, [])

  const fetchSubagents = useCallback(async (silent = false) => {
    const api = getSubagentApi()
    if (!api?.list) return
    if (filterScope === 'current' && effectiveSessionId == null) {
      setIpcSubagents([])
      return
    }
    if (!silent) { setSubagentsLoading(true); setSubagentsError(null) }
    try {
      const rows = await api.list({
        ...(filterScope === 'current' ? { parentSessionId: effectiveSessionId } : {}),
        includeCompleted: true,
      })
      if (!mountedRef.current) return
      setIpcSubagents(Array.isArray(rows) ? rows : [])
      setSubagentsError(null)
    } catch (err) {
      if (mountedRef.current && !silent) setSubagentsError(err instanceof Error ? err.message : tl(t, 'subagent.list_failed', 'Failed to load subagents.'))
    } finally { if (mountedRef.current && !silent) setSubagentsLoading(false) }
  }, [effectiveSessionId, filterScope])

  const fetchTasksAndCron = useCallback(async (silent = false) => {
    const tApi = taskApi()
    if (tApi?.list) {
      if (!silent) { setTasksLoading(true); setTasksError(null) }
      try {
        const list = await tApi.list()
        if (mountedRef.current && Array.isArray(list)) list.forEach((item) => upsertTask(item))
      } catch (err) {
        if (mountedRef.current && !silent) setTasksError(err instanceof Error ? err.message : tl(t, 'task.list_failed', 'Failed to load background tasks.'))
      } finally { if (mountedRef.current && !silent) setTasksLoading(false) }
    }
    const cronApi = window.electronAPI?.cron?.tasks
    if (cronApi?.list) {
      if (!silent) { setCronLoading(true); setCronError(null) }
      try {
        const jobs = await cronApi.list()
        if (mountedRef.current) setCronJobs(Array.isArray(jobs) ? jobs : [])
      } catch (err) {
        if (mountedRef.current && !silent) setCronError(err instanceof Error ? err.message : tl(t, 'cron.list_failed', 'Failed to load scheduled cron jobs.'))
      } finally { if (mountedRef.current && !silent) setCronLoading(false) }
    }
  }, [upsertTask])

  useEffect(() => {
    setLiveDeltas({})
    setIpcSubagents([])
    ensureTaskListeners()
    void fetchSubagents(false)
    void fetchTasksAndCron(false)
  }, [effectiveSessionId, fetchSubagents, fetchTasksAndCron])

  const ipcSubagentsRef = useRef(ipcSubagents)
  useEffect(() => { ipcSubagentsRef.current = ipcSubagents }, [ipcSubagents])

  useEffect(() => {
    const api = getSubagentApi()
    if (!api) return
    const belongsToView = (p: any) => {
      if (filterScope === 'all') return true
      if (effectiveSessionId == null) return false
      const owner = p?.rootSessionId ?? p?.parentSessionId
      if (owner != null && Number(owner) === Number(effectiveSessionId)) return true
      const currentList = ipcSubagentsRef.current
      const incomingId = p?.subagentId ?? p?.id
      if (incomingId && currentList.some((s) => (s.id ?? s.subagentId) === incomingId)) return true
      return p?.childSessionId != null && currentList.some((s) => s.childSessionId != null && Number(s.childSessionId) === Number(p.childSessionId))
    }
    const unsubs: Array<() => void> = []
    if (api.onStream) unsubs.push(api.onStream((p) => { if (belongsToView(p)) setLiveDeltas((prev) => applySubagentStreamDelta(prev, p)) }))
    if (api.onTool) unsubs.push(api.onTool((p) => { if (belongsToView(p)) setLiveDeltas((prev) => applySubagentToolDelta(prev, p)) }))
    if (api.onProgress) unsubs.push(api.onProgress((p) => { if (belongsToView(p)) setLiveDeltas((prev) => applySubagentProgressDelta(prev, p)) }))
    return () => { unsubs.forEach((fn) => { try { fn() } catch {} }) }
  }, [effectiveSessionId, filterScope])

  const allMergedSubagents = useMemo(
    () => mergeSubagentSources({ ipcItems: ipcSubagents, storeByMessage: subagentsByMessage, liveDeltas, activeSessionId: effectiveSessionId, filterScope: 'all' }),
    [ipcSubagents, subagentsByMessage, liveDeltas, effectiveSessionId],
  )
  const visibleSubagents = useMemo(
    () => mergeSubagentSources({ ipcItems: ipcSubagents, storeByMessage: subagentsByMessage, liveDeltas, activeSessionId: effectiveSessionId, filterScope }),
    [ipcSubagents, subagentsByMessage, liveDeltas, effectiveSessionId, filterScope],
  )
  const { active: activeSubagents, completed: completedSubagents } = useMemo(() => groupSubagents(visibleSubagents), [visibleSubagents])
  const totalRunningSubagents = useMemo(() => visibleSubagents.filter((s) => isSubagentActive(s.status)).length, [visibleSubagents])
  const currentRunningSubagents = useMemo(() => {
    if (effectiveSessionId == null) return 0
    return visibleSubagents.filter(
      (s) => s.parentSessionId != null && Number(s.parentSessionId) === Number(effectiveSessionId) && isSubagentActive(s.status),
    ).length
  }, [visibleSubagents, effectiveSessionId])
  const anyCronRunning = useMemo(() => cronJobs.some((c) => c.running), [cronJobs])

  useEffect(() => { onRunningCountChange?.(currentRunningSubagents) }, [currentRunningSubagents, onRunningCountChange])

  useEffect(() => {
    if (totalRunningSubagents === 0 && !anyCronRunning) return
    const tick = totalRunningSubagents > 0 ? setInterval(() => setNow(Date.now()), 1000) : null
    const poll = setInterval(() => {
      if (totalRunningSubagents > 0) void fetchSubagents(true)
      if (anyCronRunning) void fetchTasksAndCron(true)
    }, 4000)
    return () => { if (tick) clearInterval(tick); clearInterval(poll) }
  }, [totalRunningSubagents, anyCronRunning, fetchSubagents, fetchTasksAndCron])

  const selectedSubagent = useMemo(
    () => (effectiveSelectedId ? visibleSubagents.find((s) => s.id === effectiveSelectedId) || null : null),
    [effectiveSelectedId, visibleSubagents],
  )

  const handleSubagentUpdated = useCallback((patch: Partial<SubagentRecord> & { id: string }) => {
    setLiveDeltas((prev) => ({ ...prev, [patch.id]: { ...(prev[patch.id] || {}), ...patch } }))
  }, [])

  const handleQuickCancelSubagent = async (e: React.MouseEvent, item: SubagentRecord) => {
    e.stopPropagation()
    if (cancellingIds[item.id]) return
    setCancellingIds((p) => ({ ...p, [item.id]: true }))
    try {
      const res = await getSubagentApi()?.intervene?.({
        parentSessionId: item.parentSessionId ?? undefined,
        subagentId: item.id,
        action: 'cancel',
      })
      let ok = Boolean(res?.ok)
      if (!ok && item.taskId != null && taskApi()) ok = Boolean((await taskApi()!.cancel(item.taskId))?.ok)
      if (ok) {
        handleSubagentUpdated({ id: item.id, status: 'cancelled', currentTool: null })
        showToast(tl(t, 'subagent.cancelled_msg', 'Subagent cancelled.'), { type: 'info' })
      } else showToast(res?.error || tl(t, 'subagent.cancel_failed', 'Unable to cancel subagent.'), { type: 'error' })
    } catch (err) {
      showToast(err instanceof Error ? err.message : tl(t, 'subagent.cancel_failed', 'Unable to cancel subagent.'), { type: 'error' })
    } finally { setCancellingIds((p) => ({ ...p, [item.id]: false })) }
  }

  const handleTaskAction = async (task: TaskInfo, action: 'pause' | 'resume' | 'cancel') => {
    const tApi = taskApi()
    if (!tApi || taskBusyIds[task.id]) return
    setTaskBusyIds((p) => ({ ...p, [task.id]: true }))
    try {
      const res = action === 'pause' ? await tApi.pause(task.id) : action === 'resume' ? await tApi.resume(task.id) : await tApi.cancel(task.id)
      if (res?.ok) {
        const nextStatus: TaskStatus = action === 'pause' ? 'paused' : action === 'resume' ? 'running' : 'cancelled'
        upsertTask({ id: task.id, status: nextStatus })
        showToast(tl(t, `task.toast_${action}`, action === 'pause' ? 'Task paused.' : action === 'resume' ? 'Task resumed.' : 'Task cancelled.'), { type: 'info' })
      } else showToast(tl(t, 'task.action_failed', 'Task action could not be completed.'), { type: 'error' })
    } catch (err) {
      showToast(err instanceof Error ? err.message : tl(t, 'task.action_failed', 'Task action could not be completed.'), { type: 'error' })
    } finally { setTaskBusyIds((p) => ({ ...p, [task.id]: false })) }
  }

  const toggleTaskResult = async (task: TaskInfo) => {
    const cur = expandedTaskResults[task.id]
    if (cur?.open) { setExpandedTaskResults((p) => ({ ...p, [task.id]: { ...cur, open: false } })); return }
    if (cur?.content || task.finalContent) { setExpandedTaskResults((p) => ({ ...p, [task.id]: { open: true, content: cur?.content ?? task.finalContent } })); return }
    const tApi = taskApi()
    if (!tApi?.getResult) return
    setExpandedTaskResults((p) => ({ ...p, [task.id]: { open: true, loading: true } }))
    try {
      const res = await tApi.getResult(task.id)
      setExpandedTaskResults((p) => ({ ...p, [task.id]: { open: true, loading: false, content: res?.finalContent ?? null } }))
    } catch (err) {
      setExpandedTaskResults((p) => ({ ...p, [task.id]: { open: true, loading: false, error: err instanceof Error ? err.message : 'Failed to load result.' } }))
    }
  }

  const handleRunCronNow = async (job: CronTaskItem) => {
    const runNow = window.electronAPI?.cron?.tasks?.runNow
    if (!runNow || cronRunningIds[job.id]) return
    setCronRunningIds((p) => ({ ...p, [job.id]: true }))
    try {
      const res = await runNow(job.id)
      if (res?.ok) { showToast(tl(t, 'cron.triggered', 'Triggered scheduled job: {0}', job.name), { type: 'success' }); void fetchTasksAndCron(true) }
      else showToast(res?.error || tl(t, 'cron.run_failed', 'Failed to trigger cron job.'), { type: 'error' })
    } catch (err) {
      showToast(err instanceof Error ? err.message : tl(t, 'cron.run_failed', 'Failed to trigger cron job.'), { type: 'error' })
    } finally { setCronRunningIds((p) => ({ ...p, [job.id]: false })) }
  }

  const sortedTasks = useMemo(() => {
    const rank = (s: TaskStatus) => (s === 'running' || s === 'paused' || s === 'plan' || s === 'queued' || s === 'pending' ? 0 : 1)
    return [...storeTasks].sort((a, b) => (rank(a.status) - rank(b.status)) || ((b.createdAt || 0) - (a.createdAt || 0)))
  }, [storeTasks])
  const activeTaskCount = useMemo(() => sortedTasks.filter((tk) => tk.status === 'running' || tk.status === 'paused' || tk.status === 'queued' || tk.status === 'pending' || tk.status === 'plan').length + cronJobs.filter((c) => c.running).length, [sortedTasks, cronJobs])

  const detailOpen = Boolean(effectiveSelectedId && activeTab === 'subagents')
  const lastDetailRef = useRef<{ id: string; record: SubagentRecord | null }>({ id: '', record: null })
  useEffect(() => {
    if (detailOpen && effectiveSelectedId) {
      lastDetailRef.current = { id: effectiveSelectedId, record: selectedSubagent || null }
    }
  }, [detailOpen, effectiveSelectedId, selectedSubagent])
  const { mounted: detailMounted, state: detailState } = usePresence(detailOpen, 180, { animateOnMount: true })
  const detailVisible = detailOpen && detailState !== 'exiting'
  const shownDetailId = detailOpen ? effectiveSelectedId : lastDetailRef.current.id
  const shownDetailRecord = detailOpen ? selectedSubagent : lastDetailRef.current.record

  const isRefreshing = activeTab === 'subagents' ? subagentsLoading : (tasksLoading || cronLoading)
  const handleTabKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); setActiveTab((prev) => (prev === 'subagents' ? 'tasks' : 'subagents')) }
  }

  return (
    <div className="relative h-full min-h-0 overflow-hidden bg-[var(--bg-primary)] text-[var(--text-primary)]">
      <div
        className="parallax-base flex flex-col h-full min-h-0 bg-[var(--bg-primary)] text-[var(--text-primary)]"
        data-covered={detailVisible ? 'true' : 'false'}
        aria-hidden={detailVisible}
        inert={detailVisible}
      >
      {/* Top Segmented Switcher */}
      <div className="shrink-0 border-b border-[var(--border)] bg-[var(--bg-secondary)] px-3 py-2 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--bg-primary)] p-0.5 flex-1 min-w-0" role="tablist" aria-label={tl(t, 'subagent.sections_label', 'Agents and tasks')} onKeyDown={handleTabKeyDown}>
            {([
              { id: 'subagents' as const, label: tl(t, 'subagent.tab_subagents', 'Subagents'), icon: Bot, badge: totalRunningSubagents },
              { id: 'tasks' as const, label: tl(t, 'subagent.tab_tasks_cron', 'Tasks & Cron'), icon: ListChecks, badge: activeTaskCount },
            ]).map((tab) => {
              const Icon = tab.icon, sel = activeTab === tab.id
              return (
                <button key={tab.id} type="button" role="tab" aria-selected={sel} onClick={() => setActiveTab(tab.id)}
                  className={`flex-1 inline-flex items-center justify-center gap-1.5 px-2 py-1 rounded-[5px] text-[11px] font-medium active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer ${TRANSITION} ${FOCUS_ACCENT} ${sel ? 'bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]'}`}>
                  <Icon size={12} className="shrink-0" /><span className="truncate">{tab.label}</span>
                  {tab.badge > 0 && <span className={`font-mono text-[10px] px-1 rounded tabular-nums ${sel ? 'bg-[var(--accent-hover)] text-[var(--accent-fg)]' : 'bg-[var(--bg-secondary)] text-[var(--accent)]'}`}>{tab.badge}</span>}
                </button>
              )
            })}
          </div>
          <button type="button" disabled={isRefreshing} onClick={() => (activeTab === 'subagents' ? void fetchSubagents(false) : void fetchTasksAndCron(false))}
            title={tl(t, 'common.refresh', 'Refresh')} aria-label={tl(t, 'common.refresh', 'Refresh')} className={`p-1.5 shrink-0 ${BTN_SURFACE}`}>
            <RefreshCw size={12} className={isRefreshing ? 'animate-spin motion-reduce:animate-none' : ''} />
          </button>
        </div>

        {activeTab === 'subagents' && (
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--bg-primary)] p-0.5" role="group" aria-label={tl(t, 'subagent.scope_label', 'Session filter')}>
              {([
                { id: 'current' as const, label: tl(t, 'subagent.scope_current', 'Current Session') },
                { id: 'all' as const, label: tl(t, 'subagent.scope_all', 'All Sessions') },
              ]).map((opt) => (
                <button key={opt.id} type="button" aria-pressed={filterScope === opt.id} onClick={() => setFilterScope(opt.id)}
                  className={`px-2 py-0.5 rounded-[5px] text-[10.5px] font-medium active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer ${TRANSITION} ${FOCUS_ACCENT} ${filterScope === opt.id ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)] hover:opacity-90' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]'}`}>
                  {opt.label}
                </button>
              ))}
            </div>
            <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">{visibleSubagents.length} {tl(t, 'subagent.total_unit', 'total')}</span>
          </div>
        )}
      </div>

      {/* Main Scrollable Content */}
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 py-3 space-y-4">
        {activeTab === 'subagents' && (
          <>
            {subagentsError && <ErrorBanner message={subagentsError} onRetry={() => void fetchSubagents(false)} />}
            {subagentsLoading && !visibleSubagents.length ? (
              <div className="flex items-center justify-center gap-2 py-10 text-xs text-[var(--text-muted)]">
                <Loader2 size={14} className="animate-spin motion-reduce:animate-none" /><span>{tl(t, 'subagent.loading_list', 'Loading subagents...')}</span>
              </div>
            ) : !visibleSubagents.length ? (
              <div className="rounded-[10px] border border-[var(--border)] bg-[var(--bg-secondary)] p-5 text-center space-y-2">
                <Bot size={18} className="mx-auto text-[var(--text-muted)]" />
                <p className="text-xs font-medium text-[var(--text-primary)]">{tl(t, 'subagent.empty_title', 'No subagents recorded')}</p>
                <p className="text-[11px] text-[var(--text-muted)]">
                  {filterScope === 'current'
                    ? tl(t, 'subagent.empty_current', 'Delegated subagents for this session will appear here in real time.')
                    : tl(t, 'subagent.empty_all', 'Spawned subagents across sessions will appear here for inspection and steering.')}
                </p>
                {filterScope === 'current' && allMergedSubagents.length > 0 && (
                  <button type="button" onClick={() => setFilterScope('all')} className={`px-2.5 py-1 text-[11px] font-medium ${BTN_SURFACE}`}>
                    {tl(t, 'subagent.view_all_sessions', 'View All Sessions ({0})', allMergedSubagents.length)}
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-3.5">
                {([
                  { key: 'active', title: tl(t, 'subagent.group_active', 'Active'), list: activeSubagents },
                  { key: 'completed', title: tl(t, 'subagent.group_completed', 'Completed'), list: completedSubagents },
                ]).filter((g) => g.list.length > 0).map((g) => (
                  <section key={g.key} className="space-y-2">
                    <div className="flex items-center justify-between text-[10.5px] font-medium uppercase tracking-wide text-[var(--text-muted)]">
                      <span>{g.title}</span><span className="font-mono tabular-nums">{g.list.length}</span>
                    </div>
                    {g.list.map((item) => (
                      <SubagentCard key={item.id} item={item} now={now} cancelling={Boolean(cancellingIds[item.id])} onSelect={() => selectSubagent(item.id)} onCancel={(e) => void handleQuickCancelSubagent(e, item)} />
                    ))}
                  </section>
                ))}
              </div>
            )}
          </>
        )}

        {activeTab === 'tasks' && (
          <div className="space-y-4">
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">{tl(t, 'task.title', 'Background Tasks')}</h3>
                <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">{sortedTasks.length}</span>
              </div>
              {tasksError && <ErrorBanner message={tasksError} onRetry={() => void fetchTasksAndCron(false)} />}
              {tasksLoading && !sortedTasks.length ? (
                <div className="flex items-center justify-center gap-2 py-6 text-xs text-[var(--text-muted)]"><Loader2 size={13} className="animate-spin motion-reduce:animate-none" /><span>{tl(t, 'task.loading', 'Loading tasks...')}</span></div>
              ) : !sortedTasks.length ? (
                <div className="rounded-[10px] border border-[var(--border)] bg-[var(--bg-secondary)] p-4 text-center text-xs text-[var(--text-muted)]">{tl(t, 'task.empty', 'No background tasks running or completed yet.')}</div>
              ) : (
                <div className="space-y-2">
                  {sortedTasks.map((task) => {
                    const meta = taskStatusMeta(task.status), busy = Boolean(taskBusyIds[task.id]), resState = expandedTaskResults[task.id]
                    const canPause = task.status === 'running', canResume = task.status === 'paused' || task.status === 'plan'
                    const canCancel = canPause || canResume || task.status === 'queued' || task.status === 'pending'
                    const hasResult = task.status === 'done' || Boolean(task.finalContent)
                    return (
                      <div key={task.id} className="rounded-[10px] border border-[var(--border)] bg-[var(--bg-primary)] p-2.5 space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 space-y-0.5">
                            <div className="text-xs font-medium text-[var(--text-primary)] truncate" title={task.title}>
                              {task.title?.startsWith('Continue: ')
                                ? tl(t, 'task.continue_title', 'Continue: {0}').replace('{0}', task.title.slice('Continue: '.length))
                                : (task.title || tl(t, 'task.untitled', 'Untitled task'))}
                            </div>
                            {task.lastProgress && <div className="text-[10.5px] text-[var(--text-muted)] truncate">{task.lastProgress}</div>}
                          </div>
                          <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-md border shrink-0" style={toneBadgeStyle(meta.tone)}>{meta.label}</span>
                        </div>
                        {task.error && (
                          <div className="rounded-md border px-2 py-1 font-mono text-[10.5px] whitespace-pre-wrap break-words" style={toneBadgeStyle('error')}>
                            {task.error === 'interrupted_by_restart'
                              ? tl(t, 'task.error.interrupted_by_restart', 'Interrupted by restart')
                              : task.error === 'cancelled_by_user_input'
                                ? tl(t, 'task.error.cancelled_by_user_input', 'Cancelled by new user input')
                                : task.error}
                          </div>
                        )}
                        <div className="flex flex-wrap items-center gap-1.5">
                          {canPause && <button type="button" disabled={busy} onClick={() => void handleTaskAction(task, 'pause')} className={`inline-flex items-center gap-1 px-2 py-0.5 text-[10.5px] font-medium ${BTN_SURFACE}`}><Pause size={10} /><span>{tl(t, 'task.pause', 'Pause')}</span></button>}
                          {canResume && <button type="button" disabled={busy} onClick={() => void handleTaskAction(task, 'resume')} className={`inline-flex items-center gap-1 px-2 py-0.5 text-[10.5px] font-medium ${BTN_SURFACE}`}><Play size={10} /><span>{tl(t, 'task.resume', 'Resume')}</span></button>}
                          {canCancel && <button type="button" disabled={busy} onClick={() => void handleTaskAction(task, 'cancel')} style={DANGER_STYLE} className={`inline-flex items-center gap-1 px-2 py-0.5 text-[10.5px] ${BTN_DANGER}`}><XCircle size={10} /><span>{tl(t, 'task.cancel', 'Cancel')}</span></button>}
                          {hasResult && (
                            <button type="button" aria-expanded={Boolean(resState?.open)} onClick={() => void toggleTaskResult(task)} className={`inline-flex items-center gap-1 px-2 py-0.5 text-[10.5px] font-medium ${BTN_SURFACE}`}>
                              {resState?.open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                              <span>{resState?.open ? tl(t, 'task.hide_result', 'Hide Result') : tl(t, 'task.view_result', 'View Result')}</span>
                            </button>
                          )}
                        </div>
                        {resState?.open && (
                          <div className="border-t border-[var(--border)] pt-2">
                            {resState.loading ? <div className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]"><Loader2 size={11} className="animate-spin motion-reduce:animate-none" /><span>{tl(t, 'common.loading', 'Loading...')}</span></div>
                              : resState.error ? <div className="text-[11px]" style={{ color: 'var(--error)' }}>{resState.error}</div>
                              : resState.content ? <div className="max-h-60 overflow-y-auto rounded-md border border-[var(--border)] bg-[var(--bg-secondary)] p-2"><MarkdownPreview content={resState.content} /></div>
                              : <div className="text-[11px] text-[var(--text-muted)]">{tl(t, 'task.no_result', 'No output recorded for this task.')}</div>}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </section>

            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">{tl(t, 'cron.title', 'Scheduled Cron Jobs')}</h3>
                <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">{cronJobs.length}</span>
              </div>
              {cronError && <ErrorBanner message={cronError} onRetry={() => void fetchTasksAndCron(false)} />}
              {cronLoading && !cronJobs.length ? (
                <div className="flex items-center justify-center gap-2 py-6 text-xs text-[var(--text-muted)]"><Loader2 size={13} className="animate-spin motion-reduce:animate-none" /><span>{tl(t, 'cron.loading', 'Loading scheduled jobs...')}</span></div>
              ) : !cronJobs.length ? (
                <div className="rounded-[10px] border border-[var(--border)] bg-[var(--bg-secondary)] p-4 text-center text-xs text-[var(--text-muted)]">{tl(t, 'cron.empty', 'No scheduled cron jobs configured.')}</div>
              ) : (
                <div className="space-y-2">
                  {cronJobs.map((job) => {
                    const busy = Boolean(cronRunningIds[job.id]) || job.running
                    return (
                      <div key={job.id} className="rounded-[10px] border border-[var(--border)] bg-[var(--bg-primary)] p-2.5 flex items-center justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <Clock size={12} className="text-[var(--text-muted)] shrink-0" />
                            <span className="text-xs font-medium text-[var(--text-primary)] truncate" title={job.name}>{job.name}</span>
                            <span className={`${CHIP} text-[var(--text-secondary)] shrink-0`}>{job.type}</span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                            <span>{formatIntervalMs(job.interval_ms)}</span>
                            <span>{job.last_run_at ? `${tl(t, 'cron.last_run', 'Last')}: ${job.last_run_at}` : tl(t, 'cron.never_run', 'Never run')}</span>
                            {!job.enabled && <span>({tl(t, 'cron.disabled', 'Disabled')})</span>}
                          </div>
                        </div>
                        <button type="button" disabled={busy} onClick={() => void handleRunCronNow(job)} className={`inline-flex items-center gap-1 px-2 py-1 text-[10.5px] font-medium shrink-0 ${BTN_SURFACE}`}>
                          {busy ? <Loader2 size={11} className="animate-spin motion-reduce:animate-none" /> : <Play size={10} />}
                          <span>{job.running ? tl(t, 'task.status.running', 'Running') : tl(t, 'cron.run_now', 'Run Now')}</span>
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
      </div>
      {detailMounted && shownDetailId && (
        <div
          className="parallax-detail absolute inset-0 z-10 flex flex-col bg-[var(--bg-primary)] text-[var(--text-primary)]"
          data-open={detailState === 'open' ? 'true' : 'false'}
          inert={detailState === 'exiting'}
        >
          {shownDetailRecord ? (
            <SubagentDetailView
              key={shownDetailId}
              subagent={shownDetailRecord}
              onBack={() => selectSubagent(null)}
              onSubagentUpdated={handleSubagentUpdated}
            />
          ) : (
            <div className="flex flex-col h-full bg-[var(--bg-primary)] text-[var(--text-primary)]">
              <div className="shrink-0 border-b border-[var(--border)] bg-[var(--bg-secondary)] px-3 py-2 flex items-center gap-2">
                <button type="button" onClick={() => selectSubagent(null)} className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium ${BTN_SURFACE}`}>
                  <ArrowLeft size={12} /><span>{tl(t, 'common.back', 'Back')}</span>
                </button>
                <span className="text-xs font-medium text-[var(--text-secondary)] truncate">{shownDetailId}</span>
              </div>
              <div className="p-4 text-center text-xs text-[var(--text-muted)] space-y-2">
                {subagentsLoading
                  ? <div className="inline-flex items-center gap-2"><Loader2 size={13} className="animate-spin motion-reduce:animate-none" /><span>{tl(t, 'subagent.loading_transcript', 'Loading subagent details...')}</span></div>
                  : <p>{tl(t, 'subagent.not_found', 'Subagent record was not found or has already expired.')}</p>}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
