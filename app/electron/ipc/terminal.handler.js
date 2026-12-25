// ─────────────────────────────────────────────────────────────────────────────
// app/electron/ipc/terminal.handler.js
//
// Integrated workspace terminal IPC surface backed by child_process.spawn.
// Enforces Hermes 1.0 security invariants:
//   - Secret environment variable stripping before spawn
//   - Symlink-resolved CWD validation against dangerous/sensitive roots
//   - Allowlisted shell executables
//   - Bounded ring buffer (256 KB) and max concurrent terminal cap (8)
//   - Clean termination of all spawned processes on app before-quit
// ─────────────────────────────────────────────────────────────────────────────

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { spawn: nodeSpawn } = require('child_process')
const {
  getWorkspaceRoot,
  getExplicitSessionCwd,
  isDangerousRoot,
  isSystemCriticalDir,
  isSensitivePath,
  hasUnsafeWindowsPrefix,
} = require('../tools/sandbox')

const MAX_BUFFER_BYTES = 256 * 1024 // 256 KB per terminal
const MAX_CONCURRENT_TERMINALS = 8
const MAX_TOTAL_RECORDS = 16

const SECRET_ENV_SUFFIX_RE = /_(API_KEY|TOKEN|SECRET|PASSWORD|PRIVATE_KEY)$/i
const SECRET_ENV_EXACT = new Set([
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'DEEPSEEK_API_KEY',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'AWS_SECRET_ACCESS_KEY',
])

const ALLOWED_SHELLS_WIN = new Map([
  ['powershell', { cmd: 'powershell.exe', args: ['-NoLogo'] }],
  ['powershell.exe', { cmd: 'powershell.exe', args: ['-NoLogo'] }],
  ['pwsh', { cmd: 'pwsh.exe', args: ['-NoLogo'] }],
  ['pwsh.exe', { cmd: 'pwsh.exe', args: ['-NoLogo'] }],
  ['cmd', { cmd: 'cmd.exe', args: [] }],
  ['cmd.exe', { cmd: 'cmd.exe', args: [] }],
])

const ALLOWED_SHELLS_POSIX = new Map([
  ['bash', { cmd: 'bash', args: [] }],
  ['sh', { cmd: 'sh', args: [] }],
  ['zsh', { cmd: 'zsh', args: [] }],
])

/** @type {Map<string, any>} */
const terminals = new Map()

function sanitizeEnv(sourceEnv = process.env) {
  const clean = {}
  if (!sourceEnv || typeof sourceEnv !== 'object') return clean
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue
    const upper = String(key).toUpperCase()
    if (SECRET_ENV_EXACT.has(upper)) continue
    if (SECRET_ENV_SUFFIX_RE.test(key)) continue
    clean[key] = String(value)
  }
  if (!clean.TERM) clean.TERM = 'dumb'
  if (!clean.NO_COLOR) clean.NO_COLOR = '1'
  return clean
}

function createRingBuffer(maxBytes = MAX_BUFFER_BYTES) {
  const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : MAX_BUFFER_BYTES
  let chunks = []
  let byteLength = 0

  return {
    append(text) {
      if (!text) return ''
      const str = String(text)
      let buf = Buffer.from(str, 'utf8')
      if (buf.length >= limit) {
        buf = buf.subarray(buf.length - limit)
        const trimmed = buf.toString('utf8')
        chunks = [trimmed]
        byteLength = buf.length
        return trimmed
      }
      chunks.push(str)
      byteLength += buf.length
      while (byteLength > limit && chunks.length > 0) {
        const excess = byteLength - limit
        const headBuf = Buffer.from(chunks[0], 'utf8')
        if (headBuf.length <= excess) {
          chunks.shift()
          byteLength -= headBuf.length
        } else {
          const sliced = headBuf.subarray(excess)
          chunks[0] = sliced.toString('utf8')
          byteLength -= excess
          break
        }
      }
      return str
    },
    getText() {
      return chunks.join('')
    },
    getByteLength() {
      return byteLength
    },
    clear() {
      chunks = []
      byteLength = 0
    },
  }
}

function appendRingBuffer(existing, chunk, maxBytes = MAX_BUFFER_BYTES) {
  const combined = `${existing || ''}${chunk || ''}`
  const buf = Buffer.from(combined, 'utf8')
  if (buf.length <= maxBytes) return combined
  return buf.subarray(buf.length - maxBytes).toString('utf8')
}

function isRestrictedTerminalDir(dirPath) {
  if (!dirPath) return true
  return (
    hasUnsafeWindowsPrefix(dirPath) ||
    isDangerousRoot(dirPath) ||
    isSystemCriticalDir(dirPath) ||
    isSensitivePath(dirPath)
  )
}

