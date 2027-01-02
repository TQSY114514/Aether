'use strict'

// ─────────────────────────────────────────────────────────────────────────────
// subagentSupervisor.js — Subagent Live Ring Buffer, Supervised Spawning,
// Non-Blocking Stream Peeking & State-Inheriting Hot-Swap Control
// (Milestone 3: Features 20–23)
//
// Electron-Free Boundary: Plain CommonJS module. Zero 'electron' imports.
// ─────────────────────────────────────────────────────────────────────────────

const crypto = require('crypto')
const { buildRolePrompt, buildToolFilter, getRoleDefaultMode, SUBAGENT_SYSTEM_PROMPT } = require('./agentRoles')
const steering = require('./steering')

/**
 * Resolves full provider and model objects using db, custom overrides, or standard fallback.
 */
function resolveProviderAndModel(db, providerId, modelId, customProvider = null, customModel = null) {
  let provider = customProvider || null
  let model = customModel || null

  if (db && (!provider || !model)) {
    if (!provider) {
      try {
        provider = typeof db.getProviderDecrypted === 'function'
          ? db.getProviderDecrypted(providerId)
          : db.getProvider?.(providerId)
      } catch {}
    }
    if (!model) {
      try {
        model = typeof db.getModel === 'function' ? db.getModel(modelId) : null
      } catch {}
    }
  }

  if (!provider) {
    if (db && providerId && providerId !== 'default') {
      throw new Error(`Provider "${providerId}" not found in database`)
    }
    provider = {
      id: providerId,
      name: `Provider ${providerId}`,
      baseUrl: 'https://api.openai.com/v1',
      protocol: 'openai',
    }
  }

  if (!model) {
    model = {
      id: modelId,
      model_name: String(modelId),
      display_name: String(modelId),
    }
  }

  return { provider, model }
}

/**
 * Resolves filtered tool payload based on role allowlist.
 * @param {string} role
 * @param {string} cwd
 * @param {string} [agentMode]
 * @param {object} [db]
 * @returns {Array<object>|boolean}
 */
function resolveSubagentTools(role, cwd, agentMode, db) {
  const allowed = buildToolFilter(role, cwd)
  if (!allowed) {
    // null means all tools allowed for role
    return true
  }
  const mode = agentMode || getRoleDefaultMode(role, cwd) || 'plan'
  let fullPayload = []
  try {
    const mcp = require('../mcp/manager')
    if (typeof mcp.getMergedToolsPayload === 'function') {
      fullPayload = mcp.getMergedToolsPayload(mode, { cacheStable: true, db, includeExtendedLedger: true, includeLegacyTools: true })
    }
  } catch {}
  if (!fullPayload || fullPayload.length === 0) {
    try {
      const registry = require('../tools/registry')
      fullPayload = registry.toolsPayload(mode, { cacheStable: true, db, includeExtendedLedger: true, includeLegacyTools: true })
    } catch {}
  }
  if (!Array.isArray(fullPayload)) return true
  return fullPayload.filter((t) => allowed.includes(t?.function?.name))
}

/**
 * Ring buffer tracking live streaming tokens, tool events, and health metrics
 * with 600-character delta coalescing.
 */
class SubagentLiveBuffer {
  /**
   * @param {number} [capacity=300] - Maximum retained discrete events.
   */
  constructor(capacity = 300) {
    this.capacity = capacity
    this.events = []
    this.seq = 0
    this.startedAt = Date.now()
    this.lastActivityAt = Date.now()
    this.firstTokenAt = null
    this.ttftMs = null
    this.accumulatedThinking = ''
    this.accumulatedText = ''
    /** @type {Map<string, string>} */
    this.activeTools = new Map()
    this.currentTool = null
    this.completedTurnCount = 0
    this._explicitTurnCount = 0
    this._hasExplicitTurnComplete = false
    this.toolCallsCompleted = 0
    this.estimatedTokens = 0
    /** @type {Set<string>} */
    this.touchedFiles = new Set()
    /** @type {Array<{ seq: number, name: string, target: string, status: string, latencyMs: number|null, error: string|null }>} */
    this.toolHistory = []
  }

  recordFirstTokenIfNeeded() {
    const now = Date.now()
    this.lastActivityAt = now
    if (!this.firstTokenAt) {
      this.firstTokenAt = now
      this.ttftMs = Math.max(0, now - this.startedAt)
    }
  }

  resetActivity() {
    this.lastActivityAt = Date.now()
  }

  recordTurnComplete() {
    this._hasExplicitTurnComplete = true
    this._explicitTurnCount += 1
    // Never reset or move completedTurnCount backwards when earlier tool_result events incremented it.
    this.completedTurnCount = Math.max(this.completedTurnCount, this._explicitTurnCount)
    this.lastActivityAt = Date.now()
  }

  /**
   * Appends streaming token chunks with coalescing to prevent buffer explosion.
   * @param {'thinking' | 'text'} type
   * @param {string} deltaText
   */
  appendStreamDelta(type, deltaText) {
    if (!deltaText) return
    this.recordFirstTokenIfNeeded()
    this.estimatedTokens += Math.max(1, Math.ceil(deltaText.length / 4))

    if (type === 'thinking') {
      this.accumulatedThinking += deltaText
    } else if (type === 'text') {
      this.accumulatedText += deltaText
    }

    // Delta Coalescing: merge with last event if same type and under 600 chars
    const last = this.events[this.events.length - 1]
    if (
      last &&
      last.type === type &&
      (type === 'thinking' || type === 'text') &&
      typeof last.content === 'string' &&
      last.content.length + deltaText.length <= 600
    ) {
      last.content += deltaText
      last.timestamp = this.lastActivityAt
      last.elapsedMs = this.lastActivityAt - this.startedAt
      return
    }

    this._pushEvent(type, deltaText)
  }

  _unwrapToolCall(toolName, payload) {
    const rawArgs = payload && typeof payload === 'object' ? (payload.args || payload.arguments || payload) : null
    if (toolName === 'call_extended_tool' && rawArgs && typeof rawArgs === 'object') {
      const innerName = rawArgs.tool_name || rawArgs.name
      let innerArgs = rawArgs.arguments
      if (typeof innerArgs === 'string') {
        try { innerArgs = JSON.parse(innerArgs) } catch { innerArgs = null }
      }
      if (innerName) {
        return {
          effectiveName: String(innerName),
          effectiveArgs: innerArgs && typeof innerArgs === 'object' ? innerArgs : {},
        }
      }
    }
    return {
      effectiveName: toolName,
      effectiveArgs: rawArgs && typeof rawArgs === 'object' ? rawArgs : null,
    }
  }

  _extractToolTarget(payload) {
    const args = payload && typeof payload === 'object' ? (payload.args || payload.arguments || payload) : null
    if (!args || typeof args !== 'object') return ''
    const raw = args.path || args.file_path || args.target_file || args.command || args.query || args.url || ''
    return raw ? String(raw).slice(0, 120) : ''
  }

  _recordTouchedFile(toolName, args) {
    if (this.touchedFiles.size >= 50) return
    if (!args || typeof args !== 'object') return
    const p = args.path || args.file_path || args.target_file
    if (typeof p === 'string' && p.trim()) {
      this.touchedFiles.add(p.trim())
    } else if (toolName === 'apply_patch' && Array.isArray(args.files)) {
      for (const f of args.files) {
        if (this.touchedFiles.size >= 50) break
        if (typeof f === 'string' && f.trim()) this.touchedFiles.add(f.trim())
      }
    }
  }

