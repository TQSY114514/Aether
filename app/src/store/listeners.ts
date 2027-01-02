import type { StoreApi } from "zustand"
import type { AppState } from "./types"
import type { TaskInfo } from "./types"
import { taskProgressText, taskApi } from "./types"
import { reconcileMessages } from "./chatSlice"
import { t } from "../utils/i18n"

// Lazy store reference - set by initStoreListeners() after store creation.
let _store: StoreApi<AppState> | null = null

export function initStoreListeners(store: StoreApi<AppState>) {
  _store = store
}

function getStore(): StoreApi<AppState> {
  if (!_store) throw new Error("Store listeners not initialized")
  return _store
}

// Set by stopGeneration so the chunk listener done:rAF callback knows NOT to
// reload/delete - stopGeneration handles cleanup itself.
let _stoppingSessionId: number | null = null

export function setStoppingSessionId(v: number | null) {
  _stoppingSessionId = v
}

// Module-level listener state

let chunkListenerInstalled = false
let _toolCallListenerInstalled = false
let _arenaListenerInstalled = false
let _streamRaf = 0
let _pendingDeltas: Record<number, string> = {}
let _thinkingStreamRaf = 0
let _pendingThinkingDeltas: Record<number, string> = {}
let _pendingThinkingSegDeltas: Record<number, Array<{ seq?: number; depth?: number; delta: string }>> = {}
let _streamRoundSeqBySession: Record<number, number> = {}
let _localSeqByMessage: Record<number, number> = {}
let _toolStreamRaf = 0
let _pendingToolStreams: Record<number, { text: string; done: boolean }> = {}
let _queueDrainTimer: ReturnType<typeof setTimeout> | null = null
const _lastCacheByTurn = new Map<number, { cacheRead: number; cacheWrite: number }>()
const MAX_CACHE_TURN_TRACK = 200
let _statusListenerInstalled = false
let _habitSuggestionInstalled = false
let _todoListenerInstalled = false
let _planSnapshotListenerInstalled = false
let _subagentListenerInstalled = false
let _thinkingListenerInstalled = false
let _loopStateListenerInstalled = false
let _planStepListenerInstalled = false
let _usageListenerInstalled = false
let _toolStreamListenerInstalled = false
let _turnSummaryListenerInstalled = false
let _memorySavedListenerInstalled = false
let _skillPatchedListenerInstalled = false

function nextTimelineSeq(mid: number, explicitSeq?: number): number {
  const prev = _localSeqByMessage[mid] || 0
  if (typeof explicitSeq === 'number' && Number.isFinite(explicitSeq)) {
    if (explicitSeq > prev) _localSeqByMessage[mid] = explicitSeq
    return explicitSeq
  }
  const next = prev + 1
  _localSeqByMessage[mid] = next
  return next
}

function flushThinkingUpdates() {
  const deltas = _pendingThinkingDeltas
  const segDeltas = _pendingThinkingSegDeltas
  _pendingThinkingDeltas = {}
  _pendingThinkingSegDeltas = {}
  if (Object.keys(deltas).length === 0 && Object.keys(segDeltas).length === 0) return
  getStore().setState((s) => {
    const next = { ...s.thinkingBlocksByMessage }
    for (const [mid, delta] of Object.entries(deltas)) {
      const n = Number(mid)
      next[n] = (next[n] || "") + delta
    }
    const nextSegs = { ...s.timelineSegmentsByMessage }
    for (const [mid, items] of Object.entries(segDeltas)) {
      const n = Number(mid)
      const list = nextSegs[n] ? [...nextSegs[n]] : []
      for (const item of items) {
        if (!item.delta) continue
        let idx = -1
        if (typeof item.seq === 'number') {
          idx = list.findIndex((seg) => seg.kind === 'thinking' && seg.seq === item.seq)
        }
        if (idx < 0) {
          for (let i = list.length - 1; i >= 0; i--) {
            if (list[i].kind === 'thinking' && (list[i] as any).streaming) { idx = i; break }
          }
        }
        if (idx >= 0) {
          const prev = list[idx] as Extract<import('../components/chat/timelineHelpers').TimelineSegment, { kind: 'thinking' }>
          list[idx] = { ...prev, text: prev.text + item.delta }
        } else {
          const seq = nextTimelineSeq(n, item.seq)
          list.push({
            kind: 'thinking',
            seq,
            depth: typeof item.depth === 'number' ? item.depth : 0,
            text: item.delta,
            startedAt: Date.now(),
            durationMs: 0,
            streaming: true,
          })
        }
      }
      list.sort((a, b) => a.seq - b.seq)
      nextSegs[n] = list
    }
    return { thinkingBlocksByMessage: next, timelineSegmentsByMessage: nextSegs }
  })
}

// Chunk listener

function flushStreamUpdates() {
  const deltas = _pendingDeltas
  _pendingDeltas = {}
  if (Object.keys(deltas).length === 0) return
  getStore().setState((s) => {
    const next = { ...s.streamingBySession }
    for (const [sid, delta] of Object.entries(deltas)) {
      const n = Number(sid)
      const buf = next[n]
      if (buf) next[n] = { ...buf, content: buf.content + delta }
    }
    return { streamingBySession: next }
  })
}

