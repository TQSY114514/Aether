// ───────────────────────────────────────────────────────────────────────────
// Git Auto-Commit module — independent of verification flow.
// Automatically commit after each file change (write_file/edit_file/apply_patch).
// Supports configurable auto-commit. /undo lives in ipc/git.handler.js and is
// checkpoint-driven (see llm/checkpoints.js) — no `git reset --hard` anymore.
//
// SECURITY (audit P1-H8): files that are gitignored or whose names look like
// secrets/credentials are never staged by auto-commit. Committing a key file
// is a one-way leak (history rewrite required to fix), so we skip and warn.
// ───────────────────────────────────────────────────────────────────────────

const { runCommandSync } = require('../tools/exec')
const { nearestGitRoot } = require('./checkpoints')
const log = require('../logger')
const path = require('path')
const fs = require('fs')

// Configuration setting key stored in DB
const SETTING_KEY = 'agent_auto_commit_after_file_change'
const DEFAULT_ENABLED = true

/**
 * Check if a path is inside a git repository.
 * @param {string} filePath - Absolute path to file
 * @returns {string|null} Git root directory or null if not a repo
 */
function isGitRepo(filePath) {
  if (!filePath) return null
  return nearestGitRoot(filePath)
}

/**
 * Secret-like filename check (case-insensitive). Matches .env*, *.pem, *.key,
 * id_rsa*, id_ed25519*, *credential*, *secret*.
 * @param {string} filePath - Any path; only the basename is inspected
 * @returns {boolean}
 */
function isSecretLike(filePath) {
  const base = path.basename(String(filePath || '')).toLowerCase()
  if (!base) return false
  if (base.startsWith('.env')) return true
  if (base.endsWith('.pem') || base.endsWith('.key')) return true
  if (base.startsWith('id_rsa') || base.startsWith('id_ed25519')) return true
  if (base.includes('credential') || base.includes('secret')) return true
  return false
}

/**
 * Check whether a file is ignored by the repo's .gitignore rules via
 * `git check-ignore` (exit 0 = ignored). Errors are treated as "not ignored"
 * so a transient git failure can't silently disable auto-commit entirely —
 * the secret-pattern gate above still applies.
 * @param {string} filePath - Absolute path to file
 * @param {string} gitRoot - Repo root (cwd for the git call)
 * @returns {boolean}
 */
function isGitIgnored(filePath, gitRoot) {
  try {
    const r = runCommandSync('git', ['check-ignore', '--quiet', '--', String(filePath)], { cwd: gitRoot || path.dirname(String(filePath)) })
    return r.exitCode === 0
  } catch {
    return false
  }
}

/**
 * Why this file must not be auto-committed, or null if it may be staged.
 * @param {string} filePath
 * @param {string} gitRoot
 * @returns {string|null} skip reason
 */
function skipReason(filePath, gitRoot) {
  if (isSecretLike(filePath)) return 'secret-like filename'
  if (isGitIgnored(filePath, gitRoot)) return 'ignored by .gitignore'
  return null
}

function warnSkipped(filePath, gitRoot, reason) {
  const rel = gitRoot ? path.relative(gitRoot, String(filePath)) : String(filePath)
  log.warn(`[gitAutoCommit] skip ${rel || filePath}: ${reason} — file NOT staged/committed`)
}

/**
 * Generate commit message based on operation type and file path.
 * @param {'write'|'edit'|'apply'} operation - Operation type
 * @param {string} filePath - File path relative to git root
 * @returns {string} Conventional commit message
 */
function generateCommitMessage(operation, filePath) {
  const relPath = filePath
  const type = operation === 'write' ? 'feat' : operation === 'edit' ? 'fix' : 'chore'
  return `${type}: update ${relPath}`
}

/**
 * Stage and commit a single file.
 * Commits the staged index state without a working-tree override, preserving partially staged hunks.
 * @param {string} filePath - Absolute path to file
 * @param {'write'|'edit'|'apply'} operation - Operation type
 * @returns {{success: boolean, message: string, commitMessage: string|null}} Result
 */
function gitCommit(filePath, operation = 'edit') {
  const gitRoot = isGitRepo(filePath)
  if (!gitRoot) {
    return { success: false, message: 'not a git repository', commitMessage: null }
  }

  // SECURITY (P1-H8): never stage secret-like or gitignored files.
  const reason = skipReason(filePath, gitRoot)
  if (reason) {
    warnSkipped(filePath, gitRoot, reason)
    return { success: false, message: `skipped: ${reason}`, commitMessage: null, skipped: true, skipReason: reason }
  }

  const relPath = path.relative(gitRoot, filePath)
  const commitMessage = generateCommitMessage(operation, relPath)

  // Stage the file
  const addResult = runCommandSync('git', ['add', filePath], { cwd: gitRoot })
  if (addResult.exitCode !== 0) {
    return {
      success: false,
      message: `git add failed: ${addResult.stderr || `exit ${addResult.exitCode}`}`,
      commitMessage: null,
    }
  }

  // Check if there's anything to commit
  const statusResult = runCommandSync('git', ['status', '--porcelain'], { cwd: gitRoot })
  if (statusResult.exitCode === 0 && !statusResult.stdout.trim()) {
    return { success: false, message: 'nothing to commit', commitMessage: null }
  }

  // Commit index state directly without working-tree override
  const commitResult = runCommandSync('git', ['commit', '-m', commitMessage], { cwd: gitRoot })
  if (commitResult.exitCode !== 0) {
    return {
      success: false,
      message: `git commit failed: ${commitResult.stderr || `exit ${commitResult.exitCode}`}`,
      commitMessage: null,
    }
  }

  return { success: true, message: 'committed', commitMessage }
}

/**
 * Stage and commit multiple files at once (for checkpoint).
 * @param {string[]} filePaths - Array of absolute file paths
 * @param {string} cwd - Working directory (usually git root)
 * @param {string} message - Custom commit message (optional)
 * @returns {{success: boolean, message: string, skipped?: Array, nothingToCommit?: boolean}} Result
 */
