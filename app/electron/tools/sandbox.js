// sandbox.js with whitelist mode
const fs = require('fs')
const os = require('os')
const path = require('path')
// In headless mode (cli.js) `require('electron')` resolves to a path string,
// so destructuring `app` yields undefined. Guard the only call site.
const electron = (() => { try { return require('electron') } catch { return null } })()
const app = (electron && typeof electron === 'object' && electron.app) ? electron.app : null

let _workspaceRoot = null
let _activeProjectRoot = null
let _sessionWorkspaces = new Map()
let _sessionShadowOrigins = new Map()

function isDangerousRoot(p) {
  if (!p) return false
  if (hasUnsafeWindowsPrefix(p)) return true
  let clean = String(p)
  if (clean.startsWith('\\\\?\\')) clean = clean.slice(4)
  const norm = path.resolve(clean).toLowerCase()
  if (/^[a-z]:\\?$/i.test(norm) || norm === '/' || norm === '\\') return true
  const winDir = (process.env.WINDIR || 'C:\\Windows').toLowerCase()
  const progFiles = (process.env.ProgramFiles || 'C:\\Program Files').toLowerCase()
  const progFilesX86 = (process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)').toLowerCase()
  if (norm === winDir || norm.startsWith(winDir + path.sep)) return true
  if (norm === progFiles || norm.startsWith(progFiles + path.sep)) return true
  if (norm === progFilesX86 || norm.startsWith(progFilesX86 + path.sep)) return true
  return false
}

function isSystemCriticalDir(p) {
  if (!p) return false
  if (hasUnsafeWindowsPrefix(p)) return true
  let clean = String(p)
  if (clean.startsWith('\\\\?\\')) clean = clean.slice(4)
  const norm = path.resolve(clean).toLowerCase()
  const winDir = (process.env.WINDIR || 'C:\\Windows').toLowerCase()
  const progFiles = (process.env.ProgramFiles || 'C:\\Program Files').toLowerCase()
  const progFilesX86 = (process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)').toLowerCase()
  if (norm === winDir || norm.startsWith(winDir + path.sep)) return true
  if (norm === progFiles || norm.startsWith(progFiles + path.sep)) return true
  if (norm === progFilesX86 || norm.startsWith(progFilesX86 + path.sep)) return true
  if (process.platform !== 'win32') {
    const protectedPrefixes = [
      '/etc', '/private/etc', '/usr', '/bin', '/sbin', '/boot',
      '/dev', '/proc', '/sys', '/var/run', '/var/db', '/var/root',
      '/system', '/library',
    ]
    for (const prefix of protectedPrefixes) {
      if (norm === prefix || norm.startsWith(prefix + '/')) return true
    }
  }
  return false
}

function isForbiddenCwd(p) {
  if (!p) return false
  return hasUnsafeWindowsPrefix(p) || isDangerousRoot(p) || isSystemCriticalDir(p) || isSensitivePath(p)
}

function getExplicitSessionCwd(db, sessionId) {
  if (!db || sessionId == null) return null
  let hasPrepare = false
  try {
    if (typeof db.prepare === 'function') {
      hasPrepare = true
      const row = db.prepare('SELECT cwd FROM session WHERE id = ?').get(Number(sessionId))
      if (row && row.cwd) return row.cwd
    }
  } catch {}
  try {
    const cfg = db.getSessionConfig?.(sessionId)
    if (cfg && cfg.workspace) return cfg.workspace
  } catch {}
  if (!hasPrepare && typeof db.getSession === 'function') {
    try {
      const sess = db.getSession(sessionId)
      if (sess && sess.cwd) return sess.cwd
    } catch {}
  }
  return null
}

function resolveRoamingPath(inputPath, baseDir) {
  let raw = String(inputPath || '').trim()
  if (!raw || raw === '~') return os.homedir()
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    raw = path.join(os.homedir(), raw.slice(2))
  }
  if (/^[a-zA-Z]:$/.test(raw)) {
    raw = raw + path.sep
  }
  if (path.isAbsolute(raw)) {
    return path.resolve(raw)
  }
  const base = baseDir ? resolveRoamingPath(baseDir) : os.homedir()
  return path.resolve(base, raw)
}

function setWorkspaceRoot(p) {
  if (p && (hasUnsafeWindowsPrefix(p) || isDangerousRoot(p))) {
    throw new Error(`Forbidden workspace root: ${p} is a system-critical directory`)
  }
  _workspaceRoot = p ? path.resolve(p) : null
}
function setActiveProjectRoot(p) {
  if (p && (hasUnsafeWindowsPrefix(p) || isDangerousRoot(p))) {
    throw new Error(`Forbidden workspace root: ${p} is a system-critical directory`)
  }
  _activeProjectRoot = p ? path.resolve(p) : null
}
function getActiveProjectRoot() {
  return _activeProjectRoot
}
function setWorkspaceRootForSession(sessionId, p) {
  if (p && String(p).trim()) {
    if (hasUnsafeWindowsPrefix(p) || isDangerousRoot(p)) {
      throw new Error(`Forbidden workspace root: ${p} is a system-critical directory`)
    }
    _sessionWorkspaces.set(sessionId, path.resolve(p))
  }
  else { _sessionWorkspaces.delete(sessionId) }
}
/**
 * Record the original workspace root for a session when using a shadow workspace.
 * Allows policy and ignore checks to evaluate against the actual project root.
 * @param {string|number} sessionId
 * @param {string|null} origRoot
 */
