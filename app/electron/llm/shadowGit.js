// ─────────────────────────────────────────────────────────────────────────────
// shadowGit.js — Isolated Shadow Git Repository for Sub-20ms Checkpoints
//
// Creates an isolated bare git repository in %APPDATA%/aetherai/shadow_repos/<sessionId>.git
// to record snapshots of the workspace before/after tool executions.
//
// Key architectural guarantees:
//   1. ZERO pollution of user's workspace (user's .git is completely untouched).
//   2. Works on any workspace, even if the user project is NOT a git repo.
//   3. High speed: leverages Git object database for fast tree snapshot & diff.
//   4. Rollback via `git checkout <commitHash> -- <paths>` in milliseconds.
// ─────────────────────────────────────────────────────────────────────────────

const fs = require('fs')
const path = require('path')
const os = require('os')
const { execFileSync } = require('child_process')
const log = require('../logger')

let gitAvailable = null
const _ensuredRepos = new Set()

function isAvailable() {
  if (gitAvailable !== null) return gitAvailable
  try {
    execFileSync('git', ['--version'], { stdio: ['ignore', 'ignore', 'ignore'], timeout: 3000, windowsHide: true })
    gitAvailable = true
  } catch {
    gitAvailable = false
  }
  return gitAvailable
}

function getShadowReposRoot() {
  let base = null
  try {
    const { app } = require('electron')
    if (app && typeof app.getPath === 'function') {
      base = app.getPath('userData')
    }
  } catch {}
  if (!base) {
    base = process.env.APPDATA ? path.join(process.env.APPDATA, 'aetherai') : path.join(os.homedir(), '.aetherai')
  }
  return path.join(base, 'shadow_repos')
}

function getShadowRepoDir(sessionId, workspaceRoot) {
  if (workspaceRoot) {
    const crypto = require('crypto')
    const wsHash = crypto.createHash('sha256').update(path.resolve(workspaceRoot).toLowerCase()).digest('hex').slice(0, 8)
    return path.join(getShadowReposRoot(), `${sessionId}_${wsHash}.git`)
  }
  return path.join(getShadowReposRoot(), `${sessionId}.git`)
}

function ensureShadowRepo(sessionId, workspaceRoot) {
  if (!isAvailable() || !workspaceRoot || !fs.existsSync(workspaceRoot)) {
    return { ok: false, error: 'Git not available or invalid workspace' }
  }

  const repoDir = getShadowRepoDir(sessionId, workspaceRoot)
  if (_ensuredRepos.has(repoDir)) {
    return { ok: true, repoDir }
  }
  try {
    const headFile = path.join(repoDir, 'HEAD')
    if (fs.existsSync(headFile)) {
      _ensuredRepos.add(repoDir)
      return { ok: true, repoDir }
    }

    fs.mkdirSync(repoDir, { recursive: true })
    execFileSync('git', ['init', '--bare'], {
      cwd: repoDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
      windowsHide: true,
    })

    // Configure local committer identity directly in bare config instead of 3 git spawns
    try {
      const cfgPath = path.join(repoDir, 'config')
      const existingCfg = fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, 'utf-8') : ''
      if (!existingCfg.includes('Aether Shadow')) {
        fs.appendFileSync(cfgPath, '\n[user]\n\tname = Aether Shadow\n\temail = aether@local\n[core]\n\tautocrlf = false\n', 'utf-8')
      }
    } catch {
      execFileSync('git', ['--git-dir=' + repoDir, 'config', 'user.name', 'Aether Shadow'], { windowsHide: true })
      execFileSync('git', ['--git-dir=' + repoDir, 'config', 'user.email', 'aether@local'], { windowsHide: true })
      execFileSync('git', ['--git-dir=' + repoDir, 'config', 'core.autocrlf', 'false'], { windowsHide: true })
    }

    // Create an initial empty baseline commit
    execFileSync(
      'git',
      [
        '--git-dir=' + repoDir,
        '--work-tree=' + workspaceRoot,
        'commit',
        '--allow-empty',
        '-m',
        'shadow_init',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000, windowsHide: true }
    )

    _ensuredRepos.add(repoDir)
    return { ok: true, repoDir }
  } catch (err) {
    log.warn?.('[shadowGit] ensureShadowRepo failed:', err.message)
    return { ok: false, error: err.message }
  }
}

