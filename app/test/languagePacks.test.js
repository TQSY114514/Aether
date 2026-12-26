import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, afterEach } from 'vitest'

import registry from '../electron/languages/registry'
import detect from '../electron/languages/detect'
import toolchain from '../electron/languages/toolchain'
import projectInstructions from '../electron/llm/projectInstructions'
import recipes from '../electron/recipes/registry'
import outputParsers from '../electron/languages/outputParsers'
import projectConfig from '../electron/config/projectConfig'
import lintTestRepair from '../electron/llm/lintTestRepair'
import lspClient from '../electron/context/lspClient'
import codebaseAnalyzer from '../electron/context/codebaseAnalyzer'
import symbolExtractor from '../electron/context/symbolExtractor'
import featureFlags from '../electron/featureFlags'
import toolRouter from '../electron/llm/toolRouter'

const cjsRequire = createRequire(import.meta.url)
const toolsRegistry = cjsRequire('../electron/tools/registry')
const sandbox = cjsRequire('../electron/tools/sandbox')

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const FIXTURES = path.join(__dirname, 'fixtures', 'languages')
const fixture = (name) => path.join(FIXTURES, name)

const tempDirs = []
function makeTempDir(prefix = 'aether-langpack-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeFile(dir, rel, content = '') {
  const full = path.join(dir, rel)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content, 'utf8')
  return full
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
  }
})

describe('languages/registry', () => {
  it('registers all 9 language packs with concise promptHints and no deprecated golint', () => {
    const packs = registry.listPacks()
    expect(packs.map((p) => p.id)).toEqual(['node', 'python', 'go', 'rust', 'java', 'cpp', 'csharp', 'ruby', 'php'])

    for (const pack of packs) {
      expect(pack.extensions.length).toBeGreaterThan(0)
      expect(pack.manifests.length).toBeGreaterThan(0)
      const hintLines = String(pack.promptHints || '').split(/\r?\n/).filter(Boolean)
      expect(hintLines.length, `${pack.id} promptHints lines`).toBeLessThanOrEqual(4)
      const allCmds = Object.values(pack.toolchain || {}).flat().join(' ')
      expect(allCmds, `${pack.id} must not use golint`).not.toMatch(/\bgolint\b/)
    }
  })

  it('resolves packs by id, extension, and manifest', () => {
    expect(registry.getPack('PYTHON')?.id).toBe('python')
    expect(registry.getPack('unknown')).toBeNull()
    expect(registry.getPackByExtension('src/app.tsx')?.id).toBe('node')
    expect(registry.getPackByExtension('.pyi')?.id).toBe('python')
    expect(registry.getPackByExtension('main.kt')?.id).toBe('java')
    expect(registry.getPackByManifest('Cargo.toml')?.id).toBe('rust')
    expect(registry.getPackByManifest('go.mod')?.id).toBe('go')
    expect(registry.getPackByManifest('README.md')).toBeNull()
  })

  it('aggregates sandbox allowlist, wrapper rules, dangerous patterns, LSP, and capabilities', () => {
    const allow = registry.getAllSandboxAllow()
    for (const cmd of ['pytest', 'uv', 'poetry', 'ruff', 'mvn', 'gradle', 'go', 'cargo']) {
      expect(allow).toContain(cmd)
    }

    const wrappers = registry.getAllWrappers()
    expect(wrappers.uv?.subcommandPrefix).toEqual(['run'])
    expect(wrappers.uv?.allowedTargets).toContain('pytest')
    expect(wrappers.poetry?.allowedTargets).toContain('ruff')
    expect(wrappers.pnpm?.subcommandPrefix).toEqual(['exec'])

    const dangerous = registry.getAllDangerousPatterns()
    const samples = ['npm publish', 'cargo publish', 'twine upload dist/*', 'mvn deploy', 'gradle publish']
    for (const s of samples) {
      expect(dangerous.some((d) => d.re.test(s)), `dangerous pattern for ${s}`).toBe(true)
    }

    const lspIds = registry.getAllLspLanguageIds()
    expect(lspIds['.ts']).toBe('typescript')
    expect(lspIds['.py']).toBe('python')
    expect(lspIds['.go']).toBe('go')
    expect(lspIds['.rs']).toBe('rust')
    expect(lspIds['.java']).toBe('java')
    expect(lspIds['.kt']).toBe('kotlin')

    const lspCandidates = registry.getAllLspCandidates()
    expect(lspCandidates.python[0].command).toBe('pyright-langserver')
    expect(lspCandidates.go[0].command).toBe('gopls')
    expect(lspCandidates.rust[0].command).toBe('rust-analyzer')
    expect(lspCandidates.java.map((c) => c.command)).toContain('jdtls')

    expect(registry.getAllInstallPrefixes()).toContain('go install')
    expect(registry.getAllTestRunnerKeys()).toContain('pytest')
    expect(registry.getAllBenignPatterns().length).toBeGreaterThan(0)
  })

  it('includes electron/languages/ in app/package.json files whitelist', () => {
    const pkgPath = path.resolve(__dirname, '..', 'package.json')
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
    expect(pkg.files).toContain('electron/languages/')
  })
})