function setShadowOrigin(sessionId, origRoot) {
  if (origRoot && String(origRoot).trim()) {
    _sessionShadowOrigins.set(sessionId, path.resolve(origRoot))
  } else {
    _sessionShadowOrigins.delete(sessionId)
  }
}
function clearSessionWorkspaces() {
  _sessionWorkspaces.clear()
  _sessionShadowOrigins.clear()
  _activeProjectRoot = null
}

function getWorkspaceRoot(sessionId) {
  if (sessionId && _sessionWorkspaces.has(sessionId)) return _sessionWorkspaces.get(sessionId)
  if (sessionId) {
    try {
      const db = require('../database')
      const explicit = getExplicitSessionCwd(db, sessionId)
      if (explicit && !isForbiddenCwd(explicit)) {
        return path.resolve(explicit)
      }
    } catch {}
  }
  if (_workspaceRoot) return _workspaceRoot
  try {
    const db = require('../database')
    const saved = db && typeof db.getSetting === 'function' ? db.getSetting('agent_workspace_root') : null
    if (saved && !isDangerousRoot(saved)) {
      return path.resolve(saved)
    }
  } catch {}
  return process.cwd()
}

/**
 * Get the original workspace root for a session (returns origRoot if in shadow mode, else getWorkspaceRoot).
 * @param {string|number} [sessionId]
 * @returns {string}
 */
function getOriginalWorkspaceRoot(sessionId) {
  if (sessionId && _sessionShadowOrigins.has(sessionId)) return _sessionShadowOrigins.get(sessionId)
  return getWorkspaceRoot(sessionId)
}

/**
 * Check if a workspace path is authorized (matches global root, setting root,
 * or any active/persisted session workspace, and does not point to sensitive directories).
 *
 * @param {Object} [db]
 * @param {string} workspaceRoot
 * @returns {boolean}
 */
function isAuthorizedWorkspace(db, workspaceRoot) {
  if (!workspaceRoot) return true
  const targetWs = path.resolve(workspaceRoot)
  if (hasUnsafeWindowsPrefix(targetWs) || isSensitivePath(targetWs) || isDangerousRoot(targetWs) || isSystemCriticalDir(targetWs)) return false
  let realTarget = targetWs
  try { if (fs.existsSync(targetWs)) realTarget = fs.realpathSync(targetWs) } catch {}
  if (hasUnsafeWindowsPrefix(realTarget) || isSensitivePath(realTarget) || isDangerousRoot(realTarget) || isSystemCriticalDir(realTarget)) return false

  const allowed = new Set()
  const globalWs = getWorkspaceRoot()
  if (globalWs) allowed.add(path.resolve(globalWs))
  for (const sw of _sessionWorkspaces.values()) {
    if (sw) allowed.add(path.resolve(sw))
  }
  for (const orig of _sessionShadowOrigins.values()) {
    if (orig) allowed.add(path.resolve(orig))
  }
  if (_activeProjectRoot) allowed.add(path.resolve(_activeProjectRoot))
  const settingWs = db && typeof db.getSetting === 'function' ? db.getSetting('agent_workspace_root') : null
  if (settingWs) allowed.add(path.resolve(settingWs))
  try {
    if (db && typeof db.prepare === 'function') {
      const rows = db.prepare('SELECT config, cwd FROM session WHERE config IS NOT NULL OR cwd IS NOT NULL').all()
      for (const r of rows) {
        if (r && r.cwd && !isForbiddenCwd(r.cwd)) allowed.add(path.resolve(r.cwd))
        try {
          const cfg = r && r.config ? JSON.parse(r.config) : null
          if (cfg && cfg.workspace && !isForbiddenCwd(cfg.workspace)) allowed.add(path.resolve(cfg.workspace))
        } catch {}
      }
      const projRows = db.prepare('SELECT root_path FROM project').all()
      for (const p of projRows) {
        if (p && p.root_path && !isForbiddenCwd(p.root_path)) {
          allowed.add(path.resolve(p.root_path))
        }
      }
    }
  } catch {}

  if (allowed.has(targetWs)) return true
  for (const a of allowed) {
    let realA = a
    try { if (fs.existsSync(a)) realA = fs.realpathSync(a) } catch {}
    if (realTarget.toLowerCase() === realA.toLowerCase()) return true
  }
  return false
}

/**
 * Check if a workspace is trusted for automatic file contract execution
 * (e.g. SOUL.md system prompt injection and MEMORY.md automatic synchronization).
 *
 * @param {Object} [db]
 * @param {string} workspaceRoot
 * @param {number|string} [sessionId]
 * @returns {boolean}
 */
