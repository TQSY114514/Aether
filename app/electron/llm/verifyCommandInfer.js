'use strict'
// ───────────────────────────────────────────────────────────────────────────
// Verify Command Inference (Electron-free CommonJS).
//
// Inspired by Alma v0.4.3210 Board Autopilot ("zero-config acceptance goals"):
// inspects repository manifests to propose safe, host-runnable verification
// commands without requiring manual user scripts.
// ───────────────────────────────────────────────────────────────────────────

const fs = require('fs')
const path = require('path')

const UNSAFE_VERIFY_RE = /\b(?:rm\s+-rf|mkfs|dd\s+if=|shutdown|reboot|git\s+push)\b|(?:curl|wget)\s+[\s\S]*\|\s*(?:sh|bash)/i

function _readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

function _readTextSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null
    return fs.readFileSync(filePath, 'utf8')
  } catch {
    return null
  }
}

/**
 * Inspect `workspaceRoot` and return ranked verification command candidates.
 * @param {string} workspaceRoot
 * @param {object} [opts]
 * @param {string} [opts.goal='']
 * @returns {Array<{ command: string, source: string, kind: 'check'|'test'|'build'|'lint', reason: string }>}
 */
function inferVerifyCommands(workspaceRoot, opts = {}) {
  const root = String(workspaceRoot || '').trim()
  if (!root || !fs.existsSync(root)) return []

  const candidates = []
  const goal = String(opts.goal || '').toLowerCase()
  const wantsUi = /\b(ui|css|theme|style|layout|visual|button|modal)\b|界面|样式|主题|动效/.test(goal)

  // Node / TypeScript (root or app/ subdir — matches monorepos like Aether)
  for (const rel of ['', 'app']) {
    const dir = rel ? path.join(root, rel) : root
    const pkg = _readJsonSafe(path.join(dir, 'package.json'))
    if (pkg && pkg.scripts && typeof pkg.scripts === 'object') {
      const prefix = rel ? `npm --prefix ${rel}` : 'npm'
      const s = pkg.scripts
      if (s.check) {
        candidates.push({ command: `${prefix} run check`, source: path.join(rel || '.', 'package.json'), kind: 'check', reason: 'package.json check script' })
      }
      if (s.test && !String(s.test).includes('no test specified')) {
        candidates.push({ command: `${prefix} test`, source: path.join(rel || '.', 'package.json'), kind: 'test', reason: 'package.json test script' })
      }
      if (s.lint) {
        candidates.push({ command: `${prefix} run lint`, source: path.join(rel || '.', 'package.json'), kind: 'lint', reason: 'package.json lint script' })
      }
      if (wantsUi && s.build) {
        candidates.push({ command: `${prefix} run build`, source: path.join(rel || '.', 'package.json'), kind: 'build', reason: 'UI/build goal detected' })
      }
      if (candidates.length > 0) break
    }
  }

  // Rust
  if (fs.existsSync(path.join(root, 'Cargo.toml'))) {
    candidates.push({ command: 'cargo test', source: 'Cargo.toml', kind: 'test', reason: 'Rust crate detected' })
  }

  // Go
  if (fs.existsSync(path.join(root, 'go.mod'))) {
    candidates.push({ command: 'go test ./...', source: 'go.mod', kind: 'test', reason: 'Go module detected' })
  }

  // Python
  const pySource = fs.existsSync(path.join(root, 'pyproject.toml'))
    ? 'pyproject.toml'
    : (fs.existsSync(path.join(root, 'pytest.ini')) ? 'pytest.ini' : null)
  if (pySource) {
    candidates.push({ command: 'pytest', source: pySource, kind: 'test', reason: 'Python project detected' })
  }

  // Makefile
  const makefile = _readTextSafe(path.join(root, 'Makefile'))
  if (makefile && /^test\s*:/m.test(makefile)) {
    candidates.push({ command: 'make test', source: 'Makefile', kind: 'test', reason: 'Makefile test target detected' })
  }

  return candidates.filter((c) => !UNSAFE_VERIFY_RE.test(c.command))
}

/**
 * Safety pre-check before dry-running an inferred verify command.
 */
function isSafeVerifyCommand(command) {
  const cmd = String(command || '').trim()
  if (!cmd) return { safe: false, reason: 'empty_command' }
  if (UNSAFE_VERIFY_RE.test(cmd)) return { safe: false, reason: 'unsafe_pattern_blocked' }
  return { safe: true, reason: null }
}

module.exports = {
  inferVerifyCommands,
  isSafeVerifyCommand,
}
