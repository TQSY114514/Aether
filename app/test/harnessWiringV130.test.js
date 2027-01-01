import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'
import { execFileSync } from 'child_process'
import path from 'path'

const require = createRequire(import.meta.url)

function makeFlagDb(flags = {}) {
  const settings = {}
  for (const [k, v] of Object.entries(flags)) {
    settings[`feature_flag.${k}`] = v ? '1' : '0'
  }
  return {
    settings,
    getSetting: (k) => (k in settings ? settings[k] : null),
    setSetting: (k, v) => { settings[k] = String(v) },
  }
}

describe('PR #206 end-to-end harness wiring', () => {
  it('gates consult_oracle across all 4 surfaces and registers TOOL_AXIS', async () => {
    const registry = require('../electron/tools/registry')
    const mcpManager = require('../electron/mcp/manager')
    const { TOOL_AXIS, AXES } = require('../electron/llm/capabilityPolicy')

    expect(TOOL_AXIS.consult_oracle).toBe(AXES.NETWORK)

    const offDb = makeFlagDb({ 'agent.oracleAndBlindReview': false })
    const onDb = makeFlagDb({ 'agent.oracleAndBlindReview': true })

    expect(registry.toolsPayload('act', { db: offDb }).some((t) => t.function.name === 'consult_oracle')).toBe(false)
    expect(registry.toolsPayload('act', { db: onDb }).some((t) => t.function.name === 'consult_oracle')).toBe(true)

    expect(mcpManager.getMergedToolsPayload('act', { db: offDb }).some((t) => t.function.name === 'consult_oracle')).toBe(false)
    expect(mcpManager.getMergedToolsPayload('act', { db: onDb }).some((t) => t.function.name === 'consult_oracle')).toBe(true)

    const callExt = registry.getTool('call_extended_tool')
    const blocked = await callExt.run({ tool_name: 'consult_oracle', arguments: { question: 'hi' } }, { db: offDb })
    expect(String(blocked)).toContain('BLOCKED')

    const oracleTool = registry.getTool('consult_oracle')
    const directRes = JSON.parse(await oracleTool.run({ question: 'hi' }, { db: offDb }))
    expect(directRes.ok).toBe(false)
    expect(directRes.error).toContain('disabled')
  })

  it('falls through to alternate enabled model when pinnedModel was removed', () => {
    const { resolveSecondOpinionModel } = require('../electron/llm/modelFamily')
    const db = {
      getSetting: () => null,
      getModelScores: () => [
        { provider_id: 1, model_id: 'm1', model_name: 'claude-opus-4', elo: 1250 },
        { provider_id: 2, model_id: 'm3', model_name: 'gpt-5', elo: 1210 },
      ],
    }
    const picked = resolveSecondOpinionModel({
      db,
      currentProviderId: 1,
      currentModelId: 'm1',
      currentModelName: 'claude-opus-4',
      pinnedModel: 'deleted-model-id',
    })
    expect(picked).not.toBeNull()
    expect(picked.modelId).toBe('m3')
    expect(picked.providerId).toBe(2)
  })

  it('gates runEvolutionLoop on arena.evolutionLoop and requires confirmation', async () => {
    const { runEvolutionLoop } = require('../electron/llm/objectiveArena')
    const offDb = makeFlagDb({ 'arena.evolutionLoop': false })
    const disabled = await runEvolutionLoop({ db: offDb, workspaceDir: process.cwd(), goal: 'test', confirmed: true })
    expect(disabled.ok).toBe(false)
    expect(disabled.disabled).toBe(true)

    const onDb = makeFlagDb({ 'arena.evolutionLoop': true })
    const unconfirmed = await runEvolutionLoop({ db: onDb, workspaceDir: process.cwd(), goal: 'test', confirmed: false })
    expect(unconfirmed.ok).toBe(false)
    expect(unconfirmed.error).toBe('confirmation_required')
  })

  it('persists and rolls back Dream consolidation snapshots in SQLite settings', () => {
    const autoMemory = require('../electron/llm/autoMemory')
    const settings = {
      'memory.dream_history': JSON.stringify([
        {
          id: 'dream_newer',
          timestamp: '2027-01-02T00:00:00.000Z',
          workspace: 'ws-a',
          digestId: 99,
          createdDigest: false,
          prevDigestContent: 'digest v1',
          count: 1,
          rolledBack: false,
          candidates: [{ content: 'newer fact', type: 'fact', origin: 'auto', workspace: 'ws-a', confidence: 0.9, accessCount: 2 }],
        },
        {
          id: 'dream_older',
          timestamp: '2027-01-01T00:00:00.000Z',
          workspace: 'ws-a',
          digestId: 99,
          createdDigest: true,
          prevDigestContent: null,
          count: 1,
          rolledBack: false,
          candidates: [{ content: 'old fact', type: 'fact', origin: 'auto', workspace: 'ws-a', confidence: 0.8, accessCount: 1 }],
        },
      ]),
    }
    const inserted = []
    const deleted = []
    const updated = []
    const db = {
      getSetting: (k) => settings[k] ?? null,
      setSetting: (k, v) => { settings[k] = String(v) },
      transaction: (fn) => () => fn(),
      prepare: (sql) => ({
        run: (...args) => {
          if (sql.startsWith('INSERT INTO memory ')) { inserted.push(args); return { changes: 1, lastInsertRowid: 100 + inserted.length } }
          if (sql.startsWith('INSERT INTO memories_fts')) return { changes: 1 }
          if (sql.startsWith('UPDATE')) { updated.push({ sql, args }); return { changes: 1 } }
          if (sql.startsWith('DELETE')) { deleted.push({ sql, args }); return { changes: 1 } }
          return { changes: 1 }
        },
      }),
    }
    expect(autoMemory.listDreamHistory(db)).toHaveLength(2)
    expect(autoMemory.rollbackDreamRun(db, 'dream_older').error).toBe('newer_dream_run_exists')

    const rbNew = autoMemory.rollbackDreamRun(db, 'dream_newer')
    expect(rbNew.ok).toBe(true)
    expect(rbNew.restored).toBe(1)
    expect(updated.some((u) => u.sql.includes('UPDATE memory SET content') && u.args[0] === 'digest v1')).toBe(true)

    const rbOld = autoMemory.rollbackDreamRun(db, 'dream_older')
    expect(rbOld.ok).toBe(true)
    expect(deleted.some((d) => d.sql.includes('DELETE FROM memories_fts WHERE memory_id'))).toBe(true)
    expect(autoMemory.rollbackDreamRun(db, 'dream_older').error).toBe('already_rolled_back')
  })

  it('registers review:dismiss-finding handler backed by reviewer.dismissFinding', async () => {
    const { registerReviewHandlers } = require('../electron/ipc/review.handler')
    const handlers = new Map()
    const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) }
    const db = makeFlagDb({ 'agent.oracleAndBlindReview': true })
    registerReviewHandlers(ipcMain, db)

    expect(handlers.has('review:dismiss-finding')).toBe(true)
    const bad = await handlers.get('review:dismiss-finding')({}, {})
    expect(bad.ok).toBe(false)
    const ok = await handlers.get('review:dismiss-finding')({}, { fingerprint: 'fp_123', reason: 'noise' })
    expect(ok.ok).toBe(true)
  })

  it('supports aether rules check CLI subcommand with JSON output and preserves command flags', () => {
    const cliPath = path.resolve(__dirname, '../cli.js')
    const out = execFileSync(process.execPath, [cliPath, 'rules', 'check', 'rm -rf build', '--mode', 'plan', '--json'], {
      encoding: 'utf8',
    })
    const parsed = JSON.parse(out)
    expect(parsed.decision).toBe('block')
  })
})
