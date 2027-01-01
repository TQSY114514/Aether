// ─────────────────────────────────────────────────────────────────────────────
// projectConfig.js — P1-10 仓库级配置加载器 (OpenCode / Cursor 规范)
//
// 支持在项目根目录放置 .aether/config.json（或 .aether.json / opencode.json），
// 支持按项目覆写：
//   - defaultModel: string (为当前代码库绑定特定模型)
//   - mode: 'ask' | 'auto' | 'plan' (默认智能体运行模式)
//   - shadowWorkspace: boolean (强制使用影子工作区保护)
//   - tools: { deny: string[], allow: string[] } (工具黑白名单)
//   - ignorePatterns: string[] (敏感/忽略文件屏蔽规则)
//   - rules: string[] (内联规则或指向 .md 规则文件的相对路径)
// ─────────────────────────────────────────────────────────────────────────────

const fs = require('fs')
const path = require('path')

const CONFIG_CANDIDATES = [
  path.join('.aether', 'config.json'),
  '.aether.json',
  'opencode.json',
]

const CACHE_TTL_MS = 10_000
const cache = new Map() // workspaceRoot -> { config, timestamp }

/**
 * Invalidate cached project configuration for a workspace root or all workspaces.
 * @param {string} [workspaceRoot] - Optional workspace root to invalidate
 */
function invalidateProjectConfigCache(workspaceRoot) {
  if (workspaceRoot) {
    cache.delete(workspaceRoot)
  } else {
    cache.clear()
  }
}

/**
 * Normalize raw project configuration into a typed, validated structure.
 * @param {object} [raw={}] - Raw configuration object
 * @returns {object} Normalized configuration object
 */
const MAX_SAFE_REGEX_LEN = 256
const MAX_ROUTING_RULES = 32

/**
 * Compile a user/project-supplied regex pattern with ReDoS & zero-width guards.
 * Rejects over-length patterns, backreferences, nested quantifiers, and
 * empty-string matches. Returns null if unsafe or invalid.
 * @param {string} raw
 * @param {string} [defaultFlags='']
 * @returns {RegExp | null}
 */
function compileSafeRegex(raw, defaultFlags = '') {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > MAX_SAFE_REGEX_LEN) return null

  let body = trimmed
  let flags = defaultFlags
  if (trimmed.startsWith('/') && trimmed.lastIndexOf('/') > 0) {
    const lastSlash = trimmed.lastIndexOf('/')
    const maybeBody = trimmed.slice(1, lastSlash)
    const maybeFlags = trimmed.slice(lastSlash + 1)
    if (maybeBody && /^[gimsuy]*$/.test(maybeFlags)) {
      body = maybeBody
      flags = maybeFlags
    }
  }
  if (defaultFlags) {
    for (const ch of defaultFlags) {
      if (!flags.includes(ch)) flags += ch
    }
  }

  // Reject backreferences (\1..\9), lookarounds (?= / ?! / ?<= / ?<!), and
  // any group with an outer quantifier (+, *, {m,n}) that contains an inner
  // quantifier or alternation (prevents nested-repetition ReDoS like (a+z?)+).
  if (/\\[1-9]/.test(body)) return null
  if (/\(\?(?:[=!]|<[=!])/.test(body)) return null

  const groupStack = []
  let inCharClass = false
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (ch === '\\') { i++; continue }
    if (inCharClass) {
      if (ch === ']') inCharClass = false
      continue
    }
    if (ch === '[') { inCharClass = true; continue }
    if (ch === '(') {
      groupStack.push({ hasQuantifier: false, hasAlt: false })
      if (groupStack.length > 8) return null
      continue
    }
    if (ch === ')') {
      const grp = groupStack.pop()
      if (!grp) return null
      const next = body[i + 1]
      const hasOuterQuantifier = next === '+' || next === '*' || next === '{'
      if (hasOuterQuantifier && (grp.hasQuantifier || grp.hasAlt)) return null
      if (hasOuterQuantifier && groupStack.length > 0) {
        groupStack[groupStack.length - 1].hasQuantifier = true
      }
      continue
    }
    if (groupStack.length > 0) {
      if (ch === '+' || ch === '*' || ch === '{') {
        for (const g of groupStack) g.hasQuantifier = true
      } else if (ch === '|') {
        groupStack[groupStack.length - 1].hasAlt = true
      }
    }
  }

  try {
    const re = new RegExp(body, flags)
    if (re.test('')) return null
    re.lastIndex = 0
    return re
  } catch {
    return null
  }
}

