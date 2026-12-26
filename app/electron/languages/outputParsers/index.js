'use strict'

/**
 * Structured output parsers for test & lint runners across P0 languages.
 * Converts raw CLI output into `{ file, line, col, severity, message }[]`.
 * Zero-dependency, Electron-free plain CommonJS.
 */

const DEFAULT_MAX_ITEMS = 50

function normalizeSeverity(raw) {
  const s = String(raw || '').toLowerCase()
  if (s.includes('warn') || s === 'w') return 'warning'
  return 'error'
}

function makeItem(file, line, col, severity, message) {
  const f = String(file || '').trim().replace(/\\/g, '/')
  const ln = Number(line)
  if (!f || !Number.isFinite(ln) || ln <= 0) return null
  const c = col !== null && col !== undefined && col !== '' ? Number(col) : null
  const msg = String(message || '').trim().slice(0, 300)
  if (!msg) return null
  return {
    file: f,
    line: Math.floor(ln),
    col: c !== null && Number.isFinite(c) && c > 0 ? Math.floor(c) : null,
    severity: normalizeSeverity(severity),
    message: msg,
  }
}

/**
 * Parse raw lint/test stdout+stderr into normalized diagnostics.
 * @param {string} output
 * @param {string | null} [language] - Optional pack id hint ('node'|'python'|'go'|'rust'|'java').
 * @param {{ maxItems?: number }} [opts]
 * @returns {Array<{ file: string, line: number, col: number | null, severity: 'error' | 'warning', message: string }>}
 */
function parseDiagnostics(output, language = null, opts = {}) {
  const raw = String(output || '')
  if (!raw.trim()) return []

  const maxItems = typeof opts.maxItems === 'number' && opts.maxItems > 0
    ? Math.floor(opts.maxItems)
    : DEFAULT_MAX_ITEMS
  const lines = raw.split(/\r?\n/)
  const results = []
  const seen = new Set()
  const lang = language ? String(language).toLowerCase() : null

  const push = (item) => {
    if (!item || results.length >= maxItems) return
    const key = `${item.file}:${item.line}:${item.col || ''}:${item.message}`
    if (seen.has(key)) return
    seen.add(key)
    results.push(item)
  }

  let pendingRustHeader = null

  for (let i = 0; i < lines.length && results.length < maxItems; i++) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed) continue

    // Rust: `error[E0308]: mismatched types` followed by ` --> src/lib.rs:12:5`
    if (!lang || lang === 'rust') {
      const rustHdr = trimmed.match(/^(error|warning)(?:\[[^\]]+\])?:\s+(.+)$/i)
      if (rustHdr) {
        pendingRustHeader = { severity: rustHdr[1], message: rustHdr[2] }
        continue
      }
      const rustLoc = trimmed.match(/^-->\s+([^:\r\n]+):(\d+):(\d+)$/)
      if (rustLoc) {
        push(makeItem(
          rustLoc[1],
          rustLoc[2],
          rustLoc[3],
          pendingRustHeader?.severity || 'error',
          pendingRustHeader?.message || 'compiler diagnostic',
        ))
        pendingRustHeader = null
        continue
      }
    }

    // TypeScript paren form: `src/app.ts(12,34): error TS2322: ...`
    if (!lang || lang === 'node') {
      const tscParen = trimmed.match(/^([^(:\r\n]+(?:\.[a-zA-Z0-9]+))\((\d+),(\d+)\):\s*(error|warning)\s+(.+)$/i)
      if (tscParen) {
        push(makeItem(tscParen[1], tscParen[2], tscParen[3], tscParen[4], tscParen[5]))
        continue
      }
      const tscColon = trimmed.match(/^([^:\r\n]+(?:\.[a-zA-Z0-9]+)):(\d+):(\d+)\s*[-:]\s*(error|warning)\s+(.+)$/i)
      if (tscColon) {
        push(makeItem(tscColon[1], tscColon[2], tscColon[3], tscColon[4], tscColon[5]))
        continue
      }
    }

    // Python traceback: `File "path/to/file.py", line 12, in test_fn`
    if (!lang || lang === 'python') {
      const pyTb = trimmed.match(/^File\s+"([^"]+)",\s+line\s+(\d+)(?:,\s+in\s+(.+))?/)
      if (pyTb) {
        const nextLine = (lines[i + 1] || '').trim()
        const msg = pyTb[3] ? `in ${pyTb[3]}${nextLine ? `: ${nextLine}` : ''}` : (nextLine || 'traceback frame')
        push(makeItem(pyTb[1], pyTb[2], null, 'error', msg))
        continue
      }
      // ruff / flake8: `src/app.py:12:4: F401 'os' imported but unused`
      const pyLint = trimmed.match(/^([^:\r\n]+\.pyi?):(\d+):(\d+):\s+([A-Z]+\d+)\s+(.+)$/)
      if (pyLint) {
        const sev = pyLint[4].startsWith('W') ? 'warning' : 'error'
        push(makeItem(pyLint[1], pyLint[2], pyLint[3], sev, `${pyLint[4]} ${pyLint[5]}`))
        continue
      }
    }

    // Java Maven/Gradle: `[ERROR] /path/App.java:[12,5] message`
    if (!lang || lang === 'java') {
      const mvn = trimmed.match(/^\[(ERROR|WARNING)\]\s+([^:\r\n]+\.(?:java|kt)):(?:\[(\d+),(\d+)\]|(\d+))\s*:?\s*(.+)$/i)
      if (mvn) {
        push(makeItem(mvn[2], mvn[3] || mvn[5], mvn[4] || null, mvn[1], mvn[6]))
        continue
      }
    }

    // Go / generic `file.ext:line(:col)?: message` (exclude Windows drive letter colon)
    const generic = trimmed.match(/^((?:[A-Za-z]:[\\/])?[^:\r\n]+\.[a-zA-Z0-9]{1,8}):(\d+)(?::(\d+))?:\s*(.+)$/)
    if (generic) {
      const rawMsg = generic[4]
      const sev = /\bwarn(?:ing)?\b/i.test(rawMsg) ? 'warning' : 'error'
      push(makeItem(generic[1], generic[2], generic[3] || null, sev, rawMsg))
    }
  }

  return results
}

module.exports = {
  parseDiagnostics,
}