function gitCommitMultiple(filePaths, cwd, message = 'checkpoint: agent changes') {
  // Find git root from first file if cwd not a repo
  let gitRoot = cwd && isGitRepo(cwd) ? cwd : null
  if (!gitRoot && filePaths.length > 0) {
    gitRoot = isGitRepo(filePaths[0])
  }
  if (!gitRoot) {
    return { success: false, message: 'not a git repository' }
  }

  // SECURITY (P1-H8): filter out gitignored / secret-like files before staging.
  // If every candidate is skipped there is nothing to commit — return without
  // creating an empty commit.
  const toAdd = []
  const skipped = []
  for (const filePath of filePaths || []) {
    const reason = skipReason(filePath, gitRoot)
    if (reason) {
      skipped.push({ file: filePath, reason })
      warnSkipped(filePath, gitRoot, reason)
    } else {
      toAdd.push(filePath)
    }
  }
  if ((filePaths || []).length > 0 && toAdd.length === 0) {
    return {
      success: false,
      message: `nothing to commit (${skipped.length} file(s) skipped: secret-like or gitignored)`,
      nothingToCommit: true,
      skipped,
    }
  }

  // Add remaining files
  for (const filePath of toAdd) {
    const addResult = runCommandSync('git', ['add', filePath], { cwd: gitRoot })
    if (addResult.exitCode !== 0) {
      // Continue anyway - best effort
    }
  }

  // Check if anything staged
  const statusResult = runCommandSync('git', ['diff', '--cached', '--name-only'], { cwd: gitRoot })
  if (statusResult.exitCode === 0 && !statusResult.stdout.trim()) {
    return { success: false, message: 'nothing to commit', nothingToCommit: true, skipped }
  }

  // Commit index state directly without working-tree override
  const commitResult = runCommandSync('git', ['commit', '-m', message], { cwd: gitRoot })
  if (commitResult.exitCode !== 0) {
    return {
      success: false,
      message: `git commit failed: ${commitResult.stderr || `exit ${commitResult.exitCode}`}`,
      skipped,
    }
  }

  return { success: true, message: `committed: ${message}`, skipped }
}


/**
 * Get the auto-commit enabled setting from database.
 * @param {any} db - Database handle
 * @returns {boolean} Whether auto-commit is enabled
 */
function getAutoCommitEnabled(db) {
  if (!db || typeof db.getSetting !== 'function') {
    return DEFAULT_ENABLED
  }
  const value = db.getSetting(SETTING_KEY)
  // null/undefined → default true, '0' → false, anything else → true
  if (value == null) return DEFAULT_ENABLED
  return String(value) !== '0'
}

/**
 * Set auto-commit enabled setting.
 * @param {any} db - Database handle
 * @param {boolean} enabled - Whether to enable
 */
function setAutoCommitEnabled(db, enabled) {
  if (!db || typeof db.setSetting !== 'function') return
  db.setSetting(SETTING_KEY, enabled ? '1' : '0')
}

/**
 * Craft a conventional commit message based on uncommitted changes in gitRoot.
 * Inspired by Aider's smart commit message crafting.
 * @param {string} gitRoot
 * @returns {{ success: boolean, suggestedMessage?: string, files?: string[], error?: string }}
 */
function craftCommitMessage(gitRoot) {
  if (!gitRoot || !isGitRepo(gitRoot)) {
    return { success: false, error: 'not a git repository' }
  }
  const statusRes = runCommandSync('git', ['status', '--porcelain'], { cwd: gitRoot })
  if (statusRes.exitCode !== 0) {
    return { success: false, error: statusRes.stderr || 'git status failed' }
  }
  const rawStatus = (statusRes.stdout || '').trim()
  if (!rawStatus) {
    return { success: false, error: 'nothing to commit (working tree clean)' }
  }

  const lines = rawStatus.split('\n').filter(Boolean)
  const files = []
  for (const line of lines) {
    const m = line.match(/^.{1,2}\s+(.+)$/)
    if (m) {
      const p = m[1].includes('->') ? m[1].split('->')[1].trim() : m[1].trim()
      files.push(p)
    }
  }

  let type = 'feat'
  let scope = ''

  const allTest = files.length > 0 && files.every(f => /test|\.spec\./i.test(f))
  const allDocs = files.length > 0 && files.every(f => /\.md$/i.test(f) || f.startsWith('docs/'))
  const allConfig = files.length > 0 && files.every(f => /(package\.json|tsconfig|\.config\.|pnpm|yarn)/i.test(f))

  if (allTest) {
    type = 'test'
  } else if (allDocs) {
    type = 'docs'
  } else if (allConfig) {
    type = 'chore'
  } else {
    const diffRes = runCommandSync('git', ['diff', 'HEAD', '--unified=1'], { cwd: gitRoot })
    const diffText = (diffRes.stdout || '').slice(0, 3000).toLowerCase()
    if (diffText.includes('fix') || diffText.includes('bug') || diffText.includes('error')) {
      type = 'fix'
    } else {
      type = 'feat'
    }
  }

  if (files.length > 0) {
    const f0 = files[0].replace(/\\/g, '/')
    if (f0.includes('components/chat') || f0.includes('chat.')) scope = 'chat'
    else if (f0.includes('ipc/')) scope = 'ipc'
    else if (f0.includes('llm/')) scope = 'llm'
    else if (f0.includes('tools/')) scope = 'tools'
    else if (f0.includes('store/')) scope = 'store'
    else if (f0.includes('utils/')) scope = 'utils'
    else if (f0.includes('tui/')) scope = 'tui'
  }

  let summary = ''
  if (files.length === 1) {
    const base = path.basename(files[0], path.extname(files[0]))
    summary = `update ${base}`
  } else if (files.length <= 3) {
    const bases = files.map(f => path.basename(f, path.extname(f))).join(', ')
    summary = `update ${bases}`
  } else {
    summary = `update ${files.length} files`
  }

  const prefix = scope ? `${type}(${scope}): ` : `${type}: `
  const suggestedMessage = `${prefix}${summary}`

  return {
    success: true,
    suggestedMessage,
    files,
  }
}

/**
 * Commit changes to git working tree.
 * @param {string} gitRoot
 * @param {{ message: string, files?: string[] }} options
 */
function commitWorkingTree(gitRoot, { message, files }) {
  if (!gitRoot || !isGitRepo(gitRoot)) {
    return { success: false, error: 'not a git repository' }
  }
  const msg = String(message || '').trim()
  if (!msg) {
    return { success: false, error: 'commit message is required' }
  }

  let targetFiles = files
  if (!targetFiles || targetFiles.length === 0) {
    const statusRes = runCommandSync('git', ['status', '--porcelain', '-uall'], { cwd: gitRoot })
    const candidateFiles = (statusRes.stdout || '').split('\n').filter(Boolean).map(line => {
      const m = line.match(/^.{1,2}\s+(.+)$/)
      return m ? (m[1].includes('->') ? m[1].split('->')[1].trim() : m[1].trim()) : null
    }).filter(Boolean)
    const dangerous = candidateFiles.filter(f => isSecretLike(f))
    if (dangerous.length > 0) {
      log.warn(`[gitAutoCommit] skipped committing secret-like file(s): ${dangerous.join(', ')}`)
    }
    targetFiles = candidateFiles.filter(f => !isSecretLike(f))
    if (targetFiles.length === 0) {
      return { success: false, error: 'nothing safe to commit (all modified files are secret-like or clean)' }
    }
  }

  // Isolate index: preserve any pre-existing unrelated staged files (Qodo finding 1)
  const stagedRes = runCommandSync('git', ['diff', '--cached', '--name-only'], { cwd: gitRoot })
  const currentlyStaged = (stagedRes.stdout || '').split('\n').map(s => s.trim().replace(/^[A-Z?!\s]+\s+/, '')).filter(Boolean)
  const normalizedTarget = (targetFiles || []).map(f => path.relative(gitRoot, f).replace(/\\/g, '/'))
  const targetSet = new Set([...targetFiles, ...normalizedTarget])
  const unrelatedStaged = currentlyStaged.filter(f => !targetSet.has(f) && !targetSet.has(path.resolve(gitRoot, f)))

  if (unrelatedStaged.length > 0) {
    runCommandSync('git', ['reset', '--', ...unrelatedStaged], { cwd: gitRoot })
  }

  const res = gitCommitMultiple(targetFiles, gitRoot, msg)

  if (unrelatedStaged.length > 0) {
    runCommandSync('git', ['add', ...unrelatedStaged], { cwd: gitRoot })
  }

  if (!res.success) {
    return { success: false, error: res.message || 'git commit failed' }
  }

  const hashRes = runCommandSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: gitRoot })
  const commitHash = (hashRes.stdout || '').trim() || null

  return {
    success: true,
    commitHash,
    message: msg,
  }
}

