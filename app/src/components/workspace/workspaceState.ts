// ─────────────────────────────────────────────────────────────────────────────
// app/src/components/workspace/workspaceState.ts
//
// Pure state, persistence, CSV parser, preview detection, artifact extractor,
// and offline sandboxed preview builders for the right-hand Workspace Rail.
// Zero React or Electron dependencies so every helper is fast to unit-test.
// ─────────────────────────────────────────────────────────────────────────────

export type WorkspaceTab = 'overview' | 'changes' | 'agents' | 'files' | 'preview' | 'terminal'

export type PreviewKind = 'html' | 'svg' | 'mermaid' | 'markdown' | 'csv' | 'code' | 'file'

export interface PreviewTarget {
  kind: PreviewKind
  title: string
  content?: string
  filePath?: string
  language?: string
  sourceMessageId?: number
}

export interface WorkspaceRailState {
  open: boolean
  activeTab: WorkspaceTab
  width: number
  wideMode: boolean
  previewTarget: PreviewTarget | null
}

export interface ParsedCsv {
  headers: string[]
  rows: string[][]
  truncated: boolean
  totalRows: number
}

export interface ExtractedArtifact {
  id: string
  kind: PreviewKind
  language: string
  title: string
  content: string
  messageId: number
  blockIndex: number
}

export interface PreviewThemePalette {
  bg?: string; cardBg?: string; border?: string; accent?: string; fg?: string; muted?: string
}

export interface FsReadResult {
  ok: boolean; content?: string; size?: number; truncated?: boolean; binary?: boolean; language?: string; error?: string
}

export interface FsWriteResult { ok: boolean; error?: string }

export interface WorkspaceFsApi {
  listDir?: (dir: string, sessionId?: number | null) => Promise<{ ok: boolean; dir?: string; entries?: { name: string; isDir: boolean }[]; error?: string }>
  readFile?: (filePath: string, opts?: { sessionId?: number; maxBytes?: number }) => Promise<FsReadResult>
  writeFile?: (filePath: string, content: string, opts?: { sessionId?: number }) => Promise<FsWriteResult>
}

export const RAIL_MIN_WIDTH = 320
export const RAIL_MAX_WIDTH = 760
export const RAIL_DEFAULT_WIDTH = 440
export const RAIL_WIDE_WIDTH = 640
export const WORKSPACE_RAIL_STORAGE_KEY = 'aether:workspace-rail:v1'

const MAX_PERSISTED_PREVIEW_CHARS = 64 * 1024
const VALID_TABS = new Set<WorkspaceTab>(['overview', 'changes', 'agents', 'files', 'preview', 'terminal'])
const VALID_KINDS = new Set<PreviewKind>(['html', 'svg', 'mermaid', 'markdown', 'csv', 'code', 'file'])

export function isValidWorkspaceTab(value: unknown): value is WorkspaceTab {
  return typeof value === 'string' && VALID_TABS.has(value as WorkspaceTab)
}

export function isValidPreviewKind(value: unknown): value is PreviewKind {
  return typeof value === 'string' && VALID_KINDS.has(value as PreviewKind)
}

export function clampRailWidth(width: number): number {
  if (typeof width !== 'number' || !Number.isFinite(width)) return RAIL_DEFAULT_WIDTH
  return Math.round(Math.min(RAIL_MAX_WIDTH, Math.max(RAIL_MIN_WIDTH, width)))
}

export function createDefaultRailState(): WorkspaceRailState {
  return { open: false, activeTab: 'overview', width: RAIL_DEFAULT_WIDTH, wideMode: false, previewTarget: null }
}

function sanitizePreviewTarget(raw: unknown): PreviewTarget | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  if (!isValidPreviewKind(rec.kind)) return null
  const title = typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : 'Preview'
  const target: PreviewTarget = { kind: rec.kind, title }
  if (typeof rec.content === 'string') target.content = rec.content
  if (typeof rec.filePath === 'string' && rec.filePath.trim()) target.filePath = rec.filePath
  if (typeof rec.language === 'string' && rec.language.trim()) target.language = rec.language
  if (typeof rec.sourceMessageId === 'number' && Number.isFinite(rec.sourceMessageId)) {
    target.sourceMessageId = rec.sourceMessageId
  }
  return target
}

