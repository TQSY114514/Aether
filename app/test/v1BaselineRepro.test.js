import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import Module from 'module'
import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'
import Database from 'better-sqlite3'

const checkpointMgr = require('../electron/llm/checkpointManager')
const patchEngine = require('../electron/tools/patchEngine')
const { registerArenaHandlers } = require('../electron/ipc/arena.handler')

describe('Phase 01 — Baseline Defect Reproductions (E1, E2, E3, E5, E6)', () => {
  describe('E1: Checkpoint turn separation & deterministic latest tiebreaker', () => {
    let db
    beforeEach(() => {
      db = new Database(':memory:')
      checkpointMgr.createTable(db)
    })
    afterEach(() => db?.close())

    it('returns the LATEST row when turn_id and step_index collide', () => {
      checkpointMgr.save(db, 1, 0, 5, [{ role: 'user', content: 'turn-1-step-5' }])
      checkpointMgr.save(db, 1, 0, 5, [{ role: 'user', content: 'turn-2-step-5' }])

      const loaded = checkpointMgr.load(db, 1, 0)
      expect(loaded).not.toBeNull()
      // Without ORDER BY id DESC, SQLite returns the first matching row (turn-1-step-5)
      expect(loaded.messages[0].content).toBe('turn-2-step-5')
    })

    it('separates auto-checkpoints across different turns when messageId is provided', () => {
      checkpointMgr.save(db, 1, 101, 5, [{ role: 'user', content: 'turn-101' }])
      checkpointMgr.save(db, 1, 102, 5, [{ role: 'user', content: 'turn-102' }])

      expect(checkpointMgr.load(db, 1, 101)?.messages[0].content).toBe('turn-101')
      expect(checkpointMgr.load(db, 1, 102)?.messages[0].content).toBe('turn-102')
    })
  })

  describe('E6: Hashline patch ambiguity & CRLF preservation', () => {
    it('refuses to silently overwrite first block when start/end anchors match multiple blocks', () => {
      const fileWithDupBlocks = [
        'function first() {',
        '  const x = 1',
        '  return x',
        '}',
        '',
        'function second() {',
        '  const x = 1',
        '  return x',
        '}',
      ].join('\n')

      const sHash = patchEngine.computeLineHash('  const x = 1')
      const eHash = patchEngine.computeLineHash('  return x')
      const res = patchEngine.applyHashlinePatch(fileWithDupBlocks, [
        { startHash: sHash, endHash: eHash, replace: '  const x = 2\n  return x' },
      ])

      expect(res.applied).toBe(0)
      expect(res.conflicts.length).toBeGreaterThan(0)
      expect(res.conflicts[0]).toMatch(/ambiguous|multiple/i)
      expect(res.content).toBe(fileWithDupBlocks)
    })

    it('preserves CRLF line endings when original file uses CRLF', () => {
      const crlfContent = 'const a = 1\r\nconst b = 2\r\nconst c = 3\r\n'
      const h = patchEngine.computeLineHash('const b = 2')
      const res = patchEngine.applyHashlinePatch(crlfContent, [
        { startHash: h, endHash: h, replace: 'const b = 20' },
      ])

      expect(res.applied).toBe(1)
      expect(res.conflicts).toHaveLength(0)
      expect(res.content).toBe('const a = 1\r\nconst b = 20\r\nconst c = 3\r\n')
    })
  })

  describe('E5: arena:apply-patch authorization, dryRun preview & baseline hash check', () => {
    let tmpDir
    let handlers
    let origAuthSetting

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-arena-repro-'))
      fs.writeFileSync(path.join(tmpDir, 'target.ts'), 'export const n = 1\n', 'utf-8')
      handlers = new Map()
      origAuthSetting = null
    })

    afterEach(() => {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {}
    })

    function makeDb({ authorized = false } = {}) {
      const settings = new Map()
      if (authorized) {
        settings.set('agent_workspace_root', tmpDir)
      }
      return {
        getSession: () => ({ id: 1, cwd: tmpDir, config: '{}' }),
        getSessionConfig: () => ({ workspace: tmpDir }),
        getSetting: (k) => settings.get(k) ?? null,
        setSetting: (k, v) => settings.set(k, v),
      }
    }

    it('rejects arena:apply-patch when workspace is NOT authorized', async () => {
      const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) }
      registerArenaHandlers(ipcMain, makeDb({ authorized: false }))

      const patch = `target.ts\n<<<<<<< SEARCH\nexport const n = 1\n=======\nexport const n = 2\n>>>>>>> REPLACE`
      const res = await handlers.get('arena:apply-patch')({}, { sessionId: 1, cwd: tmpDir, content: patch })

      expect(res.ok).toBe(false)
      expect(res.error).toBe('unauthorized_workspace')
      expect(fs.readFileSync(path.join(tmpDir, 'target.ts'), 'utf-8')).toBe('export const n = 1\n')
    })

    it('rejects arena:apply-patch when baseline file hash no longer matches expectedHashes', async () => {
      const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) }
      registerArenaHandlers(ipcMain, makeDb({ authorized: true }))

      const staleHash = crypto.createHash('sha256').update('export const n = 0\n').digest('hex')
      const patch = `target.ts\n<<<<<<< SEARCH\nexport const n = 1\n=======\nexport const n = 2\n>>>>>>> REPLACE`
      const res = await handlers.get('arena:apply-patch')({}, {
        sessionId: 1,
        cwd: tmpDir,
        content: patch,
        expectedHashes: { 'target.ts': staleHash },
      })

      expect(res.ok).toBe(false)
      expect(res.error).toMatch(/hash|stale|modified/i)
      expect(fs.readFileSync(path.join(tmpDir, 'target.ts'), 'utf-8')).toBe('export const n = 1\n')
    })
  })

  describe('E2 & E3: toolLoop compact_retry bg-batch loss & skillSelfCreate pre-exec recording', () => {
    it('re-enqueues dequeued background task notifications when compact_retry throws (E2)', async () => {
      const bgTasks = require('../electron/llm/backgroundTasks')
      const sid = 99001
      bgTasks.clearSessionNotifications?.(sid)
      bgTasks.enqueueTaskNotification({
        taskId: 'bg-repro-1',
        parentSessionId: sid,
        sessionId: sid,
        status: 'done',
        title: 'background-lint',
        finalContent: 'all green',
      })

      // Load toolLoop with a mocked providerAdapter that throws a context_length error
      const origLoad = Module._load
      Module._load = function (request, parent, isMain) {
        if (request === './providerAdapter' && parent?.filename?.endsWith('toolLoop.js')) {
          return {
            completeChatMessage: async () => {
              const err = new Error('maximum context length exceeded')
              err.status = 400
              throw err
            },
            normalizeUsage: (u) => u,
          }
        }
        return origLoad.apply(this, arguments)
      }
      const toolLoopPath = require.resolve('../electron/llm/toolLoop')
      delete require.cache[toolLoopPath]
      const { runToolLoop } = require('../electron/llm/toolLoop')
      Module._load = origLoad

      let threw = false
      try {
        await runToolLoop({
          provider: { id: 1, api_format: 'openai' },
          model: { id: 1, model_name: 'mock-model', context_window: 32000 },
          messages: [{ role: 'user', content: 'hi' }],
          tools: false,
          sessionId: sid,
          maxIterations: 2,
        })
      } catch (e) {
        threw = true
      }

      expect(threw).toBe(true)
      const remaining = bgTasks.dequeueCompletedBatch(sid)
      expect(remaining.length).toBe(1)
      expect(remaining[0].taskId).toBe('bg-repro-1')
    })

    it('does NOT record failed tool call sequences in skillSelfCreate (E3)', async () => {
      const skillSelfCreate = require('../electron/llm/skillSelfCreate')
      const before = skillSelfCreate.getPatterns?.() || []
      const failSig = 'write_file→run_command'

      // Load toolLoop with a mocked provider returning 2 failing tool calls, then finishing
      let callCount = 0
      const origLoad = Module._load
      Module._load = function (request, parent, isMain) {
        if (request === './providerAdapter' && parent?.filename?.endsWith('toolLoop.js')) {
          return {
            completeChatMessage: async () => {
              callCount++
              if (callCount === 1) {
                return {
                  content: '',
                  tool_calls: [
                    { id: 'c1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'nope.txt', content: 'x' }) } },
                    { id: 'c2', type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command: 'echo fail' }) } },
                  ],
                }
              }
              return { content: 'done', tool_calls: undefined }
            },
            normalizeUsage: (u) => u,
          }
        }
        return origLoad.apply(this, arguments)
      }
      const toolLoopPath = require.resolve('../electron/llm/toolLoop')
      delete require.cache[toolLoopPath]
      const { runToolLoop } = require('../electron/llm/toolLoop')
      Module._load = origLoad

      const prevPatternCount = (skillSelfCreate.getPatterns?.() || []).find((p) => p.signature === failSig)?.count || 0
      await runToolLoop({
        provider: { id: 1, api_format: 'openai' },
        model: { id: 1, model_name: 'mock-model', context_window: 32000 },
        messages: [{ role: 'user', content: 'try failing tools' }],
        tools: true,
        sessionId: 99002,
        agentMode: 'plan', // plan mode blocks dangerous write_file / run_command!
        maxIterations: 3,
        requestPermission: async () => false, // explicitly deny
      })

      const afterPatterns = skillSelfCreate.getPatterns?.() || []
      const afterPatternCount = afterPatterns.find((p) => p.signature === failSig)?.count || 0
      expect(afterPatternCount).toBe(prevPatternCount)
    })
  })
})
