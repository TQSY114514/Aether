// ───────────────────────────────────────────────────────────────────────────
// Tool-result middleware (inspired by OpenClaw's agent-tool-result-middleware).
//
// Each tool's raw result is passed through a chain of middlewares BEFORE it is
// appended to the conversation and sent back to the model. Middlewares can:
//   - truncate over-long output (so one verbose tool doesn't blow the context)
//   - redact secrets (API keys, bearer tokens) so they never reach the model
//   - log tool activity for debugging
//
// A middleware is (content, ctx) -> content (string in, string out). They run
// in order; the final string is what the model sees as the tool result.
//
// Middlewares are pure transformations — they must NOT mutate args or have
// side effects beyond logging. A middleware that throws is skipped (its input
// passes through unchanged) so one bad middleware can't break the tool loop.
// ───────────────────────────────────────────────────────────────────────────

const os = require('os')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const MAX_TOOL_RESULT_CHARS = 120000 // cap a single tool result at 120k chars
const SPILL_TAIL_CHARS = 40000
const SPILL_ROOT_DIR = path.join(os.tmpdir(), 'aether-spills')
const SPILL_TTL_MS = 24 * 60 * 60 * 1000
let _lastPruneAt = 0

function _safeSpillKey(sessionId) {
  if (sessionId == null || sessionId === '') return 'default'
  return String(sessionId).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64) || 'default'
}

const SPILL_FILE_RE = /^aether-output-[0-9a-f]{8}\.log$/

function _pruneExpiredSpills(now = Date.now()) {
  if (now - _lastPruneAt < 10 * 60 * 1000) return
  _lastPruneAt = now
  try {
    let rootStat
    try { rootStat = fs.lstatSync(SPILL_ROOT_DIR) } catch { return }
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return
    for (const sub of fs.readdirSync(SPILL_ROOT_DIR)) {
      const subDir = path.join(SPILL_ROOT_DIR, sub)
      let subStat
      try { subStat = fs.lstatSync(subDir) } catch { continue }
      if (!subStat.isDirectory() || subStat.isSymbolicLink()) continue
      const entries = fs.readdirSync(subDir)
      for (const name of entries) {
        if (!SPILL_FILE_RE.test(name)) continue
        const fp = path.join(subDir, name)
        try {
          const st = fs.lstatSync(fp)
          if (st.isFile() && !st.isSymbolicLink() && now - st.mtimeMs > SPILL_TTL_MS) {
            fs.unlinkSync(fp)
          }
        } catch {}
      }
      try {
        if (fs.readdirSync(subDir).length === 0) fs.rmdirSync(subDir)
      } catch {}
    }
  } catch {}
}

function cleanupSessionSpills(sessionId) {
  if (sessionId == null || sessionId === '') return false
  const dir = path.join(SPILL_ROOT_DIR, _safeSpillKey(sessionId))
  try {
    let st
    try { st = fs.lstatSync(dir) } catch { return true }
    if (st.isSymbolicLink() || !st.isDirectory()) return false
    for (const name of fs.readdirSync(dir)) {
      if (!SPILL_FILE_RE.test(name)) continue
      const fp = path.join(dir, name)
      try {
        const fst = fs.lstatSync(fp)
        if (fst.isFile() && !fst.isSymbolicLink()) fs.unlinkSync(fp)
      } catch {}
    }
    try {
      if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir)
    } catch {}
    return true
  } catch {
    return false
  }
}

