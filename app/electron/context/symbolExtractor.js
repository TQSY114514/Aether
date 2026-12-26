// ───────────────────────────────────────────────────────────────────────────
// Symbol Extractor — parses source files to extract imports, exports,
// classes, and function declarations.
// ───────────────────────────────────────────────────────────────────────────

const fs = require('fs')

const JS_TS_EXTS = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs'])
const PY_EXTS = new Set(['.py'])
const RUST_EXTS = new Set(['.rs'])
const GO_EXTS = new Set(['.go'])
const JAVA_EXTS = new Set(['.java', '.kt'])
const C_EXTS = new Set(['.c', '.h', '.cpp', '.cc', '.cxx', '.hpp', '.hxx', '.hh'])
const CS_EXTS = new Set(['.cs'])
const PHP_EXTS = new Set(['.php'])
const RUBY_EXTS = new Set(['.rb'])

/**
 * Extract symbols from a single file.
 * @param {string} filePath - Absolute path.
 * @param {string} content - File contents.
 * @returns {{ path: string, imports: string[], exports: string[], symbols: string[], symbolLocs: Array<{ name: string, locStart: number, locEnd: number }>, language: string } | null}
 */
function extractFile(filePath, content) {
  const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase()
  const lang = detectLanguage(ext)

  if (JS_TS_EXTS.has(ext)) return extractJS(content, filePath, lang)
  if (PY_EXTS.has(ext)) return extractPY(content, filePath, lang)
  if (RUST_EXTS.has(ext)) return extractRust(content, filePath, lang)
  if (GO_EXTS.has(ext)) return extractGo(content, filePath, lang)
  if (JAVA_EXTS.has(ext)) return extractJava(content, filePath, lang)
  if (C_EXTS.has(ext)) return extractC(content, filePath, lang)
  if (CS_EXTS.has(ext)) return extractCSharp(content, filePath, lang)
  if (PHP_EXTS.has(ext)) return extractPHP(content, filePath, lang)
  if (RUBY_EXTS.has(ext)) return extractRuby(content, filePath, lang)
  return null
}

function detectLanguage(ext) {
  if (JS_TS_EXTS.has(ext)) return 'javascript'
  if (PY_EXTS.has(ext)) return 'python'
  if (RUST_EXTS.has(ext)) return 'rust'
  if (GO_EXTS.has(ext)) return 'go'
  if (JAVA_EXTS.has(ext)) return ext === '.kt' ? 'kotlin' : 'java'
  if (C_EXTS.has(ext)) return (ext === '.c' || ext === '.h') ? 'c' : 'cpp'
  if (CS_EXTS.has(ext)) return 'csharp'
  if (PHP_EXTS.has(ext)) return 'php'
  if (RUBY_EXTS.has(ext)) return 'ruby'
  return ext.slice(1)
}

