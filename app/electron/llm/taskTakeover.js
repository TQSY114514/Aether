'use strict'
// ─────────────────────────────────────────────────────────────────────────────
// app/electron/llm/taskTakeover.js
//
// Safe, manual, in-place takeover coordinator for interrupted main-task turns
// (Phase 04). Intentionally kept separate from:
//   - handoff.js (new child session with optional initial user prompt)
//   - toolLoop.js (does NOT rewrite the core tool loop)
//
// Core invariants:
//   1. Original user message count delta === 0 (never appends fake "continue" user msg).
//   2. Confirmed writes are skipped (replay count === 0).
//   3. Unknown writes are reconciled against disk SHA-256; never auto-retried.
//   4. Cancelled/stopped tasks remain stopped (cannot auto-resume).
//   5. Concurrent takeover clicks serialize: at most one active attempt wins.
//   6. Cross-provider takeover requires explicit preview & consent; strips
//      provider-specific response IDs, secrets, hidden thinking, and raw logs.
//   7. Stale/late stream chunks from older attempts are dropped; late write
//      receipts are preserved for user audit.
// ─────────────────────────────────────────────────────────────────────────────

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { applyMiddleware } = require('./toolResultMiddleware')

const TERMINAL_STOP_REASONS = new Set(['cancelled', 'stopped', 'user_cancelled', 'user_stopped'])
const RECOVERABLE_REASONS = new Set(['quota', 'rate_limit', 'network', 'paused', 'timeout'])
const SECRET_FIELD_RE = /\b(api[_-]?key|secret|token|password|authorization|bearer|credential|private[_-]?key)\b/i

const TABLE_ATTEMPTS = 'task_takeover_attempt'
const TABLE_WRITES = 'task_takeover_write_ledger'

// In-memory active attempt guard keyed by sessionId to prevent concurrent takeover races
const _activeAttemptBySession = new Map() // sessionId -> { attemptId, taskId, startedAt }
const _lateWriteReceipts = new Map() // sessionId -> Array<receipt>

function sha256File(absPath) {
  try {
    if (!absPath || !fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) return null
    return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex')
  } catch {
    return null
  }
}

/**
 * Idempotent SQLite DDL for takeover attempt tracking and durable write ledger.
 * Safe on old DBs (CREATE TABLE IF NOT EXISTS, never rebuilds existing tables).
 */
function ensureTables(db) {
  if (!db || typeof db.exec !== 'function') return false
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE_ATTEMPTS} (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL,
    task_id TEXT NOT NULL,
    attempt_num INTEGER NOT NULL,
    source_provider TEXT,
    target_provider TEXT,
    target_model TEXT,
    mode TEXT NOT NULL,
    reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'prepared',
    created_at TEXT NOT NULL
  )`)
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE_WRITES} (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL,
    task_id TEXT NOT NULL,
    tool_call_id TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    target_path TEXT,
    status TEXT NOT NULL,
    before_hash TEXT,
    after_hash TEXT,
    summary TEXT,
    recorded_at TEXT NOT NULL,
    UNIQUE(session_id, task_id, tool_call_id)
  )`)
  return true
}

function nowIso() {
  return new Date().toISOString()
}

function recordWriteIntent(db, { sessionId, taskId, toolCallId, toolName, targetPath = null, beforeHash = null, summary = '' }) {
  ensureTables(db)
  db.prepare(`
    INSERT INTO ${TABLE_WRITES}
      (session_id, task_id, tool_call_id, tool_name, target_path, status, before_hash, after_hash, summary, recorded_at)
    VALUES (?, ?, ?, ?, ?, 'unknown', ?, NULL, ?, ?)
    ON CONFLICT(session_id, task_id, tool_call_id) DO NOTHING
  `).run(Number(sessionId), String(taskId), String(toolCallId), String(toolName), targetPath, beforeHash, String(summary).slice(0, 500), nowIso())
}