export function ensureChunkListener() {
  if (chunkListenerInstalled) return
  chunkListenerInstalled = true
  window.electronAPI.chat.onChunk(({ messageId, delta, done, sessionId, seq }) => {
    if (!sessionId) return
    if (!done && typeof seq === 'number' && Number.isFinite(seq) && _streamRoundSeqBySession[sessionId] == null) {
      _streamRoundSeqBySession[sessionId] = seq
      if (messageId != null) nextTimelineSeq(messageId, seq)
    }
    const state = getStore().getState()
    const buf = state.streamingBySession[sessionId]
    // Guard against late/stale chunks or done signals from a previous attempt
    // clobbering a newer active stream in the same session.
    if (buf && messageId > 0 && buf.messageId != null && buf.messageId > 0 && buf.messageId !== messageId) {
      return
    }
    if (!buf && !done) {
      getStore().setState((s) => ({
        streamingBySession: { ...s.streamingBySession, [sessionId]: { content: delta, messageId } },
        turnStartsBySession: s.turnStartsBySession?.[sessionId] != null
          ? s.turnStartsBySession
          : { ...s.turnStartsBySession, [sessionId]: Date.now() },
      }))
      return
    }
    if (buf && messageId && buf.messageId !== messageId) {
      getStore().setState((s) => ({
        streamingBySession: {
          ...s.streamingBySession,
          [sessionId]: { ...s.streamingBySession[sessionId], messageId },
        },
      }))
    }
    if (done) {
      flushStreamUpdates()
      flushThinkingUpdates()
      flushToolStreamUpdates()
      if (_streamRaf) { cancelAnimationFrame(_streamRaf); _streamRaf = 0 }
      if (_thinkingStreamRaf) { cancelAnimationFrame(_thinkingStreamRaf); _thinkingStreamRaf = 0 }
      if (_toolStreamRaf) { cancelAnimationFrame(_toolStreamRaf); _toolStreamRaf = 0 }
      delete _pendingDeltas[sessionId]
      const _doneMsgId = messageId || (buf && buf.messageId) || null
      if (_doneMsgId != null) {
        delete _pendingThinkingDeltas[_doneMsgId]
        delete _pendingThinkingSegDeltas[_doneMsgId]
        delete _pendingToolStreams[_doneMsgId]
      }
      delete _streamRoundSeqBySession[sessionId]
      const sid = sessionId
      const finishedMsgId = messageId || (buf && buf.messageId) || null
      if (finishedMsgId != null) {
        delete _localSeqByMessage[finishedMsgId]
        getStore().setState((s) => {
          const startedAt = s.turnStartsBySession?.[sid]
          const hasThinkingActive = Boolean(s.thinkingActiveByMessage?.[finishedMsgId])
          const existingSegs = s.timelineSegmentsByMessage?.[finishedMsgId]
          const hasStreamingThinkSeg = Boolean(existingSegs?.some((seg) => seg.kind === 'thinking' && seg.streaming))
          if (!hasThinkingActive && startedAt == null && !hasStreamingThinkSeg) return s
          const nextThinking = hasThinkingActive
            ? (() => { const n = { ...s.thinkingActiveByMessage }; delete n[finishedMsgId]; return n })()
            : s.thinkingActiveByMessage
          const nextDurations = startedAt != null && s.turnDurationsByMessage?.[finishedMsgId] == null
            ? { ...s.turnDurationsByMessage, [finishedMsgId]: Math.max(1, Date.now() - startedAt) }
            : s.turnDurationsByMessage
          const nextSegs = hasStreamingThinkSeg && existingSegs
            ? {
                ...s.timelineSegmentsByMessage,
                [finishedMsgId]: existingSegs.map((seg) =>
                  seg.kind === 'thinking' && seg.streaming ? { ...seg, streaming: false } : seg
                ),
              }
            : s.timelineSegmentsByMessage
          return {
            thinkingActiveByMessage: nextThinking,
            turnDurationsByMessage: nextDurations,
            timelineSegmentsByMessage: nextSegs,
          }
        })
      }
      requestAnimationFrame(() => {
        const st = getStore().getState()
        const isStopping = _stoppingSessionId === sid
        if (!isStopping) {
          // Auto-finalize any todos left in_progress/pending when the agent turn finishes normally
          const nextTodosByMsg = { ...st.todosByMessage }
          let todosChanged = false
          const targetMsgIds = new Set<number>()
          if (finishedMsgId) targetMsgIds.add(finishedMsgId)
          for (const m of st.messages) {
            if (m.session_id === sid && nextTodosByMsg[m.id]) targetMsgIds.add(m.id)
          }
          for (const mid of targetMsgIds) {
            const list = nextTodosByMsg[mid]
            if (Array.isArray(list) && list.some(item => item.status !== 'completed')) {
              nextTodosByMsg[mid] = list.map(item => ({ ...item, status: 'completed' as const }))
              todosChanged = true
            }
          }
          if (todosChanged) {
            getStore().setState({ todosByMessage: nextTodosByMsg })
          }
        }
        const isBackgrounded = typeof document !== 'undefined' && (document.hidden || !document.hasFocus())
        if (st.currentSessionId !== sid || isBackgrounded) {
          getStore().setState((s) => ({
            sessionStatusById: {
              ...s.sessionStatusById,
              [sid]: s.sessionStatusById[sid] === 'error' ? 'error' : 'unread',
            },
          }))
          getStore().getState().pinSession(sid, 0).then(() => {
            const s = getStore().getState().sessions.find(x => x.id === sid)
            if (s) getStore().getState().notifyComplete(sid, s.title || "Chat")
          }).catch(() => {})
        }
        const clearSessionStream = (s: AppState) => {
          const next = { ...s.streamingBySession }
          delete next[sid]
          const nextTurnStarts = { ...s.turnStartsBySession }
          delete nextTurnStarts[sid]
          return { next, nextTurnStarts }
        }
        const scheduleQueueDrain = () => {
          if (isStopping || _queueDrainTimer) return
          const st2 = getStore().getState()
          if (st2.queuePaused || st2.queuedMessages.length === 0 || Object.keys(st2.streamingBySession).length > 0) {
            return
          }
          _queueDrainTimer = setTimeout(() => {
            _queueDrainTimer = null
            void getStore().getState().flushNextQueued?.()
          }, 50)
        }
        if (st.currentSessionId === sid && !isStopping) {
          window.electronAPI.message.list(sid).then(msgs => {
            if (getStore().getState().currentSessionId === sid) {
              getStore().setState((s) => {
                const { next, nextTurnStarts } = clearSessionStream(s)
                const filtered = s.chatMode === "arena"
                  ? msgs.filter((m) => !m.arena_model || m.arena_model === "")
                  : msgs
                const { messages: reconciled } = reconcileMessages(s.messages, filtered)
                return { messages: reconciled, streamingBySession: next, turnStartsBySession: nextTurnStarts, sending: Object.keys(next).length > 0 }
              })
            } else {
              getStore().setState((s) => {
                const { next, nextTurnStarts } = clearSessionStream(s)
                return { streamingBySession: next, turnStartsBySession: nextTurnStarts, sending: Object.keys(next).length > 0 }
              })
            }
            scheduleQueueDrain()
          }).catch(() => {
            getStore().setState((s) => {
              const { next, nextTurnStarts } = clearSessionStream(s)
              return { streamingBySession: next, turnStartsBySession: nextTurnStarts, sending: Object.keys(next).length > 0 }
            })
            scheduleQueueDrain()
          })
        } else if (!isStopping) {
          getStore().setState((s) => {
            const { next, nextTurnStarts } = clearSessionStream(s)
            return { streamingBySession: next, turnStartsBySession: nextTurnStarts, sending: Object.keys(next).length > 0 }
          })
          scheduleQueueDrain()
        }
        getStore().getState().pinSession(sid, 0).catch(() => {})
        getStore().getState().loadSessions()
        scheduleQueueDrain()
      })
    } else {
      _pendingDeltas[sessionId] = (_pendingDeltas[sessionId] || "") + delta
      if (!_streamRaf) {
        _streamRaf = requestAnimationFrame(() => { _streamRaf = 0; flushStreamUpdates() })
      }
    }
  })
}

