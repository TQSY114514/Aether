// ─────────────────────────────────────────────────────────────────────────────
// backgroundTasks.js  — Feature A TaskManager
//
// Runs user-initiated tasks in isolated child sessions via runToolLoop,
// detached from any chat turn. Progress is streamed via emit callbacks
// (which task.handler routes to task:progress IPC events).
//
// Statuses（状态机 7 态，见 eventTypes.js）:
//   queued | running | plan | paused | done | cancelled | error
// `pending`（DB 存量值）在读取时归一为 `queued`。
//
// Two modes (driven by the `scheduler.queue` feature flag):
//   - queue OFF (default):  tasks run immediately, capped at the concurrency
//     limit (startTask throws when the cap is hit — legacy behavior).
//   - queue ON: tasks are enqueued with a priority (higher first), a retry
//     budget (maxRetry), and are persisted to the agent_task table so they
//     survive app restarts. restorePendingTasks() resumes pending/running
//     tasks on boot (paused tasks stay paused).
//
// Every task also writes a row to agent_task (status/result/attempts) so the
// task history panel can list past tasks after a restart.
// ─────────────────────────────────────────────────────────────────────────────

const { runToolLoop: defaultRunToolLoop } = require('./toolLoop')
const { createAllowRulesStore, buildToolLoopCallbacks } = require('../ipc/toolLoopCallbacks')
const { isValidTaskTransition, normalizeTaskStatus, TASK_PROGRESS_TYPES } = require('./eventTypes')
const featureFlags = require('../featureFlags')
const log = require('../logger')
const { getWorkspaceRoot, setWorkspaceRootForSession } = require('../tools/sandbox')

// Default concurrency cap when the user setting is absent.
const DEFAULT_CONCURRENT_TASKS = 3
// Settings key that overrides the concurrency cap (settings table, integer).
const CONCURRENCY_SETTING_KEY = 'task.concurrency'
const tasks = new Map()  // taskId (number, = agent_task row id) → record
let _db = null            // injected lazily by startTask/restorePendingTasks

// Module-level allow-rules store shared by all background tasks.
// Rules are keyed per child-sessionId so each task is isolated.
const taskAllowRules = createAllowRulesStore()

// ZCode-inspired branchGeneration isolation & notification batch coalescing:
// Prevents in-flight background tasks or subagent messages from a rolled-back /
// truncated timeline from polluting the new conversation branch, and coalesces
// multiple completed task notifications of the same priority into a single turn.
const _sessionBranchGenerations = new Map() // sessionKey -> number
const _completedNotificationQueue = []      // Array of completed task notifications

function getBranchGeneration(sessionId) {
  const key = String(sessionId ?? 'default')
  return _sessionBranchGenerations.get(key) || 0
}

function bumpBranchGeneration(sessionId) {
  const key = String(sessionId ?? 'default')
  const next = getBranchGeneration(sessionId) + 1
  _sessionBranchGenerations.set(key, next)
  // Purge any queued notifications belonging to an older branch generation
  for (let i = _completedNotificationQueue.length - 1; i >= 0; i -= 1) {
    const item = _completedNotificationQueue[i]
    if (String(item.parentSessionId ?? item.sessionId ?? 'default') === key && item.branchGeneration < next) {
      _completedNotificationQueue.splice(i, 1)
    }
  }
  return next
}

function enqueueTaskNotification(notification) {
  if (!notification) return false
  const targetSession = notification.parentSessionId ?? notification.sessionId ?? 'default'
  const currentGen = getBranchGeneration(targetSession)
  const itemGen = notification.branchGeneration ?? currentGen
  if (itemGen < currentGen) {
    // Discard stale notification from a rolled-back branch generation
    return false
  }
  _completedNotificationQueue.push({
    ...notification,
    parentSessionId: targetSession,
    priority: Number(notification.priority) || 0,
    branchGeneration: itemGen,
    completedAt: notification.completedAt || Date.now(),
  })
  return true
}

/**
 * Drain all pending task notifications for `sessionId` that share the highest
 * pending priority and match the current `branchGeneration` (ZCode dequeueNextBatch).
 */
const URGENT_NOTIFICATION_STATUSES = new Set(['error', 'failed', 'blocked', 'refused', 'ask', 'merge_conflict'])

function isUrgentNotification(item) {
  if (!item) return false
  if (item.urgent === true) return true
  return URGENT_NOTIFICATION_STATUSES.has(String(item.status || '').toLowerCase())
}

function dequeueCompletedBatch(sessionId) {
  const key = String(sessionId ?? 'default')
  const currentGen = getBranchGeneration(sessionId)
  // First purge any stale items for this session
  for (let i = _completedNotificationQueue.length - 1; i >= 0; i -= 1) {
    const item = _completedNotificationQueue[i]
    if (String(item.parentSessionId ?? item.sessionId ?? 'default') === key && item.branchGeneration < currentGen) {
      _completedNotificationQueue.splice(i, 1)
    }
  }
  const candidates = _completedNotificationQueue.filter(
    (item) => String(item.parentSessionId ?? item.sessionId ?? 'default') === key
  )
  if (candidates.length === 0) return Object.freeze([])

  // Capy-inspired urgent bypass: failures, refusals, open Asks, and merge conflicts bypass coalescing.
  const urgentIdx = _completedNotificationQueue.findIndex(
    (item) => String(item.parentSessionId ?? item.sessionId ?? 'default') === key && isUrgentNotification(item)
  )
  if (urgentIdx !== -1) {
    const [urgentItem] = _completedNotificationQueue.splice(urgentIdx, 1)
    return Object.freeze([urgentItem])
  }

  const maxPriority = Math.max(...candidates.map((c) => Number(c.priority) || 0))
  const batch = []
  for (let i = _completedNotificationQueue.length - 1; i >= 0; i -= 1) {
    const item = _completedNotificationQueue[i]
    if (
      String(item.parentSessionId ?? item.sessionId ?? 'default') === key &&
      (Number(item.priority) || 0) === maxPriority
    ) {
      batch.unshift(item)
      _completedNotificationQueue.splice(i, 1)
    }
  }
  return Object.freeze(batch)
}

