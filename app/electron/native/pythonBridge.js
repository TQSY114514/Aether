// @ts-check
'use strict'

/**
 * Lazy Python / uv sidecar bridge for ecosystem-exclusive tasks (data/PDF/ML/Python MCP).
 * Strictly Electron-free plain CommonJS so CLI, SDK, desktop main process, and tests
 * can all share it.
 *
 * Security invariants (Hermes 1.0):
 * - Strips API keys, tokens, secrets, passwords, private keys, and DATABASE_URL before spawn.
 * - Validates `cwd` via `fs.realpathSync` and confirms it is a directory.
 * - Caps captured stdout/stderr bytes and kills runaway children cleanly on timeout
 *   (SIGTERM -> SIGKILL fallback; process group kill on POSIX).
 * - Never throws when Python/uv is absent; returns `{ ok: false, error: 'python_unavailable' }`.
 */

const fs = require('fs')
const path = require('path')
const { spawn, spawnSync } = require('child_process')

const DEFAULT_TIMEOUT_MS = 15000
const DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024
const PROBE_TIMEOUT_MS = 5000
const SIGKILL_GRACE_MS = 1000

const SECRET_ENV_PATTERN = /_(API_KEY|TOKEN|SECRET|PASSWORD|PRIVATE_KEY)$/i
const EXPLICIT_SECRET_ENV_VARS = new Set([
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'DEEPSEEK_API_KEY',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'AWS_SECRET_ACCESS_KEY',
  'DATABASE_URL',
])

/**
 * @typedef {Object} PythonRuntimeInfo
 * @property {boolean} available
 * @property {string | null} command
 * @property {string[]} argsPrefix
 * @property {string | null} version
 * @property {boolean} hasUv
 */

/**
 * @typedef {Object} RunPythonJsonOptions
 * @property {string} code
 * @property {any} [input]
 * @property {string} [cwd]
 * @property {number} [timeoutMs]
 * @property {number} [maxOutputBytes]
 */

/**
 * @typedef {Object} RunPythonJsonResult
 * @property {boolean} ok
 * @property {string} [error]
 * @property {string} [message]
 * @property {any} [data]
 * @property {boolean} [hasJson]
 * @property {string} [stdout]
 * @property {string} [stderr]
 * @property {boolean} [stdoutTruncated]
 * @property {boolean} [stderrTruncated]
 * @property {number | null} [exitCode]
 * @property {NodeJS.Signals | null} [signal]
 * @property {boolean} [timedOut]
 * @property {PythonRuntimeInfo} [runtime]
 */

/** @type {PythonRuntimeInfo | null} */
let _cachedRuntime = null
/** @type {string | null} */
let _cachedOverrideKey = null

/**
 * Build a sanitized copy of environment variables with secrets stripped.
 *
 * @param {NodeJS.ProcessEnv} [sourceEnv]
 * @returns {Record<string, string>}
 */
function buildSanitizedEnv(sourceEnv = process.env) {
  /** @type {Record<string, string>} */
  const clean = {}
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue
    if (EXPLICIT_SECRET_ENV_VARS.has(key.toUpperCase())) continue
    if (SECRET_ENV_PATTERN.test(key)) continue
    clean[key] = value
  }
  return clean
}

/**
 * Compute cache key reflecting the current `AETHER_PYTHON_BIN` env state.
 * @returns {string}
 */
function getOverrideCacheKey() {
  if (Object.prototype.hasOwnProperty.call(process.env, 'AETHER_PYTHON_BIN')) {
    return `1:${String(process.env.AETHER_PYTHON_BIN ?? '')}`
  }
  return '0:'
}

/**
 * Clear the cached Python runtime probe result.
 */
function clearCache() {
  _cachedRuntime = null
  _cachedOverrideKey = null
}