describe('languages/detect', () => {
  it('detects each single-language fixture accurately (P0 + P2)', () => {
    for (const name of ['node', 'python', 'go', 'rust', 'java', 'cpp', 'csharp', 'ruby', 'php']) {
      const res = detect.detectWorkspaceLanguages(fixture(name))
      expect(res.languages[0]?.id, `${name} primary language`).toBe(name)
      expect(res.isMonorepo, `${name} isMonorepo`).toBe(false)
    }
  })

  it('detects all languages and marks monorepo fixture as monorepo', () => {
    const res = detect.detectWorkspaceLanguages(fixture('monorepo'))
    expect(res.isMonorepo).toBe(true)
    const ids = res.languages.map((l) => l.id)
    expect(ids).toContain('node')
    expect(ids).toContain('go')
    expect(ids).toContain('rust')
    expect(res.subprojects.some((s) => s.relRoot === 'crates/core' && s.language === 'rust')).toBe(true)
  })

  it('respects lockfile precedence and parses workspace manifests', () => {
    const dir = makeTempDir()
    writeFile(dir, 'package.json', JSON.stringify({ name: 'root' }))
    writeFile(dir, 'pnpm-lock.yaml', '')
    writeFile(dir, 'yarn.lock', '')
    writeFile(dir, 'pnpm-workspace.yaml', 'packages:\n  - "apps/*"\n')
    writeFile(dir, 'apps/web/package.json', JSON.stringify({ name: 'web' }))
    writeFile(dir, 'pyproject.toml', '[project]\nname="svc"\n')
    writeFile(dir, 'uv.lock', '')
    writeFile(dir, 'poetry.lock', '')
    writeFile(dir, 'go.work', 'go 1.22\nuse (\n  ./svc-go\n)\n')
    writeFile(dir, 'svc-go/go.mod', 'module ex/svc\n')

    const res = detect.detectWorkspaceLanguages(dir)
    const byId = Object.fromEntries(res.languages.map((l) => [l.id, l]))
    expect(byId.node.packageManager).toBe('pnpm')
    expect(byId.python.packageManager).toBe('uv')
    expect(res.isMonorepo).toBe(true)
    expect(res.subprojects.map((s) => s.relRoot)).toEqual(['apps/web', 'svc-go'])
  })

  it('findNearestManifest walks upward within stopRoot', () => {
    const dir = makeTempDir()
    writeFile(dir, 'package.json', '{}')
    writeFile(dir, 'services/api/go.mod', 'module ex/api\n')
    const nestedFile = writeFile(dir, 'services/api/internal/handler.go', 'package internal\n')

    const found = detect.findNearestManifest(nestedFile, dir)
    expect(found?.language).toBe('go')
    expect(found?.manifest).toBe('go.mod')
    expect(found?.dir).toBe(path.join(dir, 'services', 'api'))
  })

  it('returns empty results for unknown or missing directories', () => {
    const empty = makeTempDir()
    expect(detect.detectWorkspaceLanguages(empty).languages).toEqual([])
    expect(detect.detectPrimaryLanguage(empty)).toBeNull()
    expect(detect.detectWorkspaceLanguages(path.join(empty, 'nope')).languages).toEqual([])
  })
})

