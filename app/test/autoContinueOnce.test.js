import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)

function makeFakeDb({ autoContinueOnce = true, queueOn = false, initialRows = [], sessions = null } = {}) {
  let seq = 100
  const rows = new Map(initialRows.map((r) => [r.id, { ...r }]))
  const settings = {
    'feature_flag.task.autoContinueOnce': autoContinueOnce ? '1' : '0',
    'feature_flag.scheduler.queue': queueOn ? '1' : '0',
  }
  const db = {
    rows,
    getSetting: (k) => (k in settings ? settings[k] : null),
    setSetting: (k, v) => { settings[k] = String(v) },
    getSession: sessions
      ? (id) => sessions.get(Number(id)) ?? null
      : undefined,
    listAgentTasks: () => [...rows.values()],
    getAgentTask: (id) => rows.get(Number(id)) || null,
    createSession: () => ({ lastInsertRowid: ++seq }),
    addMessage: () => ({ lastInsertRowid: ++seq }),
    updateMessage: () => {},
    getModel: () => ({ id: 1, provider_id: 1, model_name: 'test' }),
    getProvider: () => ({ id: 1, api_url: 'http://localhost', api_format: 'openai' }),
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
    prepare: (sql) => {
      if (/SELECT \* FROM agent_task WHERE status IN/i.test(sql)) {
        return {
          all: () => [...rows.values()].filter((r) =>
            ['pending', 'queued', 'running', 'plan', 'paused'].includes(r.status)
          ),
        }
      }
      if (/UPDATE agent_task SET status = 'cancelled'/i.test(sql)) {
        return {
          run: (sid, parentSid) => {
            let changes = 0
            for (const r of rows.values()) {
              const owns = Number(r.session_id) === Number(sid) || Number(r.parent_session_id) === Number(parentSid)
              const active = ['pending', 'queued', 'running', 'paused'].includes(r.status)
              if (owns && (Number(r.continuation_count) || 0) > 0 && active) {
                r.status = 'cancelled'
                r.error = 'cancelled_by_user_input'
                changes++
              }
            }
            return { changes }
          },
        }
      }
      return { all: () => [], get: () => null, run: () => ({ changes: 0 }) }
    },
  }
  return db
}