  /**
   * Appends tool execution lifecycle events.
   * Tracks parallel active tools via Map so one finishing tool never clears another.
   * @param {string} type
   * @param {*} payload
   */
  appendToolEvent(type, payload = {}) {
    this.lastActivityAt = Date.now()
    const hasExplicitName = Boolean(payload && typeof payload === 'object' && (payload.toolName || payload.name))
    const hasCallId = Boolean(payload && typeof payload === 'object' && payload.callId)
    const toolName = hasExplicitName
      ? String(payload.toolName || payload.name)
      : (typeof payload === 'string' ? payload : 'unknown')
    const callKey = hasCallId ? `id:${payload.callId}` : `name:${toolName}`

    if (type === 'tool_call_start' || type === 'tool_start') {
      this.activeTools.set(callKey, toolName)
      this.currentTool = toolName
    } else if (type === 'tool_result' || type === 'tool_end' || type === 'tool_error') {
      if (hasCallId || hasExplicitName || typeof payload === 'string') {
        const deleted = this.activeTools.delete(callKey)
        if (!deleted && this.activeTools.size > 0 && !hasCallId) {
          for (const [k, v] of this.activeTools.entries()) {
            if (v === toolName) { this.activeTools.delete(k); break }
          }
        }
      } else if (this.activeTools.size > 0) {
        const keys = Array.from(this.activeTools.keys())
        this.activeTools.delete(keys[keys.length - 1])
      }
      const remaining = Array.from(this.activeTools.values())
      this.currentTool = remaining.length > 0 ? remaining[remaining.length - 1] : null
      this.toolCallsCompleted += 1
      if (!this._hasExplicitTurnComplete) {
        this.completedTurnCount += 1
      }
      const { effectiveName, effectiveArgs } = this._unwrapToolCall(toolName, payload)
      this._recordTouchedFile(effectiveName, effectiveArgs)
      const isObj = Boolean(payload && typeof payload === 'object')
      const histErr = (isObj && payload.error)
        ? String(payload.error).slice(0, 160)
        : (type === 'tool_error'
            ? 'tool_error'
            : (isObj && payload.timedOut
                ? 'timed_out'
                : (isObj && payload.commandFailed
                    ? (payload.exitCode != null ? `exit_${payload.exitCode}` : 'command_failed')
                    : null)))
      const latencyMs = (isObj && typeof payload.latencyMs === 'number')
        ? payload.latencyMs
        : null
      if (this.toolHistory.length >= 30) this.toolHistory.shift()
      this.toolHistory.push({
        seq: this.seq + 1,
        name: effectiveName,
        target: this._extractToolTarget(effectiveArgs),
        status: histErr ? 'error' : 'ok',
        latencyMs,
        error: histErr,
      })
    }

    let content = ''
    if (typeof payload === 'string') {
      content = payload
    } else {
      try {
        content = JSON.stringify(payload)
      } catch {
        content = String(payload)
      }
    }
    // Truncate individual tool event content to 2000 chars
    if (content.length > 2000) {
      content = content.slice(0, 2000)
    }

    this._pushEvent(type, content)
  }

  _pushEvent(type, content) {
    if (this.capacity <= 0) return

    const event = {
      seq: ++this.seq,
      timestamp: Date.now(),
      elapsedMs: Date.now() - this.startedAt,
      type,
      content,
    }

    if (this.events.length >= this.capacity) {
      this.events.shift()
    }
    this.events.push(event)
  }

  /**
   * Extracts snapshot for UI peeking or parent decision-making.
   * @param {object} [opts]
   * @param {number} [opts.fromSeq=0] - If > 0, returns only events with seq > fromSeq
   * @param {number} [opts.tailCount=40] - Default event count when fromSeq is 0
   */
  snapshot({ fromSeq = 0, tailCount = 40 } = {}) {
    const now = Date.now()
    const filtered = fromSeq > 0
      ? this.events.filter((e) => e.seq > fromSeq)
      : (tailCount <= 0 ? [] : this.events.slice(-tailCount))
    const activeTools = Array.from(this.activeTools.values())

    return {
      latestSeq: this.seq,
      totalEvents: this.seq,
      startedAt: this.startedAt,
      elapsedMs: now - this.startedAt,
      idleSinceLastActivityMs: now - this.lastActivityAt,
      ttftMs: this.ttftMs,
      estimatedTokens: this.estimatedTokens,
      completedTurnCount: this.completedTurnCount,
      toolCallsCompleted: this.toolCallsCompleted,
      currentTool: activeTools.length > 0 ? activeTools[activeTools.length - 1] : null,
      activeTools,
      touchedFiles: Array.from(this.touchedFiles),
      toolHistory: this.toolHistory.slice(-20),
      recentThinkingTail: this.accumulatedThinking.slice(-1500),
      recentTextTail: this.accumulatedText.slice(-1500),
      thinkingTail: this.accumulatedThinking.slice(-1500),
      textTail: this.accumulatedText.slice(-1500),
      streamEvents: filtered,
      events: filtered,
      bufferedCount: this.events.length,
    }
  }
}

// In-memory active subagents registry
const activeSubagents = new Map()

const MAX_SUBAGENT_DEPTH = 2
const MAX_ACTIVE_PER_ROOT = 8
const SPAWN_TOOL_NAMES = new Set([
  'spawn_subagent',
  'dispatch_subagent',
  'delegate_task',
  'run_agent',
  'run_workflow',
  'run_arena',
])
const AGENT_MODE_RANK = {
  plan: 0,
  explore: 0,
  read_only: 0,
  readonly: 0,
  review: 0,
  off: 0,
  ask: 1,
  act: 2,
  auto_confirm: 2,
  auto: 3,
  auto_review: 3,
  tdd: 3,
  yolo: 4,
}

function _narrowAgentMode(parentMode, requestedMode) {
  if (!parentMode) return requestedMode || 'auto'
  const pKey = String(parentMode).toLowerCase().trim()
  const rKey = String(requestedMode || pKey).toLowerCase().trim()
  const pRank = Object.prototype.hasOwnProperty.call(AGENT_MODE_RANK, pKey) ? AGENT_MODE_RANK[pKey] : 1
  const rRank = Object.prototype.hasOwnProperty.call(AGENT_MODE_RANK, rKey) ? AGENT_MODE_RANK[rKey] : pRank
  return rRank > pRank ? pKey : rKey
}

function _isAncestorOf(record, candidateSessionId) {
  let curParentSubId = record?.parentSubagentId || null
  const seen = new Set()
  while (curParentSubId && !seen.has(curParentSubId)) {
    seen.add(curParentSubId)
    const parentRec = activeSubagents.get(curParentSubId)
    if (!parentRec) break
    if (parentRec.parentSessionId != null && Number(parentRec.parentSessionId) === Number(candidateSessionId)) return true
    if (parentRec.childSessionId != null && Number(parentRec.childSessionId) === Number(candidateSessionId)) return true
    curParentSubId = parentRec.parentSubagentId || null
  }
  return false
}

/**
 * Checks whether a caller session may inspect or control a subagent record.
 * Leaving `callerSessionId` strictly `undefined` preserves internal/direct unit callers.
 */
function canAccessSubagent(record, callerSessionId) {
  if (callerSessionId === undefined) return true
  if (callerSessionId === null || callerSessionId === '' || !record) return false
  const callerNum = Number(callerSessionId)
  const callerStr = String(callerSessionId)
  if (Array.isArray(record.ancestorSessionIds) && record.ancestorSessionIds.some((id) => String(id) === callerStr)) {
    return true
  }
  if (!Number.isFinite(callerNum)) {
    return String(record.rootSessionId ?? '') === callerStr ||
      String(record.parentSessionId ?? '') === callerStr
  }
  if (record.rootSessionId != null && Number(record.rootSessionId) === callerNum) return true
  if (record.parentSessionId != null && Number(record.parentSessionId) === callerNum) return true
  return _isAncestorOf(record, callerNum)
}

function _countActiveForRoot(rootSessionId) {
  let count = 0
  for (const rec of activeSubagents.values()) {
    if (!rec) continue
    if (rec.status === 'completed' || rec.status === 'failed' || rec.status === 'cancelled') continue
    if (rootSessionId == null) {
      if (rec.rootSessionId == null) count += 1
    } else if (rec.rootSessionId != null && String(rec.rootSessionId) === String(rootSessionId)) {
      count += 1
    }
  }
  return count
}

function _cascadeCancelDescendants(record) {
  const kids = Array.isArray(record?.childSubagentIds) ? [...record.childSubagentIds] : []
  for (const childId of kids) {
    const child = activeSubagents.get(childId)
    if (!child) continue
    if (child.status !== 'completed' && child.status !== 'failed' && child.status !== 'cancelled') {
      child._controlGeneration = (child._controlGeneration || 0) + 1
      child._runGeneration = (child._runGeneration || 0) + 1
      try { child.abortController.abort('USER_CANCELLED') } catch {}
      child.status = 'cancelled'
      child.completedAt = Date.now()
      try { recordKillTombstone(child.db || record.db, childId, child.rootSessionId || record.rootSessionId) } catch {}
      try { persistSubagentArchive(child.db || record.db, child) } catch {}
      try {
        const fileOwnership = require('./fileOwnership')
        if (typeof fileOwnership.releaseAgentLeases === 'function') {
          fileOwnership.releaseAgentLeases({
            rootSessionId: child.rootSessionId || record.rootSessionId,
            holderId: childId,
          })
        }
      } catch {}
    }
    _cascadeCancelDescendants(child)
  }
}

