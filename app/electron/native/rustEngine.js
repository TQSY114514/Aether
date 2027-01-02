// @ts-check
'use strict'

/**
 * Node CJS bridge for the zero-dependency Rust engine (`native/aether-core`).
 * Strictly Electron-free so CLI, TUI, SDK, and CI can all use it safely.
 *
 * Every method falls back transparently to a pure-JS implementation when the
 * compiled native binary is not present or disabled via `AETHER_CORE_BIN`.
 */

const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')

const HARD_SKIP_DIRS = new Set(['.git', 'node_modules', 'target', 'dist', 'release'])
const BINARY_PROBE_BYTES = 8192
const MAX_FILE_BYTES = 10 * 1024 * 1024
const DEFAULT_MAX_FILES = 5000
const DEFAULT_MAX_MATCHES = 500

const DEFAULT_TIMEOUT_MS = 15000
const IDLE_SHUTDOWN_MS = 5 * 60 * 1000
const CRASH_WINDOW_MS = 30 * 1000
const MAX_CONSECUTIVE_CRASHES = 3
const CRASH_COOLDOWN_MS = 30 * 1000

// ── Persistent multiplexed --stdio NDJSON daemon state ──────────────────────

/** @type {import('child_process').ChildProcess | null} */
let daemonProc = null
/** @type {string | null} */
let daemonBin = null
/** @type {Promise<import('child_process').ChildProcess | null> | null} */
let spawnPromise = null
let nextReqId = 1
let stdoutBuf = ''
/** @type {Map<number, { resolve: (val: any) => void, timer: ReturnType<typeof setTimeout> }>} */
const pending = new Map()
/** @type {ReturnType<typeof setTimeout> | null} */
let idleTimer = null
/** @type {number[]} */
let crashTimestamps = []
let cooldownUntil = 0
let totalSpawns = 0
let restartCount = 0
let exitHookRegistered = false

/**
 * Locate the compiled `aether-core` binary.
 * Priority:
 *   1. `process.env.AETHER_CORE_BIN` (set to empty string or nonexistent path to force JS fallback)
 *   2. Packaged resources path: `<resourcesPath>/bin/aether-core[.exe]` or `<resourcesPath>/resources/bin/aether-core[.exe]`
 *   3. Repo dev release build: `<repo>/native/aether-core/target/release/aether-core[.exe]`
 *
 * @returns {string | null}
 */
function findCoreBinary() {
  if (Object.prototype.hasOwnProperty.call(process.env, 'AETHER_CORE_BIN')) {
    const override = String(process.env.AETHER_CORE_BIN || '').trim()
    if (!override) return null
    try {
      if (fs.existsSync(override) && fs.statSync(override).isFile()) return override
    } catch {
      return null
    }
    return null
  }

  const binName = process.platform === 'win32' ? 'aether-core.exe' : 'aether-core'
  const candidates = []

  // Packaged Electron resources path (no require('electron') needed)
  // Electron Builder copies app/resources to <resourcesPath>/resources.
  const resPath = /** @type {any} */ (process).resourcesPath
  if (typeof resPath === 'string' && resPath.length > 0) {
    candidates.push(path.join(resPath, 'bin', binName))
    candidates.push(path.join(resPath, 'resources', 'bin', binName))
  }

  // Repo dev build relative to app/electron/native/rustEngine.js
  const repoRoot = path.resolve(__dirname, '..', '..', '..')
  candidates.push(path.join(repoRoot, 'native', 'aether-core', 'target', 'release', binName))

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
    } catch {
      // continue checking
    }
  }
  return null
}

/**
 * @returns {boolean}
 */
function isCoreAvailable() {
  return findCoreBinary() !== null
}

/**
 * @param {any} stream
 */
function unrefStream(stream) {
  if (!stream) return
  if (typeof stream.unref === 'function') stream.unref()
  else if (stream._handle && typeof stream._handle.unref === 'function') stream._handle.unref()
}

/**
 * @param {any} stream
 */
function refStream(stream) {
  if (!stream) return
  if (typeof stream.ref === 'function') stream.ref()
  else if (stream._handle && typeof stream._handle.ref === 'function') stream._handle.ref()
}

/**
 * Keep the event loop alive only while requests are pending so an idle
 * daemon and its stdio pipes never hold CLI processes open for 5 minutes.
 *
 * @param {import('child_process').ChildProcess | null} proc
 * @param {boolean} shouldRef
 */
function setDaemonRefState(proc, shouldRef) {
  if (!proc) return
  try {
    if (shouldRef) {
      if (typeof proc.ref === 'function') proc.ref()
      refStream(proc.stdin)
      refStream(proc.stdout)
      refStream(proc.stderr)
    } else {
      if (typeof proc.unref === 'function') proc.unref()
      unrefStream(proc.stdin)
      unrefStream(proc.stdout)
      unrefStream(proc.stderr)
    }
  } catch {}
}