function resolveSafeTerminalCwd(db, opts = {}) {
  let raw = ''
  if (opts && typeof opts.cwd === 'string' && opts.cwd.trim()) {
    raw = opts.cwd.trim()
  } else if (opts && opts.sessionId != null && opts.sessionId !== '') {
    raw = getExplicitSessionCwd(db, opts.sessionId) || getWorkspaceRoot(opts.sessionId) || ''
  } else {
    raw = getWorkspaceRoot() || ''
  }
  if (!raw) raw = process.cwd()

  if (typeof raw !== 'string' || raw.includes('\0') || hasUnsafeWindowsPrefix(raw)) {
    return { ok: false, error: 'unsafe_cwd' }
  }

  const abs = path.resolve(raw)
  if (isRestrictedTerminalDir(abs)) {
    return { ok: false, error: 'restricted_cwd' }
  }

  let canonical
  try {
    canonical = fs.realpathSync(abs)
  } catch {
    return { ok: false, error: 'cwd_not_found' }
  }

  if (isRestrictedTerminalDir(canonical)) {
    return { ok: false, error: 'restricted_cwd' }
  }

  try {
    if (!fs.statSync(canonical).isDirectory()) {
      return { ok: false, error: 'cwd_not_directory' }
    }
  } catch {
    return { ok: false, error: 'cwd_not_found' }
  }

  return { ok: true, cwd: canonical }
}

function resolveShellSpec(requestedShell) {
  const req = typeof requestedShell === 'string' ? requestedShell.trim().toLowerCase() : ''
  if (process.platform === 'win32') {
    if (req && ALLOWED_SHELLS_WIN.has(req)) return ALLOWED_SHELLS_WIN.get(req)
    return { cmd: 'powershell.exe', args: ['-NoLogo'] }
  }
  if (req && ALLOWED_SHELLS_POSIX.has(req)) return ALLOWED_SHELLS_POSIX.get(req)
  if (fs.existsSync('/bin/bash') || fs.existsSync('/usr/bin/bash')) {
    return { cmd: 'bash', args: [] }
  }
  return { cmd: 'sh', args: [] }
}

function countRunningTerminals() {
  let count = 0
  for (const rec of terminals.values()) {
    if (rec.status === 'running') count++
  }
  return count
}

function pruneExitedRecords() {
  if (terminals.size <= MAX_TOTAL_RECORDS) return
  for (const [id, rec] of terminals.entries()) {
    if (terminals.size <= MAX_TOTAL_RECORDS) break
    if (rec.status !== 'running') terminals.delete(id)
  }
}

function serializeTerminal(rec, includeBuffer = false) {
  const info = {
    id: rec.id,
    sessionId: rec.sessionId,
    cwd: rec.cwd,
    shell: rec.shell,
    pid: rec.pid,
    status: rec.status,
    exitCode: rec.exitCode,
    exitSignal: rec.exitSignal,
    startedAt: rec.startedAt,
    endedAt: rec.endedAt,
    bufferBytes: rec.buffer.getByteLength(),
  }
  if (includeBuffer) info.buffer = rec.buffer.getText()
  return info
}

function terminateProcess(proc) {
  if (!proc || typeof proc.kill !== 'function') return
  try {
    if (process.platform === 'win32') {
      proc.kill()
    } else {
      proc.kill('SIGTERM')
      const timer = setTimeout(() => {
        try {
          if (proc.exitCode === null && !proc.killed) proc.kill('SIGKILL')
        } catch {}
      }, 1500)
      if (typeof timer.unref === 'function') timer.unref()
    }
  } catch {}
}

function cleanupAllTerminals() {
  for (const rec of terminals.values()) {
    if (rec.status === 'running') {
      rec.status = 'exited'
      rec.endedAt = Date.now()
      terminateProcess(rec.proc)
    }
  }
  terminals.clear()
}

function emitToRenderer(getWebContents, fallbackSender, channel, payload) {
  let wc = null
  try {
    wc = typeof getWebContents === 'function' ? getWebContents() : null
  } catch {}
  const target = wc || fallbackSender
  if (!target) return
  try {
    if (typeof target.isDestroyed === 'function' && target.isDestroyed()) return
    if (typeof target.send === 'function') target.send(channel, payload)
  } catch {}
}

