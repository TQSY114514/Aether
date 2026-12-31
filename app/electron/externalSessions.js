'use strict'

// Read-only discovery and preview of external CLI agent sessions (Alma-inspired):
//   - Claude Code: ~/.claude/projects/**/*.jsonl
//   - Codex:       ~/.codex/sessions/**/*.jsonl
// Strictly read-only, symlink-contained under the discovered root directories,
// and byte-bounded so giant multi-MB session transcripts never stall the main thread.

const fs = require('fs')
const os = require('os')
const path = require('path')

const MAX_SCAN_DEPTH = 5
const MAX_CANDIDATE_FILES = 200
const HEAD_READ_BYTES = 16 * 1024
const TAIL_READ_BYTES = 64 * 1024
const MAX_TITLE_CHARS = 120
const MAX_PREVIEW_TEXT = 1000

function _isWithinRealDir(rootReal, targetReal) {
  const norm = (s) => (process.platform === 'win32' ? s.toLowerCase() : s)
  const r = norm(rootReal)
  const t = norm(targetReal)
  return t === r || t.startsWith(r.endsWith(path.sep) ? r : r + path.sep)
}

function _getSourceRoots(homeDir) {
  const home = homeDir ? path.resolve(String(homeDir)) : os.homedir()
  return [
    { source: 'claude-code', dir: path.join(home, '.claude', 'projects') },
    { source: 'codex', dir: path.join(home, '.codex', 'sessions') },
  ]
}

function _walkJsonl(rootReal, currentDir, depth, out) {
  if (depth > MAX_SCAN_DEPTH || out.length >= MAX_CANDIDATE_FILES) return
  let entries
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true })
  } catch {
    return
  }
  for (const ent of entries) {
    if (out.length >= MAX_CANDIDATE_FILES) break
    const full = path.join(currentDir, ent.name)
    let lst
    try {
      lst = fs.lstatSync(full)
    } catch {
      continue
    }
    // Never follow symlinks outside or into loops
    if (lst.isSymbolicLink()) continue
    if (lst.isDirectory()) {
      _walkJsonl(rootReal, full, depth + 1, out)
    } else if (lst.isFile() && ent.name.endsWith('.jsonl')) {
      let realPath
      try {
        realPath = fs.realpathSync(full)
      } catch {
        continue
      }
      if (!_isWithinRealDir(rootReal, realPath)) continue
      out.push({ path: realPath, mtimeMs: lst.mtimeMs, size: lst.size })
    }
  }
}

function _readSlice(filePath, start, length) {
  const fd = fs.openSync(filePath, 'r')
  try {
    const buf = Buffer.alloc(Math.max(0, length))
    const bytesRead = fs.readSync(fd, buf, 0, length, Math.max(0, start))
    return buf.subarray(0, bytesRead).toString('utf8')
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

function _summarizeSession(source, entry) {
  let title = path.basename(entry.path, '.jsonl')
  let cwd = null
  try {
    const head = _readSlice(entry.path, 0, Math.min(entry.size, HEAD_READ_BYTES))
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
  return {
    id: `${source}:${entry.path}`,
    source,
    title,
    cwd,
    updatedAt: Math.round(entry.mtimeMs),
    sizeBytes: entry.size,
    path: entry.path,
  }
}

function listExternalSessions({ homeDir, limit = 16 } = {}) {
  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 16))
  const found = []
  for (const { source, dir } of _getSourceRoots(homeDir)) {
    let rootReal
    try {
      const lst = fs.lstatSync(dir)
      if (lst.isSymbolicLink() || !lst.isDirectory()) continue
      rootReal = fs.realpathSync(dir)
    } catch {
      continue
    }
    const candidates = []
    _walkJsonl(rootReal, rootReal, 0, candidates)
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
    for (const c of candidates.slice(0, safeLimit)) {
      found.push(_summarizeSession(source, c))
    }
  }
  found.sort((a, b) => b.updatedAt - a.updatedAt)
  return found.slice(0, safeLimit)
}

function readExternalSession({ filePath, homeDir, tailCount = 30 } = {}) {
  if (typeof filePath !== 'string' || !filePath.trim() || !filePath.endsWith('.jsonl')) {
    return { ok: false, error: 'invalid session path', messages: [] }
  }
  let targetReal
  try {
    targetReal = fs.realpathSync(path.resolve(filePath))
  } catch {
    return { ok: false, error: 'session file not found', messages: [] }
  }
  let matchedSource = null
  for (const { source, dir } of _getSourceRoots(homeDir)) {
    let rootReal
    try {
      const lst = fs.lstatSync(dir)
      if (lst.isSymbolicLink() || !lst.isDirectory()) continue
      rootReal = fs.realpathSync(dir)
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
  const chunk = _readSlice(targetReal, start, Math.min(stat.size, TAIL_READ_BYTES))
  const lines = chunk.split(/\r?\n/)
  if (start > 0 && lines.length > 0) lines.shift() // drop partial first line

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
    path: targetReal,
    messages: messages.slice(-safeTail),
  }
}

module.exports = {
  listExternalSessions,
  readExternalSession,
}
