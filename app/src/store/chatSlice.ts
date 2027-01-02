function ensureAllChatListeners() {
  ensureChunkListener()
  ensureToolCallListener()
  ensurePlanStepListener()
  ensurePlanSnapshotListener()
  ensureStatusListener()
  ensureTodoListener()
  ensureSubagentListener()
  ensureThinkingListener()
  ensureLoopStateListener()
  ensureUsageListener()
  ensureTurnSummaryListener()
}

import type { StateCreator } from "zustand"
import type { Message } from "@/types"
import type { AppState, AgentMode } from "./types"
import { decodeDataUrlText } from "./types"
import { t } from "@/utils/i18n"
import { chooseCodeFence, composePromptWithSnippets } from "@/utils/exportMarkdown"
import { loadQueuedMessages, saveQueuedMessages, computeTokensPerSec } from "@/utils/composerHistory"
import log from "@/utils/logger"
import { ensureChunkListener, ensureToolCallListener, ensurePlanStepListener, ensurePlanSnapshotListener, ensureStatusListener, ensureTodoListener, ensureSubagentListener, ensureThinkingListener, ensureLoopStateListener, ensureUsageListener, ensureTurnSummaryListener, setStoppingSessionId } from "./listeners"

interface ChatUndoSnapshot {
  sessionId: number
  messages: Message[]
  toolCallsByMessage: Record<number, any>
  planStepsByMessage: Record<number, any>
  todosByMessage: Record<number, any>
  planSnapshotsByMessage: Record<number, any>
  subagentsByMessage: Record<number, any>
  thinkingBlocksByMessage: Record<number, any>
  thinkingDurationsByMessage: Record<number, any>
  thinkingStartsByMessage: Record<number, any>
  thinkingActiveByMessage: Record<number, any>
  timelineSegmentsByMessage: Record<number, any>
  statusLinesByMessage: Record<number, any>
  fileSummariesByMessage: Record<number, any>
}

const _injectedMsgIds = new Set<number>()
const _undoStack: ChatUndoSnapshot[] = []
const _redoStack: ChatUndoSnapshot[] = []
const UNDO_STACK_LIMIT = 50
/** Push a pre-mutation snapshot; a new mutation clears the redo chain. */
function pushUndo(sessionId: number, messages: Message[], clearRedo = true, extra?: any) {
  _undoStack.push({
    sessionId,
    messages: [...messages],
    toolCallsByMessage: { ...(extra?.toolCallsByMessage || {}) },
    planStepsByMessage: { ...(extra?.planStepsByMessage || {}) },
    todosByMessage: { ...(extra?.todosByMessage || {}) },
    planSnapshotsByMessage: { ...(extra?.planSnapshotsByMessage || {}) },
    subagentsByMessage: { ...(extra?.subagentsByMessage || {}) },
    thinkingBlocksByMessage: { ...(extra?.thinkingBlocksByMessage || {}) },
    thinkingDurationsByMessage: { ...(extra?.thinkingDurationsByMessage || {}) },
    thinkingStartsByMessage: { ...(extra?.thinkingStartsByMessage || {}) },
    thinkingActiveByMessage: { ...(extra?.thinkingActiveByMessage || {}) },
    timelineSegmentsByMessage: { ...(extra?.timelineSegmentsByMessage || {}) },
    statusLinesByMessage: { ...(extra?.statusLinesByMessage || {}) },
    fileSummariesByMessage: { ...(extra?.fileSummariesByMessage || {}) },
  })
  if (_undoStack.length > UNDO_STACK_LIMIT) _undoStack.shift()
  if (clearRedo) _redoStack.length = 0
}

function clearStreaming(sid: number | null) {
  return (s: AppState): Partial<AppState> => {
    const next = { ...s.streamingBySession }
    const mid = sid != null ? next[sid]?.messageId : null
    if (sid != null) delete next[sid]
    const nextThinkingActive = { ...s.thinkingActiveByMessage }
    if (mid != null) delete nextThinkingActive[mid]
    const nextTurnStarts = { ...s.turnStartsBySession }
    if (sid != null) delete nextTurnStarts[sid]
    return {
      streamingBySession: next,
      turnStartsBySession: nextTurnStarts,
      sending: Object.keys(next).length > 0,
      thinkingActiveByMessage: nextThinkingActive,
    }
  }
}

function normalizeLoadedMessages(messages: Message[]): Message[] {
  for (const m of messages) {
    if ((m as any).attachment && typeof (m as any).attachment === 'string') {
      try {
        m.attachment = JSON.parse((m as any).attachment)
      } catch {}
    }
  }
  return messages
}

function sameMessageContent(a: Message, b: Message): boolean {
  if (a === b) return true
  if (
    a.id !== b.id ||
    a.session_id !== b.session_id ||
    a.role !== b.role ||
    a.content !== b.content ||
    a.status !== b.status ||
    a.error_message !== b.error_message ||
    a.thinking_content !== b.thinking_content ||
    a.thinking_duration_ms !== b.thinking_duration_ms ||
    a.timeline_segments !== b.timeline_segments ||
    a.memory_hits !== b.memory_hits ||
    a.file_summary !== b.file_summary ||
    a.model_used !== b.model_used ||
    a.latency_ms !== b.latency_ms ||
    a.token_count !== b.token_count ||
    a.arena_model !== b.arena_model
  ) {
    return false
  }
  const attA = (a as any).attachment
  const attB = (b as any).attachment
  if (attA === attB) return true
  try {
    return JSON.stringify(attA ?? null) === JSON.stringify(attB ?? null)
  } catch {
    return false
  }
}

