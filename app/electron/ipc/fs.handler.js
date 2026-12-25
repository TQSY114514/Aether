const fs = require('fs')
const fsp = require('fs/promises')
const path = require('path')
const crypto = require('crypto')
const {
  getWorkspaceRoot,
  getOriginalWorkspaceRoot,
  resolveRoamingPath,
  isForbiddenCwd,
  isDangerousRoot,
  isSystemCriticalDir,
  isSensitivePath,
  hasUnsafeWindowsPrefix,
  hasDangerousExtension,
  isReparsePoint,
  getExplicitSessionCwd,
} = require('../tools/sandbox')

const MAX_ENTRIES = 500
const SKIP = new Set(['.git', 'node_modules'])
const DEFAULT_MAX_READ_BYTES = 512 * 1024 // 512 KB
const HARD_MAX_READ_BYTES = 5 * 1024 * 1024 // 5 MB
const HARD_MAX_WRITE_BYTES = 10 * 1024 * 1024 // 10 MB
const BINARY_CHECK_BYTES = 8192

const SECRET_DATA_EXTS = new Set([
  '', '.json', '.jsonc', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf',
  '.xml', '.txt', '.properties', '.env', '.csv', '.dat', '.db', '.sqlite',
])

const LANG_BY_EXT = {
  '.ts': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.jsx': 'jsx',
  '.json': 'json',
  '.jsonc': 'json',
  '.md': 'markdown',
  '.mdx': 'markdown',
  '.html': 'html',
  '.htm': 'html',
  '.css': 'css',
  '.scss': 'scss',
  '.sass': 'sass',
  '.less': 'less',
  '.svg': 'svg',
  '.xml': 'xml',
  '.csv': 'csv',
  '.tsv': 'csv',
  '.py': 'python',
  '.rs': 'rust',
  '.go': 'go',
  '.java': 'java',
  '.kt': 'kotlin',
  '.kts': 'kotlin',
  '.c': 'c',
  '.h': 'c',
  '.cpp': 'cpp',
  '.cc': 'cpp',
  '.cxx': 'cpp',
  '.hpp': 'cpp',
  '.cs': 'csharp',
  '.rb': 'ruby',
  '.php': 'php',
  '.swift': 'swift',
  '.sh': 'bash',
  '.bash': 'bash',
  '.zsh': 'bash',
  '.ps1': 'powershell',
  '.bat': 'batch',
  '.cmd': 'batch',
  '.yml': 'yaml',
  '.yaml': 'yaml',
  '.toml': 'toml',
  '.ini': 'ini',
  '.sql': 'sql',
  '.graphql': 'graphql',
  '.gql': 'graphql',
  '.vue': 'vue',
  '.svelte': 'svelte',
  '.dockerfile': 'dockerfile',
  '.txt': 'plaintext',
  '.log': 'plaintext',
}

function detectLanguage(filePath) {
  const base = path.basename(String(filePath || '')).toLowerCase()
  if (base === 'dockerfile' || base.startsWith('dockerfile.')) return 'dockerfile'
  if (base === 'makefile' || base === 'gnumakefile') return 'makefile'
  const ext = path.extname(base)
  return LANG_BY_EXT[ext] || 'plaintext'
}