/**
 * Formats subagent execution record into a comprehensive report.
 */
function hasLiveChildren(record) {
  if (!record || !Array.isArray(record.childSubagentIds) || record.childSubagentIds.length === 0) return false
  for (const cid of record.childSubagentIds) {
    const child = activeSubagents.get(cid)
    if (child && (child.status === 'running' || child.status === 'waiting' || child.status === 'stalled_suspected')) {
      return true
    }
  }
  return false
}

function computeSettlementState(record) {
  if (!record) return 'settled'
  if (record.status === 'failed' || record.status === 'cancelled') return 'settled'
  if (hasLiveChildren(record)) return 'waiting'
  if (record.status === 'running' || record.status === 'stalled_suspected') return 'running'
  return 'settled'
}

function notifyParentOnChildSettlement(childRecord) {
  if (!childRecord) return
  try {
    require('./fileOwnership').releaseAgentLeases({
      rootSessionId: childRecord.rootSessionId,
      holderId: childRecord.subagentId,
    })
  } catch {}
  if (childRecord.db && childRecord.rootSessionId != null) {
    try {
      const mailbox = require('./subagentMailbox')
      if (mailbox.isMailboxEnabled(childRecord.db)) {
        mailbox.sendMessage(childRecord.db, {
          rootSessionId: childRecord.rootSessionId,
          fromAgentId: childRecord.subagentId,
          toAgentId: childRecord.parentSubagentId || 'root',
          kind: 'done',
          priority: 'low',
          summary: `${childRecord.role} ${childRecord.status}`,
          body: String(childRecord.finalOutput || childRecord.error || '').slice(0, 2000),
          noReply: true,
          workspaceRoot: childRecord.cwd || null,
          lookupAgent: (id) => activeSubagents.get(id) || null,
        })
      }
    } catch {}
  }
  if (childRecord.parentSubagentId) {
    const parentRec = activeSubagents.get(childRecord.parentSubagentId)
    if (parentRec && parentRec.status === 'waiting' && !hasLiveChildren(parentRec)) {
      parentRec.status = 'completed'
      parentRec.completedAt = Date.now()
      try { persistSubagentArchive(parentRec.db || childRecord.db, parentRec) } catch {}
      notifyParentOnChildSettlement(parentRec)
    }
  }
}

function formatSubagentReport(record, systemNotice = '', snapshotOpts = {}) {
  const snap = record.liveBuffer.snapshot(snapshotOpts)
  let unreadCount = 0
  if (record.db && record.rootSessionId != null) {
    try {
      const mailbox = require('./subagentMailbox')
      if (mailbox.isMailboxEnabled(record.db)) {
        unreadCount = mailbox.countUnread(record.db, { rootSessionId: record.rootSessionId, toAgentId: record.subagentId })
      }
    } catch {}
  }
  return {
    subagentId: record.subagentId,
    parentSessionId: record.parentSessionId ?? null,
    parentSubagentId: record.parentSubagentId ?? null,
    rootSessionId: record.rootSessionId ?? null,
    teamId: record.teamId ?? null,
    ownedPaths: Array.isArray(record.ownedPaths) ? [...record.ownedPaths] : [],
    unreadCount,
    settlementState: computeSettlementState(record),
    depth: record.depth || 1,
    childrenCount: Array.isArray(record.childSubagentIds) ? record.childSubagentIds.length : 0,
    childSubagentIds: Array.isArray(record.childSubagentIds) ? [...record.childSubagentIds] : [],
    status: record.status,
    role: record.role,
    providerId: record.providerId,
    modelId: record.modelId,
    cwd: record.cwd,
    elapsedMs: snap.elapsedMs,
    idleSinceLastActivityMs: snap.idleSinceLastActivityMs,
    ttftMs: snap.ttftMs,
    estimatedTokens: snap.estimatedTokens,
    completedTurnCount: snap.completedTurnCount,
    toolCallsCompleted: snap.toolCallsCompleted,
    currentTool: snap.currentTool,
    activeTools: snap.activeTools,
    touchedFiles: snap.touchedFiles,
    toolHistory: snap.toolHistory,
    recentThinkingTail: snap.recentThinkingTail,
    recentTextTail: snap.recentTextTail,
    liveThinkingTail: snap.recentThinkingTail,
    liveOutputTail: snap.recentTextTail,
    streamEvents: snap.streamEvents,
    events: snap.events,
    swapHistory: record.swapHistory || [],
    systemNotice,
    output: record.finalOutput,
    finalOutput: record.finalOutput,
    findings: record.findingsLedger ? record.findingsLedger.all() : [],
    error: record.error,
  }
}

const MAX_COMPLETED_RECORDS = 50
const COMPLETED_RECORD_TTL_MS = 30 * 60 * 1000

/**
 * Prunes terminal subagent records to prevent unbounded memory growth.
 */
function pruneCompletedSubagents() {
  const now = Date.now()
  const terminal = []
  const removedIds = new Set()
  for (const [id, rec] of activeSubagents.entries()) {
    if (rec.status === 'completed' || rec.status === 'failed' || rec.status === 'cancelled') {
      const doneAt = rec.completedAt || rec.startedAt || now
      if (now - doneAt > COMPLETED_RECORD_TTL_MS) {
        activeSubagents.delete(id)
        removedIds.add(id)
      } else {
        terminal.push({ id, doneAt })
      }
    }
  }
  if (terminal.length > MAX_COMPLETED_RECORDS) {
    terminal.sort((a, b) => a.doneAt - b.doneAt)
    const excess = terminal.length - MAX_COMPLETED_RECORDS
    for (let i = 0; i < excess; i++) {
      activeSubagents.delete(terminal[i].id)
      removedIds.add(terminal[i].id)
    }
  }
  if (removedIds.size > 0) {
    for (const rec of activeSubagents.values()) {
      if (rec && Array.isArray(rec.childSubagentIds) && rec.childSubagentIds.length > 0) {
        rec.childSubagentIds = rec.childSubagentIds.filter((cid) => !removedIds.has(cid))
      }
    }
  }
}

/**
 * Spawns a supervised subagent with explicit provider/model and non-blocking waitMode.
 * @param {object} opts
 * @param {string} [opts.taskPrompt] - Task prompt for the subagent.
 * @param {string} [opts.role='executor'] - Agent role.
 * @param {number|string} [opts.providerId] - Provider ID.
 * @param {string} [opts.modelId] - Model ID.
 * @param {string} [opts.cwd] - Working directory.
 * @param {'smart_window'|'async_immediate'|'wait_until_done_or_stalled'} [opts.waitMode='smart_window']
 * @param {number} [opts.initialWaitMs=8000]
 * @param {number} [opts.stallTimeoutMs=60000]
 * @param {object} [deps={}]
 * @returns {Promise<object>}
 */