function isWorkspaceTrusted(db, workspaceRoot, sessionId) {
  if (!workspaceRoot) return true
  const targetWs = path.resolve(workspaceRoot)
  const defWs = defaultWorkspace()
  if (defWs && path.resolve(defWs).toLowerCase() === targetWs.toLowerCase()) return true

  // Session-level explicit trust
  if (sessionId && db && typeof db.getSessionConfig === 'function') {
    try {
      const cfg = db.getSessionConfig(sessionId)
      if (cfg && (cfg.trusted === true || cfg.workspace_trusted === true)) return true
    } catch {}
  }

  // Check trusted_workspaces setting (JSON array of directory paths)
  if (db && typeof db.getSetting === 'function') {
    try {
      const trustedRaw = db.getSetting('trusted_workspaces')
      if (trustedRaw) {
        const list = JSON.parse(trustedRaw)
        if (Array.isArray(list)) {
          let realTarget = targetWs
          try { if (fs.existsSync(targetWs)) realTarget = fs.realpathSync(targetWs) } catch {}
          for (const item of list) {
            if (!item) continue
            if (item === '*') return true
            const itemPath = path.resolve(item)
            if (itemPath.toLowerCase() === targetWs.toLowerCase()) return true
            let realItem = itemPath
            try { if (fs.existsSync(itemPath)) realItem = fs.realpathSync(itemPath) } catch {}
            if (realItem.toLowerCase() === realTarget.toLowerCase()) return true
          }
        }
      }
    } catch {}
  }

  // Permissive mode fallback
  if (db && typeof db.getSetting === 'function') {
    try {
      if (db.getSetting('workspace_trust_mode') === 'permissive') return true
    } catch {}
  }

  // Unit tests or headless environments without settings table
  if (!db || typeof db.getSetting !== 'function') {
    return true
  }

  return false
}

function defaultWorkspace() {
  // Headless fallback: cwd-relative .aether-workspace when no Electron userData.
  const base = app && typeof app.getPath === 'function'
    ? app.getPath('userData')
    : path.join(process.cwd(), '.aether-workspace')
  const dir = path.join(base, 'workspace')
  try { fs.mkdirSync(dir, { recursive: true }) } catch {}
  return dir
}

function resolveInside(target, { mustExist = false } = {}, sessionId) {
  const root = getWorkspaceRoot(sessionId)
  let abs = path.isAbsolute(target) ? target : path.join(root, target)
  // Windows 不安全前缀（\\?\ 原始路径 / UNC 共享）直接拒绝（平台无关判定）。
  // 同时检查原始入参：POSIX 下 isAbsolute('\\\\server\\share') 为 false，join() 会掩盖前缀。
  // 原始入参只按字面反斜杠判定（不把 '/' 归一成反斜杠），避免 '\/notes.txt' 之类合法相对路径被误判。
  const rawUnsafe = typeof target === 'string' && /^\\{2,}(?:\?[\\/]|[^\\])/.test(target)
  if (rawUnsafe || hasUnsafeWindowsPrefix(abs)) {
    return { ok: false, reason: 'unsafe Windows path prefix (\\\\?\\ or UNC)', abs }
  }
  // 系统关键根目录（C:\Windows / /etc / /usr 等）拒绝
  if (isDangerousRoot(abs) || isSystemCriticalDir(abs)) {
    return { ok: false, reason: 'path outside workspace', systemCritical: true, abs }
  }
  let resolved
  try { resolved = fs.realpathSync(abs) }
  catch {
    if (mustExist) return { ok: false, reason: 'path does not exist', abs }
    try {
      const parentReal = fs.realpathSync(path.dirname(abs))
      resolved = path.join(parentReal, path.basename(abs))
    } catch { resolved = path.normalize(abs) }
  }
  if (isDangerousRoot(resolved) || isSystemCriticalDir(resolved)) {
    return { ok: false, reason: 'path outside workspace', systemCritical: true, abs }
  }
  const rootResolved = path.normalize(root)
  // 若显式设定了全局工作区或会话专属隔离工作区，仍执行包含性检查（保证测试沙箱隔离套件兼容）
  if (_workspaceRoot || (sessionId && _sessionWorkspaces.has(sessionId))) {
    const inside = resolved.toLowerCase() === rootResolved.toLowerCase() || resolved.toLowerCase().startsWith((rootResolved + path.sep).toLowerCase())
    if (!inside) {
      return { ok: false, reason: 'path outside workspace', resolved, root: rootResolved, abs }
    }
  }
  // Phase 1 CWD 全目录执行：普通合法路径全面放行，解除工作区边界拦截
  return { ok: true, resolved, root: rootResolved, abs }
}

function isInsideWorkspace(target, sessionId) {
  const root = getWorkspaceRoot(sessionId)
  let abs = path.isAbsolute(target) ? target : path.join(root, target)
  let resolved
  try { resolved = fs.realpathSync(abs) } catch { resolved = path.normalize(abs) }
  let rootResolved
  try { rootResolved = fs.realpathSync(root) } catch { rootResolved = path.normalize(root) }
  const normResolved = resolved.toLowerCase()
  const normRoot = rootResolved.toLowerCase()
  if (normResolved === normRoot || normResolved.startsWith(normRoot + path.sep)) {
    return true
  }
  if (app && typeof app.getPath === 'function') {
    try {
      const def = path.normalize(defaultWorkspace()).toLowerCase()
      if (normResolved === def || normResolved.startsWith(def + path.sep)) {
        return true
      }
    } catch {}
  }
  return false
}

