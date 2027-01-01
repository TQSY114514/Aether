// git.handler.js — IPC surface for git operations used by the /undo command
// and the git auto-commit system. Follows the IPC trio contract (handler +
// preload.js + env.d.ts).
//
// SECURITY FIX (audit P1-H8): `git:undo` used to run `git reset --hard HEAD~1`,
// which destroys every uncommitted change in the working tree. It now restores
// exactly the files recorded in the newest not-yet-rolled-back checkpoint for
// the repo (per-file snapshots in llm/checkpoints.js) and then records a normal
// revert commit — no force, no reset --hard. If no checkpoint exists we refuse
// with an explanation instead of falling back to anything destructive.

const fs = require('fs')
const path = require('path')
const { execFile } = require('child_process')
const gitAutoCommit = require('../llm/gitAutoCommit')
const checkpoints = require('../llm/checkpoints')
const { getWorkspaceRoot, isAuthorizedWorkspace } = require('../tools/sandbox')

function registerGitHandlers(ipcMain, db) {
  // Undo the most recent agent change in the git repo that contains the given
  // path (defaults to the agent workspace root), via checkpoint file snapshots.
  // Return shape is unchanged: { success, message?, undoneCommit?, error? }.
  ipcMain.handle('git:undo', (_e, cwdOrOpts) => {
    const rawRoot = (typeof cwdOrOpts === 'string' ? cwdOrOpts : cwdOrOpts?.cwd) || getWorkspaceRoot(cwdOrOpts?.sessionId)
    const root = rawRoot ? path.resolve(String(rawRoot)) : null
    if (!root) return { success: false, error: 'no workspace configured' }
    if (!isAuthorizedWorkspace(db, root)) return { success: false, error: 'unauthorized workspace path' }
    const gitRoot = gitAutoCommit.isGitRepo(root)
    if (!gitRoot) return { success: false, error: 'not a git repository' }
    // Find the newest checkpoint whose affected paths live in this repo.
    // Without a snapshot there is nothing precise to restore — refuse.
    const cp = checkpoints.findLatestCheckpointForRoot(gitRoot)
    if (!cp || cp.id == null) {
      return { success: false, error: 'no checkpoint record for this repository — undo refused (destructive git reset is disabled; restore files manually with git if needed)' }
    }
    // Per-file restore from the pre-tool snapshot (see checkpoints.js).
    const result = checkpoints.rollbackCheckpoint(cp.id)
    if (!result.success) {
      return { success: false, error: result.error || 'checkpoint restore failed', restored: result.restored || [], failed: result.failed || [] }
    }
    const restored = result.restored || []
    if (restored.length === 0) {
      return { success: true, message: `checkpoint #${cp.id} restored (no file changes needed)`, undoneCommit: null }
    }
    // Record the restoration as a normal revert-style commit (no force, no
    // reset). Secret-like/gitignored files are filtered out by gitCommitMultiple.
    const commit = gitAutoCommit.gitCommitMultiple(restored, gitRoot, `revert: undo agent changes (checkpoint #${cp.id})`)
    if (commit.success) {
      return { success: true, message: `checkpoint #${cp.id} restored, revert commit created`, undoneCommit: commit.message }
    }
    if (commit.nothingToCommit) {
      return { success: true, message: `checkpoint #${cp.id} restored (no git-visible changes to commit)`, undoneCommit: null }
    }
    // Files are already restored on disk — report success but surface the failure.
    return { success: true, message: `checkpoint #${cp.id} restored, but revert commit failed: ${commit.message}`, undoneCommit: null }
  })

  // Get the current git status of the git repo containing the given path.
  ipcMain.handle('git:status', (_e, cwdOrOpts) => {
    const rawRoot = (typeof cwdOrOpts === 'string' ? cwdOrOpts : cwdOrOpts?.cwd) || getWorkspaceRoot(cwdOrOpts?.sessionId)
    const root = rawRoot ? path.resolve(String(rawRoot)) : null
    if (!root) return { success: false, error: 'no workspace configured', root: null }
    if (!isAuthorizedWorkspace(db, root)) return { success: false, error: 'unauthorized workspace path', root: null }
    const gitRoot = gitAutoCommit.isGitRepo(root)
    if (!gitRoot) return { success: false, error: 'not a git repository', root: null }
    const { runCommandSync } = require('../tools/exec')
    const status = runCommandSync('git', ['status', '--short'], { cwd: gitRoot })
    const log = runCommandSync('git', ['log', '--oneline', '-3'], { cwd: gitRoot })
    const branchRes = runCommandSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: gitRoot })
    const branch = (branchRes.stdout || '').trim()
    const statusLines = (status.stdout || '').split('\n').map(s => s.trim()).filter(Boolean)
    return {
      success: true,
      root: gitRoot,
      branch: branch || undefined,
      dirtyCount: statusLines.length,
      status: status.stdout || '(clean)',
      recent: log.stdout || '(no commits)',
    }
  })

  // Set the auto-commit-after-file-change setting.
  ipcMain.handle('git:setAutoCommit', (_e, enabled) => {
    gitAutoCommit.setAutoCommitEnabled(db, !!enabled)
    return { success: true, enabled: !!enabled }
  })

  // Get the auto-commit-after-file-change setting.
  ipcMain.handle('git:getAutoCommit', () => {
    return { enabled: gitAutoCommit.getAutoCommitEnabled(db) }
  })

  // Craft a conventional commit message for current uncommitted changes (Aider-style).
  ipcMain.handle('git:craftCommitMessage', (_e, cwdOrOpts) => {
    const rawRoot = (typeof cwdOrOpts === 'string' ? cwdOrOpts : cwdOrOpts?.cwd) || getWorkspaceRoot(cwdOrOpts?.sessionId)
    const root = rawRoot ? path.resolve(String(rawRoot)) : null
    if (!root) return { success: false, error: 'no workspace configured' }
    if (!isAuthorizedWorkspace(db, root)) return { success: false, error: 'unauthorized workspace path' }
    const gitRoot = gitAutoCommit.isGitRepo(root)
    if (!gitRoot) return { success: false, error: 'not a git repository' }
    return gitAutoCommit.craftCommitMessage(gitRoot)
  })

  // Commit changes to git working tree.
  ipcMain.handle('git:commit', (_e, { message, files, cwd, sessionId } = {}) => {
    const rawRoot = cwd ? String(cwd) : getWorkspaceRoot(sessionId)
    const root = rawRoot ? path.resolve(String(rawRoot)) : null
    if (!root) return { success: false, error: 'no workspace configured' }
    if (!isAuthorizedWorkspace(db, root)) return { success: false, error: 'unauthorized workspace path' }
    const gitRoot = gitAutoCommit.isGitRepo(root)
    if (!gitRoot) return { success: false, error: 'not a git repository' }
    return gitAutoCommit.commitWorkingTree(gitRoot, { message, files })
  })

  // Get structured diff and review prompt for code review (/review command, Aider/Claude Code alignment).
  ipcMain.handle('git:getDiffForReview', (_e, { cwd, sessionId, targetRef, maxDiffLines, focus } = {}) => {
    const rawRoot = cwd ? String(cwd) : getWorkspaceRoot(sessionId)
    const root = rawRoot ? path.resolve(String(rawRoot)) : null
    if (!root) return { success: false, error: 'no workspace configured' }
    if (!isAuthorizedWorkspace(db, root)) return { success: false, error: 'unauthorized workspace path' }
    const gitRoot = gitAutoCommit.isGitRepo(root)
    if (!gitRoot) return { success: false, error: 'not a git repository' }
    return gitAutoCommit.getDiffForReview(gitRoot, { targetRef, maxDiffLines, focus })
  })

  // Shared helper for structured diff & granular staging/revert handlers.
  function resolveAuthorizedRoot(opts) {
    if (opts != null && (typeof opts !== 'object' || Array.isArray(opts))) {
      return { ok: false, error: 'invalid options' }
    }
    const o = opts || {}
    const rawRoot = o.cwd ? String(o.cwd) : getWorkspaceRoot(o.sessionId)
    const root = rawRoot ? path.resolve(String(rawRoot)) : null
    if (!root) return { ok: false, error: 'no workspace configured' }
    if (!isAuthorizedWorkspace(db, root)) return { ok: false, error: 'unauthorized workspace path' }
    return { ok: true, root }
  }

  // Structured per-file git diff (unstaged / staged / all / branch / last-turn).
  ipcMain.handle('git:diff', (_e, opts = {}) => {
    const resolved = resolveAuthorizedRoot(opts)
    if (!resolved.ok) return { success: false, error: resolved.error }
    const gitRoot = gitAutoCommit.isGitRepo(resolved.root)
    if (!gitRoot) return { success: true, isGitRepo: false, files: [] }
    const { scope, baseBranch } = opts || {}
    return gitAutoCommit.getStructuredDiff(gitRoot, { scope, baseBranch })
  })

  // Granular stage (file list, unified patch hunk, or all).
  ipcMain.handle('git:stage', (_e, opts = {}) => {
    const resolved = resolveAuthorizedRoot(opts)
    if (!resolved.ok) return { success: false, error: resolved.error }
    const gitRoot = gitAutoCommit.isGitRepo(resolved.root)
    if (!gitRoot) return { success: false, error: 'not a git repository' }
    const { files, patch, all } = opts || {}
    return gitAutoCommit.stageChanges(gitRoot, { files, patch, all })
  })

  // Granular unstage (file list, unified patch hunk, or all).
  ipcMain.handle('git:unstage', (_e, opts = {}) => {
    const resolved = resolveAuthorizedRoot(opts)
    if (!resolved.ok) return { success: false, error: resolved.error }
    const gitRoot = gitAutoCommit.isGitRepo(resolved.root)
    if (!gitRoot) return { success: false, error: 'not a git repository' }
    const { files, patch, all } = opts || {}
    return gitAutoCommit.unstageChanges(gitRoot, { files, patch, all })
  })

  // Granular safe revert (file list, unified patch hunk, or tracked-only all; never reset --hard or clean -fd).
  ipcMain.handle('git:revert', (_e, opts = {}) => {
    const resolved = resolveAuthorizedRoot(opts)
    if (!resolved.ok) return { success: false, error: resolved.error }
    const gitRoot = gitAutoCommit.isGitRepo(resolved.root)
    if (!gitRoot) return { success: false, error: 'not a git repository' }
    const { files, patch, all } = opts || {}
    return gitAutoCommit.revertChanges(gitRoot, { files, patch, all })
  })

  // Read-only GitHub Pull Requests list for the right-hand Overview panel.
  // Uses `gh pr list` asynchronously with shell:false; degrades gracefully if
  // `gh` is unavailable, unauthenticated, or the workspace has no GitHub remote.
  const VALID_PR_STATES = new Set(['open', 'closed', 'merged', 'all'])
  const SAFE_GH_PR_URL_RE = /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+(?:[/?#].*)?$/i

  function resolveTrustedGhBinary() {
    const rawPath = process.env.PATH || process.env.Path || ''
    const names = process.platform === 'win32' ? ['gh.exe', 'gh.com'] : ['gh']
    for (const dir of rawPath.split(path.delimiter)) {
      const trimmed = dir.trim().replace(/^"(.*)"$/, '$1')
      // Never resolve relative entries (e.g. "." or repo CWD) from PATH.
      if (!trimmed || !path.isAbsolute(trimmed)) continue
      for (const name of names) {
        const candidate = path.join(trimmed, name)
        try {
          if (!fs.statSync(candidate).isFile()) continue
          if (process.platform !== 'win32') fs.accessSync(candidate, fs.constants.X_OK)
          return candidate
        } catch {}
      }
    }
    return null
  }

  ipcMain.handle('git:prs', async (_e, opts = {}) => {
    const resolved = resolveAuthorizedRoot(opts)
    if (!resolved.ok) return { success: false, available: false, prs: [], error: resolved.error }
    const gitRoot = await checkpoints.nearestGitRootAsync(resolved.root)
    if (!gitRoot) return { success: true, available: false, prs: [] }
    if (!isAuthorizedWorkspace(db, gitRoot)) {
      return { success: false, available: false, prs: [], error: 'unauthorized repository root' }
    }
    const ghBin = resolveTrustedGhBinary()
    if (!ghBin) {
      return { success: false, available: false, prs: [], error: 'gh CLI not found in PATH' }
    }
    const o = opts || {}
    const rawState = typeof o.state === 'string' ? o.state.trim().toLowerCase() : 'all'
    const state = VALID_PR_STATES.has(rawState) ? rawState : 'all'
    const rawLimit = Number(o.limit)
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(30, Math.trunc(rawLimit))) : 12

    return new Promise((resolve) => {
      execFile(
        ghBin,
        ['pr', 'list', '--state', state, '--limit', String(limit), '--json', 'number,title,state,url,headRefName,updatedAt,isDraft'],
        { cwd: gitRoot, timeout: 6000, maxBuffer: 512 * 1024, windowsHide: true },
        (err, stdout, stderr) => {
          if (err) {
            const msg = String(stderr || err.message || 'gh unavailable').trim()
            resolve({ success: false, available: false, prs: [], error: msg.slice(0, 240) })
            return
          }
          try {
            const parsed = JSON.parse(String(stdout || '[]'))
            const prs = Array.isArray(parsed)
              ? parsed
                .filter((p) => p && typeof p.number === 'number' && typeof p.title === 'string')
                .map((p) => ({
                  number: p.number,
                  title: String(p.title).slice(0, 240),
                  state: String(p.state || 'OPEN').toUpperCase(),
                  url: typeof p.url === 'string' && SAFE_GH_PR_URL_RE.test(p.url.trim()) ? p.url.trim() : '',
                  headRefName: typeof p.headRefName === 'string' ? p.headRefName : undefined,
                  updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : undefined,
                  isDraft: Boolean(p.isDraft),
                }))
              : []
            resolve({ success: true, available: true, prs })
          } catch (parseErr) {
            resolve({
              success: false,
              available: true,
              prs: [],
              error: parseErr instanceof Error ? parseErr.message : 'invalid gh output',
            })
          }
        }
      )
    })
  })

  // Per-session opt-in PR Auto Delivery state machine (gated on git.autoDelivery).
  const autoDelivery = require('../llm/autoDelivery')
  const featureFlags = require('../featureFlags')

  ipcMain.handle('git:auto-delivery-get', (_e, { sessionId } = {}) => {
    return { ok: true, config: autoDelivery.getSessionAutoDeliveryConfig(db, sessionId) }
  })

  ipcMain.handle('git:auto-delivery-set', async (_e, { sessionId, enabled, allowAutoMerge, prNumber } = {}) => {
    if (!featureFlags.isEnabled(db, 'git.autoDelivery')) {
      return { ok: false, disabled: true, error: 'git.autoDelivery is disabled' }
    }
    return await autoDelivery.setSessionAutoDeliveryConfig(db, sessionId, { enabled, allowAutoMerge, prNumber })
  })

  ipcMain.handle('git:auto-delivery-evaluate', async (_e, { sessionId, sessionBusy = false, pr = null } = {}) => {
    const cfg = autoDelivery.getSessionAutoDeliveryConfig(db, sessionId)
    if (!featureFlags.isEnabled(db, 'git.autoDelivery')) {
      if (cfg.pendingAction != null) {
        await autoDelivery.setSessionAutoDeliveryConfig(db, sessionId, { pendingAction: null })
      }
      return { ok: false, disabled: true, action: 'none', dropStale: true, reason: 'flag_disabled', prompt: null, pendingAction: null }
    }
    if (cfg.prNumber != null && pr && typeof pr === 'object' && pr.number != null && Number(pr.number) !== Number(cfg.prNumber)) {
      return { ok: false, action: 'none', dropStale: false, reason: 'pr_mismatch', prompt: null, pendingAction: cfg.pendingAction }
    }
    let pending = autoDelivery.reconcilePendingDelivery(cfg.pendingAction, pr)
    const step = autoDelivery.evaluateAutoDeliveryStep({
      enabled: cfg.enabled,
      allowAutoMerge: cfg.allowAutoMerge,
      sessionBusy: Boolean(sessionBusy),
      pr,
    })
    if (step.dropStale) {
      pending = null
      if (cfg.pendingAction != null) {
        await autoDelivery.setSessionAutoDeliveryConfig(db, sessionId, { pendingAction: null })
      }
      return { ok: true, ...step, pendingAction: null }
    }
    if (step.action !== 'none') {
      const prNum = pr?.number != null ? Number(pr.number) : cfg.prNumber
      const alreadyPending = pending
        && pending.action === step.action
        && (pending.prNumber == null || prNum == null || Number(pending.prNumber) === Number(prNum))
      if (alreadyPending) {
        if (pending !== cfg.pendingAction) {
          await autoDelivery.setSessionAutoDeliveryConfig(db, sessionId, { pendingAction: pending })
        }
        return { ok: true, action: 'none', dropStale: false, reason: 'pending_exists', prompt: null, pendingAction: pending }
      }
      pending = {
        action: step.action,
        prNumber: prNum ?? null,
        prompt: step.prompt,
        updatedAt: new Date().toISOString(),
      }
      await autoDelivery.setSessionAutoDeliveryConfig(db, sessionId, { pendingAction: pending })
      return { ok: true, ...step, pendingAction: pending }
    }
    if (pending !== cfg.pendingAction) {
      await autoDelivery.setSessionAutoDeliveryConfig(db, sessionId, { pendingAction: pending })
    }
    return { ok: true, ...step, pendingAction: pending }
  })
}

module.exports = { registerGitHandlers }
