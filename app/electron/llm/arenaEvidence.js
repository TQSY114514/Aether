'use strict'
// ─────────────────────────────────────────────────────────────────────────────
// app/electron/llm/arenaEvidence.js
//
// Pure, Electron-free evidence evaluator for Arena patch verification and
// model takeover recommendations (Phase 02).
//
// Guarantees:
//   - Never treats unknown pricing as free ($0.00); separates estimated vs actual.
//   - Explicitly classifies winner / tie / no_valid_candidate / insufficient_evidence.
//   - Verifies candidate patches in an isolated temp directory copy.
//   - Enforces baseline SHA-256 hash check before apply (stale_patch / rejected_apply).
//   - Offline unit tests verify logic only — never claim external model rankings.
// ─────────────────────────────────────────────────────────────────────────────

const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { applyAnyPatch } = require('../tools/patchEngine')

const DEFAULT_MIN_SAMPLES = 3

const TASK_CATEGORIES = Object.freeze({
  TS_REPAIR: 'ts_repair',
  TEST_REPAIR: 'test_repair',
  REFACTOR_PRESERVE: 'refactor_preserve',
})

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex')
}

/**
 * Normalize cost fields without ever silently turning unknown price into 0 (free).
 * @param {{ actualCostUsd?: number|null, estimatedCostUsd?: number|null, priceKnown?: boolean }} entry
 */
function normalizeCost(entry = {}) {
  const hasActual = typeof entry.actualCostUsd === 'number' && Number.isFinite(entry.actualCostUsd) && entry.actualCostUsd >= 0
  const hasEstimated = typeof entry.estimatedCostUsd === 'number' && Number.isFinite(entry.estimatedCostUsd) && entry.estimatedCostUsd >= 0
  const explicitKnown = typeof entry.priceKnown === 'boolean' ? entry.priceKnown : (hasActual || hasEstimated)
  return {
    priceKnown: explicitKnown && (hasActual || hasEstimated),
    actualCostUsd: hasActual ? entry.actualCostUsd : null,
    estimatedCostUsd: hasEstimated ? entry.estimatedCostUsd : null,
    displayCost: hasActual
      ? `$${entry.actualCostUsd.toFixed(4)} (actual)`
      : hasEstimated
        ? `~$${entry.estimatedCostUsd.toFixed(4)} (est.)`
        : 'unknown',
  }
}

/**
 * Aggregate historical/verified candidate records per model for a taskType
 * and produce an evidence-backed recommendation.
 *
 * Returns one of:
 *   - 'winner'
 *   - 'tie'
 *   - 'no_valid_candidate'
 *   - 'insufficient_evidence'
 */
