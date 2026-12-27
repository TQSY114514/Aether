// ─────────────────────────────────────────────────────────────────────────────
// app/src/utils/composerHistory.ts
//
// Pure, dependency-free daily-interaction & telemetry utilities:
//   1. Per-session + global prompt history (localStorage, capped at 50) and
//      cursor-aware ↑/↓ history navigation state machine.
//   2. Per-session reading scroll position memory (in-memory + sessionStorage,
//      capped at 60 sessions) with distanceFromBottom restore math.
//   3. Text-only queued message persistence in localStorage (gracefully
//      skipping bulky binary attachments).
//   4. Telemetry helpers: Prompt Cache Hit Rate, tok/s formatting, and
//      Context Category Breakdown (User, Assistant, Tool Results, System).
// ─────────────────────────────────────────────────────────────────────────────

import type { QueuedMessageItem, QueuedSnippet } from '@/store/types'
import { estimateTextTokens } from './tokenEstimate'

// ─── Storage Resolution ─────────────────────────────────────────────────────

function resolveLocalStorage(custom?: Storage | null): Storage | null {
  if (custom !== undefined) return custom
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

function resolveSessionStorage(custom?: Storage | null): Storage | null {
  if (custom !== undefined) return custom
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null
  } catch {
    return null
  }
}

// ─── 1. Composer Prompt History ─────────────────────────────────────────────

export const PROMPT_HISTORY_MAX = 50
export const PROMPT_HISTORY_MAX_SESSIONS = 60
export const PROMPT_HISTORY_GLOBAL_KEY = 'aether:prompt-history:v1:global'
export const PROMPT_HISTORY_SESSION_INDEX_KEY = 'aether:prompt-history:v1:sessions'
export const PROMPT_HISTORY_SESSION_PREFIX = 'aether:prompt-history:v1:session:'

const MAX_SINGLE_PROMPT_CHARS = 16_000

export interface PromptHistoryNavState {
  /** -1 when editing live draft; 0 = newest sent prompt, N-1 = oldest */
  index: number
  /** Unsent draft text captured before entering history navigation */
  savedDraft: string
}

export function createPromptHistoryNavState(): PromptHistoryNavState {
  return { index: -1, savedDraft: '' }
}

function sessionHistoryKey(sessionId: number): string {
  return `${PROMPT_HISTORY_SESSION_PREFIX}${sessionId}`
}

function readStringArray(storage: Storage | null, key: string): string[] {
  if (!storage) return []
  try {
    const raw = storage.getItem(key)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
  } catch {
    return []
  }
}

function writeStringArray(storage: Storage | null, key: string, list: string[]): void {
  if (!storage) return
  try {
    if (list.length === 0) {
      storage.removeItem(key)
    } else {
      storage.setItem(key, JSON.stringify(list))
    }
  } catch {
    // Ignore storage quota / security errors gracefully.
  }
}

/**
 * Push a prompt to the head (newest-first), deduplicating exact prior matches
 * and capping to `maxEntries`.
 */
export function pushPromptToList(
  existing: string[],
  prompt: string,
  maxEntries = PROMPT_HISTORY_MAX
): string[] {
  const trimmed = (prompt || '').trim()
  if (!trimmed) return existing.slice(0, maxEntries)
  const bounded = trimmed.length > MAX_SINGLE_PROMPT_CHARS
    ? trimmed.slice(0, MAX_SINGLE_PROMPT_CHARS)
    : trimmed
  const deduped = existing.filter((entry) => entry !== bounded)
  return [bounded, ...deduped].slice(0, Math.max(1, maxEntries))
}

function touchSessionHistoryIndex(storage: Storage, sessionId: number): void {
  const idStr = String(sessionId)
  const current = readStringArray(storage, PROMPT_HISTORY_SESSION_INDEX_KEY)
  const next = [idStr, ...current.filter((id) => id !== idStr)]
  if (next.length > PROMPT_HISTORY_MAX_SESSIONS) {
    const evicted = next.splice(PROMPT_HISTORY_MAX_SESSIONS)
    for (const oldId of evicted) {
      try {
        storage.removeItem(`${PROMPT_HISTORY_SESSION_PREFIX}${oldId}`)
      } catch {}
    }
  }
  writeStringArray(storage, PROMPT_HISTORY_SESSION_INDEX_KEY, next)
}