export function sanitizeRailState(raw: unknown): WorkspaceRailState {
  const defaults = createDefaultRailState()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaults
  const rec = raw as Record<string, unknown>
  const width = clampRailWidth(typeof rec.width === 'number' ? rec.width : defaults.width)
  return {
    open: typeof rec.open === 'boolean' ? rec.open : defaults.open,
    activeTab: isValidWorkspaceTab(rec.activeTab) ? rec.activeTab : defaults.activeTab,
    width,
    wideMode: typeof rec.wideMode === 'boolean' ? rec.wideMode : width >= 560,
    previewTarget: sanitizePreviewTarget(rec.previewTarget),
  }
}

function resolveStorage(): Storage | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage
    }
  } catch { /* storage restricted */ }
  return null
}

export function loadRailState(storage?: Pick<Storage, 'getItem'> | null): WorkspaceRailState {
  const store = storage === undefined ? resolveStorage() : storage
  if (!store) return createDefaultRailState()
  try {
    const raw = store.getItem(WORKSPACE_RAIL_STORAGE_KEY)
    return raw ? sanitizeRailState(JSON.parse(raw)) : createDefaultRailState()
  } catch {
    return createDefaultRailState()
  }
}

export function saveRailState(
  state: WorkspaceRailState,
  storage?: Pick<Storage, 'setItem'> | null
): boolean {
  const store = storage === undefined ? resolveStorage() : storage
  if (!store) return false
  try {
    const sanitized = sanitizeRailState(state)
    let persistedPreview = sanitized.previewTarget
    if (
      persistedPreview &&
      typeof persistedPreview.content === 'string' &&
      persistedPreview.content.length > MAX_PERSISTED_PREVIEW_CHARS
    ) {
      // Skip oversized inline payloads; retain filePath so PreviewPane can re-read on reload.
      persistedPreview = persistedPreview.filePath ? { ...persistedPreview, content: undefined } : null
    }
    store.setItem(WORKSPACE_RAIL_STORAGE_KEY, JSON.stringify({ ...sanitized, previewTarget: persistedPreview }))
    return true
  } catch {
    return false
  }
}

export function toggleRailWideMode(state: WorkspaceRailState): WorkspaceRailState {
  const nextWide = !state.wideMode
  return { ...state, wideMode: nextWide, width: nextWide ? RAIL_WIDE_WIDTH : RAIL_DEFAULT_WIDTH }
}

export function setRailWidth(state: WorkspaceRailState, width: number): WorkspaceRailState {
  const clamped = clampRailWidth(width)
  return { ...state, width: clamped, wideMode: clamped >= 560 }
}

export function resetRailWidth(state: WorkspaceRailState): WorkspaceRailState {
  return { ...state, width: RAIL_DEFAULT_WIDTH, wideMode: false }
}

export function openPreviewInRail(state: WorkspaceRailState, target: PreviewTarget): WorkspaceRailState {
  return { ...state, open: true, activeTab: 'preview', previewTarget: target }
}

// ─── File / Language Detection ──────────────────────────────────────────────

const RICH_LANG_KIND: Record<string, PreviewKind> = {
  html: 'html', htm: 'html',
  svg: 'svg',
  mermaid: 'mermaid', mmd: 'mermaid',
  md: 'markdown', markdown: 'markdown', mdx: 'markdown',
  csv: 'csv',
}

const CODE_LANGS = new Set([
  'json', 'jsonc', 'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'py', 'python',
  'css', 'scss', 'less', 'xml', 'yaml', 'yml', 'toml', 'ini', 'sql',
  'sh', 'bash', 'zsh', 'shell', 'powershell', 'ps1', 'rs', 'rust', 'go',
  'java', 'kt', 'kotlin', 'c', 'h', 'cpp', 'cxx', 'hpp', 'cs', 'csharp',
  'rb', 'ruby', 'php', 'swift', 'lua', 'r', 'graphql', 'gql', 'dockerfile',
  'diff', 'vue', 'svelte', 'proto', 'protobuf',
])

