// ─────────────────────────────────────────────────────────────────────────────
// agentsHelpers.ts — Pure state merging, status classification, formatting,
// and structured tool-event normalization for the Subagent Inspector & Tasks UI.
// ─────────────────────────────────────────────────────────────────────────────

export type EndpointKind = 'official_direct' | 'major_aggregator' | 'third_party_relay' | 'local_engine' | string
export type SubagentStatusCategory = 'running' | 'stalled' | 'done' | 'error' | 'cancelled'
export type SubagentStatusTone = 'accent' | 'warning' | 'success' | 'error' | 'muted'
export type SubagentFilterScope = 'current' | 'all'

export interface SwapHistoryEntry {
  from?: string; to?: string; swappedAt?: string; assignedAt?: string; reason?: string
  fromProviderId?: string | number; fromModelId?: string; toProviderId?: string | number; toModelId?: string
  providerId?: string | number; modelId?: string
}

export interface RawStreamEvent {
  seq?: number; id?: string | number; timestamp?: number; elapsedMs?: number; latencyMs?: number
  type?: string; content?: unknown; name?: string; toolName?: string
  args?: unknown; result?: unknown; error?: unknown
}

export interface SubagentRecord {
  id: string
  childSessionId?: number | null; parentSessionId?: number | null; messageId?: number | null; taskId?: number | null
  name: string; role?: string; task: string; status: string
  providerName?: string; providerId?: string | number; endpointKind?: EndpointKind; modelId?: string
  ttftMs?: number | null; latencyMs?: number | null; startedAt?: number | null; createdAt?: string | number | null
  idleSinceLastActivityMs?: number | null; currentTool?: string | null; currentStatus?: string | null
  swapHistory?: SwapHistoryEntry[]; output?: string | null; error?: string | null
  liveThinkingTail?: string; liveOutputTail?: string; streamEvents?: RawStreamEvent[]
  inputTokens?: number | null; outputTokens?: number | null; costUsd?: number | null
}

export interface SubagentStreamDelta {
  subagentId?: string; id?: string; parentSessionId?: number | null; childSessionId?: number | null
  type?: 'thinking' | 'text' | string; delta?: string; content?: string; timestamp?: number
}

export interface SubagentToolDelta {
  subagentId?: string; id?: string; parentSessionId?: number | null; childSessionId?: number | null; timestamp?: number
  tool?: { id?: string | number; name?: string; toolName?: string; args?: unknown; result?: unknown; error?: unknown; latencyMs?: number | null; startedAt?: number | null } | string
}

export interface SubagentProgressDelta extends Partial<SubagentRecord> {
  subagentId?: string; type?: string; text?: string; delta?: string; content?: string
  tool?: { name?: string; toolName?: string } | string
  baseUrlCategory?: EndpointKind; idleSeconds?: number | null; recentThinkingTail?: string; recentTextTail?: string
}

export interface SubagentTranscriptMessage {
  id?: number | string; role: string; content: string; thinking_content?: string | null; created_at?: string | null
}

export interface SubagentTranscriptResponse {
  ok: boolean; messages?: SubagentTranscriptMessage[]; toolCalls?: RawStreamEvent[]
  liveThinkingTail?: string; liveOutputTail?: string; streamEvents?: RawStreamEvent[]; error?: string
}

export interface SubagentInterveneParams {
  subagentId: string; action: 'steer' | 'hot_swap_model' | 'cancel'; parentSessionId?: number | string | null
  message?: string; steeringMessage?: string; providerId?: string | number; modelId?: string | number
  reason?: string; preservePartialDraft?: boolean
}

export interface SubagentInterveneResult {
  ok: boolean; report?: Partial<SubagentRecord> & { subagentId?: string }; error?: string
}

export interface SubagentIpcApi {
  list: (opts?: { parentSessionId?: number | string | null; includeCompleted?: boolean }) => Promise<Array<Record<string, any>>>
  peek: (opts?: { parentSessionId?: number | string | null; subagentIds?: string | string[]; fromSeq?: number; tailCount?: number }) => Promise<{
    ok: boolean; reports?: Array<Partial<SubagentRecord> & { subagentId?: string; elapsedMs?: number }>; error?: string
  }>
  transcript: (opts: { parentSessionId?: number | string | null; subagentId?: string; childSessionId?: number | string }) => Promise<SubagentTranscriptResponse>
  intervene: (params: SubagentInterveneParams) => Promise<SubagentInterveneResult>
  onStream?: (cb: (payload: SubagentStreamDelta) => void) => () => void
  onTool?: (cb: (payload: SubagentToolDelta) => void) => () => void
  onProgress?: (cb: (payload: SubagentProgressDelta) => void) => () => void
}

export interface CronTaskItem {
  id: number; name: string; type: 'code-review' | 'dependency-check' | 'backup' | string
  interval_ms: number; enabled: boolean; config: Record<string, unknown>
  last_run_at: string | null; created_at: string; running: boolean
}