// ── Windows 路径强化（todo 19）────────────────────────────────────────────
// \\?\ 长路径前缀 / UNC \\server\share / 重解析点（symlink/junction）逃逸 /
// 点击即执行的危险扩展名。不减弱既有 3 层防御（root 包含 / realpath / 白名单）。

const DANGEROUS_EXTENSIONS = new Set([
  '.lnk', '.url', '.pif', '.cpl', '.scr', '.msi', '.msp', '.hta', '.jse', '.wsf',
])

// \\?\ 原始路径前缀（绕过规范化）与 UNC \\server\share（本地工作区不含远程共享）。
// 纯字符串判定，跨平台可用。
function hasUnsafeWindowsPrefix(p) {
  const s = String(p || '').replace(/\//g, '\\')
  if (/^\\{2,}\?[\\/]/.test(s)) return true
  if (/^\\{2,}[^\\]+/.test(s)) return true
  return false
}

function hasDangerousExtension(p) {
  const ext = path.extname(String(p || '')).toLowerCase()
  return DANGEROUS_EXTENSIONS.has(ext)
}

// Windows 上 lstat.isSymbolicLink() 对符号链接与 junction 均返回 true。
function isReparsePoint(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink()
  } catch {
    return false
  }
}

// ── 敏感路径默认拒绝（spec P0-C4：防持久化 RCE）───────────────────────────
// `.aetherai/hooks`、`.aetherai/skills`、`.claude`、`.git`、`.ssh` 任一路径
// 段命中即拒（大小写不敏感、正/反斜杠通吃）。yolo 例外由调用方
// （registry 各工具 `ctx?.agentMode !== 'yolo'` 的门）保证，本函数只在
// 非 yolo 语境下被调用。
const SENSITIVE_DIR_SEGMENTS = new Set(['.git', '.ssh', '.claude'])
const SENSITIVE_DIR_PAIRS = {
  '.aetherai': new Set(['hooks', 'skills']),
  '.aether': new Set(['config.json', 'config.jsonc']),
}
const SENSITIVE_FILE_NAMES = new Set([
  '.npmrc', '.gitconfig', '.bashrc', '.bash_profile', '.zshrc', '.profile',
  'authorized_keys', 'id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa',
  'opencode.json', '.aether.json',
])

function isSensitivePath(p) {
  const norm = String(p || '').replace(/\\/g, '/').toLowerCase()

  const segs = norm.split('/')
  for (const seg of segs) {
    if (SENSITIVE_DIR_SEGMENTS.has(seg)) return true
  }
  for (let i = 0; i < segs.length - 1; i++) {
    const next = SENSITIVE_DIR_PAIRS[segs[i]]
    if (next && next.has(segs[i + 1])) return true
  }
  if (segs.length > 0 && SENSITIVE_FILE_NAMES.has(segs[segs.length - 1])) {
    return true
  }
  return false
}

function checkWritePath(target, sessionId) {
  const r = resolveInside(target, { mustExist: false }, sessionId)
  // Keep the realpath on failure: callers re-check `resolved` against sensitive
  // paths, and dropping it lets a symlinked parent alias slip through.
  if (r.ok !== true) return { ok: false, reason: r.reason || 'path outside workspace', systemCritical: !!r.systemCritical, abs: r.abs, resolved: r.resolved }
  const normResolved = String(r.resolved || r.abs || '').replace(/\\/g, '/').toLowerCase()
  const segs = normResolved.split('/')
  // Phase 1 read-only carve-out: block all writes into .aether/ (while allowing read-only SOUL.md/config reads)
  if (segs.includes('.aether')) {
    return { ok: false, reason: '敏感路径禁止写入：.aether/ 为只读防篡改目录', abs: r.abs }
  }
  // P0-C4：敏感路径（hooks/skills/.git/.ssh/.claude/.aether/config.json）默认拒绝，防写入
  // post-commit 钩子 /authorized_keys 之类的持久化 RCE 载体。
  if (isSensitivePath(r.resolved || r.abs)) {
    return { ok: false, reason: '敏感路径禁止写入：.aetherai/hooks、.aetherai/skills、.claude、.git、.ssh、.aether/config.json（防持久化 RCE）', abs: r.abs }
  }
  // P1-10: 仓库级配置忽略路径检查 (.aether/config.json 中的 ignorePatterns)
  const origWs = getOriginalWorkspaceRoot(sessionId)
  if (origWs) {
    try {
      const { isPathIgnored } = require('../config/projectConfig')
      const curWs = getWorkspaceRoot(sessionId)
      let checkTarget = r.resolved || r.abs
      if (curWs && origWs !== curWs && checkTarget.startsWith(curWs)) {
        const relInShadow = path.relative(curWs, checkTarget)
        checkTarget = path.join(origWs, relInShadow)
      }
      if (isPathIgnored(checkTarget, origWs)) {
        return { ok: false, reason: '路径匹配项目配置 (.aether/config.json) 中的 ignorePatterns', abs: r.abs }
      }
    } catch {}
  }
  // todo 19：危险扩展名块（.lnk/.url/.scr/... 点击即执行）
  if (hasDangerousExtension(target)) {
    return { ok: false, reason: 'dangerous file extension blocked', abs: r.abs }
  }
  // todo 19：最终组件是重解析点（symlink/junction）→ 显式拒绝（realpath 层兜底越界）
  if (isReparsePoint(r.abs)) {
    return { ok: false, reason: 'reparse point (symlink/junction) blocked', abs: r.abs }
  }
  return { ok: true }
}

