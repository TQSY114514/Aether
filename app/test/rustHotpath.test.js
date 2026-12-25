import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const rustEngine = require('../electron/native/rustEngine')
const { getTool } = require('../electron/tools/registry')
const prePushGuard = require('../electron/tools/prePushGuard')

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function seedWorkspace(dir) {
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'alpha.js'), 'export const token = "alphaNeedle"\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'src', 'beta.ts'), 'export function beta() {\n  return "alphaNeedle"\n}\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'README.md'), '# Sample\nalphaNeedle in docs\n', 'utf8')
}

describe('rustEngine persistent multiplexed --stdio daemon', () => {
  let tmpDir
  const savedEnv = process.env.AETHER_CORE_BIN

  beforeEach(() => {
    tmpDir = makeTmpDir('aether-hotpath-')
    seedWorkspace(tmpDir)
    if (savedEnv === undefined) delete process.env.AETHER_CORE_BIN
    else process.env.AETHER_CORE_BIN = savedEnv
  })

  afterEach(async () => {
    await rustEngine.shutdownDaemon()
    if (savedEnv === undefined) delete process.env.AETHER_CORE_BIN
    else process.env.AETHER_CORE_BIN = savedEnv
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it.skipIf(!rustEngine.isCoreAvailable())('shares ONE daemon PID across 5 concurrent multiplexed calls', async () => {
    const pids = new Set()
    const results = await Promise.all([
      rustEngine.ping().then((r) => { pids.add(rustEngine.getDaemonStats().pid); return r }),
      rustEngine.estimateTokens('hello world').then((r) => { pids.add(rustEngine.getDaemonStats().pid); return r }),
      rustEngine.estimateTokens('你好世界').then((r) => { pids.add(rustEngine.getDaemonStats().pid); return r }),
      rustEngine.walk({ root: tmpDir, maxFiles: 50 }).then((r) => { pids.add(rustEngine.getDaemonStats().pid); return r }),
      rustEngine.grep({ root: tmpDir, query: 'alphaNeedle' }).then((r) => { pids.add(rustEngine.getDaemonStats().pid); return r }),
    ])

    expect(results.every((r) => r && r.ok)).toBe(true)
    expect(results[0].capabilities).toContain('predict_next')
    const stats = rustEngine.getDaemonStats()
    expect(stats.running).toBe(true)
    expect(stats.pid).toBeTypeOf('number')
    expect(stats.pending).toBe(0)
    expect(pids.size).toBe(1)
    expect(pids.has(stats.pid)).toBe(true)
  })

  it.skipIf(!rustEngine.isCoreAvailable())('shutdownDaemon kills the child cleanly and next call respawns a new PID', async () => {
    const first = await rustEngine.ping()
    expect(first.ok).toBe(true)
    const pid1 = rustEngine.getDaemonStats().pid
    expect(pid1).toBeTypeOf('number')

    await rustEngine.shutdownDaemon()
    const stopped = rustEngine.getDaemonStats()
    expect(stopped.running).toBe(false)
    expect(stopped.pid).toBeNull()

    const second = await rustEngine.ping()
    expect(second.ok).toBe(true)
    const pid2 = rustEngine.getDaemonStats().pid
    expect(pid2).toBeTypeOf('number')
    expect(pid2).not.toBe(pid1)
    expect(rustEngine.getDaemonStats().restarts).toBeGreaterThanOrEqual(1)
  })

  it.skipIf(!rustEngine.isCoreAvailable())('does not reuse stale daemon when AETHER_CORE_BIN becomes empty', async () => {
    const nativePing = await rustEngine.ping()
    expect(nativePing.fallback).toBeUndefined()
    expect(rustEngine.getDaemonStats().running).toBe(true)

    process.env.AETHER_CORE_BIN = ''
    const fallbackPing = await rustEngine.ping()
    expect(fallbackPing.fallback).toBe(true)
    expect(rustEngine.getDaemonStats().running).toBe(false)
  })

  it.skipIf(!rustEngine.isCoreAvailable())('predictNext works on real Rust binary (prefix, empty bigram/trigram, CJK, cap 5)', async () => {
    const history = [
      'write code',
      'run tests',
      'fix bugs',
      'write code',
      'run tests',
      'fix bugs',
      'write code',
      'run tests',
    ]
    const nextPrompt = await rustEngine.predictNext({ history, prefix: '', maxSuggestions: 3 })
    expect(nextPrompt.ok).toBe(true)
    expect(nextPrompt.fallback).toBeUndefined()
    expect(nextPrompt.source).toBe('local_ngram')
    expect(nextPrompt.durationUs).toBeTypeOf('number')
    expect(nextPrompt.suggestions[0]).toBe('fix bugs')

    const cjk = await rustEngine.predictNext({
      history: ['修复登录样式', '运行测试', '修复登录样式', '修复构建警告', '提交代码 🚀'],
      prefix: '修复',
      maxSuggestions: 3,
    })
    expect(cjk.ok).toBe(true)
    expect(cjk.suggestions[0]).toBe('修复登录样式')

    const many = Array.from({ length: 12 }, (_, i) => `cmd item ${i}`)
    const capped = await rustEngine.predictNext({ history: many, prefix: 'cmd ', maxSuggestions: 10 })
    expect(capped.suggestions.length).toBe(5)
  })

  it('predictNext falls back cleanly to pure JS with matching prefix + bigram + CJK behavior', async () => {
    process.env.AETHER_CORE_BIN = ''

    const empty = await rustEngine.predictNext({ history: [], prefix: '' })
    expect(empty.ok).toBe(true)
    expect(empty.fallback).toBe(true)
    expect(empty.source).toBe('local_ngram')
    expect(empty.suggestions).toEqual([])

    const nextPrompt = await rustEngine.predictNext({
      history: ['plan', 'implement', 'verify', 'plan', 'implement'],
      prefix: '',
      maxSuggestions: 3,
    })
    expect(nextPrompt.ok).toBe(true)
    expect(nextPrompt.fallback).toBe(true)
    expect(nextPrompt.suggestions[0]).toBe('verify')

    const cjk = await rustEngine.predictNext({
      history: ['修复登录界面', '修复构建警告', '修复登录界面', '优化性能'],
      prefix: '修复',
      maxSuggestions: 3,
    })
    expect(cjk.ok).toBe(true)
    expect(cjk.fallback).toBe(true)
    expect(cjk.suggestions[0]).toBe('修复登录界面')

    const prefixTok = await rustEngine.predictNext({
      history: ['git status check', 'git status short', 'git diff stat'],
      prefix: 'git status',
      maxSuggestions: 3,
    })
    expect(prefixTok.suggestions.length).toBeGreaterThan(0)
    expect(prefixTok.suggestions[0]).toContain('git status')
  })

  it('glob_files and grep_search produce identical output formatting with native vs JS fallback', async () => {
    const globTool = getTool('glob_files')
    const grepTool = getTool('grep_search')
    expect(globTool).toBeTruthy()
    expect(grepTool).toBeTruthy()

    // Native (or auto) path
    const globNative = await globTool.run({ pattern: '**/*.js', cwd: tmpDir }, {})
    const grepNative = await grepTool.run({ pattern: 'alphaNeedle', cwd: tmpDir }, {})

    // Forced JS fallback path
    process.env.AETHER_CORE_BIN = ''
    const globFallback = await globTool.run({ pattern: '**/*.js', cwd: tmpDir }, {})
    const grepFallback = await grepTool.run({ pattern: 'alphaNeedle', cwd: tmpDir }, {})

    expect(globNative.split('\n').sort()).toEqual(globFallback.split('\n').sort())
    expect(globNative).toContain(path.join(tmpDir, 'alpha.js'))

    const normalizeLines = (s) => s.split('\n').filter(Boolean).sort()
    expect(normalizeLines(grepNative)).toEqual(normalizeLines(grepFallback))
    expect(grepNative).toContain('alpha.js:1:')
    expect(grepNative).toContain(`src${path.sep}beta.ts:2:`)
    expect(grepNative).toContain('README.md:2:')

    const noHit = await globTool.run({ pattern: '**/*.nonexistent', cwd: tmpDir }, {})
    expect(noHit).toBe('(no matches)')
  })

  it.skipIf(!rustEngine.isCoreAvailable())('prePushGuard additive Rust scan catches extra AWS ASIA token without relaxing JS rules', async () => {
    const repo = makeTmpDir('aether-ppg-rust-')
    try {
      execFileSync('git', ['init', '-q', repo])
      execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com'])
      execFileSync('git', ['-C', repo, 'config', 'user.name', 'Test User'])
      // ASIA... is detected by Rust secrets.rs while existing JS SECRET_DIFF_PATTERNS only checks AKIA...
      const fakeAsia = ['ASIA', 'IOSFODNN7EXAMPLE'].join('')
      fs.writeFileSync(path.join(repo, 'config.js'), `const aws = "${fakeAsia}"\n`, 'utf8')
      execFileSync('git', ['-C', repo, 'add', '.'])
      execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'init'])

      const res = await prePushGuard.inspectPushCommand('git push -u origin master', { cwd: repo })
      expect(res.ok).toBe(false)
      expect(res.rule).toBe('secret_leak')
      expect(res.reason).toContain('config.js')
      expect(res.reason).toContain('aws_access_key')
      expect(res.reason).not.toContain(fakeAsia)
    } finally {
      fs.rmSync(repo, { recursive: true, force: true })
    }
  })
})