/**
 * Extract diff and structured prompt for workspace code review (Aider / Claude Code / Codex).
 * @param {string} gitRoot
 * @param {object} [options]
 * @param {string} [options.targetRef] Optional commit/branch or 'HEAD'
 * @param {number} [options.maxDiffLines=500] Maximum diff lines before truncation
 * @param {string} [options.focus] Optional user focus (e.g. 'security', 'performance')
 * @returns {object}
 */
function getDiffForReview(gitRoot, { targetRef, maxDiffLines = 500, focus } = {}) {
  const actualRepoRoot = isGitRepo(gitRoot)
  if (!gitRoot || !actualRepoRoot) {
    return { success: false, error: 'not a git repository' }
  }
  const root = actualRepoRoot

  // Branch and commit info
  let branch = 'unknown'
  let commitHash = 'unknown'
  let hasHead = false
  try {
    const headCheck = runCommandSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: root })
    hasHead = headCheck.exitCode === 0
    if (hasHead) {
      const b = runCommandSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root })
      branch = (b.stdout || '').trim() || 'HEAD'
      const h = runCommandSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root })
      commitHash = (h.stdout || '').trim() || 'HEAD'
    } else {
      branch = 'main'
      commitHash = '(no commits yet)'
    }
  } catch {}

  // Check working tree status
  const statusRes = runCommandSync('git', ['status', '--porcelain'], { cwd: root })
  const rawStatus = (statusRes.stdout || '').trim()
  const isClean = !rawStatus

  let statSummary = ''
  let diffRaw = ''
  let scopeDesc = ''

  if (targetRef && String(targetRef).trim()) {
    // Review specific target reference or branch (e.g. HEAD~1, main)
    const ref = String(targetRef).trim()
    scopeDesc = `对比引用: ${ref}`
    const statRes = runCommandSync('git', ['diff', ref, '--stat'], { cwd: root })
    if (statRes.exitCode !== 0 && !statRes.stdout) {
      return { success: false, error: statRes.stderr || `failed to get diff stat for ref: ${ref}` }
    }
    statSummary = (statRes.stdout || '').trim()
    const diffRes = runCommandSync('git', ['diff', ref, '--unified=3'], { cwd: root })
    if (diffRes.exitCode !== 0 && !diffRes.stdout) {
      return { success: false, error: diffRes.stderr || `failed to get diff for ref: ${ref}` }
    }
    diffRaw = diffRes.stdout || ''
  } else if (!isClean) {
    // Review uncommitted working tree changes
    scopeDesc = '工作区待提交改动 (Working Tree Changes)'
    let statRes, diffRes
    if (hasHead) {
      statRes = runCommandSync('git', ['diff', 'HEAD', '--stat'], { cwd: root })
      if (statRes.exitCode !== 0 && !statRes.stdout) {
        statRes = runCommandSync('git', ['diff', '--stat'], { cwd: root })
      }
      if (statRes.exitCode !== 0 && !statRes.stdout) {
        return { success: false, error: statRes.stderr || 'failed to get git diff stat for working tree' }
      }
      diffRes = runCommandSync('git', ['diff', 'HEAD', '--unified=3'], { cwd: root })
      if (diffRes.exitCode !== 0 && !diffRes.stdout) {
        diffRes = runCommandSync('git', ['diff', '--unified=3'], { cwd: root })
      }
      if (diffRes.exitCode !== 0 && !diffRes.stdout) {
        return { success: false, error: diffRes.stderr || 'failed to get git diff for working tree' }
      }
    } else {
      // In a repository without any commits yet, HEAD does not exist.
      // Gather staged and unstaged diffs directly without referencing HEAD.
      const stagedStat = runCommandSync('git', ['diff', '--cached', '--stat'], { cwd: root })
      if (stagedStat.exitCode !== 0 && !stagedStat.stdout) {
        return { success: false, error: stagedStat.stderr || 'failed to get staged stat' }
      }
      const unstagedStat = runCommandSync('git', ['diff', '--stat'], { cwd: root })
      if (unstagedStat.exitCode !== 0 && !unstagedStat.stdout) {
        return { success: false, error: unstagedStat.stderr || 'failed to get unstaged stat' }
      }
      statRes = {
        exitCode: 0,
        stdout: [stagedStat.stdout, unstagedStat.stdout].filter(Boolean).join('\n'),
      }
      const stagedDiff = runCommandSync('git', ['diff', '--cached', '--unified=3'], { cwd: root })
      if (stagedDiff.exitCode !== 0 && !stagedDiff.stdout) {
        return { success: false, error: stagedDiff.stderr || 'failed to get staged diff' }
      }
      const unstagedDiff = runCommandSync('git', ['diff', '--unified=3'], { cwd: root })
      if (unstagedDiff.exitCode !== 0 && !unstagedDiff.stdout) {
        return { success: false, error: unstagedDiff.stderr || 'failed to get unstaged diff' }
      }
      diffRes = {
        exitCode: 0,
        stdout: [stagedDiff.stdout, unstagedDiff.stdout].filter(Boolean).join('\n\n'),
      }
    }
    statSummary = (statRes.stdout || '').trim()
    diffRaw = diffRes.stdout || ''

    // Look for untracked files and append their content (safely, excluding secret-like files)
    const untrackedLines = rawStatus.split('\n')
      .filter(l => l.startsWith('??'))
      .map(l => l.slice(3).trim().replace(/^"(.*)"$/, '$1'))
      .filter(f => !isSecretLike(f))

    if (untrackedLines.length > 0) {
      statSummary = (statSummary ? statSummary + '\n' : '') + `Untracked new files (${untrackedLines.length}):\n${untrackedLines.slice(0, 10).map(f => ' ' + f).join('\n')}`
      const untrackedDiffs = []
      for (const relPath of untrackedLines.slice(0, 10)) {
        const absPath = path.resolve(root, relPath)
        try {
          if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
            const size = fs.statSync(absPath).size
            if (size <= 50 * 1024) { // Only embed reasonable text files (<50KB)
              const content = fs.readFileSync(absPath, 'utf8')
              untrackedDiffs.push(`diff --git a/${relPath} b/${relPath} (new file)\n--- /dev/null\n+++ b/${relPath}\n${content.split('\n').map(l => '+' + l).join('\n')}`)
            }
          }
        } catch {}
      }
      if (untrackedDiffs.length > 0) {
        diffRaw = (diffRaw ? diffRaw + '\n\n' : '') + untrackedDiffs.join('\n\n')
      }
    }
  } else {
    // Working tree is completely clean: review latest commit
    if (!hasHead) {
      scopeDesc = '空仓库 (尚未创建任何提交)'
      statSummary = '(无提交记录)'
      diffRaw = '(仓库暂无提交且工作区完全干净)'
    } else {
      // Using -m and --first-parent so merge commits (e.g. GitHub Actions PR merge ref) show diff against base
      scopeDesc = `最新提交 (${commitHash})`
      let statRes = runCommandSync('git', ['show', '--stat', '--oneline', '-m', '--first-parent', 'HEAD'], { cwd: root })
      if (statRes.exitCode !== 0 && !statRes.stdout) {
        statRes = runCommandSync('git', ['show', '--stat', '--oneline', 'HEAD'], { cwd: root })
      }
      if (statRes.exitCode !== 0 && !statRes.stdout) {
        return { success: false, error: statRes.error || statRes.stderr || 'failed to get commit stat for HEAD' }
      }
      statSummary = (statRes.stdout || '').trim()

      let diffRes = runCommandSync('git', ['show', '-m', '--first-parent', '--unified=3', 'HEAD'], { cwd: root })
      if (diffRes.exitCode !== 0 && !diffRes.stdout) {
        diffRes = runCommandSync('git', ['show', '--unified=3', 'HEAD'], { cwd: root })
      }
      if (diffRes.exitCode !== 0 && !diffRes.stdout) {
        return { success: false, error: diffRes.error || diffRes.stderr || 'failed to get git diff for HEAD' }
      }
      diffRaw = diffRes.stdout || ''
      if (diffRes.truncated) {
        statSummary = (statSummary ? statSummary + '\n' : '') + '[Warning: Git diff exceeded buffer limit]'
      }
    }
  }

  if (!diffRaw.trim()) {
    diffRaw = '(当前基准与上一个版本之间未发现代码文件内容变更)'
  }

  // Truncate diff if excessive
  const lines = diffRaw.split('\n')
  let isTruncated = false
  let truncatedDiff = diffRaw
  if (lines.length > maxDiffLines) {
    isTruncated = true
    truncatedDiff = lines.slice(0, maxDiffLines).join('\n') + `\n\n... [Diff 截断：已展示前 ${maxDiffLines} 行，总行数: ${lines.length}]`
  }

  const focusNotice = focus ? `\n> 🎯 **用户特别关注维度**：${focus}\n` : ''

  const suggestedReviewPrompt = `请作为资深代码评审专家 (Senior Staff Code Reviewer) 对以下代码改动进行多维度深度审查：

${focusNotice}
### 审查重点与标准
1. **正确性与缺陷 (Bugs & Regressions)**：逻辑漏洞、边界条件遗漏、空指针/未定义引用、并发/竞态、资源泄露。
2. **安全性 (Security)**：密钥/敏感凭证泄露风险、未清洗的输入、SQL注入/命令注入隐患。
3. **架构与工程规范 (Design & Architecture)**：职责分离、异常处理与优雅降级、是否违反现有约定 (如 CommonJS/ESM 规范、IPC 三件套契约)。
4. **性能与健壮性 (Performance & Reliability)**：无谓的高频重渲染、阻塞操作、缺少重试或超时机制。
5. **具体修改建议 (Actionable Suggestions)**：提供精准的行号定位与精简的 drop-in 修复代码补丁。

---

### 改动概览
- **分支/基准**: \`${branch}\` (\`${commitHash}\`)
- **审查范围**: ${scopeDesc}
- **统计摘要**:
\`\`\`
${statSummary || '无统计差异'}
\`\`\`

### 详细 Diff
\`\`\`diff
${truncatedDiff || '(未检测到代码 Diff 内容)'}
\`\`\`
`

  return {
    success: true,
    branch,
    commitHash,
    isClean,
    scopeDesc,
    statSummary,
    diffText: truncatedDiff,
    isTruncated,
    totalDiffLines: lines.length,
    suggestedReviewPrompt,
  }
}

