// ───────────────────────────────────────────────────────────────────────────
// Subagent — spawn an isolated child session for complex multi-step tasks.
//
// P1-2: Subagent Isolation — independent history / permissions / token budget / timeout.
//
// Improvements over Phase 4:
// 1. Persistent child sessions (not deleted immediately) — user can review
// 2. Independent permissions — child can have stricter agentMode than parent
// 3. Configurable timeout — wall-clock time limit in addition to iteration budget
// 4. Tool restrictions — child can be limited to a subset of tools
// 5. Result summarization — child output is summarized if too long
// ───────────────────────────────────────────────────────────────────────────

const path = require('path')
const fs = require('fs')
const { completeChatMessage } = require('./providerAdapter')
const { runToolLoop } = require('./toolLoop')
const { buildReasoningParams } = require('./reasoning')
const log = require('../logger')
const { IterationBudget } = require('./toolLoop');
const { subagentLimit } = require('./concurrency')
const { getWorkspaceRoot, setWorkspaceRootForSession } = require('../tools/sandbox');
const { FindingsLedger } = require('./findingsLedger')

const WORKSPACE_MUTATING_TOOLS = new Set(['write_file', 'edit_file', 'apply_patch', 'delete_file', 'run_command'])

const SUBAGENT_SYSTEM_PROMPT = `You are a sub-agent spawned by the parent agent to handle a delegated task.
You have your own isolated context — previous conversation history is not available.
Focus solely on the task described. Use available tools as needed.
When done, provide a clear, concise summary of your findings or actions as your final response.
Do NOT call the task tool — nested sub-agents are not allowed.`

// ─── Subagent configuration ──────────────────────────────────────────────

const DEFAULT_SUBAGENT_CONFIG = {
  maxIterations: 100,
  timeoutMs: 5 * 60 * 1000,  // 5 minutes default
  maxOutputChars: 16000,      // summarize if output exceeds this
  cleanup: 'keep',            // retain child session for auditing and review
  inheritPermissions: true,   // inherit parent's agentMode
  allowedTools: null,         // null = all tools
}

// ─── Run a single sub-agent ──────────────────────────────────────────────