function confirmWriteResult(db, { sessionId, taskId, toolCallId, afterHash = null, summary = '' }) {
  ensureTables(db)
  db.prepare(`
    UPDATE ${TABLE_WRITES}
    SET status = 'confirmed', after_hash = COALESCE(?, after_hash), summary = COALESCE(?, summary), recorded_at = ?
    WHERE session_id = ? AND task_id = ? AND tool_call_id = ?
  `).run(afterHash, summary ? String(summary).slice(0, 500) : null, nowIso(), Number(sessionId), String(taskId), String(toolCallId))
}

function listWriteLedger(db, sessionId, taskId) {
  ensureTables(db)
  try {
    return db.prepare(`
      SELECT * FROM ${TABLE_WRITES}
      WHERE session_id = ? AND task_id = ?
      ORDER BY id ASC
    `).all(Number(sessionId), String(taskId))
  } catch {
    return []
  }
}

/**
 * Reconcile persisted write intents against actual disk state before takeover.
 * Confirmed writes are strictly skipped; unknown writes are checked by SHA-256
 * and NEVER auto-retried.
 */
function reconcileWrites(db, { sessionId, taskId, workspaceRoot }) {
  const entries = listWriteLedger(db, sessionId, taskId)
  const confirmed = []
  const unknownNeedsReview = []
  const modifiedExternally = []

  const latestConfirmedHashByPath = new Map()
  for (const row of entries) {
    if (row.status === 'confirmed' && row.target_path && row.after_hash) {
      latestConfirmedHashByPath.set(row.target_path, row.after_hash)
    }
  }

  for (const row of entries) {
    const absPath = row.target_path && workspaceRoot ? path.resolve(workspaceRoot, row.target_path) : row.target_path
    const currentHash = absPath ? sha256File(absPath) : null

    if (row.status === 'confirmed') {
      const latestHash = row.target_path ? (latestConfirmedHashByPath.get(row.target_path) || row.after_hash) : row.after_hash
      const matchesOwn = Boolean(row.after_hash && currentHash === row.after_hash)
      const isSuperseded = Boolean(latestHash && row.after_hash && row.after_hash !== latestHash && currentHash === latestHash)
      const extChanged = Boolean(!matchesOwn && !isSuperseded && latestHash && currentHash !== latestHash)
      if (extChanged) {
        modifiedExternally.push({
          toolCallId: row.tool_call_id,
          toolName: row.tool_name,
          targetPath: row.target_path,
          expectedHash: latestHash,
          actualHash: currentHash,
          action: 'review_external_edit',
        })
      } else {
        confirmed.push({
          toolCallId: row.tool_call_id,
          toolName: row.tool_name,
          targetPath: row.target_path,
          action: 'skip_confirmed',
        })
      }
    } else {
      const changedSinceIntent = Boolean(row.before_hash && currentHash && currentHash !== row.before_hash)
      unknownNeedsReview.push({
        toolCallId: row.tool_call_id,
        toolName: row.tool_name,
        targetPath: row.target_path,
        beforeHash: row.before_hash,
        actualHash: currentHash,
        diskChanged: changedSinceIntent,
        action: 'pause_for_user_decision',
      })
    }
  }

  return {
    confirmed,
    unknownNeedsReview,
    modifiedExternally,
    hasBlockers: unknownNeedsReview.length > 0,
  }
}