const EXT_LANG_ALIAS: Record<string, string> = {
  ts: 'typescript', js: 'javascript', mjs: 'javascript', cjs: 'javascript',
  jsonc: 'json', htm: 'html', md: 'markdown', mdx: 'markdown', mmd: 'mermaid',
  py: 'python', rs: 'rust', kt: 'kotlin', h: 'c', hpp: 'cpp', cs: 'csharp',
  rb: 'ruby', sh: 'bash', zsh: 'bash', ps1: 'powershell', yml: 'yaml',
  txt: 'text', log: 'text',
}

function extractFileExtension(filePath?: string | null): string {
  if (!filePath || typeof filePath !== 'string') return ''
  const base = filePath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || ''
  if (!base) return ''
  if (base.toLowerCase() === 'dockerfile') return 'dockerfile'
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return ''
  return base.slice(dot + 1).toLowerCase()
}

export function detectPreviewKindFromLanguage(language?: string | null): PreviewKind | null {
  if (!language || typeof language !== 'string') return null
  const norm = language.trim().toLowerCase()
  if (!norm) return null
  if (RICH_LANG_KIND[norm]) return RICH_LANG_KIND[norm]
  if (CODE_LANGS.has(norm)) return 'code'
  return null
}

export function detectPreviewKindFromPath(filePath?: string | null): PreviewKind {
  const ext = extractFileExtension(filePath)
  if (!ext) return 'file'
  return detectPreviewKindFromLanguage(ext) ?? 'file'
}

export function detectLanguageFromPath(filePath?: string | null): string {
  const ext = extractFileExtension(filePath)
  if (!ext) return 'text'
  return EXT_LANG_ALIAS[ext] ?? ext
}

export function isRichPreviewableKind(kind: PreviewKind): boolean {
  return kind === 'html' || kind === 'svg' || kind === 'mermaid' || kind === 'markdown' || kind === 'csv'
}

// ─── Safe RFC 4180 CSV Parser ───────────────────────────────────────────────

export function parseCsv(
  input: string,
  opts?: { maxRows?: number; delimiter?: string }
): ParsedCsv {
  if (!input || typeof input !== 'string') {
    return { headers: [], rows: [], truncated: false, totalRows: 0 }
  }
  const delimiter = opts?.delimiter && opts.delimiter.length === 1 ? opts.delimiter : ','
  const maxRows = typeof opts?.maxRows === 'number' && opts.maxRows > 0 ? Math.floor(opts.maxRows) : 500
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input

  const records: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
      continue
    }
    if (ch === '"' && cell.length === 0) {
      inQuotes = true
    } else if (ch === delimiter) {
      row.push(cell)
      cell = ''
    } else if (ch === '\r' || ch === '\n') {
      row.push(cell)
      records.push(row)
      row = []
      cell = ''
      if (ch === '\r' && text[i + 1] === '\n') i++
    } else {
      cell += ch
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell)
    records.push(row)
  }

  while (
    records.length > 0 &&
    records[records.length - 1].length === 1 &&
    records[records.length - 1][0].trim() === ''
  ) {
    records.pop()
  }

  if (records.length === 0) return { headers: [], rows: [], truncated: false, totalRows: 0 }

  const headers = records[0]
  const dataRows = records.slice(1)
  const totalRows = dataRows.length
  const truncated = totalRows > maxRows
  return { headers, rows: truncated ? dataRows.slice(0, maxRows) : dataRows, truncated, totalRows }
}

// ─── Assistant Message Artifact Extractor ───────────────────────────────────

const ARTIFACT_KINDS = new Set<PreviewKind>(['html', 'svg', 'mermaid', 'csv', 'markdown'])