// Tool call listener

export function ensureToolCallListener() {
  if (_toolCallListenerInstalled) return
  _toolCallListenerInstalled = true
  window.electronAPI.chat.onToolCall(({ messageId, sessionId, tool, seq }) => {
    // Attribute buffered stdout to the still-running call before this new entry
    // lands, otherwise a cancelled/failed tool's output can leak or be dropped.
    flushToolStreamUpdates()
    flushThinkingUpdates()
    if (_thinkingStreamRaf) { cancelAnimationFrame(_thinkingStreamRaf); _thinkingStreamRaf = 0 }
    flushStreamUpdates()
    if (_streamRaf) { cancelAnimationFrame(_streamRaf); _streamRaf = 0 }
    const entryCallId = tool.callId ?? tool.id ?? null
    const entry = { callId: entryCallId, name: tool.name, args: tool.args, result: tool.result, error: tool.error, failureKind: tool.failure_kind ?? null, recoveryHint: tool.recovery_hint ?? null, risk: tool.risk, latencyMs: tool.latencyMs ?? null, checkpointId: tool.checkpointId ?? null, diff: tool.diff ?? null, afterSnapshot: tool.after_snapshot ?? null, startedAt: tool.startedAt ?? null, exitCode: tool.exitCode ?? null, commandFailed: tool.commandFailed ?? false, timedOut: tool.timedOut ?? false, added: tool.added ?? null, removed: tool.removed ?? null, depth: tool.depth ?? null }
    getStore().setState((s) => {
      const sid = sessionId || s.currentSessionId
      const nextStreaming = { ...s.streamingBySession }
      let nextTurnStarts = s.turnStartsBySession
      let promotedText = ''
      let promotedSeq: number | undefined
      if (sid) {
        if (!nextStreaming[sid]) {
          nextStreaming[sid] = { content: "", messageId }
          if (nextTurnStarts?.[sid] == null) {
            nextTurnStarts = { ...nextTurnStarts, [sid]: Date.now() }
          }
        } else {
          if (nextStreaming[sid].content) {
            promotedText = nextStreaming[sid].content
            promotedSeq = _streamRoundSeqBySession[sid]
            delete _streamRoundSeqBySession[sid]
          }
          nextStreaming[sid] = { ...nextStreaming[sid], content: "", ...(messageId ? { messageId } : {}) }
        }
      }
      const existing = s.toolCallsByMessage[messageId] || []
      const last = existing[existing.length - 1]
      const isCompletion = entry.result != null || entry.error != null
      let nextCalls = [...existing, entry]
      if (isCompletion) {
        const pendingIdx = entryCallId != null
          ? existing.findIndex((c) => c.callId === entryCallId && c.result == null && c.error == null)
          : existing.findIndex((c) => c.name === entry.name && c.result == null && c.error == null)
        if (pendingIdx >= 0) {
          nextCalls = [...existing]
          nextCalls[pendingIdx] = entry
        } else if (entryCallId != null) {
          const fallbackIdx = existing.findIndex((c) => c.callId == null && c.name === entry.name && c.result == null && c.error == null)
          if (fallbackIdx >= 0) {
            nextCalls = [...existing]
            nextCalls[fallbackIdx] = entry
          }
        }
      } else if (existing.length > 0 && last.name === entry.name && last.result == null && last.error == null && (entryCallId == null || last.callId == null || last.callId === entryCallId)) {
        nextCalls = [...existing.slice(0, -1), entry]
      }
      const segList = s.timelineSegmentsByMessage?.[messageId] ? [...s.timelineSegmentsByMessage[messageId]] : []
      const toolDepth = typeof entry.depth === 'number' ? entry.depth : 0
      if (promotedText.trim()) {
        const dup = segList.some((seg) => seg.kind === 'text' && seg.text.trim() === promotedText.trim() && seg.depth === toolDepth)
        if (!dup) {
          const textSeq = promotedSeq != null ? promotedSeq : nextTimelineSeq(messageId, typeof seq === 'number' ? seq - 0.5 : undefined)
          segList.push({ kind: 'text', seq: textSeq, depth: toolDepth, text: promotedText, step: toolDepth, stepKind: 'act' })
        }
      }
      const toolForTimeline = { ...entry, depth: toolDepth }
      let updatedTool = false
      if (typeof seq === 'number') {
        const bySeq = segList.findIndex((seg) => seg.kind === 'tool' && seg.seq === seq)
        if (bySeq >= 0) {
          segList[bySeq] = { ...segList[bySeq], tool: toolForTimeline } as typeof segList[number]
          updatedTool = true
        }
      }
      if (!updatedTool && isCompletion) {
        for (let i = 0; i < segList.length; i++) {
          const seg = segList[i]
          if (seg.kind === 'tool' && seg.depth === toolDepth && seg.tool.name === entry.name && seg.tool.result == null && seg.tool.error == null) {
            segList[i] = { ...seg, tool: toolForTimeline }
            updatedTool = true
            break
          }
        }
      }
      if (!updatedTool) {
        const toolSeq = nextTimelineSeq(messageId, seq)
        segList.push({ kind: 'tool', seq: toolSeq, depth: toolDepth, tool: toolForTimeline })
      }
      segList.sort((a, b) => a.seq - b.seq)
      return {
        streamingBySession: nextStreaming,
        turnStartsBySession: nextTurnStarts,
        toolCallsByMessage: { ...s.toolCallsByMessage, [messageId]: nextCalls },
        timelineSegmentsByMessage: { ...s.timelineSegmentsByMessage, [messageId]: segList },
      }
    })
  })
}