describe('languages/toolchain', () => {
  it('skips missing package.json lint scripts in node fixture', () => {
    const tc = toolchain.resolveToolchain(fixture('node'))
    expect(tc.language).toBe('node')
    expect(tc.test).toBe('npm test')
    expect(tc.lint).toBeNull()
  })

  it('uses go vet instead of golint in go fixture', () => {
    const tc = toolchain.resolveToolchain(fixture('go'))
    expect(tc.test).toBe('go test ./...')
    expect(tc.lint).toBe('go vet ./...')
  })

  it('prioritizes lockfile runner and falls back when binary is missing', () => {
    const dir = makeTempDir()
    writeFile(dir, 'pyproject.toml', '[project]\nname="app"\n')
    writeFile(dir, 'uv.lock', '')

    const staticTc = toolchain.resolveToolchain(dir, { language: 'python' })
    expect(staticTc.packageManager).toBe('uv')
    expect(staticTc.test).toBe('uv run pytest')
    expect(staticTc.lint).toBe('uv run ruff check')

    const fallbackTc = toolchain.resolveToolchain(dir, {
      language: 'python',
      commandExists: (prog) => prog === 'pytest' || prog === 'flake8',
    })
    expect(fallbackTc.test).toBe('pytest')
    expect(fallbackTc.lint).toBe('flake8')
  })

  it('filters maven vs gradle commands by actual manifest file', () => {
    const tc = toolchain.resolveToolchain(fixture('java'))
    expect(tc.packageManager).toBe('maven')
    expect(tc.test).toBe('mvn test')
    expect(tc.candidates.test).not.toContain('gradle test')
    expect(tc.candidates.test).not.toContain('./gradlew test')
  })

  it('resolves language-specific test paths including TS detection', () => {
    const tsDir = makeTempDir()
    writeFile(tsDir, 'package.json', '{}')
    writeFile(tsDir, 'tsconfig.json', '{}')

    expect(toolchain.resolveTestPath(fixture('node'), 'node', 'foo')).toBe(path.join(fixture('node'), 'test', 'foo.test.js'))
    expect(toolchain.resolveTestPath(tsDir, 'node', 'foo')).toBe(path.join(tsDir, 'test', 'foo.test.ts'))
    expect(toolchain.resolveTestPath(fixture('python'), 'python', 'foo')).toBe(path.join(fixture('python'), 'tests', 'test_foo.py'))
    expect(toolchain.resolveTestPath(fixture('go'), 'go', 'foo')).toBe(path.join(fixture('go'), 'foo_test.go'))
    expect(toolchain.resolveTestPath(fixture('rust'), 'rust', 'foo')).toBe(path.join(fixture('rust'), 'tests', 'foo.rs'))
    expect(toolchain.resolveTestPath(fixture('java'), 'java', 'foo_bar')).toBe(path.join(fixture('java'), 'src', 'test', 'java', 'FooBarTest.java'))
  })
})

describe('P0-3: static <workspace_toolchain> injection & recipes', () => {
  it('injects concise static <workspace_toolchain> for python and monorepo fixtures', () => {
    const pyBlock = projectInstructions.buildWorkspaceToolchainBlock(fixture('python'))
    expect(pyBlock).toContain('<workspace_toolchain>')
    expect(pyBlock).toContain('</workspace_toolchain>')
    expect(pyBlock).toContain('python')
    expect(pyBlock).toContain('pytest')
    expect(pyBlock.length).toBeLessThanOrEqual(960)

    const ctxMsg = projectInstructions.buildProjectContextMessage(fixture('python'))
    expect(ctxMsg?.content).toContain('<workspace_toolchain>')

    const monoBlock = projectInstructions.buildWorkspaceToolchainBlock(fixture('monorepo'))
    expect(monoBlock).toContain('monorepo: true')
    expect(monoBlock).toContain('crates/core [rust]')
    expect(monoBlock.length).toBeLessThanOrEqual(960)
  })

  it('official recipes reference <workspace_toolchain> instead of hardcoding npm test / vitest', () => {
    const fix = recipes.getRecipe('fix-failing-tests')
    const gen = recipes.getRecipe('generate-unit-tests')
    const dep = recipes.getRecipe('dependency-upgrade-check')
    expect(fix.prompt).toContain('<workspace_toolchain>')
    expect(fix.prompt).not.toMatch(/npm test|pytest|vitest/)
    expect(gen.prompt).toContain('<workspace_toolchain>')
    expect(gen.prompt).not.toMatch(/vitest|jest/)
    expect(dep.prompt).toContain('<workspace_toolchain>')
  })
})