function redactText(raw, workspaceRoot = null, sessionId = null) {
  let text = String(raw ?? '')
  try {
    text = applyMiddleware(text, { tool: 'takeover_packet', workspaceRoot, sessionId })
  } catch {}
  // Defense-in-depth scrub of common key=value secret patterns
  text = text.replace(/(api[_-]?key|token|secret|password|authorization)\s*[:=]\s*['"]?[A-Za-z0-9._\-+/=]{8,}['"]?/gi, '$1=[REDACTED]')
  return text
}

/**
 * Strip provider-specific response IDs, hidden thinking, and unpaired tool items.
 * Never appends a synthetic user "continue" message.
 */
function sanitizeMessagesForTarget(messages, { sameProvider, targetApiFormat, sourceApiFormat }) {
  const input = Array.isArray(messages) ? messages : []
  const sameProtocol = sameProvider && sourceApiFormat === targetApiFormat

  if (sameProtocol) {
    // Strip only hidden thinking/reasoning fields; preserve valid paired structure
    return {
      strategy: 'reuse_protocol',
      messages: input.map((m) => {
        const clean = { role: m.role, content: m.content }
        if (m.tool_calls) clean.tool_calls = m.tool_calls
        if (m.tool_call_id) clean.tool_call_id = m.tool_call_id
        if (m.name) clean.name = m.name
        return clean
      }),
      reviewRequired: false,
      userMessageDelta: 0,
    }
  }

  // Cross-provider or cross-protocol: strictly avoid reusing provider-specific
  // response IDs, unpaired tool_calls/tool results, or hidden reasoning.
  const collectedToolCallIds = new Set()
  const collectedToolResultIds = new Set()
  for (const m of input) {
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) {
        if (tc?.id) collectedToolCallIds.add(tc.id)
      }
    }
    if (m.role === 'tool' && m.tool_call_id) {
      collectedToolResultIds.add(m.tool_call_id)
    }
  }

  const rebuilt = []
  let droppedUnpaired = 0
  for (const m of input) {
    if (!m || !m.role) continue
    // Never carry provider-specific response IDs or hidden thinking
    const content = typeof m.content === 'string' ? m.content : m.content
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
      const pairedCalls = m.tool_calls.filter((tc) => tc?.id && collectedToolResultIds.has(tc.id))
      if (pairedCalls.length !== m.tool_calls.length) {
        droppedUnpaired += m.tool_calls.length - pairedCalls.length
      }
      if (pairedCalls.length > 0) {
        rebuilt.push({ role: 'assistant', content: content || '', tool_calls: pairedCalls })
      } else if (content) {
        rebuilt.push({ role: 'assistant', content })
      }
      continue
    }
    if (m.role === 'tool') {
      if (!m.tool_call_id || !collectedToolCallIds.has(m.tool_call_id)) {
        droppedUnpaired++
        continue
      }
      rebuilt.push({
        role: 'tool',
        tool_call_id: m.tool_call_id,
        content: typeof content === 'string' ? content : JSON.stringify(content ?? ''),
      })
      continue
    }
    if (m.role === 'system' || m.role === 'user' || m.role === 'assistant') {
      rebuilt.push({ role: m.role, content })
    }
  }

  return {
    strategy: 'rebuild_cross_protocol',
    messages: rebuilt,
    droppedUnpaired,
    reviewRequired: droppedUnpaired > 0,
    userMessageDelta: 0,
  }
}

/**
 * Build a minimized, redacted, reviewable takeover packet for the user before
 * any cross-provider outbound call is permitted.
 */
function buildTakeoverPacket({
  goal,
  constraints = [],
  confirmedSteps = [],
  artifacts = [],
  unknownOperations = [],
  nextStep = '',
  sourceProvider,
  targetProvider,
  workspaceRoot = null,
  sessionId = null,
}) {
  const isCrossProvider = String(sourceProvider?.id ?? sourceProvider ?? '') !== String(targetProvider?.id ?? targetProvider ?? '')
  return {
    goal: redactText(goal, workspaceRoot, sessionId),
    constraints: (Array.isArray(constraints) ? constraints : []).map((c) => redactText(c, workspaceRoot, sessionId)),
    confirmedSteps: (Array.isArray(confirmedSteps) ? confirmedSteps : []).map((s) => ({
      source: s.source || 'verified_ledger',
      summary: redactText(s.summary || '', workspaceRoot, sessionId),
      targetPath: s.targetPath || null,
    })),
    artifacts: (Array.isArray(artifacts) ? artifacts : []).map((a) => ({
      path: String(a.path || a),
      source: a.source || 'workspace_artifact',
    })),
    unknownOperations: (Array.isArray(unknownOperations) ? unknownOperations : []).map((u) => ({
      toolCallId: u.toolCallId,
      toolName: u.toolName,
      targetPath: u.targetPath || null,
      diskChanged: Boolean(u.diskChanged),
      source: 'unverified_intent',
    })),
    nextStep: redactText(nextStep, workspaceRoot, sessionId),
    excludedByDefault: ['secrets', 'hidden_thinking', 'raw_logs', 'unrelated_files', 'provider_response_ids'],
    untrustedEvidenceBoundary: true,
    isCrossProvider,
    requiresConsent: isCrossProvider,
    targetProvider: targetProvider ? { id: targetProvider.id, name: targetProvider.name || null, api_format: targetProvider.api_format || 'openai' } : null,
  }
}