// ─── Structured Diff & Granular Stage / Unstage / Revert ──────────────────

const { spawnSync } = require('child_process')
const { sanitizeProcessEnv } = require('../tools/envSanitizer')
const { hasUnsafeWindowsPrefix, isReparsePoint } = require('../tools/sandbox')

const DIFF_MAX_BUFFER = 8 * 1024 * 1024
const UNTRACKED_MAX_BYTES = 128 * 1024
const UNTRACKED_MAX_FILES = 50
const PER_FILE_DIFF_MAX_CHARS = 512 * 1024
const VALID_DIFF_SCOPES = new Set(['unstaged', 'staged', 'all', 'branch', 'last-turn'])

function isValidGitRef(ref) {
  if (typeof ref !== 'string') return false
  const s = ref.trim()
  if (!s || s.length > 200) return false
  if (s.startsWith('-') || s.startsWith('.') || s.endsWith('/') || s.endsWith('.') || s.endsWith('.lock')) return false
  if (s.includes('..') || s.includes('@{') || s.includes('//')) return false
  return /^[A-Za-z0-9][A-Za-z0-9._/@~^-]*$/.test(s)
}

function repoHasHead(gitRoot) {
  const res = runCommandSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: gitRoot })
  return res.exitCode === 0
}

function getCurrentBranch(gitRoot, hasHead) {
  if (hasHead) {
    const res = runCommandSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: gitRoot })
    const b = (res.stdout || '').trim()
    if (b) return b
  }
  const sym = runCommandSync('git', ['symbolic-ref', '--short', 'HEAD'], { cwd: gitRoot })
  const symName = (sym.stdout || '').trim()
  return symName || 'main'
}

