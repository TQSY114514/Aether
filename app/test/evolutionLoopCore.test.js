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

  it('keeps unknown cost behind known positive costs during tie-breaking', () => {
    const er = require('../electron/llm/evolutionRanker')
    const { winner, ranked } = er.selectEvolutionWinner([
      { id: 'c_unknown', verifyPassed: true, blindReviewBlocked: false, addedLines: 5, deletedLines: 2, changedFiles: 1, costUsd: null, costKnown: false },
      { id: 'c_priced', verifyPassed: true, blindReviewBlocked: false, addedLines: 5, deletedLines: 2, changedFiles: 1, costUsd: 0.05, costKnown: true },
    ])
    expect(winner.id).toBe('c_priced')
    expect(ranked[0].id).toBe('c_priced')
    expect(ranked[1].costUsd).toBeNull()
  })

  it('isolates archived candidate snapshots without leaking sibling files and preserves execute bit', () => {
    const shadowGit = require('../electron/llm/shadowGit')
    if (!shadowGit.isAvailable()) return
    const { execFileSync } = require('child_process')
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-evo-iso-ws-'))
    const tmpA = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-evo-iso-a-'))
    const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-evo-iso-b-'))
    const sid = 920000000 + Math.floor(Math.random() * 999999)
    let created = false
    try {
      const scriptPath = path.join(tmpA, 'run.sh')
      fs.writeFileSync(scriptPath, '#!/bin/sh\necho ok\n')
      fs.chmodSync(scriptPath, 0o755)
      fs.writeFileSync(path.join(tmpB, 'only-b.txt'), 'b\n')

      const archA = shadowGit.archiveCandidateSnapshot(sid, tmpWs, 'evo_iso', 'cand_a', tmpA, ['run.sh'])
      created = Boolean(archA.ok)
      expect(archA.ok).toBe(true)
      const archB = shadowGit.archiveCandidateSnapshot(sid, tmpWs, 'evo_iso', 'cand_b', tmpB, ['only-b.txt'])
      expect(archB.ok).toBe(true)

      const repoDir = shadowGit.getShadowRepoDir(sid, tmpWs)
      const lsA = execFileSync('git', [`--git-dir=${repoDir}`, 'ls-tree', archA.ref], { encoding: 'utf8' })
      if (process.platform !== 'win32') {
        expect(lsA).toContain('100755')
      }
      expect(lsA).toContain('run.sh')
      const lsB = execFileSync('git', [`--git-dir=${repoDir}`, 'ls-tree', archB.ref], { encoding: 'utf8' })
      expect(lsB).toContain('only-b.txt')
      expect(lsB).not.toContain('run.sh')
    } finally {
      if (created) shadowGit.deleteShadowRepo(sid)
      fs.rmSync(tmpWs, { recursive: true, force: true })
      fs.rmSync(tmpA, { recursive: true, force: true })
      fs.rmSync(tmpB, { recursive: true, force: true })
    }
  })

  it('skips unaffordable candidate without blocking cheaper later model and separates spendUnknown', async () => {
    const Module = require('module')
    const oaPath = require.resolve('../electron/llm/objectiveArena')
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-evo-cap-'))
    const calls = []
    const origLoad = Module._load
    try {
      fs.writeFileSync(path.join(tmpWs, 'x.js'), 'module.exports = 1\n')
      delete require.cache[oaPath]
      Module._load = function (request, parent, isMain) {
        const mod = origLoad.apply(this, arguments)
        if (request === './providerAdapter' && parent && String(parent.filename || '').includes('objectiveArena')) {
          return {
            ...mod,
            completeChatMessage: async ({ model }) => {
              calls.push(model.model_name)
              return { content: 'no patch', usage: null }
            },
          }
        }
        return mod
      }
      const oa = require(oaPath)
      const db = {
        getSetting: (k) => (k === 'feature_flag.arena.evolutionLoop' ? 'true' : null),
        getProvider: () => ({ id: 1, api_url: 'http://localhost', api_key: 'k', api_format: 'openai' }),
      }
      const models = [
        { id: 1, model_name: 'expensive-model', provider_id: 1, provider_name: 'p', input_price_per_1k: 100, output_price_per_1k: 100 },
        { id: 2, model_name: 'cheap-unpriced', provider_id: 1, provider_name: 'p', input_price_per_1k: 0, output_price_per_1k: 0 },
      ]
      const res = await oa.runEvolutionLoop({
        goal: 'fix x.js',
        workspaceDir: tmpWs,
        models,
        verifyCommand: 'node -e "process.exit(1)"',
        spendCapUsd: 0.5,
        confirmed: true,
        db,
      })
      expect(res.ok).toBe(true)
      expect(calls).toEqual(['cheap-unpriced'])
      expect(res.spendUnknown).toBe(true)
      expect(res.spendCapHit).toBe(false)
    } finally {
      Module._load = origLoad
      delete require.cache[oaPath]
      fs.rmSync(tmpWs, { recursive: true, force: true })
    }
  })

  it('treats explicit zero-priced models with reported usage as known $0 cost', async () => {
    const Module = require('module')
    const oaPath = require.resolve('../electron/llm/objectiveArena')
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-evo-free-'))
    const calls = []
    const origLoad = Module._load
    try {
      fs.writeFileSync(path.join(tmpWs, 'x.js'), 'module.exports = 1\n')
      delete require.cache[oaPath]
      Module._load = function (request, parent, isMain) {
        const mod = origLoad.apply(this, arguments)
        if (request === './providerAdapter' && parent && String(parent.filename || '').includes('objectiveArena')) {
          return {
            ...mod,
            completeChatMessage: async ({ model }) => {
              calls.push(model.model_name)
              return { content: 'no patch', usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }
            },
          }
        }
        return mod
      }
      const oa = require(oaPath)
      const db = {
        getSetting: (k) => (k === 'feature_flag.arena.evolutionLoop' ? 'true' : null),
        getProvider: () => ({ id: 1, api_url: 'http://localhost', api_key: 'k', api_format: 'openai' }),
      }
      const models = [
        { id: 1, model_name: 'free-a', provider_id: 1, provider_name: 'p', input_price_per_1k: 0, output_price_per_1k: 0 },
        { id: 2, model_name: 'free-b', provider_id: 1, provider_name: 'p', input_price_per_1k: 0, output_price_per_1k: 0 },
      ]
      const res = await oa.runEvolutionLoop({
        goal: 'fix x.js',
        workspaceDir: tmpWs,
        models,
        verifyCommand: 'node -e "process.exit(1)"',
        spendCapUsd: 0.5,
        confirmed: true,
        db,
      })
      expect(res.ok).toBe(true)
      expect(calls).toEqual(['free-a', 'free-b'])
      expect(res.spendUnknown).toBe(false)
      expect(res.spendCapHit).toBe(false)
      expect(res.spentUsd).toBe(0)
    } finally {
      Module._load = origLoad
      delete require.cache[oaPath]
      fs.rmSync(tmpWs, { recursive: true, force: true })
    }
  })
})