export interface NormalizedToolCard {
  id: string; seq?: number; kind: 'tool' | 'steer' | 'hot_swap' | 'status'
  toolName: string; summary: string; argsPreview: Array<{ key: string; value: string }>; argsFormatted?: string
  status: 'running' | 'done' | 'error' | 'info'; latencyMs?: number | null; elapsedMs?: number | null
  resultText?: string | null; errorText?: string | null; timestamp?: number | null
}

export interface SwapPill {
  index: number; label: string; fromLabel?: string; toLabel?: string; reason?: string; swappedAt?: string
}

const MAX_TAIL_CHARS = 8000
const MAX_STREAM_EVENTS = 300
const IDLE_WARNING_THRESHOLD_MS = 15_000
const PREFERRED_ARG_KEYS = ['path', 'file', 'command', 'pattern', 'query', 'url', 'action', 'target', 'symbol', 'name']

const STATUS_CATEGORY_MAP: Record<string, SubagentStatusCategory> = {
  stalled_suspected: 'stalled', stalled: 'stalled',
  done: 'done', completed: 'done', success: 'done',
  error: 'error', failed: 'error', timeout: 'error',
  cancelled: 'cancelled', canceled: 'cancelled', aborted: 'cancelled',
  running: 'running', swapping_model: 'running', in_progress: 'running', queued: 'running', pending: 'running', '': 'running',
}
const STATUS_LABELS: Record<SubagentStatusCategory, string> = {
  running: 'Running', stalled: 'Stalled', done: 'Completed', error: 'Failed', cancelled: 'Cancelled',
}
const STATUS_TONES: Record<SubagentStatusCategory, SubagentStatusTone> = {
  running: 'accent', stalled: 'warning', done: 'success', error: 'error', cancelled: 'muted',
}
const ENDPOINT_LABELS: Record<string, string> = {
  official_direct: 'Official Direct', major_aggregator: 'Aggregator', third_party_relay: 'Relay', local_engine: 'Local Engine',
}

/** Safe IPC bridge accessor so components degrade cleanly before restart or in tests. */
export function getSubagentApi(): SubagentIpcApi | null {
  if (typeof window === 'undefined') return null
  const api = (window as unknown as { electronAPI?: { subagent?: unknown } }).electronAPI?.subagent
  return api && typeof api === 'object' ? (api as SubagentIpcApi) : null
}

// ─── Status classification & formatting ─────────────────────────────────────

export const classifySubagentStatus = (status?: string | null): SubagentStatusCategory =>
  STATUS_CATEGORY_MAP[String(status || '').trim().toLowerCase()] ?? 'done'

export function isSubagentActive(status?: string | null): boolean {
  const cat = classifySubagentStatus(status)
  return cat === 'running' || cat === 'stalled'
}

export const isSubagentTerminal = (status?: string | null): boolean => !isSubagentActive(status)

export function getSubagentStatusLabel(status?: string | null): string {
  const raw = String(status || '').trim().toLowerCase()
  if (raw === 'swapping_model') return 'Swapping Model'
  if (raw === 'timeout') return 'Timeout'
  return STATUS_LABELS[classifySubagentStatus(status)]
}

export const getSubagentStatusTone = (status?: string | null): SubagentStatusTone =>
  STATUS_TONES[classifySubagentStatus(status)]

export const truncateProviderName = (name?: string | null, maxLen = 15): string =>
  !name ? '' : (name.length > maxLen ? `${name.slice(0, Math.max(1, maxLen - 3))}...` : name)

export const getEndpointKindLabel = (kind?: string | null): string =>
  kind ? (ENDPOINT_LABELS[kind] ?? String(kind)) : ''

export const formatTtftMs = (ms?: number | null): string =>
  ms == null || !Number.isFinite(ms) || ms < 0 ? 'pending' : (ms >= 1000 ? `${(Math.round(ms / 100) / 10).toFixed(1)}s` : `${Math.round(ms)}ms`)

export function formatElapsedMs(latencyMs?: number | null, startedAt?: number | null, isActive = false, now = Date.now()): string {
  const ms = latencyMs != null && Number.isFinite(latencyMs) && latencyMs >= 0
    ? latencyMs
    : (startedAt != null && Number.isFinite(startedAt) && isActive ? Math.max(0, now - startedAt) : null)
  if (ms == null || ms <= 0) return '0s'
  if (ms < 1000) return `${Math.round(ms)}ms`
  const totalSec = ms / 1000
  if (totalSec < 60) return `${totalSec.toFixed(1)}s`
  const mins = Math.floor(totalSec / 60), secs = Math.floor(totalSec % 60)
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`
  const hrs = Math.floor(mins / 60), remMins = mins % 60
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`
}

export function formatIdleMs(ms?: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms < 1000) return '0s'
  const totalSec = Math.floor(ms / 1000)
  if (totalSec < 60) return `${totalSec}s`
  const mins = Math.floor(totalSec / 60), secs = totalSec % 60
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`
}

export const isIdleWarning = (ms?: number | null, isActive = true): boolean =>
  Boolean(isActive && ms != null && Number.isFinite(ms) && ms >= IDLE_WARNING_THRESHOLD_MS)

export function formatCompactCount(n?: number | null): string {
  if (n == null || !Number.isFinite(n) || n < 0) return '0'
  if (n < 1000) return String(Math.round(n))
  if (n < 1_000_000) { const k = n / 1000; return k >= 100 ? `${Math.round(k)}k` : `${k.toFixed(1).replace(/\.0$/, '')}k` }
  return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`
}

