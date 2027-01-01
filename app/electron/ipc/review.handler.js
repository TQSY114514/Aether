// review.handler.js — IPC surface for structured AI code review and
// background review history, delegating to llm/reviewer.js & llm/backgroundReview.js.
// Follows the IPC trio contract (handler + preload.js + env.d.ts).

const path = require('path')
const gitAutoCommit = require('../llm/gitAutoCommit')
const reviewer = require('../llm/reviewer')
const backgroundReview = require('../llm/backgroundReview')
const {
  getWorkspaceRoot,
  isAuthorizedWorkspace,
  isDangerousRoot,
  isSensitivePath,
  hasUnsafeWindowsPrefix,
} = require('../tools/sandbox')

const VALID_SEVERITIES = new Set(['critical', 'high', 'medium', 'low'])
const VALID_REVIEW_SCOPES = new Set(['unstaged', 'staged', 'all', 'branch'])

function normalizeIssue(item, idPrefix, idx) {
  const sev = item && VALID_SEVERITIES.has(item.severity) ? item.severity : 'medium'
  const rawLine = item && item.line != null ? Number(item.line) : null
  const line = Number.isInteger(rawLine) && rawLine > 0 ? rawLine : null
  const file = String((item && item.file) || '')
    .replace(/\\/g, '/')
    .replace(/^b\//, '')
    .trim()
  return {
    id: item && item.id ? String(item.id) : `${idPrefix}_${idx}`,
    severity: sev,
    dimension: String((item && item.dimension) || 'bug'),
    file,
    line,
    issue: String((item && item.issue) || '').trim(),
    suggestion: String((item && item.suggestion) || '').trim(),
    category: item && item.category ? String(item.category) : undefined,
    confidence: item && item.confidence ? String(item.confidence) : undefined,
    fingerprint: item && item.fingerprint ? String(item.fingerprint) : undefined,
  }
}

function resolveReviewModelAndProvider(db, { modelId, sessionId } = {}) {
  if (!db) return { model: null, provider: null }

  const findModel = (rawId) => {
    if (rawId == null || rawId === '') return null
    const numId = Number(rawId)
    if (Number.isInteger(numId) && numId > 0 && typeof db.getModel === 'function') {
      const m = db.getModel(numId)
      if (m) return m
    }
    // Support string model_name fallback
    const all = typeof db.getAllModelsMetadata === 'function'
      ? db.getAllModelsMetadata()
      : (typeof db.getAllModels === 'function' ? db.getAllModels() : [])
    const target = String(rawId).trim()
    return (all || []).find((m) => m.model_name === target || String(m.id) === target) || null
  }

  let model = findModel(modelId)

  if (!model && sessionId != null && typeof db.getSessionConfig === 'function') {
    try {
      const cfg = db.getSessionConfig(sessionId)
      if (cfg && cfg.modelId) model = findModel(cfg.modelId)
    } catch {}
  }

  if (!model && typeof db.getPrimaryModel === 'function') {
    try {
      const primary = db.getPrimaryModel()
      if (primary && primary.id != null) {
        model = findModel(primary.id) || (primary.model_name ? primary : null)
      }
    } catch {}
  }

  if (!model) {
    try {
      const all = typeof db.getAllModelsMetadata === 'function'
        ? db.getAllModelsMetadata()
        : (typeof db.getAllModels === 'function' ? db.getAllModels() : [])
      if (Array.isArray(all) && all.length > 0) model = all[0]
    } catch {}
  }

  if (!model) return { model: null, provider: null }

  let provider = null
  try {
    if (typeof db.getProviderDecrypted === 'function') {
      provider = db.getProviderDecrypted(model.provider_id)
    } else if (typeof db.getProvider === 'function') {
      provider = db.getProvider(model.provider_id)
    }
  } catch {}

  return { model, provider }
}

function registerReviewHandlers(ipcMain, db, deps = {}) {
  const reviewerMod = deps.reviewer || reviewer
  const gitMod = deps.gitAutoCommit || gitAutoCommit

  ipcMain.handle('review:run', async (_e, opts = {}) => {
    if (opts != null && (typeof opts !== 'object' || Array.isArray(opts))) {
      return { success: false, issues: [], summary: '', error: 'invalid options' }
    }
    const o = opts || {}
    const scope = o.scope ? String(o.scope) : 'all'
    if (!VALID_REVIEW_SCOPES.has(scope)) {
      return { success: false, issues: [], summary: '', error: `invalid review scope: ${scope}` }
    }

    const rawRoot = o.cwd ? String(o.cwd) : getWorkspaceRoot(o.sessionId)
    if (!rawRoot) {
      return { success: false, issues: [], summary: '', error: 'no workspace configured' }
    }
    if (hasUnsafeWindowsPrefix(rawRoot) || isDangerousRoot(rawRoot) || isSensitivePath(rawRoot)) {
      return { success: false, issues: [], summary: '', error: 'restricted workspace path' }
    }
    const root = path.resolve(rawRoot)
    if (!isAuthorizedWorkspace(db, root)) {
      return { success: false, issues: [], summary: '', error: 'unauthorized workspace path' }
    }

    const gitRoot = gitMod.isGitRepo(root)
    if (!gitRoot) {
      return { success: false, issues: [], summary: '', error: 'not a git repository' }
    }

    const diffRes = gitMod.getStructuredDiff(gitRoot, { scope, baseBranch: o.baseBranch })
    if (!diffRes.success) {
      return { success: false, issues: [], summary: '', error: diffRes.error || 'failed to compute git diff' }
    }

    const files = Array.isArray(diffRes.files) ? diffRes.files : []
    const combinedDiff = files.map((f) => f.diff).filter(Boolean).join('\n\n')
    if (!combinedDiff.trim()) {
      return { success: true, issues: [], summary: 'No changes to review' }
    }

    const { model, provider } = resolveReviewModelAndProvider(db, {
      modelId: o.modelId,
      sessionId: o.sessionId,
    })
    if (!model || !provider) {
      return {
        success: false,
        issues: [],
        summary: '',
        error: 'no LLM provider/model configured for code review',
      }
    }

    const focus = typeof o.focus === 'string' ? o.focus.trim() : ''
    const diffInput = focus
      ? `# Review focus: ${focus}\n\n${combinedDiff}`
      : combinedDiff

    const featureFlags = require('../featureFlags')
    const oracleEnabled = featureFlags.isEnabled(db, 'agent.oracleAndBlindReview')
    const blindMode = Boolean(oracleEnabled && (o.blindMode === true || (typeof o.acceptanceCriteria === 'string' && o.acceptanceCriteria.trim())))
    const acceptanceCriteria = typeof o.acceptanceCriteria === 'string' ? o.acceptanceCriteria.trim().slice(0, 2000) : ''
    const modelName = model.display_name || model.model_name || String(model.id)
    try {
      const reviewRes = await reviewerMod.reviewChanges({
        provider,
        model,
        diff: diffInput,
        files: files.map((f) => f.path),
        blindMode,
        acceptanceCriteria,
        db: oracleEnabled ? db : null,
      })
      const summary = String((reviewRes && reviewRes.summary) || '')
      if (/^review failed:/i.test(summary)) {
        return {
          success: false,
          issues: [],
          summary,
          modelName,
          error: summary,
        }
      }
      const idPrefix = `rev_${Date.now().toString(36)}`
      const issues = Array.isArray(reviewRes && reviewRes.issues)
        ? reviewRes.issues.map((item, idx) => {
            const norm = normalizeIssue(item, idPrefix, idx)
            if (!oracleEnabled) delete norm.fingerprint
            return norm
          })
        : []
      return {
        success: true,
        issues,
        summary,
        modelName,
        blindMode,
        suppressedCount: Number(reviewRes?.suppressedCount) || 0,
        blocked: Boolean(reviewRes?.blocked),
      }
    } catch (e) {
      return {
        success: false,
        issues: [],
        summary: '',
        modelName,
        error: (e && e.message) || 'code review failed',
      }
    }
  })

  ipcMain.handle('review:dismiss-finding', (_e, payload = {}) => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return { ok: false, error: 'invalid_payload' }
    }
    const featureFlags = require('../featureFlags')
    if (!featureFlags.isEnabled(db, 'agent.oracleAndBlindReview')) {
      return { ok: false, error: 'agent.oracleAndBlindReview feature flag is disabled' }
    }
    const fingerprint = typeof payload.fingerprint === 'string' ? payload.fingerprint.trim() : ''
    if (!fingerprint || fingerprint.length > 256) {
      return { ok: false, error: 'fingerprint_required' }
    }
    const rawReason = typeof payload.reason === 'string' ? payload.reason.trim() : ''
    const reason = (rawReason || 'marked irrelevant').slice(0, 240)
    return reviewerMod.dismissFinding(db, fingerprint, reason)
  })

  ipcMain.handle('review:list-background', (_e, opts = {}) => {
    if (opts != null && (typeof opts !== 'object' || Array.isArray(opts))) {
      return []
    }
    const o = opts || {}
    const limit = Math.max(1, Math.min(100, Number(o.limit) || 20))
    const sessionId = o.sessionId != null && o.sessionId !== '' ? Number(o.sessionId) : null
    if (sessionId != null && !Number.isFinite(sessionId)) return []

    let rows = []
    try {
      if (db && typeof db.prepare === 'function') {
        const prefixLike = `${backgroundReview.TITLE_PREFIX}%`
        if (sessionId != null) {
          rows = db
            .prepare('SELECT * FROM agent_task WHERE title LIKE ? AND session_id = ? ORDER BY id DESC LIMIT ?')
            .all(prefixLike, sessionId, limit)
        } else {
          rows = db
            .prepare('SELECT * FROM agent_task WHERE title LIKE ? ORDER BY id DESC LIMIT ?')
            .all(prefixLike, limit)
        }
      } else if (db && typeof db.listAgentTasks === 'function') {
        const all = db.listAgentTasks(200) || []
        rows = all
          .filter((r) => {
            if (!String(r.title || '').startsWith(backgroundReview.TITLE_PREFIX)) return false
            if (sessionId != null && Number(r.session_id) !== sessionId) return false
            return true
          })
          .sort((a, b) => Number(b.id) - Number(a.id))
          .slice(0, limit)
      }
    } catch {
      return []
    }

    return rows.map((row) => {
      const parsedContent = backgroundReview.parseReviewContent(row)
      let parsedResult = null
      if (row.result) {
        try {
          parsedResult = typeof row.result === 'string' ? JSON.parse(row.result) : row.result
        } catch {
          parsedResult = { issues: [], summary: String(row.result) }
        }
      }
      const rawIssues = Array.isArray(parsedResult && parsedResult.issues) ? parsedResult.issues : []
      const issues = rawIssues.map((item, idx) => normalizeIssue(item, `bg_${row.id}`, idx))
      return {
        id: Number(row.id),
        sessionId: row.session_id != null ? Number(row.session_id) : parsedContent.sessionId,
        title: String(row.title || ''),
        status: String(row.status || 'pending'),
        cwd: parsedContent.cwd || '',
        files: parsedContent.files || [],
        issues,
        summary: String((parsedResult && parsedResult.summary) || ''),
        error: row.error || null,
        createdAt: row.created_at || null,
        updatedAt: row.updated_at || null,
      }
    })
  })
}

module.exports = {
  registerReviewHandlers,
  normalizeIssue,
  resolveReviewModelAndProvider,
}