/**
 * Determine takeover eligibility without side effects.
 */
function prepareTakeover({
  db,
  sessionId,
  taskId,
  reason,
  workspaceRoot,
  sourceProvider,
  targetProvider,
  targetModel,
  messages = [],
  goal = '',
  constraints = [],
  artifacts = [],
  nextStep = '',
}) {
  const sid = Number(sessionId)
  if (!Number.isInteger(sid) || sid <= 0) return { ok: false, error: 'invalid_session' }

  // Verify session still exists (reject deleted sessions)
  if (db && typeof db.getSession === 'function') {
    const sess = db.getSession(sid)
    if (!sess) return { ok: false, error: 'session_deleted' }
  }

  // Stop/cancel must remain stopped
  const normReason = String(reason || '').toLowerCase()
  if (TERMINAL_STOP_REASONS.has(normReason)) {
    return { ok: false, error: 'task_stopped_permanently', reason: normReason }
  }
  if (!RECOVERABLE_REASONS.has(normReason)) {
    return { ok: false, error: 'unsupported_interruption_reason', reason: normReason }
  }

  // Reject concurrent takeover while an attempt is active
  if (_activeAttemptBySession.has(sid)) {
    return { ok: false, error: 'takeover_in_progress', activeAttempt: _activeAttemptBySession.get(sid) }
  }

  // Tool capability downgrade check
  if (targetModel && targetModel.supports_tools === false) {
    return {
      ok: false,
      error: 'model_missing_tool_support',
      degradedMode: 'review_summary_only',
    }
  }

  const reconciliation = db
    ? reconcileWrites(db, { sessionId: sid, taskId, workspaceRoot })
    : { confirmed: [], unknownNeedsReview: [], modifiedExternally: [], hasBlockers: false }

  const sameProvider = String(sourceProvider?.id ?? '') === String(targetProvider?.id ?? '')
  const mode = !sameProvider
    ? 'cross_protocol'
    : (sourceProvider?.api_format !== targetProvider?.api_format ? 'cross_protocol' : 'same_provider_swap')

  const sanitized = sanitizeMessagesForTarget(messages, {
    sameProvider,
    sourceApiFormat: sourceProvider?.api_format || 'openai',
    targetApiFormat: targetProvider?.api_format || 'openai',
  })

  const packet = buildTakeoverPacket({
    goal,
    constraints,
    confirmedSteps: reconciliation.confirmed.map((c) => ({
      source: 'write_ledger',
      summary: `Confirmed ${c.toolName}${c.targetPath ? ` (${c.targetPath})` : ''} — skipped on takeover`,
      targetPath: c.targetPath,
    })),
    artifacts,
    unknownOperations: reconciliation.unknownNeedsReview,
    nextStep,
    sourceProvider,
    targetProvider,
    workspaceRoot,
    sessionId: sid,
  })

  return {
    ok: true,
    mode,
    reason: normReason,
    reconciliation,
    packet,
    sanitized,
    userMessageDelta: 0,
    canExecuteImmediately: !packet.requiresConsent && !reconciliation.hasBlockers && !sanitized.reviewRequired,
    outboundSent: false,
  }
}

/**
 * Execute a prepared manual takeover atomically with concurrency locking.
 * Never mutates the original user messages table.
 */