function clearIdleTimer() {
  if (idleTimer) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
}

function rescheduleIdleIfEmpty() {
  clearIdleTimer()
  if (!daemonProc || pending.size > 0) return
  setDaemonRefState(daemonProc, false)
  idleTimer = setTimeout(() => {
    idleTimer = null
    if (pending.size === 0 && daemonProc) {
      void shutdownDaemon()
    }
  }, IDLE_SHUTDOWN_MS)
  if (typeof idleTimer.unref === 'function') idleTimer.unref()
}

function drainPendingAsNull() {
  for (const [, entry] of pending) {
    clearTimeout(entry.timer)
    entry.resolve(null)
  }
  pending.clear()
}

/**
 * @param {import('child_process').ChildProcess | null | undefined} proc
 * @returns {boolean}
 */
function isProcAlive(proc) {
  return Boolean(proc && !proc.killed && proc.exitCode === null && proc.signalCode === null)
}

const MAX_STDOUT_BUF_BYTES = 32 * 1024 * 1024

/**
 * @param {boolean} [scheduleForceKill]
 */
function killDaemonSync(scheduleForceKill = false) {
  clearIdleTimer()
  const proc = daemonProc
  daemonProc = null
  spawnPromise = null
  stdoutBuf = ''
  drainPendingAsNull()
  if (proc) {
    try {
      proc.stdin?.end()
    } catch {}
    try {
      if (isProcAlive(proc)) {
        proc.kill()
        if (scheduleForceKill) {
          const forceKill = setTimeout(() => {
            try {
              if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
            } catch {}
          }, 1000)
          if (typeof forceKill.unref === 'function') forceKill.unref()
        }
      }
    } catch {}
  }
}

function ensureExitHook() {
  if (exitHookRegistered) return
  exitHookRegistered = true
  process.once('exit', () => {
    killDaemonSync(false)
  })
}

/**
 * Shut down the persistent Rust `--stdio` daemon cleanly.
 * Safe to call when no daemon is running.
 *
 * @returns {Promise<void>}
 */
function shutdownDaemon() {
  clearIdleTimer()
  const proc = daemonProc
  daemonProc = null
  spawnPromise = null
  stdoutBuf = ''
  drainPendingAsNull()

  if (!proc || proc.exitCode !== null || proc.signalCode !== null) {
    return Promise.resolve()
  }

  return new Promise((resolve) => {
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      clearTimeout(killTimer)
      resolve()
    }
    const killTimer = setTimeout(() => {
      try {
        if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
      } catch {}
      done()
    }, 1000)
    if (typeof killTimer.unref === 'function') killTimer.unref()

    proc.once('exit', done)
    proc.once('close', done)
    try {
      proc.stdin?.end()
    } catch {}
    try {
      if (!proc.killed) proc.kill('SIGTERM')
    } catch {
      done()
    }
  })
}

/**
 * @returns {{ running: boolean, pid: number | null, restarts: number, pending: number, lastBinary: string | null }}
 */
function getDaemonStats() {
  const running = isProcAlive(daemonProc)
  return {
    running,
    pid: running && daemonProc?.pid ? daemonProc.pid : null,
    restarts: restartCount,
    pending: pending.size,
    lastBinary: daemonBin,
  }
}

/**
 * @param {string} bin
 * @returns {Promise<import('child_process').ChildProcess | null>}
 */