describe('P0 closeout: outputParsers & .aether/config.json toolchain override', () => {
  it('parses structured diagnostics for TS, Python, Go, Rust, and Java', () => {
    const ts = outputParsers.parseDiagnostics('src/app.ts(12,34): error TS2322: Type string is not assignable', 'node')
    expect(ts[0]).toMatchObject({ file: 'src/app.ts', line: 12, col: 34, severity: 'error' })

    const py = outputParsers.parseDiagnostics('src/main.py:8:4: F401 unused import os\n  File "tests/test_a.py", line 14, in test_foo\n    assert 1 == 2', 'python')
    expect(py.some((d) => d.file === 'src/main.py' && d.line === 8 && d.col === 4)).toBe(true)
    expect(py.some((d) => d.file === 'tests/test_a.py' && d.line === 14)).toBe(true)

    const go = outputParsers.parseDiagnostics('    math_test.go:15: got 2, want 3', 'go')
    expect(go[0]).toMatchObject({ file: 'math_test.go', line: 15, severity: 'error' })

    const rust = outputParsers.parseDiagnostics('error[E0308]: mismatched types\n --> src/lib.rs:9:5', 'rust')
    expect(rust[0]).toMatchObject({ file: 'src/lib.rs', line: 9, col: 5, severity: 'error' })
    expect(rust[0].message).toContain('mismatched types')

    const java = outputParsers.parseDiagnostics('[ERROR] src/App.java:[12,5] cannot find symbol', 'java')
    expect(java[0]).toMatchObject({ file: 'src/App.java', line: 12, col: 5, severity: 'error' })
  })

  it('respects override order: db setting > trusted .aether/config.json toolchain > pack default', () => {
    const dir = makeTempDir()
    writeFile(dir, 'package.json', JSON.stringify({ name: 't', scripts: { test: 'node --test', lint: 'eslint .' } }))
    writeFile(dir, '.aether/config.json', JSON.stringify({ toolchain: { test: 'pnpm test:unit', lint: 'biome check .' } }))
    projectConfig.invalidateProjectConfigCache(dir)

    expect(projectConfig.loadProjectConfig(dir).toolchain).toEqual({
      test: 'pnpm test:unit',
      lint: 'biome check .',
      format: null,
      typecheck: null,
      build: null,
    })

    // Untrusted workspace ignores repo-supplied toolchain overrides.
    expect(lintTestRepair.resolveTestCommand(null, dir, 'node')).toBe('npm test')
    expect(lintTestRepair.resolveLintCommand(null, dir, 'node')).toBe('npm run lint')

    // Trusted workspace applies .aether/config.json overrides unless DB setting wins.
    const trustedDb = {
      getSetting: (k) => (k === 'trusted_workspaces' ? JSON.stringify([dir]) : null),
    }
    expect(lintTestRepair.resolveTestCommand(trustedDb, dir, 'node')).toBe('pnpm test:unit')
    expect(lintTestRepair.resolveLintCommand(trustedDb, dir, 'node')).toBe('biome check .')

    const dbWithOverride = {
      getSetting: (k) => {
        if (k === 'trusted_workspaces') return JSON.stringify([dir])
        if (k === 'test_command') return 'custom-runner test'
        return null
      },
    }
    expect(lintTestRepair.resolveTestCommand(dbWithOverride, dir, 'node')).toBe('custom-runner test')
    expect(lintTestRepair.resolveLintCommand(dbWithOverride, dir, 'node')).toBe('biome check .')
  })

  it('handles PR #170 review regressions for plain JS/Python, settings.gradle, go.work, and deduplication', () => {
    // Plain JS without tsconfig/typescript dep must not advertise tsc --noEmit.
    const nodeTc = toolchain.resolveToolchain(fixture('node'), { language: 'node' })
    expect(nodeTc.typecheck).toBeNull()

    // Plain Python without lockfile prefers bare pytest/ruff over unrelated uv/poetry.
    const pyDir = makeTempDir()
    writeFile(pyDir, 'pyproject.toml', '[project]\nname="plain"\n')
    const pyTc = toolchain.resolveToolchain(pyDir, { language: 'python' })
    expect(pyTc.test).toBe('pytest')
    expect(pyTc.lint).toBe('ruff check')

    // settings.gradle-only root still exposes gradle test.
    const gradleDir = makeTempDir()
    writeFile(gradleDir, 'settings.gradle', 'rootProject.name = "multi"\n')
    const javaTc = toolchain.resolveToolchain(gradleDir, { language: 'java' })
    expect(javaTc.test).toBe('gradle test')

    // go.work without root go.mod skips bare `go test ./...`.
    const goWorkDir = makeTempDir()
    writeFile(goWorkDir, 'go.work', 'go 1.22\nuse (\n  ./mod-a\n)\nuse ./mod-a\nuse ./mod-b\n')
    writeFile(goWorkDir, 'mod-a/go.mod', 'module ex/a\n')
    writeFile(goWorkDir, 'mod-b/go.mod', 'module ex/b\n')
    const goWorkDetect = detect.detectWorkspaceLanguages(goWorkDir)
    expect(goWorkDetect.subprojects.map((s) => s.relRoot)).toEqual(['mod-a', 'mod-b'])
    const goWorkTc = toolchain.resolveToolchain(goWorkDir, { language: 'go' })
    expect(goWorkTc.test).toBeNull()
  })
})

