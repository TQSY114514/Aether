// ───────────────────────────────────────────────────────────────────────────
// Safe command execution — spawn-based wrapper replacing child_process.exec().
//
// Unlike exec(), spawn() does NOT invoke a shell by default, so $(), backticks,
// pipes, and semicolons in the command string are treated as literal characters.
// This prevents command injection when the command string comes from an LLM.
//
// Usage:
//   // No shell needed (most tools):
//   const result = await runCommand('git', ['status', '--short'], { cwd })
//
//   // Shell features required (pipes, redirects, &&):
//   const result = await runShellCommand('echo hello | find "hel"', {
//     cwd, windowsHide: true
//   })
//
// Returns { stdout, stderr, exitCode, timedOut } or throws on spawn failure.
// ───────────────────────────────────────────────────────────────────────────

const path = require('path')
const { spawn } = require('child_process')
const { sanitizeProcessEnv } = require('./envSanitizer')

const SHELL_BINARIES = new Set([
  'cmd', 'cmd.exe', 'sh', 'bash', 'zsh', 'dash', 'ksh',
  'powershell', 'powershell.exe', 'pwsh', 'pwsh.exe',
])

const NON_INTERACTIVE_ENV = {
  CI: 'true',
  DEBIAN_FRONTEND: 'noninteractive',
  GIT_TERMINAL_PROMPT: '0',
  npm_config_yes: 'true',
  PIP_NO_INPUT: '1',
}

function isShellBinary(command) {
  if (typeof command !== 'string') return false
  const base = path.basename(command.replace(/\\/g, '/')).toLowerCase()
  return SHELL_BINARIES.has(base)
}

// Windows 进程树终止（对标 Codex 沙箱的 Job Object 隔离）:
// child.kill() 只杀主进程, cmd.exe /c 派生的孙进程会变孤儿继续跑。
// 用 taskkill /T /F 递归杀整棵树——零依赖的 Job Object 等效方案。
function killTree(pid) {
  if (!pid) return
  try {
    if (process.platform === 'win32') {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      killer.on('error', () => { try { process.kill(pid, 'SIGKILL') } catch {} })
      killer.on('close', (code) => { if (code && code !== 0) { try { process.kill(pid, 'SIGKILL') } catch {} } })
    } else {
      // POSIX: 杀进程组，再对主进程补一发
      try { process.kill(-pid, 'SIGKILL') } catch {}
      try { process.kill(pid, 'SIGKILL') } catch {}
    }
  } catch {}
}

function _attachProcessHandlers(child, { timeout, maxBuffer, signal }, resolve) {
  const stdoutParts = []
  const stderrParts = []
  let stdoutBytes = 0
  let stderrBytes = 0
  let maxBufferTriggered = false
  let timedOut = false
  let aborted = false
  let settled = false

  const cleanupSignal = () => {
    if (signal) signal.removeEventListener('abort', onAbort)
  }

  let timer = null
  const onAbort = () => {
    if (settled) return
    aborted = true
    if (timer) { clearTimeout(timer); timer = null }
    killTree(child.pid)
  }
  if (signal) {
    signal.addEventListener('abort', onAbort, { once: true })
    // Cover an abort that landed while spawn() was still starting.
    if (signal.aborted) onAbort()
  }

  const handleChunk = (parts, isStderr, d) => {
    const nextBytes = (isStderr ? stderrBytes : stdoutBytes) + d.byteLength
    if (isStderr) stderrBytes = nextBytes
    else stdoutBytes = nextBytes
    if (!maxBufferTriggered) {
      parts.push(d)
      if (nextBytes > maxBuffer) {
        maxBufferTriggered = true
        killTree(child.pid)
      }
    }
  }

  child.stdout.on('data', (d) => handleChunk(stdoutParts, false, d))
  child.stderr.on('data', (d) => handleChunk(stderrParts, true, d))

  timer = setTimeout(() => {
    if (settled || aborted) return
    timedOut = true
    killTree(child.pid)
  }, timeout)

  child.on('close', (code) => {
    if (settled) return
    settled = true
    if (timer) { clearTimeout(timer); timer = null }
    cleanupSignal()
    resolve({
      stdout: Buffer.concat(stdoutParts).toString('utf-8'),
      stderr: Buffer.concat(stderrParts).toString('utf-8'),
      exitCode: code,
      timedOut,
      aborted,
    })
  })

  child.on('error', (err) => {
    if (settled) return
    settled = true
    if (timer) { clearTimeout(timer); timer = null }
    cleanupSignal()
    resolve({ stdout: '', stderr: err.message, exitCode: null, timedOut: false, aborted })
  })
}

