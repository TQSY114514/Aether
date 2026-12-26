// @ts-check
'use strict'

/**
 * Lazy Python / uv sidecar bridge for ecosystem-exclusive tasks (data/PDF/ML/Python MCP).
 * Strictly Electron-free plain CommonJS so CLI, SDK, desktop main process, and tests
 * can all share it.
 *
 * Security invariants (Hermes 1.0):
 * - Strips API keys, tokens, secrets, passwords, private keys, AWS/Docker creds, and DATABASE_URL before spawn.
 * - Validates `cwd` via `fs.realpathSync` and confirms it is a directory.
 * - Caps captured stdout/stderr bytes and kills runaway children cleanly on timeout
 *   (SIGTERM -> SIGKILL fallback; process group kill on POSIX, taskkill /T /F on Windows).
 * - Never throws when Python/uv is absent; returns `{ ok: false, error: 'python_unavailable' }`.
 */

const fs = require('fs')
const path = require('path')
const { spawn, spawnSync } = require('child_process')
const { isSensitiveEnvKey } = require('../tools/envSanitizer')

const DEFAULT_TIMEOUT_MS = 15000
const DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024
const PROBE_TIMEOUT_MS = 1500
const PROBE_ASYNC_TIMEOUT_MS = 5000
const PROBE_MAX_OUTPUT_BYTES = 4096
const SIGKILL_GRACE_MS = 1000
const POST_SIGKILL_SETTLE_MS = 250