function isSecretFile(filePath) {
  const norm = String(filePath || '').replace(/\\/g, '/').toLowerCase()
  const base = path.basename(norm)
  if (!base) return false
  if (base === '.env' || base.startsWith('.env.')) return true
  if (
    base.endsWith('.pem') ||
    base.endsWith('.key') ||
    base.endsWith('.p12') ||
    base.endsWith('.pfx') ||
    base.endsWith('.jks') ||
    base.endsWith('.keystore') ||
    base.endsWith('.ppk') ||
    base.endsWith('.pkcs8')
  ) return true
  if (
    base === 'id_rsa' ||
    base.startsWith('id_rsa.') ||
    base === 'id_ed25519' ||
    base.startsWith('id_ed25519.') ||
    base === 'id_ecdsa' ||
    base.startsWith('id_ecdsa.') ||
    base === 'id_dsa' ||
    base.startsWith('id_dsa.')
  ) return true
  if (
    base === '.netrc' ||
    base === '.pypirc' ||
    base === '.npmrc' ||
    base === '.htpasswd' ||
    base === '.dockercfg' ||
    base === 'master.key' ||
    base === 'kubeconfig' ||
    base === 'authorized_keys'
  ) return true
  const segs = norm.split('/')
  if (segs.includes('.ssh') || segs.includes('.aws') || segs.includes('.gnupg')) return true
  if (segs.includes('.kube') && base === 'config') return true
  if (segs.includes('.docker') && base === 'config.json') return true
  const ext = path.extname(base)
  if (SECRET_DATA_EXTS.has(ext) && (base.includes('credential') || base.includes('secret'))) {
    return true
  }
  return false
}

function hasAetherDirSegment(p) {
  const segs = String(p || '').replace(/\\/g, '/').toLowerCase().split('/')
  return segs.includes('.aether')
}

function isPathInsideDir(parentDir, targetPath) {
  if (!parentDir || !targetPath) return false
  let realParent = path.resolve(parentDir)
  try {
    if (fs.existsSync(realParent)) realParent = fs.realpathSync(realParent)
  } catch {}
  const a = process.platform === 'win32' ? realParent.toLowerCase() : realParent
  const b = process.platform === 'win32' ? targetPath.toLowerCase() : targetPath
  const rel = path.relative(a, b)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel))
}

function resolveRoot(db, sessionId) {
  if (sessionId != null) {
    const explicit = getExplicitSessionCwd(db, sessionId)
    if (explicit) return explicit
  }
  return getWorkspaceRoot(sessionId)
}

function resolveCanonicalWriteTarget(absTarget) {
  let cur = absTarget
  const trailing = []
  while (!fs.existsSync(cur)) {
    if (isReparsePoint(cur)) {
      const err = new Error('symlink_blocked')
      err.code = 'ESYMLINK'
      throw err
    }
    const parent = path.dirname(cur)
    if (parent === cur) break
    trailing.unshift(path.basename(cur))
    cur = parent
  }
  const realAncestor = fs.realpathSync(cur)
  return trailing.length > 0 ? path.join(realAncestor, ...trailing) : realAncestor
}

