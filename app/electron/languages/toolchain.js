'use strict'

/**
 * Toolchain command resolver built on top of the Language Pack Registry.
 * Resolves test / lint / format / typecheck / build commands using lockfile
 * priority, package.json script checks (skips missing scripts), and optional
 * binary availability probing.
 *
 * Strictly zero-dependency, Electron-free plain CommonJS.
 */

const fs = require('fs')
const path = require('path')
const { getPack } = require('./registry')
const { detectWorkspaceLanguages } = require('./detect')

function existsFile(p) {
  try {
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

function readPackageJson(rootDir) {
  try {
    const raw = fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function readComposerJson(rootDir) {
  try {
    const raw = fs.readFileSync(path.join(rootDir, 'composer.json'), 'utf8')
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function getProgramToken(cmd) {
  const trimmed = String(cmd || '').trim()
  if (!trimmed) return ''
  return trimmed.split(/\s+/)[0]
}

/**
 * Filter / validate Node package manager script commands against package.json.
 * Returns false if a script command references a missing script or npm's
 * placeholder "no test specified" script.
 */
function isNodeScriptPresent(cmd, pkg, { hasBunLock = false } = {}) {
  const trimmed = String(cmd || '').trim()
  if (!pkg) return trimmed === 'bun test' && hasBunLock
  // `bun test` has a built-in runner even without scripts.test when inside a Node/Bun project.
  if (trimmed === 'bun test') return true
  const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {}

  // `<pm> test` or `npm run test`
  if (/^(?:npm|pnpm|yarn)\s+test$/.test(trimmed) || trimmed === 'npm run test') {
    const t = scripts.test
    if (!t || typeof t !== 'string') return false
    if (/no test specified/i.test(t)) return false
    return true
  }

  // `<pm> run <name>` or `yarn <name>`
  const runMatch = trimmed.match(/^(?:npm|pnpm|yarn|bun)\s+run\s+([^\s]+)/)
  if (runMatch) {
    return typeof scripts[runMatch[1]] === 'string' && scripts[runMatch[1]].trim().length > 0
  }

  const yarnDirect = trimmed.match(/^yarn\s+(lint|build|format|typecheck)$/)
  if (yarnDirect) {
    return typeof scripts[yarnDirect[1]] === 'string' && scripts[yarnDirect[1]].trim().length > 0
  }

  return true
}

/**
 * Reorder candidate commands so commands matching the detected packageManager
 * come first, without dropping valid fallbacks.
 */
function prioritizeByManager(candidates, packageManager, packId) {
  const list = Array.isArray(candidates) ? candidates.slice() : []
  if (!packageManager || list.length <= 1) return list

  const pmLower = String(packageManager).toLowerCase()
  const matchesManager = (cmd) => {
    const low = cmd.toLowerCase()
    if (packId === 'node') {
      if (pmLower === 'pnpm') return low.startsWith('pnpm ')
      if (pmLower === 'yarn') return low.startsWith('yarn ')
      if (pmLower === 'bun') return low.startsWith('bun ')
      if (pmLower === 'npm') return low.startsWith('npm ') || low.startsWith('npx ')
    }
    if (packId === 'python') {
      if (pmLower === 'uv') return low.startsWith('uv run ')
      if (pmLower === 'poetry') return low.startsWith('poetry run ')
      if (pmLower === 'pipenv') return low.startsWith('pipenv run ')
    }
    if (packId === 'java') {
      if (pmLower === 'maven') return low.startsWith('mvn ')
      if (pmLower === 'gradle') return low.startsWith('gradle ') || low.startsWith('./gradlew ')
    }
    return getProgramToken(low) === pmLower
  }

  const preferred = list.filter(matchesManager)
  const rest = list.filter((c) => !matchesManager(c))
  return [...preferred, ...rest]
}

function detectPackageManagerForPack(rootDir, pack) {
  const lockfiles = pack.lockfiles || {}
  for (const [fileName, manager] of Object.entries(lockfiles)) {
    if (existsFile(path.join(rootDir, fileName))) return manager
  }
  // In pnpm/yarn/bun monorepos, member directories inherit the workspace root lockfile
  // ONLY when the ancestor actually declares a workspace (prevents inheriting stray lockfiles).
  if (pack.id === 'node') {
    let cur = path.dirname(path.resolve(rootDir))
    for (let i = 0; i < 4; i++) {
      let isWsRoot = existsFile(path.join(cur, 'pnpm-workspace.yaml'))
      if (!isWsRoot) {
        const parentPkg = readPackageJson(cur)
        isWsRoot = Boolean(parentPkg && parentPkg.workspaces)
      }
      if (isWsRoot) {
        for (const [fileName, manager] of Object.entries(lockfiles)) {
          if (existsFile(path.join(cur, fileName))) return manager
        }
      }
      const parent = path.dirname(cur)
      if (parent === cur) break
      cur = parent
    }
    return 'npm'
  }
  return null
}

function findCsharpTarget(rootDir) {
  try {
    const safeNameRe = /^[\p{L}\p{N}_][\p{L}\p{N}_.\- ]*\.(?:sln|slnx|csproj)$/iu
    const entries = fs.readdirSync(rootDir, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => e.name)
    const isSafe = (n) => safeNameRe.test(n) && !n.includes('..') && !/\s\.(?:sln|slnx|csproj)$/i.test(n)
    const slns = entries.filter((n) => /\.(?:sln|slnx)$/i.test(n))
    const csprojs = entries.filter((n) => n.toLowerCase().endsWith('.csproj'))
    // Only pass an explicit target when both .sln/.slnx and .csproj coexist (avoids MSB1011).
    let picked = null
    if (slns.length > 0 && csprojs.length > 0) picked = slns.find(isSafe) || null
    else if (slns.length > 1) picked = slns.find(isSafe) || null
    else if (csprojs.length > 1) picked = csprojs.find(isSafe) || null
    return picked
  } catch {}
  return null
}

// Split an argument tail into tokens without prepending a fake program name.
function splitArgs(str) {
  const parts = String(str || '').match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || []
  return parts.map((a) => a.replace(/^["']|["']$/g, ''))
}

const DOTNET_VALUE_OPTIONS = new Set([
  '-a', '--arch',
  '--artifacts-path',
  '--blame-hang-dump-type',
  '--blame-hang-timeout',
  '-c', '--configuration',
  '-d', '--diag',
  '-e', '--environment',
  '-f', '--framework',
  '--filter',
  '-l', '--logger',
  '--maxcpucount',
  '-o', '--output',
  '--os',
  '-p', '--property',
  '-r', '--results-directory', '--runtime',
  '-s', '--settings', '--source',
  '--test-adapter-path',
  '-v', '--verbosity',
  '--collect',
])

// True when `dotnet test|build` args include a positional target before `--`.
// Skips option flags and their values so e.g. `--results-directory artifacts.csproj`
// is not mistaken for a project target.
function hasDotnetExplicitTarget(args) {
  const list = Array.isArray(args) ? args : []
  for (let i = 0; i < list.length; i++) {
    const tok = String(list[i] ?? '')
    if (tok === '--') break
    if (!tok) continue
    if (tok.startsWith('-')) {
      if (!tok.includes('=') && DOTNET_VALUE_OPTIONS.has(tok.toLowerCase())) {
        i++
      }
      continue
    }
    return true
  }
  return false
}

function formatDotnetCommand(sub, argv) {
  const quote = (a) => (/\s/.test(a) ? `"${a}"` : a)
  const parts = Array.isArray(argv) ? argv : [sub]
  return ['dotnet', ...parts.map((a) => quote(String(a)))].join(' ')
}

/**
 * Filter a list of candidate commands by manifest scripts and optional PATH probe.
 * @param {string[]} candidates
 * @param {{ rootDir: string, pack: object, packageManager: string | null, commandExists?: ((prog: string) => boolean) | null }} ctx
 * @returns {string[]}
 */
function filterCandidates(candidates, { rootDir, pack, packageManager, commandExists = null, omitDynamicTarget = false }) {
  const ordered = prioritizeByManager(candidates, packageManager, pack.id)
  const pkg = pack.id === 'node' ? readPackageJson(rootDir) : null
  const composer = pack.id === 'php' ? readComposerJson(rootDir) : null
  const hasBunLock = pack.id === 'node' && (existsFile(path.join(rootDir, 'bun.lockb')) || existsFile(path.join(rootDir, 'bun.lock')))

  const out = []
  const hasTsConfigOrDep = pack.id === 'node' && (
    existsFile(path.join(rootDir, 'tsconfig.json')) ||
    Boolean(pkg?.dependencies?.typescript || pkg?.devDependencies?.typescript)
  )
  const hasGradleFile = pack.id === 'java' && (
    existsFile(path.join(rootDir, 'build.gradle')) ||
    existsFile(path.join(rootDir, 'build.gradle.kts')) ||
    existsFile(path.join(rootDir, 'settings.gradle')) ||
    existsFile(path.join(rootDir, 'settings.gradle.kts'))
  )
  const hasGoMod = pack.id === 'go' && existsFile(path.join(rootDir, 'go.mod'))
  const hasGoWorkOnly = pack.id === 'go' && !hasGoMod && existsFile(path.join(rootDir, 'go.work'))

  const hasGradleWrapper = pack.id === 'java' && (
    existsFile(path.join(rootDir, 'gradlew')) ||
    existsFile(path.join(rootDir, 'gradlew.bat'))
  )
  const csharpTarget = (pack.id === 'csharp' && !omitDynamicTarget) ? findCsharpTarget(rootDir) : null
  const isRubyRspec = pack.id === 'ruby' && (() => {
    try {
      if (fs.statSync(path.join(rootDir, 'spec')).isDirectory()) return true
    } catch {}
    try {
      return /\brspec\b/i.test(fs.readFileSync(path.join(rootDir, 'Gemfile'), 'utf8'))
    } catch {
      return false
    }
  })()

  const rawOut = []
  for (const cmd of ordered) {
    if (pack.id === 'node' && !isNodeScriptPresent(cmd, pkg, { hasBunLock })) continue
    if (pack.id === 'node' && cmd === 'bun test' && !hasBunLock && packageManager !== 'bun') continue
    if (pack.id === 'node' && cmd.includes('tsc --noEmit') && !hasTsConfigOrDep) continue
    if (pack.id === 'php') {
      const compScript = cmd.match(/^composer\s+(test|lint)$/)
      if (compScript) {
        const s = composer?.scripts?.[compScript[1]]
        if (!s || (typeof s === 'string' && !s.trim())) continue
      }
    }
    if (pack.id === 'go' && hasGoWorkOnly && cmd.includes('./...')) continue
    if (pack.id === 'java') {
      // On Windows, skip `./gradlew` if wrapper script doesn't exist.
      if (cmd.startsWith('./gradlew') && !hasGradleWrapper) {
        continue
      }
      if (cmd.startsWith('mvn ') && !existsFile(path.join(rootDir, 'pom.xml'))) continue
      if (cmd.startsWith('gradle ') && !hasGradleFile) continue
    }
    if (typeof commandExists === 'function') {
      const prog = getProgramToken(cmd)
      if (!prog) continue
      const isRelativeScript = prog.startsWith('./') || prog.startsWith('.\\')
      if (isRelativeScript) {
        const target = path.join(rootDir, prog)
        const targetBat = process.platform === 'win32' ? `${target}.bat` : target
        if (!existsFile(target) && !existsFile(targetBat)) continue
      } else if (!commandExists(prog)) {
        continue
      }
    }
    if (pack.id === 'csharp' && csharpTarget && /^dotnet\s+(?:test|build)\b/.test(cmd) && !cmd.includes(csharpTarget)) {
      const formattedTarget = /\s/.test(csharpTarget) ? `"${csharpTarget}"` : csharpTarget
      rawOut.push(`${cmd} ${formattedTarget}`)
    } else if (pack.id === 'java' && cmd.startsWith('./gradlew') && process.platform === 'win32' && existsFile(path.join(rootDir, 'gradlew.bat'))) {
      rawOut.push(cmd.replace(/^\.\/gradlew\b/, 'gradlew.bat'))
    } else {
      rawOut.push(cmd)
    }
  }
  // Prefer Minitest/Rake in Ruby repos that do not use RSpec.
  if (pack.id === 'ruby' && !isRubyRspec) {
    const rake = rawOut.filter((c) => c.includes('rake test'))
    const rest = rawOut.filter((c) => !c.includes('rake test'))
    return [...rake, ...rest]
  }
  // Prefer checked-in Gradle wrapper over global `gradle` when present.
  if (pack.id === 'java' && hasGradleWrapper) {
    const wrappers = rawOut.filter((c) => c.startsWith('./gradlew') || c.startsWith('gradlew.bat'))
    const rest = rawOut.filter((c) => !c.startsWith('./gradlew') && !c.startsWith('gradlew.bat'))
    return [...rest.filter((c) => !c.startsWith('gradle ')), ...wrappers, ...rest.filter((c) => c.startsWith('gradle '))]
  }
  return rawOut
}

/**
 * Resolve effective toolchain commands for a single language in `rootDir`.
 *
 * Keeping `commandExists` optional allows two distinct callers:
 * - Static prompt builder (`<workspace_toolchain>`): omit `commandExists` so
 *   the result depends only on repo files (Prompt Cache stable).
 * - Runtime runner (`lintTestRepair`, `debugAgent`, `doctor`): pass a PATH
 *   checker so only installed binaries are picked.
 *
 * @param {string} rootDir
 * @param {{ language?: string, commandExists?: ((prog: string) => boolean) | null }} [opts]
 */
function resolveToolchain(rootDir, opts = {}) {
  const root = rootDir ? path.resolve(String(rootDir)) : ''
  if (!root) return null

  const langId = opts.language || detectWorkspaceLanguages(root).languages[0]?.id || null
  const pack = getPack(langId)
  if (!pack) return null

  const packageManager = detectPackageManagerForPack(root, pack)
  const commandExists = typeof opts.commandExists === 'function' ? opts.commandExists : null
  const ctx = { rootDir: root, pack, packageManager, commandExists, omitDynamicTarget: Boolean(opts.omitDynamicTarget) }

  const categories = ['test', 'lint', 'format', 'typecheck', 'build']
  /** @type {Record<string, string[]>} */
  const candidates = {}
  /** @type {Record<string, string | null>} */
  const resolved = {}

  for (const cat of categories) {
    const list = filterCandidates(pack.toolchain?.[cat] || [], ctx)
    candidates[cat] = list
    resolved[cat] = list[0] || null
  }

  return {
    language: pack.id,
    displayName: pack.displayName,
    packageManager,
    root,
    test: resolved.test,
    lint: resolved.lint,
    format: resolved.format,
    typecheck: resolved.typecheck,
    build: resolved.build,
    candidates,
    promptHints: pack.promptHints || '',
  }
}

/**
 * Resolve a suggested test file path for a language pack.
 * @param {string} rootDir
 * @param {string} packId
 * @param {string} [name='test_first_tmp']
 * @returns {string | null}
 */
function resolveTestPath(rootDir, packId, name = 'test_first_tmp') {
  const pack = getPack(packId)
  if (!pack || !rootDir) return null
  const root = path.resolve(String(rootDir))
  const safeName = String(name || 'test_first_tmp').replace(/[^a-zA-Z0-9_.-]/g, '_')

  let template = pack.testPath
  if (pack.id === 'node' && pack.testPathTs && fs.existsSync(path.join(root, 'tsconfig.json'))) {
    template = pack.testPathTs
  }
  if (!template) return null

  const formattedName = (pack.id === 'java' || pack.id === 'csharp' || pack.id === 'php')
    ? safeName.replace(/(?:^|[_.-])([a-z])/g, (_, ch) => ch.toUpperCase()).replace(/[^a-zA-Z0-9]/g, '')
    : safeName

  return path.join(root, ...template.replace('{name}', formattedName).split('/'))
}

module.exports = {
  resolveToolchain,
  resolveTestPath,
  findCsharpTarget,
  splitArgs,
  hasDotnetExplicitTarget,
  formatDotnetCommand,
  isNodeScriptPresent,
  prioritizeByManager,
  getProgramToken,
}