// Arena listener

export function ensureArenaListener() {
  if (_arenaListenerInstalled) return
  _arenaListenerInstalled = true
  window.electronAPI.arena.onModelDone(({ sessionId, result }) => {
    getStore().getState().appendArenaResult(sessionId, result)
  })
}

// Plan step listener

export function ensurePlanStepListener() {
  if (_planStepListenerInstalled) return
  _planStepListenerInstalled = true
  window.electronAPI.chat.onPlanStep?.(({ messageId, sessionId, step, seq }) => {
    if (!messageId) return
    const isObserve = step.kind === 'observe'
    if (!isObserve) {
      flushStreamUpdates()
      if (_streamRaf) { cancelAnimationFrame(_streamRaf); _streamRaf = 0 }
    }
    getStore().setState((s) => {
      const sid = sessionId || s.currentSessionId
      const nextStreaming = { ...s.streamingBySession }
      let nextTurnStarts = s.turnStartsBySession
      let streamSeq: number | undefined
      if (sid) {
        if (!nextStreaming[sid]) {
          nextStreaming[sid] = { content: "", messageId }
          if (nextTurnStarts?.[sid] == null) {
            nextTurnStarts = { ...nextTurnStarts, [sid]: Date.now() }
          }
        } else if (!isObserve) {
          streamSeq = _streamRoundSeqBySession[sid]
          delete _streamRoundSeqBySession[sid]
          if (nextStreaming[sid].content) {
            nextStreaming[sid] = { ...nextStreaming[sid], content: "" }
          }
        }
      }
      const existing = s.planStepsByMessage[messageId] || []
      const entry = { step: step.step, depth: step.depth, assistantText: step.assistantText, kind: step.kind }
      let nextSteps = [...existing, entry]
      if (!isObserve) {
        const idx = existing.findIndex(e => e.step === step.step && e.depth === step.depth && e.kind !== 'observe')
        if (idx >= 0) {
          nextSteps = [...existing]
          nextSteps[idx] = entry
        }
      }
      const segList = s.timelineSegmentsByMessage?.[messageId] ? [...s.timelineSegmentsByMessage[messageId]] : []
      if (step.assistantText && step.assistantText.trim()) {
        const textSeq = nextTimelineSeq(messageId, typeof seq === 'number' ? seq : streamSeq)
        const textSeg = { kind: 'text' as const, seq: textSeq, depth: step.depth, text: step.assistantText, step: step.step, stepKind: step.kind }
        if (isObserve) {
          segList.push(textSeg)
        } else {
          const segIdx = segList.findIndex(
            (seg) => seg.kind === 'text' && seg.depth === step.depth && seg.step === step.step && seg.stepKind === step.kind
          )
          if (segIdx >= 0) {
            segList[segIdx] = { ...textSeg, seq: segList[segIdx].seq }
          } else {
            segList.push(textSeg)
          }
        }
        segList.sort((a, b) => a.seq - b.seq)
      }
      return {
        streamingBySession: nextStreaming,
        turnStartsBySession: nextTurnStarts,
        planStepsByMessage: { ...s.planStepsByMessage, [messageId]: nextSteps },
        timelineSegmentsByMessage: { ...s.timelineSegmentsByMessage, [messageId]: segList },
      }
    })
  })
}

// Status listener

export function ensureStatusListener() {
  if (_statusListenerInstalled) return
  _statusListenerInstalled = true
  window.electronAPI.chat.onStatus(({ messageId, text, kind }) => {
    if (!messageId || !text) return
    const displayText = kind === 'poor_mode' ? t('status.poor_mode') : text
    getStore().setState((s) => {
      const existing = s.statusLinesByMessage[messageId] || []
      if (existing.some(l => l === displayText || (l.includes(displayText.slice(0, 30)) && kind === "context_budget"))) return s
      const next = [...existing.slice(-4), displayText]
      return { statusLinesByMessage: { ...s.statusLinesByMessage, [messageId]: next } }
    })
    if (kind === "context_budget") {
      getStore().setState({ contextBudgetText: displayText })
    }
  })
}

// Habit listener

export function ensureHabitSuggestionListener() {
  if (_habitSuggestionInstalled) return
  _habitSuggestionInstalled = true
  window.electronAPI.chat.onHabitSuggestion?.((habits) => {
    getStore().setState((s) => ({
      proposedHabits: [...s.proposedHabits, ...habits.filter(h => !s.proposedHabits.some(ph => ph.key === h.key))],
    }))
  })
}


// Todo update listener
export function ensureTodoListener() {
  if (_todoListenerInstalled) return
  _todoListenerInstalled = true
  window.electronAPI.chat.onTodoUpdate?.(({ messageId, todos }) => {
    if (!messageId || !todos) return
    getStore().setState((s) => ({
      todosByMessage: {
        ...s.todosByMessage,
        [messageId]: todos,
      },
    }))
  })
}

// Plan snapshot listener (hierarchical planner)
export function ensurePlanSnapshotListener() {
  if (_planSnapshotListenerInstalled) return
  _planSnapshotListenerInstalled = true
  window.electronAPI.chat.onPlanSnapshot?.(({ messageId, plan }) => {
    if (!messageId || !plan) return
    getStore().setState((s) => ({
      planSnapshotsByMessage: {
        ...s.planSnapshotsByMessage,
        [messageId]: plan,
      },
    }))
  })
}

// Per-session cache of live subagent maps so switching A -> B -> A restores
// each chat's cards while keeping `store.subagentsByMessage` strictly scoped to
// `currentSessionId`.
const _subagentsBySession = new Map<number, Record<number, any[]>>()
const _deletedSessionIds = new Set<number>()