/**
 * Atomically claim a queued task in SQLite (`agent_task` table) so parallel
 * workers never execute the same task twice (Capy Atomic Issue Board pattern).
 */
function claimTaskAtomic(db, taskId, ownerId) {
  if (!db || typeof db.prepare !== 'function' || taskId == null || !ownerId) {
    return { ok: false, owner: null, error: 'invalid_claim_args' }
  }
  const owner = String(ownerId)
  try {
    const res = db.prepare(
      "UPDATE agent_task SET status = 'running', owner_id = ?, updated_at = datetime('now','localtime') WHERE id = ? AND status IN ('queued', 'pending')"
    ).run(owner, taskId)
    if (res && Number(res.changes) === 1) {
      return { ok: true, owner, taskId }
    }
    const cur = db.prepare('SELECT status, owner_id FROM agent_task WHERE id = ? LIMIT 1').get(taskId)
    if (!cur) return { ok: false, owner: null, error: 'task_not_found' }
    return { ok: false, owner: cur.owner_id || null, status: cur.status, error: 'already_claimed' }
  } catch (e) {
    return { ok: false, owner: null, error: String(e?.message || e) }
  }
}

function formatNotificationBatch(batch) {
  if (!Array.isArray(batch) || batch.length === 0) return ''
  if (batch.length === 1) {
    const item = batch[0]
    return `[Background Task #${item.taskId} (${item.status})]: ${item.finalContent || item.error || item.title || ''}`
  }
  const lines = [`[Background Tasks Completed (${batch.length} coalesced)]:`]
  for (const item of batch) {
    lines.push(`- Task #${item.taskId} (${item.title || 'untitled'} — ${item.status}): ${(item.finalContent || item.error || '').slice(0, 500)}`)
  }
  return lines.join('\n')
}

// Injected by initBackgroundTasks — provides access to the main BrowserWindow
// webContents so permission/question dialog events reach the global renderer.
let _getWebContents = () => null

// Dependency injection point: tests override runToolLoop; production keeps
// the real toolLoop (same shape as the ExecutionBackend plugin contract).
let _runToolLoop = defaultRunToolLoop

function setDatabase(db) {
  _db = db
  if (db && taskAllowRules && typeof taskAllowRules.setDb === 'function') {
    taskAllowRules.setDb(db)
  }
}

function initBackgroundTasks({ getWebContents, db, runToolLoop }) {
  _getWebContents = getWebContents
  if (db) setDatabase(db)
  if (typeof runToolLoop === 'function') _runToolLoop = runToolLoop
}

const TASK_PROGRESS_TYPE_SET = new Set(TASK_PROGRESS_TYPES)

/**
 * Build the `emit` that every task starter must pass to startTask — it calls
 * emit() unconditionally on completion. Shared so tool-loop follow-ups reach
 * the same task:done + notification route as IPC-started tasks.
 */
function createTaskEmitter() {
  return function emitTaskEvent(taskId, evt) {
    try {
      const wc = _getWebContents()
      if (!wc || wc.isDestroyed()) return
      if (TASK_PROGRESS_TYPE_SET.has(evt.type)) {
        wc.send('task:progress', { taskId, type: evt.type, payload: evt.payload })
      } else if (evt.type === 'done') {
        wc.send('task:done', evt.payload)
        notifyTerminal(wc, taskId, evt.payload, 'Aether 任务完成', String(evt.payload?.finalContent || '').slice(0, 80) || '后台任务已完成')
      } else if (evt.type === 'cancelled') {
        wc.send('task:cancelled', evt.payload)
      } else if (evt.type === 'error') {
        wc.send('task:error', evt.payload)
        notifyTerminal(wc, taskId, evt.payload, 'Aether 任务失败', String(evt.payload?.error || '').slice(0, 80) || '任务失败')
      }
    } catch {}
  }
}

// Gate on isFocused so a notification never interrupts a foreground user.
function notifyTerminal(wc, taskId, payload, title, body) {
  try {
    const { Notification, BrowserWindow } = require('electron')
    if (!Notification.isSupported() || wc.isFocused()) return
    const n = new Notification({ title, body, silent: false })
    n.on('click', () => {
      try {
        const win = BrowserWindow.fromWebContents(wc) || BrowserWindow.getAllWindows()[0]
        if (win) {
          if (win.isMinimized()) win.restore()
          win.show()
          win.focus()
        }
        const targetSessionId = payload?.sessionId || getTask(taskId, _db)?.sessionId
        if (targetSessionId && !wc.isDestroyed()) {
          wc.send('session:switch-requested', { sessionId: Number(targetSessionId), taskId: String(taskId) })
        }
      } catch {}
    })
    n.show()
  } catch {}
}

// ─── Internal helpers ─────────────────────────────────────────────────────

function queueModeEnabled() {
  try { return !!_db && featureFlags.isEnabled(_db, 'scheduler.queue') } catch { return false }
}

function stripRecord(record) {
  // Remove internal-only / non-structured-cloneable fields before sending to renderer.
  const { controller, emit, db: _recDb, ...rest } = record
  return rest
}

function persist(record) {
  if (!_db || !record?.rowId) return
  try {
    // Persist via the DB-safe status name (queued → queued; legacy pending → queued).
    _db.updateAgentTask(record.rowId, {
      status: record.status === 'pending' ? 'queued' : record.status,
      error: record.error ?? null,
      result: record.finalContent ?? null,
      attempts: record.attempts,
      max_retry: record.maxRetry,
      tool_journal: record.toolJournal && record.toolJournal.length ? JSON.stringify(record.toolJournal) : null,
    })
  } catch (err) { log.warn(`backgroundTasks: persist failed: ${err.message}`) }
}

// Channel → task:progress `type` mapping for progress events.
const CHANNEL_TO_TYPE = {
  'chat:tool-call':   'tool-call',
  'chat:plan-step':   'plan-step',
  'chat:status':      'status',
  'chat:todo-update': 'todo-update',
  'chat:tool-stream': 'chunk',
}
// Dialog/thinking channels that must reach the renderer directly.
const DIALOG_CHANNELS = new Set([
  'chat:permission-request',
  'chat:question',
  'chat:permission-expired',
  'chat:question-expired',
  'chat:thinking-start',
  'chat:thinking-end',
])