function registerTerminalHandlers(ipcMain, db, getWebContents, deps = {}) {
  const spawnFn = typeof deps.spawn === 'function' ? deps.spawn : nodeSpawn
  const maxConcurrent = Number.isFinite(deps.maxConcurrent) && deps.maxConcurrent > 0
    ? Math.floor(deps.maxConcurrent)
    : MAX_CONCURRENT_TERMINALS
  const maxBufferBytes = Number.isFinite(deps.maxBufferBytes) && deps.maxBufferBytes > 0
    ? Math.floor(deps.maxBufferBytes)
    : MAX_BUFFER_BYTES

  ipcMain.handle('terminal:spawn', (event, opts = {}) => {
    if (opts != null && (typeof opts !== 'object' || Array.isArray(opts))) {
      return { ok: false, error: 'invalid_options' }
    }
    const o = opts || {}

    const sessionId = o.sessionId != null && o.sessionId !== '' ? o.sessionId : null
    if (o.reuse === true && sessionId != null) {
      for (const rec of terminals.values()) {
        if (rec.status === 'running' && String(rec.sessionId) === String(sessionId)) {
          return { ok: true, ...serializeTerminal(rec, true), reused: true }
        }
      }
    }

    if (countRunningTerminals() >= maxConcurrent) {
      return { ok: false, error: 'max_terminals_reached' }
    }

    const cwdRes = resolveSafeTerminalCwd(db, o)
    if (!cwdRes.ok) {
      return { ok: false, error: cwdRes.error }
    }

    const shellSpec = resolveShellSpec(o.shell)
    const env = sanitizeEnv(deps.env || process.env)

    let proc
    try {
      proc = spawnFn(shellSpec.cmd, shellSpec.args, {
        cwd: cwdRes.cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : 'spawn_failed' }
    }

    const id = `term_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`
    const sender = event && event.sender ? event.sender : null
    const rec = {
      id,
      sessionId,
      cwd: cwdRes.cwd,
      shell: shellSpec.cmd,
      pid: proc && typeof proc.pid === 'number' ? proc.pid : null,
      status: 'running',
      exitCode: null,
      exitSignal: null,
      startedAt: Date.now(),
      endedAt: null,
      proc,
      buffer: createRingBuffer(maxBufferBytes),
    }

    const onChunk = (stream) => (data) => {
      const chunk = Buffer.isBuffer(data) ? data.toString('utf8') : String(data ?? '')
      if (!chunk) return
      rec.buffer.append(chunk)
      emitToRenderer(getWebContents, sender, 'terminal:data', { id, chunk, stream })
    }

    if (proc && proc.stdout && typeof proc.stdout.on === 'function') {
      proc.stdout.on('data', onChunk('stdout'))
    }
    if (proc && proc.stderr && typeof proc.stderr.on === 'function') {
      proc.stderr.on('data', onChunk('stderr'))
    }

    const finalizeExit = (code, signal) => {
      if (rec.status !== 'running') return
      rec.status = 'exited'
      rec.exitCode = typeof code === 'number' ? code : null
      rec.exitSignal = signal != null ? String(signal) : null
      rec.endedAt = Date.now()
      emitToRenderer(getWebContents, sender, 'terminal:exit', {
        id,
        code: rec.exitCode,
        signal: rec.exitSignal,
      })
    }

    if (proc && typeof proc.on === 'function') {
      proc.on('close', (code, signal) => finalizeExit(code, signal))
      proc.on('error', (err) => {
        const msg = err && err.message ? `${err.message}\n` : 'terminal_process_error\n'
        rec.buffer.append(msg)
        emitToRenderer(getWebContents, sender, 'terminal:data', { id, chunk: msg, stream: 'stderr' })
        finalizeExit(-1, null)
      })
    }

    terminals.set(id, rec)
    pruneExitedRecords()

    return { ok: true, ...serializeTerminal(rec, true), reused: false }
  })

  ipcMain.handle('terminal:write', (_event, opts = {}) => {
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
      return { ok: false, error: 'invalid_options' }
    }
    const id = typeof opts.id === 'string' ? opts.id.trim() : ''
    if (!id) return { ok: false, error: 'invalid_id' }
    if (typeof opts.data !== 'string') return { ok: false, error: 'invalid_data' }

    const rec = terminals.get(id)
    if (!rec) return { ok: false, error: 'terminal_not_found' }
    if (rec.status !== 'running') return { ok: false, error: 'terminal_exited' }
    if (!rec.proc || !rec.proc.stdin || typeof rec.proc.stdin.write !== 'function') {
      return { ok: false, error: 'stdin_unavailable' }
    }

    const MAX_WRITE_BYTES = 64 * 1024
    if (Buffer.byteLength(opts.data, 'utf8') > MAX_WRITE_BYTES) {
      return { ok: false, error: 'write_too_large' }
    }

    try {
      rec.proc.stdin.write(opts.data)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : 'write_failed' }
    }
  })

  ipcMain.handle('terminal:kill', (_event, opts = {}) => {
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
      return { ok: false, error: 'invalid_options' }
    }
    const id = typeof opts.id === 'string' ? opts.id.trim() : ''
    if (!id) return { ok: false, error: 'invalid_id' }

    const rec = terminals.get(id)
    if (!rec) return { ok: false, error: 'terminal_not_found' }

    if (rec.status === 'running') {
      rec.status = 'exited'
      rec.endedAt = Date.now()
      terminateProcess(rec.proc)
    }
    terminals.delete(id)
    return { ok: true }
  })

  ipcMain.handle('terminal:list', (_event, opts = {}) => {
    if (opts != null && (typeof opts !== 'object' || Array.isArray(opts))) {
      return []
    }
    const filterSid = opts && opts.sessionId != null && opts.sessionId !== ''
      ? String(opts.sessionId)
      : null
    const list = []
    for (const rec of terminals.values()) {
      if (filterSid != null && String(rec.sessionId) !== filterSid) continue
      list.push(serializeTerminal(rec, true))
    }
    return list.sort((a, b) => b.startedAt - a.startedAt)
  })
}

module.exports = {
  registerTerminalHandlers,
  cleanupAllTerminals,
  sanitizeEnv,
  createRingBuffer,
  appendRingBuffer,
  resolveSafeTerminalCwd,
  resolveShellSpec,
  MAX_BUFFER_BYTES,
  MAX_CONCURRENT_TERMINALS,
}