function evaluateCandidates(records, { taskType = 'general', minSamples = DEFAULT_MIN_SAMPLES } = {}) {
  if (!Array.isArray(records) || records.length === 0) {
    return {
      outcome: 'no_valid_candidate',
      taskType,
      winner: null,
      tiedModels: [],
      allowManualPick: true,
      summary: 'No candidate evidence records available; manual model selection required.',
      models: [],
    }
  }

  const byModel = new Map()
  for (const r of records) {
    if (!r || !r.modelId) continue
    if (taskType && r.taskType && r.taskType !== taskType) continue
    const key = String(r.modelId)
    let bucket = byModel.get(key)
    if (!bucket) {
      bucket = {
        modelId: r.modelId,
        modelName: r.modelName || String(r.modelId),
        providerName: r.providerName || null,
        taskType: r.taskType || taskType,
        sampleSize: 0,
        passedCount: 0,
        failedCount: 0,
        adoptedCount: 0,
        rejectedCount: 0,
        totalLatencyMs: 0,
        latencySamples: 0,
        actualCostSum: 0,
        actualCostSamples: 0,
        estimatedCostSum: 0,
        estimatedCostSamples: 0,
      }
      byModel.set(key, bucket)
    }
    const runs = Number.isFinite(Number(r.sampleSize)) && Number(r.sampleSize) > 0 ? Number(r.sampleSize) : 1
    bucket.sampleSize += runs
    if (r.passed === true) bucket.passedCount += 1
    else if (r.passed === false) bucket.failedCount += 1
    if (typeof r.passedCount === 'number') bucket.passedCount = Math.max(bucket.passedCount, r.passedCount)
    if (typeof r.failedCount === 'number') bucket.failedCount = Math.max(bucket.failedCount, r.failedCount)
    if (r.adopted === true) bucket.adoptedCount += 1
    if (r.rejectedReason || r.adopted === false) bucket.rejectedCount += 1
    if (typeof r.latencyMs === 'number' && Number.isFinite(r.latencyMs) && r.latencyMs >= 0) {
      bucket.totalLatencyMs += r.latencyMs
      bucket.latencySamples += 1
    }
    const norm = normalizeCost(r)
    if (norm.actualCostUsd !== null) {
      bucket.actualCostSum += norm.actualCostUsd
      bucket.actualCostSamples += 1
    }
    if (norm.estimatedCostUsd !== null) {
      bucket.estimatedCostSum += norm.estimatedCostUsd
      bucket.estimatedCostSamples += 1
    }
  }

  const summaries = Array.from(byModel.values()).map((b) => {
    const passDenom = b.passedCount + b.failedCount
    const passRate = passDenom > 0 ? b.passedCount / passDenom : null
    const adoptDenom = b.adoptedCount + b.rejectedCount
    const adoptionRate = adoptDenom > 0 ? b.adoptedCount / adoptDenom : null
    const avgLatencyMs = b.latencySamples > 0 ? Math.round(b.totalLatencyMs / b.latencySamples) : null
    const costInfo = normalizeCost({
      actualCostUsd: b.actualCostSamples > 0 ? b.actualCostSum / b.actualCostSamples : null,
      estimatedCostUsd: b.estimatedCostSamples > 0 ? b.estimatedCostSum / b.estimatedCostSamples : null,
      priceKnown: b.actualCostSamples > 0 || b.estimatedCostSamples > 0,
    })
    return {
      modelId: b.modelId,
      modelName: b.modelName,
      providerName: b.providerName,
      taskType: b.taskType,
      sampleSize: b.sampleSize,
      passedCount: b.passedCount,
      failedCount: b.failedCount,
      passRate,
      adoptedCount: b.adoptedCount,
      rejectedCount: b.rejectedCount,
      adoptionRate,
      avgLatencyMs,
      ...costInfo,
    }
  })

  if (summaries.length === 0) {
    return {
      outcome: 'no_valid_candidate',
      taskType,
      winner: null,
      tiedModels: [],
      allowManualPick: true,
      summary: `No evidence records matched taskType "${taskType}"; manual selection required.`,
      models: [],
    }
  }

  const passing = summaries.filter((s) => s.passedCount > 0)
  if (passing.length === 0) {
    return {
      outcome: 'no_valid_candidate',
      taskType,
      winner: null,
      tiedModels: [],
      allowManualPick: true,
      summary: 'No candidate passed verification; manual selection required.',
      models: summaries,
    }
  }

  // Sort by passRate desc, adoptionRate desc (when known), avgLatencyMs asc (when known)
  passing.sort((a, b) => {
    const prA = a.passRate ?? 0
    const prB = b.passRate ?? 0
    if (prA !== prB) return prB - prA
    const arA = a.adoptionRate ?? -1
    const arB = b.adoptionRate ?? -1
    if (arA !== arB) return arB - arA
    const lA = a.avgLatencyMs ?? Number.MAX_SAFE_INTEGER
    const lB = b.avgLatencyMs ?? Number.MAX_SAFE_INTEGER
    return lA - lB
  })

  const sufficient = passing.filter((s) => s.sampleSize >= minSamples)
  if (sufficient.length === 0) {
    return {
      outcome: 'insufficient_evidence',
      taskType,
      winner: null,
      tiedModels: [],
      allowManualPick: true,
      summary: `Sample size below minimum (${minSamples}); keep manual selection enabled.`,
      models: summaries,
    }
  }

  const top = sufficient[0]
  const tied = sufficient.filter((s) =>
    (s.passRate ?? 0) === (top.passRate ?? 0) &&
    (s.adoptionRate ?? -1) === (top.adoptionRate ?? -1)
  )
  if (tied.length > 1) {
    return {
      outcome: 'tie',
      taskType,
      winner: null,
      tiedModels: tied.map((t) => t.modelId),
      allowManualPick: true,
      summary: `Tie between ${tied.map((t) => t.modelName).join(', ')} on pass/adoption rate; manual pick recommended.`,
      models: summaries,
    }
  }

  return {
    outcome: 'winner',
    taskType,
    winner: top,
    tiedModels: [],
    allowManualPick: true,
    summary: `${top.modelName} passed ${top.passedCount}/${top.passedCount + top.failedCount} (n=${top.sampleSize}).`,
    models: summaries,
  }
}

