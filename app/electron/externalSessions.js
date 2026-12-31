'use strict'

// Read-only discovery and preview of external CLI agent sessions (Alma-inspired):
//   - Claude Code: ~/.claude/projects/**/*.jsonl
//   - Codex:       ~/.codex/sessions/**/*.jsonl
// Strictly read-only, symlink-contained under the discovered root directories,
// async/entry-bounded so large history trees never stall the main thread, and
// token-mapped at the IPC boundary so absolute home-dir paths are never exposed
// to the renderer.

const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')

const MAX_SCAN_DEPTH = 5
const MAX_CANDIDATE_FILES = 200
const MAX_VISITED_PER_PROJECT = 500
const MAX_VISITED_TOTAL = 2500
const MAX_TOKEN_CACHE = 512
const HEAD_READ_BYTES = 16 * 1024
const TAIL_READ_BYTES = 64 * 1024
const MAX_TITLE_CHARS = 120
const MAX_PREVIEW_TEXT = 1000
const MAX_TOKEN_LENGTH = 128

// XML-wrapped system context emitted by Codex as role="user" response_items
const CODEX_GENERATED_PREFIX_RE = /^(?:<environment_context>|<user_instructions>|<permissions instructions>|<collaboration_mode>|<turn_aborted>)/i

/** @type {Map<string, { source: string, realPath: string, homeDir?: string }>} */
const _tokenToEntry = new Map()
/** @type {Map<string, string>} */
const _keyToToken = new Map()

function _realpathSync(targetPath) {
  const fn = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native : fs.realpathSync
  return fn(targetPath)
}

async function _realpathAsync(targetPath) {
  return fs.promises.realpath(targetPath)
}

function _normForCompare(p) {
  if (process.platform === 'win32') {
    return path.resolve(p).replace(/^\\\\\?\\/, '').toLowerCase()
  }
  return p
}

function _issueToken(source, realPath, homeDir) {
  const key = `${source}:${realPath}`
  const existing = _keyToToken.get(key)
  if (existing && _tokenToEntry.has(existing)) {
    // Refresh insertion order for true LRU eviction
    const entry = _tokenToEntry.get(existing)
    _tokenToEntry.delete(existing)
    _tokenToEntry.set(existing, entry)
    _keyToToken.delete(key)
    _keyToToken.set(key, existing)
    return existing
  }
  if (_tokenToEntry.size >= MAX_TOKEN_CACHE) {
    const oldest = _tokenToEntry.keys().next().value
    if (oldest) {
      const oldEntry = _tokenToEntry.get(oldest)
      _tokenToEntry.delete(oldest)
      if (oldEntry) _keyToToken.delete(`${oldEntry.source}:${oldEntry.realPath}`)
    }
  }
  const token = crypto.randomBytes(12).toString('hex')
  _tokenToEntry.set(token, { source, realPath, homeDir })
  _keyToToken.set(key, token)
  return token
}

function _isWithinRealDir(rootReal, targetReal) {
  const r = _normForCompare(rootReal)
  const t = _normForCompare(targetReal)
  return t === r || t.startsWith(r.endsWith(path.sep) ? r : r + path.sep)
}

function _getSourceRoots(homeDir) {
  const home = homeDir ? path.resolve(String(homeDir)) : os.homedir()
  return [
    { source: 'claude-code', dir: path.join(home, '.claude', 'projects') },
    { source: 'codex', dir: path.join(home, '.codex', 'sessions') },
  ]
}

async function _walkJsonlAsync(rootReal, currentDir, depth, out, state, branchBudget) {
  if (
    depth > MAX_SCAN_DEPTH ||
    out.length >= MAX_CANDIDATE_FILES ||
    state.totalVisited >= MAX_VISITED_TOTAL ||
    branchBudget.visited >= branchBudget.limit
  ) return
  let entries
  try {
    entries = await fs.promises.readdir(currentDir, { withFileTypes: true })
  } catch {
    return
  }
  // Visit newest-named date directories/files first (e.g. Codex YYYY/MM/DD)
  entries.sort((a, b) => b.name.localeCompare(a.name))
  for (const ent of entries) {
    if (
      out.length >= MAX_CANDIDATE_FILES ||
      state.totalVisited >= MAX_VISITED_TOTAL ||
      branchBudget.visited >= branchBudget.limit
    ) break
    state.totalVisited += 1
    branchBudget.visited += 1
    const full = path.join(currentDir, ent.name)
    let lst
    try {
      lst = await fs.promises.lstat(full)
    } catch {
      continue
    }
    // Never follow symlinks outside or into loops
    if (lst.isSymbolicLink()) continue
    if (lst.isDirectory()) {
      // Give each top-level project/year folder its own visit cap so one huge
      // project cannot starve sibling folders.
      const nextBudget = depth === 0 ? { visited: 0, limit: MAX_VISITED_PER_PROJECT } : branchBudget
      await _walkJsonlAsync(rootReal, full, depth + 1, out, state, nextBudget)
    } else if (lst.isFile() && ent.name.endsWith('.jsonl')) {
      let realPath
      try {
        realPath = await _realpathAsync(full)
      } catch {
        continue
      }
      if (!_isWithinRealDir(rootReal, realPath)) continue
      out.push({ path: realPath, mtimeMs: lst.mtimeMs, size: lst.size })
    }
  }
}

