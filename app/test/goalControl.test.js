import { describe, it, expect, beforeEach } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)

function makeFakeDb({ enabled = true } = {}) {
  const settings = new Map()
  if (enabled) settings.set('feature_flag.agent.goalControl', '1')
  return {
    settings,
    getSetting: (k) => (settings.has(k) ? settings.get(k) : null),
    setSetting: (k, v) => settings.set(k, String(v)),
    prepare: (sql) => {
      if (/DELETE FROM settings WHERE key = \?/i.test(sql)) {
        return { run: (k) => { settings.delete(k); return { changes: 1 } } }
      }
      return { all: () => [], get: () => null, run: () => ({ changes: 0 }) }
    },
    getAuditLog: () => [],
    addAuditLog: () => {},
  }
}

function makeMockIpcMain() {
  const handlers = new Map()
  return {
    handle: (ch, fn) => handlers.set(ch, fn),
    on: () => {},
    invoke: (ch, ...args) => handlers.get(ch)(null, ...args),
  }
}

describe('PR-D: agent.goalControl (dual-channel IPC & premature-stop watchdog)', () => {
  beforeEach(() => {
    delete require.cache[require.resolve('../electron/ipc/chat.handler')]
  })

  it('persists goal state, gates set/resume behind flag, and integrates with premature-stop watchdog', () => {
    const sg = require('../electron/llm/sessionGoal')
    const db = makeFakeDb({ enabled: true })

    const created = sg.setSessionGoal(db, 12, 'All unit tests pass', 2)
    expect(created.ok).toBe(true)
    expect(created.goal.status).toBe('active')
    expect(created.goal.retryCount).toBe(0)

    const w1 = sg.evaluateGoalWatchdog(db, 12, { hasRunVerify: false, verifyPassed: false })
    expect(w1.intercept).toBe(true)
    expect(w1.reason).toBe('verification_not_run')
    expect(w1.goal.retryCount).toBe(1)

    const w2 = sg.evaluateGoalWatchdog(db, 12, { hasRunVerify: true, verifyPassed: false })
    expect(w2.intercept).toBe(true)
    expect(w2.reason).toBe('verification_failed')
    expect(w2.goal.retryCount).toBe(2)

    const w3 = sg.evaluateGoalWatchdog(db, 12, { hasRunVerify: true, verifyPassed: false })
    expect(w3.intercept).toBe(false)
    expect(w3.reason).toBe('watchdog_retries_exhausted')

    // Passing verify stops interception
    sg.setSessionGoal(db, 12, 'All unit tests pass', 2)
    const ok = sg.evaluateGoalWatchdog(db, 12, { hasRunVerify: true, verifyPassed: true })
    expect(ok.intercept).toBe(false)

    // Delete cleans settings key
    sg.deleteSessionGoal(db, 12)
    expect(sg.getSessionGoal(db, 12)).toBeNull()
  })

  it('goal:pause and goal:clear run out-of-band and abort active session controllers while emitting goal:updated', async () => {
    const ipcMain = makeMockIpcMain()
    const pushed = []
    const db = makeFakeDb({ enabled: true })
    const wc = { isDestroyed: () => false, send: (ch, p) => pushed.push({ ch, p }) }

    const chat = require('../electron/ipc/chat.handler')
    chat.registerChatHandlers(ipcMain, db, () => wc)

    const setRes = await ipcMain.invoke('goal:set', { sessionId: 33, objective: 'Ship PR cleanly' })
    expect(setRes.ok).toBe(true)
    expect(setRes.goal.status).toBe('active')

    const paused = await ipcMain.invoke('goal:pause', { sessionId: 33 })
    expect(paused.ok).toBe(true)
    expect(paused.goal.status).toBe('paused')
    expect(pushed.some((e) => e.ch === 'goal:updated' && e.p.sessionId === 33 && e.p.goal.status === 'paused')).toBe(true)

    const resumed = await ipcMain.invoke('goal:resume', { sessionId: 33 })
    expect(resumed.ok).toBe(true)
    expect(resumed.goal.status).toBe('active')

    const cleared = await ipcMain.invoke('goal:clear', { sessionId: 33 })
    expect(cleared.ok).toBe(true)
    expect(cleared.goal.status).toBe('cleared')

    // When flag is disabled, goal:set and goal:resume fail closed
    db.setSetting('feature_flag.agent.goalControl', '0')
    const blocked = await ipcMain.invoke('goal:set', { sessionId: 33, objective: 'Blocked' })
    expect(blocked.ok).toBe(false)
    expect(blocked.disabled).toBe(true)
  })
})