const noopEmit = () => {}

// Build the send adapter that maps toolLoop channels to task:progress events.
function buildSendAdapter(record) {
  return function sendAdapter(channel, payload) {
    const type = CHANNEL_TO_TYPE[channel]
    if (type) {
      let mappedPayload
      switch (channel) {
        case 'chat:tool-call':   mappedPayload = payload.tool;                               break
        case 'chat:plan-step':   mappedPayload = payload.step;                               break
        case 'chat:status':      mappedPayload = { text: payload.text, kind: payload.kind }; break
        case 'chat:todo-update': mappedPayload = payload.todos;                              break
        case 'chat:tool-stream': mappedPayload = { text: payload.text, done: payload.done }; break
        default:                 mappedPayload = payload
      }
      try { record.emit(record.id, { type, payload: mappedPayload }) } catch {}
    } else if (DIALOG_CHANNELS.has(channel)) {
      // Permission/question dialogs must reach the global renderer so the user
      // can approve from any screen. Augment with the child sessionId so the
      // UI can label it as a background task.
      try {
        const wc = _getWebContents()
        if (wc && !wc.isDestroyed()) wc.send(channel, { ...payload, sessionId: record.sessionId })
      } catch {}
    }
  }
}

/** Active execution count (paused tasks still hold their execution slot). */
function runningCount() {
  let n = 0
  for (const t of tasks.values()) {
    if (t.status === 'running' || t.status === 'paused') n++
  }
  return n
}

// Read the configurable concurrency limit: settings `task.concurrency`
// (integer) wins; falls back to the feature-flagged default.
function getConcurrencyLimit() {
  try {
    if (_db && typeof _db.getSetting === 'function') {
      const v = _db.getSetting(CONCURRENCY_SETTING_KEY)
      const n = Number(v)
      if (Number.isFinite(n) && n >= 1) return n
    }
  } catch {}
  return DEFAULT_CONCURRENT_TASKS
}

// ─── Scheduler (queue mode) ───────────────────────────────────────────────

let _dispatching = false

/**
 * Pick the highest-priority pending task and start it while the concurrency
 * cap allows. Called after every state change that frees a slot.
 */
async function maybeDispatch() {
  if (_dispatching) return
  _dispatching = true
  try {
    const cap = getConcurrencyLimit()
    while (runningCount() < cap) {
      // Candidates: queued only (plan/paused tasks are not auto-dispatched).
      const pending = Array.from(tasks.values()).filter(t => t.status === 'queued' || t.status === 'pending')
      if (!pending.length) break
      // Higher priority first; ties go to the older task.
      pending.sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt)
      const t = pending[0]
      let guardrailsOn = false
      try {
        guardrailsOn = require('../featureFlags').isEnabled(_db, 'agent.runtimeGuardrails')
      } catch { guardrailsOn = false }
      if (guardrailsOn && _db && typeof _db.prepare === 'function' && t.rowId != null) {
        const ownerId = `pid:${process.pid}`
        const claim = claimTaskAtomic(_db, t.rowId, ownerId)
        if (!claim.ok && claim.error === 'already_claimed') {
          t.status = claim.status || 'running'
          persist(t)
          continue
        }
        if (claim.ok) {
          t.ownerId = ownerId
        }
      }
      t.status = 'running'
      persist(t)
      runTask(t)
    }
  } finally {
    _dispatching = false
  }
}

// ─── Task execution ───────────────────────────────────────────────────────

// Deferred promise gate used for pause/resume. Settles (resolve) on resume,
// rejects on abort. Resolves immediately when unlocked.
function createGate() {
  let resolveFn = null
  let rejectFn = null
  let locked = false
  const gate = new Promise((res, rej) => { resolveFn = res; rejectFn = rej })
  return {
    /** Block callers until release() or fail(). */
    get promise() { return gate },
    lock() {
      if (locked) return gate
      // (re)create a fresh gate only when unlocked → a single pending gate.
      locked = true
      const g = new Promise((res, rej) => { resolveFn = res; rejectFn = rej })
      // An early cancel may reject before waitIfPaused() reaches await.
      g.catch(() => {})
      Object.defineProperty(this, 'promise', { value: g, configurable: true })
      return g
    },
    release() { if (locked) { locked = false; resolveFn() } },
    abort()  { if (locked) { locked = false; const e = new Error('aborted'); e.name = 'AbortError'; rejectFn(e) } },
    get locked() { return locked },
  }
}

/**
 * Actually run the tool loop for a task record. Called from maybeDispatch
 * (queue mode) or directly from startTask (legacy mode). Resolves when the
 * run finishes; status + DB are updated and the next queued task is released.
 */