export function formatTokenSummary(inputTokens?: number | null, outputTokens?: number | null): string {
  const hasIn = inputTokens != null && Number.isFinite(inputTokens) && inputTokens > 0
  const hasOut = outputTokens != null && Number.isFinite(outputTokens) && outputTokens > 0
  if (!hasIn && !hasOut) return ''
  return hasIn && hasOut ? `${formatCompactCount(inputTokens)} in / ${formatCompactCount(outputTokens)} out` : `${formatCompactCount((inputTokens || 0) + (outputTokens || 0))} tok`
}

export function formatCostUsd(costUsd?: number | null): string {
  if (costUsd == null || !Number.isFinite(costUsd) || costUsd <= 0) return ''
  if (costUsd < 0.0001) return '<$0.0001'
  return costUsd < 0.01 ? `$${costUsd.toFixed(4)}` : (costUsd < 1 ? `$${costUsd.toFixed(3)}` : `$${costUsd.toFixed(2)}`)
}

export function formatIntervalMs(ms?: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return 'Manual'
  const sec = Math.round(ms / 1000)
  if (sec < 60) return `Every ${sec}s`
  const mins = Math.round(sec / 60)
  if (mins < 60) return `Every ${mins}m`
  const hrs = Math.round(mins / 60)
  return hrs < 24 ? `Every ${hrs}h` : `Every ${Math.round(hrs / 24)}d`
}

export function formatSwapPills(history?: SwapHistoryEntry[]): SwapPill[] {
  if (!Array.isArray(history) || history.length === 0) return []
  return history
    .filter((h, idx) => Boolean(h.from) || (Boolean(h.reason) && h.reason !== 'initial_spawn') || idx > 0)
    .map((h, i) => {
      const prev = history[history.indexOf(h) - 1]
      return {
        index: i + 1, label: `Swap ${i + 1}`, reason: h.reason, swappedAt: h.swappedAt || h.assignedAt,
        fromLabel: h.from || (h.fromModelId ? String(h.fromModelId) : undefined) || (prev?.modelId ? String(prev.modelId) : undefined),
        toLabel: h.to || (h.toModelId ? String(h.toModelId) : undefined) || (h.modelId ? String(h.modelId) : undefined),
      }
    })
}

// ─── Pure Merging Logic ─────────────────────────────────────────────────────

const pick = <T,>(inc: T | undefined | null, base: T | undefined | null): T | undefined =>
  inc !== undefined && inc !== null ? inc : (base !== undefined && base !== null ? base : undefined)

const nonEmpty = (inc?: string | null, base?: string | null): string | undefined =>
  typeof inc === 'string' && inc.trim().length > 0 ? inc : (typeof base === 'string' && base.trim().length > 0 ? base : undefined)

export function mergeStreamEventLists(a?: RawStreamEvent[], b?: RawStreamEvent[]): RawStreamEvent[] | undefined {
  if (!a?.length && !b?.length) return undefined
  const out: RawStreamEvent[] = []
  const seenSeq = new Set<number>()
  const seenKeys = new Set<string>()
  for (const list of [a || [], b || []]) {
    for (const evt of list) {
      if (!evt || typeof evt !== 'object') continue
      if (typeof evt.seq === 'number') {
        if (seenSeq.has(evt.seq)) continue
        seenSeq.add(evt.seq)
      } else {
        const key = `${evt.type || ''}|${evt.name || evt.toolName || ''}|${evt.timestamp || ''}|${typeof evt.content === 'string' ? evt.content.slice(0, 60) : ''}`
        if (seenKeys.has(key)) continue
        seenKeys.add(key)
      }
      out.push(evt)
    }
  }
  out.sort((x, y) => (typeof x.seq === 'number' && typeof y.seq === 'number' ? x.seq - y.seq : (x.timestamp || 0) - (y.timestamp || 0)))
  return out.length > MAX_STREAM_EVENTS ? out.slice(-MAX_STREAM_EVENTS) : out
}

export function mergeLiveStreamEvents(
  snapshotEvents?: RawStreamEvent[] | null,
  deltaEvents?: RawStreamEvent[] | null,
  lastSnapshotAt = 0,
): RawStreamEvent[] {
  const snap = Array.isArray(snapshotEvents) ? snapshotEvents : []
  const deltas = Array.isArray(deltaEvents) ? deltaEvents : []
  if (!deltas.length) return snap
  if (!snap.length) return deltas
  const cutoff = lastSnapshotAt > 0 ? lastSnapshotAt - 100 : 0
  const fresh = deltas.filter((e) => typeof e.seq === 'number' || (cutoff > 0 ? (e.timestamp || 0) > cutoff : false))
  return mergeStreamEventLists(snap, fresh) || snap
}

export function mergeTailText(base?: string, incoming?: string): string | undefined {
  if (!base) return incoming
  if (!incoming) return base
  if (incoming.length >= base.length) return incoming.slice(-MAX_TAIL_CHARS)
  return base.endsWith(incoming) ? base : incoming.slice(-MAX_TAIL_CHARS)
}

