import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)

describe('roadmap 5-step verification', () => {
  it('Step 1: patchEngine supports OMP-style LINE:HASH disambiguation and returns nearby live anchors on stale mismatch', () => {
    const {
      computeLineHash,
      formatWithLineHashlines,
      parseHashlineBlocks,
      applyHashlinePatch,
      applyAnyPatch,
    } = require('../electron/tools/patchEngine')

    const src = ['const a = 1', 'const dup = 0', 'const b = 2', 'const dup = 0', 'const c = 3'].join('\n')
    const tagged = formatWithLineHashlines(src)
    expect(tagged).toContain(`2:${computeLineHash('const dup = 0')}|const dup = 0`)

    // Disambiguate identical lines using line hint 4:HASH
    const dupHash = computeLineHash('const dup = 0')
    const patch = `@@ 4:${dupHash}..4:${dupHash} @@\nconst dup = 42`
    const blocks = parseHashlineBlocks(patch)
    expect(blocks).toHaveLength(1)
    expect(blocks[0].startLine).toBe(4)
    const res = applyAnyPatch(src, patch)
    expect(res.format).toBe('hashline')
    expect(res.applied).toBe(1)
    expect(res.content.split('\n')).toEqual(['const a = 1', 'const dup = 0', 'const b = 2', 'const dup = 42', 'const c = 3'])

    // Stale anchor returns surrounding live LINE:HASH anchors
    const stale = applyHashlinePatch(src, [{ startHash: 'dead', endHash: 'dead', startLine: 3, endLine: 3, replace: 'x' }])
    expect(stale.applied).toBe(0)
    expect(stale.conflicts[0]).toContain('Nearby live anchors:')
    expect(stale.conflicts[0]).toContain(`3:${computeLineHash('const b = 2')}|const b = 2`)
  })

  it('Step 2: subagentSupervisor records persistent SQLite kill tombstones and resolves history:///agent:// URIs with isolation', () => {
    const Database = require('better-sqlite3')
    const db = new Database(':memory:')
    const supervisor = require('../electron/llm/subagentSupervisor')

    expect(supervisor.isKilledTombstone(db, 'sub-tomb-1')).toBe(false)
    expect(supervisor.recordKillTombstone(db, 'sub-tomb-1', 'root-a')).toBe(true)
    expect(supervisor.isKilledTombstone(db, 'sub-tomb-1')).toBe(true)

    supervisor.activeSubagents.set('sub-uri-1', {
      subagentId: 'sub-uri-1',
      parentSessionId: 'root-a',
      rootSessionId: 'root-a',
      childSessionId: 'child-uri-1',
      status: 'completed',
      db,
      abortController: new AbortController(),
      completedMessages: [{ role: 'assistant', content: 'Final verified answer.' }],
      liveBuffer: { appendToolEvent() {}, snapshot() { return { text: 'streamed', tools: [{ name: 'read_file' }] } } },
    })

    expect(supervisor.resolveSubagentUri('agent://sub-uri-1', { callerSessionId: 'root-b', db }).error).toBe('access_denied')
    const agentRes = supervisor.resolveSubagentUri('agent://sub-uri-1', { callerSessionId: 'root-a', db })
    expect(agentRes.ok).toBe(true)
    expect(agentRes.output).toBe('Final verified answer.')

    const histRes = supervisor.resolveSubagentUri('history://sub-uri-1', { callerSessionId: 'root-a', db })
    expect(histRes.ok).toBe(true)
    expect(histRes.messages).toHaveLength(1)
    expect(histRes.recentTools).toHaveLength(1)

    supervisor.activeSubagents.delete('sub-uri-1')
    db.close()
  })

  it('Step 3: skillDraftLifecycle.listLatestDrafts and skill_patterns isolation between skillSelfCreate and replay', () => {
    const Database = require('better-sqlite3')
    const db = new Database(':memory:')
    db.exec(`
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE skill_patterns (signature TEXT PRIMARY KEY, tools TEXT, params_json TEXT, count INTEGER DEFAULT 1, last_seen TEXT);
    `)
    db.allRows = (sql, params = []) => db.prepare(sql).all(...params)
    db.run = (sql, params = []) => db.prepare(sql).run(...params)
    db.getSetting = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? null

    // Seed mixed skill_patterns rows
    db.run('INSERT INTO skill_patterns VALUES (?, ?, ?, ?, ?)', ['read_file→edit_file', '["read_file","edit_file"]', '[{"templates":[]}]', 4, new Date().toISOString()])
    db.run('INSERT INTO skill_patterns VALUES (?, ?, ?, ?, ?)', ['fix auth login bug', '["grep_search"]', '{"sessionId":1,"recordedAt":"2027-01-01"}', 2, new Date().toISOString()])

    db.run('INSERT INTO settings VALUES (?, ?)', ['feature_flag.memory.experienceReplay', '1'])

    const replay = require('../electron/llm/replay')
    const hits = replay.findPatterns(db, 'auth login bug', { limit: 5 })
    expect(hits.some((h) => h.signature.includes('→'))).toBe(false)
    expect(hits.some((h) => h.signature === 'fix auth login bug')).toBe(true)

    const skillSelfCreate = require('../electron/llm/skillSelfCreate')
    skillSelfCreate.loadPatterns(db)
    const loaded = skillSelfCreate.getPatterns()
    expect(loaded.some((p) => p.signature === 'read_file→edit_file')).toBe(true)
    expect(loaded.some((p) => p.signature === 'fix auth login bug')).toBe(false)
    skillSelfCreate.resetPatterns()

    const lifecycle = require('../electron/llm/skillDraftLifecycle')
    lifecycle.createProjectDraft(db, { projectScope: 'proj-x', skillName: 'fmt-fix', body: 'v1 body', evidencePassed: true })
    lifecycle.createProjectDraft(db, { projectScope: 'proj-x', skillName: 'fmt-fix', body: 'v2 body', evidencePassed: true })
    const latest = lifecycle.listLatestDrafts(db, 'proj-x')
    expect(latest).toHaveLength(1)
    expect(latest[0].version).toBe(2)
    expect(latest[0].versionCount).toBe(2)

    db.close()
  })
})