/**
 * Probe a single candidate command by running `<command> ...argsPrefix --version`.
 *
 * @param {string} command
 * @param {string[]} argsPrefix
 * @param {boolean} hasUv
 * @returns {PythonRuntimeInfo | null}
 */
function probeCandidate(command, argsPrefix, hasUv) {
  try {
    const res = spawnSync(command, [...argsPrefix, '--version'], {
      encoding: 'utf8',
      timeout: PROBE_TIMEOUT_MS,
      windowsHide: true,
      env: buildSanitizedEnv(process.env),
    })
    if (res.error || res.status !== 0) return null
    const combined = `${res.stdout || ''}\n${res.stderr || ''}`.trim()
    const match = combined.match(/Python\s+(\d+\.\d+(?:\.\d+)?)/i)
    if (!match) return null
    return {
      available: true,
      command,
      argsPrefix,
      version: match[1],
      hasUv,
    }
  } catch {
    return null
  }
}

/**
 * Lazily detect an available Python runtime (`uv`, then `python3`, then `python`),
 * respecting `process.env.AETHER_PYTHON_BIN`. Results are cached until `clearCache()`
 * is called or `AETHER_PYTHON_BIN` changes.
 *
 * @returns {PythonRuntimeInfo}
 */
function detectPythonRuntime() {
  const overrideKey = getOverrideCacheKey()
  if (_cachedRuntime && _cachedOverrideKey === overrideKey) {
    return { ..._cachedRuntime, argsPrefix: [..._cachedRuntime.argsPrefix] }
  }

  /** @type {PythonRuntimeInfo} */
  let result = {
    available: false,
    command: null,
    argsPrefix: [],
    version: null,
    hasUv: false,
  }

  if (overrideKey.startsWith('1:')) {
    const override = overrideKey.slice(2).trim()
    if (override.length > 0) {
      const base = path.basename(override).toLowerCase()
      const isUv = base === 'uv' || base === 'uv.exe'
      const probed = isUv
        ? probeCandidate(override, ['run', '--no-project', 'python'], true)
        : probeCandidate(override, [], false)
      if (probed) result = probed
    }
  } else {
    const candidates = [
      { command: 'uv', argsPrefix: ['run', '--no-project', 'python'], hasUv: true },
      { command: 'python3', argsPrefix: [], hasUv: false },
      { command: 'python', argsPrefix: [], hasUv: false },
    ]
    for (const candidate of candidates) {
      const probed = probeCandidate(candidate.command, candidate.argsPrefix, candidate.hasUv)
      if (probed) {
        result = probed
        break
      }
    }
  }

  _cachedRuntime = result
  _cachedOverrideKey = overrideKey
  return { ...result, argsPrefix: [...result.argsPrefix] }
}

/**
 * Validate optional `cwd` by resolving symlinks and ensuring it is an existing directory.
 *
 * @param {string | undefined} cwd
 * @returns {{ ok: boolean, cwd?: string, error?: string, message?: string }}
 */
function resolveValidatedCwd(cwd) {
  if (cwd === undefined || cwd === null || cwd === '') {
    return { ok: true, cwd: undefined }
  }
  if (typeof cwd !== 'string') {
    return { ok: false, error: 'invalid_cwd', message: 'cwd must be a string' }
  }
  try {
    const resolved = fs.realpathSync(cwd)
    const stat = fs.statSync(resolved)
    if (!stat.isDirectory()) {
      return { ok: false, error: 'invalid_cwd', message: 'cwd is not a directory' }
    }
    return { ok: true, cwd: resolved }
  } catch (err) {
    return {
      ok: false,
      error: 'invalid_cwd',
      message: err instanceof Error ? err.message : String(err),
    }
  }
}

/**
 * Attempt to parse JSON from the full stdout or its trailing JSON line/block.
 *
 * @param {string} stdout
 * @returns {{ parsed: boolean, value: any }}
 */