/**
 * Capture a fast git snapshot of the workspace in the shadow repo.
 * @param {number|string} sessionId
 * @param {string} workspaceRoot
 * @param {object} [opts]
 * @param {string[]} [opts.affectedPaths] - Specific files modified
 * @param {string} [opts.message] - Commit message
 * @param {string} [opts.repoWorkspaceRoot] - Workspace root used to key the persistent bare repo (defaults to workspaceRoot)
 * @returns {{ ok: boolean, commitHash?: string, repoDir?: string, durationMs?: number, error?: string }}
 */
function commitCheckpoint(sessionId, workspaceRoot, opts = {}) {
  const t0 = Date.now()
  const repoKeyRoot = opts.repoWorkspaceRoot || workspaceRoot
  const initRes = ensureShadowRepo(sessionId, repoKeyRoot)
  if (!initRes.ok) return initRes

  const repoDir = initRes.repoDir
  const msg = opts.message || `checkpoint_${Date.now()}`

  try {
    const addArgs = ['--git-dir=' + repoDir, '--work-tree=' + workspaceRoot, 'add', '-A']
    if (Array.isArray(opts.affectedPaths) && opts.affectedPaths.length > 0) {
      const existingRels = []
      const missingRels = []
      for (const p of opts.affectedPaths) {
        try {
          const abs = path.resolve(p)
          const rel = path.relative(workspaceRoot, abs).replace(/\\/g, '/')
          if (!rel || rel.startsWith('..')) continue
          if (fs.existsSync(abs)) existingRels.push(rel)
          else missingRels.push(rel)
        } catch {}
      }
      if (missingRels.length > 0) {
        try {
          const trackedOut = execFileSync(
            'git',
            ['--git-dir=' + repoDir, 'ls-files', '--', ...missingRels],
            { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000, windowsHide: true }
          )
          for (const line of String(trackedOut || '').split(/\r?\n/)) {
            const trimmed = line.trim()
            if (trimmed) existingRels.push(trimmed)
          }
        } catch {}
      }
      const relPaths = existingRels

      if (relPaths.length > 0) {
        addArgs.push('--', ...relPaths)
        execFileSync('git', addArgs, {
          cwd: workspaceRoot,
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 5000,
          windowsHide: true,
        })
      }
    }

    execFileSync(
      'git',
      [
        '--git-dir=' + repoDir,
        '--work-tree=' + workspaceRoot,
        'commit',
        '--allow-empty',
        '-m',
        msg,
      ],
      {
        cwd: workspaceRoot,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 5000,
        windowsHide: true,
      }
    )

    const commitHash = execFileSync('git', ['--git-dir=' + repoDir, 'rev-parse', 'HEAD'], {
      encoding: 'utf-8',
      windowsHide: true,
      timeout: 3000,
    }).trim()

    return {
      ok: true,
      commitHash,
      repoDir,
      durationMs: Date.now() - t0,
    }
  } catch (err) {
    log.warn?.('[shadowGit] commitCheckpoint failed:', err.message)
    return { ok: false, error: err.message, durationMs: Date.now() - t0 }
  }
}

/**
 * Rollback the workspace to a specific shadow git commit.
 * @param {number|string} sessionId
 * @param {string} workspaceRoot
 * @param {string} commitHash
 * @param {string[]} [paths] - Specific paths to restore, or null for all
 * @returns {{ ok: boolean, restored?: string[], error?: string }}
 */
function rollbackCheckpoint(sessionId, workspaceRoot, commitHash, paths = null) {
  if (!commitHash || !workspaceRoot) return { ok: false, error: 'Missing commitHash or workspaceRoot' }
  const repoDir = getShadowRepoDir(sessionId, workspaceRoot)
  if (!fs.existsSync(repoDir)) return { ok: false, error: 'Shadow repo does not exist' }

  try {
    const checkoutArgs = ['--git-dir=' + repoDir, '--work-tree=' + workspaceRoot, 'checkout', commitHash, '--']
    if (Array.isArray(paths) && paths.length > 0) {
      const relPaths = paths
        .map((p) => {
          try {
            return path.relative(workspaceRoot, path.resolve(p)).replace(/\\/g, '/')
          } catch {
            return null
          }
        })
        .filter((p) => p && !p.startsWith('..'))

      if (relPaths.length > 0) {
        checkoutArgs.push(...relPaths)
      } else {
        checkoutArgs.push('.')
      }
    } else {
      checkoutArgs.push('.')
    }

    execFileSync('git', checkoutArgs, {
      cwd: workspaceRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
      windowsHide: true,
    })

    return { ok: true, restored: paths || ['*'] }
  } catch (err) {
    log.warn?.('[shadowGit] rollbackCheckpoint failed:', err.message)
    return { ok: false, error: err.message }
  }
}