async function executeTakeover({
  db,
  sessionId,
  taskId,
  prepared,
  consentGranted = false,
  userCancelled = false,
  workspaceAuthorized = true,
  runAttempt,
}) {
  const sid = Number(sessionId)
  if (!prepared || !prepared.ok) {
    return { ok: false, error: prepared?.error || 'invalid_prepared_takeover', outboundCalls: 0, userMessageDelta: 0 }
  }
  if (userCancelled) {
    return { ok: false, error: 'cancelled_by_user', outboundCalls: 0, userMessageDelta: 0 }
  }
  if (!workspaceAuthorized) {
    return { ok: false, error: 'workspace_unauthorized', outboundCalls: 0, userMessageDelta: 0 }
  }
  if (prepared.packet?.requiresConsent && !consentGranted) {
    return { ok: false, error: 'cross_provider_consent_required', outboundCalls: 0, userMessageDelta: 0 }
  }
  if (prepared.reconciliation?.hasBlockers) {
    return {
      ok: false,
      error: 'unknown_writes_require_decision',
      unknownOperations: prepared.reconciliation.unknownNeedsReview,
      outboundCalls: 0,
      userMessageDelta: 0,
    }
  }
  if (_activeAttemptBySession.has(sid)) {
    return { ok: false, error: 'takeover_in_progress', outboundCalls: 0, userMessageDelta: 0 }
  }

  ensureTables(db)
  const countRow = db.prepare(`SELECT COUNT(*) AS c FROM ${TABLE_ATTEMPTS} WHERE session_id = ? AND task_id = ?`).get(sid, String(taskId))
  const attemptNum = Number(countRow?.c || 0) + 1
  const info = db.prepare(`
    INSERT INTO ${TABLE_ATTEMPTS}
      (session_id, task_id, attempt_num, source_provider, target_provider, target_model, mode, reason, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', ?)
  `).run(
    sid,
    String(taskId),
    attemptNum,
    null,
    prepared.packet?.targetProvider?.id != null ? String(prepared.packet.targetProvider.id) : null,
    null,
    prepared.mode,
    prepared.reason,
    nowIso()
  )
  const attemptId = Number(info.lastInsertRowid)
  _activeAttemptBySession.set(sid, { attemptId, taskId: String(taskId), attemptNum, startedAt: Date.now() })

  try {
    const out = await runAttempt({
      attemptId,
      attemptNum,
      mode: prepared.mode,
      messages: prepared.sanitized.messages,
      skippedConfirmedWrites: prepared.reconciliation.confirmed,
      packet: prepared.packet,
    })
    db.prepare(`UPDATE ${TABLE_ATTEMPTS} SET status = 'done' WHERE id = ?`).run(attemptId)
    return {
      ok: true,
      attemptId,
      attemptNum,
      mode: prepared.mode,
      skippedConfirmedCount: prepared.reconciliation.confirmed.length,
      userMessageDelta: 0,
      result: out,
    }
  } catch (err) {
    db.prepare(`UPDATE ${TABLE_ATTEMPTS} SET status = 'error' WHERE id = ?`).run(attemptId)
    return { ok: false, attemptId, attemptNum, error: err?.message || String(err), userMessageDelta: 0 }
  } finally {
    const cur = _activeAttemptBySession.get(sid)
    if (cur && cur.attemptId === attemptId) _activeAttemptBySession.delete(sid)
  }
}

/**
 * Filter late stream chunks from older attempts so they never overwrite newer state.
 * Write receipts arriving late are still preserved for user review.
 */
function handleLateEvent({ sessionId, attemptId, activeAttemptId, kind, payload = null }) {
  const sid = Number(sessionId)
  if (Number(attemptId) < Number(activeAttemptId)) {
    if (kind === 'write_receipt' && payload) {
      if (!_lateWriteReceipts.has(sid)) _lateWriteReceipts.set(sid, [])
      _lateWriteReceipts.get(sid).push({ attemptId, payload, receivedAt: Date.now() })
      return { accepted: false, preservedForAudit: true }
    }
    return { accepted: false, preservedForAudit: false }
  }
  return { accepted: true, preservedForAudit: false }
}

function getLateWriteReceipts(sessionId) {
  return _lateWriteReceipts.get(Number(sessionId)) || []
}

function clearSessionTakeoverState(sessionId) {
  const sid = Number(sessionId)
  _activeAttemptBySession.delete(sid)
  _lateWriteReceipts.delete(sid)
}

module.exports = {
  ensureTables,
  recordWriteIntent,
  confirmWriteResult,
  listWriteLedger,
  reconcileWrites,
  sanitizeMessagesForTarget,
  buildTakeoverPacket,
  prepareTakeover,
  executeTakeover,
  handleLateEvent,
  getLateWriteReceipts,
  clearSessionTakeoverState,
  TERMINAL_STOP_REASONS,
  RECOVERABLE_REASONS,
}