async function runTask(record) {
  const db = record.db || _db
  const { id, sessionId, content, agentMode, emit } = record

  const sendAdapter = buildSendAdapter(record)

  if (record._reentry) return // defensive: no double-run
  record._reentry = true

  // ── Resolve model / provider each run (may have been deleted meanwhile) ──
  const model    = db.getModel(record.modelId)
  const provider = model ? db.getProvider(model.provider_id) : null
  if (!model || !provider) {
    const errMsg = !model ? '模型未找到' : '供应商未找到'
    record.status = 'error'
    record.error = errMsg
    persist(record)
    emit(id, { type: 'error', payload: { taskId: id, error: errMsg } })
    notifySlotFree()
    return
  }

  // ── plan 模式：先停留在 plan 态，等待批准后才进入执行循环 ─────────────
  // 批准动作 = resumeTask(id)（IPC task:resume）。计划阶段不消费调度槽位。
  if (agentMode === 'plan' && record.status === 'queued') {
    record.status = 'plan'
    persist(record)
    record._reentry = false
    emit(id, { type: 'status', payload: { text: '规划阶段：等待批准后开始执行', kind: 'plan' } })
    notifySlotFree()
    return
  }

  // ── Create the initial (empty) assistant message row ─────────────────────
  let msgId
  try {
    const asstMsg = db.addMessage({ session_id: sessionId, role: 'assistant', content: '', status: 'success' })
    msgId = Number(asstMsg?.lastInsertRowid ?? asstMsg)
  } catch (e) {
    record.status = 'error'
    record.error = `failed to create assistant message: ${e.message}`
    persist(record)
    emit(id, { type: 'error', payload: { taskId: id, error: record.error } })
    notifySlotFree()
    return
  }

  const controller = new AbortController()
  record.controller = controller

  // Pause gate: runToolLoop waits here between iterations when paused.
  // Resumes on resumeTask, aborts on cancelTask.
  const gate = createGate()
  record.gate = gate

  let finalContent = ''
  const acquirePower = () => {
    try { return require('../powerBlocker').acquire(`bg-task:${id}`) } catch { return () => {} }
  }
  let releasePower = acquirePower()
  try {
    const cb = buildToolLoopCallbacks({
      db,
      send: sendAdapter,
      getWc: () => { const w = _getWebContents(); return w && !w.isDestroyed() ? w : null },
      sessionId,
      msgId,
      controller,
      source: 'task',
      allowRules: taskAllowRules,
      thinkingSupported: false,
    })

    finalContent = await _runToolLoop({
      provider,
      model,
      messages: [{ role: 'user', content }],
      tools: true,
      signal: controller.signal,
      agentMode: record.agentMode,
      maxIterations: 25,
      sessionId,
      messageId: msgId,
      taskId: id,
      db,
      autoCommit: false,
      toolJournal: record.toolJournal || [],
      onJournalEntry: (entry) => {
        if (!record.toolJournal) record.toolJournal = []
        record.toolJournal.push(entry)
        persist(record)
      },
      waitIfPaused: async () => {
        if (record.status === 'paused') {
          releasePower()
          try {
            await gate.promise      // waits until resume (release) or abort (reject)
          } finally {
            if (record.status !== 'cancelled') {
              releasePower = acquirePower()
            }
          }
        }
      },
      ...cb,
    })

    // ── Success ──────────────────────────────────────────────────────────
    // A paused task cancelled while waiting at the gate causes gate.abort() to
    // reject, which the tool loop may catch internally and return normally from.
    // Guard against overwriting a 'cancelled' status set by cancelTask().
    if (record.status === 'cancelled') {
      try { db.updateMessage(msgId, { content: finalContent ?? '', status: 'aborted' }) } catch {}
      record.controller = null
      persist(record)
      notifySlotFree()
      return
    }
    try { db.updateMessage(msgId, { content: finalContent, status: 'success' }) } catch {}
    record.status       = 'done'
    record.finalContent = finalContent
    record.controller   = null
    const targetParent = record.parentSessionId ?? sessionId
    if ((record.branchGeneration ?? 0) < getBranchGeneration(targetParent)) {
      record.staleBranchDiscarded = true
      persist(record)
    } else {
      persist(record)
      enqueueTaskNotification({
        taskId: id,
        sessionId,
        parentSessionId: targetParent,
        priority: record.priority,
        branchGeneration: record.branchGeneration ?? getBranchGeneration(targetParent),
        status: 'done',
        title: record.title,
        finalContent,
      })
      emit(id, { type: 'done', payload: { taskId: id, sessionId, finalContent } })
    }

  } catch (err) {
    record.controller = null
    if (err.name === 'AbortError') {
      // ── Cancelled ────────────────────────────────────────────────────
      try { db.updateMessage(msgId, { content: finalContent ?? '', status: 'aborted' }) } catch {}
      record.status = 'cancelled'
      persist(record)
      emit(id, { type: 'cancelled', payload: { taskId: id, sessionId } })
    } else {
      // ── Error — retryable while the budget remains ────────────────────
      const errMsg = err.message || String(err)
      record.attempts += 1
      if (record.attempts < record.maxRetry) {
        record.status = 'queued'
        record.error = errMsg
        record._reentry = false // allow the retry runTask to enter
        persist(record)
        emit(id, { type: 'status', payload: { text: `自动重试 (${record.attempts}/${record.maxRetry})`, kind: 'info' } })
        notifySlotFree()
        return
      }
      record.error = errMsg
      record.status = 'error'
      const targetParent = record.parentSessionId ?? sessionId
      if ((record.branchGeneration ?? 0) < getBranchGeneration(targetParent)) {
        record.staleBranchDiscarded = true
        persist(record)
      } else {
        persist(record)
        try { db.updateMessage(msgId, { content: finalContent ?? '', status: 'error', error_message: errMsg }) } catch {}
        enqueueTaskNotification({
          taskId: id,
          sessionId,
          parentSessionId: targetParent,
          priority: record.priority,
          branchGeneration: record.branchGeneration ?? getBranchGeneration(targetParent),
          status: 'error',
          title: record.title,
          error: errMsg,
        })
        emit(id, { type: 'error', payload: { taskId: id, sessionId, error: errMsg } })
      }
    }
  } finally {
    releasePower()
  }

  notifySlotFree()
}

// ─── Deferred follow-ups (concurrency-full deferral) ───────────────────────
// Outside queue mode startTask throws when the concurrency cap is already
// reached, and nothing is persisted at that point — so a follow-up the agent
// already accepted used to be dropped outright. Deferred sessions are retried
// from notifySlotFree() every time a task finishes and frees a slot.
const _deferredFollowUps = new Map()   // sessionId -> { db, modelId }
const _drainingSessions = new Set()
const _followUpRetryTimers = new Map()
function clearFollowUpRetryTimer(sessionId) {
  const timer = _followUpRetryTimers.get(sessionId)
  if (timer !== undefined) {
    clearTimeout(timer)
    _followUpRetryTimers.delete(sessionId)
  }
}
function scheduleFollowUpRetry(sessionId) {
  if (_followUpRetryTimers.has(sessionId)) return
  const timer = setTimeout(() => {
    _followUpRetryTimers.delete(sessionId)
    if (_deferredFollowUps.has(sessionId)) dispatchPendingFollowUps(sessionId).catch(() => {})
  }, 5000)
  _followUpRetryTimers.set(sessionId, timer)
}

function isConcurrencyFull(e) {
  return String(e?.message || e || '').includes('已达最大并发任务数')
}