async function spawnSupervisedSubagent(opts = {}, deps = {}) {
  const {
    parentSessionId,
    parentSubagentId: explicitParentSubId = null,
    parentAgentMode = null,
    taskPrompt = 'delegated task',
    role = 'explore',
    providerId = 'default',
    modelId = 'default',
    cwd = process.cwd(),
    waitMode = 'smart_window',
    initialWaitMs = 8000,
    stallTimeoutMs = 60000,
    extraContext,
    agentMode,
    tools,
  } = opts

  const db = deps.db
  const runToolLoop = deps.runToolLoop || (() => {
    try {
      return require('./toolLoop').runToolLoop
    } catch {
      return async () => ({ finalText: '' })
    }
  })()
  const notifyRenderer = deps.notifyRenderer || deps.onSubagentEvent

  pruneCompletedSubagents()

  let parentSubRecord = explicitParentSubId ? (activeSubagents.get(explicitParentSubId) || null) : null
  if (!parentSubRecord && parentSessionId != null) {
    for (const rec of activeSubagents.values()) {
      if (rec && rec.childSessionId != null && Number(rec.childSessionId) === Number(parentSessionId)) {
        parentSubRecord = rec
        break
      }
    }
  }
  const depth = parentSubRecord ? (parentSubRecord.depth || 1) + 1 : 1
  const rootSessionId = parentSubRecord
    ? (parentSubRecord.rootSessionId ?? parentSubRecord.parentSessionId ?? null)
    : (parentSessionId ?? null)

  if (depth > MAX_SUBAGENT_DEPTH) {
    return {
      subagentId: null,
      status: 'failed',
      depth,
      parentSessionId: parentSessionId ?? null,
      parentSubagentId: parentSubRecord?.subagentId ?? null,
      rootSessionId,
      error: `max_subagent_depth_exceeded (depth=${depth}, max=${MAX_SUBAGENT_DEPTH})`,
    }
  }

  if (_countActiveForRoot(rootSessionId) >= MAX_ACTIVE_PER_ROOT) {
    return {
      subagentId: null,
      status: 'failed',
      depth,
      parentSessionId: parentSessionId ?? null,
      parentSubagentId: parentSubRecord?.subagentId ?? null,
      rootSessionId,
      error: `max_active_subagents_exceeded (max=${MAX_ACTIVE_PER_ROOT})`,
    }
  }

  const subagentId = `sub_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`
  const liveBuffer = new SubagentLiveBuffer(300)

  // Resolve Provider & Model
  const { provider, model } = resolveProviderAndModel(db, providerId, modelId, opts.provider, opts.model)

  let guardrailsEnabled = false
  try {
    guardrailsEnabled = require('../featureFlags').isEnabled(db, 'agent.runtimeGuardrails')
  } catch { guardrailsEnabled = false }

  if (guardrailsEnabled || opts.spendCapUsd !== undefined || opts.spentUsd !== undefined) {
    const rawCap = opts.spendCapUsd
    const parsedCap = Number(rawCap)
    const effectiveCap = guardrailsEnabled && (!Number.isFinite(parsedCap) || parsedCap <= 0)
      ? DEFAULT_SPEND_CAP_USD
      : (rawCap !== undefined ? rawCap : DEFAULT_SPEND_CAP_USD)
    const capCheck = checkSpendCap({
      spentUsd: opts.spentUsd,
      spendCapUsd: effectiveCap,
    })
    if (!capCheck.allowed) {
      return {
        subagentId: null,
        status: 'failed',
        depth,
        parentSessionId: parentSessionId ?? null,
        parentSubagentId: parentSubRecord?.subagentId ?? null,
        rootSessionId,
        error: `${capCheck.reason} (spent=${capCheck.spentUsd}, cap=${capCheck.spendCapUsd})`,
      }
    }
  }
  const resolvedModelName = model?.model_name || model?.id || modelId
  if (Array.isArray(opts.allowedModels) && opts.allowedModels.length > 0 && !isModelAllowed(resolvedModelName, opts.allowedModels)) {
    return {
      subagentId: null,
      status: 'failed',
      depth,
      parentSessionId: parentSessionId ?? null,
      parentSubagentId: parentSubRecord?.subagentId ?? null,
      rootSessionId,
      error: `model_not_allowed (model=${resolvedModelName})`,
    }
  }

  // Resolve effective agentMode with monotonic narrowing (child can never exceed parent)
  const requestedMode = agentMode || getRoleDefaultMode(role, cwd) || 'auto'
  const effectiveParentMode = parentAgentMode || parentSubRecord?.agentMode || null
  const effectiveAgentMode = _narrowAgentMode(effectiveParentMode, requestedMode)
  const roleSystemPrompt = buildRolePrompt(role, taskPrompt, cwd) ||
    `${SUBAGENT_SYSTEM_PROMPT}\n\n─── YOUR TASK ───\n${taskPrompt}`

  let resolvedTools = tools
  if (resolvedTools === undefined) {
    resolvedTools = resolveSubagentTools(role, cwd, effectiveAgentMode, db)
  } else if (Array.isArray(resolvedTools) && resolvedTools.length > 0 && typeof resolvedTools[0] === 'string') {
    try {
      const registry = require('../tools/registry')
      const full = registry.toolsPayload(effectiveAgentMode, { cacheStable: true, db, includeExtendedLedger: true, includeLegacyTools: true })
      resolvedTools = full.filter((t) => resolvedTools.includes(t?.function?.name))
    } catch {
      resolvedTools = true
    }
  }

  // Strip spawn tools once at MAX_SUBAGENT_DEPTH so leaf agents cannot recurse
  if (depth >= MAX_SUBAGENT_DEPTH) {
    if (resolvedTools === true) {
      let full = []
      try {
        const mcp = require('../mcp/manager')
        if (typeof mcp.getMergedToolsPayload === 'function') {
          full = mcp.getMergedToolsPayload(effectiveAgentMode, { cacheStable: true, db, includeExtendedLedger: true })
        }
      } catch {}
      if (!Array.isArray(full) || full.length === 0) {
        try {
          const registry = require('../tools/registry')
          full = registry.toolsPayload(effectiveAgentMode, { cacheStable: true, db, includeExtendedLedger: true })
        } catch {
          full = []
        }
      }
      resolvedTools = Array.isArray(full) ? full.filter((t) => !SPAWN_TOOL_NAMES.has(t?.function?.name)) : []
    } else if (Array.isArray(resolvedTools)) {
      resolvedTools = resolvedTools.filter((t) => !SPAWN_TOOL_NAMES.has(t?.function?.name))
    }
  }

  const initialMessages = Array.isArray(opts.messages) && opts.messages.length > 0
    ? [...opts.messages]
    : [
        { role: 'system', content: roleSystemPrompt },
        { role: 'user', content: taskPrompt },
      ]

  // Create isolated child session if supported
  let childSessionId = null
  if (db && typeof db.createSession === 'function') {
    try {
      const res = db.createSession({
        title: `subagent: ${String(taskPrompt).slice(0, 50)}`,
        parentSessionId: parentSessionId || null,
        session_kind: 'subagent',
        cwd,
      })
      childSessionId = res?.lastInsertRowid || res
    } catch {}
  }

  const parentSignal = opts.parentSignal || deps.signal
  const rootSignal = parentSubRecord?._rootSignal || parentSignal || null

  const explicitTeamId = (typeof opts.teamId === 'string' && opts.teamId.trim())
    ? opts.teamId.trim()
    : (opts.collaborate === true
        ? String(parentSubRecord?.teamId || rootSessionId || 'team')
        : (parentSubRecord?.teamId ?? null))

  const requestedOwnedPaths = Array.isArray(opts.ownedPaths)
    ? opts.ownedPaths.map((p) => String(p || '').trim()).filter(Boolean)
    : []
  let claimedOwnedPaths = []
  if (requestedOwnedPaths.length > 0) {
    const fileOwnership = require('./fileOwnership')
    const leaseRes = fileOwnership.claimLeases({
      rootSessionId,
      holderId: subagentId,
      paths: requestedOwnedPaths,
      workspaceRoot: cwd || null,
    })
    if (!leaseRes.ok) {
      if (childSessionId != null && typeof db?.deleteSession === 'function') {
        try { db.deleteSession(childSessionId) } catch {}
      }
      return {
        subagentId,
        parentSessionId: parentSessionId || null,
        rootSessionId,
        depth,
        status: 'failed',
        error: `file_lease_conflict: ${(leaseRes.conflicts || []).map((c) => `${c.path} (held by ${c.heldBy})`).join(', ')}`,
      }
    }
    claimedOwnedPaths = leaseRes.claimed
  }

  const record = {
    subagentId,
    db: db || null,
    allowedModels: Array.isArray(opts.allowedModels) && opts.allowedModels.length > 0
      ? opts.allowedModels.slice()
      : (Array.isArray(parentSubRecord?.allowedModels) ? parentSubRecord.allowedModels.slice() : null),
    parentSessionId: parentSessionId || null,
    parentSubagentId: parentSubRecord?.subagentId ?? null,
    rootSessionId,
    teamId: explicitTeamId,
    ownedPaths: claimedOwnedPaths,
    depth,
    childSubagentIds: [],
    agentMode: effectiveAgentMode,
    childSessionId,
    taskPrompt,
    role,
    providerId,
    modelId,
    provider,
    model,
    cwd,
    status: 'running',
    stallTimeoutMs,
    liveBuffer,
    abortController: new AbortController(),
    completedMessages: initialMessages,
    tools: resolvedTools,
    steeringQueue: [],
    swapHistory: [{ providerId, modelId, assignedAt: new Date().toISOString(), reason: 'initial_spawn' }],
    finalOutput: null,
    error: null,
    findingsLedger: new (require('./findingsLedger').FindingsLedger)({ workspaceRoot: cwd || process.cwd() }),
    startedAt: Date.now(),
    completedAt: null,
    _rootSignal: rootSignal,
    _runGeneration: 0,
    _controlGeneration: 0,
    _executeLoop: null,
    _restartLoop: null,
  }

  if (parentSubRecord && Array.isArray(parentSubRecord.childSubagentIds)) {
    parentSubRecord.childSubagentIds.push(subagentId)
  }
  activeSubagents.set(subagentId, record)

  const emitRenderer = (channel, payload) => {
    if (typeof notifyRenderer !== 'function') return
    try {
      if (notifyRenderer.length >= 2) {
        notifyRenderer(channel, payload)
      } else {
        notifyRenderer({ channel, ...payload })
      }
    } catch {}
  }

  const requestPermission = opts.requestPermission || deps.requestPermission

  const startLoop = () => {
    const runGen = ++record._runGeneration
    const currentController = new AbortController()
    record.abortController = currentController
    record.status = 'running'
    record.liveBuffer.lastActivityAt = Date.now()
    if (record.liveBuffer.activeTools) record.liveBuffer.activeTools.clear()
    record.liveBuffer.currentTool = null

    const abortListeners = []
    const bindAbortSignal = (sig) => {
      if (!sig || abortListeners.some((x) => x.sig === sig)) return
      if (sig.aborted) {
        currentController.abort('USER_CANCELLED')
        return
      }
      const fn = () => {
        try { currentController.abort('USER_CANCELLED') } catch {}
      }
      sig.addEventListener('abort', fn, { once: true })
      abortListeners.push({ sig, fn })
    }
    bindAbortSignal(parentSignal)
    if (rootSignal && rootSignal !== parentSignal) {
      bindAbortSignal(rootSignal)
    }

    record.completionPromise = (async () => {
      try {
        const targetSessionId = childSessionId || subagentId
        if (!record.findingsLedger) {
          const { FindingsLedger } = require('./findingsLedger')
          record.findingsLedger = new FindingsLedger({ workspaceRoot: record.cwd || process.cwd() })
        }
        const guardedLedger = {
          add(input) {
            if (record._runGeneration !== runGen) {
              return { ok: false, reason: 'stale_subagent_generation' }
            }
            return record.findingsLedger.add(input)
          },
          all() { return record.findingsLedger.all() },
          formatMarkdown() { return record.findingsLedger.formatMarkdown() },
        }
        const result = await runToolLoop({
          sessionId: targetSessionId,
          subagentId,
          rootSessionId: record.rootSessionId ?? null,
          parentSubagentId: record.parentSubagentId ?? null,
          teamId: record.teamId ?? null,
          role: record.role,
          providerId: record.providerId,
          modelId: record.modelId,
          provider: record.provider,
          model: record.model,
          cwd: record.cwd,
          db: record.db,
          requestPermission,
          agentMode: effectiveAgentMode,
          signal: currentController.signal,
          messages: record.completedMessages,
          tools: record.tools,
          findingsLedger: guardedLedger,
          getPendingInjections: () => record.steeringQueue.map((m) => m.content),
          clearPendingInjections: () => {
            record.steeringQueue = []
          },
          onThinkingDelta: (delta) => {
            if (record._runGeneration !== runGen) return
            if (delta) liveBuffer.appendStreamDelta('thinking', delta)
            emitRenderer('subagent:stream', {
              subagentId,
              parentSessionId: record.parentSessionId ?? null,
              rootSessionId: record.rootSessionId ?? null,
              childSessionId: record.childSessionId ?? null,
              type: 'thinking',
              delta,
            })
          },
          onStreamDelta: (delta) => {
            if (record._runGeneration !== runGen) return
            if (delta) liveBuffer.appendStreamDelta('text', delta)
            emitRenderer('subagent:stream', {
              subagentId,
              parentSessionId: record.parentSessionId ?? null,
              rootSessionId: record.rootSessionId ?? null,
              childSessionId: record.childSessionId ?? null,
              type: 'text',
              delta,
            })
          },
          onToolCall: (entry) => {
            if (record._runGeneration !== runGen) return
            const isStartPlaceholder = Boolean(entry && entry.result == null && entry.error == null && entry.latencyMs == null)
            if (isStartPlaceholder) {
              liveBuffer.appendToolEvent('tool_call_start', entry)
            } else {
              liveBuffer.appendToolEvent('tool_result', entry)
            }
            emitRenderer('subagent:tool', {
              subagentId,
              parentSessionId: record.parentSessionId ?? null,
              rootSessionId: record.rootSessionId ?? null,
              childSessionId: record.childSessionId ?? null,
              tool: entry,
            })
          },
          onTurnComplete: (msgs) => {
            if (record._runGeneration !== runGen) return
            record.completedMessages = Array.isArray(msgs) ? [...msgs] : record.completedMessages
            liveBuffer.recordTurnComplete()
          },
          onSubagentEvent: (evt) => {
            if (record._runGeneration !== runGen || !evt) return
            const evtId = evt.subagentId || evt.id
            if (!evtId || evtId === subagentId) {
              if (evt.type === 'thinking_delta' || evt.type === 'thinking') {
                liveBuffer.appendStreamDelta('thinking', evt.delta || evt.content || '')
              } else if (evt.type === 'text_delta' || evt.type === 'text') {
                liveBuffer.appendStreamDelta('text', evt.delta || evt.content || '')
              } else if (evt.type === 'tool_call' || evt.type === 'tool_start') {
                liveBuffer.appendToolEvent('tool_call_start', evt)
              } else if (evt.type === 'tool_result' || evt.type === 'tool_end') {
                liveBuffer.appendToolEvent('tool_result', evt)
              }
            }
            emitRenderer('agent:subagent-progress', {
              id: evt.id || evt.subagentId || subagentId,
              subagentId: evt.subagentId || evt.id || subagentId,
              ...evt,
              parentSessionId: evt.parentSessionId ?? record.parentSessionId ?? null,
              rootSessionId: evt.rootSessionId ?? record.rootSessionId ?? null,
              childSessionId: evt.childSessionId ?? record.childSessionId ?? null,
            })
          },
        })

        if (record._runGeneration !== runGen) return

        if (
          currentController.signal.aborted &&
          (currentController.signal.reason === 'HOT_SWAP_MODEL' ||
            currentController.signal.reason === 'HOT_SWAP_REQUESTED' ||
            (currentController.signal.reason && currentController.signal.reason.message === 'HOT_SWAP_REQUESTED'))
        ) {
          return // Hot swap in progress, managed by controlSubagent
        }

        if (hasLiveChildren(record)) {
          record.status = 'waiting'
        } else {
          record.status = 'completed'
          record.completedAt = Date.now()
        }
        const rawOutput = typeof result === 'string'
          ? result
          : (result?.finalText || result?.output || liveBuffer.accumulatedText)
        const ledgerMarkdown = record.findingsLedger ? record.findingsLedger.formatMarkdown() : ''
        record.finalOutput = ledgerMarkdown
          ? (rawOutput ? `${rawOutput}\n\n${ledgerMarkdown}` : ledgerMarkdown)
          : rawOutput
        liveBuffer.recordTurnComplete()
        try { persistSubagentArchive(record.db, record) } catch {}
        if (record.status === 'completed') {
          notifyParentOnChildSettlement(record)
        }
      } catch (err) {
        if (record._runGeneration !== runGen) return

        if (
          currentController.signal.aborted &&
          (currentController.signal.reason === 'HOT_SWAP_MODEL' ||
            currentController.signal.reason === 'HOT_SWAP_REQUESTED' ||
            (currentController.signal.reason && currentController.signal.reason.message === 'HOT_SWAP_REQUESTED'))
        ) {
          return
        }

        if (
          currentController.signal.aborted &&
          (currentController.signal.reason === 'USER_CANCELLED' ||
            (currentController.signal.reason && currentController.signal.reason.message === 'USER_CANCELLED'))
        ) {
          record.status = 'cancelled'
          record.completedAt = Date.now()
          try { persistSubagentArchive(record.db, record) } catch {}
          notifyParentOnChildSettlement(record)
          return
        }

        record.status = 'failed'
        record.completedAt = Date.now()
        record.error = String(err?.message || err)
        try { persistSubagentArchive(record.db, record) } catch {}
        notifyParentOnChildSettlement(record)
      } finally {
        for (const { sig, fn } of abortListeners) {
          try { sig.removeEventListener('abort', fn) } catch {}
        }
      }
    })()
    return record.completionPromise
  }

  record._restartLoop = startLoop
  startLoop()

  // Handle Wait Modes
  if (waitMode === 'async_immediate') {
    return formatSubagentReport(record, 'Launched asynchronously in background.')
  }

  const pollInterval = Math.min(25, Math.max(5, Math.floor(stallTimeoutMs / 4)))
  const maxWait = waitMode === 'smart_window'
    ? (opts.initialWaitMs || initialWaitMs || 8000)
    : (opts.maxWaitMs || opts.timeoutMs || 300000)
  const waitStart = Date.now()

  while (Date.now() - waitStart < maxWait) {
    if (record.status === 'completed' || record.status === 'failed' || record.status === 'cancelled') {
      return formatSubagentReport(record, `Finished with status: ${record.status}`)
    }
    const idleMs = Date.now() - record.liveBuffer.lastActivityAt
    if (idleMs >= stallTimeoutMs && !record.liveBuffer.currentTool) {
      record.status = 'stalled_suspected'
      return formatSubagentReport(record, `WARNING: Subagent has produced no tokens for ${idleMs}ms.`)
    }
    await new Promise((r) => setTimeout(r, pollInterval))
  }

  if (waitMode === 'wait_until_done_or_stalled') {
    record.status = 'stalled_suspected'
    return formatSubagentReport(record, `WARNING: Subagent wait timeout exceeded (${maxWait}ms).`)
  }

  return formatSubagentReport(record, 'Subagent actively streaming. Returning non-blockingly.')
}

