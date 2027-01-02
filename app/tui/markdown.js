// ─────────────────────────────────────────────────────────────────────────────
// markdown.js — High-contrast streaming-safe terminal Markdown renderer for Ink
// Renders headings, bold, italic, inline code chips, fenced code blocks with
// headers & rails, lists, blockquotes, horizontal rules, links, and diff lines.
// ─────────────────────────────────────────────────────────────────────────────
import { createElement as h, memo } from 'react'
import { Box, Text } from 'ink'
import { T, GLYPHS } from './theme.js'

// Parse inline markdown segments: **bold**, `code`, *italic*, ~~strike~~, [label](url).
// Safe on incomplete/streaming markers (leaves unmatched markers as plain text).
export function parseInline(text) {
  const s = String(text ?? '')
  if (!s) return [{ kind: 'text', value: '' }]
  const out = []
  let i = 0
  let buf = ''

  const flush = () => {
    if (buf) {
      out.push({ kind: 'text', value: buf })
      buf = ''
    }
  }

  while (i < s.length) {
    if (s[i] === '\\' && i + 1 < s.length && '\\`*_~[]()'.includes(s[i + 1])) {
      buf += s[i + 1]
      i += 2
      continue
    }
    if (s[i] === '`') {
      const end = s.indexOf('`', i + 1)
      if (end > i + 1) {
        flush()
        out.push({ kind: 'code', value: s.slice(i + 1, end) })
        i = end + 1
        continue
      }
    }
    if (s[i] === '*' && s[i + 1] === '*') {
      const end = s.indexOf('**', i + 2)
      if (end > i + 2) {
        flush()
        out.push({ kind: 'bold', value: s.slice(i + 2, end) })
        i = end + 2
        continue
      }
    }
    if (s[i] === '~' && s[i + 1] === '~') {
      const end = s.indexOf('~~', i + 2)
      if (end > i + 2) {
        flush()
        out.push({ kind: 'strike', value: s.slice(i + 2, end) })
        i = end + 2
        continue
      }
    }
    if (s[i] === '*' && s[i + 1] !== ' ' && s[i + 1] !== '*') {
      const end = s.indexOf('*', i + 1)
      if (end > i + 1 && s[end - 1] !== ' ') {
        flush()
        out.push({ kind: 'italic', value: s.slice(i + 1, end) })
        i = end + 1
        continue
      }
    }
    if (s[i] === '[') {
      const closeBracket = s.indexOf(']', i + 1)
      if (closeBracket > i + 1 && s[closeBracket + 1] === '(') {
        const closeParen = s.indexOf(')', closeBracket + 2)
        if (closeParen > closeBracket + 2) {
          flush()
          const label = s.slice(i + 1, closeBracket)
          const url = s.slice(closeBracket + 2, closeParen)
          out.push({ kind: 'link', label, url })
          i = closeParen + 1
          continue
        }
      }
    }
    buf += s[i]
    i += 1
  }
  flush()
  return out.length ? out : [{ kind: 'text', value: s }]
}

function renderInlineNodes(text, baseColor = T.text, keyPrefix = 'il') {
  const segs = parseInline(text)
  if (segs.length === 1 && segs[0].kind === 'text') return segs[0].value
  return segs.map((seg, idx) => {
    const key = `${keyPrefix}-${idx}`
    if (seg.kind === 'code') {
      return h(Text, { key, color: T.teal, backgroundColor: T.codeBg }, ` ${seg.value} `)
    }
    if (seg.kind === 'bold') {
      return h(Text, { key, bold: true, color: T.textStrong }, seg.value)
    }
    if (seg.kind === 'italic') {
      return h(Text, { key, italic: true, color: T.textSoft }, seg.value)
    }
    if (seg.kind === 'strike') {
      return h(Text, { key, strikethrough: true, color: T.muted }, seg.value)
    }
    if (seg.kind === 'link') {
      const showDest = seg.label && seg.url && seg.label !== seg.url
      return showDest
        ? h(Text, { key },
          h(Text, { color: T.cyan, underline: true }, seg.label),
          h(Text, { color: T.muted }, ` (${seg.url})`),
        )
        : h(Text, { key, color: T.cyan, underline: true }, seg.label || seg.url)
    }
    return h(Text, { key, color: baseColor }, seg.value)
  })
}