let _promptHistoryVersion = 0
const _promptHistoryListeners = new Set<() => void>()

export function subscribePromptHistory(cb: () => void): () => void {
  _promptHistoryListeners.add(cb)
  return () => {
    _promptHistoryListeners.delete(cb)
  }
}

export function getPromptHistoryVersion(): number {
  return _promptHistoryVersion
}

/**
 * Record a sent user prompt into both global history and (when provided)
 * per-session history, each capped at 50 entries.
 */
export function recordPromptHistory(
  prompt: string,
  sessionId?: number | null,
  storageOverride?: Storage | null
): void {
  const trimmed = (prompt || '').trim()
  if (!trimmed) return
  const storage = resolveLocalStorage(storageOverride)
  if (!storage) return

  const nextGlobal = pushPromptToList(
    readStringArray(storage, PROMPT_HISTORY_GLOBAL_KEY),
    trimmed,
    PROMPT_HISTORY_MAX
  )
  writeStringArray(storage, PROMPT_HISTORY_GLOBAL_KEY, nextGlobal)

  if (typeof sessionId === 'number' && Number.isFinite(sessionId)) {
    const key = sessionHistoryKey(sessionId)
    const nextSession = pushPromptToList(
      readStringArray(storage, key),
      trimmed,
      PROMPT_HISTORY_MAX
    )
    writeStringArray(storage, key, nextSession)
    touchSessionHistoryIndex(storage, sessionId)
  }
  _promptHistoryVersion += 1
  for (const cb of _promptHistoryListeners) {
    try { cb() } catch {}
  }
}

/**
 * Load recent sent prompts (newest first) for a session, falling back to
 * global history (deduplicated) and optional message-derived fallback prompts.
 */
export function getPromptHistory(
  sessionId?: number | null,
  opts?: {
    storage?: Storage | null
    includeGlobalFallback?: boolean
    fallbackPrompts?: string[]
  }
): string[] {
  const storage = resolveLocalStorage(opts?.storage)
  const includeGlobal = opts?.includeGlobalFallback !== false
  const out: string[] = []
  const seen = new Set<string>()

  const append = (items: string[]) => {
    for (const raw of items) {
      const s = (raw || '').trim()
      if (!s || seen.has(s)) continue
      seen.add(s)
      out.push(s)
      if (out.length >= PROMPT_HISTORY_MAX) break
    }
  }

  if (typeof sessionId === 'number' && Number.isFinite(sessionId)) {
    append(readStringArray(storage, sessionHistoryKey(sessionId)))
  }
  if (out.length < PROMPT_HISTORY_MAX && Array.isArray(opts?.fallbackPrompts)) {
    append(opts.fallbackPrompts)
  }
  if (includeGlobal && out.length < PROMPT_HISTORY_MAX) {
    append(readStringArray(storage, PROMPT_HISTORY_GLOBAL_KEY))
  }

  return out
}

/**
 * Merge current-session and global prompt histories (single-line, newest first,
 * skipping slash commands and attachment prefixes) for inline ghost completion.
 */
export function getCombinedPromptHistory(
  sessionId: number | null,
  limit = 80,
  storage?: Storage | null
): string[] {
  const sessionItems = sessionId != null ? getPromptHistory(sessionId, { storage, includeGlobalFallback: false }) : []
  const globalItems = getPromptHistory(null, { storage, includeGlobalFallback: true })
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of [...sessionItems, ...globalItems]) {
    const trimmed = (raw || '').trim()
    if (!trimmed || trimmed.startsWith('/') || trimmed.startsWith('[File:') || trimmed.startsWith('[Snippet') || trimmed.startsWith('📎 ')) {
      continue
    }
    const firstLine = trimmed.split(/\r?\n/)[0].trim()
    if (!firstLine || firstLine.length < 3 || seen.has(firstLine)) continue
    seen.add(firstLine)
    out.push(firstLine)
    if (out.length >= limit) break
  }
  return out
}

