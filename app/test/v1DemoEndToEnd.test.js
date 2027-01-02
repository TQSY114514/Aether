import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'
import Database from 'better-sqlite3'

import { buildNeedsYouItems } from '../src/components/workspace/overviewHelpers'

const takeover = require('../electron/llm/taskTakeover')
const arenaEvidence = require('../electron/llm/arenaEvidence')

function sha256(str) {
  return crypto.createHash('sha256').update(str).digest('hex')
}

describe('Phase 05 — v1 End-to-End Demo Verification (Mock Providers, Isolated SQLite & Workspace)', () => {
  let db
  let wsDir

  beforeEach(() => {
    wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-v1-demo-'))
    db = new Database(':memory:')
    db.exec(`
      CREATE TABLE session (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, cwd TEXT);
      CREATE TABLE message (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL, role TEXT NOT NULL, content TEXT);
    `)
    db.prepare('INSERT INTO session (id, title, cwd) VALUES (1, ?, ?)').run('Fix Pricing Bug', wsDir)
    db.prepare('INSERT INTO session (id, title, cwd) VALUES (2, ?, ?)').run('Docs & Spec', wsDir)
    db.prepare('INSERT INTO message (session_id, role, content) VALUES (1, ?, ?)').run('user', 'Fix discount rounding and verify tests')
    db.getSession = (id) => db.prepare('SELECT * FROM session WHERE id = ?').get(Number(id)) || null
    takeover.ensureTables(db)
    takeover.clearSessionTakeoverState(1)
    takeover.clearSessionTakeoverState(2)
  })

  afterEach(() => {
    takeover.clearSessionTakeoverState(1)
    takeover.clearSessionTakeoverState(2)
    db?.close()
    try { fs.rmSync(wsDir, { recursive: true, force: true }) } catch {}
  })

  it('executes the full v1 demo workflow with simulated providers, 0 replayed confirmed writes, 0 fabricated user messages, and single-shot patch adoption', async () => {
    // 1. Seed initial buggy source file + test
    const priceFile = path.join(wsDir, 'pricing.js')
    const initialSrc = 'module.exports = (price, rate) => price - price * rate\n'
    fs.writeFileSync(priceFile, initialSrc, 'utf-8')
    const initialHash = sha256(initialSrc)

    // 2. Model A (mock OpenAI) completes one confirmed edit, then hits simulated 429 quota
    const modelASrc = 'module.exports = (price, rate) => Math.round((price - price * rate) * 100) / 100\n'
    fs.writeFileSync(priceFile, modelASrc, 'utf-8')
    const afterAHash = sha256(modelASrc)

    takeover.recordWriteIntent(db, {
      sessionId: 1,
      taskId: 'demo-task-1',
      toolCallId: 'tc-edit-1',
      toolName: 'write_file',
      targetPath: 'pricing.js',
      beforeHash: initialHash,
    })
    takeover.confirmWriteResult(db, {
      sessionId: 1,
      taskId: 'demo-task-1',
      toolCallId: 'tc-edit-1',
      afterHash: afterAHash,
      summary: 'Added 2-decimal rounding in pricing.js',
    })

    // 3. Two parallel read-only subagents check implementation and tests:
    //    - Impl Checker hit quota (429)
    //    - Test Checker completed with finding
    //    - One permission request is waiting for user approval
    const inbox = buildNeedsYouItems({
      sessions: [
        { id: 1, title: 'Fix Pricing Bug' },
        { id: 2, title: 'Docs & Spec' },
      ],
      permissionRequests: [{ reqId: 'perm-demo', sessionId: 1, name: 'run_command' }],
      pendingQuestions: [],
      sessionStatusById: { 2: 'unread' },
      subagents: [
        { id: 'sa-impl', parentSessionId: 1, name: 'Impl Checker', status: 'error', error: 'HTTP 429 quota exceeded' },
        { id: 'sa-test', parentSessionId: 1, name: 'Test Checker', status: 'done' },
      ],
    })

    // Priority order verified: approval > interrupted(quota) > ready(subagent/unread)
    expect(inbox[0].kind).toBe('permission')
    expect(inbox[1].kind).toBe('interrupted')
    expect(inbox[1].reasonTag).toBe('quota')
    expect(inbox.some((i) => i.subagentId === 'sa-test' && i.kind === 'ready')).toBe(true)
    expect(inbox.some((i) => i.sessionId === 2 && i.kind === 'ready')).toBe(true)

    // 4. User previews cross-protocol takeover to Model B (mock Anthropic) after Model A quota interruption
    const userCountBefore = db.prepare("SELECT COUNT(*) AS c FROM message WHERE session_id = 1 AND role = 'user'").get().c
    const prepared = takeover.prepareTakeover({
      db,
      sessionId: 1,
      taskId: 'demo-task-1',
      reason: 'quota',
      workspaceRoot: wsDir,
      sourceProvider: { id: 'mock-openai', name: 'Mock OpenAI', api_format: 'openai' },
      targetProvider: { id: 'mock-anthropic', name: 'Mock Anthropic', api_format: 'anthropic' },
      targetModel: { id: 'mock-claude', supports_tools: true },
      messages: [
        { role: 'user', content: 'Fix discount rounding and verify tests' },
      ],
      goal: 'Complete rounding edge-case guard and verify tests',
      artifacts: [{ path: 'docs/requirements.md', source: 'session_artifact' }],
      nextStep: 'Verify pricing edge cases and adopt winning patch',
    })

    expect(prepared.ok).toBe(true)
    expect(prepared.mode).toBe('cross_protocol')
    expect(prepared.packet.requiresConsent).toBe(true)
    expect(prepared.reconciliation.confirmed).toHaveLength(1)
    expect(prepared.reconciliation.confirmed[0].action).toBe('skip_confirmed')

    // Execute with explicit user consent — confirmed write is NOT replayed
    let replayedWrites = 0
    const execRes = await takeover.executeTakeover({
      db,
      sessionId: 1,
      taskId: 'demo-task-1',
      prepared,
      consentGranted: true,
      workspaceAuthorized: true,
      runAttempt: async ({ skippedConfirmedWrites }) => {
        if (!skippedConfirmedWrites.some((w) => w.toolCallId === 'tc-edit-1')) replayedWrites++
        return { verified: true }
      },
    })
    expect(execRes.ok).toBe(true)
    expect(replayedWrites).toBe(0)

    // Original user message count delta MUST be 0
    const userCountAfter = db.prepare("SELECT COUNT(*) AS c FROM message WHERE session_id = 1 AND role = 'user'").get().c
    expect(userCountAfter - userCountBefore).toBe(0)

    // 5. Verify Model B's candidate patch in isolation (clamping negative prices to 0), then adopt once
    const patchText = [
      '<<<<<<< SEARCH',
      'module.exports = (price, rate) => Math.round((price - price * rate) * 100) / 100',
      '=======',
      'module.exports = (price, rate) => Math.max(0, Math.round((price - price * rate) * 100) / 100)',
      '>>>>>>> REPLACE',
    ].join('\n')

    const isoRes = arenaEvidence.verifyPatchInIsolation({
      files: { 'pricing.js': modelASrc },
      targetFile: 'pricing.js',
      patchText,
      verifyFn: (dir) => {
        const calc = require(path.join(dir, 'pricing.js'))
        return calc(10, 0.333) === 6.67 && calc(10, 1.5) === 0
      },
    })
    expect(isoRes.ok).toBe(true)
    expect(isoRes.passed).toBe(true)

    const adopt1 = arenaEvidence.adoptVerifiedPatch({
      workspaceDir: wsDir,
      targetFile: 'pricing.js',
      expectedHash: afterAHash,
      patchedContent: isoRes.patchedContent,
      confirmed: true,
      alreadyApplied: false,
    })
    const adopt2 = arenaEvidence.adoptVerifiedPatch({
      workspaceDir: wsDir,
      targetFile: 'pricing.js',
      expectedHash: afterAHash,
      patchedContent: isoRes.patchedContent,
      confirmed: true,
      alreadyApplied: true,
    })

    expect(adopt1.ok).toBe(true)
    expect(adopt1.writes).toBe(1)
    expect(adopt2.ok).toBe(false)
    expect(adopt2.writes).toBe(0)

    // 6. Late chunk from previous attempt cannot pollute active attempt
    const late = takeover.handleLateEvent({ sessionId: 1, attemptId: 1, activeAttemptId: 2, kind: 'stream_delta', payload: 'stale' })
    expect(late.accepted).toBe(false)

    // 7. Record evidence for future recommendation (note: offline mock test, NOT a model ranking)
    const rec = arenaEvidence.evaluateCandidates([
      { taskType: 'test_repair', modelId: 'mock-claude', modelName: 'Mock Anthropic', sampleSize: 3, passedCount: 3, failedCount: 0, adopted: true, latencyMs: 420 },
    ], { taskType: 'test_repair', minSamples: 3 })
    expect(rec.outcome).toBe('winner')
    expect(rec.winner?.priceKnown).toBe(false)
    expect(rec.winner?.displayCost).toBe('unknown')
  })
})
