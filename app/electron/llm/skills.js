// ───────────────────────────────────────────────────────────────────────────
// Skills loader (Claude-Code-compatible SKILL.md format).
//
// A skill is a directory whose name matches the frontmatter `name`, containing
// a required SKILL.md with YAML frontmatter (required: name, description;
// optional: disabled). The body is markdown instructions. Bundled scripts/,
// references/, assets/ are read on demand via the existing read_file tool —
// zero new infrastructure for progressive-disclosure level 3.
//
// Scan roots (precedence: first match wins by name):
//   <workspace>/.claude/skills   ← Claude-Code compat (public skill corpus)
//   <workspace>/.aetherai/skills ← app-native
//   <workspace>/.agents/skills   ← agents-sdk / Antigravity workspace skills
//   <userData>/skills            ← user-global, ships a few built-ins here
//   ~/.agents/skills             ← user home global agent skills
//   <app>/skills                 ← built-in skills shipped with the app
//
// Only name + description + filePath enter the system prompt (as an
// <available_skills> XML block, ~100 tokens/skill). The SKILL.md body is
// loaded ONLY when the model calls the use_skill tool — progressive disclosure.
// ───────────────────────────────────────────────────────────────────────────

const fs = require('fs')
const path = require('path')
const os = require('os')
const electron = (() => { try { return require('electron') } catch { return null } })()
const app = (electron && typeof electron === 'object' && electron.app) ? electron.app : null
const { getWorkspaceRoot } = require('../tools/sandbox')

function getUserDataDir() {
  if (app && typeof app.getPath === 'function') {
    try { return app.getPath('userData') } catch {}
  }
  const base = process.env.APPDATA
    || (process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support')
      : path.join(os.homedir(), '.config'))
  return path.join(base, 'aetherai')
}

function getHomeDir() {
  if (app && typeof app.getPath === 'function') {
    try { return app.getPath('home') } catch {}
  }
  return os.homedir()
}

// In-memory index: name → skill metadata. Refreshed on demand.
let _skills = new Map()

// Usage tracking: skill name → { count, lastUsedAt }.
// Persisted to disk via the database on each invocation.
let _usage = {}
let _usageTimer = null

// Minimal YAML frontmatter parser — we only need name / description / disabled,
// so no js-yaml dependency. Handles `---\nkey: value\n---` blocks.
function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!m) return { meta: {}, body: text }
  const meta = {}
  for (const rawLine of m[1].split(/\r?\n/)) {
    const line = rawLine.replace(/\r$/, '')
    const mm = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
    if (mm) meta[mm[1].trim().toLowerCase()] = mm[2].trim().replace(/^["']|["']$/g, '')
  }
  return { meta, body: text.slice(m[0].length).replace(/^\r?\n/, '') }
}

function loadSkillsFromDir(dir) {
  const found = []
  if (!dir) return found
  let entries
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return found }
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.name.startsWith('.') || ent.name === 'node_modules') continue
    const skillPath = path.join(dir, ent.name, 'SKILL.md')
    let text
    try { text = fs.readFileSync(skillPath, 'utf-8') } catch { continue }
    const { meta, body } = parseFrontmatter(text)
    // Validate: name + description required, and name should match dir name
    // (Claude-Code convention; we warn but don't hard-fail on mismatch).
    if (!meta.name || !meta.description) continue
    if (meta.disabled === 'true' || meta.disabled === true) continue
    // Collect optional metadata fields from frontmatter — unrecognized keys
    // are silently dropped so users can add tags/category/version etc.
    const extra = {}
    const KNOWN_KEYS = new Set(['name', 'description', 'disabled'])
    for (const [k, v] of Object.entries(meta)) {
      if (!KNOWN_KEYS.has(k)) extra[k] = v
    }
    // Structured capability declaration: `permissions: shell, network` in the
    // frontmatter becomes an array on the skill object. Loading a skill is
    // still safe (it is text); enforcement stays on the actual tools, which
    // are permission-gated. The declaration lets use_skill annotate what the
    // skill expects so the model and audit trail see the requested scope.
    let permissions
    if (extra.permissions !== undefined) {
      permissions = String(extra.permissions)
        .split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean)
      delete extra.permissions
    }
    found.push({
      name: meta.name,
      description: meta.description,
      filePath: skillPath,
      baseDir: path.join(dir, ent.name),
      body,
      permissions: permissions && permissions.length > 0 ? permissions : undefined,
      metadata: Object.keys(extra).length > 0 ? extra : undefined,
    })
  }
  return found
}

