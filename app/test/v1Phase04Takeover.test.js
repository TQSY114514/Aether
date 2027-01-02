import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'
import Database from 'better-sqlite3'

const takeover = require('../electron/llm/taskTakeover')

function sha256(str) {
  return crypto.createHash('sha256').update(str).digest('hex')
}

function makeTestDb() {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE session (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, cwd TEXT);
    CREATE TABLE message (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL, role TEXT NOT NULL, content TEXT);
  `)
  db.prepare('INSERT INTO session (id, title, cwd) VALUES (1, ?, ?)').run('Main Task', '/tmp/ws')
  db.prepare('INSERT INTO message (session_id, role, content) VALUES (1, ?, ?)').run('user', 'Fix the bug in app.ts')
  db.getSession = (id) => db.prepare('SELECT * FROM session WHERE id = ?').get(Number(id)) || null
  takeover.ensureTables(db)
  return db
}

function countUserMessages(db, sessionId) {
  return db.prepare("SELECT COUNT(*) AS c FROM message WHERE session_id = ? AND role = 'user'").get(sessionId).c
}

describe('Phase 04 — Manual In-Place Task Takeover (3 scenarios + adversarial guards)', () => {
  let db
  let wsDir

  beforeEach(() => {
    db = makeTestDb()
    wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-p04-ws-'))
    takeover.clearSessionTakeoverState(1)
  })

  afterEach(() => {
    takeover.clearSessionTakeoverState(1)
    db?.close()
    try { fs.rmSync(wsDir, { recursive: true, force: true }) } catch {}
  })

  it('Scenario 1 (same model after quota): skips confirmed writes and keeps userMessageDelta === 0', async () => {
    const targetFile = path.join(wsDir, 'app.ts')
    const after = 'export const fixed = true\n'
    fs.writeFileSync(targetFile, after, 'utf-8')
    const beforeHash = sha256('export const fixed = false\n')
    const afterHash = sha256(after)

    takeover.recordWriteIntent(db, { sessionId: 1, taskId: 't1', toolCallId: 'tc1', toolName: 'write_file', targetPath: 'app.ts', beforeHash })
    takeover.confirmWriteResult(db, { sessionId: 1, taskId: 't1', toolCallId: 'tc1', afterHash, summary: 'updated app.ts' })

    const beforeUsers = countUserMessages(db, 1)
    let writeReplayCount = 0
    const prepared = takeover.prepareTakeover({
      db,
      sessionId: 1,
      taskId: 't1',
      reason: 'quota',
      workspaceRoot: wsDir,
      sourceProvider: { id: 'p1', name: 'OpenAI', api_format: 'openai' },
      targetProvider: { id: 'p1', name: 'OpenAI', api_format: 'openai' },
      targetModel: { id: 'm1', supports_tools: true },
      messages: [{ role: 'user', content: 'Fix the bug in app.ts' }],
      goal: 'Fix app.ts and run tests',
      nextStep: 'Run unit tests',
    })

    expect(prepared.ok).toBe(true)
    expect(prepared.mode).toBe('same_provider_swap')
    expect(prepared.packet.requiresConsent).toBe(false)
    expect(prepared.reconciliation.confirmed).toHaveLength(1)
    expect(prepared.reconciliation.confirmed[0].action).toBe('skip_confirmed')

    const execRes = await takeover.executeTakeover({
      db,
      sessionId: 1,
      taskId: 't1',
      prepared,
      runAttempt: async ({ skippedConfirmedWrites, messages }) => {
        if (!skippedConfirmedWrites.some((w) => w.toolCallId === 'tc1')) writeReplayCount++
        expect(messages.filter((m) => m.role === 'user')).toHaveLength(1)
        return { ok: true }
      },
    })

    expect(execRes.ok).toBe(true)
    expect(execRes.skippedConfirmedCount).toBe(1)
    expect(writeReplayCount).toBe(0)
    expect(countUserMessages(db, 1) - beforeUsers).toBe(0)
  })

  it('Scenario 2 (same-provider model swap): strips hidden thinking fields and preserves valid pairs', () => {
    const prepared = takeover.prepareTakeover({
      db,
      sessionId: 1,
      taskId: 't2',
      reason: 'rate_limit',
      workspaceRoot: wsDir,
      sourceProvider: { id: 'p1', api_format: 'openai' },
      targetProvider: { id: 'p1', api_format: 'openai' },
      targetModel: { id: 'm2', supports_tools: true },
      messages: [
        { role: 'user', content: 'Check code' },
        {
          role: 'assistant',
          content: '',
          thinking_content: 'SECRET_HIDDEN_THOUGHT',
          reasoning_content: 'INTERNAL_REASONING',
          tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } }],
        },
        { role: 'tool', tool_call_id: 'c1', content: 'file body' },
      ],
      goal: 'Check code',
    })

    expect(prepared.ok).toBe(true)
    const serialized = JSON.stringify(prepared.sanitized.messages)
    expect(serialized).not.toContain('SECRET_HIDDEN_THOUGHT')
    expect(serialized).not.toContain('INTERNAL_REASONING')
    expect(prepared.sanitized.messages).toHaveLength(3)
    expect(prepared.userMessageDelta).toBe(0)
  })

  it('Scenario 3 (cross-protocol): requires consent, strips response IDs & unpaired tool calls, scrubs secrets, and cancels with 0 outbound calls', async () => {
    const prepared = takeover.prepareTakeover({
      db,
      sessionId: 1,
      taskId: 't3',
      reason: 'network',
      workspaceRoot: wsDir,
      sourceProvider: { id: 'openai-resp', name: 'OpenAI Responses', api_format: 'responses' },
      targetProvider: { id: 'anthropic', name: 'Anthropic', api_format: 'anthropic' },
      targetModel: { id: 'claude', supports_tools: true },
      messages: [
        { role: 'user', content: 'Refactor auth' },
        {
          role: 'assistant',
          content: 'Inspecting',
          response_id: 'resp_abc123',
          previous_response_id: 'resp_prev999',
          tool_calls: [{ id: 'dangling_call', type: 'function', function: { name: 'write_file', arguments: '{}' } }],
        },
      ],
      goal: 'Refactor auth with api_key=sk-supersecretvalue12345',
    })

    expect(prepared.ok).toBe(true)
    expect(prepared.mode).toBe('cross_protocol')
    expect(prepared.packet.requiresConsent).toBe(true)
    expect(prepared.packet.goal).not.toContain('sk-supersecretvalue12345')
    expect(prepared.sanitized.droppedUnpaired).toBe(1)
    expect(prepared.sanitized.reviewRequired).toBe(true)
    expect(JSON.stringify(prepared.sanitized.messages)).not.toContain('resp_abc123')
    expect(JSON.stringify(prepared.sanitized.messages)).not.toContain('resp_prev999')

    let outboundCalls = 0
    // Without consent: blocked
    const noConsent = await takeover.executeTakeover({
      db, sessionId: 1, taskId: 't3', prepared, consentGranted: false,
      runAttempt: async () => { outboundCalls++ },
    })
    expect(noConsent.ok).toBe(false)
    expect(noConsent.error).toBe('cross_provider_consent_required')
    expect(outboundCalls).toBe(0)

    // Explicit cancel after preview: 0 outbound calls
    const cancelled = await takeover.executeTakeover({
      db, sessionId: 1, taskId: 't3', prepared, consentGranted: true, userCancelled: true,
      runAttempt: async () => { outboundCalls++ },
    })
    expect(cancelled.ok).toBe(false)
    expect(cancelled.error).toBe('cancelled_by_user')
    expect(outboundCalls).toBe(0)
  })

  it('Unknown write (write succeeded before persistence) pauses for review with 0 auto-retries', async () => {
    const f = path.join(wsDir, 'partial.ts')
    fs.writeFileSync(f, 'export const written = true\n', 'utf-8')
    takeover.recordWriteIntent(db, {
      sessionId: 1,
      taskId: 't-unknown',
      toolCallId: 'tc-u1',
      toolName: 'write_file',
      targetPath: 'partial.ts',
      beforeHash: sha256('export const written = false\n'),
    })

    const prepared = takeover.prepareTakeover({
      db, sessionId: 1, taskId: 't-unknown', reason: 'timeout', workspaceRoot: wsDir,
      sourceProvider: { id: 'p1', api_format: 'openai' },
      targetProvider: { id: 'p1', api_format: 'openai' },
    })
    expect(prepared.ok).toBe(true)
    expect(prepared.reconciliation.hasBlockers).toBe(true)
    expect(prepared.reconciliation.unknownNeedsReview[0].diskChanged).toBe(true)

    let autoRetries = 0
    const res = await takeover.executeTakeover({
      db, sessionId: 1, taskId: 't-unknown', prepared,
      runAttempt: async () => { autoRetries++ },
    })
    expect(res.ok).toBe(false)
    expect(res.error).toBe('unknown_writes_require_decision')
    expect(autoRetries).toBe(0)
  })

  it('Blocks concurrent double-click takeover, stopped/cancelled tasks, deleted sessions, unauthorized workspace, and non-tool models', async () => {
    // 1. Stopped / cancelled stays stopped
    expect(takeover.prepareTakeover({ db, sessionId: 1, taskId: 't', reason: 'cancelled' }).error).toBe('task_stopped_permanently')
    expect(takeover.prepareTakeover({ db, sessionId: 1, taskId: 't', reason: 'stopped' }).error).toBe('task_stopped_permanently')

    // 2. Deleted session rejected
    expect(takeover.prepareTakeover({ db, sessionId: 999, taskId: 't', reason: 'quota' }).error).toBe('session_deleted')

    // 3. Target model without tools downgrades cleanly
    const noTools = takeover.prepareTakeover({
      db, sessionId: 1, taskId: 't', reason: 'quota',
      targetModel: { id: 'no-tools', supports_tools: false },
    })
    expect(noTools.ok).toBe(false)
    expect(noTools.degradedMode).toBe('review_summary_only')

    // 4. Unauthorized workspace blocks outbound call
    const prepared = takeover.prepareTakeover({
      db, sessionId: 1, taskId: 't-conc', reason: 'quota', workspaceRoot: wsDir,
      sourceProvider: { id: 'p1', api_format: 'openai' },
      targetProvider: { id: 'p1', api_format: 'openai' },
    })
    let calls = 0
    const unauth = await takeover.executeTakeover({
      db, sessionId: 1, taskId: 't-conc', prepared, workspaceAuthorized: false,
      runAttempt: async () => { calls++ },
    })
    expect(unauth.ok).toBe(false)
    expect(unauth.error).toBe('workspace_unauthorized')
    expect(calls).toBe(0)

    // 5. Concurrent double-click: only 1 attempt runs
    let release
    const gate = new Promise((r) => { release = r })
    const p1 = takeover.executeTakeover({
      db, sessionId: 1, taskId: 't-conc', prepared,
      runAttempt: async () => { calls++; await gate; return 'ok' },
    })
    const p2 = takeover.executeTakeover({
      db, sessionId: 1, taskId: 't-conc', prepared,
      runAttempt: async () => { calls++; return 'dup' },
    })
    release()
    const [r1, r2] = await Promise.all([p1, p2])
    expect([r1.ok, r2.ok].filter(Boolean)).toHaveLength(1)
    expect(calls).toBe(1)
  })

  it('Drops late stream chunks from old attempts while preserving late write receipts for audit', () => {
    const chunkRes = takeover.handleLateEvent({ sessionId: 1, attemptId: 1, activeAttemptId: 2, kind: 'stream_delta', payload: 'stale text' })
    expect(chunkRes.accepted).toBe(false)
    expect(chunkRes.preservedForAudit).toBe(false)

    const receiptRes = takeover.handleLateEvent({ sessionId: 1, attemptId: 1, activeAttemptId: 2, kind: 'write_receipt', payload: { path: 'a.ts', hash: 'abc' } })
    expect(receiptRes.accepted).toBe(false)
    expect(receiptRes.preservedForAudit).toBe(true)
    expect(takeover.getLateWriteReceipts(1)).toHaveLength(1)
  })
})
