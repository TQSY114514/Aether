import { describe, expect, it } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)

describe('audit live bugs regression (PR #198b)', () => {
  it('replay.recordPattern increments count without returning NaN and avoids CURRENT_TIMESTAMP', () => {
    const replay = require('../electron/llm/replay')
    const sqlLog = []
    let stored = null
    const db = {
      getSetting: (k) => (k === 'feature_flag.memory.experienceReplay' ? '1' : null),
      allRows: (sql, params) => {
        sqlLog.push({ sql, params })
        if (!stored) return []
        return sql.includes('SELECT signature, count') ? [{ signature: stored.signature, count: stored.count }] : [{ signature: stored.signature }]
      },
      run: (sql, params) => {
        sqlLog.push({ sql, params })
        if (sql.startsWith('INSERT')) {
          stored = { signature: params[0], count: 1 }
        } else if (sql.startsWith('UPDATE')) {
          stored = { signature: params[3], count: (stored?.count || 0) + 1 }
        }
      },
    }

    const first = replay.recordPattern({ db, signature: 'fix failing tests', tools: ['run_command'] })
    expect(first.count).toBe(1)

    const second = replay.recordPattern({ db, signature: 'fix failing tests', tools: ['run_command'] })
    expect(second.count).toBe(2)
    expect(Number.isNaN(second.count)).toBe(false)
    expect(sqlLog.some((q) => q.sql.includes('SELECT signature, count'))).toBe(true)
    expect(sqlLog.every((q) => !q.sql.includes('CURRENT_TIMESTAMP'))).toBe(true)
  })

  it('orchestrator preserves task labels across topological batch reordering and forwards db/parentSessionId on fallback', async () => {
    const orchestrator = require('../electron/llm/orchestrator')
    const mockDb = { getSetting: () => '1' }
    let fallbackOpts = null
    const fallbackRes = await orchestrator.orchestrate({
      db: mockDb,
      request: 'complex multi-step task',
      provider: {},
      model: {},
      parentSessionId: 'parent-1',
      isPlanRequested: true,
      generatePlan: async () => ({ description: 'Empty', tasks: [] }),
      runParallel: async (_prompts, opts) => {
        fallbackOpts = opts
        return [{ success: true, output: 'ok' }]
      },
    })
    expect(fallbackRes.ok).toBe(true)
    expect(fallbackOpts.db).toBe(mockDb)
    expect(fallbackOpts.parentSessionId).toBe('parent-1')

    const plan = {
      description: 'Order test',
      tasks: [
        { id: 'A', description: 'Task A depends on B', dependsOn: ['B'] },
        { id: 'B', description: 'Task B runs first', dependsOn: [] },
      ],
    }
    const orderedRes = await orchestrator.orchestrate({
      db: { getSetting: () => '1' },
      request: 'do B then A',
      provider: {},
      model: {},
      parentSessionId: 'parent-2',
      isPlanRequested: true,
      generatePlan: async () => plan,
      runParallel: async (prompts) => prompts.map((p) => ({ success: true, output: `done:${p}` })),
    })
    expect(orderedRes.ok).toBe(true)
    const idxB = orderedRes.summary.indexOf('[B] Task B runs first')
    const idxA = orderedRes.summary.indexOf('[A] Task A depends on B')
    expect(idxB).toBeGreaterThan(-1)
    expect(idxA).toBeGreaterThan(idxB)
    expect(orderedRes.summary).toMatch(/\[B\] Task B runs first\ndone:Task: Task B runs first/)
    expect(orderedRes.summary).toMatch(/\[A\] Task A depends on B\ndone:Task: Task A depends on B/)
  })

  it('tools/registry exposes review_code and debug_loop referencing valid llm modules', () => {
    const fs = require('fs')
    const path = require('path')
    const src = fs.readFileSync(path.join(__dirname, '../electron/tools/registry.js'), 'utf8')
    expect(src).toContain("require('../llm/reviewer')")
    expect(src).not.toContain("require('./reviewer')")
    expect(src).toContain("require('../llm/debugAgent')")
    expect(src).not.toContain("require('./debugAgent')")
    expect(src).toContain('isInsideWorkspace(realPath')
    expect(src).toContain('maxCycles: maxC')
  })

  it('visualVerifier imports getWorkspaceRoot from sandbox and applyMiddleware from toolResultMiddleware', () => {
    const fs = require('fs')
    const path = require('path')
    const src = fs.readFileSync(path.join(__dirname, '../electron/llm/visualVerifier.js'), 'utf8')
    expect(src).toContain("require('../tools/sandbox')")
    expect(src).toContain('applyMiddleware')
    expect(src).not.toContain('processToolResult')
  })
})