// Scan all roots and build the index. Idempotent — safe to call on startup
// and on a manual rescan. Returns the count of skills indexed.
function scanSkills() {
  const roots = []
  const ws = getWorkspaceRoot()
  if (ws) {
    roots.push(path.join(ws, '.claude', 'skills'))
    roots.push(path.join(ws, '.aetherai', 'skills'))
    roots.push(path.join(ws, '.agents', 'skills'))
  }
  roots.push(path.join(getUserDataDir(), 'skills'))
  roots.push(path.join(getHomeDir(), '.agents', 'skills'))
  // Built-in skills shipped with the app (lowest precedence — user copies override).
  roots.push(path.join(__dirname, '..', '..', 'skills'))
  // GEP 自进化胶囊目录(进化产物也作为 skill 加载, 最低优先级)。
  // GEP capsule 目录不再作为 skill root 加载：进化产物是内部状态不是用户技能，
  // 混进技能列表只会污染（此前 evo-* 罐头 SKILL.md 全部出现在技能面板）。
  const byName = new Map()
  for (const root of roots) {
    for (const s of loadSkillsFromDir(root)) {
      // First match wins (precedence: workspace .claude > .aetherai > .agents > userData > ~/.agents > built-in).
      if (!byName.has(s.name)) byName.set(s.name, s)
    }
  }
  _skills = byName
  loadSkillUsage()
  return _skills.size
}

let _inactiveCache = null
let _inactiveCacheAt = 0
const INACTIVE_CACHE_TTL_MS = 1000

function invalidateSkillStateCache() {
  _inactiveCache = null
  _inactiveCacheAt = 0
}

function getInactiveSkillNames() {
  const now = Date.now()
  if (_inactiveCache && now - _inactiveCacheAt < INACTIVE_CACHE_TTL_MS) {
    return _inactiveCache
  }
  try {
    const dbi = require('../database')
    if (typeof dbi.allRows === 'function') {
      const set = new Set(
        (dbi.allRows("SELECT name FROM skill_usage WHERE state IN ('stale', 'archived')") || []).map((r) => r.name)
      )
      _inactiveCache = set
      _inactiveCacheAt = now
      return set
    }
  } catch {}
  return new Set()
}

function _isSkillVisibleInScope(entry, projectScope) {
  if (!entry) return false
  if (!entry.projectScope) return true
  if (projectScope == null || projectScope === '') {
    const ws = getWorkspaceRoot()
    return Boolean(ws && String(ws) === String(entry.projectScope))
  }
  return String(projectScope) === String(entry.projectScope)
}

function _scopedKey(name, projectScope) {
  return projectScope ? `scoped::${projectScope}::${name}` : name
}

function _findEntry(name, projectScope = null) {
  if (projectScope) {
    const scoped = _skills.get(_scopedKey(name, projectScope))
    if (scoped) return scoped
  } else {
    const ws = getWorkspaceRoot()
    if (ws) {
      const scoped = _skills.get(_scopedKey(name, ws))
      if (scoped) return scoped
    }
  }
  const entry = _skills.get(name) || null
  return _isSkillVisibleInScope(entry, projectScope) ? entry : null
}

function getSkills(opts = {}) {
  const scope = opts && opts.projectScope != null ? opts.projectScope : null
  const byName = new Map()
  for (const s of _skills.values()) {
    if (!_isSkillVisibleInScope(s, scope)) continue
    const existing = byName.get(s.name)
    if (!existing || (s.projectScope && !existing.projectScope)) {
      byName.set(s.name, s)
    }
  }
  return Array.from(byName.values())
}
function getSkillBody(name, opts = {}) {
  if (!opts?.includeInactive && getInactiveSkillNames().has(name)) return null
  return _findEntry(name, opts?.projectScope)?.body || null
}
function getSkill(name, opts = {}) {
  if (!opts?.includeInactive && getInactiveSkillNames().has(name)) return null
  return _findEntry(name, opts?.projectScope) || null
}

/**
 * Progressive skill discovery:
 * Rank skills against a search query using exact name match, prefix match,
 * description words, and CJK 2-gram matching for non-English queries.
 */