export function parseMarkdownBlocks(rawText) {
  const text = String(rawText ?? '').replace(/\r\n/g, '\n')
  if (!text) return []
  const lines = text.split('\n')
  const blocks = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    const fence = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/)
    if (fence) {
      const marker = fence[1]
      const ch = marker[0]
      const minLen = marker.length
      const lang = fence[2].trim()
      const closeRe = new RegExp(`^ {0,3}${ch}{${minLen},}\\s*$`)
      const codeLines = []
      i += 1
      let closed = false
      while (i < lines.length) {
        if (closeRe.test(lines[i])) {
          closed = true
          i += 1
          break
        }
        codeLines.push(lines[i])
        i += 1
      }
      blocks.push({ type: 'code', lang, lines: codeLines, closed })
      continue
    }

    if (/^ {0,3}(?:-\s*){3,}$|^ {0,3}(?:\*\s*){3,}$|^ {0,3}(?:_\s*){3,}$/.test(line)) {
      blocks.push({ type: 'hr' })
      i += 1
      continue
    }

    const heading = line.match(/^(#{1,4})\s+(.*)$/)
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2].trim() })
      i += 1
      continue
    }

    if (!line.trim()) {
      blocks.push({ type: 'blank' })
      i += 1
      continue
    }

    const quote = line.match(/^ {0,3}>\s?(.*)$/)
    if (quote) {
      blocks.push({ type: 'quote', text: quote[1] })
      i += 1
      continue
    }

    const ul = line.match(/^(\s*)[-*+]\s+(.*)$/)
    if (ul) {
      const indent = Math.min(6, Math.floor(ul[1].length / 2) * 2)
      const body = ul[2]
      const check = body.match(/^\[([ xX])\]\s+(.*)$/)
      if (check) {
        blocks.push({ type: 'check', indent, checked: check[1].toLowerCase() === 'x', text: check[2] })
      } else {
        blocks.push({ type: 'ul', indent, text: body })
      }
      i += 1
      continue
    }

    const ol = line.match(/^(\s*)(\d+)\.\s+(.*)$/)
    if (ol) {
      const indent = Math.min(6, Math.floor(ol[1].length / 2) * 2)
      blocks.push({ type: 'ol', indent, num: ol[2], text: ol[3] })
      i += 1
      continue
    }

    if (/^\s*\|.*\|\s*$/.test(line)) {
      const isSep = /^\s*\|[\s:|-]+\|\s*$/.test(line)
      const prevIsTable = blocks.length > 0 && blocks[blocks.length - 1].type === 'tableRow'
      if (isSep && prevIsTable) {
        i += 1
        continue
      }
      if (!isSep) {
        blocks.push({ type: 'tableRow', text: line.trim() })
        i += 1
        continue
      }
    }

    blocks.push({ type: 'p', text: line })
    i += 1
  }

  const compact = []
  for (const b of blocks) {
    if (b.type === 'blank' && (compact.length === 0 || compact[compact.length - 1].type === 'blank')) {
      continue
    }
    compact.push(b)
  }
  if (compact.length && compact[compact.length - 1].type === 'blank') compact.pop()
  return compact
}

function codeLineColor(line, lang) {
  if (lang === 'diff') {
    if (line.startsWith('+') && !line.startsWith('+++')) return T.green
    if (line.startsWith('-') && !line.startsWith('---')) return T.red
    if (line.startsWith('@@')) return T.cyan
  }
  const trimmed = line.trimStart()
  if (trimmed.startsWith('//') || trimmed.startsWith('# ') || trimmed.startsWith('-- ')) {
    return T.muted
  }
  if (/^(?:const|let|var|function|return|import|export|class|if|else|for|while|async|await|try|catch|def)\b/.test(trimmed)) {
    return T.cyan
  }
  return T.textSoft
}