function notifySlotFree() {
  // Every state change that frees a counted slot funnels through here: the queue
  // dispatcher first, then any follow-up waiting on a slot.
  try { maybeDispatch() } catch {}
  if (_deferredFollowUps.size === 0) return
  for (const sid of Array.from(_deferredFollowUps.keys())) {
    void dispatchPendingFollowUps(sid).catch(() => {})
  }
}

/**
 * Start every pending follow-up for `sessionId` as a background task.
 *
 * Supplying db/modelId registers the session for later retries; calls without
 * them (from notifySlotFree) reuse what was registered. Follow-ups that hit the
 * concurrency cap stay pending instead of failing, so nothing the user typed is
 * lost while slots are busy.
 */
async function dispatchPendingFollowUps(sessionId, { db, modelId } = {}) {
  if (db && modelId) _deferredFollowUps.set(sessionId, { db, modelId })
  const deferred = _deferredFollowUps.get(sessionId)
  if (!deferred || _drainingSessions.has(sessionId)) return { started: 0, waiting: 0 }

  const steering = require('./steering')
  const pending = steering.getPendingFollowUps(sessionId)
  if (!pending || pending.length === 0) {
    _deferredFollowUps.delete(sessionId)
    clearFollowUpRetryTimer(sessionId)
    return { started: 0, waiting: 0 }
  }

  // Session liveness guard: deleting a session should abandon its queued follow-ups.
  // Without this check a slot-free would restart work the user explicitly discarded.
  //
  // isSessionAlive returns three values:
  //   true  — session row exists; safe to start the follow-up.
  //   false — session was deleted; abandon all queued follow-ups.
  //   null  — cannot determine (adapter has no getSession, or the lookup threw);
  //           keep the registration intact and retry on the next slot-free.
  //           This is intentionally neither fail-open nor fail-closed: treating
  //           null as 'dead' would discard live work during a transient DB error;
  //           treating it as 'alive' would resurrect a deleted session's work.
  function isSessionAlive(db, id) {
    if (!db) return null
    if (typeof db.getSession === 'function') {
      try {
        const num = Number(id)
        if (Number.isFinite(num)) return !!db.getSession(num)
        return true
      } catch {
        return null
      }
    }
    if (typeof db.prepare === 'function') {
      try {
        const num = Number(id)
        if (Number.isFinite(num)) {
          return !!db.prepare('SELECT 1 FROM session WHERE id = ?').get(num)
        }
        return true
      } catch {
        return null
      }
    }
    return null
  }
  const alive = isSessionAlive(deferred.db, sessionId)
  if (alive === null) {
    // Unknown — leave every follow-up queued and the registration intact.
    // Schedule a retry in case no future slot-free arrives (e.g. all tasks
    // are paused or the queue is empty) so a transient DB error doesn't
    // permanently strand the follow-ups once the database recovers.
    scheduleFollowUpRetry(sessionId)
    return { started: 0, waiting: pending.length }
  }
  if (!alive) {
    _deferredFollowUps.delete(sessionId)
    clearFollowUpRetryTimer(sessionId)
    for (const fu of pending) steering.failFollowUp(sessionId, fu.id, 'session unavailable or deleted')
    return { started: 0, waiting: 0 }
  }

  _drainingSessions.add(sessionId)
  let started = 0
  let waiting = 0
  try {
    for (const fu of pending) {
      if (!fu.text) {
        steering.failFollowUp(sessionId, fu.id, 'follow-up missing text')
        continue
      }
      const currentAlive = isSessionAlive(deferred.db, sessionId)
      if (currentAlive === false) {
        steering.failFollowUp(sessionId, fu.id, 'session unavailable or deleted')
        break
      }
      try {
        await startTask({
          db: deferred.db,
          parentSessionId: sessionId,
          content: fu.text,
          modelId: deferred.modelId,
          agentMode: 'ask',
          emit: createTaskEmitter(),
        })
        steering.completeFollowUp(sessionId, fu.id)
        started++
      } catch (e) {
        if (isConcurrencyFull(e)) { waiting++; continue }
        steering.failFollowUp(sessionId, fu.id, e?.message)
      }
    }
  } finally {
    _drainingSessions.delete(sessionId)
    // `pending` was a snapshot: anything queued while this drain awaited
    // startTask is missing from it. Keep the registration whenever anything is
    // still pending, or those entries sit forever with nothing to retry them.
    // `null` means "could not tell" — that must keep the registration too, or a
    // throw here would strand the follow-ups with no retry path.
    let stillPending = null
    try { stillPending = require('./steering').getPendingFollowUps(sessionId).length } catch {}
    if (waiting === 0 && stillPending === 0) {
      _deferredFollowUps.delete(sessionId)
      clearFollowUpRetryTimer(sessionId)
    } else if (waiting === 0 && stillPending > 0) {
      // New items arrived during the drain and slots were never saturated —
      // no future slot-free is guaranteed, so drain again or they strand.
      void dispatchPendingFollowUps(sessionId).catch(() => {})
    }
  }
  return { started, waiting }
}

// ─── Public API ───────────────────────────────────────────────────────────

/**
 * Start a new background task in an isolated child session.
 *
 * @param {object}   opts
 * @param {object}   opts.db              database handle
 * @param {number}   [opts.parentSessionId] (informational, not used in child)
 * @param {string}   opts.content         user request text
 * @param {number}   opts.modelId         model to run
 * @param {string}   [opts.agentMode]     'ask'|'auto'|'yolo' etc. (default 'ask')
 * @param {number}   [opts.priority]      queue priority, higher runs first (default 0)
 * @param {number}   [opts.maxRetry]      retry budget (default 2)
 * @param {function} opts.emit            (taskId, { type, payload }) → void
 * @returns {Promise<{ taskId: number, sessionId: number }>}
 */
