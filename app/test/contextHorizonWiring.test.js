import { describe, expect, it, afterEach } from 'vitest'
import { createRequire } from 'module'
import fs from 'fs'
import os from 'os'
import path from 'path'

const require = createRequire(import.meta.url)
const middleware = require('../electron/llm/toolResultMiddleware')
const IterationBudget = require('../electron/llm/iterationBudget')
const { FindingsLedger } = require('../electron/llm/findingsLedger')
const backgroundTasks = require('../electron/llm/backgroundTasks')

const tmpDirs = []
afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
  }
})

describe('context, horizon, and spill isolation wiring (PR #196)', () => {
  it('isolates spilled tool outputs per session and cleans them up cleanly', () => {
    const huge = 'X'.repeat(middleware.MAX_TOOL_RESULT_CHARS + 500)
    const outA = middleware.truncateMiddleware(huge, { sessionId: 'test_spill_A' })
    const outB = middleware.truncateMiddleware(huge, { sessionId: 'test_spill_B' })

    const matchA = outA.match(/\[Output spilled to ([^\]]+)\]/)
    const matchB = outB.match(/\[Output spilled to ([^\]]+)\]/)
    expect(matchA && matchB).toBeTruthy()
    expect(fs.existsSync(matchA[1])).toBe(true)
    expect(fs.existsSync(matchB[1])).toBe(true)
    expect(matchA[1]).toContain(path.join('aether-spills', 'test_spill_A'))
    expect(matchB[1]).toContain(path.join('aether-spills', 'test_spill_B'))

    middleware.cleanupSessionSpills('test_spill_A')
    expect(fs.existsSync(matchA[1])).toBe(false)
    expect(fs.existsSync(matchB[1])).toBe(true)
    middleware.cleanupSessionSpills('test_spill_B')
    expect(fs.existsSync(matchB[1])).toBe(false)
  })

  it('keeps 80% budget:warning silent while emitting budget:wrap_up once at 95%', () => {
    const b = new IterationBudget(100)
    const warnings = []
    const wrapUps = []
    b.on('budget:warning', (e) => warnings.push(e))
    b.on('budget:wrap_up', (e) => wrapUps.push(e))

    b.track('iteration', 80)
    expect(warnings).toHaveLength(0)
    expect(wrapUps).toHaveLength(0)

    b.track('iteration', 15) // 95 / 100
    expect(warnings).toHaveLength(0)
    expect(wrapUps).toHaveLength(1)
    expect(wrapUps[0]).toMatchObject({ dimension: 'iterations', current: 95, max: 100, remaining: 5 })

    b.track('iteration', 2) // 97 / 100 — must not emit twice
    expect(wrapUps).toHaveLength(1)

    b.reset()
    b.track('iteration', 95)
    expect(wrapUps).toHaveLength(2)
  })

  it('allows up to 30 disk-verified findings in FindingsLedger', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-ledger-'))
    tmpDirs.push(dir)
    fs.writeFileSync(path.join(dir, 'sample.js'), Array.from({ length: 40 }, (_, i) => `const v${i} = ${i}`).join('\n') + '\n')

    const ledger = new FindingsLedger({ workspaceRoot: dir })
    for (let i = 1; i <= 30; i++) {
      const res = ledger.add({ claim: `Finding #${i}`, cites: [`sample.js:${i}`] })
      expect(res.ok).toBe(true)
    }
    expect(ledger.all()).toHaveLength(30)
    const overflow = ledger.add({ claim: 'Finding #31', cites: ['sample.js:31'] })
    expect(overflow.ok).toBe(false)
  })

  it('drains and formats background task notifications scoped per session', () => {
    const sA = 'ctx_wiring_A'
    const sB = 'ctx_wiring_B'
    backgroundTasks.enqueueTaskNotification({ parentSessionId: sA, taskId: 101, status: 'completed', title: 'audit A', finalContent: 'ok A' })
    backgroundTasks.enqueueTaskNotification({ parentSessionId: sB, taskId: 202, status: 'completed', title: 'audit B', finalContent: 'ok B' })

    const batchA = backgroundTasks.dequeueCompletedBatch(sA)
    expect(batchA).toHaveLength(1)
    expect(backgroundTasks.formatNotificationBatch(batchA)).toContain('ok A')
    expect(backgroundTasks.dequeueCompletedBatch(sA)).toHaveLength(0)

    const batchB = backgroundTasks.dequeueCompletedBatch(sB)
    expect(batchB).toHaveLength(1)
    expect(backgroundTasks.formatNotificationBatch(batchB)).toContain('ok B')
  })

  it('fires 95% wrap-up at round 24 (not 23) for 25-round budgets and preserves [error:] in microcompact', () => {
    const b25 = new IterationBudget(25)
    const wrapUps = []
    b25.on('budget:wrap_up', (e) => wrapUps.push(e))
    b25.track('iteration', 23)
    expect(wrapUps).toHaveLength(0)
    b25.track('iteration', 1) // 24 / 25 = 96%
    expect(wrapUps).toHaveLength(1)

    const { maybeLocalMicrocompactMessages } = require('../electron/llm/microcompact')
    const msgs = [
      { role: 'assistant', tool_calls: [{ id: 'e1', function: { name: 'run_command', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'e1', name: 'run_command', content: '[error: build failed]\n' + 'x'.repeat(2000) },
      ...Array.from({ length: 6 }, (_, i) => ([
        { role: 'assistant', tool_calls: [{ id: `ok${i}`, function: { name: 'read_file', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: `ok${i}`, name: 'read_file', content: 'y'.repeat(1200) },
      ])).flat(),
    ]
    const mc = maybeLocalMicrocompactMessages({
      messages: msgs,
      estimatedTokenCount: 50000,
      config: { enabled: true, thresholdTokens: 1000, keepRecentToolResults: 2 },
    })
    expect(mc.decision.reason).toBe('applied')
    expect(mc.messages[1].content).toContain('[error: build failed]')
  })

  it('leaves unrelated files untouched when cleaning up a session spill directory', () => {
    const sessionDir = path.join(middleware.SPILL_ROOT_DIR, 'test_spill_safe')
    fs.mkdirSync(sessionDir, { recursive: true })
    const keepFile = path.join(sessionDir, 'keep-me.txt')
    fs.writeFileSync(keepFile, 'do not delete')
    const huge = 'Z'.repeat(middleware.MAX_TOOL_RESULT_CHARS + 100)
    const out = middleware.truncateMiddleware(huge, { sessionId: 'test_spill_safe' })
    const spilled = out.match(/\[Output spilled to ([^\]]+)\]/)?.[1]
    expect(spilled && fs.existsSync(spilled)).toBe(true)

    middleware.cleanupSessionSpills('test_spill_safe')
    expect(fs.existsSync(spilled)).toBe(false)
    expect(fs.existsSync(keepFile)).toBe(true)
    fs.rmSync(sessionDir, { recursive: true, force: true })
  })
})