function stripHtmlTagsPlain(input: string): string {
  let out = ''
  let inTag = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (ch === '<') {
      inTag = true
    } else if (ch === '>') {
      inTag = false
    } else if (!inTag) {
      out += ch
    }
  }
  return out.trim()
}

function inferArtifactTitle(kind: PreviewKind, content: string, index: number): string {
  if (kind === 'html') {
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(content)
    if (titleMatch?.[1]?.trim()) return titleMatch[1].trim().slice(0, 64)
    const h1Match = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(content)
    const h1Text = stripHtmlTagsPlain(h1Match?.[1] || '')
    return h1Text ? h1Text.slice(0, 64) : `HTML Preview #${index}`
  }
  if (kind === 'svg') {
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(content)
    return titleMatch?.[1]?.trim() ? titleMatch[1].trim().slice(0, 64) : `SVG Graphic #${index}`
  }
  if (kind === 'mermaid') {
    const first = content.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('%%'))
    return first ? `Mermaid (${first.split(/\s+/)[0]})` : `Mermaid Diagram #${index}`
  }
  if (kind === 'csv') {
    const parsed = parseCsv(content, { maxRows: 1 })
    return parsed.headers.length > 0
      ? `CSV: ${parsed.headers.slice(0, 3).join(', ').slice(0, 48)}`
      : `CSV Table #${index}`
  }
  if (kind === 'markdown') {
    const hMatch = /^#{1,3}\s+(.+)$/m.exec(content)
    return hMatch?.[1]?.trim() ? hMatch[1].trim().slice(0, 64) : `Markdown Doc #${index}`
  }
  return `Artifact #${index}`
}

export function extractArtifactsFromMessages(
  messages: ReadonlyArray<{ id: number; role: string; content: string }>
): ExtractedArtifact[] {
  const results: ExtractedArtifact[] = []
  let seq = 0

  for (let mIdx = messages.length - 1; mIdx >= 0; mIdx--) {
    const msg = messages[mIdx]
    if (!msg || msg.role !== 'assistant' || typeof msg.content !== 'string' || !msg.content) continue
    const lines = msg.content.split(/\r?\n/)
    let fenceChar: string | null = null
    let fenceLen = 0
    let fenceLang = ''
    let buffer: string[] = []
    let blockIndex = 0

    for (const line of lines) {
      if (!fenceChar) {
        const openMatch = /^\s*(`{3,}|~{3,})\s*([a-zA-Z0-9_-]+)?/.exec(line)
        if (openMatch) {
          fenceChar = openMatch[1][0]
          fenceLen = openMatch[1].length
          fenceLang = (openMatch[2] || '').toLowerCase()
          buffer = []
        }
      } else {
        const closeMatch = /^\s*(`{3,}|~{3,})\s*$/.exec(line)
        if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
          const content = buffer.join('\n').trim()
          const kind = detectPreviewKindFromLanguage(fenceLang)
          if (content && kind && ARTIFACT_KINDS.has(kind)) {
            seq++
            results.push({
              id: `msg-${msg.id}-block-${blockIndex}`,
              kind,
              language: fenceLang,
              title: inferArtifactTitle(kind, content, seq),
              content,
              messageId: msg.id,
              blockIndex,
            })
          }
          blockIndex++
          fenceChar = null
          fenceLen = 0
          fenceLang = ''
          buffer = []
        } else {
          buffer.push(line)
        }
      }
    }
  }
  return results
}

// ─── Sandboxed Preview Document Builders ────────────────────────────────────

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function parseMermaidNode(raw: string): { id: string; label: string } {
  const trimmed = raw.trim()
  const m = /^([a-zA-Z0-9_.-]+)\s*(?:\[\[([^\]]+)\]\]|\[([^\]]+)\]|\(\(([^)]+)\)\)|\(([^)]+)\)|\{([^}]+)\})/.exec(trimmed)
  if (m) {
    const label = (m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6] ?? m[1]).replace(/^["']|["']$/g, '').trim()
    return { id: m[1], label: label || m[1] }
  }
  const id = (/^([a-zA-Z0-9_.-]+)/.exec(trimmed)?.[1]) || trimmed
  return { id, label: id }
}