function ensureDaemon(bin) {
  const prevBin = daemonBin
  if (prevBin && prevBin !== bin) {
    // Binary override changed: do not reuse a stale daemon or carry over its crash cooldown.
    crashTimestamps = []
    cooldownUntil = 0
    if (daemonProc) {
      void shutdownDaemon()
    }
  }

  if (Date.now() < cooldownUntil) {
    return Promise.resolve(null)
  }

  if (isProcAlive(daemonProc) && daemonBin === bin) {
    clearIdleTimer()
    return Promise.resolve(daemonProc)
  }

  if (spawnPromise && daemonBin === bin) {
    return spawnPromise
  }

  ensureExitHook()
  daemonBin = bin

  const p = new Promise((resolve) => {
    /** @type {import('child_process').ChildProcess} */
    let child
    try {
      child = spawn(bin, ['--stdio'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch {
      resolve(null)
      return
    }

    let settled = { value: false }
    /** @param {import('child_process').ChildProcess | null} val */
    const resolveOnce = (val) => {
      if (settled.value) return
      settled.value = true
      resolve(val)
    }

    const handleUnexpectedTermination = () => {
      if (daemonProc !== child) return
      daemonProc = null
      spawnPromise = null
      stdoutBuf = ''
      clearIdleTimer()
      drainPendingAsNull()

      const now = Date.now()
      crashTimestamps = crashTimestamps.filter((ts) => now - ts <= CRASH_WINDOW_MS)
      crashTimestamps.push(now)
      if (crashTimestamps.length >= MAX_CONSECUTIVE_CRASHES) {
        cooldownUntil = now + CRASH_COOLDOWN_MS
      }
    }

    // Attach error handlers BEFORE checking !child.pid so unhandled 'error'
    // events or EPIPE writes never crash Electron/Node.
    child.on('error', () => {
      handleUnexpectedTermination()
      resolveOnce(null)
    })

    child.stdin?.on('error', () => {
      handleUnexpectedTermination()
      resolveOnce(null)
    })

    if (!child.pid) {
      resolveOnce(null)
      return
    }

    if (totalSpawns > 0) restartCount++
    totalSpawns++

    daemonProc = child
    stdoutBuf = ''
    setDaemonRefState(child, false)

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => {
      if (daemonProc !== child) return
      stdoutBuf += chunk
      if (stdoutBuf.length > MAX_STDOUT_BUF_BYTES) {
        killDaemonSync(true)
        return
      }
      let nlIdx
      while ((nlIdx = stdoutBuf.indexOf('\n')) !== -1) {
        const line = stdoutBuf.slice(0, nlIdx).trim()
        stdoutBuf = stdoutBuf.slice(nlIdx + 1)
        if (!line) continue
        let msg
        try {
          msg = JSON.parse(line)
        } catch {
          continue
        }
        const id = typeof msg?.id === 'number' ? msg.id : null
        if (id === null) {
          // If the daemon returned a parse/protocol error without an id while
          // requests are pending, fail the oldest waiter immediately instead of
          // hanging until the full 15s timeout.
          if (msg && msg.ok === false && pending.size > 0) {
            const oldestKey = pending.keys().next().value
            if (oldestKey !== undefined) {
              const entry = pending.get(oldestKey)
              if (entry) {
                pending.delete(oldestKey)
                clearTimeout(entry.timer)
                rescheduleIdleIfEmpty()
                entry.resolve(msg)
              }
            }
          }
          continue
        }
        const entry = pending.get(id)
        if (!entry) continue
        pending.delete(id)
        clearTimeout(entry.timer)
        // Successful round-trip clears crash streak.
        crashTimestamps = []
        cooldownUntil = 0
        rescheduleIdleIfEmpty()
        entry.resolve(msg)
      }
    })

    // Drain stderr so the daemon never blocks on a full pipe buffer.
    child.stderr?.on('data', () => {})

    child.on('exit', () => {
      handleUnexpectedTermination()
    })

    resolveOnce(child)
  })

  spawnPromise = p
  p.finally(() => {
    if (spawnPromise === p) spawnPromise = null
  })
  return p
}

/**
 * Invoke the persistent Rust `--stdio` daemon for a single command.
 * Concurrent calls share one daemon process and are multiplexed by monotonic `id`.
 *
 * @param {string} cmd
 * @param {Record<string, any>} payload
 * @param {number} [timeoutMs]
 * @returns {Promise<any>}
 */
async function invokeBinary(cmd, payload, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const bin = findCoreBinary()
  if (!bin) {
    if (daemonProc) {
      await shutdownDaemon()
    }
    return null
  }

  const child = await ensureDaemon(bin)
  if (!child || !child.stdin || child.killed || child.exitCode !== null || child.stdin.destroyed) {
    return null
  }

  const id = nextReqId++
  const frame = JSON.stringify({ ...(payload || {}), id, cmd }) + '\n'

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      const entry = pending.get(id)
      if (!entry) return
      pending.delete(id)
      // Terminate wedged daemon so subsequent calls aren't stalled behind it.
      if (daemonProc === child) {
        killDaemonSync(true)
      } else {
        rescheduleIdleIfEmpty()
      }
      resolve(null)
    }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()

    pending.set(id, { resolve, timer })
    setDaemonRefState(child, true)
    clearIdleTimer()

    try {
      child.stdin?.write(frame, (err) => {
        if (!err) return
        const entry = pending.get(id)
        if (!entry) return
        pending.delete(id)
        clearTimeout(entry.timer)
        rescheduleIdleIfEmpty()
        resolve(null)
      })
    } catch {
      const entry = pending.get(id)
      if (entry) {
        pending.delete(id)
        clearTimeout(entry.timer)
      }
      rescheduleIdleIfEmpty()
      resolve(null)
    }
  })
}

// ── Pure-JS fallback implementations ────────────────────────────────────────

/**
 * @param {string} pat
 * @param {string} text
 * @returns {boolean}
 */
function globMatch(pat, text) {
  const reStr = '^' + pat
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '.*')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]') + '$'
  try {
    return new RegExp(reStr).test(text)
  } catch {
    return false
  }
}

/**
 * @param {string} dir
 * @returns {Array<{ pattern: string, dirOnly: boolean, anchored: boolean, negated: boolean }>}
 */
