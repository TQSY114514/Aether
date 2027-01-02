import type { StateCreator } from "zustand"
import type { Message } from "@/types"
import type { AppState } from "./types"
import { ensureArenaListener } from "./listeners"

const _arenaRunSeqBySession = new Map<number, number>()
let _arenaVoteInFlight = false

export const createArenaSlice: StateCreator<AppState, [], [], Partial<AppState>> = (set, get) => ({
  arenaResults: [],
  arenaResultsSessionId: null,
  arenaPending: 0,
  arenaModelIds: [],
  arenaError: null,
  arenaCancelled: false,
  arenaVoted: false,
  arenaVoteWinnerId: null as number | null,
  arenaVoteWinnerVariant: null as string | null,
  // Arena 2.0 (review P0-3): same-model multi-temperature comparison.
  // null = single run per model; [0.2, 0.8] = two variants per model.
  arenaTemperatures: null as number[] | null,
  setArenaTemperatures: (temps) => set({ arenaTemperatures: temps }),

  setArenaModelIds: (ids) => set({ arenaModelIds: ids }),

  runArena: async (content) => {
    const { currentSessionId, arenaModelIds, arenaTemperatures, sessionConfigs, defaultPersonaId } = get()
    if (!currentSessionId || arenaModelIds.length < 2) {
      set({ arenaError: "请先选择至少 2 个模型" }); return
    }
    const sessionId = currentSessionId
    const runSeq = (_arenaRunSeqBySession.get(sessionId) ?? 0) + 1
    _arenaRunSeqBySession.delete(sessionId)
    _arenaRunSeqBySession.set(sessionId, runSeq)
    if (_arenaRunSeqBySession.size > 100) {
      const oldestKey = _arenaRunSeqBySession.keys().next().value
      if (oldestKey != null) _arenaRunSeqBySession.delete(oldestKey)
    }
    const cfg = sessionConfigs[sessionId]
    const personaId = cfg?.personaId ?? defaultPersonaId
    const tempUserMsg: Message = {
      id: Date.now(), session_id: sessionId, role: "user",
      content, model_used: null, provider_used: null,
      token_count: null, latency_ms: null, status: "success", error_message: null,
      created_at: new Date().toISOString(), attachment: null,
    }
    const tempCount = (arenaTemperatures && arenaTemperatures.length > 0) ? arenaTemperatures.length : 1
    set({
      sending: true,
      arenaResults: [],
      arenaError: null,
      arenaCancelled: false,
      arenaVoted: false,
      arenaVoteWinnerId: null,
      arenaVoteWinnerVariant: null,
      arenaResultsSessionId: sessionId,
      arenaPending: arenaModelIds.length * tempCount,
      messages: [...get().messages, tempUserMsg],
    })
    set((s) => ({ streamingBySession: { ...s.streamingBySession, [sessionId]: { content: "", messageId: null } } }))
    get().loadSessions()
    ensureArenaListener()
    try {
      const { results, cancelled } = await window.electronAPI.arena.send({ sessionId, content, modelIds: arenaModelIds, personaId, temperatures: get().arenaTemperatures || undefined })
      if (_arenaRunSeqBySession.get(sessionId) !== runSeq) return
      const clearStream = (s: AppState) => { const n = { ...s.streamingBySession }; delete n[sessionId]; return { streamingBySession: n, sending: Object.keys(n).length > 0, arenaPending: 0 } }
      if (cancelled) {
        set((s) => ({ ...clearStream(s), ...(s.arenaResultsSessionId === sessionId ? { arenaCancelled: true } : {}) }))
        return
      }
      if (get().currentSessionId !== sessionId) {
        set(clearStream)
        return
      }
      if (!results || results.length === 0) {
        set((s) => ({ ...clearStream(s), arenaError: "没有返回结果，请检查模型/网络" }))
        return
      }
      set((s) => ({ ...clearStream(s), arenaResults: results, arenaError: null, arenaCancelled: false }))
      get().loadMessages(sessionId)
      get().loadSessions()
    } catch (err: unknown) {
      if (_arenaRunSeqBySession.get(sessionId) !== runSeq) return
      set((s) => {
        const n = { ...s.streamingBySession }
        delete n[sessionId]
        return { arenaError: "竞技场请求失败: " + (err instanceof Error ? err.message : String(err)), streamingBySession: n, sending: Object.keys(n).length > 0, arenaPending: 0 }
      })
    }
  },

  arenaVote: async (winner, losers) => {
    const { messages, arenaResults, arenaVoted, arenaVoteWinnerId, arenaCancelled, arenaResultsSessionId, currentSessionId } = get()
    if (arenaVoted || arenaVoteWinnerId != null || arenaCancelled || _arenaVoteInFlight) return
    _arenaVoteInFlight = true
    const voteSessionId = arenaResultsSessionId ?? currentSessionId
    const latestUserMsg = [...messages].reverse().find((m) => m.role === "user")
    const prompt = typeof latestUserMsg?.content === "string" ? latestUserMsg.content : ""
    const dedupLosers = Array.from(new Map(losers.filter((l) => l.model_id !== winner.model_id).map((l) => [l.model_id, l])).values())
    try {
      const result = await window.electronAPI.arena.vote({
        prompt,
        winnerModelId: winner.model_id,
        winnerModelName: winner.model_name,
        loserModelIds: dedupLosers.map(l => l.model_id),
        loserModelNames: dedupLosers.map(l => l.model_name),
      })
      if (result?.success) {
        const winnerVariant = winner.variant ?? null
        if (voteSessionId) {
          await window.electronAPI.message.deleteArena(voteSessionId)
          const winnerResult = arenaResults.find((r) => r.model_id === winner.model_id && (winnerVariant == null || (r.variant ?? null) === winnerVariant))
            || arenaResults.find((r) => r.model_id === winner.model_id)
          if (winnerResult) {
            await window.electronAPI.message.addNormal({
              session_id: voteSessionId,
              role: "assistant" as const,
              content: winnerResult.content,
              model_used: winnerResult.model_name,
              token_count: winnerResult.usage?.total_tokens ?? undefined,
              latency_ms: winnerResult.latency_ms ?? undefined,
            })
          }
          if (get().currentSessionId === voteSessionId) {
            get().loadMessages(voteSessionId)
          }
        }
        await get().loadScores()
        set({
          arenaVoted: true,
          arenaVoteWinnerId: winner.model_id,
          arenaVoteWinnerVariant: winnerVariant,
        })
      } else {
        set({ arenaError: "投票失败，请重试" })
      }
    } catch (err: unknown) {
      set({ arenaError: "投票失败: " + (err instanceof Error ? err.message : String(err)) })
    } finally {
      _arenaVoteInFlight = false
    }
  },
})