/** Local zero-dependency SVG renderer for Mermaid flowchart/graph & sequenceDiagram blocks. */
export function buildMermaidLocalSvg(
  source: string,
  isDark = false,
  palette?: PreviewThemePalette
): { svg: string | null; diagramType: string; nodeCount: number; edgeCount: number } {
  const lines = source.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('%%'))
  const header = lines[0] || ''
  const diagramType = header.split(/\s+/)[0] || 'diagram'

  const bg = palette?.bg || (isDark ? '#0D0D10' : '#FAFAFA')
  const cardBg = palette?.cardBg || (isDark ? '#141418' : '#FFFFFF')
  const stroke = palette?.border || (isDark ? '#2E2E38' : '#D4D4D8')
  const accent = palette?.accent || (isDark ? '#4E8EEB' : '#18181B')
  const fg = palette?.fg || (isDark ? '#ECECEF' : '#111113')
  const muted = palette?.muted || (isDark ? '#A0A0AB' : '#52525B')

  if (/^(?:flowchart|graph)\b/i.test(header)) {
    const nodes = new Map<string, { id: string; label: string }>()
    const edges: Array<{ from: string; to: string; label?: string }> = []
    const ensure = (n: { id: string; label: string }) => {
      const prev = nodes.get(n.id)
      if (!prev || (prev.label === prev.id && n.label !== n.id)) nodes.set(n.id, n)
    }
    for (let i = 1; i < lines.length; i++) {
      if (/^(?:subgraph|end|style|classDef|class|click|linkStyle)\b/i.test(lines[i])) continue
      const m = /^(.+?)\s*(?:-->|-.->|==>|--)\s*(?:\|([^|]+)\|\s*)?(.+)$/.exec(lines[i])
      if (!m) continue
      const left = parseMermaidNode(m[1])
      const right = parseMermaidNode(m[3])
      if (left.id && right.id) {
        ensure(left)
        ensure(right)
        edges.push({ from: left.id, to: right.id, label: m[2]?.trim() })
      }
    }
    const list = Array.from(nodes.values())
    if (list.length === 0) return { svg: null, diagramType, nodeCount: 0, edgeCount: 0 }
    const horizontal = /\b(?:LR|RL)\b/i.test(header)
    const [boxW, boxH, gap, pad] = [168, 42, 52, 24]
    const pos = new Map<string, { x: number; y: number }>()
    list.forEach((n, idx) => {
      pos.set(
        n.id,
        horizontal
          ? { x: pad + (idx % 3) * (boxW + gap), y: pad + Math.floor(idx / 3) * (boxH + gap) }
          : { x: pad + (idx % 2) * (boxW + gap), y: pad + idx * (boxH + 34) }
      )
    })
    const maxX = Math.max(...Array.from(pos.values()).map((p) => p.x + boxW)) + pad
    const maxY = Math.max(...Array.from(pos.values()).map((p) => p.y + boxH)) + pad
    const edgeSvg = edges
      .map((e) => {
        const a = pos.get(e.from)
        const b = pos.get(e.to)
        if (!a || !b) return ''
        const [x1, y1, x2, y2] = [a.x + boxW / 2, a.y + boxH, b.x + boxW / 2, b.y]
        const lbl = e.label
          ? `<text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 4}" text-anchor="middle" fill="${muted}" font-size="10" font-family="sans-serif">${escapeHtml(e.label.slice(0, 24))}</text>`
          : ''
        return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${accent}" stroke-width="1.5" marker-end="url(#m-arr)" />${lbl}`
      })
      .join('')
    const nodeSvg = list
      .map((n) => {
        const p = pos.get(n.id)!
        const lbl = n.label.length > 22 ? `${n.label.slice(0, 21)}...` : n.label
        return `<g><rect x="${p.x}" y="${p.y}" width="${boxW}" height="${boxH}" rx="8" fill="${cardBg}" stroke="${stroke}" stroke-width="1.25" /><text x="${p.x + boxW / 2}" y="${p.y + boxH / 2 + 4}" text-anchor="middle" fill="${fg}" font-size="12" font-family="sans-serif">${escapeHtml(lbl)}</text></g>`
      })
      .join('')
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${maxX} ${maxY}" width="${maxX}" height="${maxY}" style="background:${bg};display:block;max-width:100%;height:auto"><defs><marker id="m-arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="${accent}" /></marker></defs>${edgeSvg}${nodeSvg}</svg>`
    return { svg, diagramType, nodeCount: list.length, edgeCount: edges.length }
  }

  if (/^sequenceDiagram\b/i.test(header)) {
    const actors: string[] = []
    const steps: Array<{ from: string; to: string; text: string }> = []
    const ensureActor = (name: string) => { if (name && !actors.includes(name)) actors.push(name) }
    for (let i = 1; i < lines.length; i++) {
      const pm = /^(?:participant|actor)\s+([a-zA-Z0-9_.-]+)/i.exec(lines[i])
      if (pm) { ensureActor(pm[1]); continue }
      const mm = /^([a-zA-Z0-9_.-]+)\s*(?:->>|-->>|->|-->)\s*([a-zA-Z0-9_.-]+)\s*:\s*(.*)$/.exec(lines[i])
      if (mm) { ensureActor(mm[1]); ensureActor(mm[2]); steps.push({ from: mm[1], to: mm[2], text: mm[3].trim() }) }
    }
    if (actors.length === 0) return { svg: null, diagramType, nodeCount: 0, edgeCount: 0 }
    const [colW, pad, topY, stepH] = [148, 24, 24, 44]
    const width = Math.max(320, pad * 2 + actors.length * colW)
    const height = topY + 56 + Math.max(1, steps.length) * stepH + 24
    const actorX = new Map<string, number>()
    actors.forEach((a, idx) => actorX.set(a, pad + idx * colW + colW / 2))
    const actorSvg = actors
      .map((a) => {
        const cx = actorX.get(a)!
        return `<g><line x1="${cx}" y1="${topY + 34}" x2="${cx}" y2="${height - 16}" stroke="${stroke}" stroke-dasharray="4 3" /><rect x="${cx - 56}" y="${topY}" width="112" height="32" rx="6" fill="${cardBg}" stroke="${stroke}" /><text x="${cx}" y="${topY + 20}" text-anchor="middle" fill="${fg}" font-size="11.5" font-family="sans-serif">${escapeHtml(a.slice(0, 16))}</text></g>`
      })
      .join('')
    const stepsSvg = steps
      .map((s, idx) => {
        const [x1, x2, y] = [actorX.get(s.from)!, actorX.get(s.to)!, topY + 62 + idx * stepH]
        const lbl = s.text.length > 28 ? `${s.text.slice(0, 27)}...` : s.text
        return `<g><line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="${accent}" stroke-width="1.5" marker-end="url(#s-arr)" /><text x="${(x1 + x2) / 2}" y="${y - 6}" text-anchor="middle" fill="${muted}" font-size="10.5" font-family="sans-serif">${escapeHtml(lbl)}</text></g>`
      })
      .join('')
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" style="background:${bg};display:block;max-width:100%;height:auto"><defs><marker id="s-arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="${accent}" /></marker></defs>${actorSvg}${stepsSvg}</svg>`
    return { svg, diagramType, nodeCount: actors.length, edgeCount: steps.length }
  }

  return { svg: null, diagramType, nodeCount: 0, edgeCount: 0 }
}