async function _runSubagent({
  db,
  parentSessionId,
  provider,
  model,
  prompt,
  signal,
  id: explicitId,
  agentMode = 'auto',
  callbacks = {},
  config = {},
}) {
  if (!db || !provider || !model) {
    throw new Error('runSubagent: missing required params')
  }

  const cfg = { ...DEFAULT_SUBAGENT_CONFIG, ...config }
  const inheritedWorkspace = (() => {
    try { return getWorkspaceRoot(parentSessionId) || null } catch { return null }
  })()

  // Child sessions are runtime implementation details, not user chat tabs.
  // Keep them persistent for auditing/review, but classify them explicitly so
  // the normal session list can hide them.
  let childSessionId
  try {
    const result = db.createSession({
      title: `subagent-${new Date().toISOString().slice(0, 19)}`,
      persona_id: null,
      parentSessionId: parentSessionId || null,
      config: inheritedWorkspace ? { workspace: inheritedWorkspace } : null,
      session_kind: 'subagent',
    })
    childSessionId = result?.lastInsertRowid || result
    if (inheritedWorkspace) setWorkspaceRootForSession(childSessionId, inheritedWorkspace)
  } catch (e) {
    throw new Error(`runSubagent: failed to create child session: ${e.message}`)
  }

  // Add user message
  db.addMessage({ session_id: childSessionId, role: 'user', content: prompt })

  // Build messages
  const messages = [
    { role: 'system', content: SUBAGENT_SYSTEM_PROMPT },
    { role: 'user', content: prompt },
  ]

  // Permission derivation: child mode inherits or defaults to effectiveMode
  const childAgentMode = agentMode === 'yolo' ? 'auto' : (agentMode || 'auto')

  // Register subagent task in agent_task for unified tracking
  let taskId = null
  try {
    if (typeof db.createAgentTask === 'function') {
      taskId = db.createAgentTask({
        session_id: childSessionId,
        parent_session_id: parentSessionId || null,
        title: `subagent: ${String(prompt).slice(0, 60)}`,
        content: prompt,
        model_id: model?.id || null,
        agent_mode: childAgentMode,
        kind: 'subagent',
        status: 'running',
      })
    }
  } catch (err) {
    log.warn('Failed to record subagent task in agent_task:', err?.message)
  }

  const effectiveEffort = ['off', 'minimal', 'low', 'medium', 'high', 'max'].includes(String(cfg.effort || '').toLowerCase())
    ? String(cfg.effort).toLowerCase()
    : 'medium'
  const thinkingEnabled = cfg.thinkingEnabled !== false && effectiveEffort !== 'off'
  const reasoningOpts = buildReasoningParams(model.model_name, effectiveEffort, thinkingEnabled, 4096)
  const opts = { ...reasoningOpts, max_tokens: 4096 }

  // Create iteration budget
  const budget = new IterationBudget(cfg.maxIterations)

  // Wall-clock timeout
  let timedOut = false
  const timeoutCtrl = new AbortController()
  const timeout = setTimeout(() => {
    timedOut = true
    timeoutCtrl.abort()
  }, cfg.timeoutMs)
  const subagentEventId = explicitId || cfg.id || taskId || childSessionId

  if (taskId) {
    try {
      const bg = require('./backgroundTasks')
      if (typeof bg.registerSubagentController === 'function') {
        bg.registerSubagentController(taskId, timeoutCtrl)
      }
    } catch {}
    try {
      callbacks?.onSubagentEvent?.({
        type: 'start',
        id: subagentEventId,
        taskId,
        status: 'running',
      })
    } catch {}
  }

  // Merge signals so parent cancellation propagates
  const mergedSignal = signal
    ? AbortSignal.any([signal, timeoutCtrl.signal])
    : timeoutCtrl.signal

  let finalContent = ''
  let wasTimeout = false
  let hasError = false
  let errorMessage = ''
  let hasWorkspaceMutations = false
  const findingsLedger = new FindingsLedger({ workspaceRoot: inheritedWorkspace || process.cwd() })
  try {
    let childTools = true
    if (Array.isArray(cfg.allowedTools)) {
      try {
        const mcp = require('../mcp/manager')
        childTools = mcp.getMergedToolsPayload(childAgentMode, { cacheStable: true, includeExtendedLedger: true, db })
          .filter(t => cfg.allowedTools.includes(t?.function?.name))
      } catch {
        try {
          const registry = require('../tools/registry')
          childTools = registry.toolsPayload(childAgentMode, { cacheStable: true, includeExtendedLedger: true, db })
            .filter(t => cfg.allowedTools.includes(t?.function?.name))
        } catch {
          childTools = []
        }
      }
    }
    const trackMutation = (entry) => {
      if (!entry || entry.error) return
      const rawName = String(entry.innerTool || entry.name || entry.tool || '')
      const name = (rawName === 'call_extended_tool' && entry.args?.tool_name)
        ? String(entry.args.tool_name)
        : rawName
      const succeeded = entry.success === true || (entry.result !== undefined && entry.result !== null)
      if (WORKSPACE_MUTATING_TOOLS.has(name) && succeeded) {
        hasWorkspaceMutations = true
      }
    }
    const childCallbacks = {
      ...(callbacks || {}),
      onAudit: (audit) => {
        for (const c of audit?.toolCalls || []) trackMutation(c)
        callbacks?.onAudit?.(audit)
      },
      onJournalEntry: (entry) => {
        trackMutation(entry)
        callbacks?.onJournalEntry?.(entry)
      },
      onFileSummary: (summary) => {
        if (summary && Array.isArray(summary.files) && summary.files.length > 0) {
          hasWorkspaceMutations = true
        }
        callbacks?.onFileSummary?.(summary)
      },
      ...(callbacks?.onSubagentEvent ? {
        onToolCall: (entry) => {
          trackMutation(entry)
          try {
            callbacks.onSubagentEvent({
              type: 'tool_call',
              id: subagentEventId,
              taskId,
              tool: entry,
            })
          } catch {}
          callbacks?.onToolCall?.(entry)
        },
      } : {}),
      ...(callbacks?.onSubagentEvent ? {
        onStatus: (statusObj) => {
          try {
            callbacks.onSubagentEvent({
              type: 'status',
              id: taskId || childSessionId,
              taskId,
              text: statusObj?.text || (typeof statusObj === 'string' ? statusObj : ''),
            })
          } catch {}
          callbacks?.onStatus?.(statusObj)
        },
      } : {}),
    }
    finalContent = await runToolLoop({
      provider,
      model,
      messages,
      tools: childTools,
      signal: mergedSignal,
      options: opts,
      agentMode: childAgentMode,
      maxIterations: cfg.maxIterations,
      budget,
      sessionId: childSessionId,
      messageId: 0,
      db,
      autoCommit: false,
      findingsLedger,
      ...childCallbacks,
    })
  } catch (e) {
    if (e?.name === 'AbortError' || e?.message?.includes('abort')) {
      if (timedOut) {
        wasTimeout = true
        finalContent = `[Sub-agent timed out after ${cfg.timeoutMs / 1000}s — partial result]`
      } else {
        hasError = true
        errorMessage = 'Cancelled by user'
        finalContent = `[Sub-agent was cancelled]`
      }
    } else {
      hasError = true
      errorMessage = e?.message || 'unknown'
      log.warn('Subagent execution failed:', errorMessage)
      finalContent = `Sub-agent encountered an error: ${errorMessage}`
    }
  } finally {
    clearTimeout(timeout)
    if (taskId) {
      try {
        const bg = require('./backgroundTasks')
        if (typeof bg.unregisterSubagentController === 'function') {
          bg.unregisterSubagentController(taskId)
        }
      } catch {}
    }
  }

  // Update child session with result
  try {
    db.addMessage({ session_id: childSessionId, role: 'assistant', content: finalContent })
    db.updateSession(childSessionId, {
      title: `subagent: ${String(prompt).slice(0, 60)}`,
      status: wasTimeout ? 'timeout' : hasError ? 'failed' : 'completed',
    })
  } catch {}

  const isCancelled = !timedOut && (mergedSignal.aborted || timeoutCtrl.signal.aborted)
  // agent_task.status CHECK allows ('pending','queued','running','plan','paused','done','cancelled','error').
  // Persist timeout as 'error' with explicit timeout message so rows never stay stuck in 'running'.
  const taskStatus = isCancelled ? 'cancelled' : wasTimeout ? 'error' : hasError ? 'error' : 'done'

  if (taskId && typeof db.updateAgentTask === 'function') {
    try {
      db.updateAgentTask(taskId, {
        status: taskStatus,
        result: finalContent || '',
        error: errorMessage || (wasTimeout ? 'Timed out' : null),
      })
    } catch {}
  }

  if (taskId) {
    try {
      callbacks?.onSubagentEvent?.({
        type: taskStatus,
        id: taskId,
        taskId,
        status: taskStatus,
        result: finalContent || '',
        error: errorMessage || (wasTimeout ? 'Timed out' : null),
      })
    } catch {}
  }

  // Cleanup policy
  if (cfg.cleanup === 'delete' || (cfg.cleanup === 'keep-if-error' && !wasTimeout && !hasError && finalContent && !finalContent.startsWith('['))) {
    // Reassign child checkpoints to parent session so rollback records are never lost
    if (parentSessionId) {
      try {
        if (typeof db.reassignCheckpoints === 'function') {
          db.reassignCheckpoints(childSessionId, parentSessionId)
        } else if (db.db && typeof db.db.prepare === 'function') {
          db.db.prepare('UPDATE agent_checkpoint SET session_id = ? WHERE session_id = ?').run(parentSessionId, childSessionId)
          db.db.prepare('UPDATE agent_turn_checkpoint SET session_id = ? WHERE session_id = ?').run(parentSessionId, childSessionId)
        }
      } catch {}
    }
    try { require('./compaction').clearCompactionState(childSessionId) } catch {}
    try { require('./toolResultMiddleware').cleanupSessionSpills(childSessionId) } catch {}
    try { db.deleteSession(childSessionId) } catch {}
  }

  // Append verified findings ledger if any were recorded (reserve budget so
  // verified citations are not truncated away when prose approaches maxOutputChars).
  const ledgerMarkdown = findingsLedger.formatMarkdown()
  const maxChars = Math.max(200, Number(cfg.maxOutputChars) || 12000)
  if (ledgerMarkdown) {
    if (ledgerMarkdown.length >= maxChars) {
      const suffix = '\n[… additional findings omitted; see findings field]'
      const limit = Math.max(0, maxChars - suffix.length)
      const lines = ledgerMarkdown.split('\n')
      let kept = ''
      for (const line of lines) {
        const next = kept ? `${kept}\n${line}` : line
        if (next.length > limit) break
        kept = next
      }
      finalContent = kept ? `${kept}${suffix}` : ledgerMarkdown.slice(0, maxChars)
    } else {
      const sep = finalContent ? '\n\n' : ''
      const bodyBudget = maxChars - ledgerMarkdown.length - sep.length
      if (finalContent && finalContent.length > bodyBudget) {
        const truncNote = '\n[… truncated to preserve findings ledger]'
        const keepLen = Math.max(0, bodyBudget - truncNote.length)
        finalContent = keepLen > 0 ? finalContent.slice(0, keepLen) + truncNote : ''
      }
      finalContent = finalContent ? `${finalContent}\n\n${ledgerMarkdown}` : ledgerMarkdown
    }
  } else if (finalContent && finalContent.length > maxChars) {
    finalContent = finalContent.slice(0, maxChars) + `\n[… truncated ${finalContent.length - maxChars} chars]`
  }

  return {
    content: finalContent || '(sub-agent returned no content)',
    childSessionId,
    taskId,
    wasTimeout,
    hasError,
    error: errorMessage || (wasTimeout ? 'Timed out' : null),
    findings: findingsLedger.all(),
    hasWorkspaceMutations,
  }
}

