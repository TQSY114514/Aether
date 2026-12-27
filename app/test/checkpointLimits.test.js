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
})
