import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Module, { createRequire } from 'module'
import os from 'os'

const req = createRequire(import.meta.url)
const Database = req('better-sqlite3')

describe('providerHealth rolling latency & providerAdapter telemetry', () => {
  let providerHealth, origLoad

  beforeEach(() => {
    origLoad = Module._load
    delete req.cache[req.resolve('../electron/llm/providerHealth')]
    providerHealth = req('../electron/llm/providerHealth')
    providerHealth.reset()
  })

  afterEach(() => {
    Module._load = origLoad
    providerHealth?.reset()
  })

  it('tracks real rolling avgLatency and surfaces avgLatencyMs in snapshot', () => {
    expect(providerHealth.avgLatency('p1')).toBeNull()
    providerHealth.recordResult('p1', true)
    providerHealth.recordLatency('p1', 100)
    providerHealth.recordResult('p1', true)
    providerHealth.recordLatency('p1', 200)
    providerHealth.recordLatency('p1', -5) // ignored
    expect(providerHealth.avgLatency('p1')).toBe(150)
    const snap = providerHealth.snapshot(['p1'])[0]
    expect(snap).toMatchObject({ id: 'p1', healthy: true, avgLatencyMs: 150, samples: 2 })
  })

  it('wires providerAdapter success, latency, 429 cooldown, and ignores AbortError', async () => {
    let mode = 'ok'
    const fakeOpenai = {
      completeChat: async () => {
        if (mode === '429') {
          const e = new Error('rate limited')
          e.status = 429
          throw e
        }
        if (mode === 'abort') {
          const e = new Error('aborted')
          e.name = 'AbortError'
          throw e
        }
        await new Promise((r) => setTimeout(r, 15))
        return 'ok'
      },
    }
    Module._load = function (request, parent, isMain) {
      if (request === './openaiAdapter') return fakeOpenai
      return origLoad.call(this, request, parent, isMain)
    }
    delete req.cache[req.resolve('../electron/llm/providerAdapter')]
    const adapter = req('../electron/llm/providerAdapter')

    await adapter.completeChat({ provider: { id: 'p-live', api_format: 'openai' }, model: { model_name: 'm' }, messages: [] })
    expect(providerHealth.successRate('p-live')).toBe(1)
    expect(providerHealth.avgLatency('p-live')).toBeGreaterThanOrEqual(10)

    mode = 'abort'
    await expect(adapter.completeChat({ provider: { id: 'p-live', api_format: 'openai' }, model: { model_name: 'm' }, messages: [] })).rejects.toThrow()
    expect(providerHealth.successRate('p-live')).toBe(1) // abort does not penalize

    mode = '429'
    await expect(adapter.completeChat({ provider: { id: 'p-live', api_format: 'openai' }, model: { model_name: 'm' }, messages: [] })).rejects.toThrow()
    expect(providerHealth.isCoolingDown('p-live')).toBe(true)
    expect(providerHealth.isHealthy('p-live')).toBe(false)
    expect(providerHealth.lastError('p-live')).toContain('rate limited')
  })
})

describe('fileOwnership leases & subagent 3-state waiting/settled', () => {
  let fileOwnership, sup, db, origLoad

  beforeEach(() => {
    origLoad = Module._load
    Module._load = function (request, parent, isMain) {
      if (request === 'electron') return { app: { getPath: () => os.tmpdir() }, BrowserWindow: { getAllWindows: () => [] } }
      return origLoad.call(this, request, parent, isMain)
    }
    delete req.cache[req.resolve('../electron/llm/fileOwnership')]
    delete req.cache[req.resolve('../electron/llm/subagentSupervisor')]
    delete req.cache[req.resolve('../electron/llm/subagentMailbox')]
    fileOwnership = req('../electron/llm/fileOwnership')
    sup = req('../electron/llm/subagentSupervisor')
    db = new Database(':memory:')
    db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)')
    db.setSetting = (k, v) => db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(String(k), String(v))
    db.getSetting = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(String(k))?.value ?? null
    db.setSetting('feature_flag.agent.subagentMailbox', '1')
  })

  afterEach(() => {
    Module._load = origLoad
    fileOwnership.clearRootLeases('r1')
    sup.activeSubagents.delete('mgr')
    sup.activeSubagents.delete('leaf')
    try { db?.close() } catch {}
  })

  it('prevents overlapping concurrent leases atomically and releases cleanly', () => {
    const c1 = fileOwnership.claimLeases({ rootSessionId: 'r1', holderId: 'a1', paths: ['src/auth/'], workspaceRoot: '/ws' })
    expect(c1.ok).toBe(true)

    const c2 = fileOwnership.claimLeases({ rootSessionId: 'r1', holderId: 'a2', paths: ['src/other.ts', 'src/auth/login.ts'], workspaceRoot: '/ws' })
    expect(c2.ok).toBe(false)
    expect(c2.error).toBe('lease_conflict')
    // Atomic: src/other.ts was NOT claimed either
    expect(fileOwnership.checkWriteLease({ rootSessionId: 'r1', holderId: 'a3', targetPath: 'src/other.ts', workspaceRoot: '/ws' }).allowed).toBe(true)

    // Conflicting write blocked for a2, allowed for a1
    expect(fileOwnership.checkWriteLease({ rootSessionId: 'r1', holderId: 'a2', targetPath: '/ws/src/auth/token.ts', workspaceRoot: '/ws' }).allowed).toBe(false)
    expect(fileOwnership.checkWriteLease({ rootSessionId: 'r1', holderId: 'a1', targetPath: '/ws/src/auth/token.ts', workspaceRoot: '/ws' }).allowed).toBe(true)

    fileOwnership.releaseAgentLeases({ rootSessionId: 'r1', holderId: 'a1' })
    expect(fileOwnership.checkWriteLease({ rootSessionId: 'r1', holderId: 'a2', targetPath: 'src/auth/token.ts', workspaceRoot: '/ws' }).allowed).toBe(true)
  })

  it('transitions waiting manager -> settled when last child completes and notifies root mailbox', () => {
    const mailbox = req('../electron/llm/subagentMailbox')
    fileOwnership.claimLeases({ rootSessionId: 'r1', holderId: 'leaf', paths: ['src/a.ts'] })

    const mgr = { subagentId: 'mgr', rootSessionId: 'r1', parentSubagentId: null, role: 'build', status: 'waiting', childSubagentIds: ['leaf'], db, finalOutput: 'mgr summary' }
    const leaf = { subagentId: 'leaf', rootSessionId: 'r1', parentSubagentId: 'mgr', role: 'review', status: 'running', childSubagentIds: [], db, finalOutput: 'leaf ok' }
    sup.activeSubagents.set('mgr', mgr)
    sup.activeSubagents.set('leaf', leaf)

    expect(sup.computeSettlementState(mgr)).toBe('waiting')
    expect(sup.computeSettlementState(leaf)).toBe('running')

    leaf.status = 'completed'
    sup.notifyParentOnChildSettlement(leaf)

    expect(mgr.status).toBe('completed')
    expect(sup.computeSettlementState(mgr)).toBe('settled')
    // Lease held by leaf was auto-released on settlement
    expect(fileOwnership.listLeases('r1')).toHaveLength(0)
    // Root received low-priority no_reply done notice from mgr
    const rootEnvs = mailbox.listUnreadEnvelopes(db, { rootSessionId: 'r1', toAgentId: 'root' })
    expect(rootEnvs).toHaveLength(1)
    expect(rootEnvs[0]).toMatchObject({ fromAgentId: 'mgr', kind: 'done', noReply: true })
  })
})