function extractJS(content, filePath, lang) {
  const imports = []
  const exports = []
  const symbols = []
  const symbolLocs = []
  const lines = content.split('\n')

  // Find the 1-based line of the closing brace that balances the block opened at
  // or after (openLineIdx, startCol). Falls back to the opening line when no
  // brace is found (e.g. a brace-less declaration).
  const findEndLine = (openLineIdx, startCol) => {
    let depth = 0
    let opened = false
    for (let i = openLineIdx; i < lines.length; i++) {
      const line = lines[i]
      for (let c = i === openLineIdx ? startCol : 0; c < line.length; c++) {
        const ch = line[c]
        if (ch === '{') { depth++; opened = true }
        else if (ch === '}') { depth--; if (opened && depth === 0) return i + 1 }
      }
    }
    return openLineIdx + 1
  }

  // Record a symbol with its declaration line and (brace-balanced) end line,
  // keeping symbols and symbolLocs in lockstep order.
  const addSymbol = (name, openLineIdx, openCol) => {
    symbols.push(name)
    symbolLocs.push({ name, locStart: openLineIdx + 1, locEnd: findEndLine(openLineIdx, openCol) })
  }

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]
    const trimmed = line.trim()
    // import X from '...'
    const importM = trimmed.match(/^import\s+(?:\{([^}]+)\}|\*\s+as\s+\w+|(\w+))?\s*(?:,\s*\{([^}]+)\})?\s+from\s+['"]([^'"]+)['"]/)
    if (importM) {
      const source = importM[4]
      if (source && !source.startsWith('.') && !source.startsWith('/')) {
        imports.push(source.split('/')[0])
      } else if (source) {
        imports.push(source)
      }
    }
    // export { X, Y } / export default
    if (/^export\s+/.test(trimmed)) {
      const namedM = trimmed.match(/^export\s+\{([^}]+)\}/)
      if (namedM) {
        for (const n of namedM[1].split(',')) {
          const name = n.trim().split(/\s+as\s+/)[0].trim()
          if (name) exports.push(name)
        }
      }
      if (trimmed.includes('export default')) exports.push('__default__')
    }
    // interface X { ... } / type X = ... / enum X { ... }
    const tsTypeM = trimmed.match(/^(?:export\s+)?(?:declare\s+)?(?:interface|type|enum)\s+(\w+)/)
    if (tsTypeM) {
      const openCol = line.lastIndexOf('{')
      if (openCol === -1 && /^type\s+/i.test(trimmed.replace(/^(?:export\s+)?(?:declare\s+)?/, ''))) {
        symbols.push(tsTypeM[1])
        symbolLocs.push({ name: tsTypeM[1], locStart: idx + 1, locEnd: idx + 1 })
      } else {
        addSymbol(tsTypeM[1], idx, openCol === -1 ? 0 : openCol)
      }
      continue
    }
    // class X { ... } — may span multiple lines
    const classM = trimmed.match(/^(?:export\s+)?(?:default\s+)?class\s+(\w+)/)
    if (classM) {
      const openCol = line.lastIndexOf('{')
      addSymbol(classM[1], idx, openCol === -1 ? 0 : openCol)
      continue
    }
    // function X(...) { ... } — may span multiple lines
    const fnM = trimmed.match(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*(\*?\s*\w+)/)
    if (fnM) {
      const fnName = fnM[1].replace(/^\*\s*/, '')
      const openCol = line.lastIndexOf('{')
      addSymbol(fnName, idx, openCol === -1 ? 0 : openCol)
      continue
    }
    // const X = (...) => { ... } — arrow-function assignment or function expression
    const arrowM = trimmed.match(/^(?:export\s+)?(?:const|let|var)\s+(\w+)\s*[:=].*(?:=>|function)/)
    if (arrowM) {
      const openCol = line.lastIndexOf('{')
      addSymbol(arrowM[1], idx, openCol === -1 ? 0 : openCol)
      continue
    }
  }

  return { path: filePath, imports, exports, symbols, symbolLocs, language: lang }
}

function extractPY(content, filePath, lang) {
  const imports = []
  const exports = []
  const symbols = []
  const symbolLocs = []
  const lines = content.split('\n')

  for (let idx = 0; idx < lines.length; idx++) {
    const trimmed = lines[idx].trim()
    const importM = trimmed.match(/^(?:from\s+([\w.]+)\s+import|import\s+(?:[\w.]+\s+as\s+)?(\w+))/)
    if (importM) {
      const mod = importM[1] || importM[2]
      if (mod && !mod.startsWith('.')) imports.push(mod.split('.')[0])
      else if (mod) imports.push(mod)
    }
    const classM = trimmed.match(/^class\s+(\w+)/)
    if (classM) { symbols.push(classM[1]); symbolLocs.push({ name: classM[1], locStart: idx + 1, locEnd: idx + 1 }) }
    const fnM = trimmed.match(/^(?:async\s+)?def\s+(\w+)/)
    if (fnM) { symbols.push(fnM[1]); symbolLocs.push({ name: fnM[1], locStart: idx + 1, locEnd: idx + 1 }) }
    if (trimmed.includes('__all__')) {
      const allM = trimmed.match(/\[([^\]]+)\]/)
      if (allM) {
        for (const n of allM[1].split(',')) {
          const name = n.trim().replace(/['"]/g, '')
          if (name) exports.push(name)
        }
      }
    }
  }

  return { path: filePath, imports, exports, symbols, symbolLocs, language: lang }
}

function extractRust(content, filePath, lang) {
  const imports = []
  const symbols = []
  const symbolLocs = []
  const lines = content.split('\n')
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]
    const m = line.match(/^\s*use\s+([\w:]+)/)
    if (m) imports.push(m[1].split(':')[0])
    const cm = line.match(/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+(\w+)/)
    if (cm) { symbols.push(cm[1]); symbolLocs.push({ name: cm[1], locStart: idx + 1, locEnd: idx + 1 }) }
    const sm = line.match(/^\s*(?:pub(?:\([^)]*\))?\s+)?struct\s+(\w+)/)
    if (sm) { symbols.push(sm[1]); symbolLocs.push({ name: sm[1], locStart: idx + 1, locEnd: idx + 1 }) }
    const tm = line.match(/^\s*(?:pub(?:\([^)]*\))?\s+)?trait\s+(\w+)/)
    if (tm) { symbols.push(tm[1]); symbolLocs.push({ name: tm[1], locStart: idx + 1, locEnd: idx + 1 }) }
  }
  return { path: filePath, imports, exports: [], symbols, symbolLocs, language: lang }
}