export function snapshotSessionSubagents(sessionId: number | null | undefined, map: Record<number, any[]>) {
  if (sessionId == null) return
  const sid = Number(sessionId)
  if (_deletedSessionIds.has(sid)) return
  _subagentsBySession.set(sid, { ...map })
}

export function restoreSessionSubagents(sessionId: number | null | undefined): Record<number, any[]> {
  if (sessionId == null) return {}
  const sid = Number(sessionId)
  if (_deletedSessionIds.has(sid)) return {}
  const cached = _subagentsBySession.get(sid)
  return cached ? { ...cached } : {}
}

export function clearSessionSubagents(sessionId: number | null | undefined) {
  if (sessionId == null) return
  const sid = Number(sessionId)
  _deletedSessionIds.add(sid)
  _subagentsBySession.delete(sid)
}

function mergeSubagentEntryIntoMap(
  map: Record<number, any[]>,
  messageId: number,
  sessionId: number | null | undefined,
  event: any
): Record<number, any[]> {
  const existing = map[messageId] || []
  const idx = existing.findIndex((sa) => sa.id === event.id)
  const prev = idx >= 0 ? existing[idx] : null
  const currentTool = event.tool ? (event.tool.name || event.tool) : (event.status === 'done' || event.status === 'error' ? undefined : prev?.currentTool)
  const currentStatus = event.text || prev?.currentStatus
  const entry = {
    id: event.id,
    parentSessionId: sessionId ?? (event as any).parentSessionId ?? prev?.parentSessionId ?? null,
    name: event.name || (event.index != null ? `子代理 ${event.index + 1}` : prev?.name || '子代理'),
    task: event.task || prev?.task || '',
    status: event.status || prev?.status || 'running',
    latencyMs: event.latencyMs,
    startedAt: event.startedAt,
    output: event.output,
    error: event.error,
    taskId: event.taskId ?? prev?.taskId,
    currentTool,
    currentStatus,
    providerName: (event as any).providerName ?? prev?.providerName,
    providerId: (event as any).providerId ?? prev?.providerId,
    endpointKind: (event as any).endpointKind ?? (event as any).baseUrlCategory ?? prev?.endpointKind,
    baseUrlCategory: (event as any).baseUrlCategory ?? (event as any).endpointKind ?? prev?.baseUrlCategory,
    modelId: (event as any).modelId ?? prev?.modelId,
    ttftMs: (event as any).ttftMs !== undefined ? (event as any).ttftMs : prev?.ttftMs,
    idleSinceLastActivityMs: (event as any).idleSinceLastActivityMs !== undefined ? (event as any).idleSinceLastActivityMs : prev?.idleSinceLastActivityMs,
    idleSeconds: (event as any).idleSeconds !== undefined ? (event as any).idleSeconds : prev?.idleSeconds,
    swapHistory: (event as any).swapHistory ?? prev?.swapHistory,
    recentThinkingTail: (event as any).recentThinkingTail ?? prev?.recentThinkingTail,
    recentTextTail: (event as any).recentTextTail ?? prev?.recentTextTail,
    liveThinkingTail: (event as any).liveThinkingTail ?? prev?.liveThinkingTail,
    liveOutputTail: (event as any).liveOutputTail ?? prev?.liveOutputTail,
    streamEvents: (event as any).streamEvents ?? prev?.streamEvents,
    events: (event as any).events ?? prev?.events,
  }
  const nextList = [...existing]
  if (idx >= 0) nextList[idx] = { ...nextList[idx], ...entry }
  else nextList.push(entry)
  return { ...map, [messageId]: nextList }
}

// Subagent event listener (delegate_task / parallel subagents)
export function ensureSubagentListener() {
  if (_subagentListenerInstalled) return
  _subagentListenerInstalled = true
  window.electronAPI.chat.onSubagentEvent?.(({ messageId, sessionId, event }) => {
    const normalizedId = event?.id || (event as any)?.subagentId
    if (!messageId || !event || !normalizedId) return
    const normalizedEvent = event.id ? event : { ...event, id: String(normalizedId) }
    const eventSid = sessionId != null && Number.isFinite(Number(sessionId)) ? Number(sessionId) : null
    if (eventSid != null) {
      if (_deletedSessionIds.has(eventSid)) return
      const prevCache = _subagentsBySession.get(eventSid) || {}
      _subagentsBySession.set(eventSid, mergeSubagentEntryIntoMap(prevCache, messageId, eventSid, normalizedEvent))
    }
    getStore().setState((s) => {
      const belongsToCurrent = eventSid != null
        ? s.currentSessionId != null && Number(s.currentSessionId) === eventSid
        : s.messages.some((m) => m.id === messageId)
      if (!belongsToCurrent) return s
      const nextMap = mergeSubagentEntryIntoMap(s.subagentsByMessage, messageId, eventSid ?? s.currentSessionId, normalizedEvent)
      if (s.currentSessionId != null && !_deletedSessionIds.has(Number(s.currentSessionId))) {
        _subagentsBySession.set(Number(s.currentSessionId), nextMap)
      }
      return { subagentsByMessage: nextMap }
    })
  })
}

// Thinking listener