function findSkills(query, limit = 5, opts = {}) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return []
  const inactive = getInactiveSkillNames()
  const skills = getSkills(opts).filter((s) => !inactive.has(s.name))
  if (skills.length === 0) return []

  const tokens = q.split(/\s+/).filter(Boolean)
  const cjkChars = q.replace(/[\x00-\x7F]/g, '')
  const cjkTokens = []
  for (let i = 0; i < cjkChars.length - 1; i++) {
    cjkTokens.push(cjkChars.slice(i, i + 2))
  }
  const allTokens = Array.from(new Set([...tokens, ...cjkTokens]))

  const scored = []
  for (const s of skills) {
    const sName = (s.name || '').toLowerCase()
    const sDesc = (s.description || '').toLowerCase()
    let score = 0

    if (sName === q) {
      score += 100
    } else if (sName.startsWith(q)) {
      score += 50
    } else if (sName.includes(q)) {
      score += 30
    }

    for (const tok of allTokens) {
      if (sName.includes(tok)) score += 20
      if (sDesc.includes(tok)) score += 10
      if (s.body && typeof s.body === 'string') {
        const bodyPreview = s.body.slice(0, 4096).toLowerCase()
        if (bodyPreview.includes(tok)) score += 5
      }
    }

    if (score > 0) {
      scored.push({
        name: s.name,
        description: s.description,
        score,
        filePath: s.filePath,
        permissions: s.permissions,
      })
    }
  }

  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, Math.max(1, limit))
}

// Add or replace a single skill in the in-memory index without a disk rescan.
// Project-scoped entries are keyed separately so they never leak across projects
// or overwrite unrelated global skills with the same name.
function upsertSkill(name, skill) {
  const key = skill?.projectScope ? _scopedKey(name, skill.projectScope) : name
  _skills.set(key, skill)
  invalidateSkillStateCache()
}
function removeSkill(name, opts = {}) {
  const scope = opts && opts.projectScope ? String(opts.projectScope) : null
  if (scope) {
    _skills.delete(_scopedKey(name, scope))
    const bare = _skills.get(name)
    if (bare) {
      const managedPrefix = path.resolve(scope, '.aetherai', 'skills') + path.sep
      const barePath = bare.filePath ? path.resolve(bare.filePath) : (bare.baseDir ? path.resolve(bare.baseDir) : '')
      const isManagedDir = Boolean(barePath && barePath.startsWith(managedPrefix))
      const markerPath = isManagedDir ? path.join(bare.baseDir || path.dirname(barePath), '.aether-managed') : ''
      if (bare.projectScope === scope || (isManagedDir && markerPath && fs.existsSync(markerPath))) {
        _skills.delete(name)
      }
    }
    invalidateSkillStateCache()
    return
  }
  _skills.delete(name)
  invalidateSkillStateCache()
}

// ─── Usage Tracking ─────────────────────────────────────────────────────────
// Track when each skill is invoked so the UI can show usage counts and
// last-used timestamps. Debounced disk write to avoid I/O on every call.

function recordSkillUse(name) {
  _usage[name] = { count: (_usage[name]?.count || 0) + 1, lastUsedAt: new Date().toISOString() }
  if (!_usageTimer) {
    _usageTimer = setTimeout(() => {
      _usageTimer = null
      try {
        const dbi = require('../database')
        if (!dbi.run) return
        for (const [name, u] of Object.entries(_usage)) {
          try {
            dbi.run(
              'INSERT INTO skill_usage (name, use_count, last_used_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET use_count=excluded.use_count, last_used_at=excluded.last_used_at',
              [name, u.count, u.lastUsedAt]
            )
          } catch {}
        }
        try { dbi.saveDatabase() } catch {}
      } catch {}
    }, 2000)
  }
}

function getSkillUsage() { return _usage }
function resetSkillUsage() { _usage = {} }

// Load usage data from the database (called on startup).
function loadSkillUsage() {
  try {
    const dbi = require('../database')
    if (!dbi.allRows) return
    const rows = dbi.allRows('SELECT name, use_count, last_used_at FROM skill_usage') || []
    for (const row of rows) {
      _usage[row.name] = { count: row.use_count || 0, lastUsedAt: row.last_used_at || null }
    }
  } catch {}
}

