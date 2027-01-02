import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const {
  TASK_CATEGORIES,
  normalizeCost,
  evaluateCandidates,
  verifyPatchInIsolation,
  adoptVerifiedPatch,
  sha256Hex,
} = require('../electron/llm/arenaEvidence')

describe('Phase 02 — Arena Evidence, Isolated Patch Verification & Guarded Adoption', () => {
  let wsDir

  beforeEach(() => {
    wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-p02-ws-'))
  })

  afterEach(() => {
    try { fs.rmSync(wsDir, { recursive: true, force: true }) } catch {}
  })

  describe('Cost transparency (never show unknown price as free)', () => {
    it('marks missing cost as unknown instead of $0.00', () => {
      const c = normalizeCost({})
      expect(c.priceKnown).toBe(false)
      expect(c.actualCostUsd).toBeNull()
      expect(c.estimatedCostUsd).toBeNull()
      expect(c.displayCost).toBe('unknown')
    })

    it('separates estimated cost from actual cost', () => {
      const est = normalizeCost({ estimatedCostUsd: 0.0123 })
      expect(est.priceKnown).toBe(true)
      expect(est.actualCostUsd).toBeNull()
      expect(est.estimatedCostUsd).toBe(0.0123)
      expect(est.displayCost).toContain('est.')

      const act = normalizeCost({ actualCostUsd: 0.0098, estimatedCostUsd: 0.0123 })
      expect(act.actualCostUsd).toBe(0.0098)
      expect(act.estimatedCostUsd).toBe(0.0123)
      expect(act.displayCost).toContain('actual')
    })
  })

  describe('Evidence-based recommendation outcomes (all 4 decision states)', () => {
    it('returns winner when one candidate has sufficient samples and higher pass/adoption rate', () => {
      const res = evaluateCandidates([
        { taskType: TASK_CATEGORIES.TS_REPAIR, modelId: 'mA', modelName: 'Model A', sampleSize: 1, passed: true, adopted: true, latencyMs: 500, actualCostUsd: 0.01 },
        { taskType: TASK_CATEGORIES.TS_REPAIR, modelId: 'mA', modelName: 'Model A', sampleSize: 1, passed: true, adopted: true, latencyMs: 600, actualCostUsd: 0.01 },
        { taskType: TASK_CATEGORIES.TS_REPAIR, modelId: 'mA', modelName: 'Model A', sampleSize: 1, passed: true, adopted: true, latencyMs: 550, actualCostUsd: 0.01 },
        { taskType: TASK_CATEGORIES.TS_REPAIR, modelId: 'mB', modelName: 'Model B', sampleSize: 1, passed: true, adopted: false, latencyMs: 300 },
        { taskType: TASK_CATEGORIES.TS_REPAIR, modelId: 'mB', modelName: 'Model B', sampleSize: 1, passed: false, adopted: false, latencyMs: 320 },
        { taskType: TASK_CATEGORIES.TS_REPAIR, modelId: 'mB', modelName: 'Model B', sampleSize: 1, passed: false, adopted: false, latencyMs: 310 },
      ], { taskType: TASK_CATEGORIES.TS_REPAIR, minSamples: 3 })

      expect(res.outcome).toBe('winner')
      expect(res.winner?.modelId).toBe('mA')
      expect(res.winner?.sampleSize).toBe(3)
      expect(res.winner?.actualCostUsd).toBeCloseTo(0.01, 5)
      const mB = res.models.find((m) => m.modelId === 'mB')
      expect(mB.priceKnown).toBe(false)
      expect(mB.displayCost).toBe('unknown')
    })

    it('returns tie when top two candidates tie on passRate and adoptionRate with sufficient samples', () => {
      const res = evaluateCandidates([
        { taskType: TASK_CATEGORIES.TEST_REPAIR, modelId: 'mA', modelName: 'Model A', sampleSize: 3, passedCount: 3, failedCount: 0, adopted: true, latencyMs: 400 },
        { taskType: TASK_CATEGORIES.TEST_REPAIR, modelId: 'mB', modelName: 'Model B', sampleSize: 3, passedCount: 3, failedCount: 0, adopted: true, latencyMs: 700 },
      ], { taskType: TASK_CATEGORIES.TEST_REPAIR, minSamples: 3 })

      expect(res.outcome).toBe('tie')
      expect(res.winner).toBeNull()
      expect(res.tiedModels).toEqual(['mA', 'mB'])
      expect(res.allowManualPick).toBe(true)
    })

    it('returns no_valid_candidate when no candidate passes verification', () => {
      const res = evaluateCandidates([
        { taskType: TASK_CATEGORIES.REFACTOR_PRESERVE, modelId: 'mA', modelName: 'Model A', sampleSize: 3, passed: false },
        { taskType: TASK_CATEGORIES.REFACTOR_PRESERVE, modelId: 'mB', modelName: 'Model B', sampleSize: 3, passed: false },
      ], { taskType: TASK_CATEGORIES.REFACTOR_PRESERVE, minSamples: 3 })

      expect(res.outcome).toBe('no_valid_candidate')
      expect(res.winner).toBeNull()
      expect(res.allowManualPick).toBe(true)
    })

    it('returns insufficient_evidence when passing candidates have fewer than minSamples', () => {
      const res = evaluateCandidates([
        { taskType: TASK_CATEGORIES.TS_REPAIR, modelId: 'mA', modelName: 'Model A', sampleSize: 1, passed: true },
      ], { taskType: TASK_CATEGORIES.TS_REPAIR, minSamples: 3 })

      expect(res.outcome).toBe('insufficient_evidence')
      expect(res.winner).toBeNull()
      expect(res.allowManualPick).toBe(true)
    })
  })

  describe('Isolated verification across 3 fixed task classes', () => {
    it('verifies TS repair candidate patch in an isolated copy', () => {
      const files = {
        'sum.ts': 'export function sum(a: number, b: number): string { return a + b }\n',
      }
      const patchText = [
        '<<<<<<< SEARCH',
        'export function sum(a: number, b: number): string { return a + b }',
        '=======',
        'export function sum(a: number, b: number): number { return a + b }',
        '>>>>>>> REPLACE',
      ].join('\n')

      const res = verifyPatchInIsolation({
        files,
        targetFile: 'sum.ts',
        patchText,
        verifyFn: (_dir, content) => ({ ok: content.includes('): number { return a + b }') }),
      })
      expect(res.ok).toBe(true)
      expect(res.passed).toBe(true)
      expect(res.baselineHashes['sum.ts']).toBe(sha256Hex(Buffer.from(files['sum.ts'], 'utf-8')))
    })

    it('verifies failing unit-test repair candidate patch in an isolated copy', () => {
      const files = {
        'clamp.js': 'module.exports = (x, lo, hi) => x < lo ? hi : (x > hi ? lo : x)\n',
      }
      const patchText = [
        '<<<<<<< SEARCH',
        'module.exports = (x, lo, hi) => x < lo ? hi : (x > hi ? lo : x)',
        '=======',
        'module.exports = (x, lo, hi) => x < lo ? lo : (x > hi ? hi : x)',
        '>>>>>>> REPLACE',
      ].join('\n')

      const res = verifyPatchInIsolation({
        files,
        targetFile: 'clamp.js',
        patchText,
        verifyFn: (dir) => {
          const fn = require(path.join(dir, 'clamp.js'))
          return fn(-5, 0, 10) === 0 && fn(15, 0, 10) === 10 && fn(5, 0, 10) === 5
        },
      })
      expect(res.ok).toBe(true)
      expect(res.passed).toBe(true)
    })

    it('verifies behavior-preserving refactor candidate patch in an isolated copy', () => {
      const files = {
        'price.js': 'module.exports = (items) => { let t = 0; for (let i = 0; i < items.length; i++) { t += items[i] } return t }\n',
      }
      const patchText = [
        '<<<<<<< SEARCH',
        'module.exports = (items) => { let t = 0; for (let i = 0; i < items.length; i++) { t += items[i] } return t }',
        '=======',
        'module.exports = (items) => items.reduce((acc, n) => acc + n, 0)',
        '>>>>>>> REPLACE',
      ].join('\n')

      const res = verifyPatchInIsolation({
        files,
        targetFile: 'price.js',
        patchText,
        verifyFn: (dir) => {
          const fn = require(path.join(dir, 'price.js'))
          return fn([]) === 0 && fn([1, 2, 3]) === 6 && fn([10, -4]) === 6
        },
      })
      expect(res.ok).toBe(true)
      expect(res.passed).toBe(true)
    })
  })

  describe('Guarded single-shot adoption (stale_patch, rejected_apply, at-most-once write)', () => {
    it('refuses stale_patch when file changed after preview and preserves user edit', () => {
      const file = path.join(wsDir, 'app.ts')
      fs.writeFileSync(file, 'export const v = "user-edited"\n', 'utf-8')
      const previewHash = sha256Hex(Buffer.from('export const v = "original"\n', 'utf-8'))

      const res = adoptVerifiedPatch({
        workspaceDir: wsDir,
        targetFile: 'app.ts',
        expectedHash: previewHash,
        patchedContent: 'export const v = "candidate"\n',
        confirmed: true,
      })

      expect(res.ok).toBe(false)
      expect(res.error).toBe('stale_patch')
      expect(res.writes).toBe(0)
      expect(fs.readFileSync(file, 'utf-8')).toBe('export const v = "user-edited"\n')
    })

    it('refuses rejected_apply without writing disk', () => {
      const file = path.join(wsDir, 'app.ts')
      const orig = 'export const v = "original"\n'
      fs.writeFileSync(file, orig, 'utf-8')

      const res = adoptVerifiedPatch({
        workspaceDir: wsDir,
        targetFile: 'app.ts',
        expectedHash: sha256Hex(Buffer.from(orig, 'utf-8')),
        patchedContent: 'export const v = "candidate"\n',
        confirmed: false,
      })

      expect(res.ok).toBe(false)
      expect(res.error).toBe('rejected_apply')
      expect(res.writes).toBe(0)
      expect(fs.readFileSync(file, 'utf-8')).toBe(orig)
    })

    it('writes at most once when adopted twice', () => {
      const file = path.join(wsDir, 'app.ts')
      const orig = 'export const v = "original"\n'
      fs.writeFileSync(file, orig, 'utf-8')
      const hash = sha256Hex(Buffer.from(orig, 'utf-8'))

      const first = adoptVerifiedPatch({
        workspaceDir: wsDir,
        targetFile: 'app.ts',
        expectedHash: hash,
        patchedContent: 'export const v = "candidate"\n',
        confirmed: true,
        alreadyApplied: false,
      })
      const second = adoptVerifiedPatch({
        workspaceDir: wsDir,
        targetFile: 'app.ts',
        expectedHash: hash,
        patchedContent: 'export const v = "candidate"\n',
        confirmed: true,
        alreadyApplied: true,
      })

      expect(first.ok).toBe(true)
      expect(first.writes).toBe(1)
      expect(second.ok).toBe(false)
      expect(second.error).toBe('already_applied')
      expect(second.writes).toBe(0)
      expect(fs.readFileSync(file, 'utf-8')).toBe('export const v = "candidate"\n')
    })
  })
})
