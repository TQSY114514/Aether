import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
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
  it('registers all 5 P0 language packs with concise promptHints and no deprecated golint', () => {
    const packs = registry.listPacks()
    expect(packs.map((p) => p.id)).toEqual(['node', 'python', 'go', 'rust', 'java'])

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
  it('detects each single-language P0 fixture accurately', () => {
    for (const name of ['node', 'python', 'go', 'rust', 'java']) {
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