// Build the <available_skills> system-prompt block. Only name + description
// appear (progressive-disclosure level 1). The use_skill tool loads the body.
// Formatting/budget policy lives in ./skillsEntries (pure, electron-free so
// it stays unit-testable): usage-ranked entries under a char budget, with
// overflow degraded to name-only lines plus an omission notice.
const { formatSkillEntries, SKILL_PROMPT_CHAR_BUDGET } = require('./skillsEntries')

function formatSkillsForPrompt() {
  let skills = getSkills()
  if (skills.length === 0) return ''
  const inactive = getInactiveSkillNames()
  if (inactive.size > 0) skills = skills.filter((s) => !inactive.has(s.name))
  if (skills.length === 0) return ''
  return formatSkillEntries(skills, _usage, SKILL_PROMPT_CHAR_BUDGET, getHomeDir())
}

// ───────────────────────────────────────────────────────────────────────────
// Slash command loader (Claude-Code-compatible .claude/commands/ format).
//
// A command is a directory under a `commands/` folder containing a CMD.md with
// YAML frontmatter (required: name, description, prompt; optional: disabled).
// Scan roots mirror the skills scan roots but under `commands/` sub-dirs:
//   <workspace>/.claude/commands   ← Claude-Code compat
//   <workspace>/.aetherai/commands ← app-native
//   <userData>/commands            ← user-global
//   <app>/commands                 ← built-in (lowest precedence)
// ───────────────────────────────────────────────────────────────────────────

let _commands = new Map()

function loadCommandsFromDir(dir) {
  const found = []
  if (!dir) return found
  let entries
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return found }
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.name.startsWith('.') || ent.name === 'node_modules') continue
    const cmdFile = path.join(dir, ent.name, 'CMD.md')
    let text
    try { text = fs.readFileSync(cmdFile, 'utf-8') } catch { continue }
    const { meta, body } = parseFrontmatter(text)
    if (!meta.name || !meta.prompt) continue
    if (meta.disabled === 'true' || meta.disabled === true) continue
    found.push({
      id: ent.name,
      name: meta.name,
      description: meta.description || '',
      prompt: meta.prompt,
    })
  }
  return found
}

function scanCommands() {
  const roots = []
  const ws = getWorkspaceRoot()
  if (ws) {
    roots.push(path.join(ws, '.claude', 'commands'))
    roots.push(path.join(ws, '.aetherai', 'commands'))
  }
  roots.push(path.join(getUserDataDir(), 'commands'))
  roots.push(path.join(__dirname, '..', '..', 'commands'))
  const byId = new Map()
  for (const root of roots) {
    for (const c of loadCommandsFromDir(root)) {
      if (!byId.has(c.id)) byId.set(c.id, c)
    }
  }
  _commands = byId
  return _commands.size
}

function getCommands() { return Array.from(_commands.values()) }
function getCommand(id) { return _commands.get(id) || null }

// Re-scan skills AND commands together (convenience for callers).
function rescan() { scanSkills(); scanCommands() }

// ───────────────────────────────────────────────────────────────────────────
// GitHub / URL Skill Importer (P0-3: align with `npx skills add` mental model)
// Supports:
//   - GitHub shorthand: "owner/repo", "owner/repo/skills/my-skill", "github:owner/repo#branch"
//   - GitHub tree/blob URL: "https://github.com/owner/repo/tree/main/skills/security-audit"
//   - Direct raw URL to SKILL.md: "https://.../SKILL.md"
// ───────────────────────────────────────────────────────────────────────────
function trimEdgeChar(str, ch) {
  let start = 0
  let end = str.length
  while (start < end && str[start] === ch) start++
  while (end > start && str[end - 1] === ch) end--
  return str.slice(start, end)
}

function sanitizeImportedSkillName(raw) {
  const dashed = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-')
  const s = trimEdgeChar(dashed, '-')
  if (!s || s.includes('..') || s.startsWith('.')) return null
  return s.slice(0, 64)
}