// ─── Parallel sub-agent execution & write_paths preflight (P0-2) ─────────
const MAX_PARALLEL_WRITERS = 3

function normalizeWritePath(rawPath) {
  let s = String(rawPath || '').trim().replace(/\\/g, '/')
  while (s.startsWith('./')) {
    s = s.slice(2)
  }
  while (s.endsWith('/')) {
    s = s.slice(0, -1)
  }
  if (s.endsWith('/**')) {
    s = s.slice(0, -3)
  } else if (s.endsWith('/*')) {
    s = s.slice(0, -2)
  }
  while (s.endsWith('/')) {
    s = s.slice(0, -1)
  }
  if (!s || s === '.' || s === '*' || s === '**') {
    return '' // whole workspace
  }
  return s
}

function pathsOverlap(rawA, rawB) {
  const a = normalizeWritePath(rawA)
  const b = normalizeWritePath(rawB)
  if (a === '' || b === '') return true
  if (a === b) return true
  return a.startsWith(b + '/') || b.startsWith(a + '/')
}

function normalizeParallelTask(item, index, shared = {}) {
  const sharedReadOnly = shared.readOnly === true || shared.agentMode === 'plan'
  if (typeof item === 'string') {
    return {
      index,
      prompt: item,
      isWriter: !sharedReadOnly,
      wholeWorkspace: !sharedReadOnly,
      writePaths: [],
      effectiveMode: sharedReadOnly ? 'plan' : (shared.agentMode || 'auto'),
    }
  }
  const obj = item && typeof item === 'object' ? item : {}
  const prompt = String(obj.task || obj.prompt || '').trim()
  const hasWritePathsArray = Array.isArray(obj.write_paths) || Array.isArray(obj.writePaths)
  const rawPaths = Array.isArray(obj.write_paths)
    ? obj.write_paths
    : (Array.isArray(obj.writePaths) ? obj.writePaths : null)
  const explicitReadOnly =
    sharedReadOnly ||
    obj.read_only === true ||
    obj.readOnly === true ||
    obj.mode === 'plan' ||
    obj.agentMode === 'plan' ||
    (hasWritePathsArray && rawPaths.length === 0)

  if (explicitReadOnly) {
    return {
      index,
      prompt,
      isWriter: false,
      wholeWorkspace: false,
      writePaths: [],
      effectiveMode: 'plan',
    }
  }

  if (!hasWritePathsArray || !rawPaths || rawPaths.length === 0) {
    return {
      index,
      prompt,
      isWriter: true,
      wholeWorkspace: true,
      writePaths: [''],
      effectiveMode: obj.mode || obj.agentMode || shared.agentMode || 'auto',
    }
  }

  const normalized = rawPaths.map(normalizeWritePath)
  const claimsRoot = normalized.some(p => p === '')
  return {
    index,
    prompt,
    isWriter: true,
    wholeWorkspace: claimsRoot,
    writePaths: normalized,
    effectiveMode: obj.mode || obj.agentMode || shared.agentMode || 'auto',
  }
}

