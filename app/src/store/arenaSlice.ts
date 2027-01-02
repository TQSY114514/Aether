import type { StateCreator } from "zustand"
import type { Message } from "@/types"
import type { AppState } from "./types"
import { ensureArenaListener } from "./listeners"

let _arenaRunSeq = 0
let _arenaVoteInFlight = false

export const createArenaSlice: StateCreator<AppState, [], [], Partial<AppState>> = (set, get) => ({
  arenaResults: [],
  arenaResultsSessionId: null,
  arenaPending: 0,
  arenaModelIds: [],
  arenaError: null,
  arenaVoted: false,
  arenaVoteWinnerId: null as number | null,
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
    const runSeq = ++_arenaRunSeq
    const sessionId = currentSessionId
    const cfg = sessionConfigs[sessionId]
    const personaId = cfg?.personaId ?? defaultPersonaId
    const tempUserMsg: Message = {
      id: Date.now(), session_id: sessionId, role: "user",
      content, model_used: null, provider_used: null,
      token_count: null, latency_ms: null, status: "success", error_message: null,
      created_at: new Date().toISOString(), attachment: null,
    }
    const tempCount = (arenaTemperatures && arenaTemperatures.length > 0) ? arenaTemperatures.length : 1
    set({ sending: true, arenaResults: [], arenaError: null, arenaVoted: false, arenaVoteWinnerId: null, arenaResultsSessionId: sessionId, arenaPending: arenaModelIds.length * tempCount, messages: [...get().messages, tempUserMsg] })
    set((s) => ({ streamingBySession: { ...s.streamingBySession, [sessionId]: { content: "", messageId: null } } }))
    get().loadSessions()
    ensureArenaListener()
    try {
      const { results, cancelled } = await window.electronAPI.arena.send({ sessionId, content, modelIds: arenaModelIds, personaId, temperatures: get().arenaTemperatures || undefined })
      if (_arenaRunSeq !== runSeq) return
      const clearStream = (s: AppState) => { const n = { ...s.streamingBySession }; delete n[sessionId]; return { streamingBySession: n, sending: Object.keys(n).length > 0, arenaPending: 0 } }
      if (cancelled) {
        set(clearStream)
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
      set((s) => ({ ...clearStream(s), arenaResults: results, arenaError: null }))
      get().loadMessages(sessionId)
      get().loadSessions()
    } catch (err: unknown) {
      if (_arenaRunSeq !== runSeq) return
      set((s) => {
        const n = { ...s.streamingBySession }
        delete n[sessionId]
        return { arenaError: "竞技场请求失败: " + (err instanceof Error ? err.message : String(err)), streamingBySession: n, sending: Object.keys(n).length > 0, arenaPending: 0 }
      })
    }
  },

  arenaVote: async (winner, losers) => {
    const { messages, arenaResults, arenaVoteWinnerId, arenaResultsSessionId, currentSessionId } = get()
    if (arenaVoteWinnerId || _arenaVoteInFlight) return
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
        if (voteSessionId) {
          await window.electronAPI.message.deleteArena(voteSessionId)
          const winnerVariant = (winner as any).variant
          const winnerResult = arenaResults.find((r) => r.model_id === winner.model_id && (winnerVariant == null || r.variant === winnerVariant))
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