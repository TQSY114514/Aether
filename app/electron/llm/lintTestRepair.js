// ───────────────────────────────────────────────────────────────────────────
// Lint / Test Auto-Repair Loop (Task 2.3).
//
// After the agent writes/edits files, detect file-change tool calls and run
// the user-configured `lint_command` / `test_command`. If they produce errors,
// we return a context block that the agent loop injects so the model can fix
// them — up to MAX_REPAIR_ROUNDS rounds.
//
// Integration: toolLoop.js PostToolUse path. After each round where at least
// one file-change tool succeeded, `check()` is called. If it returns errors,
// toolLoop injects `buildRepairContext()` into the conversation and continues;
// the model then edits the affected files and the next round re-checks.
//
// Safety: commands run in the workspace root, with a timeout, buffered output,
// and the sandbox command guard. Non-zero exit = error. Direct binaries use
// runCommand; shell metacharacters, POSIX shell scripts (sh/bash), and Windows
// .cmd shims route through runShellCommand, while PowerShell launchers use runScriptLauncher.
// ───────────────────────────────────────────────────────────────────────────

const path = require('path')
const { getWorkspaceRoot, checkCommand, isWorkspaceTrusted } = require('../tools/sandbox')
const { runCommand, runShellCommand, runScriptLauncher, isShellBinary, quoteCmdArg } = require('../tools/exec')
const { detectPrimaryLanguage, findNearestManifest } = require('../languages/detect')
const { resolveToolchain, findCsharpTarget, splitArgs, hasDotnetExplicitTarget, formatDotnetCommand } = require('../languages/toolchain')
const { parseDiagnostics } = require('../languages/outputParsers')

function getProjectToolchainOverride(db, root, key, sessionId) {
  if (!root || !key) return null
  // Fail closed: untrusted repos or missing trust store (no db) must not dictate commands.
  if (!db || typeof db.getSetting !== 'function') return null
  try {
    if (!isWorkspaceTrusted(db, root, sessionId)) return null
  } catch {
    return null
  }
  try {
    const { loadProjectConfig } = require('../config/projectConfig')
    const cfg = loadProjectConfig(root)
    const val = cfg?.toolchain?.[key]
    return typeof val === 'string' && val.trim() ? val.trim() : null
  } catch {
    return null
  }
}

const MAX_REPAIR_ROUNDS = 3
const RUN_TIMEOUT_MS = 60000
const MAX_ERROR_OUTPUT = 8000

// File-change tools that should trigger a lint/test re-check.
const FILE_TOOLS = new Set([
  'write_file', 'edit_file', 'apply_patch', 'delete_file',
  'create_or_update_file', 'push_files',
])

function safeIsCommandOnPath(cmd) {
  try {
    const { isCommandOnPath } = require('../context/lspClient')
    return typeof isCommandOnPath === 'function' ? isCommandOnPath(cmd) : true
  } catch {
    return true
  }
}

/**
 * Return a discriminated execution plan with disjoint fields so static analyzers
 * (CodeQL IndirectCommandArgument) cannot conflate cmd.exe /c fallback values
 * with direct runCommand() or PowerShell runScriptLauncher() arguments.
 */