const SECRET_ENV_PATTERN = /_(API_KEY|TOKEN|SECRET|PASSWORD|PRIVATE_KEY)$/i
const EXPLICIT_SECRET_ENV_VARS = new Set([
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'DEEPSEEK_API_KEY',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'DOCKER_AUTH_CONFIG',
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
/** @type {Promise<PythonRuntimeInfo> | null} */
let _inFlightProbe = null
/** @type {string | null} */
let _inFlightOverrideKey = null
let _cacheEpoch = 0

/**
 * Build a sanitized copy of environment variables with secrets stripped.
 * Combines explicit legacy keys with `envSanitizer.isSensitiveEnvKey`.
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
    if (isSensitiveEnvKey(key)) continue
    clean[key] = value
  }
  return clean
}

/**
 * Resolve relative command paths containing a directory separator against `process.cwd()`
 * at discovery time so later calls with a different `opts.cwd` locate the same binary.
 *
 * @param {string} command
 * @returns {string}
 */
function normalizeCommandPath(command) {
  if ((command.includes('/') || command.includes('\\')) && !path.isAbsolute(command)) {
    return path.resolve(process.cwd(), command)
  }
  return command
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
  _cacheEpoch += 1
  _cachedRuntime = null
  _cachedOverrideKey = null
  _inFlightProbe = null
  _inFlightOverrideKey = null
}

/**
 * Build candidate commands for Python runtime probing.
 *
 * @param {string} overrideKey
 * @returns {Array<{ command: string, argsPrefix: string[], hasUv: boolean }>}
 */
function buildProbeCandidates(overrideKey) {
  if (overrideKey.startsWith('1:')) {
    const override = overrideKey.slice(2).trim()
    if (!override) return []
    const resolved = normalizeCommandPath(override)
    const base = path.basename(resolved).toLowerCase()
    const isUv = base === 'uv' || base === 'uv.exe'
    return isUv
      ? [{ command: resolved, argsPrefix: ['run', '--no-project', 'python'], hasUv: true }]
      : [{ command: resolved, argsPrefix: [], hasUv: false }]
  }
  return [
    { command: 'uv', argsPrefix: ['run', '--no-project', 'python'], hasUv: true },
    { command: 'python3', argsPrefix: [], hasUv: false },
    { command: 'python', argsPrefix: [], hasUv: false },
  ]
}

/**
 * Create an unavailable runtime info object.
 * @returns {PythonRuntimeInfo}
 */
function unavailableRuntime() {
  return {
    available: false,
    command: null,
    argsPrefix: [],
    version: null,
    hasUv: false,
  }
}

/**
 * Clone a runtime info object so callers cannot mutate cached state.
 * @param {PythonRuntimeInfo} info
 * @returns {PythonRuntimeInfo}
 */
function cloneRuntime(info) {
  return { ...info, argsPrefix: [...info.argsPrefix] }
}

/**
 * Parse a Python version string from `--version` stdout/stderr output.
 * @param {string} stdout
 * @param {string} stderr
 * @returns {string | null}
 */
function parsePythonVersion(stdout, stderr) {
  const combined = `${stdout || ''}\n${stderr || ''}`.trim()
  const match = combined.match(/Python\s+(\d+\.\d+(?:\.\d+)?)/i)
  return match ? match[1] : null
}

/**
 * Probe a single candidate command synchronously by running `<command> ...argsPrefix --version`.
 *
 * @param {string} command
 * @param {string[]} argsPrefix
 * @param {boolean} hasUv
 * @returns {PythonRuntimeInfo | null}
 */
function probeCandidate(command, argsPrefix, hasUv) {
  const resolvedCommand = normalizeCommandPath(command)
  try {
    const res = spawnSync(resolvedCommand, [...argsPrefix, '--version'], {
      encoding: 'utf8',
      timeout: PROBE_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      windowsHide: true,
      env: buildSanitizedEnv(process.env),
    })
    if (res.error || res.status !== 0) return null
    const version = parsePythonVersion(res.stdout || '', res.stderr || '')
    if (!version) return null
    return {
      available: true,
      command: resolvedCommand,
      argsPrefix: [...argsPrefix],
      version,
      hasUv,
    }
  } catch {
    return null
  }
}

/**
 * Probe a single candidate command asynchronously without blocking the event loop.
 * Enforces SIGTERM -> SIGKILL timeout escalation and settles even if pipes stay open.
 *
 * @param {string} command
 * @param {string[]} argsPrefix
 * @param {boolean} hasUv
 * @returns {Promise<PythonRuntimeInfo | null>}
 */
function probeCandidateAsync(command, argsPrefix, hasUv) {
  const resolvedCommand = normalizeCommandPath(command)
  const isPosix = process.platform !== 'win32'

  return new Promise((resolve) => {
    /** @type {Buffer[]} */
    const stdoutChunks = []
    /** @type {Buffer[]} */
    const stderrChunks = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let timedOut = false
    let closed = false
    let settled = false

    /** @type {ReturnType<typeof setTimeout> | null} */
    let timeoutTimer = null
    /** @type {ReturnType<typeof setTimeout> | null} */
    let killTimer = null
    /** @type {ReturnType<typeof setTimeout> | null} */
    let settleTimer = null

    const clearKillTimer = () => {
      if (killTimer) {
        clearTimeout(killTimer)
        killTimer = null
      }
    }

    const clearSettleTimer = () => {
      if (settleTimer) {
        clearTimeout(settleTimer)
        settleTimer = null
      }
    }

    /**
     * @param {PythonRuntimeInfo | null} result
     */
    const finish = (result) => {
      if (settled) return
      settled = true
      if (timeoutTimer) {
        clearTimeout(timeoutTimer)
        timeoutTimer = null
      }
      clearSettleTimer()
      if (closed && !(isPosix && timedOut)) {
        clearKillTimer()
      }
      resolve(result)
    }

    /** @type {import('child_process').ChildProcess} */
    let child
    try {
      child = spawn(resolvedCommand, [...argsPrefix, '--version'], {
        env: buildSanitizedEnv(process.env),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: isPosix,
      })
    } catch {
      closed = true
      finish(null)
      return
    }

    timeoutTimer = setTimeout(() => {
      timedOut = true
      signalChild(child, 'SIGTERM')
      killTimer = setTimeout(() => {
        if (!closed || (isPosix && timedOut)) {
          signalChild(child, 'SIGKILL')
        }
        if (!settled) {
          settleTimer = setTimeout(() => {
            child.stdout?.destroy()
            child.stderr?.destroy()
            finish(null)
          }, POST_SIGKILL_SETTLE_MS)
          settleTimer.unref?.()
        }
      }, SIGKILL_GRACE_MS)
      killTimer.unref?.()
    }, PROBE_ASYNC_TIMEOUT_MS)
    timeoutTimer.unref?.()

    if (child.stdout) {
      child.stdout.on('data', (/** @type {Buffer} */ chunk) => {
        if (stdoutBytes >= PROBE_MAX_OUTPUT_BYTES) return
        const remaining = PROBE_MAX_OUTPUT_BYTES - stdoutBytes
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
        stdoutChunks.push(slice)
        stdoutBytes += slice.length
      })
    }

    if (child.stderr) {
      child.stderr.on('data', (/** @type {Buffer} */ chunk) => {
        if (stderrBytes >= PROBE_MAX_OUTPUT_BYTES) return
        const remaining = PROBE_MAX_OUTPUT_BYTES - stderrBytes
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
        stderrChunks.push(slice)
        stderrBytes += slice.length
      })
    }

    child.once('error', () => {
      if (!child.pid) {
        closed = true
      }
      finish(null)
    })

    child.once('close', (exitCode) => {
      closed = true
      if (!timedOut || !isPosix) {
        clearKillTimer()
      }
      clearSettleTimer()
      if (timedOut || exitCode !== 0) {
        finish(null)
        return
      }
      const version = parsePythonVersion(
        Buffer.concat(stdoutChunks).toString('utf8'),
        Buffer.concat(stderrChunks).toString('utf8'),
      )
      if (!version) {
        finish(null)
        return
      }
      finish({
        available: true,
        command: resolvedCommand,
        argsPrefix: [...argsPrefix],
        version,
        hasUv,
      })
    })
  })
}

/**
 * Lazily detect an available Python runtime (`uv`, then `python3`, then `python`),
 * respecting `process.env.AETHER_PYTHON_BIN`. Results are cached until `clearCache()`
 * is called or `AETHER_PYTHON_BIN` changes.
 *
 * Prefer `detectPythonRuntimeAsync()` in async paths to avoid blocking the event loop.
 *
 * @returns {PythonRuntimeInfo}
 */
function detectPythonRuntime() {
  const overrideKey = getOverrideCacheKey()
  if (_cachedRuntime && _cachedOverrideKey === overrideKey) {
    return cloneRuntime(_cachedRuntime)
  }

  let result = unavailableRuntime()
  const candidates = buildProbeCandidates(overrideKey)
  for (const candidate of candidates) {
    const probed = probeCandidate(candidate.command, candidate.argsPrefix, candidate.hasUv)
    if (probed) {
      result = probed
      break
    }
  }

  _cachedRuntime = result
  _cachedOverrideKey = overrideKey
  return cloneRuntime(result)
}

/**
 * Asynchronously detect an available Python runtime (`uv`, then `python3`, then `python`)
 * without blocking the main process event loop. Deduplicates concurrent calls and shares
 * its cache with `detectPythonRuntime()`.
 *
 * @returns {Promise<PythonRuntimeInfo>}
 */
async function detectPythonRuntimeAsync() {
  const overrideKey = getOverrideCacheKey()
  if (_cachedRuntime && _cachedOverrideKey === overrideKey) {
    return cloneRuntime(_cachedRuntime)
  }

  if (_inFlightProbe && _inFlightOverrideKey === overrideKey) {
    const info = await _inFlightProbe
    return cloneRuntime(info)
  }

  const epoch = _cacheEpoch
  /** @type {Promise<PythonRuntimeInfo>} */
  let probePromise
  probePromise = (async () => {
    let result = unavailableRuntime()
    const candidates = buildProbeCandidates(overrideKey)
    for (const candidate of candidates) {
      const probed = await probeCandidateAsync(candidate.command, candidate.argsPrefix, candidate.hasUv)
      if (probed) {
        result = probed
        break
      }
    }

    if (_cacheEpoch === epoch && getOverrideCacheKey() === overrideKey) {
      _cachedRuntime = result
      _cachedOverrideKey = overrideKey
    }
    return result
  })().finally(() => {
    if (_inFlightProbe === probePromise) {
      _inFlightProbe = null
      _inFlightOverrideKey = null
    }
  })

  _inFlightProbe = probePromise
  _inFlightOverrideKey = overrideKey
  const info = await probePromise
  return cloneRuntime(info)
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
 * Return true if the character at `idx` is preceded only by horizontal whitespace
 * back to the start of its line (or start of text).
 *
 * @param {string} text
 * @param {number} idx
 * @returns {boolean}
 */
function startsAtLineBoundary(text, idx) {
  let cursor = idx - 1
  while (cursor >= 0 && (text[cursor] === ' ' || text[cursor] === '\t')) {
    cursor -= 1
  }
  return cursor < 0 || text[cursor] === '\n' || text[cursor] === '\r'
}

/**
 * Return true if the double-quote at `idx` is escaped by an odd number of backslashes.
 *
 * @param {string} text
 * @param {number} idx
 * @returns {boolean}
 */
function isEscapedQuote(text, idx) {
  let backslashes = 0
  let cursor = idx - 1
  while (cursor >= 0 && text[cursor] === '\\') {
    backslashes += 1
    cursor -= 1
  }
  return backslashes % 2 === 1
}

/**
 * Attempt to parse JSON from the full stdout or its trailing JSON line/block.
 * For pretty-printed multi-line arrays/objects preceded by diagnostic lines,
 * walks backward tracking matching brackets/braces (ignoring string literals).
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
    // Fall through to trailing block/line scan
  }

  const lastChar = trimmed[trimmed.length - 1]
  if (lastChar === '}' || lastChar === ']') {
    /** @type {string[]} */
    const stack = [lastChar === '}' ? '{' : '[']
    let inString = false

    for (let i = trimmed.length - 2; i >= 0; i--) {
      const ch = trimmed[i]
      if (ch === '"' && !isEscapedQuote(trimmed, i)) {
        inString = !inString
        continue
      }
      if (inString) continue

      if (ch === '}') {
        stack.push('{')
      } else if (ch === ']') {
        stack.push('[')
      } else if (ch === '{' || ch === '[') {
        if (stack[stack.length - 1] !== ch) break
        stack.pop()
        if (stack.length === 0) {
          if (startsAtLineBoundary(trimmed, i)) {
            try {
              return { parsed: true, value: JSON.parse(trimmed.slice(i)) }
            } catch {
              // ignore invalid JSON block
            }
          }
          break
        }
      }
    }
  } else {
    const lines = trimmed.split(/\r?\n/)
    const lastLine = lines[lines.length - 1].trim()
    if (lastLine) {
      try {
        return { parsed: true, value: JSON.parse(lastLine) }
      } catch {
        // ignore
      }
    }
  }

  return { parsed: false, value: undefined }
}

/**
 * Send a signal to a spawned child process (and its process tree/group).
 *
 * @param {import('child_process').ChildProcess} child
 * @param {NodeJS.Signals} sig
 */
function signalChild(child, sig) {
  if (child.pid && process.platform === 'win32') {
    let fallbackCalled = false
    const directKill = () => {
      if (fallbackCalled) return
      fallbackCalled = true
      try {
        child.kill(sig)
      } catch {
        // Child already exited
      }
    }
    try {
      const killer = spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], {
        stdio: 'ignore',
        windowsHide: true,
        shell: false,
      })
      killer.once('error', directKill)
      killer.once('close', directKill)
      killer.unref?.()
      return
    } catch {
      directKill()
      return
    }
  }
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
 * a clean SIGTERM -> SIGKILL timeout (process group / tree kill), and parses trailing JSON output.
 *
 * @param {RunPythonJsonOptions} opts
 * @returns {Promise<RunPythonJsonResult>}
 */
