const { dialog, app } = require('electron')
const fs = require('fs')
const path = require('path')
const skills = require('../llm/skills')
const habitLearner = require('../llm/habitLearner')

// Recursively copy a skill directory into the user-global skills root.
function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true })
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name)
    const d = path.join(dest, ent.name)
    if (ent.isDirectory()) copyDir(s, d)
    else fs.copyFileSync(s, d)
  }
}

function registerSkillsHandlers(ipcMain, db) {
  let hasScannedOnce = false
  // List discovered skills — includes usage stats and metadata from frontmatter.
  ipcMain.handle('skills:list', () => {
    if (!hasScannedOnce && skills.getSkills().length === 0) {
      hasScannedOnce = true
      try { skills.scanSkills() } catch {}
    } else if (skills.getSkills().length > 0) {
      hasScannedOnce = true
    }
    const usage = skills.getSkillUsage()
    return skills.getSkills().map(s => {
      const u = usage[s.name]
      return {
        name: s.name,
        description: s.description,
        filePath: s.filePath,
        metadata: s.metadata,
        usage: u ? { count: u.count, lastUsedAt: u.lastUsedAt } : { count: 0, lastUsedAt: null },
      }
    })
  })

  // Rescan the skill roots and return the new count.
  ipcMain.handle('skills:rescan', () => {
    hasScannedOnce = true
    const count = skills.scanSkills()
    return { success: true, count }
  })

  // Skill success rate stats.
  ipcMain.handle('skills:stats', () => db.getSkillStats())

  // Record a skill use result (called from toolLoop after use_skill runs).
  ipcMain.handle('skills:record', (_e, name, success) => {
    db.recordSkillResult(name, !!success)
    return { ok: true }
  })

  // Auto-draft a skill from usage patterns (user-initiated, not automatic).
  // M10: the draft name becomes a file name under <userData>/skills/drafts —
  // reject path separators / `..` / dot-prefixed names before any fs write.
  ipcMain.handle('skills:autoDraft', (_e, name, description) => {
    try {
      const safeName = typeof db.sanitizeSkillName === 'function' ? db.sanitizeSkillName(name) : null
      if (!safeName) return { ok: false, error: 'invalid skill name' }
      const body = skills.getSkillBody(safeName, { includeInactive: true }) || `# ${safeName}\n\nAuto-generated skill from usage patterns.`
      db.autoDraftSkill(safeName, body, description || `Auto-drafted: ${safeName}`)
      // Rescan to pick up the new draft.
      skills.rescan()
      return { ok: true }
    } catch (e) { return { ok: false, error: e.message } }
  })

  // ─── Slash commands ──────────────────────────────────────────────────────

  // Skill lifecycle management (curator)
  ipcMain.handle('skills:getUsage', () => {
    try { return db.getSkillUsage() } catch { return [] }
  })
  ipcMain.handle('skills:updateState', (_e, name, state) => {
    db.updateSkillState(name, state)
    if (typeof skills.invalidateSkillStateCache === 'function') skills.invalidateSkillStateCache()
    return { ok: true }
  })
  ipcMain.handle('skills:pin', (_e, name, pinned) => {
    db.pinSkill(name, pinned); return { ok: true }
  })

  // Import a skill directory selected by the user: copies <name>/SKILL.md into
  // the user-global skills root, then rescans so it becomes available.
  ipcMain.handle('skills:importDir', async () => {
    try {
      const res = await dialog.showOpenDialog({ properties: ['openDirectory'], title: '选择要导入的技能目录' })
      if (res.canceled || !res.filePaths || !res.filePaths[0]) return { ok: false, canceled: true }
      const src = res.filePaths[0]
      const targetRoot = path.join(app.getPath('userData'), 'skills')
      fs.mkdirSync(targetRoot, { recursive: true })

      // The selected dir itself may be a skill (<dir>/SKILL.md) or contain
      // subdirectories each holding a SKILL.md.
      const candidates = []
      if (fs.existsSync(path.join(src, 'SKILL.md'))) candidates.push(src)
      else {
        let entries = []
        try { entries = fs.readdirSync(src, { withFileTypes: true }) } catch {}
        for (const ent of entries) {
          if (ent.isDirectory() && !ent.name.startsWith('.')) candidates.push(path.join(src, ent.name))
        }
      }

      let copied = 0
      for (const c of candidates) {
        if (!fs.existsSync(path.join(c, 'SKILL.md'))) continue
        copyDir(c, path.join(targetRoot, path.basename(c)))
        copied++
      }
      if (copied) skills.scanSkills()
      return { ok: true, count: copied }
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) }
    }
  })

  // Import a skill from GitHub shorthand (owner/repo[/path]) or HTTPS URL (P0-3).
  ipcMain.handle('skills:importUrl', async (_e, source) => {
    return skills.importSkillFromUrl(source)
  })

  ipcMain.handle('commands:list', () => {
    return skills.getCommands().map(c => ({ id: c.id, name: c.name, description: c.description, prompt: c.prompt }))
  })
  ipcMain.handle('commands:rescan', () => {
    const count = skills.rescan()
    return { success: true, count }
  })

  // ─── Skill Draft Lifecycle (Phase 07 UI loop) ────────────────────────────
  function resolveContainedSkillPaths(projectScope, skillName) {
    if (!projectScope || !fs.existsSync(projectScope)) return null
    const safeName = String(skillName || '').replace(/[^a-zA-Z0-9._-]/g, '_')
    if (!safeName || safeName === '.' || safeName === '..') return null
    const realRoot = fs.realpathSync(projectScope)
    const skillsBase = path.resolve(realRoot, '.aetherai', 'skills')
    const liveDir = path.resolve(skillsBase, safeName)
    const rel = path.relative(skillsBase, liveDir)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null
    // Verify existing ancestor/target does not escape via symlink.
    let probe = liveDir
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe)
      if (parent === probe) break
      probe = parent
    }
    if (fs.existsSync(probe)) {
      const realProbe = fs.realpathSync(probe)
      const relReal = path.relative(realRoot, realProbe)
      if (relReal.startsWith('..') || path.isAbsolute(relReal)) return null
    }
    return {
      safeName,
      liveDir,
      skillFile: path.join(liveDir, 'SKILL.md'),
      markerFile: path.join(liveDir, '.aether-managed'),
    }
  }

  function removeOwnedSkillFile(projectScope, skillName) {
    const paths = resolveContainedSkillPaths(projectScope, skillName)
    if (!paths || !fs.existsSync(paths.skillFile)) return { ok: true, removed: false }
    // Never delete a handwritten SKILL.md lacking the draft ownership marker.
    if (!fs.existsSync(paths.markerFile)) {
      return { ok: true, removed: false, skippedUnowned: true }
    }
    const realFile = fs.realpathSync(paths.skillFile)
    const relFile = path.relative(fs.realpathSync(projectScope), realFile)
    if (relFile.startsWith('..') || path.isAbsolute(relFile)) {
      return { ok: false, error: 'path_escapes_workspace' }
    }
    fs.rmSync(paths.skillFile, { force: true })
    fs.rmSync(paths.markerFile, { force: true })
    return { ok: true, removed: true }
  }

  ipcMain.handle('skills:drafts:list', (_e, opts = {}) => {
    try {
      const lifecycle = require('../llm/skillDraftLifecycle')
      const scope = opts && opts.projectScope ? String(opts.projectScope) : null
      return lifecycle.listLatestDrafts(db, scope)
    } catch { return [] }
  })
  ipcMain.handle('skills:drafts:enable', (_e, { projectScope, skillName, userApproved } = {}) => {
    try {
      const lifecycle = require('../llm/skillDraftLifecycle')
      const prevRow = lifecycle.listLatestDrafts(db, projectScope).find((r) => r.projectScope === String(projectScope || 'default') && r.skillName === String(skillName || ''))
      const res = lifecycle.enableDraft(db, { projectScope, skillName, userApproved: userApproved === true })
      if (res && res.ok) {
        try {
          const skillsMod = require('../llm/skills')
          // Select strictly the draft owned by res.projectScope (never another project's shared draft).
          const exactRow = lifecycle.listLatestDrafts(db, res.projectScope)
            .find((r) => r.projectScope === res.projectScope && r.skillName === res.skillName)
          const injected = exactRow && (exactRow.status === 'enabled' || exactRow.status === 'shared') ? exactRow : null
          if (!injected || !injected.body) {
            throw new Error('enabled_draft_body_missing')
          }
          const paths = resolveContainedSkillPaths(res.projectScope, res.skillName)
          let fp = ''
          let liveDir = ''
          if (paths) {
            for (const target of [paths.skillFile, paths.markerFile]) {
              try {
                if (fs.lstatSync(target).isSymbolicLink()) {
                  throw new Error('skill_target_is_symlink')
                }
              } catch (stErr) {
                if (stErr && stErr.message === 'skill_target_is_symlink') throw stErr
                if (stErr && stErr.code !== 'ENOENT') throw stErr
              }
            }
            if (fs.existsSync(paths.skillFile) && !fs.existsSync(paths.markerFile)) {
              throw new Error('handwritten_skill_conflict')
            }
            fs.mkdirSync(paths.liveDir, { recursive: true })
            const realLiveDir = fs.realpathSync(paths.liveDir)
            const realRoot = fs.realpathSync(res.projectScope)
            const relLive = path.relative(realRoot, realLiveDir)
            if (!relLive || relLive.startsWith('..') || path.isAbsolute(relLive)) {
              throw new Error('path_escapes_workspace')
            }
            const hadSkillBefore = fs.existsSync(paths.skillFile)
            fs.writeFileSync(paths.skillFile, injected.body, 'utf8')
            try {
              fs.writeFileSync(paths.markerFile, JSON.stringify({ managedBy: 'skillDraftLifecycle', skillName: res.skillName, version: res.version }), 'utf8')
            } catch (markerErr) {
              if (!hadSkillBefore) {
                try { fs.rmSync(paths.skillFile, { force: true }) } catch {}
              }
              throw markerErr
            }
            fp = paths.skillFile
            liveDir = paths.liveDir
          }
          const parsed = skillsMod.parseFrontmatter ? skillsMod.parseFrontmatter(injected.body) : null
          skillsMod.upsertSkill(res.skillName, {
            name: res.skillName,
            description: parsed?.meta?.description || `Project skill: ${res.skillName}`,
            filePath: fp,
            baseDir: liveDir,
            body: injected.body,
            projectScope: res.projectScope,
            source: 'project_draft',
          })
          // Ensure previously stale/archived skill_usage state does not keep re-enabled skill hidden.
          try {
            if (typeof db.updateSkillState === 'function') db.updateSkillState(res.skillName, 'active')
          } catch {}
          if (typeof skillsMod.invalidateSkillStateCache === 'function') skillsMod.invalidateSkillStateCache()
        } catch (fsErr) {
          // Restore previous DB status if file write / safety check failed.
          try {
            if (prevRow && prevRow.status && typeof db.prepare === 'function') {
              db.prepare('UPDATE skill_draft_versions SET status = ? WHERE project_scope = ? AND skill_name = ? AND version = ?')
                .run(prevRow.status, res.projectScope, res.skillName, res.version)
            }
          } catch {}
          return { ok: false, error: fsErr?.message || String(fsErr) }
        }
      }
      return res
    } catch (e) { return { ok: false, error: e?.message || String(e) } }
  })
  ipcMain.handle('skills:drafts:disable', (_e, { projectScope, skillName } = {}) => {
    try {
      const res = require('../llm/skillDraftLifecycle').disableDraft(db, { projectScope, skillName })
      if (res && res.ok) {
        try {
          const skillsMod = require('../llm/skills')
          const existing = typeof skillsMod.getSkill === 'function'
            ? skillsMod.getSkill(res.skillName, { projectScope: res.projectScope, includeInactive: true })
            : null
          if (!existing || existing.projectScope === res.projectScope) {
            if (typeof skillsMod.removeSkill === 'function') skillsMod.removeSkill(res.skillName, { projectScope: res.projectScope })
          }
          const rmRes = removeOwnedSkillFile(res.projectScope, res.skillName)
          if (!rmRes.ok) return { ok: false, error: rmRes.error }
        } catch (fsErr) {
          return { ok: false, error: fsErr?.message || String(fsErr) }
        }
      }
      return res
    } catch (e) { return { ok: false, error: e?.message || String(e) } }
  })
  ipcMain.handle('skills:drafts:rollback', (_e, { projectScope, skillName } = {}) => {
    try {
      const res = require('../llm/skillDraftLifecycle').rollbackDraft(db, { projectScope, skillName })
      if (res && res.ok) {
        try {
          // rollbackDraft creates a new 'draft' version, so deactivate any owned live copy until re-enabled.
          const skillsMod = require('../llm/skills')
          const existing = typeof skillsMod.getSkill === 'function'
            ? skillsMod.getSkill(res.skillName, { projectScope: res.projectScope, includeInactive: true })
            : null
          if (!existing || existing.projectScope === res.projectScope) {
            if (typeof skillsMod.removeSkill === 'function') skillsMod.removeSkill(res.skillName, { projectScope: res.projectScope })
          }
          const rmRes = removeOwnedSkillFile(res.projectScope, res.skillName)
          if (!rmRes.ok) return { ok: false, error: rmRes.error }
        } catch (fsErr) {
          return { ok: false, error: fsErr?.message || String(fsErr) }
        }
      }
      return res
    } catch (e) { return { ok: false, error: e?.message || String(e) } }
  })

  // ─── Hooks (Claude Code-style extensibility) ──────────────────────────────
}

module.exports = { registerSkillsHandlers }
