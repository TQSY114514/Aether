// ─────────────────────────────────────────────────────────────────────────────
// lintTestRepair.test.js — 修复上下文窄化(desktop polish #3)
//
// 锁定: buildRepairContext 在有 changedFiles 时只注入命中相关文件的错误行;
// 无 changedFiles → 全量输出(向后兼容)。
// ─────────────────────────────────────────────────────────────────────────────
import { describe, it, expect } from 'vitest'
import { buildRepairContext, MAX_REPAIR_ROUNDS, runProjectTest, runProjectLint } from '../electron/llm/lintTestRepair'

const err = (kind = 'test', output = 'FAIL src/app.ts:12:34 error TS2322 type mismatch\nPASS src/other.ts\nsome unrelated line') => ({
  kind, command: 'npm test', output, exitCode: 1, timedOut: false,
})

describe('buildRepairContext', () => {
  it('returns null when there are no errors', () => {
    expect(buildRepairContext({ errors: [] })).toBeNull()
  })

  it('injects the full output without changedFiles (backward compat)', () => {
    const ctx = buildRepairContext({ errors: [err()], round: 1 })
    expect(ctx).toContain('FAIL src/app.ts')
    expect(ctx).toContain('some unrelated line')
  })

  it('narrows to lines mentioning changed files', () => {
    const ctx = buildRepairContext({ errors: [err()], round: 1, changedFiles: ['src/app.ts'] })
    expect(ctx).toContain('FAIL src/app.ts')
    expect(ctx).toContain('[仅显示与本次修改文件相关的错误: src/app.ts]')
    // 无关行被折叠
    expect(ctx).not.toContain('some unrelated line')
  })

  it('keeps the follow-up line after a hit (file:line:col + detail)', () => {
    const output = 'src/app.ts:12:34 - error TS2322\n  Type X is not assignable to Y\nnpm ERR! code 1'
    const ctx = buildRepairContext({ errors: [err('lint', output)], round: 1, changedFiles: ['src/app.ts'] })
    expect(ctx).toContain('Type X is not assignable to Y')
    expect(ctx).not.toContain('npm ERR')
  })

  it('handles multiple changed files and folds the rest', () => {
    const output = 'FAIL a.ts:1\nFAIL b.ts:2\nFAIL c.ts:3\nnoise line'
    const ctx = buildRepairContext({ errors: [err('test', output)], round: 2, changedFiles: ['a.ts', 'b.ts'] })
    expect(ctx).toContain('FAIL a.ts')
    expect(ctx).toContain('FAIL b.ts')
    expect(ctx).not.toContain('FAIL c.ts')
    expect(ctx).toContain('(省略')
  })

  it('reports when no error line hits the changed files', () => {
    const output = 'completely unrelated output\nmore noise'
    const ctx = buildRepairContext({ errors: [err('test', output)], round: 1, changedFiles: ['src/app.ts'] })
    expect(ctx).toContain('无命中修改文件的错误行')
  })

  it('caps changed-files list at 8 in the banner', () => {
    const files = Array.from({ length: 12 }, (_, i) => `f${i}.ts`)
    const ctx = buildRepairContext({ errors: [err()], round: 1, changedFiles: files })
    expect(ctx).toContain('f0.ts, f1.ts, f2.ts, f3.ts, f4.ts, f5.ts, f6.ts, f7.ts …')
  })

  it('includes round/maxRounds info', () => {
    const ctx = buildRepairContext({ errors: [err()], round: 2 })
    expect(ctx).toContain(`第 2/${MAX_REPAIR_ROUNDS} 轮修复`)
  })
})