/**
 * Non-blockingly inspects live stream buffers for one or more subagents.
 * Pure in-memory read, O(1), zero locks, zero disk I/O.
 * @param {object} opts
 * @param {string|string[]} [opts.subagentIds]
 * @param {number} [opts.fromSeq=0]
 * @param {number} [opts.tailCount=40]
 * @returns {Array<object>}
 */
function peekSubagentStream({ subagentIds, fromSeq = 0, tailCount = 12, callerSessionId } = {}) {
  let targetIds = []
  if (!subagentIds || subagentIds === '*') {
    targetIds = Array.from(activeSubagents.keys()).filter((id) =>
      canAccessSubagent(activeSubagents.get(id), callerSessionId)
    )
  } else if (Array.isArray(subagentIds)) {
    targetIds = subagentIds
  } else if (typeof subagentIds === 'string') {
    targetIds = [subagentIds]
  }

  return targetIds.map((id) => {
    const record = activeSubagents.get(id)
    if (!record || !canAccessSubagent(record, callerSessionId)) {
      return {
        subagentId: id,
        status: 'not_found',
        error: `No accessible subagent found with id ${id}`,
      }
    }

    const idleMs = Date.now() - record.liveBuffer.lastActivityAt
    const hasActiveTool = record.liveBuffer.activeTools
      ? record.liveBuffer.activeTools.size > 0
      : Boolean(record.liveBuffer.currentTool)
    if (record.status === 'running' && idleMs >= record.stallTimeoutMs && !hasActiveTool) {
      record.status = 'stalled_suspected'
    }

    return formatSubagentReport(record, 'Live stream snapshot retrieved (compact default tail=12).', { fromSeq, tailCount })
  })
}