export function buildPreviewSrcDoc(
  target: PreviewTarget,
  opts?: { isDark?: boolean; palette?: PreviewThemePalette }
): string {
  const isDark = Boolean(opts?.isDark)
  const palette = opts?.palette
  const content = target.content || ''
  const bg = palette?.bg || (isDark ? '#0D0D10' : '#FAFAFA')
  const fg = palette?.fg || (isDark ? '#ECECEF' : '#111113')

  if (target.kind === 'html') {
    if (/^\s*(?:<!doctype\s+html|<html\b)/i.test(content)) return content
    return `<!doctype html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><style>*,*::before,*::after{box-sizing:border-box}html,body{margin:0;padding:16px;background:${bg};color:${fg};font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;line-height:1.5}</style></head><body>${content}</body></html>`
  }
  if (target.kind === 'svg') {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8" /><style>html,body{margin:0;padding:16px;width:100%;min-height:100%;display:flex;align-items:center;justify-content:center;background:${bg};color:${fg};box-sizing:border-box}svg{max-width:100%;max-height:calc(100vh - 32px);height:auto}</style></head><body>${content}</body></html>`
  }
  if (target.kind === 'mermaid') {
    const rendered = buildMermaidLocalSvg(content, isDark, palette)
    if (rendered.svg) {
      return `<!doctype html><html lang="en"><head><meta charset="utf-8" /><style>html,body{margin:0;padding:16px;background:${bg};color:${fg};font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}</style></head><body>${rendered.svg}</body></html>`
    }
  }
  return ''
}