function loadGitignoreRules(dir) {
  const gi = path.join(dir, '.gitignore')
  if (!fs.existsSync(gi)) return []
  try {
    const content = fs.readFileSync(gi, 'utf8')
    const rules = []
    for (const rawLine of content.split(/\r?\n/)) {
      const trimmed = rawLine.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      let s = trimmed
      const negated = s.startsWith('!')
      if (negated) s = s.slice(1)
      const dirOnly = s.endsWith('/')
      if (dirOnly) s = s.slice(0, -1)
      const anchored = s.startsWith('/') || s.includes('/')
      if (s.startsWith('/')) s = s.slice(1)
      if (s) rules.push({ pattern: s, dirOnly, anchored, negated })
    }
    return rules
  } catch {
    return []
  }
}

/**
 * @param {string} relPath
 * @param {boolean} isDir
 * @param {Array<{ base: string, rules: Array<{ pattern: string, dirOnly: boolean, anchored: boolean, negated: boolean }> }>} stack
 * @returns {boolean}
 */
function isIgnored(relPath, isDir, stack) {
  let ignored = false
  for (const frame of stack) {
    let localRel = relPath
    if (frame.base) {
      const prefix = frame.base + '/'
      if (!relPath.startsWith(prefix)) continue
      localRel = relPath.slice(prefix.length)
    }
    const baseName = localRel.includes('/') ? localRel.slice(localRel.lastIndexOf('/') + 1) : localRel
    for (const r of frame.rules) {
      if (r.dirOnly && !isDir) continue
      const hit = r.anchored
        ? globMatch(r.pattern, localRel)
        : (globMatch(r.pattern, baseName) || globMatch(r.pattern, localRel))
      if (hit) ignored = !r.negated
    }
  }
  return ignored
}

/**
 * @param {string} root
 * @param {number} maxFiles
 * @param {boolean} [includeIgnored=false]
 * @param {boolean} [skipHidden=false]
 * @returns {{ files: Array<{ absPath: string, path: string, size: number, mtimeMs: number }>, truncated: boolean }}
 */
function walkFallbackSync(root, maxFiles, includeIgnored = false, skipHidden = false) {
  /** @type {Array<{ absPath: string, path: string, size: number, mtimeMs: number }>} */
  const files = []
  let truncated = false
  /** @type {Array<{ base: string, rules: Array<{ pattern: string, dirOnly: boolean, anchored: boolean, negated: boolean }> }>} */
  const stack = []

  /**
   * @param {string} dir
   * @param {string} relDir
   */
  function visit(dir, relDir) {
    if (files.length >= maxFiles) {
      truncated = true
      return
    }
    const localRules = includeIgnored ? [] : loadGitignoreRules(dir)
    const pushed = localRules.length > 0
    if (pushed) stack.push({ base: relDir, rules: localRules })

    let entries = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    } catch {
      if (pushed) stack.pop()
      return
    }

    for (const ent of entries) {
      if (files.length >= maxFiles) {
        truncated = true
        break
      }
      if (skipHidden && ent.name.startsWith('.')) continue
      if (ent.isSymbolicLink()) continue
      const rel = relDir ? `${relDir}/${ent.name}` : ent.name
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        if (!includeIgnored) {
          if (HARD_SKIP_DIRS.has(ent.name)) continue
          if (isIgnored(rel, true, stack)) continue
        }
        visit(full, rel)
      } else if (ent.isFile()) {
        if (!includeIgnored && isIgnored(rel, false, stack)) continue
        try {
          const st = fs.statSync(full)
          files.push({ absPath: full, path: rel, size: st.size, mtimeMs: Math.round(st.mtimeMs) })
        } catch {
          // ignore unreadable entries
        }
      }
    }

    if (pushed) stack.pop()
  }

  visit(root, '')
  return { files, truncated }
}

/**
 * @param {string} token
 * @returns {string}
 */
function redactToken(token) {
  if (token.length <= 8) return '[REDACTED]'
  return `${token.slice(0, 4)}...[REDACTED]`
}

/**
 * @param {string} text
 * @param {string | undefined} filePath
 * @returns {Array<{ kind: string, line: number, preview: string, path?: string }>}
 */
function scanSecretsTextFallback(text, filePath) {
  const findings = []
  const lines = String(text || '').split(/\r?\n/)
  const patterns = [
    { kind: 'private_key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
    { kind: 'anthropic_key', re: /\bsk-ant-[A-Za-z0-9._-]{16,}/ },
    { kind: 'openai_key', re: /\bsk-[A-Za-z0-9._-]{20,}/ },
    { kind: 'github_token', re: /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{16,})/ },
    { kind: 'aws_access_key', re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/ },
    { kind: 'bearer_token', re: /\bBearer\s+([A-Za-z0-9._~+/=-]{12,})/i, group: 1 },
    { kind: 'generic_secret', re: /\b(?:api_key|apikey|secret_key|webhook_secret|access_token|auth_token|password)["']?\s*[:=]\s*["']?([^\s"',;)}]{12,})/i, group: 1 },
  ]

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    for (const p of patterns) {
      const m = p.re.exec(line)
      if (!m) continue
      const raw = p.group ? m[p.group] : m[0]
      if (!raw) continue
      if (p.kind === 'bearer_token' || p.kind === 'generic_secret') {
        const lower = raw.toLowerCase()
        if (lower.includes('redacted') || lower.includes('example') || lower.includes('placeholder') || lower.includes('changeme') || raw.startsWith('$') || raw.startsWith('process.env')) {
          continue
        }
      }
      const preview = p.kind === 'private_key' ? '-----BEGIN [REDACTED] PRIVATE KEY-----' : redactToken(raw)
      /** @type {{ kind: string, line: number, preview: string, path?: string }} */
      const item = { kind: p.kind, line: i + 1, preview }
      if (filePath) item.path = filePath
      findings.push(item)
      if (p.kind === 'private_key') break
    }
  }
  return findings
}