function normalizeIncomingRecord(raw: Record<string, any>, fallbackParentSessionId?: number | null): SubagentRecord {
  const id = String(raw.id || raw.subagentId || (raw.childSessionId != null ? `session_${raw.childSessionId}` : ''))
  const idleMs = raw.idleSinceLastActivityMs != null ? Number(raw.idleSinceLastActivityMs) : (raw.idleSeconds != null ? Number(raw.idleSeconds) * 1000 : null)
  return {
    id,
    childSessionId: raw.childSessionId ?? null, parentSessionId: raw.parentSessionId ?? fallbackParentSessionId ?? null,
    messageId: raw.messageId ?? null, taskId: raw.taskId ?? null,
    name: String(raw.name || raw.role || id || 'Subagent'), role: raw.role || undefined,
    task: String(raw.task || raw.taskPrompt || ''), status: String(raw.status || 'running'),
    providerName: raw.providerName || undefined, providerId: raw.providerId,
    endpointKind: raw.endpointKind || raw.baseUrlCategory || undefined, modelId: raw.modelId || undefined,
    ttftMs: raw.ttftMs ?? null, latencyMs: raw.latencyMs ?? raw.elapsedMs ?? null,
    startedAt: raw.startedAt ?? null, createdAt: raw.createdAt ?? null, idleSinceLastActivityMs: idleMs,
    currentTool: raw.currentTool ?? null, currentStatus: raw.currentStatus ?? null,
    swapHistory: Array.isArray(raw.swapHistory) ? raw.swapHistory : undefined,
    output: raw.output ?? raw.finalOutput ?? null, error: raw.error ?? null,
    liveThinkingTail: nonEmpty(raw.liveThinkingTail, raw.recentThinkingTail ?? raw.thinking),
    liveOutputTail: nonEmpty(raw.liveOutputTail, raw.recentTextTail),
    streamEvents: Array.isArray(raw.streamEvents) ? raw.streamEvents : (Array.isArray(raw.events) ? raw.events : undefined),
    inputTokens: raw.inputTokens ?? null, outputTokens: raw.outputTokens ?? null, costUsd: raw.costUsd ?? null,
  }
}

export function mergeSubagentRecord(
  base: SubagentRecord,
  incoming: Partial<SubagentRecord>,
  opts: { allowStatusRegression?: boolean } = {},
): SubagentRecord {
  const incStatus = incoming.status
  const useIncStatus = Boolean(incStatus) && (
    opts.allowStatusRegression || !isSubagentTerminal(base.status) || isSubagentTerminal(incStatus) || String(incStatus).toLowerCase() === 'swapping_model'
  )
  const nextStatus = useIncStatus && incStatus ? incStatus : base.status
  const nextTerminal = isSubagentTerminal(nextStatus)
  const baseSwaps = base.swapHistory || []
  const incSwaps = incoming.swapHistory || []
  return {
    id: base.id || incoming.id || '',
    childSessionId: pick(incoming.childSessionId, base.childSessionId) ?? null,
    parentSessionId: pick(incoming.parentSessionId, base.parentSessionId) ?? null,
    messageId: pick(incoming.messageId, base.messageId) ?? null,
    taskId: pick(incoming.taskId, base.taskId) ?? null,
    name: nonEmpty(incoming.name, base.name) || base.id || 'Subagent',
    role: nonEmpty(incoming.role, base.role), task: nonEmpty(incoming.task, base.task) || '', status: nextStatus,
    providerName: nonEmpty(incoming.providerName, base.providerName), providerId: pick(incoming.providerId, base.providerId),
    endpointKind: nonEmpty(incoming.endpointKind, base.endpointKind), modelId: nonEmpty(incoming.modelId, base.modelId),
    ttftMs: pick(incoming.ttftMs, base.ttftMs) ?? null, latencyMs: pick(incoming.latencyMs, base.latencyMs) ?? null,
    startedAt: pick(incoming.startedAt, base.startedAt) ?? null, createdAt: pick(incoming.createdAt, base.createdAt) ?? null,
    idleSinceLastActivityMs: nextTerminal
      ? (base.idleSinceLastActivityMs ?? incoming.idleSinceLastActivityMs ?? null)
      : (pick(incoming.idleSinceLastActivityMs, base.idleSinceLastActivityMs) ?? null),
    currentTool: nextTerminal ? null : (incoming.currentTool !== undefined ? incoming.currentTool : (base.currentTool ?? null)),
    currentStatus: nextTerminal ? (incoming.currentStatus ?? base.currentStatus ?? null) : (nonEmpty(incoming.currentStatus, base.currentStatus) ?? null),
    swapHistory: incSwaps.length >= baseSwaps.length ? (incSwaps.length ? incSwaps : undefined) : baseSwaps,
    output: nonEmpty(incoming.output, base.output) ?? null,
    error: incoming.error !== undefined ? incoming.error : (base.error ?? null),
    liveThinkingTail: mergeTailText(base.liveThinkingTail, incoming.liveThinkingTail),
    liveOutputTail: mergeTailText(base.liveOutputTail, incoming.liveOutputTail),
    streamEvents: mergeStreamEventLists(base.streamEvents, incoming.streamEvents),
    inputTokens: pick(incoming.inputTokens, base.inputTokens) ?? null,
    outputTokens: pick(incoming.outputTokens, base.outputTokens) ?? null,
    costUsd: pick(incoming.costUsd, base.costUsd) ?? null,
  }
}

