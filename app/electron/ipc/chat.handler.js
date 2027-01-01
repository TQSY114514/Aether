const path = require('path')
const { createAllowRulesStore } = require('./toolLoopCallbacks')
const { registerChatSendHandler } = require('./chat-send.handler')
const auditLog = require('../llm/auditLog')
const checkpoints = require('../llm/checkpoints')
const modelAdvisor = require('../llm/modelAdvisor')
const modelRouter = require('../llm/modelRouter')
const habitLearner = require('../llm/habitLearner')
const log = require('../logger')
const steering = require('../llm/steering')
const planControl = require('../llm/planControl')
const trajectory = require('../llm/trajectory')

// Per-request abort controllers to avoid race conditions
const abortControllers = new Map()

// Feature B: track active tool loops and structured buffered injection messages.
const activeToolLoops = new Set() // sessionIds with a running tool loop
const pendingInjections = new Map() // sessionId -> QueueEntry[]
let _queueSeq = 1

function normalizeQueueEntry(input) {
  if (typeof input === 'string') {
    return { id: _queueSeq++, content: input, attachments: [], createdAt: Date.now(), frozenConfig: null }
  }
  const src = input && typeof input === 'object' ? input : {}
  const content = typeof src.content === 'string' ? src.content : ''
  const attachments = Array.isArray(src.attachments)
    ? src.attachments.map((a) => ({ name: String(a?.name || ''), mime: String(a?.mime || ''), kind: a?.kind === 'image' ? 'image' : 'text' }))
    : []
  const fc = src.frozenConfig && typeof src.frozenConfig === 'object'
    ? {
        modelId: src.frozenConfig.modelId != null ? Number(src.frozenConfig.modelId) : null,
        agentMode: src.frozenConfig.agentMode ? String(src.frozenConfig.agentMode) : null,
        effortLevel: src.frozenConfig.effortLevel ? String(src.frozenConfig.effortLevel) : null,
        thinkingEnabled: typeof src.frozenConfig.thinkingEnabled === 'boolean' ? src.frozenConfig.thinkingEnabled : null,
      }
    : null
  return {
    id: _queueSeq++,
    content,
    attachments,
    createdAt: Number(src.createdAt) || Date.now(),
    frozenConfig: fc,
  }
}

function getQueueSnapshot(sessionId) {
  const list = pendingInjections.get(sessionId)
  return Array.isArray(list) ? list.map((item) => ({ ...item, attachments: Array.isArray(item.attachments) ? [...item.attachments] : [] })) : []
}

// Per-session message tracking for abortControllers cleanup on session delete.
let sessionMessagesMap = new Map() // sessionId -> Set<messageId>
const sideAbortControllers = new Map() // sessionId -> AbortController
const predictAbortControllers = new Map() // sessionId -> AbortController
const activeCompleteControllers = new Set() // active synchronous chat:complete AbortControllers
function registerSessionMessages(sessionId, messageIds) {
  if (!sessionMessagesMap.has(sessionId)) sessionMessagesMap.set(sessionId, new Set())
  const set = sessionMessagesMap.get(sessionId)
  for (const mid of messageIds) set.add(mid)
}
function cleanupSessionControllers(sessionId) {
  const msgIds = sessionMessagesMap.get(sessionId)
  if (msgIds) {
    for (const mid of msgIds) {
      const ctrl = abortControllers.get(mid)
      if (ctrl) { ctrl.abort(); abortControllers.delete(mid) }
    }
    sessionMessagesMap.delete(sessionId)
  }
  pendingInjections.delete(sessionId)
  if (sideAbortControllers.has(sessionId)) {
    try { sideAbortControllers.get(sessionId).abort() } catch {}
    sideAbortControllers.delete(sessionId)
  }
  if (predictAbortControllers.has(sessionId)) {
    try { predictAbortControllers.get(sessionId).abort() } catch {}
    predictAbortControllers.delete(sessionId)
  }
}

// ─── Session-scoped permission allow-rules ─────────────────────────────────
// Backed by createAllowRulesStore() from toolLoopCallbacks.js.
// Granularity preserved: run_command → binary token; write/edit → directory;
// others → '*'. Rules are per-session and cleared on session delete.
const allowRulesStore = createAllowRulesStore()
function clearAllowRules(sessionId) { allowRulesStore.clear(sessionId) }