function parseTrailingJson(stdout) {
  const trimmed = stdout.trim()
  if (!trimmed) return { parsed: false, value: undefined }

  try {
    return { parsed: true, value: JSON.parse(trimmed) }
  } catch {
    // Fall through to trailing-line scan
  }

  const lines = trimmed.split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim()
    if (!line) continue
    try {
      return { parsed: true, value: JSON.parse(line) }
    } catch {
      // Keep scanning upward only across plausible multi-line JSON tails
      if (!line.endsWith('}') && !line.endsWith(']')) break
    }
  }

  const lastObj = trimmed.lastIndexOf('\n{')
  const lastArr = trimmed.lastIndexOf('\n[')
  const startIdx = Math.max(lastObj, lastArr)
  if (startIdx >= 0) {
    try {
      return { parsed: true, value: JSON.parse(trimmed.slice(startIdx + 1)) }
    } catch {
      // ignore
    }
  }

  return { parsed: false, value: undefined }
}

/**
 * Send a signal to a spawned child process (and its process group on POSIX when detached).
 *
 * @param {import('child_process').ChildProcess} child
 * @param {NodeJS.Signals} sig
 */
function signalChild(child, sig) {
  if (child.pid && process.platform !== 'win32') {
    try {
      process.kill(-child.pid, sig)
      return
    } catch {
      // Fall through to direct child kill
    }
  }
  try {
    child.kill(sig)
  } catch {
    // Child already exited
  }
}

/**
 * Execute inline Python code with JSON input over stdin and bounded stdout/stderr capture.
 * Strips secret environment variables, validates `cwd` with `fs.realpathSync`, enforces
 * a clean SIGTERM -> SIGKILL timeout, and parses trailing JSON output when present.
 *
 * @param {RunPythonJsonOptions} opts
 * @returns {Promise<RunPythonJsonResult>}
 */