describe('P1-1 & P1-2: LSP config/candidates & polyglot codebaseAnalyzer', () => {
  it('exposes LSP languageIds, server candidates, and install hints for extended languages', () => {
    expect(lspClient.LSP_LANGUAGE_IDS['.cs']).toBe('csharp')
    expect(lspClient.LSP_LANGUAGE_IDS['.cpp']).toBe('cpp')
    expect(lspClient.LSP_LANGUAGE_IDS['.rb']).toBe('ruby')
    expect(lspClient.LSP_LANGUAGE_IDS['.php']).toBe('php')
    expect(lspClient.LSP_LANGUAGE_IDS['.dart']).toBe('dart')
    expect(lspClient.LSP_LANGUAGE_IDS['.sh']).toBe('shellscript')

    expect(lspClient.getServerCandidates('java').map((c) => c.command)).toEqual(['jdtls'])
    expect(lspClient.getServerCandidates('kotlin').map((c) => c.command)).toEqual(['kotlin-language-server'])
    expect(lspClient.getServerCandidates('csharp')[0].command).toBe('csharp-ls')
    expect(lspClient.getServerCandidates('cpp')[0].command).toBe('clangd')
    expect(lspClient.getInstallHint('go')).toContain('gopls')
    expect(lspClient.getInstallHint('ruby')).toContain('solargraph')
  })

  it('normalizes valid .aether/config.json lsp overrides and drops malformed entries', () => {
    const dir = makeTempDir()
    writeFile(dir, '.aether/config.json', JSON.stringify({
      lsp: {
        python: { command: 'basedpyright-langserver', args: ['--stdio'] },
        bad: { command: 'cmd\ninjected', args: [] },
        empty: { command: '   ' },
      },
    }))
    projectConfig.invalidateProjectConfigCache(dir)
    const cfg = projectConfig.loadProjectConfig(dir)
    expect(cfg.lsp).toEqual({
      python: { command: 'basedpyright-langserver', args: ['--stdio'] },
    })
  })

  it('codebaseAnalyzer detects non-Node frameworks and entry points', () => {
    const goDir = makeTempDir()
    writeFile(goDir, 'go.mod', 'module ex\nrequire github.com/gin-gonic/gin v1.10.0\n')
    writeFile(goDir, 'main.go', 'package main\n')
    expect(codebaseAnalyzer.detectFrameworks(goDir).map((f) => f.framework)).toContain('gin')
    expect(codebaseAnalyzer.detectEntryPoints(goDir, []).map((e) => e.file)).toContain('main.go')

    const rsDir = makeTempDir()
    writeFile(rsDir, 'Cargo.toml', '[dependencies]\naxum = "0.7"\n')
    expect(codebaseAnalyzer.detectFrameworks(rsDir).map((f) => f.framework)).toContain('axum')

    const csDir = makeTempDir()
    writeFile(csDir, 'Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>')
    expect(codebaseAnalyzer.detectFrameworks(csDir).map((f) => f.framework)).toContain('aspnet')

    const rbDir = makeTempDir()
    writeFile(rbDir, 'Gemfile', "gem 'rails', '~> 7.1'\n")
    expect(codebaseAnalyzer.detectFrameworks(rbDir).map((f) => f.framework)).toContain('rails')

    const phpDir = makeTempDir()
    writeFile(phpDir, 'composer.json', '{"require":{"laravel/framework":"^11.0"}}')
    expect(codebaseAnalyzer.detectFrameworks(phpDir).map((f) => f.framework)).toContain('laravel')
  })
})