function validateParallelWritePaths(tasks, shared = {}) {
  if (!Array.isArray(tasks) || tasks.length === 0) {
    return { ok: true, writers: 0, total: 0, normalizedTasks: [] }
  }
  const maxWriters = typeof shared.maxParallelWriters === 'number' && shared.maxParallelWriters > 0
    ? shared.maxParallelWriters
    : MAX_PARALLEL_WRITERS
  const normalizedTasks = tasks.map((t, i) => normalizeParallelTask(t, i, shared))
  const writers = normalizedTasks.filter(t => t.isWriter)

  if (writers.length > maxWriters) {
    return {
      ok: false,
      code: 'MAX_PARALLEL_WRITERS_EXCEEDED',
      writers: writers.length,
      total: normalizedTasks.length,
      error: `Parallel write preflight failed: ${writers.length} writers requested, exceeding max_parallel_writers=${maxWriters} (fail-closed, 0 sub-agents started).`,
    }
  }

  if (writers.length > 1) {
    const wholeLockers = writers.filter(w => w.wholeWorkspace)
    if (wholeLockers.length > 0) {
      return {
        ok: false,
        code: 'WHOLE_WORKSPACE_CONFLICT',
        writers: writers.length,
        total: normalizedTasks.length,
        conflicts: wholeLockers.map(w => w.index),
        error: `Parallel write preflight failed: task #${wholeLockers[0].index + 1} omits write_paths (occupies entire workspace) while ${writers.length} parallel writers are scheduled. Declare disjoint write_paths or mark read-only tasks with write_paths: [] (fail-closed, 0 sub-agents started).`,
      }
    }

    for (let i = 0; i < writers.length; i++) {
      for (let j = i + 1; j < writers.length; j++) {
        const wA = writers[i]
        const wB = writers[j]
        for (const pA of wA.writePaths) {
          for (const pB of wB.writePaths) {
            if (pathsOverlap(pA, pB)) {
              return {
                ok: false,
                code: 'WRITE_PATH_OVERLAP',
                writers: writers.length,
                total: normalizedTasks.length,
                conflicts: [{ taskA: wA.index, pathA: pA, taskB: wB.index, pathB: pB }],
                error: `Parallel write preflight failed: overlapping write_paths between task #${wA.index + 1} ("${pA || '.'}") and task #${wB.index + 1} ("${pB || '.'}") (fail-closed, 0 sub-agents started).`,
              }
            }
          }
        }
      }
    }
  }

  return {
    ok: true,
    writers: writers.length,
    total: normalizedTasks.length,
    normalizedTasks,
  }
}

