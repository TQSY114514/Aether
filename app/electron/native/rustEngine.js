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
const { execFile } = require('child_process')

const HARD_SKIP_DIRS = new Set(['.git', 'node_modules', 'target', 'dist', 'release'])
const BINARY_PROBE_BYTES = 8192
const MAX_FILE_BYTES = 10 * 1024 * 1024
const DEFAULT_MAX_FILES = 5000
const DEFAULT_MAX_MATCHES = 500

/**
 * Locate the compiled `aether-core` binary.
 * Priority:
 *   1. `process.env.AETHER_CORE_BIN` (set to empty string or nonexistent path to force JS fallback)
 *   2. Packaged resources path: `<resourcesPath>/bin/aether-core[.exe]`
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
  const resPath = /** @type {any} */ (process).resourcesPath
  if (typeof resPath === 'string' && resPath.length > 0) {
    candidates.push(path.join(resPath, 'bin', binName))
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
 * Invoke the Rust binary for a single command.
 *
 * @param {string} cmd
 * @param {Record<string, any>} payload
 * @param {number} [timeoutMs]
 * @returns {Promise<any>}
 */
function invokeBinary(cmd, payload, timeoutMs = 15000) {
  const bin = findCoreBinary()
  if (!bin) return Promise.resolve(null)

  return new Promise((resolve) => {
    const args = [cmd, '--json', JSON.stringify(payload || {})]
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err || !stdout) {
        resolve(null)
        return
      }
      try {
        resolve(JSON.parse(stdout.trim()))
      } catch {
        resolve(null)
      }
    })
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
 * @returns {{ files: Array<{ absPath: string, path: string, size: number, mtimeMs: number }>, truncated: boolean }}
 */
function walkFallbackSync(root, maxFiles) {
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
    const localRules = loadGitignoreRules(dir)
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
      if (ent.isSymbolicLink()) continue
      const rel = relDir ? `${relDir}/${ent.name}` : ent.name
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        if (HARD_SKIP_DIRS.has(ent.name)) continue
        if (isIgnored(rel, true, stack)) continue
        visit(full, rel)
      } else if (ent.isFile()) {
        if (isIgnored(rel, false, stack)) continue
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
    capabilities: ['walk', 'grep', 'scan_secrets', 'estimate_tokens'],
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
  const res = await invokeBinary('walk', { root, maxFiles })
  if (res && res.ok) return res

  if (!root || !fs.existsSync(root)) {
    return { ok: false, files: [], truncated: false, fallback: true, error: `Path does not exist: ${root}` }
  }
  const out = walkFallbackSync(root, Math.max(1, maxFiles))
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

  const res = await invokeBinary('grep', { root, query, caseSensitive, extensions, maxMatches, maxFiles })
  if (res && res.ok) return res

  const start = Date.now()
  if (!query) {
    return { ok: false, matches: [], truncated: false, durationMs: 0, fallback: true, error: 'Query must not be empty' }
  }
  if (!root || !fs.existsSync(root)) {
    return { ok: false, matches: [], truncated: false, durationMs: 0, fallback: true, error: `Path does not exist: ${root}` }
  }

  const normalizedExts = extensions.map((e) => e.replace(/^\./, '').toLowerCase()).filter(Boolean)
  const needle = caseSensitive ? query : query.toLowerCase()
  const { files } = walkFallbackSync(root, Math.max(1, maxFiles))
  /** @type {Array<{ path: string, line: number, column: number, text: string }>} */
  const matches = []
  let truncated = false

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
      const hay = caseSensitive ? line : line.toLowerCase()
      const col = hay.indexOf(needle)
      if (col !== -1) {
        const preview = line.length > 400 ? `${line.slice(0, 400)}...` : line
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
  const res = await invokeBinary('estimate_tokens', { text: s })
  if (res && res.ok) return res
  return estimateTokensFallback(s)
}

module.exports = {
  findCoreBinary,
  isCoreAvailable,
  ping,
  walk,
  grep,
  scanSecrets,
  estimateTokens,
}
