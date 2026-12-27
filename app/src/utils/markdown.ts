// Lazy-load highlight.js: keep top 5 common languages eager for instant sync
// rendering, and dynamically import the remaining 18 languages on first encounter.

import hljsCore from 'highlight.js/lib/core'
import createDOMPurify from 'dompurify'
import { renderLinkIconHtml } from './linkIcons'
import js from 'highlight.js/lib/languages/javascript'
import ts from 'highlight.js/lib/languages/typescript'
import py from 'highlight.js/lib/languages/python'
import bash from 'highlight.js/lib/languages/bash'
import json from 'highlight.js/lib/languages/json'

// Register top-5 core languages eagerly so common blocks render immediately.
hljsCore.registerLanguage('javascript', js)
hljsCore.registerLanguage('typescript', ts)
hljsCore.registerLanguage('python', py)
hljsCore.registerLanguage('bash', bash)
hljsCore.registerLanguage('json', json)

const LANG_LOADERS: Record<string, () => Promise<{ default: any }>> = {
  yaml: () => import('highlight.js/lib/languages/yaml'),
  xml: () => import('highlight.js/lib/languages/xml'),
  css: () => import('highlight.js/lib/languages/css'),
  markdown: () => import('highlight.js/lib/languages/markdown'),
  sql: () => import('highlight.js/lib/languages/sql'),
  rust: () => import('highlight.js/lib/languages/rust'),
  go: () => import('highlight.js/lib/languages/go'),
  java: () => import('highlight.js/lib/languages/java'),
  cpp: () => import('highlight.js/lib/languages/cpp'),
  csharp: () => import('highlight.js/lib/languages/csharp'),
  php: () => import('highlight.js/lib/languages/php'),
  dockerfile: () => import('highlight.js/lib/languages/dockerfile'),
  diff: () => import('highlight.js/lib/languages/diff'),
  graphql: () => import('highlight.js/lib/languages/graphql'),
  ini: () => import('highlight.js/lib/languages/ini'),
  protobuf: () => import('highlight.js/lib/languages/protobuf'),
  lua: () => import('highlight.js/lib/languages/lua'),
  ruby: () => import('highlight.js/lib/languages/ruby'),
}
const _loadingLangs = new Map<string, Promise<void>>()

function ensureHljsLanguage(langId: string): boolean {
  if (!langId) return false
  if (hljsCore.getLanguage(langId)) return true
  const loader = LANG_LOADERS[langId]
  if (!loader) return false
  if (!_loadingLangs.has(langId)) {
    _loadingLangs.set(
      langId,
      loader()
        .then((mod) => {
          if (mod?.default && !hljsCore.getLanguage(langId)) {
            hljsCore.registerLanguage(langId, mod.default)
            _highlightVersion++
            notifyHighlightListeners()
          }
        })
        .catch(() => {
          _loadingLangs.delete(langId)
        })
    )
  }
  return false
}

// Some providers stream reasoning through native channel markers instead of the
// <think> family seen below in the adapter: `<|channel>thought ... <channel|>`.
// The adapter converts them during ingest for new turns; this strips leftovers
// from already-stored history (and any marker that slips through a stream cut)
// so the raw special tokens never reach the DOM.
const CHANNEL_PAIR_RE = /<\|channel>\s*(?:thought|analysis|reasoning|commentary)\b[\s\S]*?<channel\|>/gi
const CHANNEL_MARKER_RE = /<\|channel>\s*[a-zA-Z]*|<channel\|>/gi

export function stripChannelMarkers(text: string): string {
  if (!text) return text
  if (!/<\|channel>|<channel\|>/i.test(text)) return text
  return text.replace(CHANNEL_PAIR_RE, '').replace(CHANNEL_MARKER_RE, '')
}

let _hljs: typeof hljsCore | null = null
let _hljsLoading: Promise<void> | null = null
let _highlightVersion = 0
let _hljsCssLoaded = false
const _highlightListeners = new Set<() => void>()

function notifyHighlightListeners() {
  for (const cb of _highlightListeners) {
    try { cb() } catch {}
  }
}

export function subscribeHighlightReady(cb: () => void): () => void {
  _highlightListeners.add(cb)
  return () => { _highlightListeners.delete(cb) }
}

async function loadHljsCss() {
  if (_hljsCssLoaded) return
  await import('highlight.js/styles/atom-one-dark.css')
  _hljsCssLoaded = true
}