export function clearPromptHistory(sessionId?: number | null, storageOverride?: Storage | null): void {
  const storage = resolveLocalStorage(storageOverride)
  if (!storage) return
  try {
    if (typeof sessionId === 'number' && Number.isFinite(sessionId)) {
      storage.removeItem(sessionHistoryKey(sessionId))
      return
    }
    const indexed = readStringArray(storage, PROMPT_HISTORY_SESSION_INDEX_KEY)
    for (const id of indexed) {
      storage.removeItem(`${PROMPT_HISTORY_SESSION_PREFIX}${id}`)
    }
    storage.removeItem(PROMPT_HISTORY_SESSION_INDEX_KEY)
    storage.removeItem(PROMPT_HISTORY_GLOBAL_KEY)
  } catch {}
}

/** True when selection is collapsed and the caret sits on the first line. */
export function isCursorOnFirstLine(
  value: string,
  selectionStart: number,
  selectionEnd = selectionStart
): boolean {
  if (selectionStart !== selectionEnd) return false
  const clamped = Math.max(0, Math.min(selectionStart, value.length))
  return !value.slice(0, clamped).includes('\n')
}

/** True when selection is collapsed and the caret sits on the last line. */
export function isCursorOnLastLine(
  value: string,
  selectionStart: number,
  selectionEnd = selectionStart
): boolean {
  if (selectionStart !== selectionEnd) return false
  const clamped = Math.max(0, Math.min(selectionStart, value.length))
  return !value.slice(clamped).includes('\n')
}

export interface StepPromptHistoryParams {
  direction: 'up' | 'down'
  entries: string[]
  state: PromptHistoryNavState
  currentValue: string
  selectionStart: number
  selectionEnd?: number
  /**
   * When true (default), ArrowUp only enters history mode from an empty
   * (or whitespace-only) composer, matching empty-composer ↑/↓ UX.
   */
  requireEmptyToEnter?: boolean
}

export interface StepPromptHistoryResult {
  handled: boolean
  state: PromptHistoryNavState
  nextValue: string
  cursorPos: number
}

/**
 * Pure ↑/↓ prompt history step transition.
 * - ArrowUp: on first line when empty (or already navigating) steps backwards
 *   through sent prompts, preserving any unsent draft before entering.
 * - ArrowDown: on last line when navigating steps forwards and restores the
 *   saved draft at the bottom.
 */
export function stepPromptHistory({
  direction,
  entries,
  state,
  currentValue,
  selectionStart,
  selectionEnd = selectionStart,
  requireEmptyToEnter = true,
}: StepPromptHistoryParams): StepPromptHistoryResult {
  const unchanged: StepPromptHistoryResult = {
    handled: false,
    state,
    nextValue: currentValue,
    cursorPos: selectionStart,
  }

  if (entries.length === 0) return unchanged

  const navigating = state.index >= 0

  if (direction === 'up') {
    if (!isCursorOnFirstLine(currentValue, selectionStart, selectionEnd)) {
      return unchanged
    }
    if (!navigating) {
      if (requireEmptyToEnter && currentValue.trim().length > 0) {
        return unchanged
      }
      const nextValue = entries[0]
      const firstNewline = nextValue.indexOf('\n')
      return {
        handled: true,
        state: { index: 0, savedDraft: currentValue },
        nextValue,
        // Keep cursor on the first line so repeated ↑ presses step immediately
        // even across multi-line prompts, while single-line prompts place caret at end.
        cursorPos: firstNewline >= 0 ? firstNewline : nextValue.length,
      }
    }
    const nextIdx = Math.min(entries.length - 1, state.index + 1)
    const nextValue = entries[nextIdx]
    const firstNewline = nextValue.indexOf('\n')
    return {
      handled: true,
      state: { index: nextIdx, savedDraft: state.savedDraft },
      nextValue,
      cursorPos: firstNewline >= 0 ? firstNewline : nextValue.length,
    }
  }

  // direction === 'down'
  if (!navigating) return unchanged
  if (!isCursorOnLastLine(currentValue, selectionStart, selectionEnd)) {
    return unchanged
  }

  if (state.index <= 0) {
    const restored = state.savedDraft
    return {
      handled: true,
      state: createPromptHistoryNavState(),
      nextValue: restored,
      cursorPos: restored.length,
    }
  }

  const nextIdx = state.index - 1
  const nextValue = entries[nextIdx]
  return {
    handled: true,
    state: { index: nextIdx, savedDraft: state.savedDraft },
    nextValue,
    cursorPos: nextValue.length,
  }
}

