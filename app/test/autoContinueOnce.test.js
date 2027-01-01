import { describe, it, expect, beforeEach } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)

function makeFakeDb({ autoContinueOnce = true, initialRows = [] } = {}) {
  let seq = 100
  const rows = new Map(initialRows.map((r) => [r.id, { ...r }]))
  const settings = {
    'feature_flag.task.autoContinueOnce': autoContinueOnce ? '1' : '0',
    'feature_flag.task.queue': '0',
  }
  return {
    rows,
    getSetting: (k) => (k in settings ? settings[k] : null),
    setSetting: (k, v) => { settings[k] = String(v) },
    listAgentTasks: () => [...rows.values()],
    getAgentTask: (id) => rows.get(Number(id)) || null,
    createAgentTask: (input) => {
      const id = ++seq
      rows.set(id, {
        id,
        session_id: input.session_id ?? null,
        parent_session_id: input.parent_session_id ?? null,
        title: input.title,
        content: input.content,
        model_id: input.model_id ?? null,
        agent_mode: input.agent_mode || 'ask',
        status: input.status || 'queued',
        priority: input.priority || 0,
        attempts: 0,
        max_retry: input.max_retry ?? 1,
        kind: input.kind || 'task',
        error: null,
        result: null,
        tool_journal: null,
        continuation_of: input.continuation_of ?? null,
        continuation_count: input.continuation_count ?? 0,
        created_at: new Date().toISOString(),
      })
      return id
    },
    updateAgentTask: (id, patch) => {
      const r = rows.get(Number(id))
      if (r) Object.assign(r, patch)
    },
  }
}

describe('task.autoContinueOnce (PR-B / Lody interrupted-turn-continuation)', () => {
  beforeEach(() => {
    delete require.cache[require.resolve('../electron/llm/backgroundTasks')]
  })

  it('retires crashed running task without replay and enqueues exactly one continue task', () => {
    const bt = require('../electron/llm/backgroundTasks')
    const db = makeFakeDb({
      autoContinueOnce: true,
      initialRows: [{
        id: 1, session_id: 7, parent_session_id: 7, title: 'Refactor auth', content: 'edit files',
        status: 'running', priority: 2, attempts: 1, max_retry: 2, kind: 'task',
        continuation_of: null, continuation_count: 0, created_at: new Date().toISOString(),
      }],
    })
    bt.restorePendingTasks(db)

    expect(db.rows.get(1).status).toBe('cancelled')
    expect(db.rows.get(1).error).toBe('interrupted_by_restart')

    const all = [...db.rows.values()]
    expect(all).toHaveLength(2)
    const cont = all.find((r) => r.id !== 1)
    expect(cont.content).toBe('continue')
    expect(cont.continuation_of).toBe(1)
    expect(cont.continuation_count).toBe(1)
    expect(cont.status).toBe('queued')
  })

  it('does not create a second continuation when a continuation itself is interrupted', () => {
    const bt = require('../electron/llm/backgroundTasks')
    const db = makeFakeDb({
      autoContinueOnce: true,
      initialRows: [{
        id: 2, session_id: 7, parent_session_id: 7, title: 'Continue: Refactor auth', content: 'continue',
        status: 'running', priority: 2, attempts: 1, max_retry: 1, kind: 'task',
        continuation_of: 1, continuation_count: 1, created_at: new Date().toISOString(),
      }],
    })
    bt.restorePendingTasks(db)

    expect(db.rows.get(2).status).toBe('cancelled')
    expect(db.rows.get(2).error).toBe('interrupted_by_restart')
    expect([...db.rows.values()]).toHaveLength(1)
  })

  it('cancels queued continuations when new user input arrives in the session', () => {
    const bt = require('../electron/llm/backgroundTasks')
    const db = makeFakeDb({
      autoContinueOnce: true,
      initialRows: [{
        id: 3, session_id: 42, parent_session_id: 42, title: 'Long job', content: 'do work',
        status: 'running', priority: 0, attempts: 1, max_retry: 2, kind: 'task',
        continuation_of: null, continuation_count: 0, created_at: new Date().toISOString(),
      }],
    })
    bt.restorePendingTasks(db)
    const cont = [...db.rows.values()].find((r) => r.id !== 3)
    expect(cont.status).toBe('queued')

    const count = bt.cancelPendingContinuationsForSession(42, db)
    expect(count).toBeGreaterThanOrEqual(1)
    expect(db.rows.get(cont.id).status).toBe('cancelled')
    expect(db.rows.get(cont.id).error).toBe('cancelled_by_user_input')
  })

  it('preserves legacy requeue behavior when task.autoContinueOnce is disabled', () => {
    const bt = require('../electron/llm/backgroundTasks')
    const db = makeFakeDb({
      autoContinueOnce: false,
      initialRows: [{
        id: 4, session_id: 9, title: 'Legacy task', content: 'work',
        status: 'running', priority: 0, attempts: 1, max_retry: 2, kind: 'task',
        continuation_of: null, continuation_count: 0, created_at: new Date().toISOString(),
      }],
    })
    bt.restorePendingTasks(db)

    expect(db.rows.get(4).status).toBe('queued')
    expect([...db.rows.values()]).toHaveLength(1)
  })
})