function loadHljs() {
  if (_hljs) return Promise.resolve()
  if (_hljsLoading) return _hljsLoading
  _hljsLoading = Promise.resolve().then(() => {
    _hljs = hljsCore
    _highlightVersion++
    return loadHljsCss()
  }).catch(() => { _hljsLoading = null })
  return _hljsLoading
}

// ─── LRU memoization ────────────────────────────────────────────────────────
// Cache up to MD_CACHE_SIZE rendered strings. The old single-slot cache only
// remembered the last input, so alternating between two messages re-parsed
// both on every render. LRU keeps hot messages cached.
const _mdCache = new Map<string, { html: string; version: number }>()
const MD_CACHE_SIZE = 512
const _tailCache = new Map<string, { html: string; version: number }>()
const MD_TAIL_CACHE_SIZE = 32

export function getHighlightVersion(): number {
  return _highlightVersion
}

/**
 * Split streaming markdown into immutable finalized top-level blocks and the active
 * trailing block so only the active tail is re-parsed on incoming tokens.
 * Respects fenced code blocks (``` / ~~~) and block math ($$).
 */
export function splitMarkdownBlocks(rawText: string): { committed: string[]; tail: string } {
  const text = stripChannelMarkers(rawText || '')
  if (!text) return { committed: [], tail: '' }

  const lines = text.split('\n')
  const blocks: string[] = []
  let buf: string[] = []
  let fenceChar: string | null = null
  let fenceLen = 0
  let inMath = false
  let pendingBreak = false

  const flushBlock = () => {
    const joined = buf.join('\n').trim()
    if (joined) blocks.push(joined)
    buf = []
    pendingBreak = false
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const trimmed = line.trim()

    if (!fenceChar && !inMath) {
      const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line)
      if (fenceMatch) {
        if (pendingBreak && buf.length > 0) flushBlock()
        pendingBreak = false
        fenceChar = fenceMatch[1][0]
        fenceLen = fenceMatch[1].length
        buf.push(line)
        continue
      }
      if (trimmed === '$$') {
        if (pendingBreak && buf.length > 0) flushBlock()
        pendingBreak = false
        inMath = true
        buf.push(line)
        continue
      }
      if (trimmed === '') {
        if (buf.length > 0) pendingBreak = true
        continue
      }
      if (pendingBreak) {
        flushBlock()
      }
      buf.push(line)
    } else if (fenceChar) {
      buf.push(line)
      const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`)
      if (closeRe.test(line)) {
        fenceChar = null
        fenceLen = 0
      }
    } else {
      // Inside block math $$ ... $$
      buf.push(line)
      if (trimmed === '$$') {
        inMath = false
      }
    }
  }

  const tailRaw = buf.join('\n')
  if (blocks.length === 0) {
    return { committed: [], tail: tailRaw }
  }
  return { committed: blocks, tail: tailRaw }
}

export function renderMarkdown(text: string): string {
  if (!text) return ''
  text = stripChannelMarkers(text)
  if (!text) return ''
  const cached = _mdCache.get(text)
  if (cached && cached.version === _highlightVersion) {
    _mdCache.delete(text)
    _mdCache.set(text, cached)
    return cached.html
  }
  const html = _hljs
    ? renderInner(text, _hljs, false)
    : (() => { const t = renderInner(text, null, false); loadHljs(); return t })()
  if (_mdCache.size >= MD_CACHE_SIZE) {
    _mdCache.delete(_mdCache.keys().next().value!)
  }
  _mdCache.set(text, { html, version: _highlightVersion })
  return html
}

/**
 * Lightweight renderer for the active streaming tail: skips hljs.highlightAuto
 * and does not pollute the persistent LRU message cache with transient deltas.
 */
export function renderMarkdownTail(text: string): string {
  if (!text) return ''
  const cleaned = stripChannelMarkers(text)
  if (!cleaned) return ''
  if (!_hljs) loadHljs()
  const cached = _tailCache.get(cleaned)
  if (cached && cached.version === _highlightVersion) {
    _tailCache.delete(cleaned)
    _tailCache.set(cleaned, cached)
    return cached.html
  }
  const html = renderInner(cleaned, _hljs, true)
  if (_tailCache.size >= MD_TAIL_CACHE_SIZE) {
    _tailCache.delete(_tailCache.keys().next().value!)
  }
  _tailCache.set(cleaned, { html, version: _highlightVersion })
  return html
}

// Map common shorthand language names to hljs language IDs.
const HL_LANGS: Record<string, string> = {
  js: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
  py: 'python', rb: 'ruby', go: 'go', rs: 'rust', java: 'java',
  cpp: 'cpp', c: 'c', cs: 'csharp', php: 'php', swift: 'swift',
  kt: 'kotlin', sh: 'bash', shell: 'bash', bash: 'bash', zsh: 'bash',
  yaml: 'yaml', yml: 'yaml', json: 'json', xml: 'xml', html: 'xml',
  css: 'css', scss: 'css', sql: 'sql', lua: 'lua', r: 'r',
  dockerfile: 'dockerfile', md: 'markdown', git: 'git', diff: 'diff',
  ini: 'ini', env: 'bash', proto: 'protobuf',
  graphql: 'graphql', wasm: 'wasm', shellscript: 'bash',
}

// DOMPurify whitelist sanitizer: strips scripts, event handlers, javascript:
// URIs, and anything outside its tag/attr allowlist in a single parse. A
// whitelist is far harder to bypass than the old regex blacklist, and keeps
// every tag the markdown renderer emits (pre/code/table/button/input/...,
// classes, inline styles and data-* attrs). Lazy-init so this module still
// loads in non-DOM contexts (unit tests).
let _purify: ReturnType<typeof createDOMPurify> | null = null

// Attribute-value escape for the HTML string building below. The global
// pre-escape at the top of renderInner already turned & < > into entities,
// so only `"` remains: an unescaped quote would terminate the attribute
// early and let message content inject attributes/styles (e.g. via a `"`
// inside an img alt/src or an autolinked URL).
const escapeAttr = (s: string) => s.replace(/"/g, '&quot;')

// 1x1 transparent GIF. Local images render with this src and are hydrated to a
// data URL via IPC in markdownDom, because DOMPurify removes `file:` from img src.
const LOCAL_IMAGE_PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

export function sanitizeHtml(html: string): string {
  if (typeof window === 'undefined') return html
  if (!_purify) _purify = createDOMPurify(window)
  return _purify.sanitize(html)
}

// Pre-compiled regexes (created once, reused on every call).
const RE_CODE_BLOCK = /```(\w*)\n([\s\S]*?)```/g
const RE_INLINE_CODE = /`([^`]+)`/g
const RE_TABLE = /\n?^\|(.+)\|\n\|[-| :]+\|\n((?:^\|.+\|\n?)*)/gm
const RE_IMAGE = /!\[([^\]]*)\]\(([^)]+)\)/g
const RE_H5 = /^#### (.+)$/gm
const RE_H4 = /^### (.+)$/gm
const RE_H3 = /^## (.+)$/gm
const RE_H2 = /^# (.+)$/gm
const RE_BLOCKQUOTE = /^>\s?(.+)$/gm
const RE_TASK_DONE = /^(\s*)-\s\[x\]\s(.+)$/gm
const RE_TASK_PENDING = /^(\s*)-\s\[\s\]\s(.+)$/gm
const RE_UL = /^- (.+)$/gm
const RE_OL = /^(\d+)\. (.+)$/gm
const RE_LI_WRAP = /(<li[^>]*>[\s\S]*?<\/li>)(\s*<li[^>]*>)/g
const RE_LI_CLOSE = /(<li[^>]*>[\s\S]*?<\/li>)(?=[^<]|$)/g
const RE_DOUBLE_UL = /<\/ul>\s+<ul>/g
const RE_BLOCK_MATH = /\$\$([\s\S]*?)\$\$/g
const RE_INLINE_MATH = /\$([^\s$][^$]*[^\s$])\$/g
const RE_BOLD_ITALIC = /\*\*\*(.+?)\*\*\*/g
const RE_BOLD = /\*\*(.+?)\*\*/g
const RE_STRIKE = /~~(.+?)~~/g
const RE_ITALIC = /\*(.+?)\*/g
const RE_LINK = /\[(.+?)\]\((.+?)\)/g
const RE_AUTO_URL = /(?<![="'>])(https?:\/\/[^\s<]+)/g
const RE_HR = /^---$/gm
const RE_BLOCK = /<(table|pre|blockquote|hr|h[2-5]|ul|ol)[^>]*>[\s\S]*?<\/(table|pre|blockquote|hr|h[2-5]|ul|ol)>/g
const RE_P_DOUBLE = /\n\n/g
const RE_P_SINGLE = /\n/g

function renderInner(raw: string, hljs: typeof hljsCore | null, skipAutoHighlight = false): string {
  let t = raw
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

  const safeUrl = (u: string) => {
    const s = u.trim()
    if (/^(https?:\/\/|data:image\/|\/|\.\/|\.\.\/|#)/i.test(s)) return s
    if (/^(javascript:|vbscript:)/i.test(s)) return ''
    return ''
  }

  const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|avif|ico|svg)(\?[^#]*)?(#.*)?$/i
  const safeImageUrl = (u: string): { src: string; localPath: string } | null => {
    const s = u.trim()
    if (!s || /^(javascript:|vbscript:)/i.test(s)) return null
    if (/^data:/i.test(s)) {
      return /^data:image\/(png|jpe?g|gif|webp|bmp|avif|x-icon|vnd\.microsoft\.icon|svg\+xml);/i.test(s)
        ? { src: escapeAttr(s), localPath: '' }
        : null
    }
    if (/^(https?:\/\/|\/|\.\/|\.\.\/|#)/i.test(s)) {
      return { src: escapeAttr(s), localPath: '' }
    }
    // Local Windows drive path or file:///C:/... image reference
    let winPath = ''
    if (/^file:\/\/\/?[a-zA-Z]:[\\/]/i.test(s)) {
      winPath = s.replace(/^file:\/\/\/?/i, '')
    } else if (/^[a-zA-Z]:[\\/]/.test(s)) {
      winPath = s
    }
    if (!winPath) return null
    if (/^\\{2}/.test(winPath) || /[<>"{}|^`\r\n]/.test(winPath)) return null
    const cleanPath = winPath.replace(/[?#].*$/, '')
    let cleanLocalPath = cleanPath
    try {
      cleanLocalPath = decodeURIComponent(cleanPath)
    } catch {
      // Keep raw path if percent sequences are literal/malformed
    }
    // Validate the decoded form: `%2e%2e` must not slip past traversal checks.
    if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(cleanLocalPath) || /[<>"{}|^`\r\n]/.test(cleanLocalPath)) return null
    if (!IMAGE_EXT_RE.test(cleanLocalPath)) return null
    // Local images are loaded through IPC (`readLocalImage`) rather than a
    // `file:///` src: DOMPurify strips the `file:` scheme from img src in the
    // renderer, leaving an image with no src and no error event to hydrate it.
    // A transparent placeholder keeps the <img> valid until markdownDom swaps
    // in the IPC data URL.
    return { src: LOCAL_IMAGE_PLACEHOLDER, localPath: escapeAttr(cleanLocalPath) }
  }

  // Code blocks with syntax highlighting via hljs.
  t = t.replace(RE_CODE_BLOCK, (_, lang, code) => {
    const trimmed = code.trim()
    const esc = trimmed.replace(/"/g, '&quot;')
    const label = lang || 'text'
    const lineCount = trimmed.split('\n').length
    const canFold = lineCount >= 15
    const chevron = canFold ? `<button class="code-fold" data-lines="${lineCount}">&#9662;</button>` : ''
    let highlighted = trimmed
    if (hljs) {
      const hlLang = HL_LANGS[lang.toLowerCase()] || lang
      if (hlLang) {
        const ready = hljs.getLanguage(hlLang) ? true : ensureHljsLanguage(hlLang)
        if (ready) {
          try {
            const result = hljs.highlight(trimmed, { language: hlLang, ignoreIllegals: true })
            highlighted = result.value
          } catch {
            if (!skipAutoHighlight) {
              try { highlighted = hljs.highlightAuto(trimmed).value } catch { /* plain */ }
            }
          }
        } else if (!LANG_LOADERS[hlLang] && !skipAutoHighlight) {
          try { highlighted = hljs.highlightAuto(trimmed).value } catch { /* plain */ }
        }
      } else if (!skipAutoHighlight) {
        try { highlighted = hljs.highlightAuto(trimmed).value } catch { /* plain */ }
      }
    }
    const lines = highlighted.split('\n')
    const numbered = lines.map((line: string, i: number) =>
      `<span class="ln"><span class="ln-i" data-l="${i + 1}"></span></span>${line}`
    ).join('\n')
    const lineClass = lineCount > 1 ? ' lines' : ''
    return `<pre class="code-block${lineClass}"><div class="code-head"><span class="code-lang">${label}</span>${chevron}<button class="code-copy" data-code="${esc}">Copy</button></div><code class="language-${lang} hljs">${numbered}</code></pre>`
  })

  t = t.replace(RE_INLINE_CODE, '<code>$1</code>')
  t = t.replace(RE_TABLE, (match, headerLine, bodyLines) => {
    const headers = headerLine.split('|').map((s: string) => s.trim()).filter((s: string) => s.length > 0)
    const rows = bodyLines.trim().split('\n').map((line: string) =>
      line.split('|').map((s: string) => s.trim()).filter((s: string) => s.length > 0)
    )
    let html = '<table><thead><tr>'
    headers.forEach((h: string) => { html += `<th>${h}</th>` })
    html += '</tr></thead><tbody>'
    rows.forEach((row: string[]) => { html += '<tr>' + row.map((c: string) => `<td>${c}</td>`).join('') + '</tr>' })
    html += '</tbody></table>'
    return html
  })
  t = t.replace(RE_IMAGE, (_, alt, url) => {
    const img = safeImageUrl(url)
    if (!img) return '<span>[image blocked]</span>'
    const localAttr = img.localPath ? ` data-local-path="${img.localPath}"` : ''
    const safeAlt = escapeAttr(alt)
    return `<img src="${img.src}"${localAttr} alt="${safeAlt}" tabindex="0" role="button" aria-label="${safeAlt || 'image'}" class="mc-zoomable-img" style="max-width:100%;max-height:400px;object-fit:contain;cursor:zoom-in">`
  })
  t = t.replace(RE_H5, '<h5>$1</h5>')
  t = t.replace(RE_H4, '<h4>$1</h4>')
  t = t.replace(RE_H3, '<h3>$1</h3>')
  t = t.replace(RE_H2, '<h2>$1</h2>')
  t = t.replace(RE_BLOCKQUOTE, '<blockquote>$1</blockquote>')
  t = t.replace(RE_TASK_DONE, (_, indent, text) => `${indent}<li class="task-item completed"><input type="checkbox" checked disabled>${text}</li>`)
  t = t.replace(RE_TASK_PENDING, (_, indent, text) => `${indent}<li class="task-item"><input type="checkbox" disabled>${text}</li>`)
  t = t.replace(RE_UL, (match, text) => match.includes('[x]') || match.includes('[ ]') ? match : `<li>${text}</li>`)
  t = t.replace(RE_OL, '<li>$2</li>')
  t = t.replace(RE_LI_WRAP, '$1</li>$2')
  t = t.replace(RE_LI_CLOSE, (match) => match.startsWith('<li') && !match.startsWith('<ul') ? '<ul>' + match + '</ul>' : match)
  t = t.replace(RE_DOUBLE_UL, '')
  t = t.replace(RE_BLOCK_MATH, (_, math) => `<div class="math">${math.trim()}</div>`)
  t = t.replace(RE_INLINE_MATH, '<span class="math-inline">$1</span>')
  t = t.replace(RE_BOLD_ITALIC, '<b><i>$1</i></b>')
  t = t.replace(RE_BOLD, '<b>$1</b>')
  t = t.replace(RE_STRIKE, '<del>$1</del>')
  t = t.replace(RE_ITALIC, '<i>$1</i>')

  const linkTokens: string[] = []
  t = t.replace(RE_LINK, (_, label, url) => {
    const s = safeUrl(url)
    const icon = s && !/<img\b/i.test(label) ? renderLinkIconHtml(s) : ''
    const html = s ? `<a class="mc-ext-link" href="${escapeAttr(s)}" target="_blank" rel="noreferrer noopener">${icon}${label}</a>` : label
    const ph = `\x00L${linkTokens.length}\x00`
    linkTokens.push(html)
    return ph
  })
  t = t.replace(RE_AUTO_URL, (_, url: string) =>
    `<a class="mc-ext-link" href="${escapeAttr(url)}" target="_blank" rel="noreferrer noopener">${renderLinkIconHtml(url)}${url}</a>`)
  t = t.replace(/\x00L(\d+)\x00/g, (_, i) => linkTokens[Number(i)] || '')

  t = t.replace(RE_HR, '<hr>')

  const blocks: { ph: string; orig: string }[] = []
  let bidx = 0
  t = t.replace(RE_BLOCK, (m) => {
    const ph = `\x00B${bidx}\x00`
    blocks.push({ ph, orig: m }); bidx++
    return ph
  })
  t = t.replace(RE_P_DOUBLE, '</p><p>')
  t = t.replace(RE_P_SINGLE, '<br>')
  t = blocks.length > 0 ? t : '<p>' + t + '</p>'
  blocks.forEach(({ ph, orig }) => { t = t.replace(ph, orig) })

  return sanitizeHtml(t)
}
