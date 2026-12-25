// worktree.handler.js — IPC surface for git worktree isolation, delegating to
// app/electron/worktreeManager.js. Follows the IPC trio contract (handler +
// preload.js + env.d.ts).

const fs = require('fs')
const path = require('path')
const worktreeManager = require('../worktreeManager')
const gitAutoCommit = require('../llm/gitAutoCommit')
const { runCommandSync } = require('../tools/exec')
const {
  getWorkspaceRoot,
  isAuthorizedWorkspace,
  isDangerousRoot,
  isSensitivePath,
  hasUnsafeWindowsPrefix,
} = require('../tools/sandbox')

const VALID_WORKTREE_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const VALID_BRANCH_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/

function validateWorktreeName(name) {
  if (name == null) return { ok: false, error: 'worktree name is required' }
  const s = String(name).trim()
  if (!s || !VALID_WORKTREE_NAME_RE.test(s)) {
    return { ok: false, error: 'invalid worktree name (allowed: alphanumeric, ., _, -; must start with alphanumeric)' }
  }
  if (s.includes('..') || s.endsWith('.') || s.endsWith('.lock')) {
    return { ok: false, error: 'invalid worktree name' }
  }
  return { ok: true, value: s }
}

function validateBranchName(branch) {
  if (branch == null) return { ok: false, error: 'branch name is required' }
  const s = String(branch).trim()
  if (!s || !VALID_BRANCH_NAME_RE.test(s)) {
    return { ok: false, error: 'invalid branch name' }
  }
  if (
    s.startsWith('-') ||
    s.startsWith('.') ||
    s.endsWith('/') ||
    s.endsWith('.') ||
    s.endsWith('.lock') ||
    s.includes('..') ||
    s.includes('//') ||
    s.includes('@{') ||
    s.includes('/.')
  ) {
    return { ok: false, error: 'invalid branch name' }
  }
  return { ok: true, value: s }
}

function normCanonical(p) {
  let resolved = path.resolve(String(p))
  try {
    if (fs.existsSync(resolved)) resolved = fs.realpathSync(resolved)
  } catch {}
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isInsideDir(parentDir, targetPath) {
  const a = normCanonical(parentDir)
  const b = normCanonical(targetPath)
  const rel = path.relative(a, b)
  return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}

function isRestrictedPath(p) {
  return hasUnsafeWindowsPrefix(p) || isDangerousRoot(p) || isSensitivePath(p)
}

function parsePorcelainWorktrees(stdout) {
  const blocks = String(stdout || '').replace(/\r/g, '').split('\n\n').filter((b) => b.trim().length > 0)
  const entries = []
  for (const block of blocks) {
    const lines = block.split('\n').filter(Boolean)
    const wtLine = lines.find((l) => l.startsWith('worktree '))
    if (!wtLine) continue
    entries.push({
      lines,
      path: wtLine.slice('worktree '.length).trim(),
      bare: lines.includes('bare'),
    })
  }
  return entries
}

function resolveMainWorktreeRoot(gitRoot) {
  // Primary: first non-bare `worktree ` block from `git worktree list --porcelain`
  // (per git-worktree(1), the main worktree checkout is always listed first).
  const listRes = runCommandSync('git', ['worktree', 'list', '--porcelain'], { cwd: gitRoot })
  if (listRes.exitCode === 0 && listRes.stdout) {
    const entries = parsePorcelainWorktrees(listRes.stdout)
    if (entries.length > 0 && !entries[0].bare && entries[0].path && fs.existsSync(entries[0].path)) {
      return entries[0].path
    }
  }
  // Fallback: derive main checkout from `--git-common-dir` when it ends in `.git`.
  const absCommonRes = runCommandSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: gitRoot })
  let rawCommon = absCommonRes.exitCode === 0 ? (absCommonRes.stdout || '').trim() : ''
  if (!rawCommon) {
    const legacyRes = runCommandSync('git', ['rev-parse', '--git-common-dir'], { cwd: gitRoot })
    if (legacyRes.exitCode === 0) rawCommon = (legacyRes.stdout || '').trim()
  }
  if (rawCommon) {
    const absCommon = path.resolve(gitRoot, rawCommon)
    if (path.basename(absCommon).toLowerCase() === '.git') {
      const parent = path.dirname(absCommon)
      if (parent && fs.existsSync(parent)) return parent
    }
  }
  return gitRoot
}