function _readSlice(filePath, start, length) {
  const safeStart = Math.max(0, start)
  const safeLen = Math.max(0, length)
  const fd = fs.openSync(filePath, 'r')
  try {
    const buf = Buffer.alloc(safeLen)
    const bytesRead = fs.readSync(fd, buf, 0, safeLen, safeStart)
    return buf.subarray(0, bytesRead)
  } finally {
    fs.closeSync(fd)
  }
}

function _extractText(content) {
  if (typeof content === 'string') return content.trim()
  if (Array.isArray(content)) {
    const parts = []
    for (const part of content) {
      if (typeof part === 'string') parts.push(part)
      else if (part && typeof part === 'object' && typeof part.text === 'string') parts.push(part.text)
    }
    return parts.join('\n').trim()
  }
  return ''
}

function _isCodexGeneratedContext(text) {
  const trimmed = String(text || '').trimStart()
  if (CODEX_GENERATED_PREFIX_RE.test(trimmed)) return true
  const trimmedEnd = trimmed.trimEnd()
  return trimmed.startsWith('# AGENTS.md instructions for ') && /<\/INSTRUCTIONS>$/i.test(trimmedEnd)
}

function _parseJsonlMessage(line) {
  const trimmed = line.trim()
  if (!trimmed || !trimmed.startsWith('{')) return null
  let obj
  try {
    obj = JSON.parse(trimmed)
  } catch {
    return null
  }
  if (!obj || typeof obj !== 'object') return null

  // Claude Code shape: { type: 'user'|'assistant', message: { role, content }, cwd, timestamp }
  if (obj.message && typeof obj.message === 'object') {
    const role = obj.message.role || (obj.type === 'user' || obj.type === 'assistant' ? obj.type : null)
    const text = _extractText(obj.message.content)
    if (role && text) {
      return {
        role: role === 'user' ? 'user' : 'assistant',
        text,
        cwd: typeof obj.cwd === 'string' ? obj.cwd : null,
        timestamp: typeof obj.timestamp === 'string' ? obj.timestamp : null,
      }
    }
  }

  // Codex shape: { type: 'session_meta', payload: { cwd } } or { type: 'response_item', payload: { role, content } }
  if (obj.type === 'session_meta' && obj.payload && typeof obj.payload === 'object') {
    return {
      meta: true,
      cwd: typeof obj.payload.cwd === 'string' ? obj.payload.cwd : null,
      timestamp: typeof obj.payload.timestamp === 'string' ? obj.payload.timestamp : null,
    }
  }
  if (obj.type === 'response_item' && obj.payload && typeof obj.payload === 'object') {
    const role = obj.payload.role
    const text = _extractText(obj.payload.content)
    if (role === 'user' && _isCodexGeneratedContext(text)) return null
    if ((role === 'user' || role === 'assistant') && text) {
      return {
        role,
        text,
        cwd: null,
        timestamp: typeof obj.timestamp === 'string' ? obj.timestamp : null,
      }
    }
  }

  return null
}

function _summarizeSession(source, entry, homeDir) {
  let title = path.basename(entry.path, '.jsonl')
  let cwd = null
  try {
    const head = _readSlice(entry.path, 0, Math.min(entry.size, HEAD_READ_BYTES)).toString('utf8')
    const lines = head.split(/\r?\n/)
    for (const line of lines) {
      const parsed = _parseJsonlMessage(line)
      if (!parsed) continue
      if (!cwd && parsed.cwd) cwd = parsed.cwd
      if (parsed.role === 'user' && parsed.text) {
        const oneLine = parsed.text.replace(/\s+/g, ' ').trim()
        if (oneLine) {
          title = oneLine.length > MAX_TITLE_CHARS ? `${oneLine.slice(0, MAX_TITLE_CHARS)}…` : oneLine
          break
        }
      }
    }
  } catch {}
  const token = _issueToken(source, entry.path, homeDir)
  return {
    id: token,
    token,
    source,
    title,
    cwd,
    updatedAt: Math.round(entry.mtimeMs),
    sizeBytes: entry.size,
  }
}