/**
 * @param {string} text
 * @returns {import('../../shared/workbench-contracts').RustEstimateTokensResult}
 */
function estimateTokensFallback(text) {
  const s = String(text || '')
  if (!s) return { ok: true, tokens: 0, chars: 0, lines: 0, fallback: true }
  let chars = 0
  let lines = 1
  let cjk = 0
  let asciiWord = 0
  let codePunct = 0
  let whitespace = 0
  for (const ch of s) {
    chars++
    const cp = ch.codePointAt(0) || 0
    if (ch === '\n') {
      lines++
      whitespace++
    } else if (
      (cp >= 0x2e80 && cp <= 0x2eff) ||
      (cp >= 0x3000 && cp <= 0x303f) ||
      (cp >= 0x3040 && cp <= 0x30ff) ||
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0xac00 && cp <= 0xd7af) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xff00 && cp <= 0xffef)
    ) {
      cjk++
    } else if (/[A-Za-z0-9_]/.test(ch)) {
      asciiWord++
    } else if (/\s/.test(ch)) {
      whitespace++
    } else {
      codePunct++
    }
  }
  const score = cjk * 0.65 + asciiWord * 0.28 + codePunct * 0.55 + whitespace * 0.12
  return { ok: true, tokens: Math.max(1, Math.ceil(score)), chars, lines, fallback: true }
}

/**
 * @param {string} ch
 * @returns {boolean}
 */
function isCjkChar(ch) {
  const cp = ch.codePointAt(0) || 0
  return (
    (cp >= 0x2e80 && cp <= 0x2eff) ||
    (cp >= 0x3000 && cp <= 0x303f) ||
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xff00 && cp <= 0xffef)
  )
}

/**
 * @param {string} text
 * @returns {string[]}
 */
function tokenizeForPredict(text) {
  const tokens = []
  let current = ''
  for (const ch of String(text || '')) {
    if (isCjkChar(ch)) {
      if (current) {
        tokens.push(current.toLowerCase())
        current = ''
      }
      tokens.push(ch)
    } else if (/[\p{L}\p{N}_\-/.]/u.test(ch)) {
      current += ch
    } else if (current) {
      tokens.push(current.toLowerCase())
      current = ''
    }
  }
  if (current) tokens.push(current.toLowerCase())
  return tokens
}

/**
 * @param {string} prefix
 * @param {string} nextTok
 * @returns {string}
 */
function joinContinuation(prefix, nextTok) {
  const chars = Array.from(prefix)
  const prev = chars.length > 0 ? chars[chars.length - 1] : ''
  const next = Array.from(nextTok)[0] || ''
  if (!prev || !next) return `${prefix}${nextTok}`
  if (/\s/.test(prev)) return `${prefix}${nextTok}`
  if (isCjkChar(prev) && isCjkChar(next)) return `${prefix}${nextTok}`
  return `${prefix} ${nextTok}`
}

/**
 * @param {unknown} raw
 * @returns {number}
 */
function normalizeMaxSuggestions(raw) {
  if (raw === undefined || raw === null) return 3
  const n = Number(raw)
  if (!Number.isFinite(n)) return 3
  const t = Math.trunc(n)
  if (t <= 0) return 0
  return Math.min(5, t)
}

/**
 * @param {{ history?: string[], prefix?: string, maxSuggestions?: number }} opts
 * @returns {{ ok: true, suggestions: string[], source: 'local_ngram', durationUs: number, fallback: true }}
 */