function isRegisteredWorktreeOf(mainRoot, candidateWt) {
  const res = runCommandSync('git', ['worktree', 'list', '--porcelain'], { cwd: mainRoot })
  if (res.exitCode !== 0 || !res.stdout) return false
  const targetNorm = normCanonical(candidateWt)
  return parsePorcelainWorktrees(res.stdout).some(
    (entry) => !entry.bare && entry.path && normCanonical(entry.path) === targetNorm
  )
}

function extractManagedWorktreeMainCandidate(realTarget) {
  const norm = String(realTarget || '').replace(/\\/g, '/')
  const marker = '/.aether/worktrees/'
  const idx = norm.toLowerCase().lastIndexOf(marker)
  if (idx <= 0) return null
  const prefix = realTarget.slice(0, idx)
  return prefix ? path.resolve(prefix) : null
}

function resolveAuthorizedGitRoot(db, opts) {
  if (opts != null && (typeof opts !== 'object' || Array.isArray(opts))) {
    return { ok: false, error: 'invalid options' }
  }
  const o = opts || {}
  const rawRoot = o.cwd ? String(o.cwd) : getWorkspaceRoot(o.sessionId)
  if (!rawRoot) return { ok: false, error: 'no workspace configured' }
  if (isRestrictedPath(rawRoot)) {
    return { ok: false, error: 'restricted workspace path' }
  }
  const root = path.resolve(String(rawRoot))
  let realInputRoot = root
  try {
    if (fs.existsSync(root)) realInputRoot = fs.realpathSync(root)
  } catch {}
  if (isRestrictedPath(realInputRoot)) {
    return { ok: false, error: 'restricted workspace path' }
  }

  let inputAuthorized = isAuthorizedWorkspace(db, root)
  if (!inputAuthorized) {
    // Allow symlink-verified paths strictly inside an authorized workspace
    // (such as a managed worktree `<main>/.aether/worktrees/<name>`).
    const candidateParents = []
    const sessionWs = o.sessionId != null ? getWorkspaceRoot(o.sessionId) : null
    if (sessionWs) candidateParents.push(sessionWs)
    const globalWs = getWorkspaceRoot()
    if (globalWs && globalWs !== sessionWs) candidateParents.push(globalWs)
    for (const parent of candidateParents) {
      if (isAuthorizedWorkspace(db, parent) && isInsideDir(parent, realInputRoot)) {
        inputAuthorized = true
        break
      }
    }
    if (!inputAuthorized) {
      const mainCandidate = extractManagedWorktreeMainCandidate(realInputRoot)
      if (
        mainCandidate &&
        !isRestrictedPath(mainCandidate) &&
        isAuthorizedWorkspace(db, mainCandidate) &&
        isInsideDir(path.join(mainCandidate, '.aether', 'worktrees'), realInputRoot)
      ) {
        inputAuthorized = true
      }
    }
  }
  if (!inputAuthorized) {
    return { ok: false, error: 'unauthorized workspace path' }
  }

  const gitRoot = gitAutoCommit.isGitRepo(realInputRoot)
  if (!gitRoot) {
    return { ok: false, notGitRepo: true, error: 'not a git repository' }
  }
  if (isRestrictedPath(gitRoot)) {
    return { ok: false, error: 'restricted workspace path' }
  }
  let realGitRoot = path.resolve(gitRoot)
  try { realGitRoot = fs.realpathSync(realGitRoot) } catch {}
  if (isRestrictedPath(realGitRoot)) {
    return { ok: false, error: 'restricted workspace path' }
  }

  // When session CWD is inside a linked git worktree (e.g. `.aether/worktrees/<name>`),
  // resolve back to the main worktree checkout so `isMain`, `managedBase`, and worktree
  // mutations operate on the canonical main repository instead of nesting worktrees.
  const mainRoot = resolveMainWorktreeRoot(realGitRoot)
  if (isRestrictedPath(mainRoot)) {
    return { ok: false, error: 'restricted workspace path' }
  }
  let realMainRoot = path.resolve(mainRoot)
  try { realMainRoot = fs.realpathSync(realMainRoot) } catch {}
  if (isRestrictedPath(realMainRoot)) {
    return { ok: false, error: 'restricted workspace path' }
  }

  if (normCanonical(realMainRoot) !== normCanonical(realGitRoot)) {
    const mainManagedBase = path.join(realMainRoot, '.aether', 'worktrees')
    const mainAuthorized =
      isAuthorizedWorkspace(db, realMainRoot) ||
      (isInsideDir(mainManagedBase, realGitRoot) && isRegisteredWorktreeOf(realMainRoot, realGitRoot))
    if (!mainAuthorized) {
      return { ok: false, error: 'unauthorized workspace path' }
    }
  }

  const repoCheck = worktreeManager.assertRepo(realMainRoot)
  if (!repoCheck.ok) {
    return { ok: false, notGitRepo: true, error: repoCheck.error || 'not a git repository' }
  }
  return { ok: true, gitRoot: realMainRoot }
}