// ─── 2. Per-Session Reading Scroll Position Memory ──────────────────────────

export const SCROLL_AT_BOTTOM_THRESHOLD = 80
export const SCROLL_MEMORY_MAX_SESSIONS = 60
export const SCROLL_STORAGE_KEY = 'aether:session-scroll:v1'

export interface SessionScrollPosition {
  distanceFromBottom: number
  atBottom: boolean
}

const _scrollMemory = new Map<number, SessionScrollPosition>()
let _scrollHydrated = false

function hydrateScrollMemory(storage: Storage | null): void {
  if (_scrollHydrated || !storage) return
  _scrollHydrated = true
  try {
    const raw = storage.getItem(SCROLL_STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return
    for (const item of parsed) {
      if (!Array.isArray(item) || item.length < 3) continue
      const sid = Number(item[0])
      const dist = Number(item[1])
      const atBottom = Boolean(item[2])
      if (Number.isFinite(sid) && Number.isFinite(dist) && dist >= 0) {
        _scrollMemory.set(sid, { distanceFromBottom: Math.round(dist), atBottom })
      }
    }
    trimScrollMemory()
  } catch {
    // Ignore malformed sessionStorage payloads.
  }
}

function trimScrollMemory(): void {
  while (_scrollMemory.size > SCROLL_MEMORY_MAX_SESSIONS) {
    const oldest = _scrollMemory.keys().next().value
    if (oldest === undefined) break
    _scrollMemory.delete(oldest)
  }
}

export function flushSessionScrollPositions(storageOverride?: Storage | null): void {
  const storage = resolveSessionStorage(storageOverride)
  if (!storage) return
  try {
    const serialized = Array.from(_scrollMemory.entries()).map(([sid, pos]) => [
      sid,
      Math.max(0, Math.round(pos.distanceFromBottom)),
      pos.atBottom ? 1 : 0,
    ])
    if (serialized.length === 0) {
      storage.removeItem(SCROLL_STORAGE_KEY)
    } else {
      storage.setItem(SCROLL_STORAGE_KEY, JSON.stringify(serialized))
    }
  } catch {}
}

export function saveSessionScrollPosition(
  sessionId: number,
  pos: SessionScrollPosition,
  opts?: { storage?: Storage | null; persist?: boolean }
): void {
  if (!Number.isFinite(sessionId)) return
  const storage = resolveSessionStorage(opts?.storage)
  if (opts?.storage !== undefined && opts.storage !== null && !_scrollHydrated) {
    hydrateScrollMemory(storage)
  } else if (opts?.storage === undefined) {
    hydrateScrollMemory(storage)
  }

  const distanceFromBottom = Math.max(0, Math.round(Number(pos.distanceFromBottom) || 0))
  const atBottom = Boolean(pos.atBottom)

  // Refresh LRU order by re-inserting at the tail.
  _scrollMemory.delete(sessionId)
  _scrollMemory.set(sessionId, { distanceFromBottom, atBottom })
  trimScrollMemory()

  if (opts?.persist !== false) {
    flushSessionScrollPositions(storage)
  }
}

export function getSessionScrollPosition(
  sessionId: number | null | undefined,
  storageOverride?: Storage | null
): SessionScrollPosition | null {
  if (typeof sessionId !== 'number' || !Number.isFinite(sessionId)) return null
  const storage = resolveSessionStorage(storageOverride)
  hydrateScrollMemory(storage)
  const hit = _scrollMemory.get(sessionId)
  return hit ? { ...hit } : null
}

export function clearSessionScrollMemory(storageOverride?: Storage | null): void {
  _scrollMemory.clear()
  _scrollHydrated = false
  const storage = resolveSessionStorage(storageOverride)
  try {
    storage?.removeItem(SCROLL_STORAGE_KEY)
  } catch {}
}

/**
 * Compute target scrollTop when returning to a session.
 * If the user had scrolled away (`atBottom === false` and `distanceFromBottom > 80`),
 * restores their reading anchor relative to the bottom; otherwise pins to bottom.
 */
export function computeRestoredScrollTop(
  scrollHeight: number,
  clientHeight: number,
  saved: SessionScrollPosition | null
): { scrollTop: number; atBottom: boolean } {
  const maxScrollTop = Math.max(0, scrollHeight - clientHeight)
  if (saved && saved.atBottom === false && saved.distanceFromBottom > SCROLL_AT_BOTTOM_THRESHOLD) {
    return {
      scrollTop: Math.max(0, scrollHeight - clientHeight - saved.distanceFromBottom),
      atBottom: false,
    }
  }
  return {
    scrollTop: maxScrollTop,
    atBottom: true,
  }
}

// ─── 3. Text-Only Queue Persistence ─────────────────────────────────────────

export const QUEUE_STORAGE_KEY = 'aether:queued-messages:v1'
const MAX_PERSISTED_QUEUE_PER_SESSION = 20
const MAX_PERSISTED_QUEUE_SESSIONS = 40
const MAX_PERSISTED_SNIPPET_CHARS = 32_000
const MAX_PERSISTED_CONTENT_CHARS = 32_000

export interface PersistedQueuedItem {
  id: number
  content: string
  sessionId?: number
  snippets?: QueuedSnippet[]
}

function sanitizeSnippets(snippets?: QueuedSnippet[]): QueuedSnippet[] | undefined {
  if (!Array.isArray(snippets) || snippets.length === 0) return undefined
  const clean: QueuedSnippet[] = []
  for (const s of snippets) {
    if (!s || typeof s.content !== 'string' || !s.content) continue
    if (s.content.length > MAX_PERSISTED_SNIPPET_CHARS) continue
    clean.push({
      id: typeof s.id === 'number' && Number.isFinite(s.id) ? s.id : Date.now() + clean.length,
      content: s.content,
      preview: typeof s.preview === 'string' ? s.preview.slice(0, 120) : s.content.slice(0, 40),
    })
  }
  return clean.length > 0 ? clean : undefined
}

/**
 * Group queued items by sessionId and strip bulky binary/image attachments.
 * Items that had ONLY attachments (no text and no snippets) are skipped cleanly.
 */
export function serializeQueuedMessages(
  items: QueuedMessageItem[]
): Record<string, PersistedQueuedItem[]> {
  const grouped: Record<string, PersistedQueuedItem[]> = {}
  const sessionOrder: string[] = []

  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const content = typeof item.content === 'string'
      ? item.content.slice(0, MAX_PERSISTED_CONTENT_CHARS)
      : ''
    const snippets = sanitizeSnippets(item.snippets)
    if (!content.trim() && (!snippets || snippets.length === 0)) {
      // Skip attachment-only items rather than persisting empty ghosts.
      continue
    }
    const sid = typeof item.sessionId === 'number' && Number.isFinite(item.sessionId)
      ? item.sessionId
      : undefined
    const key = sid != null ? String(sid) : 'global'
    if (!grouped[key]) {
      grouped[key] = []
      sessionOrder.push(key)
    }
    if (grouped[key].length >= MAX_PERSISTED_QUEUE_PER_SESSION) continue
    grouped[key].push({
      id: typeof item.id === 'number' && Number.isFinite(item.id) ? item.id : Date.now() + Math.random(),
      content,
      ...(sid != null ? { sessionId: sid } : {}),
      ...(snippets ? { snippets } : {}),
    })
  }

  if (sessionOrder.length > MAX_PERSISTED_QUEUE_SESSIONS) {
    const keep = new Set(sessionOrder.slice(-MAX_PERSISTED_QUEUE_SESSIONS))
    for (const k of Object.keys(grouped)) {
      if (!keep.has(k)) delete grouped[k]
    }
  }

  return grouped
}

