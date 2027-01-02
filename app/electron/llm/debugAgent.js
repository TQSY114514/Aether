// ───────────────────────────────────────────────────────────────────────────
// Debug Agent — automatic fix loop for coding workflows.
//
// Inspired by Claude Code: after the model writes code, verify by running the
// project's test command, feed errors back for a fix attempt. Repeat until
// green or cycle limit.
//
// Flow: run test → exit 0? done → capture errors → analyze → suggest fix →
//       re-run tests → repeat (max 5 cycles)
//
// Safety: workspace-scoped, timeout per cycle, sandbox command check.
// ───────────────────────────────────────────────────────────────────────────

const { completeChat } = require('./providerAdapter')
const { detectPrimaryLanguage } = require('../languages/detect')
const { resolveToolchain, findCsharpTarget, splitArgs, hasDotnetExplicitTarget, formatDotnetCommand } = require('../languages/toolchain')
const { resolveWindowsPlan, safeIsCommandOnPath } = require('./lintTestRepair')

const MAX_CYCLES = 5
const TEST_TIMEOUT_MS = 30000
const ANALYSIS_TIMEOUT_MS = 15000
const MAX_ERROR_OUTPUT = 8000

function detectProjectType(rootDir) {
  return detectPrimaryLanguage(rootDir)
}

function findTestCommand(projectType, rootDir) {
  try {
    const lang = projectType || detectProjectType(rootDir)
    if (!lang || !rootDir) return null
    const tc = resolveToolchain(rootDir, {
      language: lang,
      commandExists: safeIsCommandOnPath,
      omitDynamicTarget: true,
    })
    return tc?.test || null
  } catch {}
  return null
}