function extractGo(content, filePath, lang) {
  const imports = []
  const symbols = []
  const symbolLocs = []
  const lines = content.split('\n')
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]
    const m = line.match(/^import\s+"([^"]+)"/)
    if (m) imports.push(m[1])
    const fm = line.match(/^func\s+(?:\([^)]+\)\s+)?(\w+)/)
    if (fm) { symbols.push(fm[1]); symbolLocs.push({ name: fm[1], locStart: idx + 1, locEnd: idx + 1 }) }
    const tm = line.match(/^type\s+(\w+)\s+(?:struct|interface|map|chan)/)
    if (tm) { symbols.push(tm[1]); symbolLocs.push({ name: tm[1], locStart: idx + 1, locEnd: idx + 1 }) }
  }
  return { path: filePath, imports, exports: [], symbols, symbolLocs, language: lang }
}

function extractJava(content, filePath, lang) {
  const imports = []
  const symbols = []
  const symbolLocs = []
  const lines = content.split('\n')
  const javaSkip = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'new', 'super', 'this', 'throw', 'synchronized', 'else', 'try', 'case', 'yield', 'assert', 'do'])
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]
    const m = line.match(/^\s*import\s+(?:static\s+)?([\w.]+)/)
    if (m) imports.push(m[1].split('.').pop() || m[1])
    const cm = line.match(/^\s*(?:(?:public|private|protected)\s+)?(?:abstract\s+|final\s+|static\s+)*(?:class|interface|enum|record)\s+(\w+)/)
    if (cm) { symbols.push(cm[1]); symbolLocs.push({ name: cm[1], locStart: idx + 1, locEnd: idx + 1 }); continue }
    const mm = line.match(/^\s*(?:(?:public|private|protected)\s+)?(?:(?:static|final|abstract|synchronized|default|native)\s+)*([\w<>\[\]]+)\s+(\w+)\s*\(/)
    if (mm && !javaSkip.has(mm[1]) && !javaSkip.has(mm[2])) {
      symbols.push(mm[2])
      symbolLocs.push({ name: mm[2], locStart: idx + 1, locEnd: idx + 1 })
    }
  }
  return { path: filePath, imports, exports: [], symbols, symbolLocs, language: lang }
}

function extractC(content, filePath, lang) {
  const imports = []
  const symbols = []
  const symbolLocs = []
  const lines = content.split('\n')
  // class/struct/enum/union/namespace declarations.
  const TYPE_RE = /^\s*(?:typedef\s+)?(?:class|struct|enum(?:\s+class)?|union|namespace)\s+(\w+)/
  // Function definitions: leading type/template tokens, a name, then a `(...)` list
  // and an opening brace. Keyword-led control statements are excluded.
  const FN_RE = /^\s*(?!if\b|for\b|while\b|switch\b|return\b|else\b|do\b|case\b|catch\b|sizeof\b)[\w:<>,*&\s~]+\b(\w+)\s*\([^;{}]*\)\s*(?:const\s*)?(?:noexcept\s*)?\{/
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]
    const im = line.match(/^\s*#\s*include\s*[<"]([^>"]+)[>"]/)
    if (im) imports.push(im[1])
    const tm = line.match(TYPE_RE)
    if (tm) { symbols.push(tm[1]); symbolLocs.push({ name: tm[1], locStart: idx + 1, locEnd: idx + 1 }); continue }
    const fm = line.match(FN_RE)
    if (fm) { symbols.push(fm[1]); symbolLocs.push({ name: fm[1], locStart: idx + 1, locEnd: idx + 1 }) }
  }
  return { path: filePath, imports, exports: [], symbols, symbolLocs, language: lang }
}