// Truncate a single tool result so one verbose tool (e.g. reading a huge file,
// or a web_search that dumped a page) can't dominate the context window.
function truncateMiddleware(content, ctx) {
  if (typeof content !== 'string') content = String(content ?? '')
  const maxChars = (ctx && ctx.isPoorMode) ? 4000 : MAX_TOOL_RESULT_CHARS
  if (content.length <= maxChars) return content

  // Poor mode fallback
  if (ctx && ctx.isPoorMode) {
    const HEAD_CHARS = 1200
    const TAIL_CHARS = 1800
    const head = content.slice(0, HEAD_CHARS)
    const tail = content.slice(-TAIL_CHARS)
    const omittedChars = content.length - (head.length + tail.length)
    return head + `\n\n[… truncated ${omittedChars > 0 ? omittedChars : 0} chars from middle …]\n` + tail
  }

  // Feature 13: Spill full content to disk (session-isolated + TTL pruned) and return banner + trailing 40,000 chars
  try {
    _pruneExpiredSpills()
    const sessionDir = path.join(SPILL_ROOT_DIR, _safeSpillKey(ctx && ctx.sessionId))
    fs.mkdirSync(sessionDir, { recursive: true, mode: 0o700 })
    const id = `aether-output-${crypto.randomBytes(4).toString('hex')}.log`
    const logPath = path.join(sessionDir, id)
    fs.writeFileSync(logPath, content, { encoding: 'utf8', mode: 0o600 })
    const tail = content.slice(-SPILL_TAIL_CHARS)
    return `[Output spilled to ${logPath}]\n${tail}`
  } catch (err) {
    const tail = content.slice(-SPILL_TAIL_CHARS)
    return `[Output truncation: failed to spill to disk: ${err.message}]\n${tail}`
  }
}

// Redact things that look like secrets before the model ever sees them. Catches
// the common shapes: sk-... (OpenAI), Bearer xxx, long hex/base64 token runs
// labeled as keys/tokens. Best-effort, not a security boundary — dangerous tools
// are still gated by the permission model; this is defense-in-depth.
const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_\-]{20,}/g,                         // OpenAI-style keys
  /Bearer\s+[A-Za-z0-9_\-\.]{20,}/gi,                  // bearer tokens
  /(?:api[_-]?key|token|secret|password)\s*[:=]\s*["']?[A-Za-z0-9_\-]{16,}["']?/gi,
]

// Whole-match secrets（P1-H1 扩充）——整段替换为 [REDACTED]，不做"保留标签"
// 拆分：PEM 块体内可能含 '='（base64 padding），若走标签保留逻辑会把
// '=' 之前的私钥材料原样留下。必须先于 SECRET_PATTERNS 运行，否则
// "token: eyJxxx.yyy.zzz" 会被标签匹配只吃掉 header 段而泄露签名。
const SECRET_WHOLE_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, // PEM 私钥块
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}/g,                    // GitHub tokens
  /\bAKIA[0-9A-Z]{16}\b/g,                                                      // AWS access key id
  /\bsk-ant-[A-Za-z0-9_\-]{16,}(?![A-Za-z0-9_\-])/g,                            // Anthropic keys
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,         // 完整 JWT（三段）
  /\beyJ[A-Za-z0-9_-]{20,}\b/g,                                                 // 裸 JWT header / 长 eyJ 串
  /\bAIza[0-9A-Za-z_\-]{30,40}(?![0-9A-Za-z_\-])/g,                             // Google API key (typically 39 chars total)
  /\bxoxb-[0-9A-Za-z\-]{50,}(?![0-9A-Za-z\-])/g,                               // Slack Bot token
  /\bSG\.[A-Za-z0-9_\-]{22}\.[A-Za-z0-9_\-]{43}(?![A-Za-z0-9_\-])/g,            // SendGrid API key
  /\b(?:xapp|xoxp|xoxa|xoxr)-[0-9A-Za-z\-]{50,}(?![0-9A-Za-z\-])/g,           // Slack OAuth tokens
]
const { compileSafeRegex } = require('../config/projectConfig')

const MAX_PATTERNS_PER_SOURCE = 32

/**
 * Compile user/project custom redaction patterns into global RegExp instances.
 * Uses compileSafeRegex to reject malformed, over-length, or ReDoS-prone rules.
 * @param {string[]} patterns
 * @returns {RegExp[]}
 */