export function ensureThinkingListener() {
  if (_thinkingListenerInstalled) return
  _thinkingListenerInstalled = true

  window.electronAPI.chat.onThinkingStart?.(({ messageId, sessionId, startedAt, depth, seq }) => {
    if (!messageId) return
    flushThinkingUpdates()
    if (_thinkingStreamRaf) {
      cancelAnimationFrame(_thinkingStreamRaf)
      _thinkingStreamRaf = 0
    }
    const now = startedAt || Date.now()
    const segSeq = nextTimelineSeq(messageId, seq)
    const segDepth = typeof depth === 'number' ? depth : 0
    getStore().setState((s) => {
      const sid = sessionId || s.currentSessionId
      const nextStreaming = { ...s.streamingBySession }
      let nextTurnStarts = s.turnStartsBySession
      if (sid) {
        if (!nextStreaming[sid]) {
          nextStreaming[sid] = { content: "", messageId }
          if (nextTurnStarts?.[sid] == null) {
            nextTurnStarts = { ...nextTurnStarts, [sid]: Date.now() }
          }
        } else if (nextStreaming[sid].messageId !== messageId) {
          nextStreaming[sid] = { ...nextStreaming[sid], messageId }
        }
      }
      const segList = s.timelineSegmentsByMessage?.[messageId] ? [...s.timelineSegmentsByMessage[messageId]] : []
      if (!segList.some((seg) => seg.kind === 'thinking' && seg.seq === segSeq)) {
        segList.push({
          kind: 'thinking',
          seq: segSeq,
          depth: segDepth,
          text: '',
          startedAt: now,
          durationMs: 0,
          streaming: true,
        })
        segList.sort((a, b) => a.seq - b.seq)
      }
      return {
        streamingBySession: nextStreaming,
        turnStartsBySession: nextTurnStarts,
        thinkingStartsByMessage: {
          ...s.thinkingStartsByMessage,
          [messageId]: now,
        },
        thinkingActiveByMessage: {
          ...s.thinkingActiveByMessage,
          [messageId]: true,
        },
        timelineSegmentsByMessage: {
          ...s.timelineSegmentsByMessage,
          [messageId]: segList,
        },
      }
    })
  })

  window.electronAPI.chat.onThinkingChunk?.(({ messageId, sessionId, delta, depth, seq }) => {
    if (!messageId || !delta) return
    _pendingThinkingDeltas[messageId] = (_pendingThinkingDeltas[messageId] || "") + delta
    if (!_pendingThinkingSegDeltas[messageId]) _pendingThinkingSegDeltas[messageId] = []
    _pendingThinkingSegDeltas[messageId].push({ seq, depth, delta })
    const sid = sessionId || getStore().getState().currentSessionId
    if (sid) {
      const st = getStore().getState()
      const buf = st.streamingBySession[sid]
      if (!buf || buf.messageId !== messageId) {
        getStore().setState((s) => ({
          streamingBySession: {
            ...s.streamingBySession,
            [sid]: { content: buf?.content || "", messageId },
          },
        }))
      }
    }
    if (!_thinkingStreamRaf) {
      _thinkingStreamRaf = requestAnimationFrame(() => {
        _thinkingStreamRaf = 0
        flushThinkingUpdates()
      })
    }
  })

  window.electronAPI.chat.onThinkingEnd?.(({ messageId, durationMs, seq }) => {
    if (!messageId) return
    flushThinkingUpdates()
    if (_thinkingStreamRaf) {
      cancelAnimationFrame(_thinkingStreamRaf)
      _thinkingStreamRaf = 0
    }
    getStore().setState((s) => {
      const start = s.thinkingStartsByMessage[messageId]
      const computedMs = durationMs != null && durationMs > 0
        ? durationMs
        : (start ? Math.max(0, Date.now() - start) : 0)
      const durationSec = computedMs / 1000
      const segList = s.timelineSegmentsByMessage?.[messageId]
      let nextSegs = s.timelineSegmentsByMessage
      if (segList && segList.length > 0) {
        let matchedIdx = typeof seq === 'number'
          ? segList.findIndex((seg) => seg.kind === 'thinking' && seg.seq === seq)
          : -1
        if (matchedIdx < 0) {
          for (let i = segList.length - 1; i >= 0; i--) {
            const seg = segList[i]
            if (seg.kind === 'thinking' && seg.streaming) { matchedIdx = i; break }
          }
        }
        if (matchedIdx >= 0) {
          const target = segList[matchedIdx] as Extract<import('../components/chat/timelineHelpers').TimelineSegment, { kind: 'thinking' }>
          const updated = target.text
            ? segList.map((seg, i) => (i === matchedIdx ? { ...target, streaming: false, durationMs: computedMs || target.durationMs } : seg))
            : segList.filter((_, i) => i !== matchedIdx)
          nextSegs = { ...s.timelineSegmentsByMessage, [messageId]: updated }
        }
      }
      return {
        thinkingDurationsByMessage: {
          ...s.thinkingDurationsByMessage,
          [messageId]: (s.thinkingDurationsByMessage[messageId] || 0) + durationSec,
        },
        thinkingActiveByMessage: {
          ...s.thinkingActiveByMessage,
          [messageId]: false,
        },
        timelineSegmentsByMessage: nextSegs,
      }
    })
  })
}

// Tool stream listener — live stdout/stderr from run_command (and future
// streaming tools). Batched via rAF so rapid stdout chunks never clone
// toolCallsByMessage or re-render ToolCallBlock faster than the frame rate.
function flushToolStreamUpdates() {
  const pending = _pendingToolStreams
  _pendingToolStreams = {}
  const entries = Object.entries(pending)
  if (entries.length === 0) return
  getStore().setState((s) => {
    let nextMap: Record<number, any[]> | null = null
    let nextSegMap: Record<number, any[]> | null = null
    for (const [midStr, chunk] of entries) {
      const mid = Number(midStr)
      const calls = (nextMap ? nextMap[mid] : null) ?? s.toolCallsByMessage[mid]
      if (calls && calls.length > 0) {
        let target = -1
        for (let i = calls.length - 1; i >= 0; i--) {
          if (calls[i].result == null && calls[i].error == null) {
            target = i
            break
          }
        }
        if (target >= 0) {
          const next = [...calls]
          next[target] = {
            ...next[target],
            liveOutput: (next[target].liveOutput || "") + chunk.text,
            ...(chunk.done ? { liveOutputDone: true } : {}),
          }
          if (!nextMap) nextMap = { ...s.toolCallsByMessage }
          nextMap[mid] = next
        }
      }
      const segs = (nextSegMap ? nextSegMap[mid] : null) ?? s.timelineSegmentsByMessage?.[mid]
      if (segs && segs.length > 0) {
        let segTarget = -1
        for (let i = segs.length - 1; i >= 0; i--) {
          const seg = segs[i]
          if (seg.kind === 'tool' && seg.tool.result == null && seg.tool.error == null) {
            segTarget = i
            break
          }
        }
        if (segTarget >= 0) {
          const nextSegs = [...segs]
          const prevSeg = nextSegs[segTarget]
          nextSegs[segTarget] = {
            ...prevSeg,
            tool: {
              ...prevSeg.tool,
              liveOutput: (prevSeg.tool.liveOutput || "") + chunk.text,
              ...(chunk.done ? { liveOutputDone: true } : {}),
            },
          }
          if (!nextSegMap) nextSegMap = { ...s.timelineSegmentsByMessage }
          nextSegMap[mid] = nextSegs
        }
      }
    }
    if (!nextMap && !nextSegMap) return s
    return {
      ...(nextMap ? { toolCallsByMessage: nextMap } : {}),
      ...(nextSegMap ? { timelineSegmentsByMessage: nextSegMap } : {}),
    }
  })
}