/** Register chat lifecycle handlers around the shared streaming state. */
function registerChatHandlers(ipcMain, db, getWebContents) {
  auditLog.setDb(db)
  checkpoints.setDb(db)
  if (typeof allowRulesStore.setDb === 'function') allowRulesStore.setDb(db)
  const emitQueueUpdated = (sessionId) => {
    try {
      const wc = getWebContents?.()
      if (wc && !wc.isDestroyed()) wc.send('chat:queue:updated', { sessionId, items: getQueueSnapshot(sessionId) })
    } catch {}
  }
  const enqueuePendingInjection = (sessionId, entry) => {
    const item = normalizeQueueEntry(entry)
    if (!item.content && item.attachments.length === 0) return null
    if (!pendingInjections.has(sessionId)) pendingInjections.set(sessionId, [])
    pendingInjections.get(sessionId).push(item)
    try { getWebContents()?.send('chat:injection-queued', { sessionId, content: item.content, item }) } catch {}
    emitQueueUpdated(sessionId)
    return item
  }
  try {
    const scheduler = require('../cron/scheduler')
    if (typeof scheduler.registerBusyChecker === 'function') {
      scheduler.registerBusyChecker(() =>
        activeToolLoops.size > 0 ||
        abortControllers.size > 0 ||
        sideAbortControllers.size > 0 ||
        activeCompleteControllers.size > 0
      )
    }
  } catch {}

  // Pass the shared live state to the extracted chat:send handler
  const ctx = {
    abortControllers,
    activeToolLoops,
    pendingInjections,
    enqueuePendingInjection,
    emitQueueUpdated,
    sessionMessagesMap,
    registerSessionMessages,
    allowRulesStore,
    activeCompleteControllers,
  }
  const chatSendState = registerChatSendHandler({ ipcMain, db, getWebContents, ctx })

  const abortSessionTurn = (sessionId) => {
    if (!sessionId) return
    try {
      require('../llm/backgroundTasks').cancelPendingContinuationsForSession(sessionId, db)
    } catch {}
    const msgIds = sessionMessagesMap.get(sessionId)
    if (msgIds) {
      for (const mid of msgIds) {
        const ctrl = abortControllers.get(mid)
        if (ctrl) { ctrl.abort(); abortControllers.delete(mid) }
      }
    }
    if (activeCompleteControllers && typeof activeCompleteControllers[Symbol.iterator] === 'function') {
      for (const ctrl of activeCompleteControllers) {
        if (ctrl && Number(ctrl._sessionId) === Number(sessionId)) {
          try { ctrl.abort() } catch {}
        }
      }
    }
  }

  ipcMain.handle('chat:stop', (_e, sessionId) => {
    // Abort only controllers for the given session. Each request has a catch
    // block that preserves accumulated content in the DB and sends the 'done'
    // signal to the renderer. DO NOT clear the map here — the abort handlers in
    // chat:send will delete their own entry after saving content.
    abortSessionTurn(sessionId)
  })

  // Dual-channel Session Goal Control (P1-1 / Lody specs/session-goal-control.md):
  // goal:pause and goal:clear run out-of-band and immediately abort any active turn
  // belonging to a session with an enabled goal.
  const sessionGoal = require('../llm/sessionGoal')
  const featureFlags = require('../featureFlags')
  const emitGoalUpdated = (sessionId, goal) => {
    try {
      const wc = getWebContents?.()
      if (wc && !wc.isDestroyed()) wc.send('goal:updated', { sessionId, goal })
    } catch {}
  }

  ipcMain.handle('goal:get', (_e, { sessionId } = {}) => {
    if (!sessionId) return { ok: true, goal: null }
    return { ok: true, goal: sessionGoal.getSessionGoal(db, sessionId) }
  })

  ipcMain.handle('goal:set', (_e, { sessionId, objective, maxRetries } = {}) => {
    if (!featureFlags.isEnabled(db, 'agent.goalControl')) {
      return { ok: false, disabled: true, error: 'agent.goalControl is disabled' }
    }
    if (db && typeof db.getSession === 'function') {
      try {
        if (!db.getSession(sessionId)) return { ok: false, error: 'session not found' }
      } catch {}
    }
    const res = sessionGoal.setSessionGoal(db, sessionId, objective, maxRetries)
    if (res.ok) emitGoalUpdated(sessionId, res.goal)
    return res
  })

  ipcMain.handle('goal:resume', (_e, { sessionId } = {}) => {
    if (!featureFlags.isEnabled(db, 'agent.goalControl')) {
      return { ok: false, disabled: true, error: 'agent.goalControl is disabled' }
    }
    const res = sessionGoal.resumeSessionGoal(db, sessionId)
    if (res.ok) emitGoalUpdated(sessionId, res.goal)
    return res
  })

  ipcMain.handle('goal:pause', (_e, { sessionId } = {}) => {
    const prev = sessionGoal.getSessionGoal(db, sessionId)
    const shouldAbort = featureFlags.isEnabled(db, 'agent.goalControl') && Boolean(prev && prev.status === 'active')
    const res = sessionGoal.pauseSessionGoal(db, sessionId)
    if (shouldAbort) abortSessionTurn(sessionId)
    if (res.ok) emitGoalUpdated(sessionId, res.goal)
    return res
  })

  ipcMain.handle('goal:clear', (_e, { sessionId } = {}) => {
    const prev = sessionGoal.getSessionGoal(db, sessionId)
    const shouldAbort = featureFlags.isEnabled(db, 'agent.goalControl') && Boolean(prev && prev.status !== 'cleared')
    const res = sessionGoal.clearSessionGoal(db, sessionId)
    if (shouldAbort) abortSessionTurn(sessionId)
    if (res.ok) emitGoalUpdated(sessionId, res.goal)
    return res
  })

  // Feature B: mid-turn message injection. The renderer calls this when a tool loop
  // is running for the session. The message is buffered and consumed at the next loop
  // iteration instead of starting a new send turn.
  ipcMain.handle('chat:inject', (event, { sessionId, content, attachments, frozenConfig } = {}) => {
    try {
      const hasAttachments = Array.isArray(attachments) && attachments.length > 0
      if (!sessionId || (!content && !hasAttachments)) return { queued: false }
      try { require('../llm/backgroundTasks').cancelPendingContinuationsForSession(sessionId, db) } catch {}
      const item = enqueuePendingInjection(sessionId, { content: content || '', attachments, frozenConfig })
      return { queued: Boolean(item), item }
    } catch {
      return { queued: false }
    }
  })

  ipcMain.handle('chat:queue:list', (_e, { sessionId } = {}) => {
    if (!sessionId) return { items: [] }
    return { items: getQueueSnapshot(sessionId) }
  })

  ipcMain.handle('chat:queue:reorder', (_e, { sessionId, fromIndex, toIndex } = {}) => {
    const list = pendingInjections.get(sessionId)
    if (!Array.isArray(list)) return { ok: false, items: [] }
    const from = Number(fromIndex)
    const to = Number(toIndex)
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= list.length || to >= list.length) {
      return { ok: false, items: getQueueSnapshot(sessionId) }
    }
    const [moved] = list.splice(from, 1)
    list.splice(to, 0, moved)
    emitQueueUpdated(sessionId)
    return { ok: true, items: getQueueSnapshot(sessionId) }
  })

  ipcMain.handle('chat:queue:update', (_e, { sessionId, id, content } = {}) => {
    const list = pendingInjections.get(sessionId)
    if (!Array.isArray(list) || typeof content !== 'string') return { ok: false, items: getQueueSnapshot(sessionId) }
    const entry = list.find((item) => item.id === Number(id))
    if (!entry) return { ok: false, items: getQueueSnapshot(sessionId) }
    const next = content.trim()
    if (!next && (!entry.attachments || entry.attachments.length === 0)) {
      return { ok: false, items: getQueueSnapshot(sessionId) }
    }
    entry.content = content
    emitQueueUpdated(sessionId)
    return { ok: true, items: getQueueSnapshot(sessionId) }
  })

  ipcMain.handle('chat:queue:remove', (_e, { sessionId, id } = {}) => {
    const list = pendingInjections.get(sessionId)
    if (!Array.isArray(list)) return { ok: false, items: [] }
    const idx = list.findIndex((item) => item.id === Number(id))
    if (idx === -1) return { ok: false, items: getQueueSnapshot(sessionId) }
    list.splice(idx, 1)
    if (list.length === 0) pendingInjections.delete(sessionId)
    emitQueueUpdated(sessionId)
    return { ok: true, items: getQueueSnapshot(sessionId) }
  })

  ipcMain.handle('chat:queue:steer', (_e, { sessionId, id } = {}) => {
    if (!activeToolLoops.has(sessionId)) {
      return { ok: false, steered: false, items: getQueueSnapshot(sessionId) }
    }
    const list = pendingInjections.get(sessionId)
    if (!Array.isArray(list)) return { ok: false, steered: false, items: [] }
    const idx = list.findIndex((item) => item.id === Number(id))
    if (idx === -1) return { ok: false, steered: false, items: getQueueSnapshot(sessionId) }
    const [entry] = list.splice(idx, 1)
    if (list.length === 0) pendingInjections.delete(sessionId)
    const text = Array.isArray(entry.attachments) && entry.attachments.length > 0
      ? (entry.content
          ? `${entry.content}\n[Attachments: ${entry.attachments.map((a) => a?.name).filter(Boolean).join(', ')}]`
          : `[Attachments: ${entry.attachments.map((a) => a?.name).filter(Boolean).join(', ')}]`)
      : entry.content
    if (text) steering.steer(sessionId, text, 'high')
    emitQueueUpdated(sessionId)
    return { ok: true, steered: Boolean(text), items: getQueueSnapshot(sessionId) }
  })

  // Side Questions (BTW / 旁支提问): read-only query over current session context without interrupting agent
  ipcMain.handle('chat:ask-side', async (_e, { sessionId, question, modelId } = {}) => {
    if (!sessionId || typeof question !== 'string' || !question.trim()) {
      return { ok: false, error: 'sessionId and non-empty question are required' }
    }
    try { require('../cron/scheduler').noteUserActivity() } catch {}
    const sid = Number(sessionId) || sessionId
    const prev = sideAbortControllers.get(sid)
    if (prev) {
      try { prev.abort() } catch {}
    }
    const controller = new AbortController()
    sideAbortControllers.set(sid, controller)

    const wc = getWebContents()
    try {
      const session = db.getSession(sid)
      let targetModelId = modelId
      if (!targetModelId && session && session.config) {
        try { targetModelId = JSON.parse(session.config)?.modelId } catch {}
      }
      let model = targetModelId ? db.getModel(targetModelId) : null
      if (!model) {
        const all = db.getAllModels()
        model = all[0]
      }
      if (!model) {
        return { ok: false, error: 'No model available' }
      }
      const provider = db.getProvider(model.provider_id)
      if (!provider) {
        return { ok: false, error: 'No provider available' }
      }

      const msgs = db.getMessages(sid) || []
      const recent = msgs
        .filter(m => (m.role === 'user' || m.role === 'assistant') && m.content)
        .slice(-20)
        .map(m => ({ role: m.role, content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) }))

      const sideSystemPrompt = `You are Aether's Side Assistant (BTW mode).
The user is asking a quick side question about the ongoing conversation.
- Answer directly, concisely, and accurately based on the conversation context.
- You do NOT have tool access. Do not attempt to run tools or commands.
- Do NOT repeat or modify the main conversation task.
- Be helpful, clear, and direct.`

      const sideMessages = [
        { role: 'system', content: sideSystemPrompt },
        ...recent,
        { role: 'user', content: question.trim() },
      ]

      let fullAnswer = ''
      const { streamChat } = require('../llm/providerAdapter')
      const stream = streamChat({
        provider,
        model,
        messages: sideMessages,
        signal: controller.signal,
      })

      for await (const delta of stream) {
        if (delta) {
          fullAnswer += delta
          try { wc?.send('chat:side-chunk', { sessionId: sid, delta, done: false }) } catch {}
        }
      }

      try { wc?.send('chat:side-chunk', { sessionId: sid, delta: '', done: true, fullContent: fullAnswer }) } catch {}
      return { ok: true, answer: fullAnswer }
    } catch (err) {
      const errMsg = err.name === 'AbortError' ? '已取消' : (err.message || String(err))
      try { wc?.send('chat:side-chunk', { sessionId: sid, delta: '', done: true, error: errMsg }) } catch {}
      return { ok: false, error: errMsg }
    } finally {
      if (sideAbortControllers.get(sid) === controller) {
        sideAbortControllers.delete(sid)
      }
    }
  })

  ipcMain.handle('chat:stop-side', (_e, sessionId) => {
    const sid = Number(sessionId) || sessionId
    if (sid && sideAbortControllers.has(sid)) {
      try { sideAbortControllers.get(sid).abort() } catch {}
      sideAbortControllers.delete(sid)
    }
    return { ok: true }
  })

  // Habit-confirmation flow: the renderer asks us to confirm (promote now) or
  // dismiss (delete) a proposed habit. We don't need to reply with data — the
  // skill is rewritten synchronously inside habitLearner.
  ipcMain.handle('chat:habit-confirm', (_e, key) => { try { habitLearner.confirmHabit(db, key) } catch (e) { log.warn('habit confirm failed:', e) } return { ok: true } })
  ipcMain.handle('chat:habit-dismiss', (_e, key) => { try { habitLearner.dismissHabit(db, key) } catch (e) { log.warn('habit dismiss failed:', e) } return { ok: true } })

  // Model suggestion (Claude Code-style): given a user message and the full model
  // list, return the best model id for the task. Falls back to the user's current
  // model if no better match is found. Includes explainable rationale combining
  // heuristic family fit with Arena ELO data when available.
  ipcMain.handle('model:suggest', (_e, { sessionId, userMessage }) => {
    try {
      const session = db.getSession(sessionId)
      const currentModelId = session?.config ? JSON.parse(session.config)?.modelId : null
      const allModels = typeof db.getAllModelsMetadata === 'function'
        ? db.getAllModelsMetadata()
        : db.getAllModels().filter(m => {
            const p = db.getProvider(m.provider_id)
            return p && p.enabled
          })
      const intent = db.classifyIntent(userMessage)
      const scores = db.getModelScores()
      const eloData = modelAdvisor.buildEloData(scores, intent)
      const priority = db.getSetting('modelRoutingPriority') || 'quality'
      const result = modelAdvisor.suggestModelExplained({ allModels, userMessage, useTools: true, intent, eloData, routingContext: { priority } })
      if (result) {
        return { suggestedModelId: result.suggestedModelId, reason: result.reason,
          reasonParts: result.reasonParts,
          heuristicScores: result.heuristicScores, confidence: result.confidence }
      }
      return { suggestedModelId: currentModelId, reason: 'current', confidence: 0, reasonParts: { noMatch: true } }
    } catch {
      return { suggestedModelId: null, reason: 'error', confidence: 0 }
    }
  })

  // Model router (Claude Code-style): pick a model tier for a task type.
  // Returns { tier, suggestedModelName, rationale } for cost-optimized routing.
  // When the user enables "Auto" mode (modelAutoRoute), the selection blends
  // Arena ELO + price + latency (Task 3.3).
  ipcMain.handle('model:route-tier', (_e, { taskType, userMessage }) => {
    try {
      const allModels = typeof db.getAllModelsMetadata === 'function'
        ? db.getAllModelsMetadata()
        : db.getAllModels().filter(m => {
            const p = db.getProvider(m.provider_id)
            return p && p.enabled
          })
      const tier = modelRouter.routeTask(taskType, userMessage || '', 0)
      const autoMode = db.getSetting('modelAutoRoute') === '1'
      const priority = db.getSetting('modelRoutingPriority') || 'quality'
      // Arena ELO keyed by model_id (from the model_score table), intent-aware.
      const scores = db.getModelScores()
      const eloData = modelAdvisor.buildEloData(scores, taskType)
      const latencyData = db.getModelLatency()
      const suggestion = modelRouter.suggestModelForTier(tier, allModels, { autoMode, priority, eloData, latencyData })
      return { tier, modelName: suggestion?.modelName || null, modelId: suggestion?.modelId || null, rationale: suggestion?.rationale || '', eloScore: suggestion?.eloScore ?? null, autoMode }
    } catch {
      return { tier: 'standard', modelName: null, rationale: 'error', autoMode: false }
    }
  })

  // Renderer replies to a permission-request via this invoke. We forward the reply
  // to the webContents EventEmitter so toolLoopCallbacks (safeWc.on('chat:permission-reply'))
  // picks it up, as well as sending it to the renderer if subscribed.
  ipcMain.handle('chat:permission-reply', (event, payload) => {
    try { event.sender.emit('chat:permission-reply', event, payload) } catch {}
    try { event.sender.send('chat:permission-reply', payload) } catch {}
    return true
  })
  // Same forwarding pattern for AskUserQuestion replies.
  ipcMain.handle('chat:question-reply', (event, payload) => {
    try { event.sender.emit('chat:question-reply', event, payload) } catch {}
    try { event.sender.send('chat:question-reply', payload) } catch {}
    return true
  })

  // ─── Permission Rules (Cline / Claude Code style auto-approval) ─────────
  ipcMain.handle('chat:permissions:list', (_e, { sessionId } = {}) => {
    return allowRulesStore.listAll(sessionId)
  })
  ipcMain.handle('chat:permissions:save', (_e, { name, ruleKey, decision, sessionIds } = {}) => {
    if (!name || !ruleKey) return { ok: false, error: 'Missing rule name or key' }
    const ok = allowRulesStore.persist(db, name, ruleKey, decision || 'allow', sessionIds ?? null)
    return ok ? { ok: true } : { ok: false, error: 'Failed to persist permission rule' }
  })
  ipcMain.handle('chat:permissions:remove', (_e, { name, ruleKey, sessionId, scope, key } = {}) => {
    if (scope === 'session' && sessionId != null) {
      const ok = allowRulesStore.removeSessionRule(sessionId, key ?? name, key ? undefined : ruleKey)
      return { ok }
    }
    const ok = allowRulesStore.removePersisted(db, name, ruleKey)
    return { ok }
  })
  ipcMain.handle('chat:permissions:applyPreset', (_e, { preset }) => {
    return allowRulesStore.applyPreset(db, preset)
  })
  ipcMain.handle('chat:permissions:dry-run', (_e, { command, mode, sessionId } = {}) => {
    try {
      const { dryRunEvaluateCommand } = require('../llm/permissions')
      const listed = allowRulesStore.listAll(sessionId)
      const sessionRules = sessionId != null
        ? (Array.isArray(listed?.session) ? listed.session.filter((r) => r && String(r.sessionId) === String(sessionId)) : [])
        : []
      const rawRules = [
        ...(Array.isArray(listed?.persisted) ? listed.persisted : []),
        ...sessionRules,
      ]
      const rules = rawRules
        .filter((r) => r && r.ruleKey && (!r.tool || r.tool === 'run_command' || r.tool === '*'))
        .map((r) => ({ action: r.decision || 'ask', pattern: String(r.ruleKey) }))
      return dryRunEvaluateCommand(String(command || ''), rules, {
        agentMode: mode ? String(mode) : 'ask',
      })
    } catch (e) {
      return { decision: 'ask', matchedRule: null, reason: String(e?.message || e), hint: null }
    }
  })

  // ─── Test & Lint On-Demand (Claude Code / Aider alignment) ────────────────
  ipcMain.handle('chat:test', async (_e, { cwd, sessionId, args } = {}) => {
    const { isAuthorizedWorkspace, getWorkspaceRoot } = require('../tools/sandbox')
    const targetRoot = cwd ? path.resolve(String(cwd)) : getWorkspaceRoot(sessionId)
    if (targetRoot && !isAuthorizedWorkspace(db, targetRoot)) {
      return { ok: false, error: 'Unauthorized workspace path', durationMs: 0 }
    }
    const { runProjectTest } = require('../llm/lintTestRepair')
    return await runProjectTest(db, { cwd: targetRoot, sessionId, args })
  })
  ipcMain.handle('chat:lint', async (_e, { cwd, sessionId, args } = {}) => {
    const { isAuthorizedWorkspace, getWorkspaceRoot } = require('../tools/sandbox')
    const targetRoot = cwd ? path.resolve(String(cwd)) : getWorkspaceRoot(sessionId)
    if (targetRoot && !isAuthorizedWorkspace(db, targetRoot)) {
      return { ok: false, error: 'Unauthorized workspace path', durationMs: 0 }
    }
    const { runProjectLint } = require('../llm/lintTestRepair')
    return await runProjectLint(db, { cwd: targetRoot, sessionId, args })
  })

  // ─── Audit log ───────────────────────────────────────────────────────────
  ipcMain.handle('audit:log', (_e, { sessionId, limit = 50 }) => {
    return db.getAuditLog(sessionId, limit)
  })
  ipcMain.handle('agent-checkpoint:list', (_e, { sessionId, messageId = null } = {}) => {
    return db.listAgentCheckpoints(sessionId, messageId)
  })
  ipcMain.handle('agent-checkpoint:rollback', (_e, { id, sessionId, force } = {}) => {
    const res = checkpoints.rollbackCheckpoint(id, { force: !!force })
    try {
      const targetSid = sessionId || res?.sessionId
      if (targetSid) require('../llm/backgroundTasks').bumpBranchGeneration(targetSid)
    } catch {}
    return res
  })

  // Trust badge: renderer queries trust score for current session
  ipcMain.handle('trust:badge', (_e, { sessionId }) => {
    try {
      if (!sessionId) return null
      const trustEngine = require('../llm/trustEngine')
      return trustEngine.getTrustBadge(db, sessionId)
    } catch {
      return null
    }
  })

  // ─── Steering IPC ────────────────────────────────────────────────────────
  ipcMain.handle('steering:steer', (_e, { sessionId, text, priority }) => {
    try {
      return steering.steer(sessionId, text, priority)
    } catch (e) {
      return { error: e.message }
    }
  })
  ipcMain.handle('steering:follow-up', (_e, { sessionId, task }) => {
    try {
      return steering.followUp(sessionId, task)
    } catch (e) {
      return { error: e.message }
    }
  })
  ipcMain.handle('steering:list-sessions', () => {
    try {
      return steering.listSessions()
    } catch (e) {
      return []
    }
  })

  // ─── Plan Step Control IPC ──────────────────────────────────────────────
  ipcMain.handle('plan:skip-step', (_e, { sessionId, stepId }) => {
    try {
      return planControl.skipStep(sessionId, stepId)
    } catch (e) {
      return { error: e.message }
    }
  })
  ipcMain.handle('plan:retry-step', (_e, { sessionId, stepId }) => {
    try {
      return planControl.retryStep(sessionId, stepId)
    } catch (e) {
      return { error: e.message }
    }
  })
  ipcMain.handle('plan:get', (_e, sessionId) => {
    try {
      if (!sessionId || !db?.getSessionPlan) return null
      return db.getSessionPlan(Number(sessionId))
    } catch {
      return null
    }
  })
  ipcMain.handle('plan:save', (_e, { sessionId, plan }) => {
    try {
      if (!sessionId || !plan || !db?.saveSessionPlan) return { ok: false }
      db.saveSessionPlan(Number(sessionId), plan)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e.message }
    }
  })
  ipcMain.handle('plan:update-step', (_e, { sessionId, stepIndex, status }) => {
    try {
      if (!sessionId || !db?.getSessionPlan) return { ok: false }
      // Number(null)/Number('')/Number(false) are all 0, so the type has to be
      // checked before coercing or a malformed request would rewrite step 0.
      let idx
      if (typeof stepIndex === 'number') {
        idx = stepIndex
      } else if (typeof stepIndex === 'string' && /^\d+$/.test(stepIndex)) {
        idx = Number(stepIndex)
      } else {
        return { ok: false, error: 'invalid stepIndex' }
      }
      if (!Number.isInteger(idx) || idx < 0) return { ok: false, error: 'invalid stepIndex' }
      // While the loop is streaming it owns the in-memory plan and its next
      // snapshot save would clobber a direct DB write — record the tick for
      // the loop to merge instead, and only persist directly when idle.
      // planControl/steering key on the raw sessionId (same convention as
      // plan:skip-step / plan:retry-step); DB calls take the numeric id.
      if (steering.isRunning(sessionId)) {
        planControl.setStatus(sessionId, stepIndex, status)
      } else {
        // Idle: persist directly and leave no queued override behind — an idle
        // tick used to stay in planControl and get applied to whatever plan the
        // next run in this session loaded or generated.
        const plan = db.getSessionPlan(Number(sessionId))
        if (!plan) return { ok: false, error: 'no plan for session' }
        const list = plan.tasks || plan.steps || plan.todos
        if (!Array.isArray(list) || !list[idx]) return { ok: false, error: 'stepIndex out of range' }
        list[idx].status = status
        db.saveSessionPlan(Number(sessionId), plan)
      }
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e.message }
    }
  })

  // ─── Trajectory IPC ──────────────────────────────────────────────────────
  ipcMain.handle('trajectory:stats', (_e, sessionId) => {
    try {
      return trajectory.getCompressionStats(sessionId)
    } catch (e) {
      return { totalCompressed: 0, turnsSinceCompression: 0 }
    }
  })

  // ─── Context Compaction IPC ─────────────────────────────────────────────
  ipcMain.handle('chat:compact', async (_e, sessionId) => {
    if (!sessionId) return { ok: false, error: 'sessionId required' }
    try {
      const session = db.getSession(sessionId)
      if (!session) return { ok: false, error: 'session not found' }
      const messages = db.getMessages(sessionId)
      if (!messages || messages.length <= 2) return { ok: false, error: '对话过短，无需压缩' }

      let sessionCfg = null
      try {
        sessionCfg = session.config ? (typeof session.config === 'string' ? JSON.parse(session.config) : session.config) : null
      } catch {}
      const modelId = sessionCfg?.modelId ?? session.model_id ?? null
      let model = modelId ? db.getModel(modelId) : null
      if (!model && typeof db.getPrimaryModel === 'function') {
        const primary = db.getPrimaryModel()
        if (primary) model = db.getModel(primary.id) || primary
      }
      if (!model) {
        model = db.getDefaultModel?.() || { model_name: 'default' }
      }
      const provider = model?.provider_id ? db.getProvider(model.provider_id) : null
      const { maybeCompact, estimateMessagesTokens } = require('../llm/compaction')

      const apiMsgs = messages.map(m => ({
        role: m.role,
        content: m.content,
      }))

      const beforeTokens = estimateMessagesTokens(apiMsgs)
      const beforeCount = apiMsgs.length
      const budget = (model?.context_window && Number(model.context_window) > 0)
        ? Number(model.context_window)
        : 32000

      let wsRoot = null
      try { wsRoot = (session.config && JSON.parse(session.config).workspace) || null } catch {}

      const compacted = await maybeCompact({
        provider,
        model,
        messages: apiMsgs,
        budget,
        sessionId,
        force: true,
        db,
        wsRoot,
      })

      if (!compacted || compacted.length >= beforeCount) {
        return { ok: false, error: '当前历史已足够紧凑，无法进一步压缩' }
      }

      const afterTokens = estimateMessagesTokens(compacted)
      return {
        ok: true,
        beforeCount,
        afterCount: compacted.length,
        beforeTokens,
        afterTokens,
      }
    } catch (e) {
      log.warn('chat:compact failed:', e.message || e)
      return { ok: false, error: e.message || String(e) }
    }
  })

  // ─── Session Forking IPC ────────────────────────────────────────────────
  ipcMain.handle('chat:fork', async (_e, { sessionId, messageId, title } = {}) => {
    const sId = Number(sessionId)
    if (!Number.isInteger(sId) || sId <= 0) {
      throw new Error(`chat:fork: sessionId must be a positive integer, got ${sessionId}`)
    }
    let mId = null
    if (messageId !== undefined && messageId !== null) {
      const parsedMid = Number(messageId)
      if (!Number.isInteger(parsedMid) || parsedMid <= 0) {
        throw new Error(`chat:fork: messageId must be a positive integer when provided, got ${messageId}`)
      }
      mId = parsedMid
    }
    const safeTitle = typeof title === 'string' && title.trim().length > 0 ? title.trim().slice(0, 255) : null
    return db.forkSession(sId, safeTitle, mId)
  })

  // ─── Editable Session Handoff IPC (Amp-style 2-step) ────────────────────
  ipcMain.handle('chat:handoff-draft', async (_e, { sessionId, goal } = {}) => {
    const sId = Number(sessionId)
    if (!Number.isInteger(sId) || sId <= 0) {
      return { ok: false, error: `chat:handoff-draft: sessionId must be a positive integer, got ${sessionId}` }
    }
    try {
      const { generateHandoffDraft } = require('../llm/handoff')
      const draft = await generateHandoffDraft({
        db,
        sessionId: sId,
        goal: typeof goal === 'string' ? goal : '',
      })
      return { ok: true, ...draft }
    } catch (e) {
      log.warn('chat:handoff-draft failed:', e.message || e)
      return { ok: false, error: e.message || String(e) }
    }
  })

  ipcMain.handle('chat:handoff-commit', async (_e, { sessionId, prompt, title, modelId, insertInitialMessage } = {}) => {
    const sId = Number(sessionId)
    if (!Number.isInteger(sId) || sId <= 0) {
      return { ok: false, error: `chat:handoff-commit: sessionId must be a positive integer, got ${sessionId}` }
    }
    try {
      const { commitHandoff } = require('../llm/handoff')
      const created = commitHandoff({
        db,
        parentSessionId: sId,
        prompt: String(prompt || ''),
        title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 255) : null,
        modelId: modelId != null ? Number(modelId) : null,
        insertInitialMessage: insertInitialMessage !== false,
      })
      return { ok: true, ...created }
    } catch (e) {
      log.warn('chat:handoff-commit failed:', e.message || e)
      return { ok: false, error: e.message || String(e) }
    }
  })

  // ─── Stage 2 Idle Next-Prompt Prediction IPC ────────────────────────────
  ipcMain.handle('chat:predict-next', async (_e, arg1, arg2) => {
    const empty = { suggestion: '', alternatives: [] }
    try {
      const featureFlags = require('../featureFlags')
      if (!featureFlags.isEnabled(db, 'composer.nextPromptPrediction')) return empty
      if (featureFlags.isEnabled(db, 'agent.poorMode')) return empty
      const payload = (arg1 && typeof arg1 === 'object') ? arg1 : { sessionId: arg1, modelId: arg2 }
      const rawSid = payload.sessionId
      if (rawSid === undefined || rawSid === null || rawSid === '') return empty
      const sid = Number(rawSid) || rawSid

      const session = db?.getSession?.(sid) || null
      let sessionCfg = null
      if (session && session.config) {
        try { sessionCfg = JSON.parse(session.config) } catch {}
      }

      const recent = (typeof db?.getRecentChatMessages === 'function'
        ? db.getRecentChatMessages(sid, 6)
        : ((db?.getMessagesForContext?.(sid) || db?.getMessages?.(sid) || [])
            .filter(m => (m.role === 'user' || m.role === 'assistant') && m.content)
            .slice(-6))) || []
      if (recent.length === 0) return empty
      const lastMsg = recent[recent.length - 1]
      if (!lastMsg || lastMsg.error || lastMsg.status === 'error' || lastMsg.status === 'aborted') {
        return empty
      }

      let targetModelId = payload.modelId || sessionCfg?.modelId
      const isProvEnabled = (p) => Boolean(p) && p.enabled !== 0 && p.enabled !== false
      const isReasoningHeavyModel = (name) => /reasoner|thinking|qwq|\bo[134](?:-|$)|\br1\b/i.test(String(name || ''))
      const isNonChatModel = (m) => {
        if (m?.model_type && String(m.model_type).toLowerCase() !== 'chat') return true
        return /(?:^|[-_/:.])(embed|embedding|whisper|tts|dall-e|imagen|moderation|rerank|bge|e5|jina-embed|speech|audio|transcrib|stable-diffusion|flux|midjourney|sora|veo)(?:$|[-_/:.\d])/i.test(String(m?.model_name || ''))
      }
      let model = targetModelId ? db?.getModel?.(targetModelId) : null
      let provider = model?.provider_id ? db?.getProvider?.(model.provider_id) : null
      if (model && !isProvEnabled(provider)) {
        model = null
        provider = null
      }
      if (!model && typeof db?.getPrimaryModel === 'function') {
        const primary = db.getPrimaryModel()
        const cand = primary ? (db?.getModel?.(primary.id) || primary) : null
        const candProv = cand?.provider_id ? db?.getProvider?.(cand.provider_id) : null
        if (cand && isProvEnabled(candProv)) {
          model = cand
          provider = candProv
        }
      }
      if (!model && typeof db?.getAllModelsMetadata === 'function') {
        const meta = db.getAllModelsMetadata() || []
        for (const item of meta) {
          const cand = db?.getModel?.(item.id) || item
          const candProv = cand?.provider_id ? db?.getProvider?.(cand.provider_id) : null
          if (cand && isProvEnabled(candProv)) {
            model = cand
            provider = candProv
            break
          }
        }
      }
      if (!model && typeof db?.getAllModels === 'function') {
        for (const item of (db.getAllModels() || [])) {
          const candProv = item?.provider_id ? db?.getProvider?.(item.provider_id) : null
          if (item && isProvEnabled(candProv)) {
            model = item
            provider = candProv
            break
          }
        }
      }
      if (!model || !model.provider_id) return empty
      if (!provider) provider = db?.getProvider?.(model.provider_id)
      if (!isProvEnabled(provider)) return empty

      // Avoid burning predict token budget on hidden chain-of-thought reasoning models
      // when a fast sibling chat model exists on the same enabled provider.
      if (isReasoningHeavyModel(model.model_name)) {
        const sameProviderList = []
        const rawList = typeof db?.getAllModelsMetadata === 'function'
          ? (db.getAllModelsMetadata() || [])
          : typeof db?.getAllModels === 'function'
            ? (db.getAllModels() || [])
            : []
        for (const item of rawList) {
          const cand = db?.getModel?.(item.id) || item
          if (cand && cand.provider_id === model.provider_id && cand.model_name && !isReasoningHeavyModel(cand.model_name) && !isNonChatModel(cand)) {
            sameProviderList.push(cand)
          }
        }
        const preferred = sameProviderList.find((c) => /deepseek-chat|mini|flash|haiku/i.test(String(c.model_name || '')))
          || sameProviderList[0]
        if (preferred) model = preferred
      }

      const prevCtrl = predictAbortControllers.get(sid)
      if (prevCtrl) {
        try { prevCtrl.abort() } catch {}
      }
      const ctrl = new AbortController()
      predictAbortControllers.set(sid, ctrl)
      const timer = setTimeout(() => {
        try { ctrl.abort() } catch {}
      }, 12000)
      if (typeof timer.unref === 'function') timer.unref()

      try {
        const transcript = recent
          .map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${String(m.content).slice(0, 500)}`)
          .join('\n')
        const { completeChat } = require('../llm/providerAdapter')
        const raw = await completeChat({
          provider,
          model,
          signal: ctrl.signal,
          messages: [
            {
              role: 'system',
              content: 'Predict up to 3 concise single-line next prompts the user is most likely to send based on the conversation. Output one prompt per line in the user\'s language, with no bullets, numbering, quotes, markdown, or explanation. Output NONE if nothing clear follows.',
            },
            { role: 'user', content: transcript },
          ],
          options: { max_tokens: 180, temperature: 0.3 },
        })
        if (ctrl.signal.aborted) return empty
        const seen = new Set()
        const alternatives = []
        for (const rawLine of String(raw || '').split(/\r?\n/)) {
          let line = rawLine.trim()
          if (!line) continue
          line = line.replace(/^(?:\d+[.)]\s+|[-*•]\s+)/, '').trim()
          line = line.replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, '').trim()
          if (!line || /^none$/i.test(line)) continue
          const clipped = line.slice(0, 160).trim()
          if (!clipped) continue
          const key = clipped.toLowerCase()
          if (seen.has(key)) continue
          seen.add(key)
          alternatives.push(clipped)
          if (alternatives.length >= 3) break
        }
        return { suggestion: alternatives[0] || '', alternatives }
      } finally {
        clearTimeout(timer)
        if (predictAbortControllers.get(sid) === ctrl) {
          predictAbortControllers.delete(sid)
        }
      }
    } catch {
      return empty
    }
  })

  // Surface the chat-send handler exports (e.g. handleChatComplete for the
  // local gateway) so main.js can register them as proxy channels.
  return chatSendState
}

// estimateTextTokens is imported from compaction.js in chat-send.handler.js
// now that the bulk of the logic lives there.

module.exports = { registerChatHandlers, clearAllowRules, registerSessionMessages, cleanupSessionControllers, activeToolLoops }
