import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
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
  const savedDisableRg = process.env.AETHER_DISABLE_RG

  beforeEach(() => {
    tmpDir = makeTmpDir('aether-hotpath-')
    seedWorkspace(tmpDir)
    if (savedEnv === undefined) delete process.env.AETHER_CORE_BIN
    else process.env.AETHER_CORE_BIN = savedEnv
    if (savedDisableRg === undefined) delete process.env.AETHER_DISABLE_RG
    else process.env.AETHER_DISABLE_RG = savedDisableRg
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await rustEngine.shutdownDaemon()
    if (savedEnv === undefined) delete process.env.AETHER_CORE_BIN
    else process.env.AETHER_CORE_BIN = savedEnv
    if (savedDisableRg === undefined) delete process.env.AETHER_DISABLE_RG
    else process.env.AETHER_DISABLE_RG = savedDisableRg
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

  it('predictNext preserves trailing space sensitivity, honors maxSuggestions 0 and truncates floats (native + JS fallback)', async () => {
    const history = ['github', 'github actions', 'git status', 'git diff', 'git log']

    const checkPredictor = async () => {
      const trailing = await rustEngine.predictNext({ history, prefix: 'git ', maxSuggestions: 5 })
      expect(trailing.suggestions).not.toContain('github')
      expect(trailing.suggestions).not.toContain('github actions')
      expect(trailing.suggestions).toContain('git status')
      expect(trailing.suggestions).toContain('git diff')

      const zero = await rustEngine.predictNext({ history, prefix: 'git ', maxSuggestions: 0 })
      expect(zero.suggestions).toEqual([])

      const fracZero = await rustEngine.predictNext({ history, prefix: 'git ', maxSuggestions: 0.9 })
      expect(fracZero.suggestions).toEqual([])

      const fracTwo = await rustEngine.predictNext({ history, prefix: 'git ', maxSuggestions: 2.5 })
      expect(fracTwo.suggestions.length).toBe(2)
    }

    if (rustEngine.isCoreAvailable()) {
      await checkPredictor()
    }
    process.env.AETHER_CORE_BIN = ''
    await checkPredictor()
  })

  it('predictNext does not clamp continuation scores to 20 so frequent trigram continuations outrank ties (native + JS fallback)', async () => {
    const history = [
      'foo run build zeta',
      'foo run build zeta',
      'foo run build zeta',
      'bar run build beta',
      'bar run build beta',
    ]
    // Novel prefix "baz run build" misses direct prefix & substring tiers,
    // so only token-level trigram/bigram continuations run. Both "zeta" (count 3)
    // and "beta" (count 2) exceed the old Math.min(20, sc) cap and would have tied
    // alphabetically ("beta" < "zeta") before the fix.
    if (rustEngine.isCoreAvailable()) {
      const nativeRes = await rustEngine.predictNext({ history, prefix: 'baz run build', maxSuggestions: 3 })
      expect(nativeRes.fallback).toBeUndefined()
      expect(nativeRes.suggestions[0]).toBe('baz run build zeta')
    }
    process.env.AETHER_CORE_BIN = ''
    const res = await rustEngine.predictNext({ history, prefix: 'baz run build', maxSuggestions: 3 })
    expect(res.fallback).toBe(true)
    expect(res.suggestions[0]).toBe('baz run build zeta')
  })

  it('glob_files and grep_search skip hidden files for **/* and return absolute paths for relative cwd', async () => {
    process.env.AETHER_DISABLE_RG = '1'
    fs.mkdirSync(path.join(tmpDir, '.hidden'), { recursive: true })
    fs.writeFileSync(path.join(tmpDir, '.hidden', 'secret.js'), 'export const s = "hiddenNeedle"\n', 'utf8')
    fs.writeFileSync(path.join(tmpDir, '.dotfile.js'), 'export const d = "hiddenNeedle"\n', 'utf8')
    fs.writeFileSync(path.join(tmpDir, 'visible.js'), 'export const v = "hiddenNeedle"\n', 'utf8')

    const globTool = getTool('glob_files')
    const grepTool = getTool('grep_search')
    const relCwd = path.relative(process.cwd(), tmpDir) || '.'

    const runCheck = async () => {
      const out = await globTool.run({ pattern: '**/*', cwd: relCwd }, {})
      const lines = out.split('\n').filter(Boolean)
      expect(lines.length).toBeGreaterThan(0)
      for (const line of lines) {
        expect(path.isAbsolute(line)).toBe(true)
      }
      expect(lines.some((l) => l.includes('.hidden'))).toBe(false)
      expect(lines.some((l) => l.endsWith('.dotfile.js'))).toBe(false)
      expect(lines).toContain(path.join(tmpDir, 'alpha.js'))

      const grepOut = await grepTool.run({ pattern: 'hiddenNeedle', cwd: relCwd }, {})
      expect(grepOut).toContain('visible.js')
      expect(grepOut).not.toContain('.hidden')
      expect(grepOut).not.toContain('.dotfile.js')
    }

    if (rustEngine.isCoreAvailable()) {
      await runCheck()
    }
    process.env.AETHER_CORE_BIN = ''
    await runCheck()
  })

  it('glob_files and grep_search include dist and gitignored files while skipping .git on both native and JS fallback', async () => {
    process.env.AETHER_DISABLE_RG = '1'
    fs.writeFileSync(path.join(tmpDir, '.gitignore'), '*.ignored\n', 'utf8')
    fs.mkdirSync(path.join(tmpDir, 'dist'), { recursive: true })
    fs.writeFileSync(path.join(tmpDir, 'dist', 'bundle.js'), 'export const b = "ignoredNeedle"\n', 'utf8')
    fs.writeFileSync(path.join(tmpDir, 'notes.ignored'), 'ignoredNeedle\n', 'utf8')
    fs.mkdirSync(path.join(tmpDir, '.git', 'objects'), { recursive: true })
    fs.writeFileSync(path.join(tmpDir, '.git', 'objects', 'fake'), 'ignoredNeedle\n', 'utf8')

    const globTool = getTool('glob_files')
    const grepTool = getTool('grep_search')

    const runCheck = async (expectNativeSpy) => {
      const grepSpy = expectNativeSpy ? vi.spyOn(rustEngine, 'grep') : null
      const globOut = await globTool.run({ pattern: '**/*', cwd: tmpDir }, {})
      expect(globOut).toContain(path.join(tmpDir, 'dist', 'bundle.js'))
      expect(globOut).toContain(path.join(tmpDir, 'notes.ignored'))
      expect(globOut).not.toContain('.git')

      const grepOut = await grepTool.run({ pattern: 'ignoredNeedle', cwd: tmpDir }, {})
      expect(grepOut).toContain(path.join('dist', 'bundle.js'))
      expect(grepOut).toContain('notes.ignored')
      expect(grepOut).not.toContain('.git')
      if (grepSpy) {
        expect(grepSpy).toHaveBeenCalledWith(expect.objectContaining({ includeIgnored: true, skipHidden: true }))
        grepSpy.mockRestore()
      }
    }

    if (rustEngine.isCoreAvailable()) {
      await runCheck(true)
    }
    process.env.AETHER_CORE_BIN = ''
    await runCheck(false)
  })

  it('rustEngine grep aligns column with trimmed preview in JS fallback and native', async () => {
    fs.writeFileSync(path.join(tmpDir, 'indent.txt'), '    indentedNeedle\n', 'utf8')
    fs.writeFileSync(path.join(tmpDir, 'bom.txt'), '\uFEFFbomNeedle\n', 'utf8')
    fs.writeFileSync(path.join(tmpDir, 'deep.txt'), `${' '.repeat(450)}deepNeedle\n`, 'utf8')
    const check = async () => {
      const res = await rustEngine.grep({ root: tmpDir, query: 'indentedNeedle', caseSensitive: true, extensions: ['.txt'] })
      expect(res.ok).toBe(true)
      const hit = res.matches.find((m) => m.path === 'indent.txt')
      expect(hit).toBeTruthy()
      expect(hit.text).toBe('indentedNeedle')
      expect(hit.column).toBe(1)

      const wsRes = await rustEngine.grep({ root: tmpDir, query: '  indentedNeedle', caseSensitive: true, extensions: ['.txt'] })
      const wsHit = wsRes.matches.find((m) => m.path === 'indent.txt')
      expect(wsHit).toBeTruthy()
      expect(wsHit.text).toBe('    indentedNeedle')
      expect(wsHit.column).toBe(3)

      const bomRes = await rustEngine.grep({ root: tmpDir, query: 'bomNeedle', caseSensitive: true, extensions: ['.txt'] })
      const bomHit = bomRes.matches.find((m) => m.path === 'bom.txt')
      expect(bomHit).toBeTruthy()
      expect(bomHit.text).toBe('bomNeedle')
      expect(bomHit.column).toBe(1)

      const deepRes = await rustEngine.grep({ root: tmpDir, query: '  deepNeedle', caseSensitive: true, extensions: ['.txt'] })
      const deepHit = deepRes.matches.find((m) => m.path === 'deep.txt')
      expect(deepHit).toBeTruthy()
      expect(deepHit.text).toBe('  deepNeedle')
      expect(deepHit.column).toBe(1)
    }

    if (rustEngine.isCoreAvailable()) {
      await check()
    }
    process.env.AETHER_CORE_BIN = ''
    await check()
  })

  it.skipIf(!rustEngine.isCoreAvailable())('prePushGuard downgrades short synthetic ghp_ fixtures to non-blocking review', async () => {
    const repo = makeTmpDir('aether-ppg-short-ghp-')
    try {
      execFileSync('git', ['init', '-q', repo])
      execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com'])
      execFileSync('git', ['-C', repo, 'config', 'user.name', 'Test User'])
      // 22 trailing chars (< 36 required by SECRET_DIFF_PATTERNS): must be review, not block.
      const shortGhp = ['ghp_', '1234567890abcdef123456'].join('')
      fs.writeFileSync(path.join(repo, 'fixture.js'), `const tok = "${shortGhp}"\n`, 'utf8')
      execFileSync('git', ['-C', repo, 'add', '.'])
      execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'init'])

      const res = await prePushGuard.inspectPushCommand('git push -u origin master', { cwd: repo })
      expect(res.ok).toBe(true)
      expect(res.summary.notes.some((n) => n.includes('github_token'))).toBe(true)
    } finally {
      fs.rmSync(repo, { recursive: true, force: true })
    }
  })

  it.skipIf(!rustEngine.isCoreAvailable())('prePushGuard downgrades non-PEM private_key marker comments to non-blocking review', async () => {
    const repo = makeTmpDir('aether-ppg-priv-comment-')
    try {
      execFileSync('git', ['init', '-q', repo])
      execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com'])
      execFileSync('git', ['-C', repo, 'config', 'user.name', 'Test User'])
      const markerLine = ['// checks for "', '-----BEGIN ', '" and "', 'PRIVATE KEY-----"'].join('')
      fs.writeFileSync(path.join(repo, 'comment.js'), `${markerLine}\n`, 'utf8')
      execFileSync('git', ['-C', repo, 'add', '.'])
      execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'init'])

      const res = await prePushGuard.inspectPushCommand('git push -u origin master', { cwd: repo })
      expect(res.ok).toBe(true)
      expect(res.summary.notes.some((n) => n.includes('private_key'))).toBe(true)
    } finally {
      fs.rmSync(repo, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')('glob_files matches Node fallback for POSIX backslash-escaped patterns', async () => {
    fs.writeFileSync(path.join(tmpDir, 'report?.txt'), 'literal question\n', 'utf8')
    fs.writeFileSync(path.join(tmpDir, 'report1.txt'), 'wildcard match\n', 'utf8')
    const globTool = getTool('glob_files')
    const nativeOut = await globTool.run({ pattern: 'report\\?.txt', cwd: tmpDir }, {})
    process.env.AETHER_CORE_BIN = ''
    const fallbackOut = await globTool.run({ pattern: 'report\\?.txt', cwd: tmpDir }, {})
    expect(nativeOut).toBe(fallbackOut)
  })

  it('findCoreBinary checks both resourcesPath/bin and resourcesPath/resources/bin', () => {
    const binName = process.platform === 'win32' ? 'aether-core.exe' : 'aether-core'
    const fakeRes = makeTmpDir('aether-res-bin-')
    const nestedBinDir = path.join(fakeRes, 'resources', 'bin')
    const nestedBin = path.join(nestedBinDir, binName)
    fs.mkdirSync(nestedBinDir, { recursive: true })
    fs.writeFileSync(nestedBin, 'stub', 'utf8')

    const proc = /** @type {any} */ (process)
    const prevResPath = proc.resourcesPath
    delete process.env.AETHER_CORE_BIN
    proc.resourcesPath = fakeRes
    try {
      expect(rustEngine.findCoreBinary()).toBe(nestedBin)
    } finally {
      proc.resourcesPath = prevResPath
      fs.rmSync(fakeRes, { recursive: true, force: true })
    }
  })
})