describe('task.autoContinueOnce (PR-B / Lody interrupted-turn-continuation)', () => {
  beforeEach(() => {
    delete require.cache[require.resolve('../electron/llm/backgroundTasks')]
  })

  it('retires crashed running task without replay and enqueues one continuation with context and fresh createdAt', () => {
    const bt = require('../electron/llm/backgroundTasks')
    const oldCreatedAt = '2020-01-01T00:00:00.000Z'
    const db = makeFakeDb({
      autoContinueOnce: true,
      queueOn: true,
      initialRows: [{
        id: 1, session_id: 7, parent_session_id: 7, title: 'Refactor auth', content: 'edit auth files',
        status: 'running', priority: 2, attempts: 1, max_retry: 2, kind: 'task',
        continuation_of: null, continuation_count: 0, created_at: oldCreatedAt,
      }],
    })
    const dispatched = []
    bt.initBackgroundTasks({
      getWebContents: () => null,
      db,
      runToolLoop: async ({ messages }) => {
        dispatched.push(messages)
        return 'ok'
      },
    })
    bt.restorePendingTasks(db)

    expect(db.rows.get(1).status).toBe('cancelled')
    expect(db.rows.get(1).error).toBe('interrupted_by_restart')

    const all = [...db.rows.values()]
    expect(all).toHaveLength(2)
    const cont = all.find((r) => r.id !== 1)
    expect(cont.content).toContain('edit auth files')
    expect(cont.continuation_of).toBe(1)
    expect(cont.continuation_count).toBe(1)

    const listed = bt.listTasks(db).find((t) => t.id === cont.id)
    expect(listed).toBeDefined()
    expect(listed.db).toBeUndefined()
    expect(listed.createdAt).toBeGreaterThan(new Date(oldCreatedAt).getTime())
  })

  it('does not create a second continuation when a continuation itself is interrupted (even with flag off)', () => {
    const bt = require('../electron/llm/backgroundTasks')
    const db = makeFakeDb({
      autoContinueOnce: false,
      queueOn: true,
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

  it('cancels queued and DB-persisted continuations and emits task:cancelled on new user input', () => {
    const bt = require('../electron/llm/backgroundTasks')
    const sent = []
    const db = makeFakeDb({
      autoContinueOnce: true,
      queueOn: true,
      initialRows: [
        {
          id: 3, session_id: 42, parent_session_id: 42, title: 'Long job', content: 'do work',
          status: 'running', priority: 0, attempts: 1, max_retry: 2, kind: 'task',
          continuation_of: null, continuation_count: 0, created_at: new Date().toISOString(),
        },
        {
          id: 4, session_id: 42, parent_session_id: 42, title: 'DB-only cont', content: 'continue',
          status: 'running', priority: 0, attempts: 1, max_retry: 1, kind: 'task',
          continuation_of: 99, continuation_count: 1, created_at: new Date().toISOString(),
        },
      ],
    })
    bt.initBackgroundTasks({
      getWebContents: () => ({ isDestroyed: () => false, send: (ch, payload) => sent.push({ ch, payload }) }),
      db,
      runToolLoop: () => new Promise(() => {}),
    })
    // Seed directly into DB-only cancellation path as well as running continuation
    const count = bt.cancelPendingContinuationsForSession(42, db)
    expect(count).toBe(1)
    expect(db.rows.get(4).status).toBe('cancelled')
    expect(db.rows.get(4).error).toBe('cancelled_by_user_input')

    // Now test in-memory running continuation cancelled with event emit
    bt.restorePendingTasks(db)
    const cont = [...db.rows.values()].find((r) => r.id > 100)
    expect(cont).toBeDefined()
    bt.cancelPendingContinuationsForSession(42, db)
    expect(db.rows.get(cont.id).status).toBe('cancelled')
    expect(sent.some((e) => e.ch === 'task:cancelled' && e.payload.taskId === cont.id)).toBe(true)
  })

  it('dispatches continuation directly in legacy (non-queue) mode', async () => {
    const bt = require('../electron/llm/backgroundTasks')
    const runToolLoop = vi.fn(async () => 'resumed ok')
    const db = makeFakeDb({
      autoContinueOnce: true,
      queueOn: false,
      initialRows: [{
        id: 5, session_id: 11, parent_session_id: 11, title: 'Legacy auto-cont', content: 'finish work',
        status: 'running', priority: 0, attempts: 1, max_retry: 2, kind: 'task',
        continuation_of: null, continuation_count: 0, created_at: new Date().toISOString(),
      }],
    })
    bt.initBackgroundTasks({ getWebContents: () => null, db, runToolLoop })
    bt.restorePendingTasks(db)

    await new Promise((r) => setTimeout(r, 80))
    expect(runToolLoop).toHaveBeenCalledTimes(1)
    expect(db.rows.get(5).status).toBe('cancelled')
  })

  it('skips creating a continuation when the parent session is archived or deleted', () => {
    const bt = require('../electron/llm/backgroundTasks')
    const sessions = new Map([[88, { id: 88, archived: 1 }]])
    const db = makeFakeDb({
      autoContinueOnce: true,
      queueOn: true,
      sessions,
      initialRows: [{
        id: 6, session_id: 88, parent_session_id: 88, title: 'Archived job', content: 'work',
        status: 'running', priority: 0, attempts: 1, max_retry: 2, kind: 'task',
        continuation_of: null, continuation_count: 0, created_at: new Date().toISOString(),
      }],
    })
    bt.restorePendingTasks(db)

    expect(db.rows.get(6).status).toBe('cancelled')
    expect(db.rows.get(6).error).toBe('interrupted_by_restart')
    expect([...db.rows.values()]).toHaveLength(1)
  })

  it('preserves legacy requeue behavior when task.autoContinueOnce is disabled for non-continuation tasks', () => {
    const bt = require('../electron/llm/backgroundTasks')
    const db = makeFakeDb({
      autoContinueOnce: false,
      queueOn: false,
      initialRows: [{
        id: 7, session_id: 9, title: 'Legacy task', content: 'work',
        status: 'running', priority: 0, attempts: 1, max_retry: 2, kind: 'task',
        continuation_of: null, continuation_count: 0, created_at: new Date().toISOString(),
      }],
    })
    bt.restorePendingTasks(db)

    expect(db.rows.get(7).status).toBe('queued')
    expect([...db.rows.values()]).toHaveLength(1)
  })
})