function resolveWindowsPlan(prog, args) {
  try {
    const { resolveCommandOnPath, buildSpawnInvocation } = require('../context/lspClient')
    const resolved = typeof resolveCommandOnPath === 'function' ? resolveCommandOnPath(prog) : null
    if (resolved && /\.(cmd|bat)$/i.test(resolved)) {
      if (typeof buildSpawnInvocation === 'function') {
        const inv = buildSpawnInvocation(resolved, args)
        if (inv && inv.file) {
          if (isShellBinary(inv.file)) {
            const firstArg = String(inv.args?.[0] || '').toLowerCase()
            if (firstArg === '/c' || firstArg === '-c') {
              // Never pass PATH-derived resolved shim paths into cmd.exe /c strings
              // (CodeQL js/shell-command-injection-from-environment, alert #180).
              return { kind: 'cmd', cmdArgs: [prog, ...args] }
            }
            if (/powershell|pwsh/i.test(String(inv.file))) {
              return { kind: 'powershell', psFile: inv.file, psArgs: inv.args || [] }
            }
            return { kind: 'shell_raw' }
          }
          return { kind: 'direct', directFile: inv.file, directArgs: inv.args || args }
        }
      }
      return { kind: 'cmd', cmdArgs: [prog, ...args] }
    }
    if (resolved) {
      if (isShellBinary(resolved)) {
        return /powershell|pwsh/i.test(String(resolved))
          ? { kind: 'powershell', psFile: resolved, psArgs: args }
          : { kind: 'shell_raw' }
      }
      return { kind: 'direct', directFile: resolved, directArgs: args }
    }
  } catch {}
  if (prog === 'npm' || prog === 'pnpm' || prog === 'yarn' || prog === 'npx') {
    return { kind: 'cmd', cmdArgs: [prog, ...args] }
  }
  if (isShellBinary(prog)) {
    return /powershell|pwsh/i.test(String(prog))
      ? { kind: 'powershell', psFile: prog, psArgs: args }
      : { kind: 'shell_raw' }
  }
  return { kind: 'direct', directFile: prog, directArgs: args }
}

function detectProjectType(rootDir) {
  return detectPrimaryLanguage(rootDir)
}

// Whether a tool name is a file-change tool that should trigger a re-check.
function shouldRunOnTool(toolName) {
  return FILE_TOOLS.has(String(toolName || ''))
}