export function ensureToolStreamListener() {
  if (_toolStreamListenerInstalled) return
  _toolStreamListenerInstalled = true
  window.electronAPI.chat.onToolStream?.(({ messageId, text, done }) => {
    if (!messageId) return
    const cur = _pendingToolStreams[messageId]
    if (cur) {
      cur.text += text || ""
      cur.done = cur.done || Boolean(done)
    } else {
      _pendingToolStreams[messageId] = { text: text || "", done: Boolean(done) }
    }
    if (done) {
      if (_toolStreamRaf) { cancelAnimationFrame(_toolStreamRaf); _toolStreamRaf = 0 }
      flushToolStreamUpdates()
      return
    }
    if (!_toolStreamRaf) {
      _toolStreamRaf = requestAnimationFrame(() => {
        _toolStreamRaf = 0
        flushToolStreamUpdates()
      })
    }
  })
}

// Loop state listener

export function ensureLoopStateListener() {
  if (_loopStateListenerInstalled) return
  _loopStateListenerInstalled = true
  window.electronAPI.chat.onToolLoopStart?.(({ sessionId }) => {
    getStore().setState((s) => {
      const next = new Set(s.loopingSessions)
      next.add(sessionId)
      return { loopingSessions: next }
    })
  })
  window.electronAPI.chat.onToolLoopEnd?.(({ sessionId }) => {
    getStore().setState((s) => {
      const next = new Set(s.loopingSessions)
      next.delete(sessionId)
      return { loopingSessions: next }
    })
  })
}

// Live usage listener (chat:usage — tool turns). The payload carries the
// loop-accumulated totals; recordUsageEvent computes the per-round delta so
// multiple rounds within one turn sum correctly. Also tracks cumulative prompt
// cache tokens and rolling output throughput on SessionUsage.
export function ensureUsageListener() {
  if (_usageListenerInstalled) return
  _usageListenerInstalled = true
  window.electronAPI.chat.onUsage?.(({ sessionId, messageId, inputTokens, outputTokens, costUsd, cacheReadTokens, cacheWriteTokens, tokensPerSec }) => {
    const prevUsage = sessionId ? getStore().getState().usageBySession[sessionId] : undefined
    const prevCacheRead = prevUsage?.cacheReadTokens || 0
    const prevCacheWrite = prevUsage?.cacheWriteTokens || 0
    const prevTps = prevUsage?.lastTokensPerSec

    getStore().getState().recordUsageEvent(sessionId, messageId, inputTokens, outputTokens, costUsd)

    if (!sessionId) return
    const curCacheRead = Math.max(0, Number(cacheReadTokens) || 0)
    const curCacheWrite = Math.max(0, Number(cacheWriteTokens) || 0)
    const turnPrev = messageId
      ? (_lastCacheByTurn.get(messageId) || { cacheRead: 0, cacheWrite: 0 })
      : { cacheRead: 0, cacheWrite: 0 }
    const dCacheRead = Math.max(0, curCacheRead - turnPrev.cacheRead)
    const dCacheWrite = Math.max(0, curCacheWrite - turnPrev.cacheWrite)
    if (messageId) {
      if (_lastCacheByTurn.size >= MAX_CACHE_TURN_TRACK && !_lastCacheByTurn.has(messageId)) {
        const oldest = _lastCacheByTurn.keys().next().value
        if (oldest !== undefined) _lastCacheByTurn.delete(oldest)
      }
      _lastCacheByTurn.set(messageId, {
        cacheRead: Math.max(turnPrev.cacheRead, curCacheRead),
        cacheWrite: Math.max(turnPrev.cacheWrite, curCacheWrite),
      })
    }

    const nextCacheRead = prevCacheRead + dCacheRead
    const nextCacheWrite = prevCacheWrite + dCacheWrite
    const validTps = typeof tokensPerSec === 'number' && Number.isFinite(tokensPerSec) && tokensPerSec > 0
      ? Math.round(tokensPerSec * 10) / 10
      : prevTps

    if (nextCacheRead > 0 || nextCacheWrite > 0 || validTps != null) {
      getStore().setState((s) => {
        const base = s.usageBySession[sessionId] || { turns: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 }
        return {
          usageBySession: {
            ...s.usageBySession,
            [sessionId]: {
              ...base,
              ...(nextCacheRead > 0 ? { cacheReadTokens: nextCacheRead } : {}),
              ...(nextCacheWrite > 0 ? { cacheWriteTokens: nextCacheWrite } : {}),
              ...(validTps != null ? { lastTokensPerSec: validTps } : {}),
            },
          },
        }
      })
    }
  })
}

// Task listeners

let _taskListenerInstalled = false

export function ensureTaskListeners() {
  if (_taskListenerInstalled) return
  const api = taskApi()
  if (!api) return
  _taskListenerInstalled = true
  const upsert = (patch: Partial<TaskInfo> & { id: number }) => getStore().getState().upsertTask(patch)
  api.onStarted((task) => {
    if (!task || typeof task.id !== "number") return
    upsert({ ...task, lastProgress: null })
  })
  api.onProgress(({ taskId, type, payload }) => {
    // Pause/resume carry a dedicated event type so the task row's status
    // stays in sync across every mount (TaskPanel's optimistic flip is a
    // fallback, not the source of truth).
    if (type === "paused") {
      upsert({ id: taskId, status: "paused", lastProgress: taskProgressText(type, payload) })
      return
    }
    if (type === "resumed") {
      upsert({ id: taskId, status: "running", lastProgress: taskProgressText(type, payload) })
      return
    }
    const text = taskProgressText(type, payload)
    if (!text) return
    upsert({ id: taskId, lastProgress: text })
  })
  api.onDone(({ taskId, sessionId, finalContent }) => {
    upsert({ id: taskId, sessionId, status: "done", finalContent })
  })
  api.onCancelled(({ taskId }) => {
    upsert({ id: taskId, status: "cancelled" })
  })
  api.onError(({ taskId, error }) => {
    upsert({ id: taskId, status: "error", error })
  })
}