function detectDefaultBaseBranch(gitRoot) {
  const originHead = runCommandSync('git', ['symbolic-ref', 'refs/remotes/origin/HEAD'], { cwd: gitRoot })
  if (originHead.exitCode === 0 && originHead.stdout) {
    const shortName = originHead.stdout.trim().replace(/^refs\/remotes\/origin\//, '')
    if (shortName && isValidGitRef(shortName)) {
      if (runCommandSync('git', ['rev-parse', '--verify', shortName], { cwd: gitRoot }).exitCode === 0) {
        return shortName
      }
      const remoteRef = `origin/${shortName}`
      if (runCommandSync('git', ['rev-parse', '--verify', remoteRef], { cwd: gitRoot }).exitCode === 0) {
        return remoteRef
      }
    }
  }
  for (const candidate of ['main', 'master', 'origin/main', 'origin/master']) {
    if (runCommandSync('git', ['rev-parse', '--verify', candidate], { cwd: gitRoot }).exitCode === 0) {
      return candidate
    }
  }
  return null
}

function parsePorcelainStatusZ(raw) {
  const map = new Map()
  if (!raw) return map
  const tokens = raw.split('\0')
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i]
    if (!entry || entry.length < 4) continue
    const x = entry[0]
    const y = entry[1]
    const relPath = entry.slice(3).replace(/\\/g, '/')
    if (!relPath) continue
    let oldPath = null
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      oldPath = tokens[i + 1] ? tokens[i + 1].replace(/\\/g, '/') : null
      i += 1
    }
    const untracked = x === '?' && y === '?'
    const staged = !untracked && x !== ' ' && x !== '?'
    const unstaged = untracked || (y !== ' ' && y !== '?')
    map.set(relPath, { x, y, staged, unstaged, untracked, oldPath })
  }
  return map
}

function parseUnifiedDiffFiles(rawDiff, statusMap = new Map()) {
  if (!rawDiff || !rawDiff.trim()) return []
  const normalized = rawDiff.replace(/\r\n/g, '\n')
  const sections = normalized.split(/(?=^diff --git )/m).filter((s) => s.trim().length > 0)
  const files = []

  for (const rawSection of sections) {
    if (!rawSection.startsWith('diff --git ')) continue
    const lines = rawSection.split('\n')
    let status = 'modified'
    let headerPath = null
    let minusPath = null
    let plusPath = null
    let renameTo = null
    let inHunk = false
    let added = 0
    let removed = 0

    // Fallback parse from first line: diff --git a/foo b/bar
    const firstMatch = lines[0].match(/^diff --git a\/(.+?) b\/(.+)$/)
    if (firstMatch) headerPath = firstMatch[2]

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i]
      if (line.startsWith('@@ ')) {
        inHunk = true
        continue
      }
      if (!inHunk) {
        if (line.startsWith('new file mode ')) status = 'created'
        else if (line.startsWith('deleted file mode ')) status = 'deleted'
        else if (line.startsWith('rename to ')) {
          status = 'renamed'
          renameTo = line.slice('rename to '.length).trim()
        } else if (line.startsWith('--- ')) {
          const p = line.slice(4).trim()
          if (p === '/dev/null') status = 'created'
          else minusPath = p.startsWith('a/') ? p.slice(2) : p
        } else if (line.startsWith('+++ ')) {
          const p = line.slice(4).trim()
          if (p === '/dev/null') status = 'deleted'
          else plusPath = p.startsWith('b/') ? p.slice(2) : p
        }
      } else {
        if (line.startsWith('+') && !line.startsWith('+++')) added++
        else if (line.startsWith('-') && !line.startsWith('---')) removed++
      }
    }

    let filePath = renameTo || plusPath || minusPath || headerPath || ''
    filePath = filePath.replace(/^"(.*)"$/, '$1').replace(/\\/g, '/')
    if (!filePath) continue

    const st = statusMap.get(filePath)
    const diff = rawSection.length > PER_FILE_DIFF_MAX_CHARS
      ? rawSection.slice(0, PER_FILE_DIFF_MAX_CHARS) + '\n... [diff truncated]'
      : rawSection.replace(/\n+$/, '')

    files.push({
      path: filePath,
      status,
      added,
      removed,
      diff,
      staged: st ? !!st.staged : false,
      unstaged: st ? !!st.unstaged : false,
      untracked: st ? !!st.untracked : false,
    })
  }
  return files
}

function buildUntrackedFileDiff(gitRoot, relPath) {
  if (!relPath || isSecretLike(relPath)) return null
  let realRoot
  try {
    realRoot = fs.realpathSync(gitRoot)
  } catch {
    return null
  }
  const abs = path.resolve(realRoot, relPath)
  let realFile
  try {
    realFile = fs.realpathSync(abs)
  } catch {
    return null
  }
  const relCheck = path.relative(
    process.platform === 'win32' ? realRoot.toLowerCase() : realRoot,
    process.platform === 'win32' ? realFile.toLowerCase() : realFile
  )
  if (!relCheck || relCheck === '..' || relCheck.startsWith('..' + path.sep) || path.isAbsolute(relCheck)) {
    return null
  }
  let stat
  try {
    stat = fs.statSync(realFile)
    if (!stat.isFile()) return null
  } catch {
    return null
  }

  const toRead = Math.min(stat.size, UNTRACKED_MAX_BYTES)
  const buf = Buffer.alloc(toRead)
  let bytesRead = 0
  if (toRead > 0) {
    const fd = fs.openSync(realFile, 'r')
    try {
      while (bytesRead < toRead) {
        const n = fs.readSync(fd, buf, bytesRead, toRead - bytesRead, bytesRead)
        if (n <= 0) break
        bytesRead += n
      }
    } finally {
      fs.closeSync(fd)
    }
  }

  const isBinary = buf.subarray(0, Math.min(bytesRead, 8192)).includes(0)
  const posixPath = relPath.replace(/\\/g, '/')
  if (isBinary) {
    return {
      path: posixPath,
      status: 'created',
      added: 0,
      removed: 0,
      diff: `diff --git a/${posixPath} b/${posixPath}\nnew file mode 100644\nBinary files /dev/null and b/${posixPath} differ`,
      staged: false,
      unstaged: true,
      untracked: true,
    }
  }

  const rawText = buf.toString('utf8', 0, bytesRead).replace(/\r\n/g, '\n')
  const lines = rawText === ''
    ? []
    : (rawText.endsWith('\n') ? rawText.slice(0, -1).split('\n') : rawText.split('\n'))

  const diffHeader = `diff --git a/${posixPath} b/${posixPath}\nnew file mode 100644\n--- /dev/null\n+++ b/${posixPath}`
  const diff = lines.length > 0
    ? `${diffHeader}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => '+' + l).join('\n')}`
    : diffHeader

  return {
    path: posixPath,
    status: 'created',
    added: lines.length,
    removed: 0,
    diff,
    staged: false,
    unstaged: true,
    untracked: true,
  }
}