describe('P1-3 & P1-4: polyglot bridge extended tools & symbolExtractor indented methods', () => {
  // Minimal valid WASM module exporting `(func (export "add") (param i32 i32) (result i32) local.get 0 local.get 1 i32.add)`
  const WASM_ADD = Buffer.from([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    0x01, 0x07, 0x01, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f,
    0x03, 0x02, 0x01, 0x00,
    0x07, 0x07, 0x01, 0x03, 0x61, 0x64, 0x64, 0x00, 0x00,
    0x0a, 0x09, 0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x6a, 0x0b,
  ])

  it('symbolExtractor extracts indented Java class methods and Rust impl methods', () => {
    const javaSrc = `public class Calc {\n  public static int add(int a, int b) {\n    if (a == 0) { return b; }\n    return a + b;\n  }\n}\n`
    const jRes = symbolExtractor.extractFile('Calc.java', javaSrc)
    expect(jRes.symbols).toEqual(['Calc', 'add'])

    const rustSrc = `pub struct Counter;\nimpl Counter {\n  pub fn new() -> Self { Self }\n  fn value(&self) -> i32 { 0 }\n}\n`
    const rRes = symbolExtractor.extractFile('counter.rs', rustSrc)
    expect(rRes.symbols).toEqual(['Counter', 'new', 'value'])

    const javaCalls = `public class Flow {\n  public int run() {\n    return compute();\n    throw failure();\n  }\n}\n`
    const cRes = symbolExtractor.extractFile('Flow.java', javaCalls)
    expect(cRes.symbols).toEqual(['Flow', 'run'])
  })

  it('registers bridge tools outside CORE_10_TOOLS, gates all 3 with default-off flags, and hides them when disabled', async () => {
    for (const name of ['python_exec', 'wasm_plugin_run', 'gateway_sidecar']) {
      const tool = toolsRegistry.getTool(name)
      expect(tool, `${name} registered`).toBeTruthy()
      expect(tool.risk).toBe('dangerous')
      expect(toolRouter.CORE_10_SET.has(name)).toBe(false)
    }

    for (const flag of ['gateway.sidecar', 'bridge.python', 'bridge.wasm']) {
      expect(featureFlags.has(flag)).toBe(true)
      expect(featureFlags.isEnabled(null, flag)).toBe(false)
    }

    const callExt = toolsRegistry.getTool('call_extended_tool')
    for (const [name, args] of [
      ['gateway_sidecar', { action: 'status' }],
      ['python_exec', { code: 'print(1)' }],
      ['wasm_plugin_run', { module: 'a.wasm', exportName: 'add' }],
    ]) {
      const blocked = await callExt.run({ tool_name: name, arguments: args }, { db: null })
      expect(blocked, `${name} blocked when flag off`).toContain('[BLOCKED]')
    }

    // `stop` must remain allowed even after disabling `gateway.sidecar` so running sidecars can be shut down.
    const stopRes = await callExt.run({ tool_name: 'gateway_sidecar', arguments: { action: 'stop' } }, { db: null })
    expect(stopRes).not.toContain('[BLOCKED]')
    expect(JSON.parse(stopRes).ok).toBe(true)

    const payloadNames = toolsRegistry.toolsPayload('act', { db: null }).map((t) => t.function.name)
    expect(payloadNames).not.toContain('python_exec')
    expect(payloadNames).not.toContain('wasm_plugin_run')
    expect(payloadNames).not.toContain('gateway_sidecar')

    const mcpManager = cjsRequire('../electron/mcp/manager')
    const mergedNames = mcpManager.getMergedToolsPayload('act', { db: null }).map((t) => t.function.name)
    expect(mergedNames).not.toContain('python_exec')
    expect(mergedNames).not.toContain('wasm_plugin_run')
    expect(mergedNames).not.toContain('gateway_sidecar')
  })

  it('wasm_plugin_run executes manifest-declared plugin when enabled and rejects undeclared export or escape', async () => {
    const ws = makeTempDir()
    const prevWs = sandbox.getWorkspaceRoot()
    sandbox.setWorkspaceRoot(ws)
    const db = { getSetting: (k) => (k === 'feature_flag.bridge.wasm' ? '1' : null) }
    try {
      const pluginsDir = path.join(ws, '.aether', 'plugins')
      fs.mkdirSync(pluginsDir, { recursive: true })
      fs.writeFileSync(path.join(pluginsDir, 'calc.wasm'), WASM_ADD)
      fs.writeFileSync(path.join(pluginsDir, 'calc.json'), JSON.stringify({ exports: ['add'] }))

      const wasmTool = toolsRegistry.getTool('wasm_plugin_run')
      const okRaw = await wasmTool.run({ module: 'calc.wasm', exportName: 'add', args: [19, 23] }, { db })
      const okRes = JSON.parse(okRaw)
      expect(okRes.ok).toBe(true)
      expect(okRes.value).toBe(42)

      const badExport = JSON.parse(await wasmTool.run({ module: 'calc.wasm', exportName: 'secret', args: [] }, { db }))
      expect(badExport.ok).toBe(false)

      const escape = JSON.parse(await wasmTool.run({ module: '../../outside.wasm', exportName: 'add', args: [] }, { db }))
      expect(escape.ok).toBe(false)
    } finally {
      sandbox.setWorkspaceRoot(prevWs)
    }
  })

  it('python_exec enforces flag, workspace containment, and Docker refusal', async () => {
    const ws = makeTempDir()
    const outside = makeTempDir()
    const prevWs = sandbox.getWorkspaceRoot()
    sandbox.setWorkspaceRoot(ws)
    const db = { getSetting: (k) => (k === 'feature_flag.bridge.python' ? '1' : null) }
    const dockerDb = {
      getSetting: (k) => {
        if (k === 'feature_flag.bridge.python') return '1'
        if (k === 'feature_flag.exec.docker.defaultForAuto') return '1'
        return null
      },
    }
    try {
      const pyTool = toolsRegistry.getTool('python_exec')
      const empty = JSON.parse(await pyTool.run({ code: '   ' }, { db }))
      expect(empty.ok).toBe(false)
      expect(empty.error).toBe('code is required')

      const escaped = JSON.parse(await pyTool.run({ code: 'print(1)', cwd: outside }, { db, agentMode: 'act' }))
      expect(escaped.ok).toBe(false)
      expect(escaped.error).toContain('outside workspace')

      const dockerRefused = JSON.parse(await pyTool.run({ code: 'print(1)' }, { db: dockerDb, agentMode: 'auto' }))
      expect(dockerRefused.ok).toBe(false)
      expect(dockerRefused.error).toMatch(/docker/i)
    } finally {
      sandbox.setWorkspaceRoot(prevWs)
    }
  })

  it('handles PR #171 regressions: lsp EXTS_TO_LANG, django prose, Java packaged entry, PHP + Makefile', () => {
    expect(lspClient.extToLanguage('a.csx')).toBe('csharp')
    expect(lspClient.extToLanguage('Rakefile.rake')).toBe('ruby')
    expect(lspClient.extToLanguage('view.phtml')).toBe('php')

    const prosePy = makeTempDir()
    writeFile(prosePy, 'pyproject.toml', '[project]\nname = "tool"\ndescription = "Inspired by django"\n# django\n')
    expect(codebaseAnalyzer.detectFrameworks(prosePy)).toEqual([])

    const springDir = makeTempDir()
    writeFile(springDir, 'pom.xml', '<dependency>spring-boot-starter</dependency>')
    writeFile(springDir, 'src/main/java/com/example/Application.java', 'public class Application {}')
    expect(codebaseAnalyzer.detectEntryPoints(springDir, []).map((e) => e.file)).toContain('src/main/java/com/example/Application.java')

    const phpMake = makeTempDir()
    writeFile(phpMake, 'composer.json', '{"require":{"php":">=8.2"}}')
    writeFile(phpMake, 'Makefile', 'test:\n\tphpunit\n')
    writeFile(phpMake, 'src/App.php', '<?php\n')
    expect(detect.detectWorkspaceLanguages(phpMake).languages[0]?.id).toBe('php')

    // Round-2 Greptile fixes: pnpm member lockfile inheritance, gradlew preference, C# sln target, go.work quoted spaces.
    const pnpmMono = makeTempDir()
    writeFile(pnpmMono, 'pnpm-lock.yaml', '')
    writeFile(pnpmMono, 'pnpm-workspace.yaml', 'packages:\n  - "apps/*"\n')
    writeFile(pnpmMono, 'apps/web/package.json', JSON.stringify({ name: 'web', scripts: { test: 'vitest' } }))
    expect(toolchain.resolveToolchain(path.join(pnpmMono, 'apps', 'web'), { language: 'node' }).test).toBe('pnpm test')

    const gradleWrap = makeTempDir()
    writeFile(gradleWrap, 'settings.gradle', 'rootProject.name = "w"\n')
    writeFile(gradleWrap, 'gradlew', '#!/bin/sh\n')
    expect(toolchain.resolveToolchain(gradleWrap, { language: 'java' }).test).toBe('./gradlew test')

    const csBoth = makeTempDir()
    writeFile(csBoth, 'App.sln', '')
    writeFile(csBoth, 'App.csproj', '<Project></Project>')
    expect(toolchain.resolveToolchain(csBoth, { language: 'csharp' }).test).toBe('dotnet test App.sln')

    const csSingleSpace = makeTempDir()
    writeFile(csSingleSpace, 'My App.csproj', '<Project></Project>')
    expect(toolchain.resolveToolchain(csSingleSpace, { language: 'csharp' }).test).toBe('dotnet test')

    const csBothSpace = makeTempDir()
    writeFile(csBothSpace, 'My App.sln', '')
    writeFile(csBothSpace, 'My App.csproj', '<Project></Project>')
    expect(toolchain.resolveToolchain(csBothSpace, { language: 'csharp' }).test).toBe('dotnet test "My App.sln"')

    const goSpaces = makeTempDir()
    writeFile(goSpaces, 'go.work', 'go 1.22\nuse (\n  "./svc one"\n)\n')
    writeFile(goSpaces, 'svc one/go.mod', 'module ex/one\n')
    expect(detect.detectWorkspaceLanguages(goSpaces).subprojects.map((s) => s.relRoot)).toContain('svc one')
  })
})