export function flattenStoreSubagents(storeByMessage: Record<number, any[]> | undefined | null, parentSessionId?: number | null): SubagentRecord[] {
  if (!storeByMessage || typeof storeByMessage !== 'object') return []
  const byId = new Map<string, SubagentRecord>()
  for (const [msgKey, list] of Object.entries(storeByMessage)) {
    if (!Array.isArray(list)) continue
    const messageId = Number(msgKey)
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue
      const rec = normalizeIncomingRecord({ ...raw, messageId: Number.isFinite(messageId) ? messageId : null }, parentSessionId)
      if (!rec.id) continue
      const prev = byId.get(rec.id)
      byId.set(rec.id, prev ? mergeSubagentRecord(prev, rec) : rec)
    }
  }
  return Array.from(byId.values())
}

function sortTimestamp(rec: SubagentRecord): number {
  if (typeof rec.startedAt === 'number' && Number.isFinite(rec.startedAt)) return rec.startedAt
  if (typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt)) return rec.createdAt
  if (typeof rec.createdAt === 'string') { const p = Date.parse(rec.createdAt); if (Number.isFinite(p)) return p }
  return 0
}

export function toneBadgeStyle(tone: SubagentStatusTone): { borderColor: string; backgroundColor: string; color: string } {
  if (tone === 'muted') return { borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)', color: 'var(--text-muted)' }
  const token = `var(--${tone})`
  return { borderColor: `color-mix(in srgb, ${token} 38%, var(--border))`, backgroundColor: `color-mix(in srgb, ${token} 10%, transparent)`, color: token }
}

export function tl(tFn: (key: string, ...args: (string | number)[]) => string, key: string, fallback: string, ...args: (string | number)[]): string {
  const translated = tFn(key, ...args)
  if (translated && translated !== key) return translated
  return args.length ? fallback.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? '')) : fallback
}

export function mergeSubagentSources(params: {
  ipcItems?: Array<Record<string, any>> | null; storeByMessage?: Record<number, any[]> | null
  liveDeltas?: Record<string, Partial<SubagentRecord>> | null; activeSessionId?: number | null; filterScope?: SubagentFilterScope
}): SubagentRecord[] {
  const { ipcItems = [], storeByMessage = {}, liveDeltas = {}, activeSessionId = null, filterScope = 'all' } = params
  const byId = new Map<string, SubagentRecord>()
  const idByChildSession = new Map<number, string>()
  const resolveKey = (id: string, childSessionId?: number | null) =>
    !byId.has(id) && childSessionId != null && idByChildSession.has(childSessionId) ? idByChildSession.get(childSessionId)! : id

  const upsert = (rec: SubagentRecord) => {
    if (!rec.id) return
    const existing = byId.get(resolveKey(rec.id, rec.childSessionId))
    const merged = existing ? mergeSubagentRecord(existing, { ...rec, id: existing.id }, { allowStatusRegression: false }) : rec
    byId.set(merged.id, merged)
    if (merged.childSessionId != null) idByChildSession.set(merged.childSessionId, merged.id)
  }

  if (filterScope === 'current' && activeSessionId == null) return []

  for (const raw of ipcItems || []) if (raw && typeof raw === 'object') upsert(normalizeIncomingRecord(raw))
  for (const rec of flattenStoreSubagents(storeByMessage, activeSessionId)) upsert(rec)
  for (const [id, patch] of Object.entries(liveDeltas || {})) {
    if (!id || !patch) continue
    const existing = byId.get(resolveKey(id, patch.childSessionId))
    if (existing) {
      const merged = mergeSubagentRecord(existing, { ...patch, id: existing.id }, { allowStatusRegression: false })
      byId.set(merged.id, merged)
      if (merged.childSessionId != null) idByChildSession.set(merged.childSessionId, merged.id)
    } else if (filterScope === 'all' || (patch.parentSessionId != null && Number(patch.parentSessionId) === Number(activeSessionId))) {
      // Never stamp activeSessionId onto unknown live deltas lacking parentSessionId.
      upsert(normalizeIncomingRecord({ id, ...patch }, null))
    }
  }

  let items = Array.from(byId.values())
  if (filterScope === 'current' && activeSessionId != null) {
    items = items.filter((item) => item.parentSessionId != null && Number(item.parentSessionId) === Number(activeSessionId))
  }
  return items.sort((a, b) => ((isSubagentActive(a.status) ? 0 : 1) - (isSubagentActive(b.status) ? 0 : 1)) || (sortTimestamp(b) - sortTimestamp(a)))
}