function predictNextFallback(opts) {
  const t0 = process.hrtime.bigint()
  const limit = normalizeMaxSuggestions(opts?.maxSuggestions)
  if (limit === 0) {
    const durationUs = Number((process.hrtime.bigint() - t0) / 1000n)
    return { ok: true, suggestions: [], source: 'local_ngram', durationUs, fallback: true }
  }
  const rawHistory = Array.isArray(opts?.history) ? opts.history : []
  const cleaned = rawHistory.map((s) => String(s || '').trim()).filter(Boolean)
  const prefix = String(opts?.prefix || '')

  if (cleaned.length === 0) {
    const durationUs = Number((process.hrtime.bigint() - t0) / 1000n)
    return { ok: true, suggestions: [], source: 'local_ngram', durationUs, fallback: true }
  }

  const n = cleaned.length
  const prefixTrimmed = prefix.trim()
  const prefixTrimmedLower = prefixTrimmed.toLowerCase()
  const prefixLower = prefix.trimStart().toLowerCase()

  /** @type {Map<string, number>} */
  const freq = new Map()
  /** @type {Map<string, number>} */
  const lastIdx = new Map()
  /** @type {Map<string, string>} */
  const canonical = new Map()

  for (let i = 0; i < n; i++) {
    const item = cleaned[i]
    const key = item.toLowerCase()
    freq.set(key, (freq.get(key) || 0) + 1)
    lastIdx.set(key, i)
    canonical.set(key, item)
  }

  /** @type {Map<string, Map<string, number>>} */
  const promptBigram = new Map()
  /** @type {Map<string, Map<string, number>>} */
  const promptTrigram = new Map()

  for (let i = 0; i < n; i++) {
    if (i + 1 < n) {
      const p1 = cleaned[i].toLowerCase()
      const nxt = cleaned[i + 1].toLowerCase()
      let m = promptBigram.get(p1)
      if (!m) { m = new Map(); promptBigram.set(p1, m) }
      m.set(nxt, (m.get(nxt) || 0) + 1)
    }
    if (i + 2 < n) {
      const k = `${cleaned[i].toLowerCase()}\u0000${cleaned[i + 1].toLowerCase()}`
      const nxt = cleaned[i + 2].toLowerCase()
      let m = promptTrigram.get(k)
      if (!m) { m = new Map(); promptTrigram.set(k, m) }
      m.set(nxt, (m.get(nxt) || 0) + 1)
    }
  }

  /** @type {Map<string, { text: string, score: number }>} */
  const ranked = new Map()
  /**
   * @param {string} cand
   * @param {number} score
   */
  const pushRanked = (cand, score) => {
    const trimmed = cand.trim()
    if (!trimmed) return
    const k = trimmed.toLowerCase()
    const prev = ranked.get(k)
    if (!prev || score > prev.score) ranked.set(k, { text: trimmed, score })
  }

  if (prefixTrimmedLower) {
    const prefixCharLen = Array.from(prefixTrimmed).length
    for (const [key, orig] of canonical) {
      if (key === prefixLower || key === prefixTrimmedLower) continue
      const r = ((lastIdx.get(key) || 0) + 1) / n
      const f = freq.get(key) || 1
      if (key.startsWith(prefixLower)) {
        pushRanked(orig, 100 + r * 12 + Math.log1p(f) * 18)
      } else if (prefixCharLen >= 2 && key.includes(prefixLower)) {
        pushRanked(orig, 40 + r * 8 + Math.log1p(f) * 10)
      }
    }

    if (ranked.size < limit) {
      /** @type {Map<string, Map<string, number>>} */
      const tokBigram = new Map()
      /** @type {Map<string, Map<string, number>>} */
      const tokTrigram = new Map()
      for (const item of cleaned) {
        const toks = tokenizeForPredict(item)
        for (let i = 0; i < toks.length; i++) {
          if (i + 1 < toks.length) {
            let m = tokBigram.get(toks[i])
            if (!m) { m = new Map(); tokBigram.set(toks[i], m) }
            m.set(toks[i + 1], (m.get(toks[i + 1]) || 0) + 1)
          }
          if (i + 2 < toks.length) {
            const k = `${toks[i]}\u0000${toks[i + 1]}`
            let m = tokTrigram.get(k)
            if (!m) { m = new Map(); tokTrigram.set(k, m) }
            m.set(toks[i + 2], (m.get(toks[i + 2]) || 0) + 1)
          }
        }
      }

      const ptoks = tokenizeForPredict(prefixTrimmed)
      /** @type {Map<string, number>} */
      const nextScores = new Map()
      if (ptoks.length >= 2) {
        const k = `${ptoks[ptoks.length - 2]}\u0000${ptoks[ptoks.length - 1]}`
        const t = tokTrigram.get(k)
        if (t) {
          for (const [tok, count] of t) {
            nextScores.set(tok, (nextScores.get(tok) || 0) + 25 + count * 10)
          }
        }
      }
      if (ptoks.length >= 1) {
        const t = tokBigram.get(ptoks[ptoks.length - 1])
        if (t) {
          for (const [tok, count] of t) {
            nextScores.set(tok, (nextScores.get(tok) || 0) + 10 + count * 5)
          }
        }
      }

      const sortedNext = Array.from(nextScores.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      for (const [tok, sc] of sortedNext.slice(0, limit * 2)) {
        const cand = joinContinuation(prefix, tok)
        if (cand.trim().toLowerCase() !== prefixTrimmedLower) {
          // Monotonic saturation in (15, 39): preserves trigram/frequency ordering
          // without tying at 20 or exceeding substring (40+) / prefix (100+) tiers.
          pushRanked(cand, 15 + (sc / (sc + 20)) * 24)
        }
      }
    }
  } else {
    const prev1 = cleaned[n - 1].toLowerCase()
    if (n >= 2) {
      const k = `${cleaned[n - 2].toLowerCase()}\u0000${prev1}`
      const t = promptTrigram.get(k)
      if (t) {
        for (const [nxt, count] of t) {
          const orig = canonical.get(nxt)
          if (orig) {
            const r = ((lastIdx.get(nxt) || 0) + 1) / n
            pushRanked(orig, 80 + count * 15 + r * 5)
          }
        }
      }
    }
    const b = promptBigram.get(prev1)
    if (b) {
      for (const [nxt, count] of b) {
        const orig = canonical.get(nxt)
        if (orig) {
          const r = ((lastIdx.get(nxt) || 0) + 1) / n
          pushRanked(orig, 50 + count * 10 + r * 5)
        }
      }
    }
    for (const [key, orig] of canonical) {
      if (key === prev1 && canonical.size > 1) continue
      const r = ((lastIdx.get(key) || 0) + 1) / n
      const f = freq.get(key) || 1
      pushRanked(orig, 10 + r * 10 + Math.log1p(f) * 8)
    }
  }

  const items = Array.from(ranked.values()).sort((a, b) => b.score - a.score || a.text.localeCompare(b.text))
  const seen = new Set()
  /** @type {string[]} */
  const suggestions = []
  for (const item of items) {
    const k = item.text.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    suggestions.push(item.text)
    if (suggestions.length >= limit) break
  }
  const durationUs = Number((process.hrtime.bigint() - t0) / 1000n)
  return { ok: true, suggestions, source: 'local_ngram', durationUs, fallback: true }
}

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * @returns {Promise<import('../../shared/workbench-contracts').RustPingResult>}
 */
async function ping() {
  const res = await invokeBinary('ping', {})
  if (res && res.ok) return res
  return {
    ok: true,
    engine: 'aether-core-js-fallback',
    version: '0.1.0',
    capabilities: ['walk', 'grep', 'scan_secrets', 'estimate_tokens', 'predict_next'],
    fallback: true,
  }
}

/**
 * @param {import('../../shared/workbench-contracts').RustWalkOptions} opts
 * @returns {Promise<import('../../shared/workbench-contracts').RustWalkResult>}
 */
async function walk(opts) {
  const root = String(opts?.root || '')
  const maxFiles = Number(opts?.maxFiles || DEFAULT_MAX_FILES)
  const includeIgnored = Boolean(opts?.includeIgnored)
  const skipHidden = Boolean(opts?.skipHidden)
  const res = await invokeBinary('walk', { root, maxFiles, includeIgnored, skipHidden })
  if (
    res &&
    res.ok &&
    (!includeIgnored || res.includeIgnored === true) &&
    (!skipHidden || res.skipHidden === true)
  ) {
    return res
  }

  if (!root || !fs.existsSync(root)) {
    return { ok: false, files: [], truncated: false, fallback: true, error: `Path does not exist: ${root}` }
  }
  const out = walkFallbackSync(root, Math.max(1, maxFiles), includeIgnored, skipHidden)
  return {
    ok: true,
    files: out.files.map(({ path: rel, size, mtimeMs }) => ({ path: rel, size, mtimeMs })),
    truncated: out.truncated,
    fallback: true,
  }
}

/**
 * @param {import('../../shared/workbench-contracts').RustGrepOptions} opts
 * @returns {Promise<import('../../shared/workbench-contracts').RustGrepResult>}
 */
async function grep(opts) {
  const root = String(opts?.root || '')
  const query = String(opts?.query || '')
  const caseSensitive = Boolean(opts?.caseSensitive)
  const extensions = Array.isArray(opts?.extensions) ? opts.extensions : []
  const maxMatches = Number(opts?.maxMatches || DEFAULT_MAX_MATCHES)
  const maxFiles = Number(opts?.maxFiles || 10000)
  const includeIgnored = Boolean(opts?.includeIgnored)
  const skipHidden = Boolean(opts?.skipHidden)

  const res = await invokeBinary('grep', {
    root,
    query,
    caseSensitive,
    extensions,
    maxMatches,
    maxFiles,
    includeIgnored,
    skipHidden,
  })
  if (
    res &&
    res.ok &&
    (!includeIgnored || res.includeIgnored === true) &&
    (!skipHidden || res.skipHidden === true)
  ) {
    return res
  }

  const start = Date.now()
  if (!query) {
    return { ok: false, matches: [], truncated: false, durationMs: 0, fallback: true, error: 'Query must not be empty' }
  }
  if (!root || !fs.existsSync(root)) {
    return { ok: false, matches: [], truncated: false, durationMs: 0, fallback: true, error: `Path does not exist: ${root}` }
  }

  const normalizedExts = extensions.map((e) => e.replace(/^\./, '').toLowerCase()).filter(Boolean)
  const needle = caseSensitive ? query : query.toLowerCase()
  const trimStart = !/^\s/.test(query)
  const trimEnd = !/\s$/.test(query)
  const { files, truncated: walkTruncated } = walkFallbackSync(root, Math.max(1, maxFiles), includeIgnored, skipHidden)
  /** @type {Array<{ path: string, line: number, column: number, text: string }>} */
  const matches = []
  let truncated = walkTruncated

  for (const f of files) {
    if (matches.length >= maxMatches) {
      truncated = true
      break
    }
    if (f.size > MAX_FILE_BYTES) continue
    if (normalizedExts.length > 0) {
      const lower = f.path.toLowerCase()
      if (!normalizedExts.some((e) => lower.endsWith(`.${e}`))) continue
    }
    let buf
    try {
      buf = fs.readFileSync(f.absPath)
    } catch {
      continue
    }
    const probe = buf.subarray(0, Math.min(buf.length, BINARY_PROBE_BYTES))
    if (probe.includes(0)) continue

    const lines = buf.toString('utf8').split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      if (matches.length >= maxMatches) {
        truncated = true
        break
      }
      const line = lines[i]
      let previewSource = line
      if (trimStart && trimEnd) previewSource = line.trim()
      else if (trimStart) previewSource = line.trimStart()
      else if (trimEnd) previewSource = line.trimEnd()
      const hay = caseSensitive ? previewSource : previewSource.toLowerCase()
      let col = hay.indexOf(needle)
      if (col !== -1) {
        if (!trimStart && col + query.length > 400 && /^\s+$/.test(previewSource.slice(0, col))) {
          previewSource = previewSource.slice(col)
          col = 0
        }
        const preview = previewSource.length > 400 ? `${previewSource.slice(0, 400)}...` : previewSource
        matches.push({ path: f.path, line: i + 1, column: col + 1, text: preview })
      }
    }
  }

  return { ok: true, matches, truncated, durationMs: Date.now() - start, fallback: true }
}