const TOOLCHAIN_KEYS = ['test', 'lint', 'format', 'typecheck', 'build']

function normalizeToolchain(raw) {
  const out = { test: null, lint: null, format: null, typecheck: null, build: null }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const key of TOOLCHAIN_KEYS) {
    const val = raw[key]
    if (typeof val === 'string') {
      const trimmed = val.trim()
      if (trimmed && trimmed.length <= 256) out[key] = trimmed
    }
  }
  return out
}

function normalizeLspOverrides(raw) {
  /** @type {Record<string, { command: string, args: string[] }>} */
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  let count = 0
  for (const [lang, entry] of Object.entries(raw)) {
    if (count >= 16) break
    const key = String(lang || '').trim().toLowerCase()
    if (!key || !/^[a-z0-9_-]{1,24}$/.test(key)) continue
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const cmd = typeof entry.command === 'string' ? entry.command.trim() : ''
    if (!cmd || cmd.length > 256 || /[\r\n\0]/.test(cmd)) continue
    const args = Array.isArray(entry.args)
      ? entry.args
          .filter((a) => typeof a === 'string' && a.length <= 256 && !/[\r\n\0]/.test(a))
          .slice(0, 16)
      : []
    out[key] = { command: cmd, args }
    count++
  }
  return out
}

function normalizeConfig(raw = {}) {
  const tools = raw.tools || {}
  const routingRules = Array.isArray(raw.routingRules)
    ? raw.routingRules
        .filter(r => r && typeof r === 'object' && typeof r.match === 'string' && typeof r.model === 'string' && r.match.trim() && r.model.trim())
        .filter(r => compileSafeRegex(r.match, 'i') !== null)
        .slice(0, MAX_ROUTING_RULES)
        .map(r => ({ match: r.match.trim(), model: r.model.trim() }))
    : []
  return {
    defaultModel: typeof raw.defaultModel === 'string' ? raw.defaultModel.trim() : null,
    mode: ['ask', 'auto', 'plan'].includes(raw.mode) ? raw.mode : null,
    shadowWorkspace: typeof raw.shadowWorkspace === 'boolean' ? raw.shadowWorkspace : null,
    tools: {
      deny: Array.isArray(tools.deny) ? tools.deny.map(String) : [],
      allow: Array.isArray(tools.allow) ? tools.allow.map(String) : [],
    },
    toolchain: normalizeToolchain(raw.toolchain),
    lsp: normalizeLspOverrides(raw.lsp),
    ignorePatterns: Array.isArray(raw.ignorePatterns) ? raw.ignorePatterns.map(String) : [],
    redactPatterns: Array.isArray(raw.redactPatterns) ? raw.redactPatterns.map(String).filter(Boolean).slice(0, 32) : [],
    routingRules,
    rules: Array.isArray(raw.rules) ? raw.rules.map(String) : [],
    customConfigPath: raw._filePath || null,
  }
}

/**
 * Load project configuration for the given workspace root with caching.
 * Searches candidate locations: .aether/config.json, .aether.json, opencode.json.
 * @param {string} workspaceRoot - Absolute workspace root path
 * @returns {ReturnType<typeof normalizeConfig>} Loaded and normalized project config
 */
function loadProjectConfig(workspaceRoot) {
  if (!workspaceRoot || typeof workspaceRoot !== 'string') {
    return normalizeConfig()
  }

  const now = Date.now()
  const cached = cache.get(workspaceRoot)
  if (cached && now - cached.timestamp < CACHE_TTL_MS) {
    return cached.config
  }

  for (const rel of CONFIG_CANDIDATES) {
    const full = path.join(workspaceRoot, rel)
    try {
      if (fs.existsSync(full)) {
        const rawText = fs.readFileSync(full, 'utf8')
        const parsed = JSON.parse(rawText)
        if (parsed && typeof parsed === 'object') {
          parsed._filePath = full
          const cfg = normalizeConfig(parsed)
          cache.set(workspaceRoot, { config: cfg, timestamp: now })
          return cfg
        }
      }
    } catch (e) {
      // JSON parse error or read error — ignore silently and fallback
    }
  }

  const empty = normalizeConfig()
  cache.set(workspaceRoot, { config: empty, timestamp: now })
  return empty
}