async function startTask({ db, parentSessionId, content, modelId, agentMode = 'ask', priority = 0, maxRetry = 2, emit }) {
  setDatabase(db)

  const queueOn = queueModeEnabled()

  // ── Concurrency guard (legacy mode only; queue mode enqueues instead) ──
  if (!queueOn && runningCount() >= getConcurrencyLimit() && agentMode !== 'plan') {
    throw new Error('已达最大并发任务数')
  }

  const title     = `任务: ${content.slice(0, 30)}`
  const inheritedWorkspace = (() => {
    try { return getWorkspaceRoot(parentSessionId) || null } catch { return null }
  })()

  // Background tasks are runtime children, not user chat sessions.
  // Preserve the parent workspace so the task operates on the same project.
  let childSessionId
  try {
    const result = db.createSession({
      title,
      persona_id: null,
      parentSessionId: parentSessionId ?? null,
      config: inheritedWorkspace ? { workspace: inheritedWorkspace } : null,
      session_kind: 'task',
    })
    childSessionId = result?.lastInsertRowid || result
    if (inheritedWorkspace) setWorkspaceRootForSession(childSessionId, inheritedWorkspace)
  } catch (e) {
    throw new Error(`startTask: failed to create child session: ${e.message}`)
  }
  db.addMessage({ session_id: childSessionId, role: 'user', content })

  const rowId = db.createAgentTask({
    session_id: childSessionId,
    parent_session_id: parentSessionId ?? null,
    title,
    content,
    model_id: modelId,
    agent_mode: agentMode,
    priority,
    max_retry: maxRetry,
  })

  const targetParentSession = parentSessionId ?? childSessionId
  const record = {
    id: rowId,
    rowId,
    db,
    sessionId: childSessionId,
    parentSessionId: targetParentSession,
    branchGeneration: getBranchGeneration(targetParentSession),
    // plan 模式先入 plan 态（runTask 首个分支处理）；否则 queued（queue 模式）或 running（legacy）。
    status: agentMode === 'plan' ? 'plan' : (queueOn ? 'queued' : 'running'),
    title,
    content,
    modelId,
    agentMode,
    priority,
    maxRetry,
    attempts: 0,
    createdAt: Date.now(),
    finalContent: null,
    error: null,
    toolJournal: [],
    controller: null,
    gate: null,
    emit,
  }
  tasks.set(rowId, record)
  persist(record) // row 记录初始状态

  if (queueOn) {
    maybeDispatch()
  } else if (agentMode === 'plan') {
    // plan 模式的任务不直接进入执行循环（等批准），仅广播 started。
  } else {
    runTask(record)
  }

  return { taskId: rowId, sessionId: childSessionId }
}

/**
 * Abort a running task (or a queued/plan/paused one — it is cancelled directly).
 * The running task's catch block handles status update and the
 * 'cancelled' emit. Also fails any open pause gate so a paused task unwinds.
 */
const _subagentControllers = new Map()

function registerSubagentController(taskId, controller) {
  if (taskId && controller) _subagentControllers.set(taskId, controller)
}

function unregisterSubagentController(taskId) {
  if (taskId) _subagentControllers.delete(taskId)
}

function cancelTask(taskId) {
  let handled = false
  const subCtrl = _subagentControllers.get(taskId)
  if (subCtrl) {
    try { subCtrl.abort() } catch {}
    _subagentControllers.delete(taskId)
    if (_db && typeof _db.updateAgentTask === 'function') {
      try { _db.updateAgentTask(taskId, { status: 'cancelled' }) } catch {}
    }
    handled = true
  }
  const t = tasks.get(taskId)
  if (!t) return handled
  if (t.status === 'running' && t.controller) {
    try { t.controller.abort(); if (t.gate) t.gate.abort() } catch {}
    handled = true
  } else if (t.status === 'queued' || t.status === 'pending' || t.status === 'plan' || t.status === 'paused') {
    const wasPaused = t.status === 'paused'
    // Pause only takes effect at the next loop boundary, so a paused task's
    // in-flight model call is still running. Abort before releasing the slot or
    // the call we just freed a slot for overlaps it and breaches the cap.
    if (t.controller) { try { t.controller.abort() } catch {} }
    t.status = 'cancelled'
    t.controller = null
    if (t.gate) { try { t.gate.abort() } catch {} }
    persist(t)
    try { t.emit(taskId, { type: 'cancelled', payload: { taskId } }) } catch {}
    if (!wasPaused) notifySlotFree()
    handled = true
  }
  return handled
}

/**
 * Pause a running task. Takes effect at the next iteration boundary of the
 * tool loop (the waitIfPaused gate); a long single model call is not
 * interrupted mid-flight.
 */
function pauseTask(taskId) {
  const t = tasks.get(taskId)
  if (!t) return false
  if (t.status !== 'running' || !t.controller || !t.gate) return false
  t.status = 'paused'
  persist(t)
  // Lock the gate so waitIfPaused awaits a promise that resume/cancel can
  // actually settle. Without this, the initial unlocked promise never settles
  // and a paused task reserves its slot forever (queue starvation).
  try { t.gate.lock() } catch {}
  try { t.emit(taskId, { type: 'paused', payload: { taskId, text: '已暂停' } }) } catch {}
  // The tool/model call may still be active until it reaches waitIfPaused;
  // keep this task's execution slot reserved while it is paused.
  return true
}

/**
 * Resume a paused task — or approve a plan-mode task (plan → queued, then
 * dispatch; the gate uses the same path for a paused run).
 */
function resumeTask(taskId) {
  const t = tasks.get(taskId)
  if (!t) return false
  if (t.status === 'paused') {
    t.status = 'running'
    persist(t)
    if (t.gate) { try { t.gate.release() } catch {} }
    try { t.emit(taskId, { type: 'resumed', payload: { taskId, text: '已恢复' } }) } catch {}
    return true
  }
  if (t.status === 'plan') {
    // 批准计划：进入队列（等待调度），或直接运行（legacy queue 关闭时）。
    t.status = queueModeEnabled() ? 'queued' : 'running'
    persist(t)
    if (queueModeEnabled()) { maybeDispatch() } else { t._reentry = false; runTask(t) }
    try { t.emit(taskId, { type: 'resumed', payload: { taskId, text: '计划已批准，开始执行' } }) } catch {}
    return true
  }
  return false
}

/**
 * List all tasks, newest first, with internal-only fields stripped.
 * Merges the in-memory map with persisted rows (for history across restarts).
 */
