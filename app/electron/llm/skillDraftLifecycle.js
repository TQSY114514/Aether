'use strict'
// ─────────────────────────────────────────────────────────────────────────────
// app/electron/llm/skillDraftLifecycle.js
//
// Revocable, project-scoped skill draft lifecycle (Phase 07).
// Keeps unverified patterns out of live prompts, isolates same-named drafts
// across projects, scrubs sensitive placeholders, tracks version history for
// diff & rollback, and requires explicit user approval + evidence to enable
// or promote to shared scope.
// ─────────────────────────────────────────────────────────────────────────────

const TABLE = 'skill_draft_versions'

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{10,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{10,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{16,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /(api[_-]?key|token|secret|password|authorization)\s*[:=]\s*['"]?[A-Za-z0-9._\-+/=]{8,}['"]?/gi,
]

function sanitizeSkillBody(raw) {
  let text = String(raw ?? '')
  let redacted = false
  for (const re of SECRET_PATTERNS) {
    re.lastIndex = 0
    if (re.test(text)) {
      redacted = true
      re.lastIndex = 0
      text = text.replace(re, (match, key) => {
        if (key && /[:=]/.test(match)) return `${key}=<REDACTED_SECRET>`
        return '<REDACTED_SECRET>'
      })
    }
  }
  return { text, redacted }
}

function normalizeScope(scope) {
  return String(scope || 'default').trim() || 'default'
}

function ensureTables(db) {
  if (!db || typeof db.exec !== 'function') return false
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_scope TEXT NOT NULL,
    skill_name TEXT NOT NULL,
    version INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft',
    body TEXT NOT NULL,
    provenance_json TEXT NOT NULL DEFAULT '{}',
    conditions_json TEXT NOT NULL DEFAULT '[]',
    evidence_passed INTEGER NOT NULL DEFAULT 0,
    had_redaction INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    UNIQUE(project_scope, skill_name, version)
  )`)
  return true
}

function getLatestRow(db, projectScope, skillName) {
  ensureTables(db)
  return db.prepare(
    `SELECT * FROM ${TABLE} WHERE project_scope = ? AND skill_name = ? ORDER BY version DESC LIMIT 1`
  ).get(normalizeScope(projectScope), String(skillName)) || null
}

function getVersionHistory(db, projectScope, skillName) {
  ensureTables(db)
  return db.prepare(
    `SELECT * FROM ${TABLE} WHERE project_scope = ? AND skill_name = ? ORDER BY version ASC`
  ).all(normalizeScope(projectScope), String(skillName))
}

function createProjectDraft(db, {
  projectScope,
  skillName,
  body,
  source = {},
  conditions = [],
  evidencePassed = false,
  hadFailure = false,
}) {
  ensureTables(db)
  const scope = normalizeScope(projectScope)
  const name = String(skillName || '').trim()
  if (!name) return { ok: false, error: 'invalid_skill_name' }

  // Reject failed / bad-experience / unverified inputs from entering drafts
  if (hadFailure === true || evidencePassed !== true) {
    return {
      ok: false,
      error: hadFailure ? 'bad_experience_rejected' : 'unverified_evidence',
    }
  }

  const { text: cleanBody, redacted } = sanitizeSkillBody(body)
  const latest = getLatestRow(db, scope, name)
  if (latest && latest.body === cleanBody) {
    return {
      ok: true,
      deduplicated: true,
      projectScope: scope,
      skillName: name,
      version: latest.version,
      status: latest.status,
      hadRedaction: Boolean(redacted),
    }
  }

  const nextVersion = latest ? Number(latest.version) + 1 : 1
  const now = new Date().toISOString()
  db.prepare(`
    INSERT INTO ${TABLE}
      (project_scope, skill_name, version, status, body, provenance_json, conditions_json, evidence_passed, had_redaction, created_at)
    VALUES (?, ?, ?, 'draft', ?, ?, ?, 1, ?, ?)
  `).run(
    scope,
    name,
    nextVersion,
    cleanBody,
    JSON.stringify(source || {}),
    JSON.stringify(Array.isArray(conditions) ? conditions : []),
    redacted ? 1 : 0,
    now
  )

  return {
    ok: true,
    deduplicated: false,
    projectScope: scope,
    skillName: name,
    version: nextVersion,
    status: 'draft',
    hadRedaction: redacted,
    body: cleanBody,
  }
}

function enableDraft(db, { projectScope, skillName, userApproved = false }) {
  const latest = getLatestRow(db, projectScope, skillName)
  if (!latest) return { ok: false, error: 'draft_not_found' }
  if (!userApproved) return { ok: false, error: 'user_approval_required' }
  if (!latest.evidence_passed) return { ok: false, error: 'unverified_evidence' }
  db.prepare(`UPDATE ${TABLE} SET status = 'enabled' WHERE id = ?`).run(latest.id)
  return { ok: true, projectScope: latest.project_scope, skillName: latest.skill_name, version: latest.version, status: 'enabled' }
}

function promoteToShared(db, { projectScope, skillName, userApproved = false }) {
  const latest = getLatestRow(db, projectScope, skillName)
  if (!latest) return { ok: false, error: 'draft_not_found' }
  if (!userApproved) return { ok: false, error: 'user_approval_required' }
  if (!latest.evidence_passed) return { ok: false, error: 'unverified_evidence' }
  db.prepare(`UPDATE ${TABLE} SET status = 'shared' WHERE id = ?`).run(latest.id)
  return { ok: true, projectScope: latest.project_scope, skillName: latest.skill_name, version: latest.version, status: 'shared' }
}

function disableDraft(db, { projectScope, skillName }) {
  const latest = getLatestRow(db, projectScope, skillName)
  if (!latest) return { ok: false, error: 'draft_not_found' }
  db.prepare(`UPDATE ${TABLE} SET status = 'disabled' WHERE id = ?`).run(latest.id)
  return { ok: true, projectScope: latest.project_scope, skillName: latest.skill_name, version: latest.version, status: 'disabled' }
}

function rollbackDraft(db, { projectScope, skillName }) {
  const history = getVersionHistory(db, projectScope, skillName)
  if (history.length < 2) return { ok: false, error: 'no_previous_version' }
  const current = history[history.length - 1]
  const prev = history[history.length - 2]
  const nextVersion = Number(current.version) + 1
  db.prepare(`
    INSERT INTO ${TABLE}
      (project_scope, skill_name, version, status, body, provenance_json, conditions_json, evidence_passed, had_redaction, created_at)
    VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?)
  `).run(
    prev.project_scope,
    prev.skill_name,
    nextVersion,
    prev.body,
    prev.provenance_json,
    prev.conditions_json,
    prev.evidence_passed,
    prev.had_redaction,
    new Date().toISOString()
  )
  return {
    ok: true,
    projectScope: prev.project_scope,
    skillName: prev.skill_name,
    rolledBackFrom: current.version,
    restoredSourceVersion: prev.version,
    newVersion: nextVersion,
    body: prev.body,
    diff: { before: current.body, after: prev.body },
  }
}

/**
 * Only returns active, approved skills for this project scope (or explicitly shared).
 * Draft, disabled, and other-project skills are NEVER injected.
 */
function getInjectableSkills(db, projectScope) {
  ensureTables(db)
  const scope = normalizeScope(projectScope)
  const rows = db.prepare(`SELECT * FROM ${TABLE} ORDER BY project_scope, skill_name, version DESC`).all()
  const latestByKey = new Map()
  for (const r of rows) {
    const k = `${r.project_scope}::${r.skill_name}`
    if (!latestByKey.has(k)) latestByKey.set(k, r)
  }
  const out = []
  for (const r of latestByKey.values()) {
    if (r.status === 'enabled' && r.project_scope === scope) out.push(r)
    else if (r.status === 'shared') out.push(r)
  }
  return out
}

function listLatestDrafts(db, projectScope = null) {
  ensureTables(db)
  const rows = projectScope
    ? db.prepare(`SELECT * FROM ${TABLE} WHERE project_scope = ? ORDER BY skill_name, version DESC`).all(normalizeScope(projectScope))
    : db.prepare(`SELECT * FROM ${TABLE} ORDER BY project_scope, skill_name, version DESC`).all()
  const latestByKey = new Map()
  const countByKey = new Map()
  for (const r of rows) {
    const k = `${r.project_scope}::${r.skill_name}`
    countByKey.set(k, (countByKey.get(k) || 0) + 1)
    if (!latestByKey.has(k)) latestByKey.set(k, r)
  }
  return Array.from(latestByKey.entries()).map(([k, r]) => ({
    id: r.id,
    projectScope: r.project_scope,
    skillName: r.skill_name,
    version: r.version,
    versionCount: countByKey.get(k) || 1,
    status: r.status,
    body: r.body,
    evidencePassed: Boolean(r.evidence_passed),
    hadRedaction: Boolean(r.had_redaction),
    createdAt: r.created_at,
  }))
}

module.exports = {
  ensureTables,
  sanitizeSkillBody,
  createProjectDraft,
  enableDraft,
  promoteToShared,
  disableDraft,
  rollbackDraft,
  getLatestRow,
  getVersionHistory,
  listLatestDrafts,
  getInjectableSkills,
}