// Split a command string into [program, args[]] without invoking a shell.
function splitCmd(cmd) {
  const parts = cmd.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || []
  return [parts[0], parts.slice(1).map(a => a.replace(/^["']|["']$/g, ''))]
}

// Run a single command. Returns { ok, output, exitCode, timedOut }.
// Non-zero exit code or a timeout => ok=false. Errors are captured, not thrown.
async function runOne(cmd, cwd, timeoutMs) {
  const guard = checkCommand(cmd)
  if (!guard.ok) return { ok: false, output: `[blocked by sandbox] ${guard.reason}`, exitCode: null, timedOut: false }

  const isWin = process.platform === 'win32'
  const needsShell = /[|&><;]/.test(cmd)
  const [prog, args] = splitCmd(cmd)

  let result
  if (needsShell) {
    result = await runShellCommand(cmd, { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 })
  } else if (isWin) {
    const plan = resolveWindowsPlan(prog, args)
    if (plan.kind === 'cmd') {
      const cmdLine = plan.cmdArgs.length > 0 ? plan.cmdArgs.map(quoteCmdArg).join(' ') : cmd
      result = await runShellCommand(cmdLine, { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024, env: { NoDefaultCurrentDirectoryInExePath: '1' } })
    } else if (plan.kind === 'powershell') {
      result = await runScriptLauncher(plan.psFile, plan.psArgs, { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 })
    } else if (plan.kind === 'shell_raw') {
      result = await runShellCommand(cmd, { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 })
    } else {
      result = await runCommand(plan.directFile, plan.directArgs, { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 })
    }
  } else if (isShellBinary(prog)) {
    result = await runShellCommand(cmd, { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 })
  } else {
    result = await runCommand(prog, args, { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 })
  }

  const output = [result.stdout, result.stderr].filter(Boolean).join('\n').trim().slice(0, MAX_ERROR_OUTPUT)
  const exitCode = result.exitCode ?? -1
  return { ok: exitCode === 0 && !result.timedOut, output, exitCode, timedOut: !!result.timedOut }
}

async function runToolchainCommand(cmd, cwd, timeoutMs, projectType, { allowAutoTarget = true } = {}) {
  const csharpMatch = (projectType === 'csharp') ? String(cmd || '').match(/^dotnet\s+(test|build)(?:\s+(.*))?$/) : null
  if (csharpMatch && !/[|&><;]/.test(String(cmd || ''))) {
    const guard = checkCommand(cmd)
    if (!guard.ok) return { ok: false, output: `[blocked by sandbox] ${guard.reason}`, exitCode: null, timedOut: false, command: cmd }
    const sub = csharpMatch[1]
    const extra = csharpMatch[2] ? splitArgs(csharpMatch[2]) : []
    const target = (allowAutoTarget && !hasDotnetExplicitTarget(extra)) ? findCsharpTarget(cwd) : null
    const argv = target ? [sub, target, ...extra] : [sub, ...extra]
    const effectiveCmd = formatDotnetCommand(sub, argv)
    if (effectiveCmd !== cmd) {
      const expandedGuard = checkCommand(effectiveCmd)
      if (!expandedGuard.ok) return { ok: false, output: `[blocked by sandbox] ${expandedGuard.reason}`, exitCode: null, timedOut: false, command: effectiveCmd }
    }
    const result = await runCommand('dotnet', argv, { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 })
    const output = [result.stdout, result.stderr].filter(Boolean).join('\n').trim().slice(0, MAX_ERROR_OUTPUT)
    const exitCode = result.exitCode ?? -1
    return { ok: exitCode === 0 && !result.timedOut, output, exitCode, timedOut: !!result.timedOut, command: effectiveCmd }
  }
  return runOne(cmd, cwd, timeoutMs)
}

function resolveLintCommandWithMeta(db, root, projectType, sessionId) {
  try {
    const custom = db && typeof db.getSetting === 'function' ? db.getSetting('lint_command') : null
    if (custom && String(custom).trim()) return { command: String(custom).trim(), isOverride: true }
  } catch {}
  const projOverride = getProjectToolchainOverride(db, root, 'lint', sessionId)
  if (projOverride) return { command: projOverride, isOverride: true }
  if (!root) return { command: null, isOverride: false }
  const tc = resolveToolchain(root, { language: projectType || undefined, commandExists: null, omitDynamicTarget: true })
  return { command: tc?.lint || null, isOverride: false }
}

function resolveTestCommandWithMeta(db, root, projectType, sessionId) {
  try {
    const custom = db && typeof db.getSetting === 'function' ? db.getSetting('test_command') : null
    if (custom && String(custom).trim()) return { command: String(custom).trim(), isOverride: true }
  } catch {}
  const projOverride = getProjectToolchainOverride(db, root, 'test', sessionId)
  if (projOverride) return { command: projOverride, isOverride: true }
  if (!root) return { command: null, isOverride: false }
  const tc = resolveToolchain(root, { language: projectType || undefined, commandExists: null, omitDynamicTarget: true })
  return { command: tc?.test || null, isOverride: false }
}

// Resolve the effective lint command for a workspace.
// Priority: user `lint_command` setting > trusted `.aether/config.json` toolchain.lint > Language Pack Registry.
function resolveLintCommand(db, root, projectType, sessionId) {
  return resolveLintCommandWithMeta(db, root, projectType, sessionId).command
}

// Resolve the effective test command for a workspace.
// Priority: user `test_command` setting > trusted `.aether/config.json` toolchain.test > Language Pack Registry.
function resolveTestCommand(db, root, projectType, sessionId) {
  return resolveTestCommandWithMeta(db, root, projectType, sessionId).command
}

// Run both lint and test (if configured). Never throws — returns a result.
//
// Returns:
//   { ok, errors, lint, test }
//   ok: true if no errors (or neither command was available)
//   errors: array of { kind: 'lint'|'test', command, output, exitCode }
async function check({ db, sessionId, onStatus, cwd } = {}) {
  const root = cwd ? path.resolve(String(cwd)) : getWorkspaceRoot(sessionId)
  if (!root) return { ok: true, errors: [], lint: null, test: null }

  // Monorepo awareness: only narrow when EVERY changed file maps to the same subproject manifest.
  let targetRoot = root
  let projectType = null
  const changed = getChangedFiles(root)
  if (changed.length > 0) {
    const subs = new Map()
    let allMatched = true
    for (const rel of changed) {
      const nearest = findNearestManifest(path.join(root, rel), root)
      if (!nearest) {
        allMatched = false
        break
      }
      subs.set(nearest.dir, nearest.language)
    }
    if (allMatched && subs.size === 1) {
      const [[subDir, subLang]] = subs.entries()
      targetRoot = subDir
      projectType = subLang
    }
  }
  if (!projectType) projectType = detectProjectType(targetRoot)

  const { command: lintCmd, isOverride: lintOverride } = resolveLintCommandWithMeta(db, targetRoot, projectType, sessionId)
  const { command: testCmd, isOverride: testOverride } = resolveTestCommandWithMeta(db, targetRoot, projectType, sessionId)

  const lint = lintCmd
    ? await runToolchainCommand(lintCmd, targetRoot, RUN_TIMEOUT_MS, projectType, { allowAutoTarget: !lintOverride })
    : { ok: true, output: null, exitCode: null, timedOut: false }
  const test = testCmd
    ? await runToolchainCommand(testCmd, targetRoot, RUN_TIMEOUT_MS, projectType, { allowAutoTarget: !testOverride })
    : { ok: true, output: null, exitCode: null, timedOut: false }

  const errors = []
  if (lintCmd && !lint.ok) {
    errors.push({
      kind: 'lint',
      command: lint.command || lintCmd,
      output: lint.output || '(no output)',
      exitCode: lint.exitCode,
      timedOut: lint.timedOut,
      diagnostics: parseDiagnostics(lint.output || '', projectType),
    })
  }
  if (testCmd && !test.ok) {
    errors.push({
      kind: 'test',
      command: test.command || testCmd,
      output: test.output || '(no output)',
      exitCode: test.exitCode,
      timedOut: test.timedOut,
      diagnostics: parseDiagnostics(test.output || '', projectType),
    })
  }

  try {
    if (errors.length) onStatus?.({ kind: 'lint_test_error', text: `⚠ 检测到 ${errors.length} 个 lint/test 错误` })
    else if (lintCmd || testCmd) onStatus?.({ kind: 'lint_test_ok', text: '✓ lint/test 通过' })
  } catch {}

  return { ok: errors.length === 0, errors, lint, test }
}

// Build the context block to inject into the conversation so the model can fix
// the reported errors. `round` is the current repair attempt (1-based).
// Desktop polish #3: when `changedFiles` is provided, narrow the injected
// output to lines mentioning those files — the model sees only errors relevant
// to what it just touched, not the whole test run.
function buildRepairContext({ errors, round, changedFiles }, maxRounds = MAX_REPAIR_ROUNDS) {
  if (!errors || !errors.length) return null
  const lines = []
  const narrow = Array.isArray(changedFiles) && changedFiles.length > 0
  lines.push(`[自动检查发现 ${errors.length} 个 lint/test 错误 (第 ${round}/${maxRounds} 轮修复)]`)
  if (narrow) {
    lines.push(`[仅显示与本次修改文件相关的错误: ${changedFiles.slice(0, 8).join(', ')}${changedFiles.length > 8 ? ' …' : ''}]`)
  }
  for (const e of errors) {
    lines.push(`\n--- ${e.kind === 'lint' ? 'Lint' : 'Test'} 失败: ${e.command}${e.timedOut ? ' (超时)' : ''} ---`)
    const raw = e.output || '(无输出)'
    if (!narrow) {
      lines.push(raw)
    } else {
      // 只保留命中 changedFiles 的行(±1 行上下文), 其余折叠计数
      const rows = raw.split('\n')
      const kept = []
      let skipped = 0
      const isErrorLine = (l) => /^\s*(FAIL|PASS|ERROR|error|Error|npm ERR|×|✗|✓|\d+ error|\d+ warning)/.test(l)
      for (let i = 0; i < rows.length; i++) {
        const hit = changedFiles.some((f) => rows[i].includes(f))
        if (hit) {
          if (skipped > 0) { kept.push(`… (省略 ${skipped} 行无关输出)`); skipped = 0 }
          kept.push(rows[i])
          // 带上下一行详情(常见于 "file:line:col: error" 后跟说明), 但跳过
          // 以错误标记开头的行(它们是下一处错误, 不应被吞)
          if (i + 1 < rows.length && !isErrorLine(rows[i + 1])) kept.push(rows[i + 1])
        } else {
          skipped++
        }
      }
      if (skipped > 0 && kept.length > 0) kept.push(`… (省略 ${skipped} 行无关输出)`)
      if (kept.length === 0) {
        lines.push(`(无命中修改文件的错误行 — 全量输出 ${rows.length} 行已折叠)`)
      } else {
        lines.push(kept.join('\n'))
      }
    }
  }
  lines.push('\n请根据以上错误信息修复相关文件（使用 edit_file / write_file）。修复后会自动重新运行 lint/test 验证。')
  return lines.join('\n')
}

// 获取当前 git 工作区已修改的文件列表（含未暂存、已暂存与未跟踪新文件）。非 git 仓库 → []。
function getChangedFiles(root) {
  if (!root) return []
  try {
    const { execFileSync } = require('child_process')
    const opts = { encoding: 'utf8', timeout: 10000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    const seen = new Set()
    for (const args of [
      ['-C', root, 'diff', '--name-only'],
      ['-C', root, 'diff', '--cached', '--name-only'],
      ['-C', root, 'ls-files', '--others', '--exclude-standard'],
    ]) {
      try {
        const out = execFileSync('git', args, opts)
        for (const line of String(out || '').split(/\r?\n/)) {
          const s = line.trim()
          if (s) seen.add(s)
        }
      } catch {}
    }
    return Array.from(seen)
  } catch {
    return []
  }
}

// Orchestrates a single lint/test check and returns the context to inject
// (or null if clean). This is the entry toolLoop calls after file changes.
//
// Desktop polish #3: the repair context is narrowed to errors mentioning the
// currently-modified files (git diff --name-only), so the model sees only what
// it touched. Non-git workspaces fall back to the full output.
//
// Returns: { repaired: boolean, context: string|null, errors, round }
async function runLintAndRepair({ db, sessionId, round = 1, onStatus, cwd } = {}) {
  const result = await check({ db, sessionId, onStatus, cwd })
  if (result.ok) return { repaired: true, context: null, errors: [], round }
  const changedFiles = getChangedFiles(cwd ? path.resolve(String(cwd)) : getWorkspaceRoot(sessionId))
  const context = buildRepairContext({ errors: result.errors, round, changedFiles })
  return { repaired: false, context, errors: result.errors, round }
}

/**
 * Run test suite on demand (/test command, Claude Code / Aider alignment).
 * @param {any} db
 * @param {object} [options]
 * @param {string} [options.cwd]
 * @param {string|number} [options.sessionId]
 * @param {string} [options.args] Optional subfilter/arguments e.g. "test/auth.test.js"
 * @param {number} [options.timeoutMs]
 */
async function runProjectTest(db, { cwd, sessionId, args = '', timeoutMs = RUN_TIMEOUT_MS } = {}) {
  const start = Date.now()
  const root = cwd ? path.resolve(String(cwd)) : getWorkspaceRoot(sessionId)
  if (!root) return { ok: false, error: 'no workspace configured', durationMs: 0 }

  let cleanArgs = ''
  if (args && String(args).trim()) {
    cleanArgs = String(args).trim()
    if (/[;&|`$(){}<>!\\%^\r\n]/.test(cleanArgs)) {
      return { ok: false, error: 'invalid arguments: shell metacharacters and substitutions are not allowed', durationMs: 0 }
    }
  }

  const projectType = detectProjectType(root)
  const { command: baseCmd, isOverride } = resolveTestCommandWithMeta(db, root, projectType, sessionId)
  if (!baseCmd) {
    return { ok: false, error: 'no test command configured or detected for project type', projectType, durationMs: Date.now() - start }
  }

  const effectiveCmd = cleanArgs ? `${baseCmd} ${cleanArgs}` : baseCmd
  const res = await runToolchainCommand(effectiveCmd, root, timeoutMs, projectType, { allowAutoTarget: !isOverride })
  const reportedCmd = res.command || effectiveCmd

  let suggestedRepairPrompt = null
  if (!res.ok) {
    suggestedRepairPrompt = `请修复以下测试中失败的用例：

【执行命令】：\`${reportedCmd}\`
【退出状态】：${res.timedOut ? '超时' : `exit code ${res.exitCode}`}
【错误日志】：
\`\`\`
${res.output || '(无标准输出与错误日志)'}
\`\`\`

请直接定位导致测试失败的源码与测试用例，并使用 edit_file / write_file 修复。修复完成后请总结修复方案。`
  }

  return {
    ok: res.ok,
    passed: res.ok,
    command: reportedCmd,
    output: res.output,
    exitCode: res.exitCode,
    timedOut: res.timedOut,
    durationMs: Date.now() - start,
    projectType,
    suggestedRepairPrompt,
  }
}

/**
 * Run linter / static analysis on demand (/lint command, Claude Code / Aider alignment).
 * @param {any} db
 * @param {object} [options]
 * @param {string} [options.cwd]
 * @param {string|number} [options.sessionId]
 * @param {string} [options.args]
 * @param {number} [options.timeoutMs]
 */
async function runProjectLint(db, { cwd, sessionId, args = '', timeoutMs = RUN_TIMEOUT_MS } = {}) {
  const start = Date.now()
  const root = cwd ? path.resolve(String(cwd)) : getWorkspaceRoot(sessionId)
  if (!root) return { ok: false, error: 'no workspace configured', durationMs: 0 }

  let cleanArgs = ''
  if (args && String(args).trim()) {
    cleanArgs = String(args).trim()
    if (/[;&|`$(){}<>!\\%^\r\n]/.test(cleanArgs)) {
      return { ok: false, error: 'invalid arguments: shell metacharacters and substitutions are not allowed', durationMs: 0 }
    }
  }

  const projectType = detectProjectType(root)
  const { command: baseCmd, isOverride } = resolveLintCommandWithMeta(db, root, projectType, sessionId)
  if (!baseCmd) {
    return { ok: false, error: 'no lint command configured or detected for project type', projectType, durationMs: Date.now() - start }
  }

  const effectiveCmd = cleanArgs ? `${baseCmd} ${cleanArgs}` : baseCmd
  const res = await runToolchainCommand(effectiveCmd, root, timeoutMs, projectType, { allowAutoTarget: !isOverride })
  const reportedCmd = res.command || effectiveCmd

  let suggestedRepairPrompt = null
  if (!res.ok) {
    suggestedRepairPrompt = `请修复以下代码风格或静态分析检查错误 (Lint / Static Analysis Errors)：

【执行命令】：\`${reportedCmd}\`
【退出状态】：${res.timedOut ? '超时' : `exit code ${res.exitCode}`}
【错误输出】：
\`\`\`
${res.output || '(无标准输出与错误日志)'}
\`\`\`

请直接定位引发 Lint / 静态分析报警的文件，并使用 edit_file / write_file 修复。`
  }

  return {
    ok: res.ok,
    clean: res.ok,
    command: reportedCmd,
    output: res.output,
    exitCode: res.exitCode,
    timedOut: res.timedOut,
    durationMs: Date.now() - start,
    projectType,
    suggestedRepairPrompt,
  }
}

module.exports = {
  MAX_REPAIR_ROUNDS,
  FILE_TOOLS,
  shouldRunOnTool,
  check,
  runOne,
  runToolchainCommand,
  buildRepairContext,
  runLintAndRepair,
  runProjectTest,
  runProjectLint,
  detectProjectType,
  resolveLintCommand,
  resolveTestCommand,
  splitCmd,
  getChangedFiles,
  resolveWindowsPlan,
  safeIsCommandOnPath,
}