function compileCustomRedactPatterns(patterns) {
  if (!Array.isArray(patterns) || patterns.length === 0) return []
  const compiled = []
  for (const raw of patterns) {
    if (compiled.length >= MAX_PATTERNS_PER_SOURCE) break
    const re = compileSafeRegex(raw, 'g')
    if (re) compiled.push(re)
  }
  return compiled
}

function resolveCustomRedactPatterns(ctx) {
  const compiled = []
  // 1. Global DB settings first so project configs cannot crowd them out
  if (ctx && ctx.db && typeof ctx.db.getSetting === 'function') {
    try {
      const val = ctx.db.getSetting('security.custom_redact_patterns')
      if (val) {
        const parsed = JSON.parse(val)
        if (Array.isArray(parsed)) compiled.push(...compileCustomRedactPatterns(parsed))
      }
    } catch {}
  }
  // 2. Explicit context patterns
  if (ctx && Array.isArray(ctx.customRedactPatterns)) {
    compiled.push(...compileCustomRedactPatterns(ctx.customRedactPatterns))
  }
  // 3. Project-level .aether/config.json redactPatterns
  if (ctx && ctx.workspaceRoot) {
    try {
      const { loadProjectConfig } = require('../config/projectConfig')
      const cfg = loadProjectConfig(ctx.workspaceRoot)
      if (cfg && Array.isArray(cfg.redactPatterns)) {
        compiled.push(...compileCustomRedactPatterns(cfg.redactPatterns))
      }
    } catch {}
  }
  return compiled
}

function redactMiddleware(content, ctx) {
  if (typeof content !== 'string') content = String(content ?? '')
  let redacted = content
  // Pass 1: whole-match secrets（先整段吃掉，防止后续标签匹配截出半截泄露）。
  for (const re of SECRET_WHOLE_PATTERNS) {
    redacted = redacted.replace(re, '[REDACTED]')
  }
  // Pass 2: label-preserving secrets（保留 "api_key=" 之类的标签前缀）。
  for (const re of SECRET_PATTERNS) {
    redacted = redacted.replace(re, (m) => {
      // keep the label (e.g. "api_key=") visible, mask the value
      const eq = m.indexOf('=')
      const colon = m.indexOf(':')
      const cut = Math.max(eq, colon)
      if (cut >= 0) return m.slice(0, cut + 1) + '[REDACTED]'
      return '[REDACTED]'
    })
  }
  // Pass 3: user/project custom redaction patterns (skip zero-width matches).
  const customPatterns = resolveCustomRedactPatterns(ctx)
  for (const re of customPatterns) {
    redacted = redacted.replace(re, (m) => (m && m.length > 0 ? '[REDACTED]' : m))
  }
  return redacted
}

// Prompt-injection defense for external (web) content. Added to the chain so
// untrusted web_fetch/web_search results are scrubbed before reaching the model.
const { externalInjectionMiddleware, EXTERNAL_TOOLS, EXTERNAL_MARKERS } = require('./promptInjection')

// ─── External 判定重构（spec H4）─────────────────────────────────────────────
// 与 web_fetch 相同的 <external> 包裹+注入剥离+8000 上限，扩展到：
//   1. EXTERNAL_TOOLS 列表内的工具（promptInjection.js 维护，含 web_fetch/
//      web_search，且正在扩充 read_file 等）——由 externalInjectionMiddleware
//      按工具名直接识别；
//   2. MCP 来源工具：`mcp_` 前缀，或 mcp/manager.js 实际的 `server__tool`
//      命名（内置工具名从不含 `__`），或结果携带 `__external:true` 标记。
// 对第 2 类，本中间件给内容预置一个规范 EXTERNAL marker，使既有的
// externalInjectionMiddleware 对其应用与 web 完全相同的消毒管线（marker
// 会在消毒时剥除），不重复实现任何剥离/截断逻辑。
const MCP_TOOL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*__[A-Za-z0-9_-]+$/
const EXTERNAL_FLAG_RE = /"?__external"?\s*:\s*true\b/