export function saveQueuedMessages(
  items: QueuedMessageItem[],
  storageOverride?: Storage | null
): void {
  const storage = resolveLocalStorage(storageOverride)
  if (!storage) return
  try {
    const grouped = serializeQueuedMessages(items)
    if (Object.keys(grouped).length === 0) {
      storage.removeItem(QUEUE_STORAGE_KEY)
    } else {
      storage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(grouped))
    }
  } catch {
    // Ignore quota errors gracefully.
  }
}

export function loadQueuedMessages(
  sessionId?: number | null,
  storageOverride?: Storage | null
): QueuedMessageItem[] {
  const storage = resolveLocalStorage(storageOverride)
  if (!storage) return []
  try {
    const raw = storage.getItem(QUEUE_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return []

    const keys = typeof sessionId === 'number' && Number.isFinite(sessionId)
      ? [String(sessionId)]
      : Object.keys(parsed)

    const out: QueuedMessageItem[] = []
    for (const key of keys) {
      const list = (parsed as Record<string, unknown>)[key]
      if (!Array.isArray(list)) continue
      for (const rawItem of list) {
        if (!rawItem || typeof rawItem !== 'object') continue
        const rec = rawItem as Record<string, unknown>
        const content = typeof rec.content === 'string' ? rec.content : ''
        const snippets = sanitizeSnippets(rec.snippets as QueuedSnippet[] | undefined)
        if (!content.trim() && (!snippets || snippets.length === 0)) continue
        const sid = typeof rec.sessionId === 'number' && Number.isFinite(rec.sessionId)
          ? rec.sessionId
          : (key !== 'global' && Number.isFinite(Number(key)) ? Number(key) : undefined)
        out.push({
          id: typeof rec.id === 'number' && Number.isFinite(rec.id) ? rec.id : Date.now() + Math.random(),
          content,
          ...(sid != null ? { sessionId: sid } : {}),
          ...(snippets ? { snippets } : {}),
        })
      }
    }
    return out
  } catch {
    return []
  }
}

export function clearPersistedQueuedMessages(storageOverride?: Storage | null): void {
  const storage = resolveLocalStorage(storageOverride)
  try {
    storage?.removeItem(QUEUE_STORAGE_KEY)
  } catch {}
}

// ─── 4. Telemetry & Context Category Breakdown Helpers ──────────────────────

export interface CacheStats {
  /** Cache hit ratio percentage (0..100, 1 decimal precision): cacheRead / (input + cacheRead) */
  hitRatePct: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

/**
 * Compute Prompt Cache Hit Rate using `cacheReadTokens / (inputTokens + cacheReadTokens)`.
 * Returns `null` when no cache telemetry has been observed yet.
 */
export function computeCacheStats(
  usage?: {
    inputTokens?: number
    cacheReadTokens?: number
    cacheWriteTokens?: number
  } | null
): CacheStats | null {
  if (!usage) return null
  const cacheReadTokens = Math.max(0, Number(usage.cacheReadTokens) || 0)
  const cacheWriteTokens = Math.max(0, Number(usage.cacheWriteTokens) || 0)
  if (cacheReadTokens <= 0 && cacheWriteTokens <= 0) return null

  const inputTokens = Math.max(0, Number(usage.inputTokens) || 0)
  const denom = inputTokens + cacheReadTokens
  const hitRatePct = denom > 0
    ? Math.min(100, Math.max(0, Math.round((cacheReadTokens / denom) * 1000) / 10))
    : 0

  return {
    hitRatePct,
    cacheReadTokens,
    cacheWriteTokens,
  }
}

/**
 * Compute output throughput (tokens/sec) from output token count and duration in ms.
 * Returns `undefined` when duration is too brief (< 50ms) or token count is 0.
 */
export function computeTokensPerSec(outputTokens: number, durationMs: number): number | undefined {
  if (!Number.isFinite(outputTokens) || !Number.isFinite(durationMs)) return undefined
  if (outputTokens <= 0 || durationMs < 50) return undefined
  const tps = outputTokens / (durationMs / 1000)
  if (!Number.isFinite(tps) || tps <= 0) return undefined
  return Math.round(tps * 10) / 10
}

export function formatTokensPerSec(tps?: number | null): string | null {
  if (typeof tps !== 'number' || !Number.isFinite(tps) || tps <= 0) return null
  if (tps >= 100) return `${Math.round(tps)} tok/s`
  return `${tps.toFixed(1)} tok/s`
}

export type ContextCategoryKey = 'user' | 'assistant' | 'tool' | 'system'

export interface ContextCategorySegment {
  key: ContextCategoryKey
  label: string
  tokens: number
  pct: number
}

export interface ContextBreakdown {
  totalTokens: number
  segments: ContextCategorySegment[]
}

export interface BreakdownMessageLike {
  id?: number
  role?: string
  content?: unknown
  thinking_content?: string | null
}

export interface BreakdownToolCallLike {
  name?: string
  args?: unknown
  result?: string | null
  error?: string | null
}

function stringifyContent(val: unknown): string {
  if (typeof val === 'string') return val
  if (val == null) return ''
  try {
    return JSON.stringify(val)
  } catch {
    return String(val)
  }
}

/**
 * Partition estimated context tokens across 4 transparent categories:
 *   - User
 *   - Assistant
 *   - Tool Results (both `role === 'tool'` messages and live `toolCallsByMessage`)
 *   - System/Overhead (system prompts + per-message framing overhead)
 */
export function computeContextBreakdown(
  messages: BreakdownMessageLike[],
  toolCallsByMessage?: Record<number, BreakdownToolCallLike[]>
): ContextBreakdown {
  let userTokens = 0
  let assistantTokens = 0
  let toolTokens = 0
  let systemTokens = 0

  for (const msg of messages || []) {
    const contentTokens = estimateTextTokens(stringifyContent(msg.content))
    const role = (msg.role || '').toLowerCase()

    if (role === 'user') {
      userTokens += contentTokens
      systemTokens += 20
    } else if (role === 'assistant') {
      assistantTokens += contentTokens
      if (typeof msg.thinking_content === 'string' && msg.thinking_content) {
        assistantTokens += estimateTextTokens(msg.thinking_content)
      }
      systemTokens += 20

      if (typeof msg.id === 'number' && toolCallsByMessage && Array.isArray(toolCallsByMessage[msg.id])) {
        for (const tc of toolCallsByMessage[msg.id]) {
          const argStr = tc.args != null ? stringifyContent(tc.args) : ''
          const resStr = typeof tc.result === 'string'
            ? tc.result
            : (typeof tc.error === 'string' ? tc.error : '')
          const tcTokens = estimateTextTokens(argStr) + estimateTextTokens(resStr)
          if (tcTokens > 0) {
            toolTokens += tcTokens
            systemTokens += 12
          }
        }
      }
    } else if (role === 'tool') {
      toolTokens += contentTokens
      systemTokens += 20
    } else {
      systemTokens += contentTokens + 100
    }
  }

  const totalTokens = userTokens + assistantTokens + toolTokens + systemTokens
  const toPct = (tokens: number) =>
    totalTokens > 0 ? Math.round((tokens / totalTokens) * 1000) / 10 : 0

  return {
    totalTokens,
    segments: [
      { key: 'user', label: 'User', tokens: userTokens, pct: toPct(userTokens) },
      { key: 'assistant', label: 'Assistant', tokens: assistantTokens, pct: toPct(assistantTokens) },
      { key: 'tool', label: 'Tool Results', tokens: toolTokens, pct: toPct(toolTokens) },
      { key: 'system', label: 'System/Overhead', tokens: systemTokens, pct: toPct(systemTokens) },
    ],
  }
}