export const MarkdownView = memo(function MarkdownView({ text, baseColor = T.text, maxWidth = 76, expanded = false, showCursor = false }) {
  const blocks = parseMarkdownBlocks(text)
  if (!blocks.length) return showCursor ? h(Text, { color: T.accent }, '▍') : null
  const ruleWidth = Math.max(12, Math.min(48, maxWidth - 6))
  const lastIdx = blocks.length - 1

  return h(Box, { flexDirection: 'column', flexShrink: 0 },
    blocks.map((b, i) => {
      const key = `md-${i}`
      const cursorTail = showCursor && i === lastIdx ? h(Text, { color: T.accent }, ' ▍') : null
      if (b.type === 'blank') {
        return h(Text, { key }, cursorTail || ' ')
      }
      if (b.type === 'hr') {
        return h(Text, { key, color: T.subtle }, GLYPHS.rule.repeat(ruleWidth), cursorTail)
      }
      if (b.type === 'heading') {
        const color = b.level === 1 ? T.lavender : b.level === 2 ? T.cyan : b.level === 3 ? T.accent : T.textStrong
        return h(Text, { key, bold: true, color }, renderInlineNodes(b.text, color, key), cursorTail)
      }
      if (b.type === 'quote') {
        return h(Box, { key, flexDirection: 'row', flexShrink: 0 },
          h(Text, { color: T.accent }, `${GLYPHS.codeRail} `),
          h(Text, { color: T.textSoft }, renderInlineNodes(b.text, T.textSoft, key), cursorTail),
        )
      }
      if (b.type === 'ul') {
        return h(Text, { key, color: baseColor },
          ' '.repeat(b.indent),
          h(Text, { color: T.accent }, `${GLYPHS.bullet} `),
          renderInlineNodes(b.text, baseColor, key),
          cursorTail,
        )
      }
      if (b.type === 'check') {
        return h(Text, { key, color: b.checked ? T.muted : baseColor },
          ' '.repeat(b.indent),
          h(Text, { color: b.checked ? T.green : T.muted }, `${b.checked ? GLYPHS.check : GLYPHS.wait} `),
          renderInlineNodes(b.text, b.checked ? T.muted : baseColor, key),
          cursorTail,
        )
      }
      if (b.type === 'ol') {
        return h(Text, { key, color: baseColor },
          ' '.repeat(b.indent),
          h(Text, { color: T.peach, bold: true }, `${b.num}. `),
          renderInlineNodes(b.text, baseColor, key),
          cursorTail,
        )
      }
      if (b.type === 'tableRow') {
        return h(Text, { key, color: T.textSoft }, b.text, cursorTail)
      }
      if (b.type === 'code') {
        const header = b.lang ? `╭─ ${b.lang}` : '╭─ code'
        const maxCodeLines = expanded ? b.lines.length : 50
        const shown = b.lines.length > maxCodeLines ? b.lines.slice(0, maxCodeLines) : b.lines
        const hiddenCount = b.lines.length - shown.length
        return h(Box, { key, flexDirection: 'column', flexShrink: 0 },
          h(Text, { color: T.accent, backgroundColor: T.codeBg }, `${header} `),
          ...shown.map((cl, li) => h(Box, { key: `${key}-c-${li}`, flexDirection: 'row', flexShrink: 0 },
            h(Text, { color: T.subtle }, `${GLYPHS.codeRail} `),
            h(Text, { color: codeLineColor(cl, b.lang) }, cl || ' '),
          )),
          hiddenCount > 0
            ? h(Text, { color: T.muted }, `${GLYPHS.codeRail} … (${hiddenCount} more lines)`)
            : null,
          h(Text, { color: T.subtle }, '╰' + GLYPHS.rule.repeat(Math.min(20, ruleWidth)), cursorTail),
        )
      }
      return h(Text, { key, color: baseColor }, renderInlineNodes(b.text, baseColor, key), cursorTail)
    }),
  )
})
