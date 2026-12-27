import { describe, it, expect, afterAll } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import migration007 from '../electron/migrations/007_message_thinking_content.js'
import migration008 from '../electron/migrations/008_message_timeline_segments.js'
import { createEmptyDatabase } from '../electron/db/schema.js'
import { buildToolLoopCallbacks } from '../electron/ipc/toolLoopCallbacks.js'

const tmpDirs = []
function makeTempDb() {
  const dir = mkdtempSync(join(tmpdir(), 'thinking-test-'))
  tmpDirs.push(dir)
  const dbPath = join(dir, 'test.db')
  const db = new Database(dbPath)
  return { db, dbPath, dir }
}

afterAll(() => {
  for (const d of tmpDirs) {
    try { rmSync(d, { recursive: true, force: true }) } catch {}
  }
})

describe('Feature 1: Thinking Content Persistence in SQLite', () => {
  it('Migration 007 adds thinking_content and thinking_duration_ms columns to message table', () => {
    const { db } = makeTempDb()
    db.exec(`
      CREATE TABLE message (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id INTEGER NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL
      )
    `)

    let cols = db.prepare('PRAGMA table_info(message)').all().map(c => c.name)
    expect(cols).not.toContain('thinking_content')
    expect(cols).not.toContain('thinking_duration_ms')

    migration007.up(db)

    cols = db.prepare('PRAGMA table_info(message)').all().map(c => c.name)
    expect(cols).toContain('thinking_content')
    expect(cols).toContain('thinking_duration_ms')

    // Test down() does not throw
    expect(() => migration007.down(db)).not.toThrow()
    db.close()
  })

  it('Fresh headless DB schema includes thinking columns in message table', () => {
    const { dir } = makeTempDb()
    const dbPath = join(dir, 'fresh.db')
    const db = createEmptyDatabase(dbPath)

    const cols = db.prepare('PRAGMA table_info(message)').all().map(c => c.name)
    expect(cols).toContain('thinking_content')
    expect(cols).toContain('thinking_duration_ms')

    const testThinking = 'Analyzing the problem deeply...\nStep 1: check parameters.'
    const testDuration = 4520

    const stmt = db.prepare(`
      INSERT INTO message (session_id, role, content, thinking_content, thinking_duration_ms)
      VALUES (?, ?, ?, ?, ?)
    `)
    const info = stmt.run(1, 'assistant', 'Final answer here', testThinking, testDuration)
    const msgId = Number(info.lastInsertRowid)

    const row = db.prepare('SELECT id, role, content, thinking_content, thinking_duration_ms FROM message WHERE id = ?').get(msgId)
    expect(row).toBeDefined()
    expect(row.thinking_content).toBe(testThinking)
    expect(row.thinking_duration_ms).toBe(testDuration)

    // Verify update
    db.prepare('UPDATE message SET thinking_content = ?, thinking_duration_ms = ? WHERE id = ?')
      .run('Updated reasoning', 5100, msgId)

    const updated = db.prepare('SELECT thinking_content, thinking_duration_ms FROM message WHERE id = ?').get(msgId)
    expect(updated.thinking_content).toBe('Updated reasoning')
    expect(updated.thinking_duration_ms).toBe(5100)
    db.close()
  })

  it('toolLoopCallbacks accumulates thinking deltas and records duration accurately', () => {
    const mockWindow = {
      isDestroyed: () => false,
      webContents: {
        send: () => {},
      },
    }

    const callbacks = buildToolLoopCallbacks({
      messageId: 42,
      sessionId: 10,
      targetWindow: mockWindow,
      onStreamChunk: () => {},
    })

    expect(typeof callbacks.getThinkingData).toBe('function')
    expect(callbacks.getThinkingData()).toEqual({
      content: '',
      durationMs: 0,
    })

    // Simulate start of thinking
    callbacks.onThinkingStart?.()

    // Simulate streaming deltas
    callbacks.onThinkingDelta?.('Thinking step 1... ')
    callbacks.onThinkingDelta?.('Step 2 completes.')

    // Simulate end of thinking
    callbacks.onThinkingEnd?.()

    const thinkingData = callbacks.getThinkingData()
    expect(thinkingData.content).toBe('Thinking step 1... Step 2 completes.')
    expect(typeof thinkingData.durationMs).toBe('number')
    expect(thinkingData.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('Migration 008 adds timeline_segments column and fresh schema includes it', () => {
    const { db, dir } = makeTempDb()
    db.exec('CREATE TABLE message (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL)')
    migration007.up(db)
    expect(db.prepare('PRAGMA table_info(message)').all().map(c => c.name)).not.toContain('timeline_segments')
    migration008.up(db)
    expect(db.prepare('PRAGMA table_info(message)').all().map(c => c.name)).toContain('timeline_segments')
    expect(() => migration008.down(db)).not.toThrow()
    db.close()

    const freshDb = createEmptyDatabase(join(dir, 'fresh-v8.db'))
    expect(freshDb.prepare('PRAGMA table_info(message)').all().map(c => c.name)).toContain('timeline_segments')
    freshDb.close()
  })

  it('toolLoopCallbacks records thinking, intermediate text, and tools in strict chronological order and compacts large results', () => {
    const events = []
    const callbacks = buildToolLoopCallbacks({
      db: {},
      send: (ch, payload) => events.push({ ch, payload }),
      getWc: () => null,
      sessionId: 10,
      msgId: 42,
    })

    callbacks.onThinkingStart({ depth: 0 })
    callbacks.onThinkingDelta('Round 0 thought', { depth: 0 })
    callbacks.onThinkingEnd({ depth: 0 })
    callbacks.onStreamDelta('Let me read a.ts', { depth: 0 })
    callbacks.onPlanStep({ step: 0, depth: 0, assistantText: 'Let me read a.ts', kind: 'act' })
    callbacks.onToolCall({ name: 'read_file', args: { path: 'a.ts' }, result: null, error: null, depth: 0 })
    callbacks.onToolCall({ name: 'read_file', args: { path: 'a.ts' }, result: 'x'.repeat(6000), error: null, depth: 0, liveOutput: 'noise' })
    callbacks.onThinkingStart({ depth: 1 })
    callbacks.onThinkingDelta('Round 1 thought', { depth: 1 })
    callbacks.onThinkingEnd({ depth: 1 })
    callbacks.onToolCall({ name: 'edit_file', args: { path: 'a.ts' }, result: 'done', error: null, depth: 1 })

    const segs = callbacks.getTimelineSegments()
    expect(segs.map(s => s.kind)).toEqual(['thinking', 'text', 'tool', 'thinking', 'tool'])
    expect(segs[0].text).toBe('Round 0 thought')
    expect(segs[1].text).toBe('Let me read a.ts')
    expect(segs[2].tool.name).toBe('read_file')
    expect(segs[2].tool.result.length).toBeLessThan(4100)
    expect(segs[2].tool.liveOutput).toBeUndefined()
    expect(segs[3].text).toBe('Round 1 thought')
    expect(segs[4].tool.name).toBe('edit_file')
    expect(segs[0].seq < segs[1].seq && segs[1].seq < segs[2].seq && segs[2].seq < segs[3].seq && segs[3].seq < segs[4].seq).toBe(true)
    expect(callbacks.getThinkingData().content).toBe('Round 0 thoughtRound 1 thought')
    expect(events.some(e => e.ch === 'chat:thinking-start' && typeof e.payload.seq === 'number')).toBe(true)
  })

  it('preserves concurrent duplicate tool calls FIFO, keeps distinct observe notes, redacts secrets, and strips inline images', () => {
    const callbacks = buildToolLoopCallbacks({
      db: {},
      send: () => {},
      getWc: () => null,
      sessionId: 11,
      msgId: 99,
    })

    // Stream text, then thinking restarts mid-round -> next text must get a later seq
    callbacks.onStreamDelta('pre-think', { depth: 0 })
    callbacks.onThinkingStart({ depth: 0 })
    callbacks.onThinkingDelta('mid thought', { depth: 0 })
    callbacks.onThinkingEnd({ depth: 0 })
    callbacks.onStreamDelta('post-think', { depth: 0 })
    callbacks.onPlanStep({ step: 0, depth: 0, assistantText: 'post-think', kind: 'act' })

    // Two concurrent pending read_file calls
    callbacks.onToolCall({ name: 'read_file', args: { path: 'first.ts', apiKey: 'sk-1234567890abcdefghijklmnop' }, result: null, error: null, depth: 0 })
    callbacks.onToolCall({ name: 'read_file', args: { path: 'second.ts' }, result: null, error: null, depth: 0 })
    callbacks.onToolCall({ name: 'read_file', args: { path: 'first.ts' }, result: [{ type: 'image', data: 'data:image/png;base64,AAAA' }, { type: 'text', text: 'token=sk-1234567890abcdefghijklmnop' }], error: null, depth: 0 })
    callbacks.onToolCall({ name: 'read_file', args: { path: 'second.ts' }, result: 'second-ok', error: null, depth: 0 })

    // Two distinct observe notes at the same step & depth
    callbacks.onPlanStep({ step: 0, depth: 0, assistantText: 'progress 1', kind: 'observe' })
    callbacks.onPlanStep({ step: 0, depth: 0, assistantText: 'progress 2', kind: 'observe' })

    const segs = callbacks.getTimelineSegments()
    const thinkSeg = segs.find(s => s.kind === 'thinking')
    const actSeg = segs.find(s => s.kind === 'text' && s.stepKind === 'act')
    expect(actSeg.seq).toBeGreaterThan(thinkSeg.seq)

    const tools = segs.filter(s => s.kind === 'tool')
    expect(tools).toHaveLength(2)
    expect(tools[0].tool.result).toContain('[image omitted]')
    expect(tools[0].tool.result).not.toContain('sk-1234567890')
    expect(tools[0].tool.result).not.toContain('base64,AAAA')
    expect(tools[1].tool.result).toBe('second-ok')

    const observes = segs.filter(s => s.kind === 'text' && s.stepKind === 'observe')
    expect(observes.map(o => o.text)).toEqual(['progress 1', 'progress 2'])

    // Large edit_file args keep short `path` intact as an object property
    callbacks.onToolCall({ name: 'edit_file', args: { path: 'src/big.ts', new_str: 'a'.repeat(5000) }, result: 'ok', error: null, depth: 1 })
    const editSeg = callbacks.getTimelineSegments().find(s => s.kind === 'tool' && s.tool.name === 'edit_file')
    expect(typeof editSeg.tool.args).toBe('object')
    expect(editSeg.tool.args.path).toBe('src/big.ts')
    expect(editSeg.tool.args.new_str.length).toBeLessThan(2100)
  })
})