const { getAllSandboxAllow, getAllWrappers, getAllDangerousPatterns } = require('../languages/registry')

// Command Whitelist（白名单默认拒绝：不在此列的首词一律拒绝）
const SAFE_COMMAND_WHITELIST = new Set([
  'node', 'npm', 'npx', 'yarn', 'pnpm', 'bun',
  'git', 'python', 'python3', 'py', 'pip', 'pip3',
  'dir', 'ls', 'tree', 'type', 'cat', 'head', 'tail', 'more',
  'echo', 'mkdir', 'rmdir', 'cd', 'pwd', 'copy', 'move',
  'where', 'which', 'whoami', 'date', 'time', 'ver',
  'make', 'cmake', 'ninja', 'cargo', 'go', 'rustc',
  'apt', 'apt-get', 'brew', 'choco', 'winget',
  'findstr', 'grep', 'sort', 'uniq', 'wc',
  'ping', 'nslookup', 'tracert', 'netstat', 'tasklist', 'ps',
  ...getAllSandboxAllow(),
])

function isWhitelistedCommand(cmd) {
  const c = String(cmd || '').trim()
  if (!c) return false
  const base = c.split(/\s+/)[0].toLowerCase()
  const baseNoExt = base.replace(/\.(exe|cmd|bat|com|ps1)$/i, '')
  let basename = ''
  try { basename = path.basename(base).replace(/\.(exe|cmd|bat|com|ps1)$/i, '') } catch {}
  return SAFE_COMMAND_WHITELIST.has(base) || SAFE_COMMAND_WHITELIST.has(baseNoExt) || SAFE_COMMAND_WHITELIST.has(basename)
}

// Command Blocklist
const BLOCKED_COMMAND_PATTERNS = [
  /\bformat\b\s+[a-z]:/i, /\bformat\b\s+\/fs/i, /\/dev\/(?:sd|nvme|hd)/i,
  /\bdiskpart\b/i, /\brm\s+-rf\s+(?:\/|\/[a-z]+\s|~|C:\\windows|C:\\users\\[^/\\]+\\desktop)/i,
  /\brmdir\s+\/s\b/i, /\bdel\s+\/[fsq]/i,
  /\bshutdown\b/i, /\bshutdown\.exe\b/i, /\breboot\b/i, /\breboot\.exe\b/i, /\bhalt\b/i,
  /\b(?:curl|wget|iwr|invoke-webrequest)\b[^|]*\|\s*(?:sh|bash|powershell|cmd|pwsh)\b/i,
  /\breg\s+delete\s+.*\/f\b/i, /\bchmod\s+-R\s+777\s+\//i,
  /\bSET\s+PATH\s*=/i, /\bNODE_OPTIONS\s*=/i,
]

function splitCommandSegments(cmd) {
  const segments = []
  let current = '', inQuote = false, quoteChar = ''
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]
    if (inQuote) {
      current += ch
      if (ch === quoteChar && cmd[i - 1] !== '\\') inQuote = false
    } else if (ch === '"' || ch === "'") {
      inQuote = true; quoteChar = ch; current += ch
    } else if ('&|;'.includes(ch)) {
      if (current.trim()) segments.push(current.trim()); current = ''
    } else { current += ch }
  }
  if (current.trim()) segments.push(current.trim())
  return segments
}

// ===== Granular parameter checking for whitelisted commands =====