async function runParallel(tasks, shared = {}) {
  if (!shared || !shared.db) throw new Error('runParallel: db is required')
  if (!Array.isArray(tasks) || tasks.length === 0) return []

  const preflight = validateParallelWritePaths(tasks, shared)
  if (!preflight.ok) {
    const err = new Error(preflight.error)
    err.code = preflight.code
    err.preflight = preflight
    throw err
  }

  let _subagentCounter = 0
  const runners = preflight.normalizedTasks.map((normTask, i) => {
    const task = normTask.prompt
    return (async () => {
      const startTime = Date.now()
      const uniqueId = typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID().slice(0, 8)
        : `${Date.now()}-${++_subagentCounter}-${Math.random().toString(36).slice(2, 8)}`
      const subagentId = `sa_${startTime}_${uniqueId}_${i + 1}`
      try {
        shared.onSubagentEvent?.({
          type: 'start',
          id: subagentId,
          index: i,
          task: String(task).slice(0, 80),
          status: 'running',
          startedAt: startTime,
          writePaths: normTask.writePaths,
          isWriter: normTask.isWriter,
        })
      } catch {}
      const beforeSnapshot = normTask.writePaths?.length
        ? captureBeforeSnapshot(normTask.writePaths, shared.workspaceRoot || null)
        : null
      const iterations = 0
      let liveTaskId = null
      const subagentCallbacks = {
        ...(shared.callbacks || {}),
        onSubagentEvent: (evt) => {
          if (evt?.taskId) liveTaskId = evt.taskId
          try {
            shared.onSubagentEvent?.({
              ...evt,
              id: subagentId,
              index: i,
              task: String(task).slice(0, 80),
              taskId: evt.taskId || liveTaskId,
            })
          } catch {}
          if (
            shared.callbacks?.onSubagentEvent &&
            shared.callbacks.onSubagentEvent !== shared.onSubagentEvent
          ) {
            shared.callbacks.onSubagentEvent(evt)
          }
        },
      }
      try {
        const result = await runSubagent({
          db: shared.db,
          parentSessionId: shared.parentSessionId || null,
          provider: shared.provider,
          model: shared.model,
          prompt: task,
          signal: shared.signal,
          agentMode: normTask.effectiveMode || shared.agentMode || 'plan',
          callbacks: subagentCallbacks,
          config: shared.subagentConfig || {},
        })
        const latencyMs = Date.now() - startTime
        if (result?.wasTimeout || result?.hasError) {
          if (beforeSnapshot) rollbackBeforeSnapshot(beforeSnapshot)
          const errText = result?.error || (result?.wasTimeout ? 'Timed out' : 'Sub-agent error')
          try {
            shared.onSubagentEvent?.({
              type: 'error',
              id: subagentId,
              index: i,
              task: String(task).slice(0, 80),
              status: 'error',
              latencyMs,
              taskId: result?.taskId || liveTaskId,
              error: errText,
            })
          } catch {}
          return { success: false, error: errText, iterations, childSessionId: result.childSessionId, latencyMs }
        }
        try {
          shared.onSubagentEvent?.({
            type: 'done',
            id: subagentId,
            index: i,
            task: String(task).slice(0, 80),
            status: 'done',
            latencyMs,
            output: result.content,
            childSessionId: result.childSessionId,
            taskId: result?.taskId || liveTaskId,
          })
        } catch {}
        return { success: true, output: result.content, iterations, childSessionId: result.childSessionId, latencyMs }
      } catch (e) {
        if (beforeSnapshot) rollbackBeforeSnapshot(beforeSnapshot)
        const latencyMs = Date.now() - startTime
        try {
          shared.onSubagentEvent?.({
            type: 'error',
            id: subagentId,
            index: i,
            task: String(task).slice(0, 80),
            status: 'error',
            latencyMs,
            error: e.message || 'unknown',
            taskId: liveTaskId,
          })
        } catch {}
        return { success: false, error: e.message || 'unknown', iterations, latencyMs }
      }
    })()
  })

  return Promise.all(runners)
}