describe('runProjectTest & runProjectLint argument validation', () => {
  it('blocks shell metacharacters and injections', async () => {
    const res1 = await runProjectTest(null, { cwd: __dirname, args: 'test; rm -rf /' })
    expect(res1.ok).toBe(false)
    expect(res1.error).toContain('shell metacharacters')

    const res2 = await runProjectTest(null, { cwd: __dirname, args: 'test && echo pwned' })
    expect(res2.ok).toBe(false)
    expect(res2.error).toContain('shell metacharacters')

    const res3 = await runProjectTest(null, { cwd: __dirname, args: 'test | cat' })
    expect(res3.ok).toBe(false)
    expect(res3.error).toContain('shell metacharacters')
  })

  it('allows quoted arguments such as --grep "test pattern"', async () => {
    // Should NOT be rejected with 'shell metacharacters'
    const res = await runProjectTest(null, { cwd: __dirname, args: '--grep "some test group"' })
    if (!res.ok) {
      expect(res.error).not.toContain('shell metacharacters')
    }
  })

  it('resolveWindowsPlan never interpolates PATH-resolved .cmd paths into cmdArgs (CodeQL #180)', async () => {
    const { createRequire } = await import('node:module')
    const req = createRequire(import.meta.url)
    const lspClient = req('../electron/context/lspClient')
    const { resolveWindowsPlan } = req('../electron/llm/lintTestRepair')
    const origResolve = lspClient.resolveCommandOnPath
    const origBuild = lspClient.buildSpawnInvocation
    const tainted = 'C:\\fake%PATH%&calc\\npm.cmd'
    lspClient.resolveCommandOnPath = () => tainted
    lspClient.buildSpawnInvocation = () => ({ file: 'cmd.exe', args: ['/c', tainted, 'test'] })
    try {
      const plan1 = resolveWindowsPlan('npm', ['test'])
      expect(plan1).toEqual({ kind: 'cmd', cmdArgs: ['npm', 'test'] })

      lspClient.buildSpawnInvocation = () => null
      const plan2 = resolveWindowsPlan('npm', ['test'])
      expect(plan2).toEqual({ kind: 'cmd', cmdArgs: ['npm', 'test'] })
    } finally {
      lspClient.resolveCommandOnPath = origResolve
      lspClient.buildSpawnInvocation = origBuild
    }
  })

  it('resolveTestCommand omits dynamic C# .sln targets so shell fallback never receives fs.readdirSync names (CodeQL #180)', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const { createRequire } = await import('node:module')
    const req = createRequire(import.meta.url)
    const { resolveToolchain } = req('../electron/languages/toolchain')
    const { resolveTestCommand } = req('../electron/llm/lintTestRepair')
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-cs-codeql-'))
    try {
      fs.writeFileSync(path.join(tmp, 'App.sln'), '', 'utf8')
      fs.writeFileSync(path.join(tmp, 'App.csproj'), '<Project></Project>', 'utf8')
      expect(resolveToolchain(tmp, { language: 'csharp' }).test).toBe('dotnet test App.sln')
      expect(resolveTestCommand(null, tmp, 'csharp')).toBe('dotnet test')
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('hasDotnetExplicitTarget skips option values and args after --, and findCsharpTarget rejects unsafe prefixes', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const { createRequire } = await import('node:module')
    const req = createRequire(import.meta.url)
    const { hasDotnetExplicitTarget, findCsharpTarget, splitArgs } = req('../electron/languages/toolchain')

    expect(hasDotnetExplicitTarget(splitArgs('--results-directory artifacts.csproj'))).toBe(false)
    expect(hasDotnetExplicitTarget(splitArgs('--logger trx -- --filter Foo.csproj'))).toBe(false)
    expect(hasDotnetExplicitTarget(splitArgs('--no-restore'))).toBe(false)
    expect(hasDotnetExplicitTarget(splitArgs('bin/Tests.dll'))).toBe(true)
    expect(hasDotnetExplicitTarget(splitArgs('--no-restore Custom.slnx'))).toBe(true)
    expect(hasDotnetExplicitTarget(splitArgs('tests/Unit'))).toBe(true)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-cs-safe-'))
    try {
      fs.writeFileSync(path.join(tmp, '-bad.sln'), '', 'utf8')
      fs.writeFileSync(path.join(tmp, 'foo..bar.sln'), '', 'utf8')
      fs.writeFileSync(path.join(tmp, 'My App.slnx'), '', 'utf8')
      fs.writeFileSync(path.join(tmp, 'App.csproj'), '<Project></Project>', 'utf8')
      expect(findCsharpTarget(tmp)).toBe('My App.slnx')
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('runToolchainCommand executes C# targets via separate argv and preserves explicit overrides', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const { createRequire } = await import('node:module')
    const req = createRequire(import.meta.url)
    const execMod = req('../electron/tools/exec')
    const origRunCommand = execMod.runCommand
    const origRunShellCommand = execMod.runShellCommand
    const calls = []
    execMod.runCommand = async (prog, args, opts) => {
      calls.push({ kind: 'direct', prog, args, opts })
      return { stdout: 'failed output', stderr: '', exitCode: 1, timedOut: false }
    }
    execMod.runShellCommand = async (cmd) => {
      calls.push({ kind: 'shell', cmd })
      return { stdout: '', stderr: '', exitCode: 1, timedOut: false }
    }
    const lintPath = req.resolve('../electron/llm/lintTestRepair')
    const savedLint = req.cache[lintPath]
    delete req.cache[lintPath]
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-cs-exec-'))
    try {
      fs.writeFileSync(path.join(tmp, 'App.sln'), '', 'utf8')
      fs.writeFileSync(path.join(tmp, 'App.csproj'), '<Project></Project>', 'utf8')
      const freshLint = req('../electron/llm/lintTestRepair')

      const res1 = await freshLint.runToolchainCommand('dotnet test --results-directory artifacts.csproj', tmp, 5000, 'csharp')
      expect(calls[0]).toMatchObject({ kind: 'direct', prog: 'dotnet', args: ['test', 'App.sln', '--results-directory', 'artifacts.csproj'] })
      expect(res1.command).toBe('dotnet test App.sln --results-directory artifacts.csproj')

      calls.length = 0
      const res2 = await freshLint.runToolchainCommand('dotnet test bin/Tests.dll', tmp, 5000, 'csharp', { allowAutoTarget: false })
      expect(calls[0]).toMatchObject({ kind: 'direct', prog: 'dotnet', args: ['test', 'bin/Tests.dll'] })
      expect(res2.command).toBe('dotnet test bin/Tests.dll')

      calls.length = 0
      const res3 = await freshLint.runProjectTest(null, { cwd: tmp, args: '--no-restore', timeoutMs: 5000 })
      expect(calls[0]).toMatchObject({ kind: 'direct', prog: 'dotnet', args: ['test', 'App.sln', '--no-restore'] })
      expect(res3.command).toBe('dotnet test App.sln --no-restore')
      expect(res3.suggestedRepairPrompt).toContain('dotnet test App.sln --no-restore')
    } finally {
      execMod.runCommand = origRunCommand
      execMod.runShellCommand = origRunShellCommand
      if (savedLint) req.cache[lintPath] = savedLint
      else delete req.cache[lintPath]
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('debugAgent.runDebugLoop checks expanded C# command with checkCommand before spawning dotnet', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const { createRequire } = await import('node:module')
    const req = createRequire(import.meta.url)
    const sandboxMod = req('../electron/tools/sandbox')
    const execMod = req('../electron/tools/exec')
    const origGetRoot = sandboxMod.getWorkspaceRoot
    const origCheck = sandboxMod.checkCommand
    const origRunCommand = execMod.runCommand
    const checked = []
    let spawned = 0
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-cs-dbg-'))
    sandboxMod.getWorkspaceRoot = () => tmp
    sandboxMod.checkCommand = (cmd) => {
      checked.push(cmd)
      if (cmd.includes('App.sln')) return { ok: false, reason: 'blocked expanded target' }
      return { ok: true }
    }
    execMod.runCommand = async () => {
      spawned++
      return { stdout: '', stderr: '', exitCode: 0, timedOut: false }
    }
    try {
      fs.writeFileSync(path.join(tmp, 'App.sln'), '', 'utf8')
      fs.writeFileSync(path.join(tmp, 'App.csproj'), '<Project></Project>', 'utf8')
      const { runDebugLoop } = req('../electron/llm/debugAgent')
      const res = await runDebugLoop({ maxCycles: 1 })
      expect(res.success).toBe(false)
      expect(res.error).toBe('blocked expanded target')
      expect(checked).toContain('dotnet test App.sln')
      expect(spawned).toBe(0)
    } finally {
      sandboxMod.getWorkspaceRoot = origGetRoot
      sandboxMod.checkCommand = origCheck
      execMod.runCommand = origRunCommand
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