function runPythonJson(opts) {
  if (!opts || typeof opts.code !== 'string' || opts.code.length === 0) {
    return Promise.resolve({
      ok: false,
      error: 'invalid_code',
      message: 'code must be a non-empty string',
    })
  }

  const cwdCheck = resolveValidatedCwd(opts.cwd)
  if (!cwdCheck.ok) {
    return Promise.resolve({
      ok: false,
      error: cwdCheck.error,
      message: cwdCheck.message,
    })
  }

  let encodedInput = ''
  if (opts.input !== undefined) {
    try {
      encodedInput = JSON.stringify(opts.input)
    } catch (err) {
      return Promise.resolve({
        ok: false,
        error: 'invalid_input',
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const runtime = detectPythonRuntime()
  if (!runtime.available || !runtime.command) {
    return Promise.resolve({
      ok: false,
      error: 'python_unavailable',
      runtime,
    })
  }

  const timeoutMs =
    typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? opts.timeoutMs
      : DEFAULT_TIMEOUT_MS
  const maxOutputBytes =
    typeof opts.maxOutputBytes === 'number' && Number.isFinite(opts.maxOutputBytes) && opts.maxOutputBytes > 0
      ? Math.floor(opts.maxOutputBytes)
      : DEFAULT_MAX_OUTPUT_BYTES

  const command = runtime.command
  const args = [...runtime.argsPrefix, '-u', '-c', opts.code]
  const isPosix = process.platform !== 'win32'

  return new Promise((resolve) => {
    /** @type {Buffer[]} */
    const stdoutChunks = []
    /** @type {Buffer[]} */
    const stderrChunks = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let stdoutTruncated = false
    let stderrTruncated = false
    let timedOut = false
    let settled = false

    /** @type {ReturnType<typeof setTimeout> | null} */
    let timeoutTimer = null
    /** @type {ReturnType<typeof setTimeout> | null} */
    let killTimer = null

    /**
     * @param {RunPythonJsonResult} payload
     */
    const finish = (payload) => {
      if (settled) return
      settled = true
      if (timeoutTimer) {
        clearTimeout(timeoutTimer)
        timeoutTimer = null
      }
      if (killTimer) {
        clearTimeout(killTimer)
        killTimer = null
      }
      resolve(payload)
    }

    /** @type {import('child_process').ChildProcess} */
    let child
    try {
      child = spawn(command, args, {
        cwd: cwdCheck.cwd,
        env: buildSanitizedEnv(process.env),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        detached: isPosix,
      })
    } catch (err) {
      finish({
        ok: false,
        error: 'spawn_error',
        message: err instanceof Error ? err.message : String(err),
        stdout: '',
        stderr: '',
        exitCode: null,
        signal: null,
        timedOut: false,
        runtime,
      })
      return
    }

    timeoutTimer = setTimeout(() => {
      timedOut = true
      signalChild(child, 'SIGTERM')
      killTimer = setTimeout(() => {
        signalChild(child, 'SIGKILL')
      }, SIGKILL_GRACE_MS)
      killTimer.unref?.()
    }, timeoutMs)
    timeoutTimer.unref?.()

    if (child.stdout) {
      child.stdout.on('data', (/** @type {Buffer} */ chunk) => {
        if (stdoutBytes >= maxOutputBytes) {
          stdoutTruncated = true
          return
        }
        const remaining = maxOutputBytes - stdoutBytes
        if (chunk.length > remaining) {
          stdoutChunks.push(chunk.subarray(0, remaining))
          stdoutBytes += remaining
          stdoutTruncated = true
        } else {
          stdoutChunks.push(chunk)
          stdoutBytes += chunk.length
        }
      })
    }

    if (child.stderr) {
      child.stderr.on('data', (/** @type {Buffer} */ chunk) => {
        if (stderrBytes >= maxOutputBytes) {
          stderrTruncated = true
          return
        }
        const remaining = maxOutputBytes - stderrBytes
        if (chunk.length > remaining) {
          stderrChunks.push(chunk.subarray(0, remaining))
          stderrBytes += remaining
          stderrTruncated = true
        } else {
          stderrChunks.push(chunk)
          stderrBytes += chunk.length
        }
      })
    }

    if (child.stdin) {
      child.stdin.on('error', () => {
        // Ignore EPIPE when Python exits without consuming stdin
      })
      if (encodedInput.length > 0) {
        child.stdin.write(encodedInput, 'utf8')
      }
      child.stdin.end()
    }

    child.once('error', (err) => {
      finish({
        ok: false,
        error: 'spawn_error',
        message: err.message,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        stdoutTruncated,
        stderrTruncated,
        exitCode: null,
        signal: null,
        timedOut,
        runtime,
      })
    })

    child.once('close', (exitCode, signal) => {
      const stdout = Buffer.concat(stdoutChunks).toString('utf8')
      const stderr = Buffer.concat(stderrChunks).toString('utf8')

      if (timedOut) {
        finish({
          ok: false,
          error: 'timeout',
          message: `Python execution timed out after ${timeoutMs}ms`,
          hasJson: false,
          stdout,
          stderr,
          stdoutTruncated,
          stderrTruncated,
          exitCode,
          signal,
          timedOut: true,
          runtime,
        })
        return
      }

      const parsed = stdoutTruncated ? { parsed: false, value: undefined } : parseTrailingJson(stdout)
      const ok = exitCode === 0
      finish({
        ok,
        ...(ok ? {} : { error: 'nonzero_exit' }),
        data: parsed.parsed ? parsed.value : undefined,
        hasJson: parsed.parsed,
        stdout,
        stderr,
        stdoutTruncated,
        stderrTruncated,
        exitCode,
        signal,
        timedOut: false,
        runtime,
      })
    })
  })
}

module.exports = {
  detectPythonRuntime,
  clearCache,
  runPythonJson,
  buildSanitizedEnv,
  EXPLICIT_SECRET_ENV_VARS,
  SECRET_ENV_PATTERN,
}