async function listExternalSessions({ homeDir, limit = 16 } = {}) {
  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 16))
  const found = []
  for (const { source, dir } of _getSourceRoots(homeDir)) {
    let rootReal
    try {
      const lst = await fs.promises.lstat(dir)
      if (lst.isSymbolicLink() || !lst.isDirectory()) continue
      rootReal = await _realpathAsync(dir)
    } catch {
      continue
    }
    const candidates = []
    const state = { totalVisited: 0 }
    await _walkJsonlAsync(rootReal, rootReal, 0, candidates, state, { visited: 0, limit: MAX_VISITED_TOTAL })
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
    for (const c of candidates.slice(0, safeLimit)) {
      found.push(_summarizeSession(source, c, homeDir))
    }
  }
  found.sort((a, b) => b.updatedAt - a.updatedAt)
  return found.slice(0, safeLimit)
}

function readExternalSession({ token, filePath, homeDir, tailCount = 30 } = {}) {
  let resolvedPath = null
  let effectiveHome = homeDir
  if (typeof token === 'string' && token.length > 0 && token.length <= MAX_TOKEN_LENGTH) {
    const mapped = _tokenToEntry.get(token)
    if (!mapped) return { ok: false, error: 'unknown session token', messages: [] }
    resolvedPath = mapped.realPath
    if (!effectiveHome && mapped.homeDir) effectiveHome = mapped.homeDir
  } else if (typeof filePath === 'string' && filePath.length > 0 && filePath.length <= 4096) {
    resolvedPath = filePath
  } else {
    return { ok: false, error: 'invalid session reference', messages: [] }
  }

  if (!resolvedPath.trim() || !resolvedPath.endsWith('.jsonl')) {
    return { ok: false, error: 'invalid session path', messages: [] }
  }
  let targetReal
  try {
    targetReal = _realpathSync(path.resolve(resolvedPath))
  } catch {
    return { ok: false, error: 'session file not found', messages: [] }
  }
  let matchedSource = null
  for (const { source, dir } of _getSourceRoots(effectiveHome)) {
    let rootReal
    try {
      const lst = fs.lstatSync(dir)
      if (lst.isSymbolicLink() || !lst.isDirectory()) continue
      rootReal = _realpathSync(dir)
    } catch {
      continue
    }
    if (_isWithinRealDir(rootReal, targetReal)) {
      matchedSource = source
      break
    }
  }
  if (!matchedSource) {
    return { ok: false, error: 'path outside allowed external session roots', messages: [] }
  }

  let stat
  try {
    stat = fs.statSync(targetReal)
    if (!stat.isFile()) return { ok: false, error: 'not a file', messages: [] }
  } catch {
    return { ok: false, error: 'unable to stat file', messages: [] }
  }

  const start = Math.max(0, stat.size - TAIL_READ_BYTES)
  let rawBuf
  let startsAtLineBoundary = start === 0
  try {
    if (start > 0) {
      // Read 1 extra preceding byte to detect whether `start` landed on a line boundary
      const buf = _readSlice(targetReal, start - 1, Math.min(stat.size - (start - 1), TAIL_READ_BYTES + 1))
      startsAtLineBoundary = buf.length > 0 && buf[0] === 0x0a
      rawBuf = buf.subarray(1)
    } else {
      rawBuf = _readSlice(targetReal, 0, Math.min(stat.size, TAIL_READ_BYTES))
    }
  } catch {
    return { ok: false, error: 'failed to read session', messages: [] }
  }

  const lines = rawBuf.toString('utf8').split(/\r?\n/)
  if (!startsAtLineBoundary && lines.length > 0) lines.shift() // drop partial first line only

  const messages = []
  for (const line of lines) {
    const parsed = _parseJsonlMessage(line)
    if (!parsed || parsed.meta || !parsed.role || !parsed.text) continue
    const text = parsed.text.length > MAX_PREVIEW_TEXT
      ? `${parsed.text.slice(0, MAX_PREVIEW_TEXT)}…`
      : parsed.text
    messages.push({ role: parsed.role, text, timestamp: parsed.timestamp })
  }

  const safeTail = Math.max(1, Math.min(100, Number(tailCount) || 30))
  return {
    ok: true,
    source: matchedSource,
    messages: messages.slice(-safeTail),
  }
}

module.exports = {
  listExternalSessions,
  readExternalSession,
}
