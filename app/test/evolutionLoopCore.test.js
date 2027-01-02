import { describe, expect, it } from 'vitest'
import { createRequire } from 'module'
import fs from 'fs'
import os from 'os'
import path from 'path'

const require = createRequire(import.meta.url)

describe('evolution loop core (PR #203)', () => {
  it('infers safe verify commands from package.json and blocks unsafe patterns', () => {
    const { inferVerifyCommands, isSafeVerifyCommand } = require('../electron/llm/verifyCommandInfer')
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-infer-'))
    try {
      fs.mkdirSync(path.join(tmp, 'app'))
      fs.writeFileSync(
        path.join(tmp, 'app', 'package.json'),
        JSON.stringify({ scripts: { check: 'echo ok', test: 'vitest', build: 'vite build' } })
      )
      const list = inferVerifyCommands(tmp, { goal: 'fix button UI layout' })
      expect(list.some((c) => c.command === 'npm --prefix app run check')).toBe(true)
      expect(list.some((c) => c.command === 'npm --prefix app test')).toBe(true)
      expect(list.some((c) => c.command === 'npm --prefix app run build')).toBe(true)

      expect(isSafeVerifyCommand('npm test').safe).toBe(true)
      expect(isSafeVerifyCommand('rm -rf /').safe).toBe(false)
      expect(isSafeVerifyCommand('git push --force').safe).toBe(false)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('requires launch confirmation and ranks by verify > unblocked blind review > simplicity > cost', () => {
    const er = require('../electron/llm/evolutionRanker')
    expect(er.validateEvolutionLaunchConfig({ confirmed: false, spendCapUsd: 1.0 }).ok).toBe(false)
    expect(er.validateEvolutionLaunchConfig({ confirmed: true, spendCapUsd: 0 }).ok).toBe(false)
    expect(er.validateEvolutionLaunchConfig({ confirmed: true, spendCapUsd: 1.0, allowedModels: ['gpt-5'] }).ok).toBe(true)

    const { winner, ranked, rejectedCount } = er.selectEvolutionWinner([
      { id: 'c_fail', verifyPassed: false, blindReviewBlocked: false, addedLines: 2, deletedLines: 1, changedFiles: 1, costUsd: 0.01 },
      { id: 'c_blocked', verifyPassed: true, blindReviewBlocked: true, addedLines: 1, deletedLines: 0, changedFiles: 1, costUsd: 0.01 },
      { id: 'c_verbose', verifyPassed: true, blindReviewBlocked: false, addedLines: 120, deletedLines: 30, changedFiles: 4, costUsd: 0.02 },
      { id: 'c_clean', verifyPassed: true, blindReviewBlocked: false, addedLines: 10, deletedLines: 5, changedFiles: 1, costUsd: 0.05 },
    ])
    expect(winner.id).toBe('c_clean')
    expect(ranked[0].id).toBe('c_clean')
    expect(ranked[ranked.length - 1].id).toBe('c_fail')
    expect(rejectedCount).toBe(3)
  })

  it('caps premature-stop watchdog interception at 2 retries', () => {
    const { shouldInterceptPrematureStop } = require('../electron/llm/evolutionRanker')
    expect(shouldInterceptPrematureStop({ acceptanceCriteria: '', hasRunVerify: false, verifyPassed: false, retryCount: 0 }).intercept).toBe(false)
    expect(shouldInterceptPrematureStop({ acceptanceCriteria: 'tests pass', hasRunVerify: false, verifyPassed: false, retryCount: 0 })).toEqual({
      intercept: true,
      reason: 'verification_not_run',
      nextRetryCount: 1,
    })
    expect(shouldInterceptPrematureStop({ acceptanceCriteria: 'tests pass', hasRunVerify: true, verifyPassed: false, retryCount: 1 })).toEqual({
      intercept: true,
      reason: 'verification_failed',
      nextRetryCount: 2,
    })
    expect(shouldInterceptPrematureStop({ acceptanceCriteria: 'tests pass', hasRunVerify: true, verifyPassed: false, retryCount: 2 })).toEqual({
      intercept: false,
      reason: 'watchdog_retries_exhausted',
      nextRetryCount: 2,
    })
    expect(shouldInterceptPrematureStop({ acceptanceCriteria: 'tests pass', hasRunVerify: true, verifyPassed: true, retryCount: 1 }).intercept).toBe(false)
  })

  it('archives candidate refs strictly inside isolated shadow repo without polluting user .git', () => {
    const shadowGit = require('../electron/llm/shadowGit')
    if (!shadowGit.isAvailable()) return
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-evo-ws-'))
    const sid = 900000000 + Math.floor(Math.random() * 999999)
    let created = false
    try {
      fs.writeFileSync(path.join(tmpWs, 'a.txt'), 'hello\n')
      const ckpt = shadowGit.commitCheckpoint(sid, tmpWs, { message: 'cand-1' })
      created = Boolean(ckpt.ok)
      expect(ckpt.ok).toBe(true)
      const res = shadowGit.archiveCandidateRef(sid, tmpWs, 'run 1', 'cand-a', ckpt.commitHash)
      expect(res.ok).toBe(true)
      expect(res.ref).toBe('refs/aether/arena/run_1/cand-a')
      const refs = shadowGit.listCandidateRefs(sid, tmpWs, 'run 1')
      expect(refs.some((r) => r.ref === 'refs/aether/arena/run_1/cand-a')).toBe(true)
      expect(fs.existsSync(path.join(tmpWs, '.git'))).toBe(false)
    } finally {
      if (created) shadowGit.deleteShadowRepo(sid)
      fs.rmSync(tmpWs, { recursive: true, force: true })
    }
  })

  it('archives temp-dir candidate snapshots under persistent workspace bare repo via repoWorkspaceRoot', () => {
    const shadowGit = require('../electron/llm/shadowGit')
    if (!shadowGit.isAvailable()) return
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-evo-persist-ws-'))
    const tmpCand = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-evo-persist-cand-'))
    const sid = 910000000 + Math.floor(Math.random() * 999999)
    let created = false
    try {
      fs.writeFileSync(path.join(tmpCand, 'b.txt'), 'patched\n')
      const ckpt = shadowGit.commitCheckpoint(sid, tmpCand, {
        affectedPaths: [path.join(tmpCand, 'b.txt')],
        message: 'cand-persist',
        repoWorkspaceRoot: tmpWs,
      })
      created = Boolean(ckpt.ok)
      expect(ckpt.ok).toBe(true)
      const arch = shadowGit.archiveCandidateRef(sid, tmpWs, 'evo_1', 'c0_m1', ckpt.commitHash)
      expect(arch.ok).toBe(true)
      const refs = shadowGit.listCandidateRefs(sid, tmpWs, 'evo_1')
      expect(refs.some((r) => r.ref === 'refs/aether/arena/evo_1/c0_m1')).toBe(true)
    } finally {
      if (created) shadowGit.deleteShadowRepo(sid)
      fs.rmSync(tmpWs, { recursive: true, force: true })
      fs.rmSync(tmpCand, { recursive: true, force: true })
    }
  })
})