// Turn summary & feedback listeners

export function ensureTurnSummaryListener() {
  if (_turnSummaryListenerInstalled) return
  _turnSummaryListenerInstalled = true
  window.electronAPI.chat.onTurnSummary?.(({ messageId, fileSummary }) => {
    if (!messageId || !fileSummary) return
    getStore().getState().setFileSummaryForMessage(messageId, fileSummary)
  })
}

export function ensureMemorySavedListener() {
  if (_memorySavedListenerInstalled) return
  _memorySavedListenerInstalled = true
  window.electronAPI.chat.onMemorySaved?.((payload) => {
    const count = payload.total || payload.added || 1
    const msg = payload.text || t('memory.saved_toast', String(count))
    getStore().getState().triggerToast(msg, 'success')
  })
}

export function ensureSkillPatchedListener() {
  if (_skillPatchedListenerInstalled) return
  _skillPatchedListenerInstalled = true
  window.electronAPI.chat.onSkillPatched?.((payload) => {
    const msg = payload.text || t('skill.patched_toast', payload.skillName || '')
    getStore().getState().triggerToast(msg, 'info')
  })
}

let _memoryHitsListenerInstalled = false
export function ensureMemoryHitsListener() {
  if (_memoryHitsListenerInstalled) return
  _memoryHitsListenerInstalled = true
  window.electronAPI.chat.onMemoryHits?.(({ messageId, hits }) => {
    if (!messageId || !Array.isArray(hits)) return
    getStore().getState().setMemoryHitsForMessage(messageId, hits)
  })
}

let _distillableWorkflowListenerInstalled = false
export function ensureDistillableWorkflowListener() {
  if (_distillableWorkflowListenerInstalled) return
  _distillableWorkflowListenerInstalled = true
  window.electronAPI.chat.onDistillableWorkflow?.(({ sessionId, topic, clusterIds }) => {
    if (!sessionId) return
    getStore().getState().setDistillProposalForSession(sessionId, { topic, clusterIds })
  })
}

let _questionListenerInstalled = false
export function ensureQuestionListener() {
  if (_questionListenerInstalled) return
  _questionListenerInstalled = true
  window.electronAPI.chat.onQuestion?.((payload: any) => {
    if (!payload || !payload.reqId) return
    getStore().setState((s) => {
      if (s.pendingQuestions.some((q) => q.reqId === payload.reqId)) return s
      return { pendingQuestions: [...s.pendingQuestions, payload] }
    })
  })
  window.electronAPI.chat.onQuestionExpired?.(({ reqId }: { reqId: string }) => {
    if (!reqId) return
    getStore().setState((s) => ({
      pendingQuestions: s.pendingQuestions.filter((q) => q.reqId !== reqId),
    }))
  })
}

let _permissionListenerInstalled = false
export function ensurePermissionListener() {
  if (_permissionListenerInstalled) return
  _permissionListenerInstalled = true
  window.electronAPI.chat.onPermissionRequest?.((payload: any) => {
    if (!payload || !payload.reqId) return
    getStore().setState((s) => {
      if (s.permissionRequests.some((r) => r.reqId === payload.reqId)) return s
      return { permissionRequests: [...s.permissionRequests, payload] }
    })
  })
  window.electronAPI.chat.onPermissionExpired?.(({ reqId }: { reqId: string }) => {
    if (!reqId) return
    getStore().setState((s) => ({
      permissionRequests: s.permissionRequests.filter((r) => r.reqId !== reqId),
    }))
  })
}

let _sessionCwdListenerInstalled = false
export function ensureSessionCwdListener() {
  if (_sessionCwdListenerInstalled) return
  _sessionCwdListenerInstalled = true
  window.electronAPI.session?.onCwdChanged?.(({ sessionId, cwd }: { sessionId: number; cwd: string }) => {
    if (!sessionId || !cwd) return
    const st = getStore()
    st.setState((s) => ({
      sessions: s.sessions.map((sess) => (sess.id === sessionId ? { ...sess, cwd } : sess)),
      sessionConfigs: {
        ...s.sessionConfigs,
        [sessionId]: { ...s.sessionConfigs[sessionId], workspace: cwd },
      },
    }))
    try {
      const isCaseInsensitive = typeof navigator !== 'undefined' && /win|mac/i.test(navigator.platform || navigator.userAgent)
      const samePath = (a: string, b: string) => (isCaseInsensitive ? a.toLowerCase() === b.toLowerCase() : a === b)
      const raw = localStorage.getItem('aether:recent_cwds')
      const prev: string[] = raw ? JSON.parse(raw) : []
      const next = [cwd, ...prev.filter((p) => p && !samePath(p, cwd))].slice(0, 8)
      localStorage.setItem('aether:recent_cwds', JSON.stringify(next))
    } catch {}
    if (st.getState().currentSessionId === sessionId) {
      st.getState().loadWorkspaceSoul?.(cwd)
    }
  })
}

// All listeners

export function ensureAllListeners() {
  ensureChunkListener()
  ensureToolCallListener()
  ensurePlanStepListener()
  ensurePlanSnapshotListener()
  ensureStatusListener()
  ensureHabitSuggestionListener()
  ensureTodoListener()
  ensureSubagentListener()
  ensureThinkingListener()
  ensureToolStreamListener()
  ensureLoopStateListener()
  ensureUsageListener()
  ensureTurnSummaryListener()
  ensureMemorySavedListener()
  ensureMemoryHitsListener()
  ensureDistillableWorkflowListener()
  ensureSkillPatchedListener()
  ensureTaskListeners()
  ensureQuestionListener()
  ensurePermissionListener()
  ensureSessionCwdListener()
}