/**
 * @param {import('../../shared/workbench-contracts').RustScanSecretsOptions} opts
 * @returns {Promise<import('../../shared/workbench-contracts').RustScanSecretsResult>}
 */
async function scanSecrets(opts) {
  const payload = {}
  if (typeof opts?.text === 'string') payload.text = opts.text
  if (Array.isArray(opts?.paths)) payload.paths = opts.paths

  const res = await invokeBinary('scan_secrets', payload)
  if (res && res.ok) return res

  /** @type {Array<{ kind: string, line: number, preview: string, path?: string }>} */
  const findings = []
  if (typeof opts?.text === 'string') {
    findings.push(...scanSecretsTextFallback(opts.text, undefined))
  }
  if (Array.isArray(opts?.paths)) {
    for (const p of opts.paths) {
      try {
        const content = fs.readFileSync(p, 'utf8')
        findings.push(...scanSecretsTextFallback(content, p))
      } catch {
        // skip unreadable path
      }
    }
  }
  return { ok: true, findings, fallback: true }
}

/**
 * @param {string} text
 * @returns {Promise<import('../../shared/workbench-contracts').RustEstimateTokensResult>}
 */
async function estimateTokens(text) {
  const s = String(text || '')
  // Benchmark showed NDJSON stdio overhead (~0.4ms) outweighs Rust savings on tiny strings;
  // large payloads (~160KB+) run ~2.7x faster in native Rust.
  if (s.length < 4096) return estimateTokensFallback(s)
  const res = await invokeBinary('estimate_tokens', { text: s })
  if (res && res.ok) return res
  return estimateTokensFallback(s)
}

/**
 * Zero-token local N-gram next-prompt/continuation predictor.
 *
 * @param {{ history?: string[], prefix?: string, maxSuggestions?: number }} opts
 * @returns {Promise<{ ok: boolean, suggestions: string[], source: string, durationUs: number, fallback?: boolean }>}
 */
async function predictNext(opts) {
  const history = Array.isArray(opts?.history) ? opts.history.map((s) => String(s || '')) : []
  const prefix = String(opts?.prefix || '')
  const maxSuggestions = normalizeMaxSuggestions(opts?.maxSuggestions)
  if (maxSuggestions === 0) {
    return {
      ok: true,
      suggestions: [],
      source: 'local_ngram',
      durationUs: 0,
      ...(isCoreAvailable() ? {} : { fallback: true }),
    }
  }
  const res = await invokeBinary('predict_next', { history, prefix, maxSuggestions })
  if (res && res.ok && Array.isArray(res.suggestions)) return res
  return predictNextFallback({ history, prefix, maxSuggestions })
}

module.exports = {
  findCoreBinary,
  isCoreAvailable,
  ping,
  walk,
  grep,
  scanSecrets,
  estimateTokens,
  predictNext,
  shutdownDaemon,
  getDaemonStats,
}