function resolveSkillSourceUrl(source) {
  const raw = String(source || '').trim()
  if (!raw) return null

  // Direct HTTP(S) URL
  if (/^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw)
      if (u.hostname === 'github.com') {
        // Convert github.com/<owner>/<repo>/(blob|tree)/<branch>/<path> -> raw.githubusercontent.com
        const parts = u.pathname.split('/').filter(Boolean)
        if (parts.length >= 2) {
          const owner = parts[0]
          const repo = parts[1].replace(/\.git$/i, '')
          let branch = 'main'
          let subPath = ''
          if ((parts[2] === 'tree' || parts[2] === 'blob') && parts.length >= 4) {
            branch = parts[3]
            subPath = parts.slice(4).join('/')
          } else if (parts.length > 2) {
            subPath = parts.slice(2).join('/')
          }
          const cleanSub = trimEdgeChar(subPath, '/')
          const skillMdPath = cleanSub.endsWith('SKILL.md')
            ? cleanSub
            : (cleanSub ? `${cleanSub}/SKILL.md` : 'SKILL.md')
          return {
            kind: 'github',
            owner,
            repo,
            branch,
            subPath: cleanSub,
            rawSkillUrl: `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${skillMdPath}`,
          }
        }
      }
      const trimmedRaw = trimEdgeChar(raw, '/')
      return {
        kind: 'url',
        rawSkillUrl: trimmedRaw.endsWith('.md') ? trimmedRaw : `${trimmedRaw}/SKILL.md`,
      }
    } catch {
      return null
    }
  }

  // GitHub shorthand: github:owner/repo#branch or owner/repo[/subpath][#branch]
  const cleaned = raw.replace(/^github:/i, '')
  const [pathPart, branchPart] = cleaned.split('#')
  const segments = pathPart.split('/').filter(Boolean)
  if (segments.length >= 2 && /^[A-Za-z0-9_.-]+$/.test(segments[0]) && /^[A-Za-z0-9_.-]+$/.test(segments[1])) {
    const owner = segments[0]
    const repo = segments[1].replace(/\.git$/i, '')
    const branch = branchPart || 'main'
    const subPath = segments.slice(2).join('/')
    const skillMdPath = subPath.endsWith('SKILL.md')
      ? subPath
      : (subPath ? `${subPath}/SKILL.md` : 'SKILL.md')
    return {
      kind: 'github',
      owner,
      repo,
      branch,
      subPath,
      rawSkillUrl: `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${skillMdPath}`,
    }
  }

  return null
}

async function importSkillFromUrl(source, opts = {}) {
  try {
    const resolved = resolveSkillSourceUrl(source)
    if (!resolved || !resolved.rawSkillUrl) {
      return { ok: false, error: 'Invalid skill source URL or GitHub shorthand (expected owner/repo or https://...)' }
    }

    const fetchFn = opts.fetch || global.fetch
    if (typeof fetchFn !== 'function') {
      return { ok: false, error: 'fetch is not available in this runtime' }
    }

    const resp = await fetchFn(resolved.rawSkillUrl)
    if (!resp || !resp.ok) {
      return { ok: false, error: `Failed to fetch SKILL.md (${resp ? resp.status : 'network error'}): ${resolved.rawSkillUrl}` }
    }

    const text = await resp.text()
    const { meta } = parseFrontmatter(text)
    if (!meta.name || !meta.description) {
      return { ok: false, error: 'Remote SKILL.md is missing required YAML frontmatter (name, description)' }
    }

    const safeName = sanitizeImportedSkillName(meta.name)
    if (!safeName) {
      return { ok: false, error: `Invalid skill name in frontmatter: ${meta.name}` }
    }

    const targetRoot = opts.targetRoot || path.join(getUserDataDir(), 'skills')
    const skillDir = path.join(targetRoot, safeName)
    fs.mkdirSync(skillDir, { recursive: true })
    const skillFilePath = path.join(skillDir, 'SKILL.md')
    fs.writeFileSync(skillFilePath, text, 'utf-8')

    // Persist origin metadata in frontmatter-adjacent manifest for provenance
    const provenancePath = path.join(skillDir, '.origin.json')
    fs.writeFileSync(provenancePath, JSON.stringify({
      source: String(source),
      resolvedUrl: resolved.rawSkillUrl,
      importedAt: new Date().toISOString(),
    }, null, 2), 'utf-8')

    scanSkills()
    return { ok: true, name: safeName, filePath: skillFilePath, resolvedUrl: resolved.rawSkillUrl }
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) }
  }
}

module.exports = {
  scanSkills, getSkills, getSkill, getSkillBody, findSkills, formatSkillsForPrompt, parseFrontmatter, upsertSkill, removeSkill, invalidateSkillStateCache,
  scanCommands, getCommands, getCommand, rescan,
  recordSkillUse, getSkillUsage, resetSkillUsage, loadSkillUsage,
  resolveSkillSourceUrl, importSkillFromUrl, sanitizeImportedSkillName,
}