/**
 * Reconcile incoming DB messages against current store messages, preserving
 * exact object references for unchanged items so React.memo(MessageBubble)
 * skips re-rendering historical bubbles on focus sync or stream completion.
 */
export function reconcileMessages(
  prev: Message[],
  incomingRaw: Message[]
): { messages: Message[]; changed: boolean } {
  const incoming = normalizeLoadedMessages(incomingRaw)
  if (prev.length === 0 && incoming.length === 0) {
    return { messages: prev, changed: false }
  }
  const prevById = new Map<number, Message>()
  for (const m of prev) prevById.set(m.id, m)

  let changed = prev.length !== incoming.length
  const merged = incoming.map((m, i) => {
    const existing = prevById.get(m.id)
    if (existing && sameMessageContent(existing, m)) {
      if (prev[i] !== existing) changed = true
      return existing
    }
    changed = true
    return m
  })
  return { messages: changed ? merged : prev, changed }
}

function recordReturnUsageWithTelemetry(
  set: (fn: (s: AppState) => Partial<AppState> | AppState) => void,
  get: () => AppState,
  sessionId: number,
  messageId: number,
  usage: {
    prompt_tokens?: number
    completion_tokens?: number
    cost?: number
    cache_read_tokens?: number
    cache_creation_tokens?: number
    latency_ms?: number
  }
) {
  const prevUsage = get().usageBySession[sessionId]
  const turnStart = get().turnStartsBySession?.[sessionId]
  get().recordReturnUsage(sessionId, messageId, usage)

  const elapsedMs = typeof usage.latency_ms === 'number' && usage.latency_ms > 0
    ? usage.latency_ms
    : (turnStart ? Date.now() - turnStart : 0)
  const nextTps = computeTokensPerSec(Number(usage.completion_tokens) || 0, elapsedMs) ?? prevUsage?.lastTokensPerSec
  const nextCacheRead = (prevUsage?.cacheReadTokens || 0) + Math.max(0, Number(usage.cache_read_tokens) || 0)
  const nextCacheWrite = (prevUsage?.cacheWriteTokens || 0) + Math.max(0, Number(usage.cache_creation_tokens) || 0)

  if (nextCacheRead > 0 || nextCacheWrite > 0 || nextTps != null) {
    set((s) => {
      const base = s.usageBySession[sessionId]
      if (!base) return s
      return {
        usageBySession: {
          ...s.usageBySession,
          [sessionId]: {
            ...base,
            ...(nextCacheRead > 0 ? { cacheReadTokens: nextCacheRead } : {}),
            ...(nextCacheWrite > 0 ? { cacheWriteTokens: nextCacheWrite } : {}),
            ...(nextTps != null ? { lastTokensPerSec: nextTps } : {}),
          },
        },
      }
    })
  }
}