// ─── Line Splitting, Breadcrumbs, References & Formatting ───────────────────

/** Splits file text into logical lines without a phantom trailing line when ending in `\n`. */
export function splitContentLines(content: string): string[] {
  if (!content) return []
  const lines = content.split(/\r?\n/)
  if (content.endsWith('\n')) lines.pop()
  return lines
}

export function formatLineReference(filePath: string, startLine: number, endLine?: number | null): string {
  const s = Math.max(1, Math.floor(startLine))
  if (typeof endLine === 'number' && Number.isFinite(endLine)) {
    const e = Math.max(1, Math.floor(endLine))
    const lo = Math.min(s, e)
    const hi = Math.max(s, e)
    return lo === hi ? `${filePath}:L${lo}` : `${filePath}:L${lo}-L${hi}`
  }
  return `${filePath}:L${s}`
}

export function stripLineSuffix(rawPath: string): { path: string; startLine?: number; endLine?: number } {
  const trimmed = rawPath.trim()
  const match = /^(.*):L(\d+)(?:-L?(\d+))?$/i.exec(trimmed)
  if (!match) return { path: trimmed }
  const startLine = Number(match[2])
  const endLine = match[3] ? Number(match[3]) : undefined
  return {
    path: match[1],
    startLine: Number.isFinite(startLine) ? startLine : undefined,
    endLine: endLine !== undefined && Number.isFinite(endLine) ? endLine : undefined,
  }
}

export function splitFileBreadcrumbs(filePath: string): Array<{ label: string; fullPath: string }> {
  if (!filePath) return []
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '')
  const isPosixAbs = normalized.startsWith('/')
  const rawParts = normalized.split('/').filter(Boolean)
  const out: Array<{ label: string; fullPath: string }> = []
  let acc = ''
  for (let i = 0; i < rawParts.length; i++) {
    acc = i === 0 ? (isPosixAbs ? `/${rawParts[i]}` : rawParts[i]) : `${acc}/${rawParts[i]}`
    out.push({ label: rawParts[i], fullPath: acc })
  }
  return out
}

export function formatFileSize(bytes?: number | null): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function prettyPrintJson(raw: string): { ok: boolean; formatted: string; error?: string } {
  try {
    return { ok: true, formatted: JSON.stringify(JSON.parse(raw), null, 2) }
  } catch (err) {
    return { ok: false, formatted: raw, error: err instanceof Error ? err.message : 'Invalid JSON' }
  }
}

/** Safely returns `window.electronAPI.fs` typed with both existing and Wave 1 IPC methods. */
export function getWorkspaceFsApi(): WorkspaceFsApi | null {
  if (typeof window === 'undefined') return null
  const api = (window as unknown as { electronAPI?: { fs?: WorkspaceFsApi } }).electronAPI
  return api?.fs ?? null
}