/**
 * Get diff between two shadow git commits or against HEAD.
 * @param {number|string} sessionId
 * @param {string} workspaceRoot
 * @param {string} commitHashA
 * @param {string} [commitHashB='HEAD']
 * @returns {string} Diff output
 */
function getDiff(sessionId, workspaceRoot, commitHashA, commitHashB = 'HEAD') {
  const repoDir = getShadowRepoDir(sessionId, workspaceRoot)
  if (!fs.existsSync(repoDir)) return ''
  try {
    return execFileSync(
      'git',
      ['--git-dir=' + repoDir, '--work-tree=' + workspaceRoot, 'diff', commitHashA, commitHashB],
      {
        cwd: workspaceRoot,
        encoding: 'utf-8',
        maxBuffer: 10 * 1024 * 1024,
        timeout: 5000,
        windowsHide: true,
      }
    )
  } catch {
    return ''
  }
}

/**
 * Clean up shadow repo on session deletion.
 * @param {number|string} sessionId
 */
function deleteShadowRepo(sessionId) {
  // sessionId is interpolated into a path that gets rmSync'd recursively, so it
  // arrives from an IPC argument: accept a positive integer and re-assert that
  // the resolved dir is still a direct child of shadow_repos (CWE-22 guard).
  const id = Number(sessionId)
  if (!Number.isInteger(id) || id <= 0) return false
  try {
    const root = path.resolve(getShadowReposRoot())
    if (!fs.existsSync(root)) return true
    const entries = fs.readdirSync(root)
    for (const name of entries) {
      if (name === `${id}.git` || name.startsWith(`${id}_`)) {
        const dir = path.resolve(root, name)
        _ensuredRepos.delete(dir)
        if (path.dirname(dir) === root && fs.existsSync(dir)) {
          fs.rmSync(dir, { recursive: true, force: true })
        }
      }
    }
    return true
  } catch {
    return false
  }
}

function _sanitizeRefSegment(raw) {
  const cleaned = String(raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^_+|_+$/g, '').slice(0, 64)
  return cleaned || 'default'
}

/**
 * Archive a candidate commit inside the isolated shadow bare repository under
 * `refs/aether/arena/<runId>/<candidateId>` (zero pollution of user's `.git`).
 */
function archiveCandidateRef(sessionId, workspaceRoot, runId, candidateId, commitHash) {
  const hash = typeof commitHash === 'string' ? commitHash.trim() : ''
  if (!isAvailable() || !/^[0-9a-f]{7,64}$/i.test(hash)) {
    return { ok: false, ref: null, error: 'invalid_args_or_git_unavailable' }
  }
  const initRes = ensureShadowRepo(sessionId, workspaceRoot)
  if (!initRes || !initRes.ok || !initRes.repoDir) {
    return { ok: false, ref: null, error: 'shadow_repo_unavailable' }
  }
  const repoDir = initRes.repoDir
  const safeRun = _sanitizeRefSegment(runId)
  const safeCand = _sanitizeRefSegment(candidateId)
  const ref = `refs/aether/arena/${safeRun}/${safeCand}`
  try {
    execFileSync('git', [`--git-dir=${repoDir}`, 'update-ref', ref, hash], {
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
      windowsHide: true,
    })
    return { ok: true, ref, commitHash: hash }
  } catch (e) {
    return { ok: false, ref, error: String(e?.message || e) }
  }
}

/**
 * List archived candidate refs for a given run inside the isolated shadow bare repository.
 */