/**
 * Extract structured per-file diffs for the given scope.
 * @param {string} gitRoot
 * @param {{ scope?: 'unstaged'|'staged'|'all'|'branch'|'last-turn', baseBranch?: string }} [opts]
 */
function getStructuredDiff(gitRoot, { scope = 'all', baseBranch } = {}) {
  const actualRoot = isGitRepo(gitRoot)
  if (!gitRoot || !actualRoot) {
    return { success: true, isGitRepo: false, files: [] }
  }

  const targetScope = String(scope || 'all')
  if (!VALID_DIFF_SCOPES.has(targetScope)) {
    return { success: false, isGitRepo: true, error: `invalid diff scope: ${targetScope}` }
  }

  const hasHead = repoHasHead(actualRoot)
  const branch = getCurrentBranch(actualRoot, hasHead)
  const statusRes = runCommandSync('git', ['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-uall', '-z'], {
    cwd: actualRoot,
    maxBuffer: DIFF_MAX_BUFFER,
  })
  const statusMap = statusRes.exitCode === 0 ? parsePorcelainStatusZ(statusRes.stdout || '') : new Map()

  const collectUntracked = (existingPaths) => {
    const out = []
    let count = 0
    for (const [relPath, info] of statusMap.entries()) {
      if (!info.untracked) continue
      if (existingPaths.has(relPath)) continue
      if (count >= UNTRACKED_MAX_FILES) break
      const item = buildUntrackedFileDiff(actualRoot, relPath)
      if (item) {
        out.push(item)
        count++
      }
    }
    return out
  }

  let resolvedBaseBranch
  let files = []

  if (targetScope === 'unstaged') {
    const res = runCommandSync('git', ['-c', 'core.quotepath=false', 'diff', '--unified=3'], {
      cwd: actualRoot,
      maxBuffer: DIFF_MAX_BUFFER,
    })
    if (res.exitCode !== 0 && !res.stdout) {
      return { success: false, isGitRepo: true, branch, error: res.stderr || 'git diff failed' }
    }
    files = parseUnifiedDiffFiles(res.stdout || '', statusMap)
    const seen = new Set(files.map((f) => f.path))
    files = files.concat(collectUntracked(seen))
  } else if (targetScope === 'staged') {
    const res = runCommandSync('git', ['-c', 'core.quotepath=false', 'diff', '--cached', '--unified=3'], {
      cwd: actualRoot,
      maxBuffer: DIFF_MAX_BUFFER,
    })
    if (res.exitCode !== 0 && !res.stdout) {
      return { success: false, isGitRepo: true, branch, error: res.stderr || 'git diff --cached failed' }
    }
    files = parseUnifiedDiffFiles(res.stdout || '', statusMap)
  } else if (targetScope === 'all') {
    if (hasHead) {
      const res = runCommandSync('git', ['-c', 'core.quotepath=false', 'diff', 'HEAD', '--unified=3'], {
        cwd: actualRoot,
        maxBuffer: DIFF_MAX_BUFFER,
      })
      if (res.exitCode !== 0 && !res.stdout) {
        return { success: false, isGitRepo: true, branch, error: res.stderr || 'git diff HEAD failed' }
      }
      files = parseUnifiedDiffFiles(res.stdout || '', statusMap)
    } else {
      const stagedRes = runCommandSync('git', ['-c', 'core.quotepath=false', 'diff', '--cached', '--unified=3'], {
        cwd: actualRoot,
        maxBuffer: DIFF_MAX_BUFFER,
      })
      const unstagedRes = runCommandSync('git', ['-c', 'core.quotepath=false', 'diff', '--unified=3'], {
        cwd: actualRoot,
        maxBuffer: DIFF_MAX_BUFFER,
      })
      const stagedFiles = parseUnifiedDiffFiles(stagedRes.stdout || '', statusMap)
      const unstagedFiles = parseUnifiedDiffFiles(unstagedRes.stdout || '', statusMap)
      const byPath = new Map()
      for (const f of stagedFiles) byPath.set(f.path, f)
      for (const f of unstagedFiles) {
        if (byPath.has(f.path)) {
          // Empty repo with both staged & unstaged edits on the same new file:
          // reconstruct full created diff from the current working tree content.
          const rebuilt = buildUntrackedFileDiff(actualRoot, f.path)
          if (rebuilt) {
            const st = statusMap.get(f.path)
            byPath.set(f.path, {
              ...rebuilt,
              staged: st ? !!st.staged : true,
              unstaged: st ? !!st.unstaged : true,
              untracked: false,
            })
          }
        } else {
          byPath.set(f.path, f)
        }
      }
      files = Array.from(byPath.values())
    }
    const seen = new Set(files.map((f) => f.path))
    files = files.concat(collectUntracked(seen))
  } else if (targetScope === 'branch') {
    if (baseBranch != null && String(baseBranch).trim() !== '') {
      const candidate = String(baseBranch).trim()
      if (!isValidGitRef(candidate)) {
        return { success: false, isGitRepo: true, branch, error: 'invalid baseBranch' }
      }
      const verify = runCommandSync('git', ['rev-parse', '--verify', candidate], { cwd: actualRoot })
      if (verify.exitCode !== 0) {
        return { success: false, isGitRepo: true, branch, error: `base branch not found: ${candidate}` }
      }
      resolvedBaseBranch = candidate
    } else {
      resolvedBaseBranch = detectDefaultBaseBranch(actualRoot) || undefined
    }

    if (!hasHead || !resolvedBaseBranch) {
      return { success: true, isGitRepo: true, branch, baseBranch: resolvedBaseBranch, files: [] }
    }

    const mbRes = runCommandSync('git', ['merge-base', resolvedBaseBranch, 'HEAD'], { cwd: actualRoot })
    const compareRef = mbRes.exitCode === 0 && mbRes.stdout.trim() ? mbRes.stdout.trim() : resolvedBaseBranch
    const diffRes = runCommandSync('git', ['-c', 'core.quotepath=false', 'diff', compareRef, '--unified=3'], {
      cwd: actualRoot,
      maxBuffer: DIFF_MAX_BUFFER,
    })
    if (diffRes.exitCode !== 0 && !diffRes.stdout) {
      return { success: false, isGitRepo: true, branch, baseBranch: resolvedBaseBranch, error: diffRes.stderr || 'git branch diff failed' }
    }
    files = parseUnifiedDiffFiles(diffRes.stdout || '', statusMap)
    const seen = new Set(files.map((f) => f.path))
    files = files.concat(collectUntracked(seen))
  } else if (targetScope === 'last-turn') {
    if (!hasHead) {
      return { success: true, isGitRepo: true, branch, files: [] }
    }
    if (statusMap.size > 0) {
      const res = runCommandSync('git', ['-c', 'core.quotepath=false', 'diff', 'HEAD', '--unified=3'], {
        cwd: actualRoot,
        maxBuffer: DIFF_MAX_BUFFER,
      })
      files = parseUnifiedDiffFiles(res.stdout || '', statusMap)
      const seen = new Set(files.map((f) => f.path))
      files = files.concat(collectUntracked(seen))
    } else {
      const hasParent = runCommandSync('git', ['rev-parse', '--verify', 'HEAD~1'], { cwd: actualRoot }).exitCode === 0
      const res = hasParent
        ? runCommandSync('git', ['-c', 'core.quotepath=false', 'diff', 'HEAD~1', 'HEAD', '--unified=3'], { cwd: actualRoot, maxBuffer: DIFF_MAX_BUFFER })
        : runCommandSync('git', ['-c', 'core.quotepath=false', 'show', '--format=', '--unified=3', 'HEAD'], { cwd: actualRoot, maxBuffer: DIFF_MAX_BUFFER })
      if (res.exitCode !== 0 && !res.stdout) {
        return { success: false, isGitRepo: true, branch, error: res.stderr || 'git last-turn diff failed' }
      }
      files = parseUnifiedDiffFiles(res.stdout || '', statusMap)
    }
  }

  return {
    success: true,
    isGitRepo: true,
    branch,
    baseBranch: resolvedBaseBranch,
    files,
  }
}