/**
 * Intervenes on an active subagent: hot_swap_model, steer, or cancel.
 * @param {object} opts
 * @param {string} opts.subagentId
 * @param {'hot_swap_model'|'steer'|'cancel'} opts.action
 * @param {number|string} [opts.newProviderId]
 * @param {string} [opts.newModelId]
 * @param {string} [opts.steeringMessage]
 * @param {boolean} [opts.preservePartialDraft=true]
 * @param {number|string|null} [opts.callerSessionId]
 * @returns {Promise<object>}
 */
async function controlSubagent(opts = {}) {
  const {
    subagentId,
    action,
    newProviderId,
    newModelId,
    steeringMessage,
    preservePartialDraft = true,
    callerSessionId,
  } = opts

  if (!subagentId) {
    return { ok: false, error: 'subagentId is required' }
  }

  const record = activeSubagents.get(subagentId)
  if (!record || !canAccessSubagent(record, callerSessionId)) {
    return { ok: false, error: `Subagent ${subagentId} not found.` }
  }

  if (action === 'cancel') {
    record._controlGeneration = (record._controlGeneration || 0) + 1
    record._runGeneration = (record._runGeneration || 0) + 1
    record.abortController.abort('USER_CANCELLED')
    record.status = 'cancelled'
    record.completedAt = Date.now()
    try { recordKillTombstone(record.db, subagentId, record.rootSessionId) } catch {}
    try { persistSubagentArchive(record.db, record) } catch {}
    _cascadeCancelDescendants(record)
    try { notifyParentOnChildSettlement(record) } catch {}
    const report = formatSubagentReport(record, 'Subagent cancelled by parent agent.')
    return {
      ok: true,
      action: 'cancel',
      subagentId,
      status: 'cancelled',
      message: 'Subagent cancelled successfully.',
      ...report,
    }
  }

  if (action === 'steer') {
    if (!steeringMessage) {
      return { ok: false, error: 'steeringMessage is required when action="steer"' }
    }
    const steerContent = `[Parent Agent Live Steering Instruction]: ${steeringMessage}`
    record.steeringQueue.push({
      role: 'user',
      content: steerContent,
    })
    const targetSessionId = record.childSessionId || record.subagentId
    try {
      steering.steer(targetSessionId, steerContent, 'high')
    } catch {}
    record.liveBuffer.appendToolEvent('parent_steer', steeringMessage)
    const report = formatSubagentReport(record, 'Live steering instruction injected into subagent stream.')
    return {
      ok: true,
      action: 'steer',
      subagentId,
      status: record.status,
      message: 'Live steering instruction injected into subagent stream.',
      ...report,
    }
  }

  if (action === 'hot_swap_model') {
    if (!newProviderId || !newModelId) {
      return { ok: false, error: 'newProviderId and newModelId are required for hot_swap_model' }
    }
    const targetDb = opts.db || record.db
    if (record.status === 'cancelled' || isKilledTombstone(targetDb, subagentId)) {
      return { ok: false, error: 'subagent_cancelled' }
    }

    // Validate and resolve target provider/model BEFORE aborting or mutating the running child
    const resolved = resolveProviderAndModel(
      targetDb,
      newProviderId,
      newModelId,
      opts.newProvider,
      opts.newModel
    )
    const swapModelName = resolved?.model?.model_name || resolved?.model?.id || newModelId
    if (Array.isArray(record.allowedModels) && record.allowedModels.length > 0 && !isModelAllowed(swapModelName, record.allowedModels)) {
      return { ok: false, error: `model_not_allowed (model=${swapModelName})` }
    }

    const myOpGen = (record._controlGeneration = (record._controlGeneration || 0) + 1)
    const oldProvider = record.providerId
    const oldModel = record.modelId
    record.status = 'swapping_model'

    const prevPromise = record.completionPromise
    record.abortController.abort('HOT_SWAP_MODEL')
    if (prevPromise && typeof prevPromise.then === 'function') {
      await Promise.race([
        prevPromise.catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 250)),
      ])
    }
    // Invalidate any lingering callbacks from the previous run before mutating state
    record._runGeneration = (record._runGeneration || 0) + 1

    if (record.status === 'cancelled' || record._controlGeneration !== myOpGen) {
      return {
        ok: false,
        action: 'hot_swap_model',
        subagentId,
        status: record.status,
        error: 'Subagent was cancelled or superseded during model hot-swap.',
      }
    }

    const partialThinking = (record.liveBuffer.accumulatedThinking || '').slice(-3000)
    const partialText = (record.liveBuffer.accumulatedText || '').slice(-3000)

    const recoveryLines = [
      `[System Hot-Swap Recovery]: Swapped from (${oldProvider}/${oldModel}) to (${newProviderId}/${newModelId}).`,
      (preservePartialDraft && partialThinking) ? `Partial thinking:\n${partialThinking}` : '',
      (preservePartialDraft && partialText) ? `Partial text:\n${partialText}` : '',
      steeringMessage ? `Guidance: ${steeringMessage}` : '',
    ].filter(Boolean)

    if (recoveryLines.length > 1 || (preservePartialDraft && (partialThinking || partialText))) {
      record.completedMessages.push({
        role: 'user',
        content: recoveryLines.join('\n\n'),
      })
    }

    record.providerId = newProviderId
    record.modelId = newModelId
    record.provider = resolved.provider
    record.model = resolved.model

    record.swapHistory.push({
      from: `${oldProvider}/${oldModel}`,
      to: `${newProviderId}/${newModelId}`,
      fromProviderId: oldProvider,
      fromModelId: oldModel,
      toProviderId: newProviderId,
      toModelId: newModelId,
      swappedAt: new Date().toISOString(),
      reason: steeringMessage || 'parent_initiated_hot_swap',
    })
    record.liveBuffer.appendToolEvent('model_hot_swap', `Swapped to ${newProviderId}/${newModelId}`)

    if (typeof record._restartLoop === 'function') {
      record._restartLoop()
    }

    const report = formatSubagentReport(record, `Subagent successfully hot-swapped to ${newProviderId}/${newModelId}.`)
    return {
      ok: true,
      action: 'hot_swap_model',
      subagentId,
      status: record.status,
      providerId: newProviderId,
      modelId: newModelId,
      provider: record.provider,
      model: record.model,
      message: `Subagent successfully hot-swapped to ${newProviderId}/${newModelId}.`,
      ...report,
    }
  }

  return { ok: false, error: `Unknown action: ${action}` }
}