function listTasks(db) {
  const out = Array.from(tasks.values())
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(stripRecord)

  const seen = new Set(out.map(t => t.id))
  const rows = (db && typeof db.listAgentTasks === 'function') ? (db.listAgentTasks(200) || []) : []
  for (const r of rows) {
    if (seen.has(r.id)) continue
    seen.add(r.id)
    out.push({
      id: r.id,
      sessionId: r.session_id,
      parentSessionId: r.parent_session_id ?? null,
      status: normalizeTaskStatus(r.status),
      title: r.title,
      content: r.content,
      priority: r.priority,
      attempts: r.attempts,
      maxRetry: r.max_retry,
      createdAt: new Date(r.created_at).getTime(),
      finalContent: r.result,
      error: r.error,
    })
  }
  return out
}

/**
 * Get a single task record (raw, includes controller/emit — for internal use),
 * falling back to the persisted row after a restart.
 */
function getTask(taskId, db) {
  const t = tasks.get(taskId)
  if (t) return t
  if (db && typeof db.getAgentTask === 'function') {
    const r = db.getAgentTask(taskId)
    if (r) return {
      id: r.id, sessionId: r.session_id, parentSessionId: r.parent_session_id ?? null, status: normalizeTaskStatus(r.status), title: r.title,
      content: r.content, modelId: r.model_id, agentMode: r.agent_mode,
      priority: r.priority, attempts: r.attempts, maxRetry: r.max_retry,
      createdAt: new Date(r.created_at).getTime(),
      finalContent: r.result, error: r.error,
      toolJournal: r.tool_journal ? (() => { try { return JSON.parse(r.tool_journal) } catch { return [] } })() : [],
      controller: null, emit: noopEmit,
    }
  }
  return null
}

/**
 * 将 DB 行转成内存 record（restorePendingTasks / 持久化回读共用）。
 * status 归一：pending → queued。
 */
function rowToRecord(r) {
  return {
    id: r.id,
    rowId: r.id,
    db: _db,
    sessionId: r.session_id,
    parentSessionId: r.parent_session_id ?? null,
    status: normalizeTaskStatus(r.status),
    title: r.title,
    content: r.content,
    modelId: r.model_id,
    agentMode: r.agent_mode || 'ask',
    priority: r.priority,
    maxRetry: Math.max(r.max_retry, 1),
    attempts: r.attempts,
    continuationOf: r.continuation_of != null ? Number(r.continuation_of) : null,
    continuationCount: Number(r.continuation_count) || 0,
    createdAt: new Date(r.created_at).getTime(),
    finalContent: r.result,
    error: r.error,
    toolJournal: r.tool_journal ? (() => { try { return JSON.parse(r.tool_journal) } catch { return [] } })() : [],
    controller: null,
    gate: null,
    emit: noopEmit,
  }
}

function _isOtherProcessAlive(ownerId) {
  if (!ownerId || typeof ownerId !== 'string') return false
  const m = ownerId.match(/^pid:(\d+)$/)
  if (!m) return false
  const pid = Number(m[1])
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    // EPERM means the process exists under another user; ESRCH means it is gone.
    return !!(e && e.code === 'EPERM')
  }
}

function _isSessionEligibleForContinuation(db, row) {
  if (!db || typeof db.getSession !== 'function') return true
  const checkIds = []
  if (row.parent_session_id != null) checkIds.push(Number(row.parent_session_id))
  if (row.session_id != null && Number(row.session_id) !== Number(row.parent_session_id)) {
    checkIds.push(Number(row.session_id))
  }
  for (const sid of checkIds) {
    if (!Number.isFinite(sid) || sid <= 0) continue
    try {
      const s = db.getSession(sid)
      if (!s) return false
      if (Number(s.archived) === 1 || s.status === 'archived' || s.status === 'deleted') return false
    } catch {
      return true
    }
  }
  return true
}

function _buildContinuationContent(row) {
  const origTitle = String(row.title || '').trim().slice(0, 120)
  const origContent = String(row.content || '').trim().slice(0, 800)
  if (!origContent) return 'continue'
  return [
    `Continue the interrupted task${origTitle ? ` "${origTitle}"` : ''}.`,
    'Original instructions:',
    origContent,
    '',
    'Note: the previous run was interrupted before completion. Inspect current state first and avoid repeating completed side effects.',
  ].join('\n')
}

/**
 * Cancel any queued, paused, or running auto-continuation tasks belonging to a session (user input wins).
 */
function cancelPendingContinuationsForSession(sessionId, db = _db) {
  const targetSid = sessionId != null ? Number(sessionId) : null
  if (targetSid == null || !Number.isFinite(targetSid)) return 0
  let cancelled = 0
  let freedSlot = false
  const fallbackEmit = createTaskEmitter()
  for (const t of tasks.values()) {
    const owns = Number(t.sessionId) === targetSid || Number(t.parentSessionId) === targetSid
    if (!owns || (t.continuationCount || 0) <= 0) continue
    if (t.status === 'queued' || t.status === 'pending' || t.status === 'running' || t.status === 'paused') {
      const hadLiveController = !!t.controller
      if (t.controller) { try { t.controller.abort() } catch {} t.controller = null }
      if (t.gate) { try { t.gate.abort() } catch {} t.gate = null }
      t.status = 'cancelled'
      t.error = 'cancelled_by_user_input'
      persist(t)
      const emitFn = (typeof t.emit === 'function' && t.emit !== noopEmit) ? t.emit : fallbackEmit
      try { emitFn(t.id, { type: 'cancelled', payload: { taskId: t.id, sessionId: t.sessionId, error: 'cancelled_by_user_input' } }) } catch {}
      // Only free a slot synchronously when no live controller is unwinding via runTask().
      if (!hadLiveController && (t.status === 'cancelled') && !queueModeEnabled()) freedSlot = true
      cancelled++
    }
  }
  if (db && typeof db.prepare === 'function') {
    try {
      const info = db.prepare(
        "UPDATE agent_task SET status = 'cancelled', error = 'cancelled_by_user_input', updated_at = datetime('now') WHERE (session_id = ? OR parent_session_id = ?) AND continuation_count > 0 AND status IN ('pending', 'queued', 'running', 'paused')"
      ).run(targetSid, targetSid)
      if (info && Number(info.changes) > cancelled) cancelled = Number(info.changes)
    } catch {}
  }
  if (freedSlot && queueModeEnabled()) {
    try { maybeDispatch() } catch {}
  }
  return cancelled
}

