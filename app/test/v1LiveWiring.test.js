import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Module, { createRequire } from 'module'
import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'

const req = createRequire(import.meta.url)
const Database = req('better-sqlite3')

function makeTempWorkspace(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function makeSqliteDb(wsRoot, flags = {}) {
  const db = new Database(':memory:')
  db.exec(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)`)
  db.exec(`CREATE TABLE IF NOT EXISTS skill_drafts (signature TEXT PRIMARY KEY, name TEXT, drafted_at TEXT)`)
  db.exec(`CREATE TABLE IF NOT EXISTS checkpoints (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER, turn_id INTEGER, tool_call_id TEXT, file_path TEXT, before_content TEXT, after_content TEXT, created_at TEXT)`)
  db.setSetting = (k, v) => db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(String(k), String(v))
  db.getSetting = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(String(k))?.value ?? null
  db.run = (sql, params = []) => db.prepare(sql).run(...params)
  db.allRows = (sql, params = []) => db.prepare(sql).all(...params)
  db.getSession = () => ({ id: 1, cwd: wsRoot })
  db.getSessionConfig = () => ({ workspace: wsRoot })
  db.logUsage = () => {}
  db.saveDatabase = () => {}
  db.setSetting('agent_workspace_root', wsRoot)
  for (const [k, v] of Object.entries(flags)) {
    db.setSetting(`feature_flag.${k}`, v ? '1' : '0')
  }
  return db
}

function sha256(str) {
  return crypto.createHash('sha256').update(Buffer.from(str, 'utf8')).digest('hex')
}

describe('Phase 04 live wiring: runToolLoop + taskTakeover + agent IPC', () => {
  let ws, otherWs, db, origLoad

  beforeEach(() => {
    ws = makeTempWorkspace('aether-live-p04-')
    otherWs = makeTempWorkspace('aether-live-p04-other-')
    fs.writeFileSync(path.join(ws, 'note.txt'), 'before\n', 'utf8')
    db = makeSqliteDb(ws, { 'agent.manualTakeover': true })
    origLoad = Module._load
  })

  afterEach(() => {
    Module._load = origLoad
    try { db?.close() } catch {}
    try { fs.rmSync(ws, { recursive: true, force: true }) } catch {}
    try { fs.rmSync(otherWs, { recursive: true, force: true }) } catch {}
  })

  it('records confirmed hash on successful write_file and leaves failing write unknown in real runToolLoop', async () => {
    fs.mkdirSync(path.join(ws, 'subdir'), { recursive: true })
    let callCount = 0
    const fakeAdapter = {
      completeChatMessage: async () => {
        callCount += 1
        if (callCount === 1) {
          return {
            content: '',
            tool_calls: [
              { id: 'tc-ok-1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: path.join(ws, 'note.txt'), content: 'after\n' }) } },
              { id: 'tc-fail-1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: path.join(ws, 'subdir'), content: 'fails-eisdir\n' }) } },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
          }
        }
        return { content: 'Done.', tool_calls: [], usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } }
      },
      normalizeUsage: (u) => u,
    }

    Module._load = function (request, parent, isMain) {
      if (request === 'electron') return { app: { getPath: () => ws }, BrowserWindow: { getAllWindows: () => [] } }
      if (request === './providerAdapter') return fakeAdapter
      return origLoad.call(this, request, parent, isMain)
    }

    delete req.cache[req.resolve('../electron/tools/sandbox')]
    delete req.cache[req.resolve('../electron/tools/registry')]
    delete req.cache[req.resolve('../electron/llm/taskTakeover')]
    delete req.cache[req.resolve('../electron/llm/toolLoop')]
    const sandbox = req('../electron/tools/sandbox')
    sandbox.setWorkspaceRoot(ws)
    sandbox.setWorkspaceRootForSession(42, ws)
    const { runToolLoop } = req('../electron/llm/toolLoop')

    const calls = []
    const res = await runToolLoop({
      provider: { id: 1, api_url: 'http://localhost', api_key: 'k', api_format: 'openai' },
      model: { id: 1, model_name: 'mock', api_format: 'openai' },
      messages: [{ role: 'user', content: 'update note.txt' }],
      db,
      sessionId: 42,
      messageId: 1001,
      agentMode: 'act',
      cwd: ws,
      onPermission: async () => true,
      onToolCall: (e) => calls.push(e),
      maxIterations: 3,
    })

    expect(String(res)).toBe('Done.')
    expect(calls.length, `calls=${JSON.stringify(calls)} callCount=${callCount}`).toBeGreaterThan(0)
    expect(fs.readFileSync(path.join(ws, 'note.txt'), 'utf8'), `calls=${JSON.stringify(calls)}`).toBe('after\n')

    const rows = db.prepare('SELECT * FROM task_takeover_write_ledger WHERE session_id = ? AND task_id = ? ORDER BY id ASC').all(42, '1001')
    expect(rows.length).toBeGreaterThanOrEqual(1)
    const okRow = rows.find((r) => r.tool_call_id === 'tc-ok-1')
    expect(okRow).toBeTruthy()
    expect(okRow.status).toBe('confirmed')
    expect(okRow.before_hash).toBe(sha256('before\n'))
    expect(okRow.after_hash).toBe(sha256('after\n'))
    const failRow = rows.find((r) => r.tool_call_id === 'tc-fail-1')
    expect(failRow).toBeTruthy()
    expect(failRow.status).toBe('unknown')
  })

  it('enforces feature flag and workspace auth on agent:takeover:reconcile and prepare IPC', async () => {
    Module._load = function (request, parent, isMain) {
      if (request === 'electron') return { app: { getPath: () => ws }, BrowserWindow: { getAllWindows: () => [] } }
      return origLoad.call(this, request, parent, isMain)
    }
    delete req.cache[req.resolve('../electron/tools/sandbox')]
    delete req.cache[req.resolve('../electron/ipc/agent.handler')]
    const sandbox = req('../electron/tools/sandbox')
    sandbox.setWorkspaceRoot(ws)
    const handlers = new Map()
    const fakeIpc = { handle: (ch, fn) => handlers.set(ch, fn) }
    const { registerAgentHandlers } = req('../electron/ipc/agent.handler')
    registerAgentHandlers(fakeIpc, db)

    const taskTakeover = req('../electron/llm/taskTakeover')
    taskTakeover.recordWriteIntent(db, {
      sessionId: 7,
      taskId: 't-7',
      toolCallId: 'tc-7',
      toolName: 'write_file',
      targetPath: 'note.txt',
      beforeHash: sha256('before\n'),
      summary: 'write note',
    })

    // Flag off
    db.setSetting('feature_flag.agent.manualTakeover', '0')
    expect(handlers.get('agent:takeover:reconcile')({}, { sessionId: 7, taskId: 't-7', cwd: ws })).toMatchObject({ ok: false, disabled: true })
    expect(handlers.get('agent:takeover:prepare')({}, { sessionId: 7, taskId: 't-7', cwd: ws })).toMatchObject({ ok: false, disabled: true })

    // Flag on, unauthorized workspace
    db.setSetting('feature_flag.agent.manualTakeover', '1')
    expect(handlers.get('agent:takeover:reconcile')({}, { sessionId: 7, taskId: 't-7', cwd: otherWs })).toMatchObject({ ok: false, error: 'unauthorized_workspace' })

    // Flag on, authorized workspace
    const rec = handlers.get('agent:takeover:reconcile')({}, { sessionId: 7, taskId: 't-7', cwd: ws })
    expect(rec.ok).toBe(true)
    expect(rec.unknownNeedsReview).toHaveLength(1)
    expect(rec.hasBlockers).toBe(true)

    const prep = handlers.get('agent:takeover:prepare')({}, {
      sessionId: 7,
      taskId: 't-7',
      reason: 'quota',
      cwd: ws,
      sourceProvider: { id: 'p1', name: 'OpenAI', api_format: 'openai' },
      targetProvider: { id: 'p2', name: 'Anthropic', api_format: 'anthropic' },
      targetModel: { id: 'm2', model_name: 'claude-3-7', supports_tools: true },
      messages: [{ role: 'user', content: 'continue' }],
      goal: 'finish note',
      nextStep: 'verify',
    })
    expect(prep.ok, JSON.stringify(prep)).toBe(true)
    expect(prep.mode).toBe('cross_protocol')
    expect(prep.packet.requiresConsent).toBe(true)
    expect(prep.canExecuteImmediately).toBe(false)
    expect(prep.outboundSent).toBe(false)
  })
})

describe('Phase 07 live wiring: skillSelfCreate -> skillDraftLifecycle', () => {
  let ws, db, origLoad

  beforeEach(() => {
    ws = makeTempWorkspace('aether-live-p07-')
    db = makeSqliteDb(ws, { 'skills.selfEvolution': true })
    origLoad = Module._load
    Module._load = function (request, parent, isMain) {
      if (request === 'electron') return { app: { getPath: () => ws }, BrowserWindow: { getAllWindows: () => [] } }
      return origLoad.call(this, request, parent, isMain)
    }
    delete req.cache[req.resolve('../electron/tools/sandbox')]
    delete req.cache[req.resolve('../electron/llm/skillDraftLifecycle')]
    delete req.cache[req.resolve('../electron/llm/skillSelfCreate')]
  })

  afterEach(() => {
    Module._load = origLoad
    try { db?.close() } catch {}
    try { fs.rmSync(ws, { recursive: true, force: true }) } catch {}
  })

  it('scrubs secrets and stages draft in SQLite on detectAndDraft; requires userApproved on real DB promoteToLive', () => {
    const sandbox = req('../electron/tools/sandbox')
    sandbox.setWorkspaceRoot(ws)
    const ssc = req('../electron/llm/skillSelfCreate')
    const lifecycle = req('../electron/llm/skillDraftLifecycle')
    ssc.resetPatterns()

    const seq = [
      { name: 'read_file', args: { path: path.join(ws, 'src', 'a.ts'), token: 'sk-supersecretkey1234567890' } },
      { name: 'edit_file', args: { path: path.join(ws, 'src', 'a.ts') } },
    ]
    for (let i = 0; i < ssc.PATTERN_THRESHOLD; i++) ssc.recordPattern(seq)

    const drafted = ssc.detectAndDraft(db)
    expect(drafted).toHaveLength(1)
    const name = drafted[0].name
    const draftPath = path.join(ws, '.aetherai', 'skills', 'auto', name, 'SKILL.md')
    expect(fs.readFileSync(draftPath, 'utf8')).not.toContain('sk-supersecretkey1234567890')

    const row = lifecycle.getLatestRow(db, ws, name)
    expect(row).toBeTruthy()
    expect(row.status).toBe('draft')
    expect(row.body).not.toContain('sk-supersecretkey1234567890')

    const sig = ssc.getPatterns()[0].signature
    // Without explicit approval: stays draft, no live file created
    expect(ssc.promoteToLive(db, sig)).toBeNull()
    expect(fs.existsSync(path.join(ws, '.aetherai', 'skills', name, 'SKILL.md'))).toBe(false)

    // Bad experience rejected even with userApproved
    expect(ssc.promoteToLive(db, sig, { userApproved: true, hadFailure: true })).toBeNull()

    // Explicit approval: enables in SQLite & writes live scrubbed SKILL.md
    expect(ssc.promoteToLive(db, sig, { userApproved: true })).toBe(name)
    expect(lifecycle.getLatestRow(db, ws, name).status).toBe('enabled')
    const liveBody = fs.readFileSync(path.join(ws, '.aetherai', 'skills', name, 'SKILL.md'), 'utf8')
    expect(liveBody).not.toContain('sk-supersecretkey1234567890')
  })
})

describe('Phase 02 live wiring: arena:apply-patch + arena:evidence:summary', () => {
  let ws, db, origLoad

  beforeEach(() => {
    ws = makeTempWorkspace('aether-live-p02-')
    fs.writeFileSync(path.join(ws, 'app.js'), 'const a = 1;\n', 'utf8')
    db = makeSqliteDb(ws)
    origLoad = Module._load
    Module._load = function (request, parent, isMain) {
      if (request === 'electron') return { app: { getPath: () => ws }, BrowserWindow: { getAllWindows: () => [] } }
      return origLoad.call(this, request, parent, isMain)
    }
    delete req.cache[req.resolve('../electron/tools/sandbox')]
    delete req.cache[req.resolve('../electron/ipc/arena.handler')]
  })

  afterEach(() => {
    Module._load = origLoad
    try { db?.close() } catch {}
    try { fs.rmSync(ws, { recursive: true, force: true }) } catch {}
  })

  it('persists adopted, stale_patch, and conflict outcomes and aggregates via arena:evidence:summary', async () => {
    const sandbox = req('../electron/tools/sandbox')
    sandbox.setWorkspaceRoot(ws)
    const handlers = new Map()
    const fakeIpc = { handle: (ch, fn) => handlers.set(ch, fn) }
    const { registerArenaHandlers } = req('../electron/ipc/arena.handler')
    registerArenaHandlers(fakeIpc, db)

    const patch1 = 'app.js\n<<<<<<< SEARCH\nconst a = 1;\n=======\nconst a = 2;\n>>>>>>> REPLACE\n'
    const patch2 = 'app.js\n<<<<<<< SEARCH\nconst a = 2;\n=======\nconst a = 3;\n>>>>>>> REPLACE\n'
    const patch3 = 'app.js\n<<<<<<< SEARCH\nconst a = 3;\n=======\nconst a = 4;\n>>>>>>> REPLACE\n'
    const badPatch = 'app.js\n<<<<<<< SEARCH\nnonexistent line\n=======\nnope\n>>>>>>> REPLACE\n'

    // Stale hash
    const staleRes = await handlers.get('arena:apply-patch')({}, {
      content: patch1,
      cwd: ws,
      expectedHashes: { 'app.js': 'deadbeef' },
      modelId: 'm-stale',
      modelName: 'StaleModel',
      taskType: 'ts_repair',
    })
    expect(staleRes.ok).toBe(false)
    expect(staleRes.error).toBe('stale_file_hash')

    // Conflict
    const conflictRes = await handlers.get('arena:apply-patch')({}, {
      content: badPatch,
      cwd: ws,
      modelId: 'm-bad',
      modelName: 'BadModel',
      taskType: 'ts_repair',
    })
    expect(conflictRes.ok).toBe(false)

    // 1 unverified adopted apply -> no_valid_candidate (no host verifier run yet)
    expect((await handlers.get('arena:apply-patch')({}, {
      content: patch1, cwd: ws, modelId: 'm-good', modelName: 'GoodModel', taskType: 'ts_repair',
    })).ok).toBe(true)

    const s1 = handlers.get('arena:evidence:summary')({}, { taskType: 'ts_repair', minSamples: 3 })
    expect(s1.ok).toBe(true)
    expect(s1.outcome).toBe('no_valid_candidate')

    // 3 unverified adopted applies -> no_valid_candidate (patch apply alone is NOT verification)
    expect((await handlers.get('arena:apply-patch')({}, {
      content: patch2, cwd: ws, modelId: 'm-good', modelName: 'GoodModel', taskType: 'ts_repair',
    })).ok).toBe(true)
    expect((await handlers.get('arena:apply-patch')({}, {
      content: patch3, cwd: ws, modelId: 'm-good', modelName: 'GoodModel', taskType: 'ts_repair',
    })).ok).toBe(true)

    const s2 = handlers.get('arena:evidence:summary')({}, { taskType: 'ts_repair', minSamples: 3 })
    expect(s2.ok).toBe(true)
    expect(s2.outcome).toBe('no_valid_candidate')
    expect(s2.models.find((m) => m.modelId === 'm-good')?.passedCount).toBe(0)
    expect(s2.models.find((m) => m.modelId === 'm-good')?.adoptedCount).toBe(3)
    expect(s2.models.length).toBe(3)
  })
})