/**
 * Returns a read-only array of all currently tracked subagent records.
 * Pure in-memory read, O(N), zero locks, zero disk I/O.
 * @returns {Array<object>}
 */
function listActiveSubagents() {
  pruneCompletedSubagents()
  return Array.from(activeSubagents.values())
}

/**
 * Lists subagents accessible to a given caller session (strictly scoped subtree).
 * @param {object} [opts]
 * @param {number|string|null} [opts.callerSessionId]
 * @param {boolean} [opts.includeCompleted=true]
 * @returns {Array<object>}
 */
function listSubagentsForCaller({ callerSessionId, includeCompleted = true } = {}) {
  pruneCompletedSubagents()
  const out = []
  for (const rec of activeSubagents.values()) {
    if (!rec || !canAccessSubagent(rec, callerSessionId)) continue
    if (!includeCompleted && (rec.status === 'completed' || rec.status === 'failed' || rec.status === 'cancelled')) continue
    out.push(formatSubagentReport(rec, '', { tailCount: 5 }))
  }
  out.sort((a, b) => (a.depth || 1) - (b.depth || 1) || (b.elapsedMs || 0) - (a.elapsedMs || 0))
  return out
}

/**
 * Returns true if the calling subagent (by subagentId or childSessionId) is already at MAX_SUBAGENT_DEPTH.
 */
function isAtMaxSubagentDepth(subagentId, sessionId) {
  let rec = subagentId ? (activeSubagents.get(subagentId) || null) : null
  if (!rec && sessionId != null) {
    for (const candidate of activeSubagents.values()) {
      if (candidate && candidate.childSessionId != null && Number(candidate.childSessionId) === Number(sessionId)) {
        rec = candidate
        break
      }
    }
  }
  return Boolean(rec && (rec.depth || 1) >= MAX_SUBAGENT_DEPTH)
}

const DEFAULT_SPEND_CAP_USD = 1.0

/**
 * Hard spend cap check (Capy invariant: checked before every step, hard stop at 100%).
 */
function checkSpendCap({ spentUsd = 0, spendCapUsd = DEFAULT_SPEND_CAP_USD } = {}) {
  const spent = Number(spentUsd)
  const cap = Number(spendCapUsd)
  if (!Number.isFinite(cap) || cap <= 0) {
    return { allowed: true, spentUsd: Number.isFinite(spent) ? spent : 0, spendCapUsd: null, ratio: 0 }
  }
  const safeSpent = Number.isFinite(spent) && spent > 0 ? spent : 0
  const ratio = safeSpent / cap
  if (safeSpent >= cap) {
    return { allowed: false, reason: 'spend_cap_exceeded', spentUsd: safeSpent, spendCapUsd: cap, ratio }
  }
  return { allowed: true, spentUsd: safeSpent, spendCapUsd: cap, ratio }
}

/**
 * Model allowlist check for parallel/evolution runs.
 */
function isModelAllowed(modelId, allowedModels) {
  if (!Array.isArray(allowedModels) || allowedModels.length === 0) return true
  const target = String(modelId || '').trim().toLowerCase()
  if (!target) return false
  return allowedModels.some((m) => String(m || '').trim().toLowerCase() === target)
}

/**
 * Vertical reporting check (Capy swarm invariant): block sibling-to-sibling sends
 * between child subagents sharing the same parent to prevent O(N^2) chatter,
 * unless mailboxEnabled is true and both agents explicitly share the same teamId.
 */
function canSendSubagentMessage({ fromSubagentId = null, toSubagentId = null, noReply = false, guardrailsEnabled = true, mailboxEnabled = false } = {}) {
  if (!guardrailsEnabled || !fromSubagentId || !toSubagentId) {
    return { allowed: true, noReply: Boolean(noReply) }
  }
  if (String(fromSubagentId) === String(toSubagentId)) {
    return { allowed: true, noReply: Boolean(noReply) }
  }
  const sender = activeSubagents.get(fromSubagentId)
  const target = activeSubagents.get(toSubagentId)
  if (sender && target) {
    const sameParent =
      (sender.parentSubagentId != null && sender.parentSubagentId === target.parentSubagentId) ||
      (sender.parentSessionId != null && target.parentSessionId != null && String(sender.parentSessionId) === String(target.parentSessionId))
    if (sameParent) {
      const sameTeam = Boolean(
        mailboxEnabled &&
        sender.teamId &&
        target.teamId &&
        String(sender.teamId).trim() === String(target.teamId).trim() &&
        String(sender.rootSessionId ?? '') === String(target.rootSessionId ?? '')
      )
      if (sameTeam) {
        return { allowed: true, relationship: 'team_peer', noReply: Boolean(noReply) }
      }
      return { allowed: false, reason: 'sibling_subagent_send_blocked', noReply: Boolean(noReply) }
    }
  }
  return { allowed: true, noReply: Boolean(noReply) }
}

function ensureTombstoneTable(db) {
  if (!db || typeof db.exec !== 'function') return false
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS subagent_tombstones (
      subagent_id TEXT PRIMARY KEY,
      root_session_id TEXT,
      killed_at TEXT NOT NULL
    )`)
    return true
  } catch {
    return false
  }
}

function recordKillTombstone(db, subagentId, rootSessionId = null) {
  if (!subagentId || !ensureTombstoneTable(db) || typeof db.prepare !== 'function') return false
  try {
    db.prepare(
      'INSERT OR REPLACE INTO subagent_tombstones (subagent_id, root_session_id, killed_at) VALUES (?, ?, ?)'
    ).run(String(subagentId), rootSessionId != null ? String(rootSessionId) : null, new Date().toISOString())
    return true
  } catch {
    return false
  }
}

function isKilledTombstone(db, subagentId) {
  if (!subagentId || !db || typeof db.prepare !== 'function') return false
  ensureTombstoneTable(db)
  try {
    const row = db.prepare('SELECT subagent_id FROM subagent_tombstones WHERE subagent_id = ? LIMIT 1').get(String(subagentId))
    return Boolean(row)
  } catch {
    return false
  }
}

function ensureArchiveTable(db) {
  if (!db || typeof db.exec !== 'function') return false
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS subagent_archive (
      subagent_id TEXT PRIMARY KEY,
      root_session_id TEXT,
      parent_session_id TEXT,
      parent_subagent_id TEXT,
      ancestor_chain_json TEXT,
      status TEXT,
      final_output TEXT,
      messages_json TEXT,
      updated_at TEXT NOT NULL
    )`)
    if (typeof db.prepare === 'function') {
      const cols = db.prepare('PRAGMA table_info(subagent_archive)').all() || []
      const names = new Set(cols.map((c) => c.name))
      if (!names.has('parent_subagent_id')) {
        try { db.exec('ALTER TABLE subagent_archive ADD COLUMN parent_subagent_id TEXT') } catch {}
      }
      if (!names.has('ancestor_chain_json')) {
        try { db.exec('ALTER TABLE subagent_archive ADD COLUMN ancestor_chain_json TEXT') } catch {}
      }
    }
    return true
  } catch {
    return false
  }
}