/**
 * Capture pre-execution snapshot of write paths for safety/rollback
 * @param {string[]} paths
 * @param {string} [wsRoot]
 * @returns {{ files: Array<{ path: string, existed: boolean, content: Buffer | null }> }}
 */
function captureBeforeSnapshot(paths, wsRoot) {
  if (!paths || !Array.isArray(paths)) return { files: [] }
  const files = []
  for (const raw of paths) {
    if (!raw || typeof raw !== 'string') continue
    const resolvedPath = path.isAbsolute(raw) ? path.resolve(raw) : (wsRoot ? path.resolve(wsRoot, raw) : path.resolve(raw))
    let existed = false
    let content = null
    try {
      if (fs.existsSync(resolvedPath) && fs.statSync(resolvedPath).isFile()) {
        existed = true
        content = fs.readFileSync(resolvedPath)
      }
    } catch {}
    files.push({
      path: resolvedPath,
      existed,
      content,
    })
  }
  return { files }
}

/**
 * Cleanly rollback modifications and created files based on pre-execution snapshot
 * @param {{ files?: Array<{ path: string, existed: boolean, content: Buffer | string | null }> } | null} snapshot
 */
function rollbackBeforeSnapshot(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.files)) return
  for (const entry of snapshot.files) {
    if (!entry || !entry.path) continue
    try {
      if (entry.existed) {
        if (entry.content !== null) {
          const dir = path.dirname(entry.path)
          if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true })
          }
          fs.writeFileSync(entry.path, entry.content)
        }
      } else {
        if (fs.existsSync(entry.path)) {
          fs.unlinkSync(entry.path)
        }
      }
    } catch (err) {
      log.warn('[subAgent] rollbackBeforeSnapshot error for path:', entry.path, err.message)
    }
  }
}