function listCandidateRefs(sessionId, workspaceRoot, runId) {
  if (!isAvailable()) return []
  const repoDir = getShadowRepoDir(sessionId, workspaceRoot)
  if (!repoDir || !fs.existsSync(repoDir)) return []
  const prefix = runId ? `refs/aether/arena/${_sanitizeRefSegment(runId)}/` : 'refs/aether/arena/'
  try {
    const out = execFileSync(
      'git',
      [`--git-dir=${repoDir}`, 'for-each-ref', '--format=%(refname) %(objectname)', prefix],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000, windowsHide: true }
    )
    return out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const [ref, commitHash] = line.split(/\s+/)
        return { ref, commitHash }
      })
  } catch {
    return []
  }
}

/**
 * Commit and archive a candidate snapshot inside the persistent bare repo keyed
 * by `(sessionId, repoWorkspaceRoot)` using an isolated temporary GIT_INDEX_FILE
 * + `commit-tree`. Never mutates the repo's default index or HEAD, so sibling
 * candidates and later workspace checkpoints cannot inherit unadopted files.
 */
function archiveCandidateSnapshot(sessionId, repoWorkspaceRoot, runId, candidateId, tempWorkTree, relPaths = []) {
  if (!isAvailable()) return { ok: false, ref: null, error: 'git_unavailable' }
  const cleanRels = (Array.isArray(relPaths) ? relPaths : [])
    .map((p) => String(p || '').replace(/\\/g, '/').replace(/^\.\//, ''))
    .filter((p) => p && !p.startsWith('..') && !path.isAbsolute(p))
  let realWorkTree = ''
  try { realWorkTree = fs.realpathSync(tempWorkTree) } catch { return { ok: false, ref: null, error: 'worktree_unavailable' } }
  const existingRels = cleanRels.filter((p) => {
    try {
      const abs = path.resolve(realWorkTree, p)
      const relLex = path.relative(realWorkTree, abs)
      if (!relLex || relLex.startsWith('..') || path.isAbsolute(relLex)) return false
      if (!fs.existsSync(abs)) return false
      const lstat = fs.lstatSync(abs)
      if (lstat.isSymbolicLink() || !lstat.isFile()) return false
      const realAbs = fs.realpathSync(abs)
      const relReal = path.relative(realWorkTree, realAbs)
      return Boolean(relReal && !relReal.startsWith('..') && !path.isAbsolute(relReal))
    } catch { return false }
  })
  if (existingRels.length === 0) return { ok: false, ref: null, error: 'no_files' }
  const initRes = ensureShadowRepo(sessionId, repoWorkspaceRoot)
  if (!initRes || !initRes.ok || !initRes.repoDir) {
    return { ok: false, ref: null, error: 'shadow_repo_unavailable' }
  }
  const repoDir = initRes.repoDir
  const safeRun = _sanitizeRefSegment(runId)
  const safeCand = _sanitizeRefSegment(candidateId)
  const ref = `refs/aether/arena/${safeRun}/${safeCand}`
  const tmpIndex = path.join(os.tmpdir(), `aether-idx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  const gitEnv = { ...process.env, GIT_INDEX_FILE: tmpIndex }
  try {
    execFileSync('git', [`--git-dir=${repoDir}`, 'read-tree', '--empty'], {
      env: gitEnv, stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000, windowsHide: true,
    })
    execFileSync('git', [`--git-dir=${repoDir}`, `--work-tree=${tempWorkTree}`, 'add', '-A', '--', ...existingRels], {
      cwd: tempWorkTree, env: gitEnv, stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000, windowsHide: true,
    })
    const treeHash = execFileSync('git', [`--git-dir=${repoDir}`, 'write-tree'], {
      env: gitEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000, windowsHide: true,
    }).trim()
    const commitHash = execFileSync('git', [`--git-dir=${repoDir}`, 'commit-tree', treeHash, '-m', `${safeRun}_${safeCand}`], {
      env: gitEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000, windowsHide: true,
    }).trim()
    execFileSync('git', [`--git-dir=${repoDir}`, 'update-ref', ref, commitHash], {
      stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000, windowsHide: true,
    })
    return { ok: true, ref, commitHash }
  } catch (e) {
    return { ok: false, ref, error: String(e?.message || e) }
  } finally {
    try { fs.rmSync(tmpIndex, { force: true }) } catch {}
  }
}

module.exports = {
  isAvailable,
  getShadowRepoDir,
  ensureShadowRepo,
  commitCheckpoint,
  rollbackCheckpoint,
  getDiff,
  deleteShadowRepo,
  archiveCandidateRef,
  archiveCandidateSnapshot,
  listCandidateRefs,
}