function _collectAncestorSessionIds(record) {
  const ids = new Set()
  const seen = new Set()
  let cur = record
  while (cur && !seen.has(cur)) {
    seen.add(cur)
    if (cur.parentSessionId != null) ids.add(String(cur.parentSessionId))
    if (cur.rootSessionId != null) ids.add(String(cur.rootSessionId))
    if (!cur.parentSubagentId) break
    const parent = activeSubagents.get(cur.parentSubagentId)
    if (!parent) break
    if (parent.childSessionId != null) ids.add(String(parent.childSessionId))
    cur = parent
  }
  return Array.from(ids)
}

function persistSubagentArchive(db, record) {
  if (!record?.subagentId || !ensureArchiveTable(db) || typeof db.prepare !== 'function') return false
  try {
    // Do not resurrect transcripts if a numeric owning session was already deleted.
    const rootNum = Number(record.rootSessionId)
    if (record.rootSessionId != null && Number.isInteger(rootNum) && rootNum > 0) {
      try {
        const hasSessionTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session' LIMIT 1").get()
        if (hasSessionTable) {
          const exists = db.prepare('SELECT 1 FROM session WHERE id = ? LIMIT 1').get(rootNum)
          if (!exists) return false
        }
      } catch {}
    }
    const msgs = (record.completedMessages || []).slice(-20).map((msg) => ({
      role: msg?.role || 'assistant',
      content: typeof msg?.content === 'string' ? msg.content.slice(0, 1200) : JSON.stringify(msg?.content || '').slice(0, 1200),
    }))
    const lastAssistant = [...msgs].reverse().find((msg) => msg.role === 'assistant' && msg.content)
    const liveSnapText = record.liveBuffer && typeof record.liveBuffer.snapshot === 'function'
      ? String(record.liveBuffer.snapshot({ tailCount: 1 }).text || '')
      : String(record.liveBuffer?.accumulatedText || '')
    const finalOutput = (record.finalOutput != null && String(record.finalOutput).length > 0)
      ? String(record.finalOutput).slice(0, 8000)
      : (liveSnapText ? liveSnapText.slice(0, 8000) : (lastAssistant ? lastAssistant.content : ''))
    const ancestorIds = _collectAncestorSessionIds(record)
    db.prepare(`
      INSERT OR REPLACE INTO subagent_archive
        (subagent_id, root_session_id, parent_session_id, parent_subagent_id, ancestor_chain_json, status, final_output, messages_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      String(record.subagentId),
      record.rootSessionId != null ? String(record.rootSessionId) : null,
      record.parentSessionId != null ? String(record.parentSessionId) : null,
      record.parentSubagentId != null ? String(record.parentSubagentId) : null,
      JSON.stringify(ancestorIds),
      String(record.status || 'completed'),
      finalOutput,
      JSON.stringify(msgs),
      new Date().toISOString()
    )
    return true
  } catch {
    return false
  }
}

/**
 * Resolve OMP-style subagent URIs:
 *   - history://<subagentId> -> concise live/persisted transcript summary
 *   - agent://<subagentId>   -> saved final output artifact (or current status + latest text)
 */
function resolveSubagentUri(uri, { callerSessionId = null, db = null } = {}) {
  const raw = String(uri || '').trim()
  const m = raw.match(/^(history|agent):\/\/([A-Za-z0-9_.:-]+)$/i)
  if (!m) return { ok: false, error: 'invalid_uri' }
  const scheme = m[1].toLowerCase()
  const id = m[2]
  const record = activeSubagents.get(id)
  if (!record) {
    if (!db || typeof db.prepare !== 'function') return { ok: false, error: 'subagent_not_found' }
    let tombstoneRow = null
    let archiveRow = null
    try {
      ensureTombstoneTable(db)
      tombstoneRow = db.prepare('SELECT subagent_id, root_session_id, killed_at FROM subagent_tombstones WHERE subagent_id = ? LIMIT 1').get(id) || null
    } catch {}
    try {
      ensureArchiveTable(db)
      archiveRow = db.prepare('SELECT subagent_id, root_session_id, parent_session_id, parent_subagent_id, ancestor_chain_json, status, final_output, messages_json FROM subagent_archive WHERE subagent_id = ? LIMIT 1').get(id) || null
    } catch {}
    if (!tombstoneRow && !archiveRow) return { ok: false, error: 'subagent_not_found' }
    let ancestorSessionIds = []
    if (archiveRow?.ancestor_chain_json) {
      try {
        const parsedChain = JSON.parse(archiveRow.ancestor_chain_json)
        if (Array.isArray(parsedChain)) ancestorSessionIds = parsedChain
      } catch {}
    }
    const fakeRec = {
      rootSessionId: archiveRow?.root_session_id ?? tombstoneRow?.root_session_id ?? null,
      parentSessionId: archiveRow?.parent_session_id ?? null,
      parentSubagentId: archiveRow?.parent_subagent_id ?? null,
      ancestorSessionIds,
    }
    if (!canAccessSubagent(fakeRec, callerSessionId)) return { ok: false, error: 'access_denied' }
    const tombstoned = Boolean(tombstoneRow)
    const effectiveStatus = tombstoned ? 'cancelled' : (archiveRow?.status || 'completed')
    let messages = []
    if (archiveRow?.messages_json) {
      try {
        const parsed = JSON.parse(archiveRow.messages_json)
        if (Array.isArray(parsed)) messages = parsed
      } catch {}
    }
    if (scheme === 'agent') {
      return {
        ok: true,
        scheme,
        subagentId: id,
        status: effectiveStatus,
        settlementState: 'settled',
        output: String(archiveRow?.final_output || ''),
        tombstoned,
        archived: true,
      }
    }
    return {
      ok: true,
      scheme,
      subagentId: id,
      status: effectiveStatus,
      settlementState: 'settled',
      messages,
      recentTools: [],
      tombstoned,
      archived: true,
    }
  }
  if (!canAccessSubagent(record, callerSessionId)) return { ok: false, error: 'access_denied' }

  const tombstoned = isKilledTombstone(db || record.db, id)
  const effectiveStatus = tombstoned ? 'cancelled' : (record.status || 'running')
  const snap = record.liveBuffer && typeof record.liveBuffer.snapshot === 'function'
    ? record.liveBuffer.snapshot({ tailCount: 10 })
    : { text: '', tools: [] }

  if (scheme === 'agent') {
    const lastAssistant = [...(record.completedMessages || [])].reverse().find((msg) => msg && msg.role === 'assistant' && msg.content)
    return {
      ok: true,
      scheme,
      subagentId: id,
      status: effectiveStatus,
      settlementState: computeSettlementState(record),
      output: lastAssistant ? String(lastAssistant.content) : String(snap.text || ''),
      tombstoned,
    }
  }

  return {
    ok: true,
    scheme,
    subagentId: id,
    status: effectiveStatus,
    settlementState: computeSettlementState(record),
    messages: (record.completedMessages || []).slice(-20).map((msg) => ({
      role: msg?.role || 'assistant',
      content: typeof msg?.content === 'string' ? msg.content.slice(0, 1200) : JSON.stringify(msg?.content || '').slice(0, 1200),
    })),
    recentTools: snap.tools || [],
    tombstoned,
  }
}

module.exports = {
  SubagentLiveBuffer,
  activeSubagents,
  listActiveSubagents,
  listSubagentsForCaller,
  canAccessSubagent,
  isAtMaxSubagentDepth,
  pruneCompletedSubagents,
  formatSubagentReport,
  spawnSupervisedSubagent,
  peekSubagentStream,
  controlSubagent,
  resolveProviderAndModel,
  resolveSubagentTools,
  checkSpendCap,
  isModelAllowed,
  canSendSubagentMessage,
  hasLiveChildren,
  computeSettlementState,
  notifyParentOnChildSettlement,
  recordKillTombstone,
  isKilledTombstone,
  resolveSubagentUri,
  DEFAULT_SPEND_CAP_USD,
  MAX_SUBAGENT_DEPTH,
  MAX_ACTIVE_PER_ROOT,
}