function readBoundedFile(canonicalPath, maxBytes) {
  const stat = fs.statSync(canonicalPath)
  if (!stat.isFile()) {
    return { ok: false, error: 'not_a_file' }
  }
  const size = stat.size
  const toRead = Math.min(size, maxBytes)
  const buf = Buffer.alloc(toRead)
  let bytesRead = 0
  if (toRead > 0) {
    const fd = fs.openSync(canonicalPath, 'r')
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
  const sampleLen = Math.min(bytesRead, BINARY_CHECK_BYTES)
  const isBinary = buf.subarray(0, sampleLen).includes(0)
  const language = detectLanguage(canonicalPath)
  if (isBinary) {
    return { ok: true, size, truncated: false, binary: true, language }
  }
  const content = buf.toString('utf8', 0, bytesRead)
  return {
    ok: true,
    content,
    size,
    truncated: size > maxBytes,
    binary: false,
    language,
  }
}

function registerFsHandlers(ipcMain, db) {
  ipcMain.handle('fs:list-dir', async (_event, dir, sessionId) => {
    if (typeof dir !== 'string' || !dir.trim()) return { ok: false, error: 'invalid_dir' }
    const root = resolveRoot(db, sessionId) || process.cwd()
    const resolved = resolveRoamingPath(dir, root)
    if (!resolved || typeof resolved !== 'string') return { ok: false, error: 'unsafe_path' }
    if (isForbiddenCwd(resolved)) {
      return { ok: false, error: 'restricted_path' }
    }
    let canonicalDir
    try {
      canonicalDir = await fsp.realpath(resolved)
    } catch {
      return { ok: false, error: 'read_failed' }
    }
    if (isForbiddenCwd(canonicalDir)) {
      return { ok: false, error: 'restricted_path' }
    }
    let entries
    try {
      const dirents = await fsp.readdir(canonicalDir, { withFileTypes: true })
      entries = dirents
        .filter((d) => !SKIP.has(d.name))
        .map((d) => ({ name: d.name, isDir: d.isDirectory() }))
        .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1))
        .slice(0, MAX_ENTRIES)
    } catch {
      return { ok: false, error: 'read_failed' }
    }
    return { ok: true, dir: canonicalDir, entries }
  })

  ipcMain.handle('fs:read-file', async (_event, filePath, opts = {}) => {
    if (typeof filePath !== 'string' || !filePath.trim() || filePath.includes('\0')) {
      return { ok: false, error: 'invalid_path' }
    }
    if (opts != null && (typeof opts !== 'object' || Array.isArray(opts))) {
      return { ok: false, error: 'invalid_options' }
    }
    const options = opts || {}
    const sessionId = options.sessionId
    const rawMax = Number(options.maxBytes)
    const maxBytes = Number.isFinite(rawMax) && rawMax > 0
      ? Math.min(Math.floor(rawMax), HARD_MAX_READ_BYTES)
      : DEFAULT_MAX_READ_BYTES

    if (hasUnsafeWindowsPrefix(filePath)) {
      return { ok: false, error: 'unsafe_path' }
    }

    const root = resolveRoot(db, sessionId) || process.cwd()
    let realRoot
    try {
      realRoot = fs.realpathSync(root)
    } catch {
      realRoot = path.resolve(root)
    }

    const abs = path.isAbsolute(filePath)
      ? path.resolve(filePath)
      : path.resolve(realRoot, filePath)

    if (hasUnsafeWindowsPrefix(abs) || isDangerousRoot(abs) || isSystemCriticalDir(abs)) {
      return { ok: false, error: 'restricted_path' }
    }
    if (isSensitivePath(abs) || isSecretFile(abs)) {
      return { ok: false, error: 'sensitive_file' }
    }

    let canonical
    try {
      canonical = fs.realpathSync(abs)
    } catch (e) {
      return { ok: false, error: e && e.code === 'ENOENT' ? 'not_found' : 'read_failed' }
    }

    if (hasUnsafeWindowsPrefix(canonical) || isDangerousRoot(canonical) || isSystemCriticalDir(canonical)) {
      return { ok: false, error: 'restricted_path' }
    }
    if (isSensitivePath(canonical) || isSecretFile(canonical)) {
      return { ok: false, error: 'sensitive_file' }
    }

    const allowedRoots = [realRoot]
    try {
      const origRoot = getOriginalWorkspaceRoot(sessionId)
      if (origRoot && origRoot !== root) {
        allowedRoots.push(fs.existsSync(origRoot) ? fs.realpathSync(origRoot) : path.resolve(origRoot))
      }
    } catch {}

    if (!allowedRoots.some((r) => isPathInsideDir(r, canonical))) {
      return { ok: false, error: 'path_outside_workspace' }
    }

    try {
      return readBoundedFile(canonical, maxBytes)
    } catch (e) {
      return { ok: false, error: e?.message || 'read_failed' }
    }
  })

  ipcMain.handle('fs:write-file', async (_event, filePath, content, opts = {}) => {
    if (typeof filePath !== 'string' || !filePath.trim() || filePath.includes('\0')) {
      return { ok: false, error: 'invalid_path' }
    }
    if (typeof content !== 'string') {
      return { ok: false, error: 'invalid_content' }
    }
    if (Buffer.byteLength(content, 'utf8') > HARD_MAX_WRITE_BYTES) {
      return { ok: false, error: 'content_too_large' }
    }
    if (opts != null && (typeof opts !== 'object' || Array.isArray(opts))) {
      return { ok: false, error: 'invalid_options' }
    }
    const options = opts || {}
    const sessionId = options.sessionId

    if (hasUnsafeWindowsPrefix(filePath)) {
      return { ok: false, error: 'unsafe_path' }
    }
    if (hasDangerousExtension(filePath)) {
      return { ok: false, error: 'dangerous_extension' }
    }

    const root = resolveRoot(db, sessionId) || process.cwd()
    if (hasUnsafeWindowsPrefix(root) || isDangerousRoot(root) || isSystemCriticalDir(root) || isSensitivePath(root)) {
      return { ok: false, error: 'restricted_workspace' }
    }
    let realRoot
    try {
      realRoot = fs.realpathSync(root)
    } catch {
      return { ok: false, error: 'workspace_not_found' }
    }
    if (isDangerousRoot(realRoot) || isSystemCriticalDir(realRoot) || isSensitivePath(realRoot)) {
      return { ok: false, error: 'restricted_workspace' }
    }

    const abs = path.isAbsolute(filePath)
      ? path.resolve(filePath)
      : path.resolve(realRoot, filePath)

    if (hasUnsafeWindowsPrefix(abs) || isDangerousRoot(abs) || isSystemCriticalDir(abs)) {
      return { ok: false, error: 'restricted_path' }
    }
    if (isSensitivePath(abs) || isSecretFile(abs) || hasAetherDirSegment(abs)) {
      return { ok: false, error: 'sensitive_path' }
    }
    if (isReparsePoint(abs)) {
      return { ok: false, error: 'symlink_blocked' }
    }

    let canonicalTarget
    try {
      canonicalTarget = resolveCanonicalWriteTarget(abs)
    } catch (e) {
      return { ok: false, error: e && e.code === 'ESYMLINK' ? 'symlink_blocked' : 'invalid_path' }
    }

    if (
      hasUnsafeWindowsPrefix(canonicalTarget) ||
      isDangerousRoot(canonicalTarget) ||
      isSystemCriticalDir(canonicalTarget) ||
      isSensitivePath(canonicalTarget) ||
      isSecretFile(canonicalTarget) ||
      hasAetherDirSegment(canonicalTarget) ||
      hasDangerousExtension(canonicalTarget)
    ) {
      return { ok: false, error: 'sensitive_path' }
    }

    if (!isPathInsideDir(realRoot, canonicalTarget) || canonicalTarget === realRoot) {
      return { ok: false, error: 'path_outside_workspace' }
    }

    const parentDir = path.dirname(canonicalTarget)
    try {
      fs.mkdirSync(parentDir, { recursive: true })
      const realParent = fs.realpathSync(parentDir)
      if (!isPathInsideDir(realRoot, realParent)) {
        return { ok: false, error: 'path_outside_workspace' }
      }
      if (fs.existsSync(canonicalTarget)) {
        if (isReparsePoint(canonicalTarget)) {
          return { ok: false, error: 'symlink_blocked' }
        }
        const st = fs.statSync(canonicalTarget)
        if (!st.isFile()) {
          return { ok: false, error: 'not_a_file' }
        }
      }
      const tmpPath = path.join(
        realParent,
        `.aether-write-${process.pid}-${crypto.randomBytes(6).toString('hex')}.tmp`
      )
      try {
        fs.writeFileSync(tmpPath, content, { encoding: 'utf8', flag: 'wx' })
        fs.renameSync(tmpPath, canonicalTarget)
      } catch (writeErr) {
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath) } catch {}
        throw writeErr
      }
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e?.message || 'write_failed' }
    }
  })
}

module.exports = {
  registerFsHandlers,
  detectLanguage,
  isSecretFile,
  isPathInsideDir,
}