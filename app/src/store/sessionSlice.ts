import type { StateCreator } from "zustand"
import type { Message } from "@/types"
import type { AppState } from "./types"
import log from "@/utils/logger"
import { t } from "@/utils/i18n"
import { clearSessionSubagents, restoreSessionSubagents, snapshotSessionSubagents } from "./listeners"
import { parseTimelineSegments, type TimelineSegment } from "@/components/chat/timelineHelpers"

let _navigating = false
let _isForking = false
let _selectSeq = 0

export const createSessionSlice: StateCreator<AppState, [], [], Partial<AppState>> = (set, get) => ({
  sessions: [],
  currentSessionId: null,
  messages: [],
  streamingBySession: {},
  sessionConfigs: {},
  sessionHistory: [],
  sessionHistoryIdx: -1,
  lastMessagesLoaded: null,

  loadSessions: async () => {
    const sessions = await window.electronAPI.session.list()
    set({ sessions })
    const { currentSessionId } = get()
    if (currentSessionId && !sessions.some(s => s.id === currentSessionId)) {
      set({ currentSessionId: null, messages: [], arenaResults: [] } as any)
    }
  },

  createSession: async (customCwd?: string) => {
    const s = get()
    const allProviders = await window.electronAPI.provider.list()
    const enabledProviders = allProviders.filter(p => p.enabled)
    let cfg = {
      providerId: null as number | null,
      modelId: null as number | null,
      personaId: null as number | null,
      cwd: customCwd || null,
    }

    const targetModelId = s.defaultModelId

    if (targetModelId) {
      const defModel = (s.allModels.find(m => m.id === targetModelId) ||
        (await window.electronAPI.model.listAll()).find(m => m.id === targetModelId))
      if (defModel) {
        cfg.providerId = defModel.provider_id
        cfg.modelId = defModel.id
      }
    }
    if (s.defaultPersonaId !== null && s.defaultPersonaId !== undefined) {
      cfg.personaId = s.defaultPersonaId
    }
    if (!cfg.providerId && enabledProviders.length > 0) {
      cfg.providerId = enabledProviders[0].id as number
      const models = await window.electronAPI.model.list(cfg.providerId)
      const primary = models.find(m => m.is_primary) || models[0]
      if (primary) cfg.modelId = primary.id
    }
    if (cfg.providerId && !cfg.modelId) {
      const models = await window.electronAPI.model.list(cfg.providerId)
      const primary = models.find(m => m.is_primary) || models[0]
      if (primary) cfg.modelId = primary.id
    }
    const result = await window.electronAPI.session.createAndSelect(cfg)
    const sid = result.session.id
    const sessionCfg = result.config

    ++_selectSeq
    set((s) => {
      if (s.currentSessionId != null && s.currentSessionId !== sid) {
        snapshotSessionSubagents(s.currentSessionId, s.subagentsByMessage)
      }
      return {
        currentView: "chat",
        currentSessionId: sid,
        sessions: [...s.sessions, result.session],
        sessionConfigs: { ...s.sessionConfigs, [sid]: sessionCfg },
        messages: result.messages || [],
        subagentsByMessage: restoreSessionSubagents(sid),
        lastMessagesLoaded: { sessionId: sid, at: Date.now() },
      }
    })
    if (sessionCfg.providerId) get().loadModels(sessionCfg.providerId)
    await get().loadWorkspaceSoul(result.session?.cwd || (sessionCfg as any)?.workspace || null)
    return sid
  },

  setSessionCwd: async (targetPath: string) => {
    const { currentSessionId, sessionConfigs } = get()
    if (!currentSessionId) return
    const trimmed = (targetPath || '').trim()
    if (!trimmed) return
    const isCaseInsensitive = typeof navigator !== 'undefined' && /win|mac/i.test(navigator.platform || navigator.userAgent)
    const samePath = (a: string, b: string) => (isCaseInsensitive ? a.toLowerCase() === b.toLowerCase() : a === b)
    try {
      let resolved = trimmed
      if (window.electronAPI.session.setCwd) {
        const res = await window.electronAPI.session.setCwd(currentSessionId, trimmed)
        if (typeof res === 'string' && res.trim()) {
          resolved = res.trim()
        }
      } else {
        await window.electronAPI.session.setConfig(currentSessionId, { ...sessionConfigs[currentSessionId], workspace: resolved })
      }
      set((s) => ({
        sessions: s.sessions.map((sess) => sess.id === currentSessionId ? { ...sess, cwd: resolved } : sess),
        sessionConfigs: {
          ...s.sessionConfigs,
          [currentSessionId]: { ...s.sessionConfigs[currentSessionId], workspace: resolved },
        },
      }))
      try {
        const raw = localStorage.getItem('aether:recent_cwds')
        const prev: string[] = raw ? JSON.parse(raw) : []
        const next = [resolved, ...prev.filter((p) => p && !samePath(p, resolved))].slice(0, 8)
        localStorage.setItem('aether:recent_cwds', JSON.stringify(next))
      } catch {}
      // The user may have switched sessions while setCwd was in flight; never
      // load this directory's SOUL into a different active session.
      if (get().currentSessionId === currentSessionId) {
        await get().loadWorkspaceSoul(resolved)
      }
      return resolved
    } catch (e) {
      log.error("setSessionCwd failed", e)
      throw e
    }
  },

  newChat: async () => {
    set({ currentView: "chat", arenaResults: [], arenaResultsSessionId: null, arenaPending: 0, arenaCancelled: false, arenaVoteWinnerVariant: null, chatMode: "normal" } as any)
    try {
      return await get().createSession()
    } catch {
      ++_selectSeq
      const prev = get()
      if (prev.currentSessionId != null) snapshotSessionSubagents(prev.currentSessionId, prev.subagentsByMessage)
      set({ currentSessionId: null, messages: [], subagentsByMessage: {} })
      return null
    }
  },

  selectSession: async (id) => {
    const seq = ++_selectSeq
    if (!_navigating) {
      const { sessionHistory, sessionHistoryIdx } = get()
      const truncated = sessionHistory.slice(0, sessionHistoryIdx + 1)
      if (truncated[truncated.length - 1] !== id) {
        truncated.push(id)
        set({ sessionHistory: truncated, sessionHistoryIdx: truncated.length - 1 })
      }
    }
    let msgs: Message[] = []
    let msgsLoaded = false
    try {
      msgs = await window.electronAPI.message.list(id)
      msgsLoaded = true
    } catch (e) { log.error("preload", e) }
    if (seq !== _selectSeq) return
    const thinkingBlocks: Record<number, string> = {}
    const thinkingDurations: Record<number, number> = {}
    const timelineSegments: Record<number, TimelineSegment[]> = {}
    const loadedMemoryHits: Record<number, any> = {}
    for (const m of msgs) {
      if (m.thinking_content) {
        thinkingBlocks[m.id] = m.thinking_content
      }
      if (m.thinking_duration_ms != null) {
        thinkingDurations[m.id] = m.thinking_duration_ms / 1000
      }
      if (m.timeline_segments) {
        const parsedSegs = parseTimelineSegments(m.timeline_segments)
        if (parsedSegs.length > 0) timelineSegments[m.id] = parsedSegs
      }
      if (m.memory_hits) {
        try {
          const parsed = JSON.parse(m.memory_hits)
          if (Array.isArray(parsed) && parsed.length > 0) {
            loadedMemoryHits[m.id] = parsed
          }
        } catch {}
      }
      if ((m as any).attachment && typeof (m as any).attachment === 'string') {
        try {
          m.attachment = JSON.parse((m as any).attachment)
        } catch {}
      }
    }
    set((s) => {
      if (seq !== _selectSeq) return s
      const activeStreamingMsgIds = new Set(
        Object.values(s.streamingBySession || {})
          .map((b) => b?.messageId)
          .filter((mid): mid is number => mid != null)
      )
      const boundedThinkingBlocks: Record<number, string> = { ...thinkingBlocks }
      const boundedThinkingDurations: Record<number, number> = { ...thinkingDurations }
      const boundedTimelineSegments: Record<number, TimelineSegment[]> = { ...timelineSegments }
      for (const mid of activeStreamingMsgIds) {
        if (s.thinkingBlocksByMessage[mid]) boundedThinkingBlocks[mid] = s.thinkingBlocksByMessage[mid]
        if (s.thinkingDurationsByMessage[mid] != null) boundedThinkingDurations[mid] = s.thinkingDurationsByMessage[mid]
        if (s.timelineSegmentsByMessage?.[mid]?.length) boundedTimelineSegments[mid] = s.timelineSegmentsByMessage[mid]
      }
      const nextStatus = s.sessionStatusById[id]
        ? (() => { const copy = { ...s.sessionStatusById }; delete copy[id]; return copy })()
        : s.sessionStatusById
      if (s.currentSessionId != null && s.currentSessionId !== id) {
        snapshotSessionSubagents(s.currentSessionId, s.subagentsByMessage)
      }
      const nextSubagents = s.currentSessionId === id ? s.subagentsByMessage : restoreSessionSubagents(id)
      return {
        currentSessionId: id,
        messages: msgs,
        subagentsByMessage: nextSubagents,
        // Only mark the session as loaded on success, so a transient read
        // failure does not suppress the next attempt in ChatWindow.
        ...(msgsLoaded ? { lastMessagesLoaded: { sessionId: id, at: Date.now() } } : {}),
        arenaResults: [],
        arenaCancelled: false,
        arenaVoteWinnerVariant: null,
        sessionStatusById: nextStatus,
        thinkingBlocksByMessage: boundedThinkingBlocks,
        thinkingDurationsByMessage: boundedThinkingDurations,
        timelineSegmentsByMessage: boundedTimelineSegments,
        memoryHitsByMessage: { ...s.memoryHitsByMessage, ...loadedMemoryHits },
      }
    })
    try {
      let cfg = await window.electronAPI.session.getConfig(id)
      if (!cfg || !cfg.modelId) {
        const enabledProviders = (await window.electronAPI.provider.list()).filter(p => p.enabled)
        const providerId = enabledProviders.length > 0 ? enabledProviders[0].id : null
        cfg = { providerId, modelId: null, personaId: null }
        window.electronAPI.session.setConfig(id, cfg).catch(() => {})
      }
      set((s) => ({
        sessionConfigs: { ...s.sessionConfigs, [id]: cfg },
        ...(seq === _selectSeq ? { currentSessionId: id } : {}),
      }))
      if (seq !== _selectSeq) return
      const savedCfg = get().sessionConfigs[id]
      const sess = get().sessions.find((s) => s.id === id)
      const currentCwd = sess?.cwd || savedCfg?.workspace || null
      if (currentCwd) {
        try { await window.electronAPI.agent.setWorkspace({ dir: currentCwd, sessionId: id }) } catch {}
      }
      if (seq !== _selectSeq) return
      if (cfg.providerId) get().loadModels(cfg.providerId)
      get().loadWorkspaceSoul(currentCwd)
    } catch {
      if (seq === _selectSeq) set({ currentSessionId: id })
    }
  },

  getSessionConfig: (id) => {
    return get().sessionConfigs[id] || { providerId: null, modelId: null, personaId: null }
  },

  saveSessionConfig: async (id, partial) => {
    const existing = get().sessionConfigs[id] || { providerId: null, modelId: null, personaId: null, workspace: null }
    const updated = { ...existing, ...partial }
    // Switch/validate the directory first: if it no longer exists the whole
    // save fails and both the config and `sessions.cwd` keep the old value.
    let canonicalWorkspace: string | null = partial.workspace ?? null
    if (partial.workspace !== undefined) {
      const res = await window.electronAPI.agent.setWorkspace({ dir: partial.workspace, sessionId: id })
      canonicalWorkspace = res?.root || partial.workspace || null
      updated.workspace = canonicalWorkspace
    }
    await window.electronAPI.session.setConfig(id, updated)
    set((s) => ({
      sessionConfigs: { ...s.sessionConfigs, [id]: updated },
      ...(partial.workspace !== undefined
        ? {
            sessions: s.sessions.map((sess) =>
              sess.id === id ? { ...sess, cwd: canonicalWorkspace || undefined } : sess,
            ),
          }
        : {}),
    }))
    if (partial.workspace !== undefined && get().currentSessionId === id) {
      get().loadWorkspaceSoul(canonicalWorkspace)
    }
  },

  deleteSession: async (id) => {
    const res = await window.electronAPI.session.delete(id)
    if (res && typeof res === 'object' && 'ok' in res && res.ok === false) {
      get().triggerToast(res.error || 'Failed to delete session', 'error')
      return
    }
    const { currentSessionId } = get()
    if (currentSessionId === id) ++_selectSeq
    set((s) => {
      const nextStream = { ...s.streamingBySession }
      delete nextStream[id]
      const nextConfigs = { ...s.sessionConfigs }
      delete nextConfigs[id]
      const nextStatus = { ...s.sessionStatusById }
      delete nextStatus[id]
      const msgIds = new Set(s.messages.filter(m => m.session_id === id).map(m => m.id))
      const cleanMap = <T>(obj: Record<number, T>) => {
        const n = { ...obj }
        msgIds.forEach(mid => delete n[mid])
        return n
      }
      const nextTurnStarts = { ...s.turnStartsBySession }
      delete nextTurnStarts[id]
      return {
        streamingBySession: nextStream,
        turnStartsBySession: nextTurnStarts,
        sessionConfigs: nextConfigs,
        sessionStatusById: nextStatus,
        queuedMessages: s.queuedMessages.filter(m => m.sessionId !== id),
        toolCallsByMessage: cleanMap(s.toolCallsByMessage),
        planStepsByMessage: cleanMap(s.planStepsByMessage),
        todosByMessage: cleanMap(s.todosByMessage),
        subagentsByMessage: currentSessionId === id ? {} : cleanMap(s.subagentsByMessage),
        thinkingBlocksByMessage: cleanMap(s.thinkingBlocksByMessage),
        timelineSegmentsByMessage: cleanMap(s.timelineSegmentsByMessage || {}),
        statusLinesByMessage: cleanMap(s.statusLinesByMessage),
        fileSummariesByMessage: cleanMap(s.fileSummariesByMessage || {}),
        turnDurationsByMessage: cleanMap(s.turnDurationsByMessage || {}),
        ...(currentSessionId === id ? { currentSessionId: null, messages: [] } : {}),
      }
    })
    clearSessionSubagents(id)
    if (currentSessionId === id) {
      await get().loadWorkspaceSoul(null)
    }
    await get().loadSessions()
  },

  forkSession: async (messageId?: number) => {
    if (_isForking) return null
    const { currentSessionId, triggerToast } = get()
    if (!currentSessionId) return null
    _isForking = true
    let forkRes: { id?: number } | null = null
    try {
      forkRes = await window.electronAPI.chat.fork({ sessionId: currentSessionId, messageId })
    } catch (e: any) {
      log.warn('forkSession IPC failed:', e)
      triggerToast(t('common.error') || 'Fork failed', 'error')
      _isForking = false
      return null
    }

    if (!forkRes || !forkRes.id) {
      _isForking = false
      return null
    }

    const newId = forkRes.id
    try {
      await get().loadSessions()
      await get().selectSession(newId)
    } catch (e) {
      log.warn('forkSession post-action failed:', e)
      return null
    } finally {
      _isForking = false
    }
    // A failed switch leaves the original session selected; callers must not
    // keep editing in it as if the fork succeeded.
    if (get().currentSessionId !== newId) return null
    return newId
  },

  goBack: () => {
    const { sessionHistory, sessionHistoryIdx } = get()
    if (sessionHistoryIdx <= 0) return
    const newIdx = sessionHistoryIdx - 1
    set({ sessionHistoryIdx: newIdx })
    _navigating = true
    get().selectSession(sessionHistory[newIdx]).finally(() => { _navigating = false })
  },

  goForward: () => {
    const { sessionHistory, sessionHistoryIdx } = get()
    if (sessionHistoryIdx >= sessionHistory.length - 1) return
    const newIdx = sessionHistoryIdx + 1
    set({ sessionHistoryIdx: newIdx })
    _navigating = true
    get().selectSession(sessionHistory[newIdx]).finally(() => { _navigating = false })
  },
})