function isExternalBySource(toolName, content) {
  if (typeof toolName === 'string' && toolName.startsWith('mcp_')) return true
  if (typeof toolName === 'string' && MCP_TOOL_NAME_RE.test(toolName)) return true
  if (typeof content === 'string' && EXTERNAL_FLAG_RE.test(content)) return true
  return false
}

function externalSourceTagMiddleware(content, ctx) {
  if (typeof content !== 'string') return content
  if (!EXTERNAL_MARKERS || !EXTERNAL_MARKERS.length) return content
  if (EXTERNAL_MARKERS.some((m) => content.includes(m))) return content // 已带标记
  if (isExternalBySource(ctx?.tool, content)) {
    return EXTERNAL_MARKERS[0] + '\n' + content
  }
  return content
}

const featureFlags = require('../featureFlags')

function compressionMiddleware(content, ctx) {
  if (typeof content !== 'string') content = String(content ?? '')
  const db = ctx && ctx.db
  if (db && !featureFlags.isEnabled(db, 'llm.tokenCompression')) {
    return content
  }
  
  let compressed = content
  const trimmed = compressed.trim()
  
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const obj = JSON.parse(trimmed)
      if (Array.isArray(obj) && obj.length > 50) {
        const structural = obj.map(item => {
          if (typeof item === 'object' && item !== null) {
            const small = {}
            for (const [k, v] of Object.entries(item)) {
              if (typeof v === 'string' && v.length > 100) small[k] = v.slice(0, 50) + '...[trunc]'
              else small[k] = v
            }
            return small
          }
          return item
        })
        return JSON.stringify(structural)
      } else {
        return JSON.stringify(obj)
      }
    } catch {}
  }
  
  // Condense contiguous whitespace
  compressed = compressed.replace(/[ \t]{2,}/g, ' ')
  compressed = compressed.replace(/\n{3,}/g, '\n\n')
  return compressed
}

// Ordered chain. Order matters: redact first (so truncated tails don't hide a
// secret split across the cut), then tag external-by-source content, then
// sanitize external content, compress, then truncate.
const CHAIN = [redactMiddleware, externalSourceTagMiddleware, externalInjectionMiddleware, compressionMiddleware, truncateMiddleware]

function applyMiddleware(content, ctx) {
  // Pass multimodal (image) content arrays through while still redacting text parts.
  if (Array.isArray(content)) {
    const isMultimodal = content.some(c => c && typeof c === 'object' && (c.type === 'image_url' || c.type === 'image'))
    if (isMultimodal) {
      return content.map(part => {
        if (part && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string') {
          try { return { ...part, text: redactMiddleware(part.text, ctx) } } catch { return part }
        }
        return part
      })
    }
  }

  let out = content
  for (const mw of CHAIN) {
    try { out = mw(out, ctx) } catch { /* skip a failing middleware */ }
  }
  return out
}

// Structured result detection: if a tool result contains a clearly structured
// pattern (JSON, XML, key=value), surface it with a summary line for the model.
// Returns the enriched content.
function enrichWithSummary(content, toolName) {
  if (typeof content !== 'string') return content
  const trimmed = content.trim()
  // JSON detection
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const obj = JSON.parse(trimmed)
      const summary = `[${toolName} returned JSON with ${Array.isArray(obj) ? obj.length + ' items' : Object.keys(obj).length + ' fields'}]`
      return summary + '\n' + content
    } catch {}
  }
  // key=value pattern
  const kvLines = trimmed.split('\n').filter(l => /^\w[\w\s]*[:=]/.test(l.trim()))
  if (kvLines.length > 0 && kvLines.length < 20) {
    return `[${toolName} returned ${kvLines.length} key-value lines]\n` + content
  }
  return content
}

module.exports = { applyMiddleware, truncateMiddleware, redactMiddleware, enrichWithSummary, externalSourceTagMiddleware, isExternalBySource, cleanupSessionSpills, SPILL_ROOT_DIR, SPILL_TTL_MS, MAX_TOOL_RESULT_CHARS }