/**
 * Apply a candidate patch to an isolated temp copy of the provided files and run
 * a deterministic verifier callback without mutating the source workspace.
 */
function verifyPatchInIsolation({ files, targetFile, patchText, verifyFn }) {
  if (!files || typeof files !== 'object' || !targetFile || typeof patchText !== 'string') {
    return { ok: false, error: 'invalid_input', conflicts: ['invalid_input'] }
  }
  if (typeof verifyFn !== 'function') {
    return { ok: false, error: 'missing_verifier', conflicts: ['missing_verifier'] }
  }
  const start = Date.now()
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-p02-iso-'))
  try {
    const baselineHashes = {}
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.resolve(tempDir, rel)
      const check = path.relative(tempDir, abs)
      if (check.startsWith('..') || path.isAbsolute(check)) {
        return { ok: false, error: 'forbidden_path', conflicts: [`Unsafe path: ${rel}`] }
      }
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, content, 'utf-8')
      baselineHashes[rel] = sha256Hex(Buffer.from(content, 'utf-8'))
    }

    const targetAbs = path.resolve(tempDir, targetFile)
    const orig = fs.readFileSync(targetAbs, 'utf-8')
    const patchRes = applyAnyPatch(orig, patchText)
    if (!patchRes || patchRes.applied === 0 || (patchRes.conflicts && patchRes.conflicts.length > 0)) {
      return {
        ok: false,
        passed: false,
        applied: patchRes?.applied || 0,
        conflicts: patchRes?.conflicts || ['patch_failed'],
        baselineHashes,
        durationMs: Date.now() - start,
      }
    }
    fs.writeFileSync(targetAbs, patchRes.content, 'utf-8')
    const verifyRes = verifyFn(tempDir, patchRes.content)
    const passed = Boolean(verifyRes && (verifyRes === true || verifyRes.ok === true || verifyRes.passed === true))
    return {
      ok: true,
      passed,
      applied: patchRes.applied,
      format: patchRes.format,
      conflicts: [],
      baselineHashes,
      patchedContent: patchRes.content,
      patchedHash: sha256Hex(Buffer.from(patchRes.content, 'utf-8')),
      verifyDetail: typeof verifyRes === 'object' ? verifyRes : { passed },
      durationMs: Date.now() - start,
    }
  } finally {
    try { fs.rmSync(tempDir, { recursive: true, force: true }) } catch {}
  }
}

/**
 * Guarded single-shot adoption onto a real workspace directory.
 * Refuses to write if:
 *   - user explicitly rejected (`confirmed === false`)
 *   - already adopted (`alreadyApplied === true`)
 *   - baseline file hash changed on disk (`stale_patch`)
 */
function adoptVerifiedPatch({ workspaceDir, targetFile, expectedHash, patchedContent, confirmed = true, alreadyApplied = false }) {
  if (alreadyApplied) {
    return { ok: false, error: 'already_applied', writes: 0 }
  }
  if (!confirmed) {
    return { ok: false, error: 'rejected_apply', writes: 0 }
  }
  const abs = path.resolve(workspaceDir, targetFile)
  const rel = path.relative(workspaceDir, abs)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, error: 'forbidden_path', writes: 0 }
  }
  if (!fs.existsSync(abs)) {
    return { ok: false, error: 'file_missing', writes: 0 }
  }
  try {
    const realRoot = fs.realpathSync(path.resolve(workspaceDir))
    const realTarget = fs.realpathSync(abs)
    const realRel = path.relative(realRoot, realTarget)
    if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
      return { ok: false, error: 'forbidden_path', writes: 0 }
    }
  } catch {
    return { ok: false, error: 'forbidden_path', writes: 0 }
  }
  const currentRaw = fs.readFileSync(abs)
  const currentHash = sha256Hex(currentRaw)
  if (expectedHash && currentHash !== expectedHash) {
    return { ok: false, error: 'stale_patch', expectedHash, actualHash: currentHash, writes: 0 }
  }
  fs.writeFileSync(abs, patchedContent, 'utf-8')
  return {
    ok: true,
    error: null,
    writes: 1,
    file: targetFile,
    previousHash: currentHash,
    newHash: sha256Hex(Buffer.from(patchedContent, 'utf-8')),
  }
}

module.exports = {
  TASK_CATEGORIES,
  DEFAULT_MIN_SAMPLES,
  normalizeCost,
  evaluateCandidates,
  verifyPatchInIsolation,
  adoptVerifiedPatch,
  sha256Hex,
}