function listWorktreesDetailed(gitRoot) {
  const res = runCommandSync('git', ['worktree', 'list', '--porcelain'], { cwd: gitRoot })
  if (res.exitCode !== 0) {
    return { ok: false, error: (res.stderr || 'git worktree list failed').trim() }
  }
  const entries = parsePorcelainWorktrees(res.stdout)
  let mainRoot = gitRoot
  if (entries.length > 0 && !entries[0].bare && entries[0].path && fs.existsSync(entries[0].path)) {
    if (normCanonical(entries[0].path) !== normCanonical(gitRoot)) {
      let resolvedFirst = path.resolve(entries[0].path)
      try { resolvedFirst = fs.realpathSync(resolvedFirst) } catch {}
      mainRoot = resolvedFirst
    }
  }
  const managedBase = path.join(mainRoot, '.aether', 'worktrees')
  const mainNorm = normCanonical(mainRoot)
  const worktrees = []

  for (const entry of entries) {
    const { lines, path: wtPath, bare } = entry
    const headLine = lines.find((l) => l.startsWith('HEAD '))
    const head = headLine ? headLine.slice('HEAD '.length).trim() : null
    const branchLine = lines.find((l) => l.startsWith('branch '))
    const branch = branchLine ? branchLine.slice('branch refs/heads/'.length).trim() : null
    const detached = lines.includes('detached') || !branchLine
    const isMain = normCanonical(wtPath) === mainNorm
    const isManaged = !isMain && isInsideDir(managedBase, wtPath)

    let dirty = false
    let changedFiles = 0
    if (!bare && fs.existsSync(wtPath)) {
      const st = runCommandSync('git', ['status', '--porcelain'], { cwd: wtPath })
      if (st.exitCode === 0) {
        const stLines = (st.stdout || '').split('\n').filter((l) => l.trim().length > 0)
        changedFiles = stLines.length
        dirty = changedFiles > 0
      }
    }

    worktrees.push({
      path: wtPath,
      name: path.basename(wtPath),
      head,
      branch,
      detached,
      bare,
      isMain,
      isManaged,
      dirty,
      changedFiles,
    })
  }
  return { ok: true, isGitRepo: true, root: mainRoot, worktrees }
}

