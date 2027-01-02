import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)

describe('PR #225 CodeRabbit + Greptile + Amazon Q review fixes', () => {
  it('arena.handler.js uses fsMod (not undefined fs) and checks c.signal.aborted on stop-evolution', () => {
    const src = fs.readFileSync(path.join(__dirname, '../electron/ipc/arena.handler.js'), 'utf8')
    expect(src).toContain('if (fsMod.existsSync(absTarget))')
    expect(src).toContain('fsMod.realpathSync(wsRoot)')
    expect(src).toContain('fsMod.realpathSync(absTarget)')
    expect(src).not.toMatch(/if \(fs\.existsSync\(absTarget\)\)/)
    expect(src).toContain('if (c.signal && c.signal.aborted)')
  })

  it('subagentSupervisor._cascadeCancelDescendants passes object args to releaseAgentLeases', () => {
    const src = fs.readFileSync(path.join(__dirname, '../electron/llm/subagentSupervisor.js'), 'utf8')
    expect(src).toMatch(/releaseAgentLeases\(\{\s*rootSessionId:/)
  })

  it('fileOwnership normalizes dot segments and releases leases via object args', () => {
    const fo = require('../electron/llm/fileOwnership')
    expect(fo.normalizeTarget('src/../file.ts')).toBe('file.ts')
    const claim = fo.claimLeases({ rootSessionId: 'root-225', holderId: 'child-1', paths: ['src/a.ts'] })
    expect(claim.ok).toBe(true)
    expect(fo.listLeases('root-225')).toHaveLength(1)
    expect(fo.releaseAgentLeases({ rootSessionId: 'root-225', holderId: 'child-1' })).toBe(1)
    expect(fo.listLeases('root-225')).toHaveLength(0)
  })

  it('subagentMailbox redacts secrets in summaries and clamps limit: 0.5 to 1', () => {
    const Database = require('better-sqlite3')
    const mailbox = require('../electron/llm/subagentMailbox')
    const db = new Database(':memory:')
    db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);`)
    db.run = (sql, params = []) => db.prepare(sql).run(...params)
    db.getSetting = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? null
    db.prepare('INSERT INTO settings VALUES (?, ?)').run('feature_flag.agent.subagentMailbox', '1')

    const lookupAgent = (id) => id === 'child-1' ? { subagentId: 'child-1', rootSessionId: 'r1', parentSubagentId: null, parentSessionId: 'r1' } : null
    const s1 = mailbox.sendMessage(db, {
      rootSessionId: 'r1',
      fromAgentId: 'child-1',
      toAgentId: 'parent',
      summary: 'leaked key sk-1234567890abcdefghijklmnop',
      body: 'msg 1',
      lookupAgent,
    })
    const s2 = mailbox.sendMessage(db, {
      rootSessionId: 'r1',
      fromAgentId: 'child-1',
      toAgentId: 'parent',
      summary: 'second message',
      body: 'msg 2',
      lookupAgent,
    })
    expect(s1.ok).toBe(true)
    expect(s2.ok).toBe(true)

    const env = mailbox.listUnreadEnvelopes(db, { rootSessionId: 'r1', toAgentId: 'root', limit: 10 })
    expect(env[0].summary).not.toContain('sk-1234567890abcdefghijklmnop')

    const read = mailbox.readInbox(db, { rootSessionId: 'r1', toAgentId: 'root', limit: 0.5 })
    expect(read.messages).toHaveLength(1)
    db.close()
  })

  it('habitLearner guards markProposed and resets proposed when colliding key changes imperative', () => {
    const src = fs.readFileSync(path.join(__dirname, '../electron/llm/habitLearner.js'), 'utf8')
    expect(src).toContain('return Number(row?.proposed) >= 1')
    expect(src).toContain('AND COALESCE(proposed, 0) = 0')
    expect(src).toContain('lower(trim(user_habit.imperative)) != lower(trim(excluded.imperative)) THEN 0')
  })

  it('taskTakeover does not flag confirmed write A as external when disk matches A or latest B', () => {
    const Database = require('better-sqlite3')
    const crypto = require('crypto')
    const tt = require('../electron/llm/taskTakeover')
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-tt-225-'))
    const file = path.join(tmp, 'f.txt')
    const contentA = 'version A'
    const contentB = 'version B'
    fs.writeFileSync(file, contentA, 'utf8')
    const hashA = crypto.createHash('sha256').update(contentA).digest('hex')
    const hashB = crypto.createHash('sha256').update(contentB).digest('hex')

    const db = new Database(':memory:')
    tt.recordWriteIntent(db, { sessionId: 1, taskId: 't1', toolCallId: 'c1', toolName: 'write_file', targetPath: 'f.txt', beforeHash: null })
    tt.confirmWriteResult(db, { sessionId: 1, taskId: 't1', toolCallId: 'c1', status: 'confirmed', afterHash: hashA })
    tt.recordWriteIntent(db, { sessionId: 1, taskId: 't1', toolCallId: 'c2', toolName: 'write_file', targetPath: 'f.txt', beforeHash: hashA })
    tt.confirmWriteResult(db, { sessionId: 1, taskId: 't1', toolCallId: 'c2', status: 'confirmed', afterHash: hashB })

    const rec = tt.reconcileWrites(db, { sessionId: 1, taskId: 't1', workspaceRoot: tmp })
    expect(rec.confirmed.some((r) => r.toolCallId === 'c1')).toBe(true)

    fs.rmSync(tmp, { recursive: true, force: true })
    db.close()
  })

  it('anthropicAdapter drops unfinished tool_use blocks at EOF instead of executing them', () => {
    const src = fs.readFileSync(path.join(__dirname, '../electron/llm/anthropicAdapter.js'), 'utf8')
    expect(src).not.toContain('for (const tb of _toolBlocks.values()) finalizeToolBlock(tb)')
    expect(src).toContain('dropping unfinished tool_use block(s) at stream EOF')
  })

  it('patchEngine does not shrink an explicit range when start is numbered and end is unnumbered', () => {
    const { computeLineHash, applyHashlinePatch } = require('../electron/tools/patchEngine')
    const dup = 'const marker = true;'
    const h = computeLineHash(dup)
    const content = [dup, 'line two', dup, 'line four'].join('\n')
    const res = applyHashlinePatch(content, [{ startLine: 1, startHash: h, endHash: h, replace: 'REPLACED' }])
    expect(res.applied).toBe(1)
    expect(res.conflicts).toEqual([])
    expect(res.content).toBe('REPLACED\nline four')
  })
})