// Dangerous git subcommand/flag combinations that destroy or rewrite history.
const GIT_DANGEROUS_PATTERNS = [
  { re: /\bclean\b[^\n]*\s+-[a-z]*f[a-z]*\b/, msg: 'git clean force (-f) is blocked by sandbox' },
  { re: /\bpush\b[^\n]*\s+--force\b/, msg: 'git push --force is blocked by sandbox' },
  { re: /\bpush\b[^\n]*\s+--force-with-lease\b/, msg: 'git push --force-with-lease is blocked by sandbox' },
  { re: /\bpush\b[^\n]*\s+-[a-z]*f[a-z]*\b/, msg: 'git push -f is blocked by sandbox' },
  { re: /\breset\b[^\n]*\s+--hard\b/, msg: 'git reset --hard is blocked by sandbox' },
  { re: /\bbranch\b[^\n]*\s+-D\b/, msg: 'git branch -D is blocked by sandbox' },
  { re: /\s+-c\s*['"]?(core\.editor|sequence\.editor|credential\.helper|diff\.external|pager\.[a-z]+|alias\.[a-z]+)\s*=/i, msg: 'git -c configuration command-execution overrides are blocked by sandbox' },
  { re: /\s+--(upload-pack|receive-pack)\b/i, msg: 'git --upload-pack/--receive-pack is blocked by sandbox' },
  { re: /\s+(-u|--exec)\s*['"]?[^-\s][^'"\s]*['"]?\b/i, msg: 'git remote exec override is blocked by sandbox' },
]

// Unsafe constructs inside `python -c "..."` / `python -c '...'`.
const PYTHON_DYNAMIC_CODE_PATTERNS = [
  /\bos\.(?:system|popen|spawn[a-z]*|exec[a-z]*|remove|unlink|rmdir)\s*\(/i,
  /\b__import__\s*\(\s*['"](?:os|subprocess|socket|shutil)['"]\s*\)/i,
  /\b(?:import|from)\s+(?:subprocess|socket|shutil)\b/i,
  /\bsubprocess\.(?:run|Popen|call|check_output|check_call|getoutput|getstatusoutput)\s*\(/i,
  /\bshutil\.rmtree\s*\(/i,
  /\bopen\s*\(\s*['"][^'"]*['"]\s*,\s*['"][wa+]/i,
  /\beval\s*\(/i,
  /\bexec\s*\(/i,
  /\bcompile\s*\(/i,
]

// Unsafe constructs inside `node -e "..."` / `node -e '...'`.
const NODE_DYNAMIC_CODE_PATTERNS = [
  /require\s*\(\s*['"]child_process['"]\s*\)/i,
  /\bchild_process\b/i,
  /require\s*\(\s*['"]fs['"]\s*\)/i,
  /\bprocess\.(exit|kill)\b/i,
  /\beval\s*\(/i,
  /\bFunction\s*\(/i,
  /\bexec(Sync)?\s*\(/i,
  /\bspawn(Sync)?\s*\(/i,
  /\bunlinkSync\s*\(/i,
  /\brmSync\s*\(/i,
  /\bwriteFileSync\s*\(/i,
]

// Unsafe constructs inside `ruby -e "..."`.
const RUBY_DYNAMIC_CODE_PATTERNS = [
  /\bsystem\s*\(/i,
  /\bexec\s*\(/i,
  /\bIO\.popen\b/i,
  /\bOpen3\b/i,
  /\bFileUtils\.rm/i,
  /\beval\s*\(/i,
  /`[^`]+`/,
  /%x[\(\[{]/,
]

// Unsafe constructs inside `php -r "..."`.
const PHP_DYNAMIC_CODE_PATTERNS = [
  /\b(shell_exec|exec|system|passthru|popen|proc_open)\s*\(/i,
  /\b(eval|assert)\s*\(/i,
  /\b(unlink|rmdir|file_put_contents)\s*\(/i,
  /`[^`]+`/,
]

// Packages that npx should not be allowed to fetch & execute.
const NPX_BLOCKED_PACKAGES = new Set([
  'rimraf', 'del-cli', 'shx', 'shelljs', 'ssh2', 'child_process', 'execa',
  'open', 'kill-port', 'systeminformation', 'nodemailer', 'portfinder',
])

// npx 显式安全包白名单（P0-C2）：npx 会下载并执行任意包，仅放行常见
// 开发工具与官方 MCP server（market.js 里的 @modelcontextprotocol/* 全家
// + 任务用例中的 tsx/vitest 等）。不在清单内的一律拒绝。
const NPX_ALLOWED_PACKAGES = new Set([
  'tsx', 'vitest', 'jest', 'eslint', 'prettier', 'typescript', 'tsc',
  'create-next-app', 'create-vite', 'create-react-app', 'create-expo-app',
  'http-server', 'serve', 'nodemon', 'cross-env',
  'inspect', // @modelcontextprotocol/inspector 的 bin 名
])
// 作用域整体放行：官方 MCP server 系列（filesystem/github/postgres/puppeteer/
// memory/everything/sequential-thinking…）。
const NPX_ALLOWED_SCOPES = new Set(['@modelcontextprotocol'])

function tokenizeCommand(cmd) {
  const tokens = []
  let current = '', inQuote = false, quoteChar = ''
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]
    if (inQuote) {
      current += ch
      if (ch === quoteChar && cmd[i - 1] !== '\\') inQuote = false
    } else if (ch === '"' || ch === "'") {
      inQuote = true; quoteChar = ch; current += ch
    } else if (/\s/.test(ch)) {
      if (current.trim()) tokens.push(current.trim())
      current = ''
    } else { current += ch }
  }
  if (current.trim()) tokens.push(current.trim())
  return tokens
}

// Return the inline-code argument following a flag like -c / -e / --eval.
function findCodeArg(args, flags) {
  for (let i = 0; i < args.length; i++) {
    if (flags.includes(args[i])) return i + 1 < args.length ? args[i + 1] : null
  }
  return null
}

// Extract the package name npx would install/run (first non-flag arg).
// Returns { full, bare, scope }: full 保留作用域（@scope/name），bare 是去
// 作用域去版本号的短名（与 bin 名一致的常见形态）。
function findNpxPackage(args) {
  for (const a of args) {
    if (!a || a.startsWith('-')) continue
    const full = a.split('@').length > 2 || a.startsWith('@')
      ? a.replace(/@[^/@]*$/, '').toLowerCase() // @scope/name@ver → @scope/name
      : a.split('@')[0].toLowerCase()
    const bare = full.replace(/^@[^/]+\//, '')
    const scope = full.startsWith('@') ? full.split('/')[0] : ''
    return { full, bare: bare || null, scope: scope || null }
  }
  return null
}

// Known wrapper flags that consume a separate following value token.
const WRAPPER_VALUE_FLAGS = new Set([
  '--project', '--directory', '--python', '--with', '--with-requirements',
  '--with-editable', '--group', '--extra', '--index-url', '--find-links',
  '--env-file', '--config-file', '--filter', '-C', '-p', '-f',
])

// Extra review applied to whitelisted commands. Keeps the whitelist itself
// unchanged while rejecting dangerous flag/argument combinations.
function checkCommandParams(cmd, base, _depth = 0) {
  if (_depth > 3) return { ok: false, reason: '命令被拒绝：包装命令嵌套过深' }
  const low = path.basename(String(base || '')).replace(/\.(exe|cmd|bat|com|ps1)$/i, '').toLowerCase()
  let tokens
  let args

  // Language pack dangerous publish/upload/deploy/yank patterns — only applied when
  // the leading command belongs to that pattern's command set (avoids blocking
  // benign searches like `git log --grep="npm publish"`).
  for (const p of getAllDangerousPatterns()) {
    const applies = Array.isArray(p.commands) && p.commands.length > 0
      ? p.commands.includes(low)
      : true
    if (applies && p.re.test(cmd)) return { ok: false, reason: `命令被拒绝：${p.msg}` }
  }

  // Recursive validation for proxy/wrapper commands (e.g. `uv run`, `poetry run`, `pnpm exec`).
  const wrapperRule = getAllWrappers()[low]
  if (wrapperRule && Array.isArray(wrapperRule.subcommandPrefix) && wrapperRule.subcommandPrefix.length > 0) {
    tokens = tokens || tokenizeCommand(cmd)
    args = args || tokens.slice(1)
    const subSet = new Set(wrapperRule.subcommandPrefix.map((p) => String(p).toLowerCase()))
    // Skip global flags (and known value-taking global flags) to find the subcommand.
    let subPos = -1
    for (let i = 0; i < args.length; i++) {
      const tok = args[i]
      if (tok === '--') break
      if (tok.startsWith('-')) {
        if (!tok.includes('=') && WRAPPER_VALUE_FLAGS.has(tok)) i++
        continue
      }
      if (subSet.has(tok.toLowerCase())) subPos = i
      break
    }
    if (subPos >= 0) {
      let targetIdx = -1
      for (let i = subPos + 1; i < args.length; i++) {
        const tok = args[i]
        if (tok === '--') {
          if (i + 1 < args.length) targetIdx = i + 1
          break
        }
        if (tok.startsWith('-')) {
          if (!tok.includes('=') && WRAPPER_VALUE_FLAGS.has(tok)) i++
          continue
        }
        targetIdx = i
        break
      }
      if (targetIdx < 0) {
        return { ok: false, reason: `命令被拒绝：${low} ${args[subPos]} 缺少目标命令` }
      }
      const rawTarget = args[targetIdx].replace(/^["']|["']$/g, '')
      const targetBase = path.basename(rawTarget).replace(/\.(exe|cmd|bat|com|ps1)$/i, '').toLowerCase()
      const allowed = new Set((wrapperRule.allowedTargets || []).map((t) => String(t).toLowerCase()))
      if (!allowed.has(targetBase)) {
        return { ok: false, reason: `命令被拒绝：${low} ${args[subPos]} 不允许调用 ${rawTarget}` }
      }
      const innerCmd = [targetBase, ...args.slice(targetIdx + 1)].join(' ')
      for (const re of BLOCKED_COMMAND_PATTERNS) {
        if (re.test(innerCmd)) return { ok: false, reason: `命令被拒绝：命中沙箱危险命令模式（${innerCmd.slice(0, 80)}）` }
      }
      const innerGuard = checkCommandParams(innerCmd, targetBase, _depth + 1)
      if (!innerGuard.ok) return innerGuard
    }
  }

  if (low === 'git') {
    for (const p of GIT_DANGEROUS_PATTERNS) {
      if (p.re.test(cmd)) return { ok: false, reason: `命令被拒绝：${p.msg}` }
    }
  }

  if (low === 'python' || low === 'python3' || low === 'py') {
    tokens = tokens || tokenizeCommand(cmd)
    args = args || tokens.slice(1)
    const codeArg = findCodeArg(args, ['-c', '--command'])
    if (codeArg != null) {
      for (const re of PYTHON_DYNAMIC_CODE_PATTERNS) {
        if (re.test(codeArg)) return { ok: false, reason: '命令被拒绝：python -c 内联代码包含不安全调用（os.system/eval 等），已被沙箱拦截' }
      }
    }
  }

  if (low === 'node') {
    tokens = tokens || tokenizeCommand(cmd)
    args = args || tokens.slice(1)
    const codeArg = findCodeArg(args, ['-e', '--eval'])
    if (codeArg != null) {
      for (const re of NODE_DYNAMIC_CODE_PATTERNS) {
        if (re.test(codeArg)) return { ok: false, reason: '命令被拒绝：node -e 内联代码包含不安全调用（child_process/写文件等），已被沙箱拦截' }
      }
    }
  }

  if (low === 'ruby') {
    tokens = tokens || tokenizeCommand(cmd)
    args = args || tokens.slice(1)
    const codeArg = findCodeArg(args, ['-e'])
    if (codeArg != null) {
      for (const re of RUBY_DYNAMIC_CODE_PATTERNS) {
        if (re.test(codeArg)) return { ok: false, reason: '命令被拒绝：ruby -e 内联代码包含不安全调用（system/exec/eval 等），已被沙箱拦截' }
      }
    }
  }

  if (low === 'php') {
    tokens = tokens || tokenizeCommand(cmd)
    args = args || tokens.slice(1)
    const codeArg = findCodeArg(args, ['-r'])
    if (codeArg != null) {
      for (const re of PHP_DYNAMIC_CODE_PATTERNS) {
        if (re.test(codeArg)) return { ok: false, reason: '命令被拒绝：php -r 内联代码包含不安全调用（system/shell_exec/eval 等），已被沙箱拦截' }
      }
    }
  }

  if (low === 'npx') {
    tokens = tokens || tokenizeCommand(cmd)
    args = args || tokens.slice(1)
    const pkg = findNpxPackage(args)
    if (pkg) {
      if (pkg.bare && NPX_BLOCKED_PACKAGES.has(pkg.bare)) {
        return { ok: false, reason: `命令被拒绝：npx 包 ${pkg.full} 在禁止清单中（可执行任意破坏性操作）` }
      }
      const scopeOk = pkg.scope && NPX_ALLOWED_SCOPES.has(pkg.scope)
      const nameOk = (pkg.full && NPX_ALLOWED_PACKAGES.has(pkg.full)) ||
        (pkg.bare && NPX_ALLOWED_PACKAGES.has(pkg.bare))
      if (!scopeOk && !nameOk) {
        return { ok: false, reason: `命令被拒绝：npx 仅允许白名单包（@modelcontextprotocol/*、tsx、vitest、eslint 等常用开发工具），${pkg.full} 不在白名单内。如确需运行请让用户手动执行` }
      }
    }
  }

  return { ok: true }
}

// checkCommand（P0-C2 反转）：白名单默认拒绝。
//   1. `&` `|` `;` 拼接的多段命令逐段校验（引号内的分隔符不算）；
//   2. 每段先过危险模式黑名单（可解释），再要求首词命中白名单，最后过
//      该命令的细粒度参数检查（git -f / python -c / node -e / npx 包）；
//   3. 任何一段不通过即整体拒绝。certutil/mshta/bitsadmin 等 LOLBAS 因
//      不在白名单被默认拒绝。
function checkCommand(cmd) {
  const c = String(cmd || '')
  if (!c.trim()) return { ok: false, reason: '命令为空' }
  const segments = splitCommandSegments(c)
  for (const seg of segments) {
    for (const re of BLOCKED_COMMAND_PATTERNS) {
      if (re.test(seg)) return { ok: false, reason: `命令被拒绝：命中沙箱危险命令模式（${seg.slice(0, 80)}）` }
    }
    if (!isWhitelistedCommand(seg)) {
      const first = seg.split(/\s+/)[0]
      return { ok: false, reason: `命令被拒绝：${first} 不在沙箱命令白名单内（默认拒绝，仅放行常见开发命令）。如确需运行请让用户手动执行或请求用户批准` }
    }
    const guard = checkCommandParams(seg, seg.split(/\s+/)[0])
    if (!guard.ok) return guard
  }
  return { ok: true }
}

function isSandboxExecutorEnabled(db) {
  if (!db || typeof db.getSetting !== 'function') return false
  try { const val = db.getSetting('sandbox_executor_enabled'); return val === 'true' || val === true || val === '1' } catch { return false }
}

async function runInSandboxExecutor(command, opts = {}) {
  const { db, ...executorOpts } = opts
  if (!isSandboxExecutorEnabled(db)) {
    const result = checkCommand(command)
    if (!result.ok) return { ok: false, stdout: '', stderr: result.reason, exitCode: null }
    return { ok: true, stdout: '', stderr: 'sandbox executor disabled', exitCode: null }
  }
  try {
    const sandboxExecutor = require('./sandboxExecutor')
    return await sandboxExecutor.runInSandbox(command, executorOpts)
  } catch (err) { return { ok: false, stdout: '', stderr: 'sandbox error: ' + err.message, exitCode: null } }
}

module.exports = { getWorkspaceRoot, getOriginalWorkspaceRoot, setWorkspaceRoot, setActiveProjectRoot, getActiveProjectRoot, setWorkspaceRootForSession, setShadowOrigin, clearSessionWorkspaces, isDangerousRoot, isSystemCriticalDir, isForbiddenCwd, getExplicitSessionCwd, resolveRoamingPath, isInsideWorkspace, resolveInside, checkWritePath, checkCommand, isWhitelistedCommand, isSandboxExecutorEnabled, runInSandboxExecutor, hasUnsafeWindowsPrefix, hasDangerousExtension, isReparsePoint, isSensitivePath, isAuthorizedWorkspace, isWorkspaceTrusted, _isWorkspaceRootEnforced: (sid) => _workspaceRoot !== null || (sid != null && _sessionWorkspaces.has(sid)), _hasSessionWorkspace: (sid) => _sessionWorkspaces.has(sid), _isShadowActive: (sid) => sid != null && _sessionShadowOrigins.has(sid), DANGEROUS_EXTENSIONS, NPX_ALLOWED_PACKAGES, NPX_ALLOWED_SCOPES, NPX_BLOCKED_PACKAGES }