/**
 * Rehydrate queued/running/plan/paused tasks from the agent_task table
 * (crash-safe): unfinished tasks are re-loaded; queued ones are re-scheduled
 * if the queue flag is on; paused stays paused; plan stays plan (waits for
 * approval). When `task.autoContinueOnce` is enabled, interrupted `running`
 * tasks are retired without replay and at most one visible continuation task
 * is enqueued (Lody interrupted-turn-continuation invariant).
 */
function restorePendingTasks(db) {
  if (!db || (typeof db.listAgentTasks !== 'function' && typeof db.prepare !== 'function')) return
  setDatabase(db)
  let autoContinueOnce = false
  try {
    autoContinueOnce = require('../featureFlags').isEnabled(db, 'task.autoContinueOnce')
  } catch { autoContinueOnce = false }

  let rows = []
  if (typeof db.prepare === 'function') {
    try {
      rows = db.prepare(
        "SELECT * FROM agent_task WHERE status IN ('pending','queued','running','plan','paused') ORDER BY priority DESC, id DESC LIMIT 500"
      ).all() || []
    } catch {
      rows = typeof db.listAgentTasks === 'function' ? (db.listAgentTasks(500) || []) : []
    }
  } else {
    rows = db.listAgentTasks(500) || []
  }

  const emitter = createTaskEmitter()
  const continuationsToRun = []
  let resumed = 0
  for (const r of rows) {
    if (r.kind === 'subagent') continue
    const st = normalizeTaskStatus(r.status)
    if (st !== 'queued' && st !== 'running' && st !== 'plan' && st !== 'paused') continue
    if (tasks.has(r.id)) continue
    if (st === 'running' && _isOtherProcessAlive(r.owner_id)) continue
    const record = rowToRecord(r)
    record.emit = emitter

    const contCount = Number(r.continuation_count) || 0

    // Never replay a crashed continuation even if `task.autoContinueOnce` was later toggled off.
    if (st === 'running' && contCount > 0) {
      record.status = 'cancelled'
      record.error = 'interrupted_by_restart'
      persist(record)
      continue
    }

    if (st === 'running' && autoContinueOnce) {
      const canContinue = _isSessionEligibleForContinuation(db, r) && typeof db.createAgentTask === 'function'
      const contTitle = `Continue: ${String(r.title || 'task').slice(0, 80)}`
      const contContent = _buildContinuationContent(r)
      const nowIso = new Date().toISOString()

      const createSuccessor = () => db.createAgentTask({
        session_id: r.session_id ?? null,
        parent_session_id: r.parent_session_id ?? null,
        title: contTitle,
        content: contContent,
        model_id: r.model_id ?? null,
        agent_mode: r.agent_mode || 'ask',
        priority: Number(r.priority) || 0,
        max_retry: 1,
        kind: 'task',
        status: 'queued',
        continuation_of: r.id,
        continuation_count: 1,
      })

      let contId = null
      try {
        if (canContinue && typeof db.transaction === 'function') {
          const tx = db.transaction(() => {
            const newId = createSuccessor()
            record.status = 'cancelled'
            record.error = 'interrupted_by_restart'
            persist(record)
            return newId
          })
          contId = tx()
        } else if (canContinue) {
          // Without transaction support, create the successor first so an insert
          // error never leaves the original task cancelled with no continuation.
          contId = createSuccessor()
          record.status = 'cancelled'
          record.error = 'interrupted_by_restart'
          persist(record)
        } else {
          record.status = 'cancelled'
          record.error = 'interrupted_by_restart'
          persist(record)
        }
      } catch (err) {
        log.warn(`backgroundTasks: auto-continue failed for task ${r.id}: ${err?.message || err}`)
        continue
      }

      if (contId != null) {
        const contRec = rowToRecord({
          ...r,
          id: Number(contId),
          title: contTitle,
          content: contContent,
          status: 'queued',
          attempts: 0,
          max_retry: 1,
          error: null,
          result: null,
          tool_journal: null,
          continuation_of: r.id,
          continuation_count: 1,
          created_at: nowIso,
        })
        contRec.emit = emitter
        tasks.set(contRec.id, contRec)
        continuationsToRun.push(contRec)
        resumed++
      }
      continue
    }

    // running 恢复成 queued（进程已死，原运行中断——按队列重排重跑）
    if (st === 'running') {
      record.status = 'queued'
      persist(record)
    }
    tasks.set(r.id, record)
    resumed++
  }
  if (resumed) log.info(`backgroundTasks: resumed ${resumed} task(s) from persistence`)
  if (queueModeEnabled()) {
    maybeDispatch()
  } else if (continuationsToRun.length > 0) {
    // In legacy (non-queue) mode, dispatch newly created auto-continuations directly
    // while respecting the concurrency cap and skipping any task already transitioned.
    const cap = getConcurrencyLimit()
    for (const contRec of continuationsToRun) {
      if (runningCount() >= cap) break
      if (contRec.status !== 'queued') continue
      contRec.status = 'running'
      persist(contRec)
      runTask(contRec)
    }
  }
}

module.exports = {
  startTask,
  cancelTask,
  registerSubagentController,
  unregisterSubagentController,
  pauseTask,
  resumeTask,
  listTasks,
  getTask,
  restorePendingTasks,
  cancelPendingContinuationsForSession,
  // 兼容别名：旧代码引用 MAX_CONCURRENT_TASKS 仍可用（默认值）。
  MAX_CONCURRENT_TASKS: DEFAULT_CONCURRENT_TASKS,
  getConcurrencyLimit,
  initBackgroundTasks,
  createTaskEmitter,
  dispatchPendingFollowUps,
  getBranchGeneration,
  bumpBranchGeneration,
  enqueueTaskNotification,
  dequeueCompletedBatch,
  isUrgentNotification,
  claimTaskAtomic,
  formatNotificationBatch,
}