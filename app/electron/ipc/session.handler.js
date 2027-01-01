const fs = require('fs')
const { clearAllowRules, cleanupSessionControllers } = require('./chat.handler')
const log = require('../logger')

/** Register session and message lifecycle IPC handlers. */
function registerSessionHandlers(ipcMain, db) {
  // Simple mutex to serialize prune+create and prevent a concurrent
  // session:list from pruning a session that was just created.
  let _sessionMutex = Promise.resolve()

  ipcMain.handle('session:list', () => db.getSessions())
  ipcMain.handle('session:create', (_e, data) => db.createSession(data))
  ipcMain.handle('session:rename', (_e, id, title) => db.renameSession(id, title))
  ipcMain.handle('session:pin', (_e, id, pinned) => db.pinSession(id, pinned))
  ipcMain.handle('session:archive', (_e, id, archived) => {
    const sid = Number(id)
    if (!Number.isInteger(sid) || sid <= 0) return { ok: false, error: 'invalid session id' }
    if (archived) {
      try { require('../llm/backgroundTasks').cancelPendingContinuationsForSession(sid, db) } catch {}
    }
    return db.archiveSession(sid, archived ? 1 : 0)
  })
  ipcMain.handle('session:fork', (_e, { sessionId, title }) => {
    try { require('../llm/backgroundTasks').bumpBranchGeneration(sessionId) } catch {}
    return db.forkSession(sessionId, title)
  })
  ipcMain.handle('session:delete', (_e, id) => {
    const sid = Number(id)
    if (!Number.isInteger(sid) || sid <= 0) return { ok: false, error: 'invalid session id' }
    // The DB delete is the authoritative step: if it fails the session and its
    // checkpoint rows survive, so deleting the Shadow Git repo here would drop
    // live snapshots while the session they belong to is still listed.
    let delRes
    try {
      delRes = db.deleteSession(sid)
    } catch (e) {
      log.warn('session:delete db error:', e)
      return { ok: false, error: e?.message || 'delete failed' }
    }
    const allIds = [sid, ...(delRes?.childIds || [])]
    for (const targetId of allIds) {
      try { require('../llm/backgroundTasks').cancelPendingContinuationsForSession(targetId, db) } catch {}
      try { require('../llm/backgroundTasks').bumpBranchGeneration(targetId) } catch {}
      try { require('../llm/sessionGoal').deleteSessionGoal(db, targetId) } catch {}
      try { require('../llm/compaction').clearCompactionState(targetId) } catch {}
      try { require('../llm/toolResultMiddleware').cleanupSessionSpills(targetId) } catch {}
      try { clearAllowRules(targetId) } catch {}
      try { cleanupSessionControllers(targetId) } catch {}
      try { require('../browser/agentBrowser').closeBrowserSession(String(targetId), { clearStorage: true }) } catch {}
    }
    // deleteShadowRepo returns false when the removal itself failed (locked or
    // unreadable path) — surface it instead of reporting a clean delete.
    let shadowRemoved = true
    for (const targetId of allIds) {
      try { if (require('../llm/shadowGit').deleteShadowRepo(targetId) === false) shadowRemoved = false } catch {}
    }
    return { ok: true, shadowRemoved }
  })
  ipcMain.handle('session:touch', (_e, id) => db.touchSession(id))
  ipcMain.handle('session:get-config', (_e, id) => db.getSessionConfig(id))
  ipcMain.handle('session:set-config', (_e, id, config) => db.setSessionConfig(id, config))
  ipcMain.handle('session:set-cwd', (_e, id, cwd) => {
    const sandbox = require('../tools/sandbox')
    if (sandbox._isShadowActive?.(id)) {
      throw new Error('Cannot change working directory (/cd) while a shadow workspace run is active; wait for the current run to finish.')
    }
    const explicitBase = typeof sandbox.getExplicitSessionCwd === 'function' ? sandbox.getExplicitSessionCwd(db, id) : null
    const base = explicitBase || (typeof sandbox.getWorkspaceRoot === 'function' ? sandbox.getWorkspaceRoot(id) : null) || process.cwd()
    const resolved = sandbox.resolveRoamingPath(cwd, base)
    if (!resolved || typeof resolved !== 'string') {
      throw new Error('Invalid path')
    }
    if (sandbox.isForbiddenCwd(resolved)) {
      throw new Error(`Forbidden working directory: ${resolved}`)
    }
    let st
    try { st = fs.statSync(resolved) } catch { st = null }
    if (!st || !st.isDirectory()) {
      throw new Error(`Directory does not exist: ${resolved}`)
    }
    let canonical = resolved
    try { canonical = fs.realpathSync(resolved) } catch {}
    if (sandbox.isForbiddenCwd(canonical)) {
      throw new Error(`Forbidden working directory: ${canonical}`)
    }
    // Persist configuration & session CWD atomically before mutating in-memory workspace pin
    const prevCfg = db.getSessionConfig(id)
    const nextCfg = { ...(prevCfg || {}), workspace: canonical }
    const persistCwd = () => {
      db.setSessionConfig(id, nextCfg)
      if (typeof db.setSessionCwd === 'function') {
        db.setSessionCwd(id, canonical)
      } else {
        db.updateSession(id, { cwd: canonical })
      }
    }
    const tx = typeof db.transaction === 'function' ? db.transaction(persistCwd) : null
    if (typeof tx === 'function') {
      tx()
    } else {
      db.setSessionConfig(id, nextCfg)
      try {
        if (typeof db.setSessionCwd === 'function') {
          db.setSessionCwd(id, canonical)
        } else {
          db.updateSession(id, { cwd: canonical })
        }
      } catch (err) {
        try { db.setSessionConfig(id, prevCfg ?? null) } catch {}
        throw err
      }
    }

    try {
      if (typeof sandbox.setWorkspaceRootForSession === 'function' && sandbox._hasSessionWorkspace?.(id)) {
        sandbox.setWorkspaceRootForSession(id, canonical)
      }
    } catch {}

    return canonical
  })
  ipcMain.handle('message:list', (_e, sessionId) => db.getMessages(sessionId))
  ipcMain.handle('message:update', (_e, id, data) => db.updateMessage(id, data))
  ipcMain.handle('message:delete-after', (_e, sessionId, afterId) => {
    try { require('../llm/backgroundTasks').bumpBranchGeneration(sessionId) } catch {}
    return db.deleteMessagesAfter(sessionId, afterId)
  })
  ipcMain.handle('message:delete-arena', (_e, sessionId) => db.deleteArenaAssistantMessages(sessionId))
  ipcMain.handle('message:add-normal', (_e, msg) => db.addNormalMessage(msg))

  ipcMain.handle('session:create-and-select', async (_e, { providerId, modelId, personaId, cwd, projectId, project_id } = {}) => {
    const work = async () => {
      db.pruneEmptySessions()
      const effectiveCwd = cwd || process.cwd()
      const effectivePid = projectId || project_id || null
      const normalizedPersonaId = personaId ?? null
      const sessionRow = db.createSession({ persona_id: normalizedPersonaId, cwd: effectiveCwd, project_id: effectivePid })
      const sid = sessionRow.lastInsertRowid || sessionRow.id
      const cfg = { providerId: providerId || null, modelId: modelId || null, personaId: normalizedPersonaId, cwd: effectiveCwd }
      db.setSessionConfig(sid, cfg)
      const fetched = typeof db.getSession === 'function' ? db.getSession(sid) : null
      return { session: fetched || { ...sessionRow, id: sid, cwd: effectiveCwd, project_id: effectivePid }, config: cfg }
    }
    const result = await _sessionMutex.catch(() => {}).then(work)
    const sid = result.session.id
    const cfg = result.config
    const messages = db.getMessages(sid)
    return { session: result.session, config: cfg, messages }
  })

  ipcMain.handle('session:insights', (_e, sessionId) => {
    try {
      const featureFlags = require('../featureFlags')
      if (!featureFlags.isEnabled(db, 'ux.sessionInsights')) {
        return { ok: false, disabled: true, error: 'ux.sessionInsights feature flag is disabled' }
      }
      const sId = Number(sessionId)
      if (!Number.isInteger(sId) || sId <= 0) {
        return { ok: false, error: 'invalid_session_id' }
      }
      const messages = typeof db.getMessages === 'function' ? (db.getMessages(sId) || []) : []
      let toolEvents = []
      if (typeof db.getAuditLog === 'function') {
        try {
          const rows = db.getAuditLog(sId, 200) || []
          for (const r of rows) {
            const p = r?.payload && typeof r.payload === 'object' ? r.payload : {}
            const nested = Array.isArray(p.toolCalls) ? p.toolCalls : (Array.isArray(p.tools) ? p.tools : null)
            if (nested && nested.length > 0) {
              for (const tc of nested) {
                toolEvents.push({
                  name: tc?.tool || tc?.name || 'unknown',
                  args: tc?.args || tc?.input || null,
                  error: tc?.error || (tc?.status === 'error' || tc?.ok === false ? (tc?.error || 'error') : null),
                  status: tc?.status || (tc?.ok === false || tc?.error ? 'error' : 'ok'),
                  ok: tc?.ok !== false && tc?.status !== 'error' && !tc?.error,
                })
              }
            } else if (p.tool || p.name) {
              toolEvents.push({
                name: p.tool || p.name,
                args: p.args || p.input || null,
                error: p.error || (r.status === 'error' || p.ok === false ? (p.message || 'error') : null),
                status: r.status || p.status || (p.ok === false || p.error ? 'error' : 'ok'),
                ok: p.ok !== false && r.status !== 'error' && p.status !== 'error' && !p.error,
              })
            }
          }
        } catch {
          toolEvents = []
        }
      }
      let totalTokens = 0
      let costUsd = 0
      if (typeof db.prepare === 'function') {
        try {
          const u = db.prepare('SELECT COALESCE(SUM(total_tokens), 0) AS total_tokens, COALESCE(SUM(cost), 0) AS cost FROM usage_log WHERE session_id = ?').get(sId)
          if (u) {
            totalTokens = Number(u.total_tokens || 0)
            costUsd = Number(u.cost || 0)
          }
        } catch {}
      }
      const { analyzeSessionInsights } = require('../llm/sessionInsights')
      return { ok: true, ...analyzeSessionInsights({ messages, toolEvents, totalTokens, costUsd }) }
    } catch (err) {
      return { ok: false, error: err?.message || String(err) }
    }
  })

  ipcMain.handle('session:digest', async (_e, { sessionId, goal, maxChars } = {}) => {
    try {
      const featureFlags = require('../featureFlags')
      if (!featureFlags.isEnabled(db, 'ux.sessionInsights')) {
        return { ok: false, disabled: true, digest: '', error: 'ux.sessionInsights feature flag is disabled' }
      }
      const { buildCompactSessionDigest } = require('../llm/handoff')
      const digest = await buildCompactSessionDigest(db, sessionId, { goal, maxChars })
      return { ok: Boolean(digest), digest }
    } catch (err) {
      return { ok: false, digest: '', error: err?.message || String(err) }
    }
  })
}

module.exports = { registerSessionHandlers }