async function runSubagent(args) {
  if (args?.waitMode || args?.config?.waitMode || args?.supervised) {
    const { spawnSupervisedSubagent } = require('./subagentSupervisor')
    return spawnSupervisedSubagent({
      taskPrompt: args.prompt || args.taskPrompt,
      role: args.role || 'executor',
      providerId: args.provider?.id || args.providerId,
      modelId: args.model?.id || args.model?.model_name || args.modelId,
      cwd: args.cwd,
      waitMode: args.waitMode || args.config?.waitMode || 'smart_window',
      initialWaitMs: args.initialWaitMs || args.config?.initialWaitMs || 8000,
      stallTimeoutMs: args.stallTimeoutMs || args.config?.stallTimeoutMs || 15000,
      parentSessionId: args.parentSessionId,
      agentMode: args.agentMode,
    }, {
      db: args.db,
      notifyRenderer: args.callbacks?.onSubagentEvent || args.onSubagentEvent,
    })
  }
  return subagentLimit.run(() => _runSubagent(args))
}

const { spawnSupervisedSubagent, peekSubagentStream, controlSubagent } = require('./subagentSupervisor')

module.exports = {
  runSubagent,
  runParallel,
  validateParallelWritePaths,
  pathsOverlap,
  normalizeWritePath,
  MAX_PARALLEL_WRITERS,
  SUBAGENT_SYSTEM_PROMPT,
  DEFAULT_SUBAGENT_CONFIG,
  captureBeforeSnapshot,
  rollbackBeforeSnapshot,
  spawnSupervisedSubagent,
  peekSubagentStream,
  controlSubagent,
}