function validateRepoPaths(gitRoot, files) {
  if (!Array.isArray(files) || files.length === 0) {
    return { ok: false, error: 'files must be a non-empty array' }
  }
  let realRoot
  try {
    realRoot = fs.realpathSync(gitRoot)
  } catch {
    return { ok: false, error: 'invalid repository root' }
  }

  const isInside = (target) => {
    const a = process.platform === 'win32' ? realRoot.toLowerCase() : realRoot
    const b = process.platform === 'win32' ? target.toLowerCase() : target
    const rel = path.relative(a, b)
    return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
  }

  const entries = []
  for (const raw of files) {
    if (typeof raw !== 'string') return { ok: false, error: 'invalid file path' }
    const trimmed = raw.trim()
    if (!trimmed || /[\0\r\n]/.test(trimmed)) return { ok: false, error: 'invalid file path' }
    if (trimmed.startsWith('-')) return { ok: false, error: `flag-like path rejected: ${trimmed}` }
    if (hasUnsafeWindowsPrefix(trimmed)) return { ok: false, error: 'unsafe path prefix' }

    const abs = path.isAbsolute(trimmed)
      ? path.resolve(trimmed)
      : path.resolve(realRoot, trimmed)

    // 1. Resolve canonical entry path via nearest existing parent (catches directory symlink escapes)
    let cur = path.dirname(abs)
    const trailing = [path.basename(abs)]
    while (!fs.existsSync(cur)) {
      if (isReparsePoint(cur)) {
        return { ok: false, error: `symlink path rejected: ${trimmed}` }
      }
      const parent = path.dirname(cur)
      if (parent === cur) break
      trailing.unshift(path.basename(cur))
      cur = parent
    }
    let canonicalEntry
    try {
      const realAncestor = fs.realpathSync(cur)
      canonicalEntry = path.join(realAncestor, ...trailing)
    } catch {
      return { ok: false, error: `unresolvable path: ${trimmed}` }
    }
    if (!isInside(canonicalEntry)) {
      return { ok: false, error: `path outside repository: ${trimmed}` }
    }

    // 2. If entry exists (or is a symlink), also verify symlink target stays inside realRoot
    if (fs.existsSync(canonicalEntry)) {
      let realTarget
      try {
        realTarget = fs.realpathSync(canonicalEntry)
      } catch {
        return { ok: false, error: `unresolvable path: ${trimmed}` }
      }
      if (!isInside(realTarget)) {
        return { ok: false, error: `symlink target outside repository: ${trimmed}` }
      }
    } else if (isReparsePoint(canonicalEntry)) {
      return { ok: false, error: `dangling symlink rejected: ${trimmed}` }
    }

    const exactRel = path.relative(realRoot, canonicalEntry).split(path.sep).join('/')
    const segs = exactRel.split('/')
    if (segs.some((s) => s === '..' || s.toLowerCase() === '.git')) {
      return { ok: false, error: `forbidden repository path: ${trimmed}` }
    }
    entries.push({ rel: exactRel, abs: canonicalEntry })
  }
  return { ok: true, entries, realRoot }
}

function validatePatchPaths(patch) {
  if (typeof patch !== 'string' || !patch.trim()) {
    return { ok: false, error: 'patch must be a non-empty string' }
  }
  if (patch.includes('\0')) {
    return { ok: false, error: 'patch contains NUL byte' }
  }

  const checkPath = (rawPath, { stripAB = false, allowDevNull = false } = {}) => {
    let p = String(rawPath || '').split('\t')[0].trim().replace(/^"(.*)"$/, '$1')
    if (allowDevNull && p === '/dev/null') return { ok: true }
    if (!p) return { ok: false, error: 'empty patch path' }
    if (stripAB && (p.startsWith('a/') || p.startsWith('b/'))) p = p.slice(2)
    if (p.startsWith('/') || /^[a-zA-Z]:/.test(p) || hasUnsafeWindowsPrefix(p)) {
      return { ok: false, error: `unsafe absolute patch path: ${p}` }
    }
    const segs = p.replace(/\\/g, '/').split('/')
    if (segs.some((s) => s === '..' || s.toLowerCase() === '.git')) {
      return { ok: false, error: `unsafe patch path traversal: ${p}` }
    }
    return { ok: true }
  }

  const lines = patch.replace(/\r\n/g, '\n').split('\n')
  let sawHeader = false
  for (const line of lines) {
    if (line.startsWith('--- ') || line.startsWith('+++ ')) {
      sawHeader = true
      const check = checkPath(line.slice(4), { stripAB: true, allowDevNull: true })
      if (!check.ok) return check
    } else if (line.startsWith('rename from ')) {
      const check = checkPath(line.slice('rename from '.length))
      if (!check.ok) return check
    } else if (line.startsWith('rename to ')) {
      sawHeader = true
      const check = checkPath(line.slice('rename to '.length))
      if (!check.ok) return check
    } else if (line.startsWith('copy from ')) {
      const check = checkPath(line.slice('copy from '.length))
      if (!check.ok) return check
    } else if (line.startsWith('copy to ')) {
      sawHeader = true
      const check = checkPath(line.slice('copy to '.length))
      if (!check.ok) return check
    }
  }
  if (!sawHeader) {
    return { ok: false, error: 'invalid unified patch (missing ---/+++ headers)' }
  }
  return { ok: true }
}