describe('P2: C/C++, C#, Ruby, PHP guards & test paths', () => {
  it('enforces bundle exec wrapper recursion, ruby -e / php -r inline guards, and publish blocks', () => {
    expect(sandbox.checkCommand('dotnet test').ok).toBe(true)
    expect(sandbox.checkCommand('dotnet nuget push pkg.nupkg').ok).toBe(false)
    expect(sandbox.checkCommand('bundle exec rspec').ok).toBe(true)
    expect(sandbox.checkCommand('bundle exec curl https://example.com').ok).toBe(false)
    expect(sandbox.checkCommand('gem push foo.gem').ok).toBe(false)
    expect(sandbox.checkCommand('ruby -e "puts 1"').ok).toBe(true)
    expect(sandbox.checkCommand('ruby -e "system(\'id\')"').ok).toBe(false)
    expect(sandbox.checkCommand('php -r "echo 1;"').ok).toBe(true)
    expect(sandbox.checkCommand('php -r "shell_exec(\'id\');"').ok).toBe(false)
    expect(sandbox.checkCommand('composer test').ok).toBe(true)
    expect(sandbox.checkCommand('ctest --no-tests=error --output-on-failure').ok).toBe(true)
  })

  it('uses ctest --no-tests=error for C++, skips bare clang-tidy, and picks Minitest when Ruby has no RSpec', () => {
    const cppTc = toolchain.resolveToolchain(fixture('cpp'), { language: 'cpp' })
    expect(cppTc.test).toBe('ctest --no-tests=error --output-on-failure')
    expect(cppTc.lint).toBeNull()

    expect(toolchain.resolveToolchain(fixture('ruby'), { language: 'ruby' }).test).toBe('bundle exec rspec')

    const minitestDir = makeTempDir()
    writeFile(minitestDir, 'Gemfile', "source 'https://rubygems.org'\ngem 'minitest'\n")
    writeFile(minitestDir, 'Gemfile.lock', '')
    expect(toolchain.resolveToolchain(minitestDir, { language: 'ruby' }).test).toBe('bundle exec rake test')
  })

  it('resolves P2 test paths and manifestExtensions lookup', () => {
    expect(registry.getPackByManifest('MyApp.csproj')?.id).toBe('csharp')
    expect(toolchain.resolveTestPath(fixture('cpp'), 'cpp', 'math')).toBe(path.join(fixture('cpp'), 'tests', 'test_math.cpp'))
    expect(toolchain.resolveTestPath(fixture('csharp'), 'csharp', 'math_ops')).toBe(path.join(fixture('csharp'), 'tests', 'MathOpsTests.cs'))
    expect(toolchain.resolveTestPath(fixture('ruby'), 'ruby', 'math_ops')).toBe(path.join(fixture('ruby'), 'spec', 'math_ops_spec.rb'))
    expect(toolchain.resolveTestPath(fixture('php'), 'php', 'math_ops')).toBe(path.join(fixture('php'), 'tests', 'MathOpsTest.php'))
  })
})