async function runPythonJson(opts) {
  if (!opts || typeof opts.code !== 'string' || opts.code.length === 0) {
    return {
      ok: false,
      error: 'invalid_code',
      message: 'code must be a non-empty string',
    }
  }

  const cwdCheck = resolveValidatedCwd(opts.cwd)
  if (!cwdCheck.ok) {
    return {
      ok: false,
      error: cwdCheck.error,
      message: cwdCheck.message,
    }
  }

  let encodedInput = ''
  if (opts.input !== undefined) {
    try {
      encodedInput = JSON.stringify(opts.input)
    } catch (err) {
      return {
        ok: false,
        error: 'invalid_input',
        message: err instanceof Error ? err.message : String(err),
      }
    }
  }

  const runtime = await detectPythonRuntimeAsync()
  if (!runtime.available || !runtime.command) {
    return {
      ok: false,
      error: 'python_unavailable',
      runtime,
    }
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
    let closed = false
    let settled = false

    /** @type {ReturnType<typeof setTimeout> | null} */
    let timeoutTimer = null
    /** @type {ReturnType<typeof setTimeout> | null} */
    let killTimer = null
    /** @type {ReturnType<typeof setTimeout> | null} */
    let settleTimer = null

    const clearKillTimer = () => {
      if (killTimer) {
        clearTimeout(killTimer)
        killTimer = null
      }
    }

    const clearSettleTimer = () => {
      if (settleTimer) {
        clearTimeout(settleTimer)
        settleTimer = null
      }
    }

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
      clearSettleTimer()
      // Only cancel SIGKILL escalation once the child has truly closed (and on POSIX,
      // keep the group SIGKILL timer armed if we timed out so SIGTERM-ignoring grandchildren die).
      if (closed && !(isPosix && timedOut)) {
        clearKillTimer()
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
      closed = true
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
        if (!closed || (isPosix && timedOut)) {
          signalChild(child, 'SIGKILL')
        }
        if (!settled) {
          // Grandchildren may keep inherited pipes open even after SIGKILL;
          // destroy our pipe ends and settle cleanly after a short grace window.
          settleTimer = setTimeout(() => {
            child.stdin?.destroy()
            child.stdout?.destroy()
            child.stderr?.destroy()
            finish({
              ok: false,
              error: 'timeout',
              message: `Python execution timed out after ${timeoutMs}ms`,
              hasJson: false,
              stdout: Buffer.concat(stdoutChunks).toString('utf8'),
              stderr: Buffer.concat(stderrChunks).toString('utf8'),
              stdoutTruncated,
              stderrTruncated,
              exitCode: child.exitCode,
              signal: child.signalCode,
              timedOut: true,
              runtime,
            })
          }, POST_SIGKILL_SETTLE_MS)
          settleTimer.unref?.()
        }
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
      if (!child.pid) {
        closed = true
      }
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
      closed = true
      if (!timedOut || !isPosix) {
        clearKillTimer()
      }
      clearSettleTimer()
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
  detectPythonRuntimeAsync,
  clearCache,
  runPythonJson,
  buildSanitizedEnv,
  EXPLICIT_SECRET_ENV_VARS,
  SECRET_ENV_PATTERN,
}