// Split a command string into [program, args[]] for direct execution.
// Direct binaries use runCommand() (spawn with shell: false, rejecting shell
// binaries). On Windows, unparseable .cmd/.bat shims fall back to
// runShellCommand() with quoted args, and PowerShell launchers use runScriptLauncher().
function splitCmd(cmd) {
  const parts = cmd.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || []
  // Strip surrounding quotes from each token (cmd is a fixed literal from
  // TEST_COMMANDS, so this is just to handle "npm run test" style spacing).
  return [parts[0], parts.slice(1).map(a => a.replace(/^["']|["']$/g, ''))]
}

function runCommand(cmd, cwd, timeoutMs) {
  const { runCommand: spawnRun, runShellCommand, runScriptLauncher, isShellBinary, quoteCmdArg } = require('../tools/exec')
  const [prog, args] = splitCmd(cmd)
  let execPromise
  if (process.platform === 'win32') {
    const plan = resolveWindowsPlan(prog, args)
    if (plan.kind === 'cmd') {
      const cmdLine = plan.cmdArgs.length > 0 ? plan.cmdArgs.map(quoteCmdArg).join(' ') : cmd
      execPromise = runShellCommand(cmdLine, { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024, env: { NoDefaultCurrentDirectoryInExePath: '1' } })
    } else if (plan.kind === 'powershell') {
      execPromise = runScriptLauncher(plan.psFile, plan.psArgs, { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 })
    } else if (plan.kind === 'shell_raw') {
      execPromise = runShellCommand(cmd, { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 })
    } else {
      execPromise = spawnRun(plan.directFile, plan.directArgs, { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 })
    }
  } else if (isShellBinary(prog)) {
    execPromise = runShellCommand(cmd, { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 })
  } else {
    execPromise = spawnRun(prog, args, { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 })
  }
  return execPromise
    .then(({ stdout, stderr, exitCode, timedOut }) => ({
      exitCode: exitCode ?? -1,
      stdout: (stdout || '').slice(0, MAX_ERROR_OUTPUT),
      stderr: (stderr || '').slice(0, MAX_ERROR_OUTPUT),
      timedOut,
    }))
}

// Main entry: run the debug loop.
// Args: { provider, model, signal, sessionId, userMessage?, onStatus, onFix, maxCycles? }
// Returns: { success, cycles, finalError?, summary, cycleResults, analysis? }
async function runDebugLoop({ provider, model, signal, sessionId, userMessage, onStatus, onFix, maxCycles }) {
  const { getWorkspaceRoot, checkCommand } = require('../tools/sandbox')
  const root = getWorkspaceRoot(sessionId)
  if (!root) return { success: false, cycles: 0, error: 'no workspace configured' }

  const projectType = detectProjectType(root)
  if (!projectType) return { success: false, cycles: 0, error: 'no recognized project type (need package.json, requirements.txt, Cargo.toml, go.mod, or pom.xml)' }

  let testCmd = findTestCommand(projectType, root)
  if (!testCmd) return { success: false, cycles: 0, error: `no test command found for ${projectType} project` }
  const guard = checkCommand(testCmd)
  if (!guard.ok) return { success: false, cycles: 0, error: guard.reason }

  const cycleResults = []
  const effectiveMaxCycles = (typeof maxCycles === 'number' && maxCycles > 0) ? maxCycles : MAX_CYCLES

  for (let cycle = 1; cycle <= effectiveMaxCycles; cycle++) {
    let displayCmd = testCmd
    const csharpMatch = (projectType === 'csharp') ? testCmd.match(/^dotnet\s+(test|build)(?:\s+(.*))?$/) : null
    const useCsharpDirect = Boolean(csharpMatch && !/[|&><;]/.test(testCmd))
    let csharpArgv = null
    if (useCsharpDirect) {
      const sub = csharpMatch[1]
      const extra = csharpMatch[2] ? splitArgs(csharpMatch[2]) : []
      const target = hasDotnetExplicitTarget(extra) ? null : findCsharpTarget(root)
      csharpArgv = target ? [sub, target, ...extra] : [sub, ...extra]
      displayCmd = formatDotnetCommand(sub, csharpArgv)
      const expandedGuard = checkCommand(displayCmd)
      if (!expandedGuard.ok) return { success: false, cycles: cycle, error: expandedGuard.reason, cycleResults }
    }

    try { onStatus?.({ kind: 'debug_cycle', text: `🔧 调试循环 ${cycle}/${effectiveMaxCycles}: 运行 ${displayCmd}...` }) } catch {}

    let result
    try {
      if (useCsharpDirect && csharpArgv) {
        const { runCommand: spawnRun } = require('../tools/exec')
        const raw = await spawnRun('dotnet', csharpArgv, { cwd: root, timeout: TEST_TIMEOUT_MS, maxBuffer: 64 * 1024 })
        result = {
          exitCode: raw.exitCode ?? -1,
          stdout: (raw.stdout || '').slice(0, MAX_ERROR_OUTPUT),
          stderr: (raw.stderr || '').slice(0, MAX_ERROR_OUTPUT),
          timedOut: raw.timedOut,
        }
      } else {
        result = await runCommand(testCmd, root, TEST_TIMEOUT_MS)
      }
    }
    catch (e) { return { success: false, cycles: cycle, error: `command failed: ${e.message}`, cycleResults } }

    if (result.exitCode === 0) return { success: true, cycles: cycle, summary: `测试通过 (${cycle} 轮)`, cycleResults }

    const errorOutput = [result.stdout, result.stderr].filter(Boolean).join('\n').trim()
    if (!errorOutput) return { success: false, cycles: cycle, finalError: '测试失败但无输出', cycleResults }
    cycleResults.push({ cycle, exitCode: result.exitCode, errorSnippet: errorOutput.slice(0, 500) })

    let analysis
    try {
      onStatus?.({ kind: 'debug_analyze', text: '🔍 分析错误...' })
      analysis = await analyzeError({ provider, model, errorOutput, projectType, testCmd: displayCmd, cycle, maxCycles: effectiveMaxCycles, signal })
    } catch (e) {
      analysis = { description: `analysis failed: ${e.message}`, fix: null }
    }
    if (!analysis.fix) return { success: false, cycles: cycle, finalError: errorOutput.slice(0, 200), cycleResults, analysis }
    try { onFix?.({ cycle, description: analysis.description, files: analysis.files }) } catch {}
    if (cycle >= effectiveMaxCycles) {
      return { success: false, cycles: cycle, summary: analysis.description || `调试分析完成 (第 ${cycle} 轮)`, cycleResults, analysis }
    }
  }

  return { success: false, cycles: effectiveMaxCycles, finalError: `达到最大调试轮数 (${effectiveMaxCycles})`, cycleResults }
}

async function analyzeError({ provider, model, errorOutput, projectType, testCmd, cycle, maxCycles, signal }) {
  const prompt = `You are debugging a ${projectType} project. The test command "${testCmd}" failed on cycle ${cycle}/${maxCycles}.

Error output:
\`\`\`
${errorOutput.slice(0, MAX_ERROR_OUTPUT)}
\`\`\`

Analyze the error and respond with ONLY a JSON object (no markdown fences):
{
  "description": "one-line summary",
  "rootCause": "brief explanation",
  "fix": "specific fix to apply (which file, what to change)",
  "files": ["list of files likely involved"],
  "confidence": "high/medium/low"
}`

  try {
    const text = await completeChat({
      provider, model,
      messages: [
        { role: 'system', content: 'You are an expert debugger. Analyze errors concisely and provide specific, actionable fixes. Always respond with valid JSON only — no markdown, no explanation outside the JSON.' },
        { role: 'user', content: prompt },
      ],
      signal,
      options: { max_tokens: 1024, temperature: 0.1 },
    })
    const jsonMatch = text.match(/\{[\s\S]*\}/)
    if (!jsonMatch) return { description: 'parse error — model did not return JSON', fix: null }
    return JSON.parse(jsonMatch[0])
  } catch (e) {
    return { description: `analysis failed: ${e.message}`, fix: null }
  }
}

module.exports = {
  runDebugLoop, MAX_CYCLES, TEST_TIMEOUT_MS,
  detectProjectType, findTestCommand, analyzeError,
}