/**
 * Check if a tool is permitted by the project policy (deny/allow lists).
 * @param {string} toolName - Name of the tool to evaluate
 * @param {string} workspaceRoot - Workspace root path
 * @returns {{ allowed: boolean, reason?: string }} Permission evaluation result
 */
function isToolAllowed(toolName, workspaceRoot) {
  if (!toolName) return { allowed: true }
  const cfg = loadProjectConfig(workspaceRoot)

  // 1. Check deny list
  if (cfg.tools.deny.length > 0 && cfg.tools.deny.includes(toolName)) {
    return {
      allowed: false,
      reason: `工具 "${toolName}" 已被项目配置 (.aether/config.json) 禁用 (deny list)`,
    }
  }

  // 2. Check allow list (if configured, acts as a whitelist)
  if (cfg.tools.allow.length > 0 && !cfg.tools.allow.includes(toolName)) {
    return {
      allowed: false,
      reason: `工具 "${toolName}" 不在项目配置允许的工具白名单中 (allow list)`,
    }
  }

  return { allowed: true }
}

/**
 * Simple glob pattern matcher (* and ** support).
 * @param {string} pattern - Glob pattern
 * @param {string} str - String to test
 * @returns {boolean} True if matching
 */
function simpleGlobMatch(pattern, str) {
  if (pattern === str) return true
  // Convert basic glob (*, **) to RegExp
  const escaped = pattern
    .replace(/[.+^$${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '.*')
    .replace(/\*/g, '[^/]*')
  const re = new RegExp('^' + escaped + '$', 'i')
  return re.test(str)
}

/**
 * Determine if a target file or path is ignored by project ignore patterns.
 * @param {string} targetPath - Path to evaluate
 * @param {string} workspaceRoot - Workspace root
 * @returns {boolean} True if path matches ignore patterns
 */
function isPathIgnored(targetPath, workspaceRoot) {
  if (!targetPath || !workspaceRoot) return false
  const cfg = loadProjectConfig(workspaceRoot)
  if (!cfg.ignorePatterns || cfg.ignorePatterns.length === 0) return false

  // Normalize relative path
  let rel = path.isAbsolute(targetPath) ? path.relative(workspaceRoot, targetPath) : targetPath
  rel = rel.replace(/\\/g, '/')
  if (rel.startsWith('./')) rel = rel.slice(2)

  const basename = path.basename(rel)

  for (const pattern of cfg.ignorePatterns) {
    const normPattern = pattern.replace(/\\/g, '/')
    if (simpleGlobMatch(normPattern, rel) || simpleGlobMatch(normPattern, basename)) {
      return true
    }
  }
  return false
}

/**
 * Resolve project-level prompt rules (inline text or loaded from markdown files).
 * Safely prevents directory traversal outside workspaceRoot.
 * @param {string} workspaceRoot - Workspace root path
 * @returns {string[]} Resolved prompt rule strings
 */
function getProjectRules(workspaceRoot) {
  if (!workspaceRoot) return []
  const cfg = loadProjectConfig(workspaceRoot)
  if (!cfg.rules || cfg.rules.length === 0) return []

  const resolved = []
  const base = path.resolve(workspaceRoot)
  let realBase = base
  try { realBase = fs.realpathSync(base) } catch {}

  for (const r of cfg.rules) {
    if (typeof r === 'string' && (r.endsWith('.md') || r.endsWith('.txt'))) {
      const full = path.resolve(base, r)
      const rel = path.relative(base, full)
      // Reject paths that traverse outside workspaceRoot or are on different drives
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        resolved.push(r)
        continue
      }
      try {
        if (fs.existsSync(full)) {
          const real = fs.realpathSync(full)
          const realRel = path.relative(realBase, real)
          if (!realRel.startsWith('..') && !path.isAbsolute(realRel)) {
            const content = fs.readFileSync(real, 'utf8')
            if (content.trim()) resolved.push(content.trim())
            continue
          }
        }
      } catch {}
    }
    resolved.push(r)
  }
  return resolved
}

module.exports = {
  loadProjectConfig,
  invalidateProjectConfigCache,
  isToolAllowed,
  isPathIgnored,
  getProjectRules,
  compileSafeRegex,
}