/**
 * Quote a single argument for Windows cmd.exe /c while preserving argument boundaries.
 */
function quoteCmdArg(arg) {
  const s = String(arg ?? '').replace(/[\r\n\0]/g, '')
  if (!s) return '""'
  if (/[\s"&|<>^()%!]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`
  }
  return s
}

/**
 * Direct (non-shell) command execution. Rejects opts.shell and shell binaries
 * so callers carrying workspace paths or filenames cannot be conflated with
 * shell-string execution (CodeQL js/shell-command-injection-from-environment).
 *
 * @param {string} command - Program to execute (e.g. 'git', 'rg', 'node')
 * @param {string[]} args - Array of arguments (NOT a single shell string)
 * @param {object} [opts]
 * @param {string} [opts.cwd] - Working directory
 * @param {object} [opts.env] - Environment variables
 * @param {number} [opts.timeout=30000] - Kill timeout in ms
 * @param {number} [opts.maxBuffer=32*1024] - Max stdout+stderr buffer
 * @param {boolean} [opts.shell=false] - Disallowed (use runShellCommand for explicit shell strings)
 * @param {boolean} [opts.windowsHide=true] - Hide console window on Windows
 * @returns {Promise<{stdout: string, stderr: string, exitCode: number|null, timedOut: boolean}>}
 */
function runCommand(command, args, opts = {}) {
  return new Promise((resolve) => {
    const {
      cwd,
      env,
      timeout = 30000,
      maxBuffer = 32 * 1024,
      shell = false,
      windowsHide = true,
      signal = null,
    } = opts

    if (shell) {
      resolve({
        stdout: '',
        stderr: 'opts.shell is disallowed in runCommand; use runShellCommand for explicit shell strings',
        exitCode: null,
        timedOut: false,
        aborted: false,
      })
      return
    }

    if (isShellBinary(command)) {
      resolve({
        stdout: '',
        stderr: `shell binary "${command}" is disallowed in runCommand; use runShellCommand explicitly`,
        exitCode: null,
        timedOut: false,
        aborted: false,
      })
      return
    }

    if (signal?.aborted) {
      resolve({ stdout: '', stderr: 'aborted', exitCode: null, timedOut: false, aborted: true })
      return
    }

    const child = spawn(command, args, {
      cwd,
      env: sanitizeProcessEnv(process.env, { ...NON_INTERACTIVE_ENV, ...(env || {}) }),
      shell: false,
      detached: process.platform !== 'win32',
      windowsHide,
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    _attachProcessHandlers(child, { timeout, maxBuffer, signal }, resolve)
  })
}

/**
 * Explicit shell-string execution (separate spawn site from runCommand).
 * Only use when shell features (pipes, redirects, &&) or Windows .cmd shims require it,
 * and always gate the command through sandbox checks first.
 *
 * @param {string} cmdString - Shell command string to pass to cmd.exe /c or /bin/sh -c
 * @param {object} [opts]
 * @returns {Promise<{stdout: string, stderr: string, exitCode: number|null, timedOut: boolean, aborted: boolean}>}
 */
function runShellCommand(cmdString, opts = {}) {
  return new Promise((resolve) => {
    const {
      cwd,
      env,
      timeout = 30000,
      maxBuffer = 32 * 1024,
      windowsHide = true,
      signal = null,
    } = opts

    if (signal?.aborted) {
      resolve({ stdout: '', stderr: 'aborted', exitCode: null, timedOut: false, aborted: true })
      return
    }

    const isWin = process.platform === 'win32'
    const rawCmd = String(cmdString ?? '')
    const child = spawn(
      isWin ? 'cmd.exe' : '/bin/sh',
      isWin ? ['/d', '/s', '/c', `"${rawCmd}"`] : ['-c', rawCmd],
      {
        cwd,
        env: sanitizeProcessEnv(process.env, { ...NON_INTERACTIVE_ENV, ...(env || {}) }),
        shell: false,
        windowsVerbatimArguments: isWin,
        detached: !isWin,
        windowsHide,
        stdio: ['pipe', 'pipe', 'pipe'],
      }
    )

    _attachProcessHandlers(child, { timeout, maxBuffer, signal }, resolve)
  })
}

/**
 * Direct launcher for interpreter-based script invocations returned by
 * resolveWindowsPlan (e.g. powershell.exe -File <script>).
 * Rejects cmd/sh/bash with /c or -c to preserve CodeQL isolation.
 */
function runScriptLauncher(file, args, opts = {}) {
  return new Promise((resolve) => {
    const {
      cwd,
      env,
      timeout = 30000,
      maxBuffer = 32 * 1024,
      windowsHide = true,
      signal = null,
    } = opts

    const base = path.basename(String(file || '').replace(/\\/g, '/')).toLowerCase()
    if (!['powershell', 'powershell.exe', 'pwsh', 'pwsh.exe'].includes(base)) {
      resolve({
        stdout: '',
        stderr: `disallowed launcher "${file}" in runScriptLauncher`,
        exitCode: null,
        timedOut: false,
        aborted: false,
      })
      return
    }

    if (signal?.aborted) {
      resolve({ stdout: '', stderr: 'aborted', exitCode: null, timedOut: false, aborted: true })
      return
    }

    const child = spawn(file, Array.isArray(args) ? args : [], {
      cwd,
      env: sanitizeProcessEnv(process.env, { ...NON_INTERACTIVE_ENV, ...(env || {}) }),
      shell: false,
      detached: process.platform !== 'win32',
      windowsHide,
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    _attachProcessHandlers(child, { timeout, maxBuffer, signal }, resolve)
  })
}

/**
 * Synchronous variant — useful for git commands in verification/commit paths.
 * @returns {{stdout: string, stderr: string, exitCode: number|null}}
 */
function runCommandSync(command, args, opts = {}) {
  const {
    cwd,
    env,
    windowsHide = true,
  } = opts

  if (typeof command !== 'string' || !/^[a-zA-Z0-9_.-]+$/.test(command) || isShellBinary(command)) {
    throw new Error(`Disallowed or invalid binary: ${command}`)
  }

  const fs = require('fs')
  const safeCwd = cwd && typeof cwd === 'string' && !/[;&|`$><\r\n\0]/.test(cwd) && fs.existsSync(cwd) ? cwd : undefined
  const safeArgs = (Array.isArray(args) ? args : []).filter(a => typeof a === 'string' && !/[\r\n\0]/.test(a))

  const { execFileSync } = require('child_process')
  try {
    const stdout = execFileSync(command, safeArgs, {
      cwd: safeCwd,
      env: sanitizeProcessEnv(process.env, env || {}),
      windowsHide,
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: opts.maxBuffer || 1024 * 1024,
      timeout: opts.timeout,
      encoding: 'utf-8',
    })
    return {
      stdout: stdout || '',
      stderr: '',
      exitCode: 0,
      error: null,
      truncated: false,
      timedOut: false,
    }
  } catch (child) {
    const isTruncated = child.code === 'ENOBUFS' || false
    const isTimedOut = child.code === 'ETIMEDOUT' || false
    return {
      stdout: (child.stdout ? child.stdout.toString('utf-8') : ''),
      stderr: (child.stderr ? child.stderr.toString('utf-8') : child.message || ''),
      exitCode: child.status != null ? child.status : (child.code ? 1 : 0),
      error: child.message || null,
      truncated: isTruncated,
      timedOut: isTimedOut,
    }
  }
}

module.exports = { runCommand, runShellCommand, runScriptLauncher, runCommandSync, isShellBinary, quoteCmdArg, killTree }
