import { describe, expect, it } from 'vitest'
import { createRequire } from 'module'
import fs from 'fs'
import os from 'os'
import path from 'path'

const require = createRequire(import.meta.url)
const {
  isLikelyBinary,
  pruneDirSnapshots,
  MAX_SNAPSHOT_FILE_BYTES,
} = require('../electron/llm/checkpoints')

describe('checkpoint snapshot limits & GC', () => {
  it('detects binary buffers via null-byte probe and passes clean UTF-8 text', () => {
    expect(isLikelyBinary(Buffer.from('const x = 1\n'))).toBe(false)
    expect(isLikelyBinary(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]))).toBe(true)
    expect(isLikelyBinary(Buffer.alloc(0))).toBe(false)
  })

  it('caps per-file snapshot backups at 2 MB', () => {
    expect(MAX_SNAPSHOT_FILE_BYTES).toBe(2 * 1024 * 1024)
  })

  it('prunes oldest snapshot turn directories when turn count exceeds maxTurns while preserving protected turn', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-snap-gc-'))
    try {
      const baseMs = Date.now() - 10_000
      for (let i = 0; i < 5; i++) {
        const dir = path.join(tmp, `turn_${i}`)
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, 'a.txt'), 'hello', 'utf-8')
        const t = new Date(baseMs + i * 1000)
        fs.utimesSync(dir, t, t)
      }
      const res = pruneDirSnapshots(tmp, { maxTurns: 2, maxTotalBytes: 1024 * 1024, protectTurnId: 'turn_0' })
      expect(res.removed).toBe(3)
      const left = fs.readdirSync(tmp).sort()
      expect(left).toEqual(['turn_0', 'turn_4'])
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('prunes oldest turn directories when total size exceeds maxTotalBytes', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-snap-bytes-'))
    try {
      const baseMs = Date.now() - 10_000
      for (let i = 0; i < 3; i++) {
        const dir = path.join(tmp, `turn_${i}`)
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, 'big.txt'), 'x'.repeat(200), 'utf-8')
        const t = new Date(baseMs + i * 1000)
        fs.utimesSync(dir, t, t)
      }
      const res = pruneDirSnapshots(tmp, { maxTurns: 10, maxTotalBytes: 350, protectTurnId: 'turn_2' })
      expect(res.removed).toBe(2)
      expect(fs.readdirSync(tmp)).toEqual(['turn_2'])
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('refuses to prune symlinked snapshot directories escaping workspaceRoot', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-snap-ws-'))
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-snap-out-'))
    try {
      fs.mkdirSync(path.join(outside, 'victim_turn'), { recursive: true })
      fs.writeFileSync(path.join(outside, 'victim_turn', 'keep.txt'), 'safe', 'utf-8')
      const aetherDir = path.join(ws, '.aether')
      fs.mkdirSync(aetherDir, { recursive: true })
      const linkPath = path.join(aetherDir, 'snapshots')
      fs.symlinkSync(outside, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
      const res = pruneDirSnapshots(linkPath, { workspaceRoot: ws, maxTurns: 0, maxTotalBytes: 0 })
      expect(res.removed).toBe(0)
      expect(fs.existsSync(path.join(outside, 'victim_turn', 'keep.txt'))).toBe(true)
    } finally {
      fs.rmSync(ws, { recursive: true, force: true })
      fs.rmSync(outside, { recursive: true, force: true })
    }
  })

  it('propagates restored and failed entries on mixed skipped+created rollback and preWrite fallback', () => {
    const checkpoints = require('../electron/llm/checkpoints')
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-snap-mixed-'))
    const createdPath = path.join(tmp, 'new.txt')
    const skippedPath = path.join(tmp, 'big.bin')
    const markedRolledBack = []
    try {
      fs.writeFileSync(createdPath, 'created-content', 'utf-8')
      fs.writeFileSync(skippedPath, 'big-content', 'utf-8')

      // Case 1: mixed skipped + created file in snapshot.files
      checkpoints.setDb({
        getAgentCheckpoint: () => ({
          id: 1,
          session_id: 10,
          rolled_back_at: null,
          snapshot: {
            version: 2,
            files: [
              { path: createdPath, existed: false, isDirectory: false, content: null },
              { path: skippedPath, existed: true, isDirectory: false, content: null, skippedReason: 'too_large' },
            ],
            preWrite: null,
          },
        }),
        markAgentCheckpointRolledBack: (id) => markedRolledBack.push(id),
      })
      const mixedRes = checkpoints.rollbackCheckpoint(1, { force: true })
      expect(mixedRes.success).toBe(false)
      expect(mixedRes.restored).toEqual([createdPath])
      expect(mixedRes.failed).toHaveLength(1)
      expect(mixedRes.failed[0].path).toBe(skippedPath)
      expect(fs.existsSync(createdPath)).toBe(false)
      expect(markedRolledBack).toHaveLength(0)

      // Case 2: preWrite-only partial failure must NOT fall through to success: true, restored: []
      fs.writeFileSync(createdPath, 'created-again', 'utf-8')
      checkpoints.setDb({
        getAgentCheckpoint: () => ({
          id: 2,
          session_id: 10,
          rolled_back_at: null,
          snapshot: {
            version: 2,
            files: [],
            preWrite: {
              method: 'dir_incremental',
              entries: {
                [createdPath]: { path: createdPath, existed: false },
                [skippedPath]: { path: skippedPath, existed: true, skippedReason: 'too_large', content: null },
              },
            },
          },
        }),
        markAgentCheckpointRolledBack: (id) => markedRolledBack.push(id),
      })
      const preRes = checkpoints.rollbackCheckpoint(2, { force: true })
      expect(preRes.success).toBe(false)
      expect(preRes.restored).toEqual([createdPath])
      expect(preRes.failed).toHaveLength(1)
      expect(preRes.failed[0].path).toBe(skippedPath)
      expect(fs.existsSync(createdPath)).toBe(false)
      expect(markedRolledBack).toHaveLength(0)
    } finally {
      checkpoints.setDb(null)
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('refuses to delete a replacement directory occupying a created-file path during mixed rollback', () => {
    const checkpoints = require('../electron/llm/checkpoints')
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-snap-dir-'))
    const replacedPath = path.join(tmp, 'was-file-now-dir')
    const keepFile = path.join(replacedPath, 'keep.txt')
    const skippedPath = path.join(tmp, 'big.bin')
    try {
      fs.mkdirSync(replacedPath, { recursive: true })
      fs.writeFileSync(keepFile, 'do-not-delete', 'utf-8')
      fs.writeFileSync(skippedPath, 'big-content', 'utf-8')
      checkpoints.setDb({
        getAgentCheckpoint: () => ({
          id: 3,
          session_id: 10,
          rolled_back_at: null,
          snapshot: {
            version: 2,
            files: [
              { path: replacedPath, existed: false, isDirectory: false, content: null },
              { path: skippedPath, existed: true, isDirectory: false, content: null, skippedReason: 'too_large' },
            ],
            preWrite: null,
          },
        }),
        markAgentCheckpointRolledBack: () => {},
      })
      const res = checkpoints.rollbackCheckpoint(3, { force: true })
      expect(res.success).toBe(false)
      expect(res.restored).toEqual([])
      expect(res.failed.some((f) => f.path === replacedPath)).toBe(true)
      expect(fs.existsSync(keepFile)).toBe(true)
    } finally {
      checkpoints.setDb(null)
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('ignores disjoint newer skipped_only checkpoints during conflict check but still blocks overlapping ones', () => {
    const checkpoints = require('../electron/llm/checkpoints')
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-snap-conflict-'))
    const fileA = path.join(tmp, 'a.txt')
    const fileB = path.join(tmp, 'b.txt')
    let marked = 0
    try {
      fs.writeFileSync(fileA, 'after', 'utf-8')
      const makeMockDb = (newerRows) => ({
        prepare: () => ({ all: () => newerRows }),
        getAgentCheckpoint: () => ({
          id: 1,
          session_id: 10,
          affected_paths: [fileA],
          rolled_back_at: null,
          snapshot: {
            version: 2,
            files: [{ path: fileA, existed: true, isDirectory: false, content: 'before' }],
            preWrite: null,
          },
        }),
        markAgentCheckpointRolledBack: () => { marked++ },
      })

      // Disjoint skipped_only newer checkpoint should NOT block rollback
      checkpoints.setDb(makeMockDb([
        { id: 2, tool_name: 'edit_file', created_at: '2026-01-01', affected_paths: JSON.stringify([fileB]), skipped_only: 1 },
      ]))
      const disjointRes = checkpoints.rollbackCheckpoint(1)
      expect(disjointRes.success).toBe(true)
      expect(fs.readFileSync(fileA, 'utf-8')).toBe('before')
      expect(marked).toBe(1)

      // Overlapping skipped_only newer checkpoint MUST still conflict
      fs.writeFileSync(fileA, 'after-2', 'utf-8')
      checkpoints.setDb(makeMockDb([
        { id: 3, tool_name: 'edit_file', created_at: '2026-01-01', affected_paths: JSON.stringify([fileA]), skipped_only: 1 },
      ]))
      const overlapRes = checkpoints.rollbackCheckpoint(1)
      expect(overlapRes.success).toBe(false)
      expect(overlapRes.conflict).toBe(true)
      expect(overlapRes.newerIds).toEqual([3])
    } finally {
      checkpoints.setDb(null)
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})