export function groupSubagents(items: SubagentRecord[]): { active: SubagentRecord[]; completed: SubagentRecord[] } {
  const active: SubagentRecord[] = [], completed: SubagentRecord[] = []
  for (const item of items) (isSubagentActive(item.status) ? active : completed).push(item)
  return { active, completed }
}

// ─── Real-time delta reducers ───────────────────────────────────────────────

const sessionPatch = (p: { parentSessionId?: number | null; childSessionId?: number | null }) => ({
  ...(p.parentSessionId != null ? { parentSessionId: p.parentSessionId } : {}),
  ...(p.childSessionId != null ? { childSessionId: p.childSessionId } : {}),
})

export function applySubagentStreamDelta(prev: Record<string, Partial<SubagentRecord>>, payload: SubagentStreamDelta): Record<string, Partial<SubagentRecord>> {
  const id = payload?.subagentId || payload?.id
  const delta = payload?.delta ?? payload?.content ?? ''
  if (!id || !delta) return prev
  const cur = prev[id] || { id }
  const isThinking = payload.type === 'thinking' || payload.type === 'thinking_delta'
  const nextStatus = cur.status && classifySubagentStatus(cur.status) === 'stalled' ? 'running' : cur.status
  return {
    ...prev,
    [id]: {
      ...cur, id, ...sessionPatch(payload), ...(nextStatus ? { status: nextStatus } : {}), idleSinceLastActivityMs: 0,
      liveThinkingTail: isThinking ? `${cur.liveThinkingTail || ''}${delta}`.slice(-MAX_TAIL_CHARS) : cur.liveThinkingTail,
      liveOutputTail: !isThinking ? `${cur.liveOutputTail || ''}${delta}`.slice(-MAX_TAIL_CHARS) : cur.liveOutputTail,
    },
  }
}