function registerWorktreeHandlers(ipcMain, db) {
  ipcMain.handle('worktree:list', (_e, opts = {}) => {
    const resolved = resolveAuthorizedGitRoot(db, opts)
    if (!resolved.ok) {
      if (resolved.notGitRepo) return { ok: true, isGitRepo: false, worktrees: [] }
      return { ok: false, error: resolved.error, worktrees: [] }
    }
    return listWorktreesDetailed(resolved.gitRoot)
  })

  ipcMain.handle('worktree:create', (_e, opts = {}) => {
    const resolved = resolveAuthorizedGitRoot(db, opts)
    if (!resolved.ok) return { ok: false, error: resolved.error }
    const { gitRoot } = resolved
    const o = opts || {}

    // Direct delegation to worktreeManager when taskId is given without custom name/branch
    if (o.taskId != null && !o.name && !o.branch && !o.baseBranch) {
      const vTask = validateWorktreeName(String(o.taskId))
      if (!vTask.ok) return { ok: false, error: vTask.error }
      const res = worktreeManager.createWorktree({ root: gitRoot, taskId: vTask.value })
      if (!res.ok) return res
      return {
        ok: true,
        path: res.dir,
        dir: res.dir,
        name: `task-${vTask.value}`,
        branch: res.branch,
        reused: !!res.reused,
      }
    }

    let safeName
    if (o.name != null && String(o.name).trim() !== '') {
      const vName = validateWorktreeName(o.name)
      if (!vName.ok) return { ok: false, error: vName.error }
      safeName = vName.value
    } else if (o.taskId != null) {
      const vTask = validateWorktreeName(String(o.taskId))
      if (!vTask.ok) return { ok: false, error: vTask.error }
      safeName = `task-${vTask.value}`
    } else if (o.branch != null && String(o.branch).trim() !== '') {
      const vBranchForName = validateBranchName(o.branch)
      if (!vBranchForName.ok) return { ok: false, error: vBranchForName.error }
      const slug = vBranchForName.value.replace(/[^a-zA-Z0-9._-]/g, '-').replace(/^-+/, '').slice(0, 60)
      const vSlug = validateWorktreeName(slug || 'wt')
      if (!vSlug.ok) return { ok: false, error: vSlug.error }
      safeName = vSlug.value
    } else {
      return { ok: false, error: 'name, taskId, or branch is required' }
    }

    let targetBranch = o.branch != null && String(o.branch).trim() !== ''
      ? String(o.branch).trim()
      : `aether-wt-${safeName}`
    const vBranch = validateBranchName(targetBranch)
    if (!vBranch.ok) return { ok: false, error: vBranch.error }
    targetBranch = vBranch.value

    let baseRef = null
    if (o.baseBranch != null && String(o.baseBranch).trim() !== '') {
      const vBase = validateBranchName(o.baseBranch)
      if (!vBase.ok) return { ok: false, error: `invalid baseBranch: ${vBase.error}` }
      const verify = runCommandSync('git', ['rev-parse', '--verify', vBase.value], { cwd: gitRoot })
      if (verify.exitCode !== 0) {
        return { ok: false, error: `base branch not found: ${vBase.value}` }
      }
      baseRef = vBase.value
    }

    const managedBase = path.join(gitRoot, '.aether', 'worktrees')
    const targetDir = path.resolve(managedBase, safeName)
    if (!isInsideDir(managedBase, targetDir)) {
      return { ok: false, error: 'worktree path outside managed worktrees directory' }
    }

    // Reuse if already registered
    const listed = listWorktreesDetailed(gitRoot)
    if (listed.ok) {
      const existing = listed.worktrees.find((w) => normCanonical(w.path) === normCanonical(targetDir))
      if (existing) {
        return {
          ok: true,
          path: existing.path,
          dir: existing.path,
          name: safeName,
          branch: existing.branch || targetBranch,
          reused: true,
        }
      }
    }

    try {
      fs.mkdirSync(managedBase, { recursive: true })
      const realManagedBase = fs.realpathSync(managedBase)
      if (!isInsideDir(gitRoot, realManagedBase)) {
        return { ok: false, error: 'managed worktrees directory escapes repository' }
      }
    } catch (e) {
      return { ok: false, error: e?.message || 'failed to prepare worktrees directory' }
    }

    const args = ['worktree', 'add', '-B', targetBranch, targetDir]
    if (baseRef) args.push(baseRef)
    const addRes = runCommandSync('git', args, { cwd: gitRoot })
    if (addRes.exitCode !== 0) {
      return { ok: false, error: (addRes.stderr || 'git worktree add failed').trim() }
    }
    return {
      ok: true,
      path: targetDir,
      dir: targetDir,
      name: safeName,
      branch: targetBranch,
      reused: false,
    }
  })

  ipcMain.handle('worktree:merge', (_e, opts = {}) => {
    const resolved = resolveAuthorizedGitRoot(db, opts)
    if (!resolved.ok) return { ok: false, error: resolved.error }
    const { gitRoot } = resolved
    const o = opts || {}

    if (o.taskId != null && !o.branch && !o.name) {
      const vTask = validateWorktreeName(String(o.taskId))
      if (!vTask.ok) return { ok: false, error: vTask.error }
      const res = worktreeManager.mergeWorktree(gitRoot, vTask.value, {
        autoCommit: o.autoCommit !== false,
        mergeMessage: o.mergeMessage,
      })
      if (res.ok && o.removeAfter) {
        worktreeManager.removeWorktree(gitRoot, vTask.value, { pruneBranch: true })
      }
      return res
    }

    const listed = listWorktreesDetailed(gitRoot)
    let matchedWt = null
    let targetBranch = o.branch ? String(o.branch).trim() : null

    if (o.name) {
      const vName = validateWorktreeName(o.name)
      if (!vName.ok) return { ok: false, error: vName.error }
      const expectedDir = path.resolve(gitRoot, '.aether', 'worktrees', vName.value)
      if (listed.ok) {
        matchedWt = listed.worktrees.find((w) => normCanonical(w.path) === normCanonical(expectedDir))
      }
      if (!targetBranch && matchedWt?.branch) targetBranch = matchedWt.branch
    } else if (targetBranch && listed.ok) {
      matchedWt = listed.worktrees.find((w) => w.branch === targetBranch && !w.isMain)
    }

    if (!targetBranch) {
      return { ok: false, error: 'branch, name, or taskId is required to merge worktree' }
    }
    const vBranch = validateBranchName(targetBranch)
    if (!vBranch.ok) return { ok: false, error: vBranch.error }
    targetBranch = vBranch.value

    if (o.autoCommit !== false && matchedWt && matchedWt.dirty && fs.existsSync(matchedWt.path)) {
      const addRes = runCommandSync('git', ['add', '-A'], { cwd: matchedWt.path })
      if (addRes.exitCode !== 0) {
        return { ok: false, error: (addRes.stderr || 'failed to stage worktree changes').trim() }
      }
      const commitRes = runCommandSync('git', ['commit', '-q', '-m', String(o.mergeMessage || 'aether: worktree changes')], { cwd: matchedWt.path })
      if (commitRes.exitCode !== 0) {
        return { ok: false, error: (commitRes.stderr || 'failed to commit worktree changes').trim() }
      }
    }

    const mergeRes = runCommandSync('git', ['merge', '--no-edit', targetBranch], { cwd: gitRoot })
    if (mergeRes.exitCode === 0) {
      if (o.removeAfter && matchedWt && matchedWt.isManaged) {
        runCommandSync('git', ['worktree', 'remove', '--force', matchedWt.path], { cwd: gitRoot })
        runCommandSync('git', ['branch', '-D', targetBranch], { cwd: gitRoot })
        runCommandSync('git', ['worktree', 'prune'], { cwd: gitRoot })
      }
      return { ok: true, conflicts: [], message: o.mergeMessage || 'merged' }
    }

    const conflictText = `${mergeRes.stdout || ''}\n${mergeRes.stderr || ''}`
    const conflicts = (conflictText.match(/CONFLICT[^\n]*?:\s*(?:Merge conflict in\s+)?([^\n]+)/g) || [])
      .map((l) => l.replace(/^CONFLICT[^\n]*?:\s*(?:Merge conflict in\s+)?/, '').trim())
      .filter(Boolean)
    runCommandSync('git', ['merge', '--abort'], { cwd: gitRoot })
    return {
      ok: false,
      conflicts,
      error: (mergeRes.stderr || `merge ${targetBranch} failed`).trim(),
    }
  })

  ipcMain.handle('worktree:remove', (_e, opts = {}) => {
    const resolved = resolveAuthorizedGitRoot(db, opts)
    if (!resolved.ok) return { ok: false, error: resolved.error }
    const { gitRoot } = resolved
    const o = opts || {}

    if (o.taskId != null && !o.name && !o.worktreePath && !o.branch) {
      const vTask = validateWorktreeName(String(o.taskId))
      if (!vTask.ok) return { ok: false, error: vTask.error }
      return worktreeManager.removeWorktree(gitRoot, vTask.value, { pruneBranch: !!o.pruneBranch })
    }

    const listed = listWorktreesDetailed(gitRoot)
    if (!listed.ok) return { ok: false, error: listed.error }

    const managedBase = path.join(gitRoot, '.aether', 'worktrees')
    let target = null

    if (o.name != null && String(o.name).trim() !== '') {
      const vName = validateWorktreeName(o.name)
      if (!vName.ok) return { ok: false, error: vName.error }
      const expectedDir = path.resolve(managedBase, vName.value)
      target = listed.worktrees.find((w) => normCanonical(w.path) === normCanonical(expectedDir))
      if (!target) return { ok: false, error: `worktree not found: ${vName.value}` }
    } else if (o.worktreePath != null && String(o.worktreePath).trim() !== '') {
      if (hasUnsafeWindowsPrefix(o.worktreePath)) return { ok: false, error: 'unsafe path' }
      const targetNorm = normCanonical(o.worktreePath)
      target = listed.worktrees.find((w) => normCanonical(w.path) === targetNorm)
      if (!target) return { ok: false, error: 'worktree not found' }
    } else if (o.branch != null && String(o.branch).trim() !== '') {
      const vBranch = validateBranchName(o.branch)
      if (!vBranch.ok) return { ok: false, error: vBranch.error }
      target = listed.worktrees.find((w) => w.branch === vBranch.value && !w.isMain)
      if (!target) return { ok: false, error: `worktree not found for branch: ${vBranch.value}` }
    } else {
      return { ok: false, error: 'taskId, name, worktreePath, or branch is required' }
    }

    if (target.isMain || normCanonical(target.path) === normCanonical(gitRoot)) {
      return { ok: false, error: 'refusing to remove main repository worktree' }
    }
    if (!target.isManaged || !isInsideDir(managedBase, target.path)) {
      return { ok: false, error: 'refusing to remove worktree outside managed .aether/worktrees directory' }
    }

    const rmArgs = o.force === false
      ? ['worktree', 'remove', target.path]
      : ['worktree', 'remove', '--force', target.path]
    const rmRes = runCommandSync('git', rmArgs, { cwd: gitRoot })
    if (rmRes.exitCode !== 0 && fs.existsSync(target.path)) {
      if (o.force === false) {
        return { ok: false, error: (rmRes.stderr || 'worktree remove failed').trim() }
      }
      try {
        fs.rmSync(target.path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
      } catch (e) {
        return { ok: false, error: rmRes.stderr || e.message }
      }
    }

    if (o.pruneBranch && target.branch) {
      const vBranch = validateBranchName(target.branch)
      if (vBranch.ok) {
        const curBranchRes = runCommandSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: gitRoot })
        const curBranch = (curBranchRes.stdout || '').trim()
        if (curBranch !== vBranch.value) {
          runCommandSync('git', ['branch', '-D', vBranch.value], { cwd: gitRoot })
        }
      }
    }
    runCommandSync('git', ['worktree', 'prune'], { cwd: gitRoot })
    return { ok: true, path: target.path, branch: target.branch || null }
  })
}

module.exports = {
  registerWorktreeHandlers,
  validateWorktreeName,
  validateBranchName,
  listWorktreesDetailed,
}