function extractCSharp(content, filePath, lang) {
  const imports = []
  const symbols = []
  const symbolLocs = []
  const lines = content.split('\n')
  const TYPE_RE = /^\s*(?:(?:public|private|protected|internal|static|abstract|sealed|partial|readonly)\s+)*(?:class|interface|struct|enum|record)\s+(\w+)/
  const FN_RE = /^\s*(?:public|private|protected|internal|static|virtual|override|abstract|async|sealed|extern|unsafe|partial|new)\s+[\w<>\[\],?.]+\s+(\w+)\s*\(/
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]
    const im = line.match(/^\s*using\s+(?:static\s+)?([\w.]+)\s*;/)
    if (im) imports.push(im[1].split('.')[0])
    const tm = line.match(TYPE_RE)
    if (tm) { symbols.push(tm[1]); symbolLocs.push({ name: tm[1], locStart: idx + 1, locEnd: idx + 1 }); continue }
    const fm = line.match(FN_RE)
    if (fm) { symbols.push(fm[1]); symbolLocs.push({ name: fm[1], locStart: idx + 1, locEnd: idx + 1 }) }
  }
  return { path: filePath, imports, exports: [], symbols, symbolLocs, language: lang }
}

function extractPHP(content, filePath, lang) {
  const imports = []
  const symbols = []
  const symbolLocs = []
  const lines = content.split('\n')
  const TYPE_RE = /^\s*(?:abstract\s+|final\s+)?(?:class|interface|trait|enum)\s+(\w+)/
  const FN_RE = /^\s*(?:(?:public|private|protected|static|final|abstract)\s+)*function\s+(\w+)/
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]
    const im = line.match(/^\s*use\s+([\w\\]+)\s*;/)
    if (im) imports.push(im[1].split('\\').pop())
    const tm = line.match(TYPE_RE)
    if (tm) { symbols.push(tm[1]); symbolLocs.push({ name: tm[1], locStart: idx + 1, locEnd: idx + 1 }); continue }
    const fm = line.match(FN_RE)
    if (fm) { symbols.push(fm[1]); symbolLocs.push({ name: fm[1], locStart: idx + 1, locEnd: idx + 1 }) }
  }
  return { path: filePath, imports, exports: [], symbols, symbolLocs, language: lang }
}

function extractRuby(content, filePath, lang) {
  const imports = []
  const symbols = []
  const symbolLocs = []
  const lines = content.split('\n')
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]
    const im = line.match(/^\s*require(?:_relative)?\s+['"]([^'"]+)['"]/)
    if (im) imports.push(im[1])
    const tm = line.match(/^\s*(?:class|module)\s+([\w:]+)/)
    if (tm) { symbols.push(tm[1]); symbolLocs.push({ name: tm[1], locStart: idx + 1, locEnd: idx + 1 }) }
    const fm = line.match(/^\s*def\s+(?:self\.)?([\w?!=]+)/)
    if (fm) { symbols.push(fm[1]); symbolLocs.push({ name: fm[1], locStart: idx + 1, locEnd: idx + 1 }) }
  }
  return { path: filePath, imports, exports: [], symbols, symbolLocs, language: lang }
}

/**
 * Extract symbols from multiple files.
 * Reads each file's content from disk (fileScanner only returns metadata).
 */
async function extractBatch(files) {
  const results = []
  for (const f of files) {
    let content = ''
    try {
      content = fs.readFileSync(f.absPath, 'utf-8')
    } catch {
      continue // unreadable file — skip
    }
    const extracted = extractFile(f.absPath, content)
    if (extracted) results.push(extracted)
  }
  return results
}

module.exports = { extractFile, extractBatch }