export const createChatSlice: StateCreator<AppState, [], [], Partial<AppState>> = (set, get) => ({
  chatMode: "normal",
  sending: false,
  turnStartsBySession: {},
  turnDurationsByMessage: {},
  toolCallsByMessage: {},
  planStepsByMessage: {},
  todosByMessage: {},
  planSnapshotsByMessage: {},
  subagentsByMessage: {},
  thinkingBlocksByMessage: {},
  thinkingDurationsByMessage: {},
  thinkingStartsByMessage: {},
  thinkingActiveByMessage: {},
  timelineSegmentsByMessage: {},
  statusLinesByMessage: {},
  fileSummariesByMessage: {},
  memoryHitsByMessage: {},
  setMemoryHitsForMessage: (messageId, hits) => {
    set((s) => ({
      memoryHitsByMessage: { ...s.memoryHitsByMessage, [messageId]: hits },
    }))
  },
  distillProposalBySession: {},
  setDistillProposalForSession: (sessionId, proposal) => {
    set((s) => ({
      distillProposalBySession: { ...s.distillProposalBySession, [sessionId]: proposal },
    }))
  },
  dismissDistillProposal: (sessionId) => {
    set((s) => {
      const next = { ...s.distillProposalBySession }
      delete next[sessionId]
      return { distillProposalBySession: next }
    })
  },
  setFileSummaryForMessage: (messageId, summary) => {
    set((s) => ({
      fileSummariesByMessage: summary
        ? { ...s.fileSummariesByMessage, [messageId]: summary }
        : (() => {
            const { [messageId]: _, ...rest } = s.fileSummariesByMessage
            return rest
          })(),
    }))
  },
  contextBudgetText: null,
  pendingQuestions: [],
  permissionRequests: [],
  proposedHabits: [],
  queuedMessages: (() => {
    return loadQueuedMessages()
  })(),
  queuePaused: loadQueuedMessages().length > 0,
  loopingSessions: new Set<number>(),
  thinkingEnabled: true,
  effortLevel: 'medium',
  agentMode: 'act',
  sessionStatusById: {},
  clearSessionStatus: (sessionId) => set((s) => {
    if (!s.sessionStatusById[sessionId]) return s
    const next = { ...s.sessionStatusById }
    delete next[sessionId]
    return { sessionStatusById: next }
  }),
  pendingJumpTarget: null,
  setPendingJumpTarget: (target) => set({ pendingJumpTarget: target }),
  modelSuggestion: null as ModelSuggestion | null,
  messageSearchQuery: "",

  setChatMode: (mode) => {
    set({ chatMode: mode })
    if (mode !== "arena") {
      set({ arenaVoted: false, arenaVoteWinnerId: null, arenaVoteWinnerVariant: null, arenaCancelled: false, arenaResults: [], arenaResultsSessionId: null, arenaPending: 0, arenaError: null })
    }
    if (mode === "arena" && !get().currentSessionId) {
      get().createSession().catch(() => {})
    }
  },

  setMessageSearchQuery: (q) => set({ messageSearchQuery: q }),

  setAgentMode: (v) => set({ agentMode: v }),

  setEffortLevel: (v) => set({ effortLevel: v }),

  setThinkingEnabled: (v) => set({ thinkingEnabled: v }),

  refreshModelSuggestion: async () => {
    const { currentSessionId, messages } = get()
    if (currentSessionId == null) return
    const lastUserMsg = [...messages].reverse().find(m => m.role === "user")
    if (!lastUserMsg) return
    try {
      const result = await window.electronAPI.model.suggest({ sessionId: currentSessionId, userMessage: lastUserMsg.content })
      if (result && result.suggestedModelId != null) {
        set({ modelSuggestion: { suggestedModelId: result.suggestedModelId, reason: result.reason, reasonParts: result.reasonParts, confidence: result.confidence } })
      }
    } catch (err) {
      log.warn("refreshModelSuggestion failed:", err)
    }
  },

  sendMessage: async (content, attachments, overrides?: { agentMode?: AgentMode; targetSessionId?: number; throwOnError?: boolean; modelId?: number | null; effortLevel?: any; thinkingEnabled?: boolean | null }) => {
    const { currentSessionId, agentMode, effortLevel, thinkingEnabled, maxTokens, temperature, topP, systemPrefix, chatMode } = get()
    const targetSessionId = overrides?.targetSessionId ?? currentSessionId
    const effMode = overrides?.agentMode ?? agentMode
    const effEffort = overrides?.effortLevel ?? effortLevel
    const effThinking = typeof overrides?.thinkingEnabled === 'boolean' ? overrides.thinkingEnabled : thinkingEnabled
    const cfg = targetSessionId ? get().sessionConfigs[targetSessionId] : null
    let modelId = overrides?.modelId ?? cfg?.modelId
    if (!modelId) {
      const enabledProviders = (await window.electronAPI.provider.list()).filter(p => p.enabled)
      if (enabledProviders.length > 0 && targetSessionId) {
        const providerId = enabledProviders[0].id
        const models = await window.electronAPI.model.list(providerId)
        const primary = models.find(m => m.is_primary) || models[0]
        modelId = primary?.id
        if (modelId) {
          const newCfg = { providerId, modelId, personaId: cfg?.personaId || null }
          await window.electronAPI.session.setConfig(targetSessionId, newCfg)
          set((s) => ({ sessionConfigs: { ...s.sessionConfigs, [targetSessionId]: newCfg } }))
          get().loadModels(providerId)
        }
      }
    }
    if (!targetSessionId || !modelId) {
      log.warn("sendMessage: no session or model configured")
      const errMsg = !targetSessionId
        ? t('chat.error.no_session', '请先新建或选择一个会话')
        : t('chat.error.no_model', '未配置可用模型，请先在「设置 - 模型与路由」中添加服务商或模型')
      if (overrides?.throwOnError) {
        throw new Error(!targetSessionId ? "No active session selected" : "No model configured")
      }
      get().triggerToast(errMsg, 'warning')
      return
    }

    let finalContent = content
    const imageAttachments: { name: string; mime: string; dataUrl: string }[] = []
    const firstAttachment = attachments && attachments.length > 0 ? attachments[0] : null
    if (attachments && attachments.length > 0) {
      const textBlocks: string[] = []
      for (const a of attachments) {
        if (a.kind === "image" && a.dataUrl) {
          imageAttachments.push({ name: a.name, mime: a.mime, dataUrl: a.dataUrl })
        } else if (a.kind === "text" && a.dataUrl) {
          const text = decodeDataUrlText(a.dataUrl)
          const fence = chooseCodeFence(text)
          textBlocks.push("[File: " + a.name + "]:\n" + fence + "\n" + text + "\n" + fence)
        }
      }
      if (textBlocks.length > 0) {
        finalContent = textBlocks.join("\n\n") + (content ? "\n\n" + content : "")
      }
    }

    const tempUserMsg: Message = {
      id: Date.now(), session_id: targetSessionId, role: "user",
      content: finalContent, model_used: null, provider_used: null,
      token_count: null, latency_ms: null,
      status: "success", error_message: null,
      created_at: new Date().toISOString(),
      attachment: firstAttachment ? {
        name: firstAttachment.name,
        mime: firstAttachment.mime,
        kind: imageAttachments.length > 0 ? "image" : firstAttachment.kind,
        ...(imageAttachments.length === 0 && firstAttachment.kind === "image" ? { preview: firstAttachment.dataUrl } : {}),
        all: imageAttachments.map(img => ({ name: img.name, preview: img.dataUrl })),
      } : null,
    }

    const nowIso = new Date().toISOString()
    set((s) => {
      const nextStatus = s.sessionStatusById[targetSessionId]
        ? (() => { const copy = { ...s.sessionStatusById }; delete copy[targetSessionId]; return copy })()
        : s.sessionStatusById
      return {
        sending: true,
        streamingBySession: { ...s.streamingBySession, [targetSessionId]: { content: "", messageId: null } },
        turnStartsBySession: { ...s.turnStartsBySession, [targetSessionId]: Date.now() },
        sessionStatusById: nextStatus,
        ...(s.currentSessionId === targetSessionId ? { messages: [...s.messages, tempUserMsg] } : {}),
        sessions: s.sessions.some((sess) => sess.id === targetSessionId)
          ? s.sessions.map((sess) =>
              sess.id === targetSessionId
                ? { ...sess, last_message: finalContent.slice(0, 200), updated_at: nowIso }
                : sess
            )
          : s.sessions,
      }
    })
    ensureAllChatListeners()
    get().resetTurnUsage(targetSessionId)

    try {
      const result = await window.electronAPI.chat.send({
        sessionId: targetSessionId,
        content: finalContent,
        modelId,
        mode: chatMode,
        personaId: cfg?.personaId ?? null,
        attachments: imageAttachments,
        useTools: effMode !== "off",
        agentMode: effMode === "off" ? "act" : effMode,
        effortLevel: effEffort, thinkingEnabled: effThinking,
        genParams: { maxTokens, temperature, topP },
        systemPrefix,
        })
      if (result?.modelSuggestion) set({ modelSuggestion: result.modelSuggestion })
      // Non-tool turns report usage in the chat.send result; fold it into the
      // same accumulator (tool turns arrive via chat:usage events instead).
      if (result?.usage && result.messageId) {
        recordReturnUsageWithTelemetry(set, get, targetSessionId, result.messageId, result.usage)
      }
      if (overrides?.throwOnError) {
        if (result?.error) {
          throw new Error(result.error)
        }
        if (!result?.queued && !result?.aborted && !(Number(result?.messageId) > 0)) {
          throw new Error('Send failed')
        }
      } else if (result?.error) {
        set((s) => ({
          ...clearStreaming(targetSessionId)(s),
          sessionStatusById: { ...s.sessionStatusById, [targetSessionId]: 'error' },
        }))
        get().triggerToast(result.error, 'error')
      }
    } catch (err) {
      log.error("[Aether] chat.send FAILED:", err)
      set((s) => ({
        ...clearStreaming(targetSessionId)(s),
        ...(overrides?.throwOnError ? {} : { sessionStatusById: { ...s.sessionStatusById, [targetSessionId]: 'error' } }),
      }))
      log.error("chat error", err)
      if (overrides?.throwOnError) {
        throw err
      }
      get().triggerToast((err as Error)?.message || t('chat.error.send_failed', '发送失败，请检查模型或网络配置'), 'error')
    }
  },

  stopGeneration: async () => {
    const st0 = get()
    const sid0 = st0.currentSessionId
    if (st0.queuedMessages.length > 0) {
      set({ queuePaused: true })
    }
    const preservedContent = (sid0 ? st0.streamingBySession[sid0]?.content : "") ?? ""
    const preservedMsgId = sid0 ? st0.streamingBySession[sid0]?.messageId : null
    const preservedTurnStart = sid0 ? st0.turnStartsBySession?.[sid0] : undefined
    if (preservedMsgId != null) {
      set((s) => {
        const nextThinking = s.thinkingActiveByMessage?.[preservedMsgId]
          ? (() => { const n = { ...s.thinkingActiveByMessage }; delete n[preservedMsgId]; return n })()
          : s.thinkingActiveByMessage
        const nextDurations = preservedTurnStart != null && s.turnDurationsByMessage?.[preservedMsgId] == null
          ? { ...s.turnDurationsByMessage, [preservedMsgId]: Math.max(1, Date.now() - preservedTurnStart) }
          : s.turnDurationsByMessage
        return {
          thinkingActiveByMessage: nextThinking,
          turnDurationsByMessage: nextDurations,
        }
      })
    }
    setStoppingSessionId(sid0)
    try {
      if (sid0) await window.electronAPI.chat.stop(sid0)
      // Stop ONLY the current session's arena run. Passing undefined would hit the
      // main-process "abort all" branch and kill every concurrent arena session.
      if (sid0) await window.electronAPI.arena.stop(sid0).catch(() => {})

      const current = get().currentSessionId
      if (!current) return

      try {
        const rawMessages = await window.electronAPI.message.list(current)
        const messages = normalizeLoadedMessages(rawMessages)
        if (get().currentSessionId === current) {
          const dbAssistant = preservedMsgId != null
            ? messages.find(m => m.id === preservedMsgId && m.role === "assistant")
            : [...messages].reverse().find(m => m.session_id === current && m.role === "assistant")
          if (dbAssistant && dbAssistant.content) {
            set({ messages })
          } else if (preservedContent) {
            const filtered = preservedMsgId != null
              ? messages.filter(m => m.id !== preservedMsgId)
              : messages
            const tempAssistant: Message = {
              id: preservedMsgId ?? Date.now(),
              session_id: current,
              role: "assistant",
              content: preservedContent,
              model_used: null, provider_used: null,
              token_count: null, latency_ms: null,
              status: "aborted", error_message: null,
              created_at: new Date().toISOString(),
            }
            set({ messages: [...filtered, tempAssistant] })
          } else {
            set({ messages })
          }
        }
      } catch {}
    } finally {
      setStoppingSessionId(null)
    }
    set(clearStreaming(sid0))
  },

  continueMessage: async () => {
    const { currentSessionId, messages } = get()
    if (!currentSessionId) return
    const lastAborted = [...messages].reverse().find(
      m => m.session_id === currentSessionId && m.role === "assistant" && m.status === "aborted"
    )
    if (!lastAborted) return
    get().sendMessage("继续")
  },

  regenerate: async (messageId?: number) => {
    const { currentSessionId, messages, agentMode, effortLevel, thinkingEnabled, maxTokens, temperature, topP, systemPrefix } = get()
    const cfg = currentSessionId ? get().sessionConfigs[currentSessionId] : null
    const activeModelId = cfg?.modelId
    if (!currentSessionId || !activeModelId || messages.length < 2) {
      if (currentSessionId && !activeModelId) {
        get().triggerToast(t('chat.error.no_model', '未配置可用模型，请先在「设置 - 模型与路由」中添加服务商或模型'), 'warning')
      }
      return
    }
    let searchFrom = messages.length - 1
    if (messageId != null) {
      const targetIdx = messages.findIndex(m => m.id === messageId)
      if (targetIdx >= 0) searchFrom = targetIdx
    }
    let userIdx = -1
    for (let i = searchFrom; i >= 0; i--) {
      if (messages[i].role === "user") { userIdx = i; break }
    }
    if (userIdx < 0) return
    const targetUserMsg = messages[userIdx]
    const removedMsgs = messages.slice(userIdx + 1)
    if (removedMsgs.length === 0) return
    const hasLaterUser = removedMsgs.some(m => m.role === "user")
    pushUndo(currentSessionId, messages, true, get())
    if (hasLaterUser) {
      await window.electronAPI.message?.deleteAfter?.(currentSessionId, targetUserMsg.id)
      if (get().currentSessionId !== currentSessionId) return
    }
    const dropIds = new Set(removedMsgs.map(m => m.id))
    const omitDropped = <T>(rec: Record<number, T>): Record<number, T> => {
      const next: Record<number, T> = {}
      for (const [k, v] of Object.entries(rec)) {
        if (!dropIds.has(Number(k))) next[Number(k)] = v
      }
      return next
    }
    set((s) => ({
      ...(s.currentSessionId === currentSessionId ? { messages: messages.slice(0, userIdx + 1) } : {}),
      streamingBySession: { ...s.streamingBySession, [currentSessionId]: { content: "", messageId: null } },
      turnStartsBySession: { ...s.turnStartsBySession, [currentSessionId]: Date.now() },
      toolCallsByMessage: omitDropped(s.toolCallsByMessage),
      planStepsByMessage: omitDropped(s.planStepsByMessage),
      todosByMessage: omitDropped(s.todosByMessage),
      thinkingBlocksByMessage: omitDropped(s.thinkingBlocksByMessage),
      thinkingDurationsByMessage: omitDropped(s.thinkingDurationsByMessage),
      thinkingStartsByMessage: omitDropped(s.thinkingStartsByMessage),
      thinkingActiveByMessage: omitDropped(s.thinkingActiveByMessage),
      timelineSegmentsByMessage: omitDropped(s.timelineSegmentsByMessage),
      statusLinesByMessage: omitDropped(s.statusLinesByMessage),
      planSnapshotsByMessage: omitDropped(s.planSnapshotsByMessage),
      subagentsByMessage: omitDropped(s.subagentsByMessage),
      fileSummariesByMessage: omitDropped(s.fileSummariesByMessage),
    }))
    ensureAllChatListeners()
    try {
      const result = await window.electronAPI.chat.send({
        sessionId: currentSessionId, content: targetUserMsg.content, modelId: activeModelId, regenerate: true,
        personaId: cfg?.personaId ?? null,
        useTools: agentMode !== "off",
        agentMode: agentMode === "off" ? "act" : agentMode,
        effortLevel, thinkingEnabled,
        genParams: { maxTokens, temperature, topP },
        systemPrefix,
      })
      // Regenerated turns count toward cost too — same non-tool usage path.
      if (result?.usage && result.messageId) {
        recordReturnUsageWithTelemetry(set, get, currentSessionId, result.messageId, result.usage)
      }
    } catch (err) {
      set(clearStreaming(currentSessionId))
      log.error("regenerate error:", err)
      get().triggerToast((err as Error)?.message || t('chat.error.send_failed', '重新生成失败，请检查模型或网络配置'), 'error')
    }
  },

  editLastUserMessage: () => {
    const { currentSessionId, messages } = get()
    if (!currentSessionId) return
    const userMsgs = messages.filter(m => m.session_id === currentSessionId && m.role === 'user')
    if (userMsgs.length === 0) return
    const lastUser = userMsgs[userMsgs.length - 1]
    // Push current state to undo stack before editing
    pushUndo(currentSessionId, messages, true, get())
    // Dispatch a custom event that ChatInput listens for
    window.dispatchEvent(new CustomEvent('aether:edit-last-user', { detail: { content: lastUser.content } }))
  },

  undoLastEdit: () => {
    const { currentSessionId, messages } = get()
    if (!currentSessionId) return
    // Find the last undo entry for this session
    for (let i = _undoStack.length - 1; i >= 0; i--) {
      if (_undoStack[i].sessionId === currentSessionId) {
        const entry = _undoStack.splice(i, 1)[0]
        _redoStack.push({
          sessionId: currentSessionId,
          messages: [...messages],
          toolCallsByMessage: { ...get().toolCallsByMessage },
          planStepsByMessage: { ...get().planStepsByMessage },
          todosByMessage: { ...get().todosByMessage },
          planSnapshotsByMessage: { ...get().planSnapshotsByMessage },
          subagentsByMessage: { ...get().subagentsByMessage },
          thinkingBlocksByMessage: { ...get().thinkingBlocksByMessage },
          thinkingDurationsByMessage: { ...get().thinkingDurationsByMessage },
          thinkingStartsByMessage: { ...get().thinkingStartsByMessage },
          thinkingActiveByMessage: { ...get().thinkingActiveByMessage },
          timelineSegmentsByMessage: { ...get().timelineSegmentsByMessage },
          statusLinesByMessage: { ...get().statusLinesByMessage },
          fileSummariesByMessage: { ...get().fileSummariesByMessage },
        })
        if (_redoStack.length > UNDO_STACK_LIMIT) _redoStack.shift()
        const curMsgIds = new Set(messages.map((m) => m.id))
        const nextTimeline = { ...get().timelineSegmentsByMessage }
        for (const id of curMsgIds) delete nextTimeline[id]
        for (const m of entry.messages) {
          const saved = entry.timelineSegmentsByMessage?.[m.id]
          if (saved) nextTimeline[m.id] = saved
        }
        set({
          messages: entry.messages,
          toolCallsByMessage: entry.toolCallsByMessage,
          planStepsByMessage: entry.planStepsByMessage,
          todosByMessage: entry.todosByMessage,
          planSnapshotsByMessage: entry.planSnapshotsByMessage,
          subagentsByMessage: entry.subagentsByMessage,
          thinkingBlocksByMessage: entry.thinkingBlocksByMessage,
          thinkingDurationsByMessage: entry.thinkingDurationsByMessage || {},
          thinkingStartsByMessage: entry.thinkingStartsByMessage || {},
          thinkingActiveByMessage: entry.thinkingActiveByMessage || {},
          timelineSegmentsByMessage: nextTimeline,
          statusLinesByMessage: entry.statusLinesByMessage,
          fileSummariesByMessage: entry.fileSummariesByMessage || {},
        })
        return
      }
    }
  },

  redo: () => {
    const { currentSessionId, messages } = get()
    if (!currentSessionId) return
    // Find the last redo entry for this session
    for (let i = _redoStack.length - 1; i >= 0; i--) {
      if (_redoStack[i].sessionId === currentSessionId) {
        const entry = _redoStack.splice(i, 1)[0]
        pushUndo(currentSessionId, messages, false, get())
        const curMsgIds = new Set(messages.map((m) => m.id))
        const nextTimeline = { ...get().timelineSegmentsByMessage }
        for (const id of curMsgIds) delete nextTimeline[id]
        for (const m of entry.messages) {
          const saved = entry.timelineSegmentsByMessage?.[m.id]
          if (saved) nextTimeline[m.id] = saved
        }
        set({
          messages: entry.messages,
          toolCallsByMessage: entry.toolCallsByMessage,
          planStepsByMessage: entry.planStepsByMessage,
          todosByMessage: entry.todosByMessage,
          planSnapshotsByMessage: entry.planSnapshotsByMessage,
          subagentsByMessage: entry.subagentsByMessage,
          thinkingBlocksByMessage: entry.thinkingBlocksByMessage,
          thinkingDurationsByMessage: entry.thinkingDurationsByMessage || {},
          thinkingStartsByMessage: entry.thinkingStartsByMessage || {},
          thinkingActiveByMessage: entry.thinkingActiveByMessage || {},
          timelineSegmentsByMessage: nextTimeline,
          statusLinesByMessage: entry.statusLinesByMessage,
          fileSummariesByMessage: entry.fileSummariesByMessage || {},
        })
        return
      }
    }
  },

  editMessage: async (messageId, newContent) => {
    const { currentSessionId, messages, agentMode, effortLevel, thinkingEnabled, maxTokens, temperature, topP, systemPrefix } = get()
    const cfg = currentSessionId ? get().sessionConfigs[currentSessionId] : null
    const activeModelId = cfg?.modelId
    if (!currentSessionId || !activeModelId) {
      if (currentSessionId && !activeModelId) {
        get().triggerToast(t('chat.error.no_model', '未配置可用模型，请先在「设置 - 模型与路由」中添加服务商或模型'), 'warning')
      }
      return
    }
    const target = messages.find(m => m.id === messageId)
    if (!target || target.role !== "user") return
    const content = newContent.trim()
    if (!content) return
    pushUndo(currentSessionId, messages, true, get())
    await window.electronAPI.message.update(messageId, { content })
    await window.electronAPI.message.deleteAfter(currentSessionId, messageId)
    const idx = messages.findIndex(m => m.id === messageId)
    const truncated = messages.slice(0, idx + 1).map(m => m.id === messageId ? { ...m, content } : m)
    set((s) => ({
      messages: truncated,
      streamingBySession: { ...s.streamingBySession, [currentSessionId]: { content: "", messageId: null } },
      turnStartsBySession: { ...s.turnStartsBySession, [currentSessionId]: Date.now() },
    }))
    ensureAllChatListeners()
    try {
      const result = await window.electronAPI.chat.send({
        sessionId: currentSessionId, content, modelId: activeModelId, regenerate: true,
        personaId: cfg?.personaId ?? null,
        useTools: agentMode !== "off",
        agentMode: agentMode === "off" ? "act" : agentMode,
        effortLevel, thinkingEnabled,
        genParams: { maxTokens, temperature, topP },
        systemPrefix,
      })
      // Edited-and-rerun turns count toward cost too — same non-tool path.
      if (result?.usage && result.messageId) {
        recordReturnUsageWithTelemetry(set, get, currentSessionId, result.messageId, result.usage)
      }
    } catch (err) {
      set(clearStreaming(currentSessionId))
      log.error("editMessage error:", err)
      get().triggerToast((err as Error)?.message || t('chat.error.send_failed', '编辑重发失败，请检查模型或网络配置'), 'error')
    }
  },

  editAndForkMessage: async (messageId, newContent) => {
    const { currentSessionId, messages } = get()
    const cfg = currentSessionId ? get().sessionConfigs[currentSessionId] : null
    if (!currentSessionId || !cfg?.modelId) {
      if (currentSessionId && !cfg?.modelId) {
        get().triggerToast(t('chat.error.no_model', '未配置可用模型，请先在「设置 - 模型与路由」中添加服务商或模型'), 'warning')
      }
      return
    }
    const target = messages.find(m => m.id === messageId)
    if (!target || target.role !== "user") return
    const content = newContent.trim()
    if (!content) return
    const newSessionId = await get().forkSession(messageId)
    if (!newSessionId) return
    const forkedMsgs = get().messages
    const copiedUser = [...forkedMsgs].reverse().find(m => m.role === "user")
    if (!copiedUser) return
    // Never edit the original session's message if the fork/switch did not land.
    if (get().currentSessionId !== newSessionId) return
    if (copiedUser.session_id && copiedUser.session_id !== newSessionId) return
    await get().editMessage(copiedUser.id, content)
  },

  loadMessages: async (sessionId, opts) => {
    const _streamingBuf = get().streamingBySession[sessionId]
    const now = Date.now()
    const hasRecentOptimistic = get().messages.some(m =>
      m.session_id === sessionId && m.role === "user" &&
      (now - new Date(m.created_at).getTime()) < 3000 && m.status === "success"
    )
    if (hasRecentOptimistic) return
    try {
      const rawMessages = await window.electronAPI.message.list(sessionId)
      const filteredRaw = get().chatMode === "arena"
        ? rawMessages.filter(m => !m.arena_model || m.arena_model === "")
        : rawMessages
      const { messages: reconciled, changed } = reconcileMessages(get().messages, filteredRaw)
      if (opts?.silentIfUnchanged && !changed && get().currentSessionId === sessionId) {
        return
      }
      const prevSummaries = get().fileSummariesByMessage
      let summariesChanged = false
      const nextSummaries = { ...prevSummaries }
      for (const m of reconciled) {
        if ((m as any).file_summary) {
          try {
            const parsed = typeof (m as any).file_summary === 'string'
              ? JSON.parse((m as any).file_summary)
              : (m as any).file_summary
            if (prevSummaries[m.id] !== parsed && JSON.stringify(prevSummaries[m.id] ?? null) !== JSON.stringify(parsed)) {
              nextSummaries[m.id] = parsed
              summariesChanged = true
            }
          } catch {}
        }
      }
      if (!changed && !summariesChanged && get().currentSessionId === sessionId) {
        return
      }
      set({
        lastMessagesLoaded: { sessionId, at: Date.now() },
        ...(changed ? { messages: reconciled } : {}),
        ...(summariesChanged ? { fileSummariesByMessage: nextSummaries } : {}),
      })
    } catch (err) {
      log.error("[Aether] loadMessages error:", err)
    }
  },

  setLooping: (sessionId, looping) => {
    set((s) => {
      const next = new Set(s.loopingSessions)
      if (looping) next.add(sessionId)
      else next.delete(sessionId)
      return { loopingSessions: next }
    })
  },

  injectMessage: (content) => {
    const { currentSessionId } = get()
    if (!currentSessionId) return
    window.electronAPI.chat.inject({ sessionId: currentSessionId, content })
      .then((result) => {
        if (result?.queued) {
          const tempMsg: Message = {
            id: Date.now(),
            session_id: currentSessionId,
            role: "user",
            content,
            model_used: null,
            provider_used: null,
            token_count: null,
            latency_ms: null,
            status: "success",
            error_message: null,
            created_at: new Date().toISOString(),
            attachment: null,
          }
          _injectedMsgIds.add(tempMsg.id)
          set((s) => ({ messages: [...s.messages, tempMsg] }))
        }
      })
      .catch(() => {})
  },

  isInjectedMsg: (id) => _injectedMsgIds.has(id),

  undoLastAction: async () => {
    const { currentSessionId } = get()
    try {
      const cwd = await window.electronAPI.agent.getWorkspace(currentSessionId || undefined)
      if (!cwd) return { ok: false, error: '未配置工作区' }
      const res = await window.electronAPI.git.undo(cwd)
      if (res.success) {
        if (currentSessionId) {
          const undoMsg: Message = {
            id: Date.now(),
            session_id: currentSessionId,
            role: "assistant",
            content: `⏪ **已成功撤销上一次 Agent 修改**\n\n- **还原状态**：${res.message || '文件已按检查点快照恢复'}\n${res.undoneCommit ? `- **撤销提交**：\`${res.undoneCommit}\`` : ''}`,
            model_used: "system",
            provider_used: null,
            token_count: null,
            latency_ms: null,
            status: "success",
            error_message: null,
            created_at: new Date().toISOString(),
            attachment: null,
          }
          set((s) => ({ messages: [...s.messages, undoMsg] }))
        }
        return { ok: true, message: res.message, undoneCommit: res.undoneCommit }
      } else {
        return { ok: false, error: res.error || res.message }
      }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  },

  resolvePermission: (reqId, allowed, remember: boolean | 'session' | 'remember' = false) => {
    const remPayload = remember === 'remember' || remember === true ? 'remember' : (remember === 'session' ? 'session' : false)
    window.electronAPI.chat.replyPermission({ reqId, allowed, remember: remPayload })
    set((s) => ({ permissionRequests: s.permissionRequests.filter((r) => r.reqId !== reqId) }))
  },

  resolveQuestion: (reqId, answers) => {
    window.electronAPI.chat.replyQuestion({ reqId, answers })
    set((s) => ({ pendingQuestions: s.pendingQuestions.filter((q) => q.reqId !== reqId) }))
  },

  resolveHabit: (key, accept) => {
    if (accept) window.electronAPI.chat.confirmHabit(key).catch(() => {})
    else window.electronAPI.chat.dismissHabit(key).catch(() => {})
    set((s) => ({ proposedHabits: s.proposedHabits.filter((h) => h.key !== key) }))
  },

  setQueuePaused: (paused) => {
    set({ queuePaused: Boolean(paused) })
  },

  flushNextQueued: async () => {
    const st = get()
    if (st.queuePaused || st.queuedMessages.length === 0 || Object.keys(st.streamingBySession).length > 0) {
      return
    }
    const [q, ...rest] = st.queuedMessages
    set({
      queuedMessages: rest,
      ...(rest.length === 0 ? { queuePaused: false } : {}),
    })
    saveQueuedMessages(rest)
    const targetSid = q.sessionId ?? st.currentSessionId
    if (!targetSid) {
      if (rest.length > 0) await get().flushNextQueued()
      return
    }
    const exists = st.sessions.some((s) => s.id === targetSid)
    if (!exists) {
      if (rest.length > 0) await get().flushNextQueued()
      return
    }
    if (st.currentSessionId !== targetSid) {
      await st.selectSession(targetSid)
    }
    const st4 = get()
    const finalContent = composePromptWithSnippets(
      q.content,
      q.snippets,
      (n) => t('paste.snippet_n', n)
    )
    const atts = q.attachments && q.attachments.length > 0 ? q.attachments : undefined
    if (st4.chatMode === "arena") st4.runArena(finalContent)
    else {
      const fc = q.frozenConfig
      const ov = fc
        ? {
            ...(fc.modelId != null ? { modelId: fc.modelId } : {}),
            ...(fc.agentMode ? { agentMode: fc.agentMode as AgentMode } : {}),
            ...(fc.effortLevel ? { effortLevel: fc.effortLevel as any } : {}),
            ...(typeof fc.thinkingEnabled === 'boolean' ? { thinkingEnabled: fc.thinkingEnabled } : {}),
          }
        : undefined
      st4.sendMessage(finalContent, atts, ov)
    }
  },

  enqueueMessage: (content, sessionId, extras) => {
    const st = get()
    const targetSid = sessionId ?? st.currentSessionId ?? undefined
    const cfg = targetSid ? st.sessionConfigs?.[targetSid] : null
    const frozenConfig = extras?.frozenConfig ?? {
      modelId: cfg?.modelId ?? null,
      agentMode: st.agentMode ?? null,
      effortLevel: st.effortLevel ?? null,
      thinkingEnabled: typeof st.thinkingEnabled === 'boolean' ? st.thinkingEnabled : null,
    }
    const item = {
      id: Date.now() + Math.random(),
      content,
      sessionId: targetSid,
      createdAt: Date.now(),
      frozenConfig,
      ...(extras?.attachments && extras.attachments.length > 0 ? { attachments: extras.attachments } : {}),
      ...(extras?.snippets && extras.snippets.length > 0 ? { snippets: extras.snippets } : {}),
    }
    set((s) => {
      const next = [...s.queuedMessages, item]
      saveQueuedMessages(next)
      return { queuedMessages: next }
    })
    get().triggerHint("first_queue", t("hint.first_queue"))
  },

  removeQueued: (id) => {
    set((s) => {
      const next = s.queuedMessages.filter((m) => m.id !== id)
      saveQueuedMessages(next)
      return {
        queuedMessages: next,
        ...(next.length === 0 ? { queuePaused: false } : {}),
      }
    })
  },

  reorderQueued: (fromIndex, toIndex) => {
    set((s) => {
      if (fromIndex < 0 || fromIndex >= s.queuedMessages.length) return {}
      if (toIndex < 0 || toIndex >= s.queuedMessages.length) return {}
      const next = [...s.queuedMessages]
      const [item] = next.splice(fromIndex, 1)
      next.splice(toIndex, 0, item)
      saveQueuedMessages(next)
      return { queuedMessages: next }
    })
  },

  updateQueued: (id, content) => {
    set((s) => {
      const next = s.queuedMessages.map((m) => m.id === id ? { ...m, content } : m)
      saveQueuedMessages(next)
      return { queuedMessages: next }
    })
  },

  clearQueued: () => {
    saveQueuedMessages([])
    set({ queuedMessages: [], queuePaused: false })
  },

  appendArenaResult: (sessionId, result) => {
    set((s) => {
      if (s.arenaResultsSessionId !== sessionId) return {}
      const exists = s.arenaResults.some(r => r.model_id === result.model_id && (r.variant || '') === (result.variant || ''))
      return {
        arenaResults: exists ? s.arenaResults : [...s.arenaResults, result],
        arenaPending: Math.max(0, s.arenaPending - (exists ? 0 : 1)),
      }
    })
  },
})