export function applySubagentToolDelta(prev: Record<string, Partial<SubagentRecord>>, payload: SubagentToolDelta): Record<string, Partial<SubagentRecord>> {
  const id = payload?.subagentId || payload?.id
  if (!id || !payload.tool) return prev
  const cur = prev[id] || { id }
  const toolObj = typeof payload.tool === 'string' ? { name: payload.tool } : payload.tool
  const toolName = toolObj.name || toolObj.toolName || 'tool'
  const isFinished = toolObj.result !== undefined || toolObj.error !== undefined
  const evt: RawStreamEvent = {
    id: toolObj.id ?? `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: payload.timestamp || Date.now(),
    type: isFinished ? (toolObj.error ? 'tool_error' : 'tool_result') : 'tool_call_start',
    name: toolName, args: toolObj.args, result: toolObj.result, error: toolObj.error,
    latencyMs: toolObj.latencyMs ?? undefined, content: toolObj,
  }
  return { ...prev, [id]: { ...cur, id, ...sessionPatch(payload), idleSinceLastActivityMs: 0, currentTool: isFinished ? null : toolName, streamEvents: [...(cur.streamEvents || []), evt].slice(-MAX_STREAM_EVENTS) } }
}

const PROGRESS_TRUTHY_KEYS = ['status', 'name', 'role', 'task', 'providerName', 'modelId', 'output'] as const
const PROGRESS_DEFINED_KEYS = ['childSessionId', 'parentSessionId', 'providerId', 'ttftMs', 'latencyMs', 'startedAt', 'inputTokens', 'outputTokens', 'costUsd'] as const

export function applySubagentProgressDelta(prev: Record<string, Partial<SubagentRecord>>, payload: SubagentProgressDelta): Record<string, Partial<SubagentRecord>> {
  const id = payload?.subagentId || payload?.id
  if (!id) return prev
  const t = String(payload.type || '').toLowerCase()
  if ((t === 'thinking' || t === 'thinking_delta' || t === 'text' || t === 'text_delta') && (payload.delta ?? payload.content)) {
    return applySubagentStreamDelta(prev, { subagentId: id, ...sessionPatch(payload), type: t, delta: payload.delta ?? payload.content })
  }
  const cur = prev[id] || { id }
  const next: Partial<SubagentRecord> = { ...cur, id }
  for (const k of PROGRESS_TRUTHY_KEYS) if (payload[k]) (next as Record<string, unknown>)[k] = payload[k]
  for (const k of PROGRESS_DEFINED_KEYS) if (payload[k] != null) (next as Record<string, unknown>)[k] = payload[k]
  const toolName = typeof payload.tool === 'string' ? payload.tool : (payload.tool?.name || payload.tool?.toolName)
  const idleMs = payload.idleSinceLastActivityMs != null ? Number(payload.idleSinceLastActivityMs) : (payload.idleSeconds != null ? Number(payload.idleSeconds) * 1000 : undefined)
  const ep = payload.endpointKind ?? payload.baseUrlCategory
  if (ep) next.endpointKind = ep
  if (idleMs !== undefined) next.idleSinceLastActivityMs = idleMs
  if (payload.currentTool !== undefined) next.currentTool = payload.currentTool
  else if (toolName !== undefined) next.currentTool = toolName
  const statusText = payload.currentStatus ?? payload.text
  if (statusText) next.currentStatus = statusText
  if (payload.error !== undefined) next.error = payload.error
  if (Array.isArray(payload.swapHistory) && payload.swapHistory.length >= (cur.swapHistory?.length || 0)) next.swapHistory = payload.swapHistory
  const thTail = payload.liveThinkingTail ?? payload.recentThinkingTail
  if (thTail) next.liveThinkingTail = mergeTailText(cur.liveThinkingTail, thTail)
  const outTail = payload.liveOutputTail ?? payload.recentTextTail
  if (outTail) next.liveOutputTail = mergeTailText(cur.liveOutputTail, outTail)
  if (Array.isArray(payload.streamEvents)) next.streamEvents = mergeStreamEventLists(cur.streamEvents, payload.streamEvents)
  return { ...prev, [id]: next }
}

// ─── Structured Tool-Event Normalizer ───────────────────────────────────────

function tryParseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const t = value.trim()
  if (!t || (t[0] !== '{' && t[0] !== '[')) return value
  try { return JSON.parse(t) } catch { return value }
}

const extractTruncatedToolName = (raw: unknown): string | undefined =>
  typeof raw === 'string' ? raw.match(/"(?:toolName|name)"\s*:\s*"([^"]{1,80})"/)?.[1] : undefined

function previewStr(val: unknown, maxLen = 80): string {
  if (val === null) return 'null'
  if (val === undefined) return ''
  if (typeof val === 'string') { const flat = val.replace(/\s+/g, ' ').trim(); return flat.length > maxLen ? `${flat.slice(0, maxLen - 3)}...` : flat }
  if (typeof val === 'number' || typeof val === 'boolean') return String(val)
  try { const s = JSON.stringify(val); return s.length > maxLen ? `${s.slice(0, maxLen - 3)}...` : s } catch { return String(val) }
}

function extractArgs(args: unknown): { preview: Array<{ key: string; value: string }>; formatted?: string } {
  const parsed = tryParseJson(args)
  if (parsed == null || parsed === '') return { preview: [] }
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    const str = previewStr(parsed, 120)
    return { preview: str ? [{ key: 'input', value: str }] : [], formatted: typeof parsed === 'string' ? parsed : JSON.stringify(parsed, null, 2) }
  }
  const obj = parsed as Record<string, unknown>
  const keys = Object.keys(obj).sort((a, b) => {
    const ai = PREFERRED_ARG_KEYS.indexOf(a), bi = PREFERRED_ARG_KEYS.indexOf(b)
    return ai >= 0 && bi >= 0 ? ai - bi : ai >= 0 ? -1 : bi >= 0 ? 1 : a.localeCompare(b)
  })
  const preview = keys.slice(0, 6).map((key) => ({ key, value: previewStr(obj[key], 100) })).filter((p) => p.value.length > 0)
  let formatted: string | undefined
  try { formatted = JSON.stringify(obj, null, 2) } catch { formatted = String(obj) }
  return { preview, formatted }
}

function extractResultText(result: unknown): string | null {
  if (result == null) return null
  if (typeof result === 'string') return result
  if (Array.isArray(result)) {
    const texts = result.map((p) => (p && typeof p === 'object' && typeof (p as any).text === 'string' ? (p as any).text : null)).filter(Boolean) as string[]
    if (texts.length > 0) return texts.join('\n')
  }
  try { return JSON.stringify(result, null, 2) } catch { return String(result) }
}

const toolSummary = (name: string, preview: Array<{ key: string; value: string }>, fallback?: string): string =>
  preview.length > 0 ? preview[0].value : (fallback && fallback.trim() ? previewStr(fallback, 90) : name)

function coalesceRunningToolCard(
  list: NormalizedToolCard[],
  toolName: string,
  upd: { preview: Array<{ key: string; value: string }>; formatted?: string; status: NormalizedToolCard['status']; latencyMs: number | null; resultText: string | null; errorText: string | null },
): boolean {
  for (let j = list.length - 1; j >= 0; j--) {
    const prev = list[j]
    if (prev.kind === 'tool' && prev.toolName === toolName && prev.status === 'running') {
      list[j] = {
        ...prev,
        argsPreview: upd.preview.length > 0 ? upd.preview : prev.argsPreview,
        argsFormatted: upd.formatted || prev.argsFormatted,
        summary: upd.preview.length > 0 ? toolSummary(toolName, upd.preview) : prev.summary,
        status: upd.status, latencyMs: upd.latencyMs ?? prev.latencyMs,
        resultText: upd.resultText ?? prev.resultText, errorText: upd.errorText ?? prev.errorText,
      }
      return true
    }
  }
  return false
}

export function normalizeToolEvents(opts: {
  toolCalls?: RawStreamEvent[] | null
  streamEvents?: RawStreamEvent[] | null
  currentTool?: string | null
}): NormalizedToolCard[] {
  const { toolCalls = [], streamEvents = [], currentTool = null } = opts
  const cards: NormalizedToolCard[] = []

  for (let i = 0; i < (toolCalls || []).length; i++) {
    const tc = toolCalls![i]
    if (!tc || typeof tc !== 'object') continue
    const type = String(tc.type || '').toLowerCase()
    const isResult = type === 'tool_result' || type === 'tool_end' || type === 'tool_error'
    const toolName = String(tc.name || tc.toolName || 'tool')
    const { preview, formatted } = extractArgs(tc.args)
    const resultText = extractResultText(tc.result)
    const errorText = tc.error != null && String(tc.error).trim() ? String(tc.error) : null
    const status: NormalizedToolCard['status'] = errorText || type === 'tool_error' ? 'error' : resultText != null || isResult ? 'done' : 'running'
    if (isResult && coalesceRunningToolCard(cards, toolName, { preview, formatted, status, latencyMs: tc.latencyMs ?? null, resultText, errorText })) continue
    cards.push({ id: String(tc.id ?? `tc_${tc.seq ?? i}`), seq: tc.seq, kind: 'tool', toolName, summary: toolSummary(toolName, preview), argsPreview: preview, argsFormatted: formatted, status, latencyMs: tc.latencyMs ?? null, resultText, errorText, timestamp: tc.timestamp ?? null })
  }
  const persistedCounts = new Map<string, number>()
  for (const c of cards) {
    const sig = `${c.toolName}|${c.summary}|${c.status}`
    persistedCounts.set(sig, (persistedCounts.get(sig) || 0) + 1)
  }
  const liveCards: NormalizedToolCard[] = []
  for (let i = 0; i < (streamEvents || []).length; i++) {
    const evt = streamEvents![i]
    if (!evt || typeof evt !== 'object') continue
    const type = String(evt.type || '').toLowerCase()
    if (type === 'thinking' || type === 'thinking_delta' || type === 'text' || type === 'text_delta') continue
    if (type === 'parent_steer' || type === 'model_hot_swap') {
      const msg = typeof evt.content === 'string' ? evt.content : previewStr(evt.content, 300)
      liveCards.push({ id: `${type}_${evt.seq ?? i}`, seq: evt.seq, kind: type === 'parent_steer' ? 'steer' : 'hot_swap', toolName: type === 'parent_steer' ? 'Steering Instruction' : 'Model Hot-Swap', summary: previewStr(msg, 100), argsPreview: [], status: 'info', elapsedMs: evt.elapsedMs ?? null, resultText: msg, timestamp: evt.timestamp ?? null })
      continue
    }
    const parsed = tryParseJson(evt.content)
    const payload = (parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}) as Record<string, any>
    const toolName = String(evt.name || evt.toolName || payload.name || payload.toolName || extractTruncatedToolName(parsed) || (typeof parsed === 'string' && type.includes('start') ? parsed : '') || evt.type || 'tool')
    const { preview, formatted } = extractArgs(evt.args !== undefined ? evt.args : (payload.args ?? payload.arguments ?? payload.input))
    const resultText = extractResultText(evt.result !== undefined ? evt.result : (payload.result ?? payload.output))
    const rawErr = evt.error !== undefined ? evt.error : payload.error
    const errorText = rawErr != null && String(rawErr).trim() ? String(rawErr) : null
    const isStart = type === 'tool_call_start' || type === 'tool_start' || type === 'tool_call'
    const isResult = type === 'tool_result' || type === 'tool_end' || type === 'tool_error'
    const latencyMs = evt.latencyMs ?? payload.latencyMs ?? null
    const fallbackText = typeof parsed === 'string' && parsed !== toolName ? parsed : undefined
    const status: NormalizedToolCard['status'] = errorText || type === 'tool_error' ? 'error' : isStart && resultText == null ? 'running' : isResult || resultText != null ? 'done' : 'info'

    if (isResult && coalesceRunningToolCard(liveCards, toolName, { preview, formatted, status, latencyMs, resultText: resultText ?? fallbackText ?? null, errorText })) continue
    liveCards.push({
      id: String(evt.id ?? `evt_${evt.seq ?? i}`), seq: evt.seq, kind: isStart || isResult ? 'tool' : 'status',
      toolName, summary: toolSummary(toolName, preview, fallbackText), argsPreview: preview, argsFormatted: formatted,
      status, latencyMs, elapsedMs: evt.elapsedMs ?? null,
      resultText: resultText ?? (fallbackText && status !== 'running' ? fallbackText : null), errorText, timestamp: evt.timestamp ?? null,
    })
  }

  for (const lc of liveCards) {
    const sig = `${lc.toolName}|${lc.summary}|${lc.status}`
    const rem = persistedCounts.get(sig) || 0
    if (rem > 0) { persistedCounts.set(sig, rem - 1); continue }
    cards.push(lc)
  }
  if (cards.length > 1) {
    if (cards.every((c) => typeof c.timestamp === 'number' && Number.isFinite(c.timestamp))) cards.sort((a, b) => (a.timestamp as number) - (b.timestamp as number))
    else if (cards.every((c) => typeof c.seq === 'number' && Number.isFinite(c.seq))) cards.sort((a, b) => (a.seq as number) - (b.seq as number))
  }
  if (currentTool && !cards.some((c) => c.kind === 'tool' && c.toolName === currentTool && c.status === 'running')) {
    cards.push({ id: `active_${currentTool}`, kind: 'tool', toolName: currentTool, summary: 'Executing...', argsPreview: [], status: 'running' })
  }
  return cards
}