function applyGitPatch(gitRoot, patch, applyArgs) {
  const valid = validatePatchPaths(patch)
  if (!valid.ok) return { success: false, error: valid.error }
  const input = patch.endsWith('\n') ? patch : patch + '\n'
  const res = spawnSync('git', ['apply', ...applyArgs, '--whitespace=nowarn', '-'], {
    cwd: gitRoot,
    input,
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
    env: sanitizeProcessEnv(process.env, { GIT_TERMINAL_PROMPT: '0' }),
  })
  if (res.error) {
    return { success: false, error: res.error.message || 'git apply failed' }
  }
  if (res.status !== 0) {
    return { success: false, error: (res.stderr || res.stdout || `git apply exited ${res.status}`).trim() }
  }
  return { success: true }
}

function stageChanges(gitRoot, { files, patch, all } = {}) {
  const actualRoot = isGitRepo(gitRoot)
  if (!gitRoot || !actualRoot) return { success: false, error: 'not a git repository' }

  if (patch != null && String(patch).trim() !== '') {
    return applyGitPatch(actualRoot, String(patch), ['--cached'])
  }
  if (all) {
    const res = runCommandSync('git', ['add', '-A', '--', '.'], { cwd: actualRoot })
    return res.exitCode === 0
      ? { success: true }
      : { success: false, error: (res.stderr || 'git add -A failed').trim() }
  }
  if (Array.isArray(files) && files.length > 0) {
    const validated = validateRepoPaths(actualRoot, files)
    if (!validated.ok) return { success: false, error: validated.error }
    const res = runCommandSync('git', ['add', '--', ...validated.entries.map((e) => e.rel)], { cwd: actualRoot })
    return res.exitCode === 0
      ? { success: true }
      : { success: false, error: (res.stderr || 'git add failed').trim() }
  }
  return { success: false, error: 'files, patch, or all is required' }
}

function unstageChanges(gitRoot, { files, patch, all } = {}) {
  const actualRoot = isGitRepo(gitRoot)
  if (!gitRoot || !actualRoot) return { success: false, error: 'not a git repository' }

  if (patch != null && String(patch).trim() !== '') {
    return applyGitPatch(actualRoot, String(patch), ['--cached', '-R'])
  }
  const hasHead = repoHasHead(actualRoot)
  if (all) {
    if (hasHead) {
      const res = runCommandSync('git', ['reset', 'HEAD', '--'], { cwd: actualRoot })
      return res.exitCode === 0
        ? { success: true }
        : { success: false, error: (res.stderr || 'git reset HEAD failed').trim() }
    }
    const stagedList = runCommandSync('git', ['diff', '--cached', '--name-only', '-z'], { cwd: actualRoot })
    const staged = (stagedList.stdout || '').split('\0').filter(Boolean)
    if (staged.length === 0) return { success: true }
    const res = runCommandSync('git', ['rm', '--cached', '--', ...staged], { cwd: actualRoot })
    return res.exitCode === 0
      ? { success: true }
      : { success: false, error: (res.stderr || 'git rm --cached failed').trim() }
  }
  if (Array.isArray(files) && files.length > 0) {
    const validated = validateRepoPaths(actualRoot, files)
    if (!validated.ok) return { success: false, error: validated.error }
    const relPaths = validated.entries.map((e) => e.rel)
    const args = hasHead ? ['reset', 'HEAD', '--', ...relPaths] : ['rm', '--cached', '--', ...relPaths]
    const res = runCommandSync('git', args, { cwd: actualRoot })
    return res.exitCode === 0
      ? { success: true }
      : { success: false, error: (res.stderr || 'unstage failed').trim() }
  }
  return { success: false, error: 'files, patch, or all is required' }
}

function revertChanges(gitRoot, { files, patch, all } = {}) {
  const actualRoot = isGitRepo(gitRoot)
  if (!gitRoot || !actualRoot) return { success: false, error: 'not a git repository' }

  if (patch != null && String(patch).trim() !== '') {
    return applyGitPatch(actualRoot, String(patch), ['-R'])
  }
  const hasHead = repoHasHead(actualRoot)
  if (Array.isArray(files) && files.length > 0) {
    const validated = validateRepoPaths(actualRoot, files)
    if (!validated.ok) return { success: false, error: validated.error }

    for (const { rel, abs } of validated.entries) {
      const inHead = hasHead && runCommandSync('git', ['cat-file', '-e', `HEAD:${rel}`], { cwd: actualRoot }).exitCode === 0
      if (inHead) {
        const res = runCommandSync('git', ['checkout', 'HEAD', '--', rel], { cwd: actualRoot })
        if (res.exitCode !== 0) {
          return { success: false, error: (res.stderr || `failed to revert ${rel}`).trim() }
        }
        continue
      }
      const inIndex = runCommandSync('git', ['ls-files', '--error-unmatch', '--', rel], { cwd: actualRoot }).exitCode === 0
      if (inIndex) {
        const rmRes = runCommandSync('git', ['rm', '--cached', '--', rel], { cwd: actualRoot })
        if (rmRes.exitCode !== 0) {
          return { success: false, error: (rmRes.stderr || `failed to unstage ${rel}`).trim() }
        }
      }
      // Remove untracked or newly staged file safely (single validated file only; never git clean -fd)
      try {
        const lst = fs.lstatSync(abs)
        if (lst.isFile() || lst.isSymbolicLink()) {
          fs.unlinkSync(abs)
        }
      } catch (e) {
        if (e && e.code !== 'ENOENT') {
          return { success: false, error: e.message || `failed to remove ${rel}` }
        }
      }
    }
    return { success: true }
  }
  if (all) {
    // Safe tracked-only working-tree revert (never git reset --hard, never git clean -fd)
    const listRes = runCommandSync('git', ['diff', '--name-only', '-z'], { cwd: actualRoot })
    const trackedModified = (listRes.stdout || '').split('\0').filter(Boolean)
    if (trackedModified.length === 0) return { success: true }
    const res = runCommandSync('git', ['checkout', '--', ...trackedModified], { cwd: actualRoot })
    return res.exitCode === 0
      ? { success: true }
      : { success: false, error: (res.stderr || 'git checkout failed').trim() }
  }
  return { success: false, error: 'files, patch, or all is required' }
}

module.exports = {
  isGitRepo,
  isSecretLike,
  isGitIgnored,
  skipReason,
  generateCommitMessage,
  gitCommit,
  gitCommitMultiple,
  getAutoCommitEnabled,
  setAutoCommitEnabled,
  craftCommitMessage,
  commitWorkingTree,
  getDiffForReview,
  getStructuredDiff,
  stageChanges,
  unstageChanges,
  revertChanges,
  validateRepoPaths,
  validatePatchPaths,
  isValidGitRef,
  parsePorcelainStatusZ,
  parseUnifiedDiffFiles,
  SETTING_KEY,
  DEFAULT_ENABLED,
}

