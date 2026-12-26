import { describe, it, expect } from 'vitest'
import {
  RAIL_DEFAULT_WIDTH,
  RAIL_MAX_WIDTH,
  RAIL_MIN_WIDTH,
  RAIL_WIDE_WIDTH,
  WORKSPACE_RAIL_STORAGE_KEY,
  buildMermaidLocalSvg,
  buildPreviewSrcDoc,
  clampRailWidth,
  createDefaultRailState,
  detectLanguageFromPath,
  detectPreviewKindFromLanguage,
  detectPreviewKindFromPath,
  extractArtifactsFromMessages,
  formatFileSize,
  formatLineReference,
  isRichPreviewableKind,
  loadRailState,
  openPreviewInRail,
  parseCsv,
  prettyPrintJson,
  resetRailWidth,
  sanitizeRailState,
  saveRailState,
  setRailWidth,
  splitContentLines,
  splitFileBreadcrumbs,
  stripLineSuffix,
  toggleRailWideMode,
} from './workspaceState'

function createMemoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v) },
    map,
  }
}

describe('workspaceState rail persistence and layout helpers', () => {
  it('clamps rail width to 320..760 and guards non-finite numbers', () => {
    expect(clampRailWidth(120)).toBe(RAIL_MIN_WIDTH)
    expect(clampRailWidth(980)).toBe(RAIL_MAX_WIDTH)
    expect(clampRailWidth(485.6)).toBe(486)
    expect(clampRailWidth(Number.NaN)).toBe(RAIL_DEFAULT_WIDTH)
    expect(clampRailWidth(Number.POSITIVE_INFINITY)).toBe(RAIL_DEFAULT_WIDTH)
  })

  it('toggles wide mode, sets clamped widths, resets width, and opens preview', () => {
    const initial = createDefaultRailState()
    expect(initial).toEqual({
      open: false,
      activeTab: 'overview',
      width: RAIL_DEFAULT_WIDTH,
      wideMode: false,
      previewTarget: null,
    })

    const wide = toggleRailWideMode(initial)
    expect(wide.wideMode).toBe(true)
    expect(wide.width).toBe(RAIL_WIDE_WIDTH)

    const back = toggleRailWideMode(wide)
    expect(back.wideMode).toBe(false)
    expect(back.width).toBe(RAIL_DEFAULT_WIDTH)

    const dragged = setRailWidth(initial, 610)
    expect(dragged.width).toBe(610)
    expect(dragged.wideMode).toBe(true)

    const reset = resetRailWidth(dragged)
    expect(reset.width).toBe(RAIL_DEFAULT_WIDTH)
    expect(reset.wideMode).toBe(false)

    const previewed = openPreviewInRail(initial, { kind: 'html', title: 'Demo', content: '<h1>Hi</h1>' })
    expect(previewed.open).toBe(true)
    expect(previewed.activeTab).toBe('preview')
    expect(previewed.previewTarget?.title).toBe('Demo')
  })

  it('persists and sanitizes rail state safely across reloads', () => {
    const storage = createMemoryStorage()
    const state = {
      open: true,
      activeTab: 'files' as const,
      width: 512,
      wideMode: false,
      previewTarget: { kind: 'markdown' as const, title: 'README.md', filePath: '/repo/README.md', content: '# Hello' },
    }
    expect(saveRailState(state, storage)).toBe(true)
    expect(loadRailState(storage)).toEqual(state)

    // Corrupted JSON and invalid fields fall back safely
    storage.setItem(WORKSPACE_RAIL_STORAGE_KEY, '{bad-json')
    expect(loadRailState(storage)).toEqual(createDefaultRailState())

    const sanitized = sanitizeRailState({
      open: 'yes',
      activeTab: 'unknown',
      width: 9999,
      previewTarget: { kind: 'invalid', title: 'Bad' },
    })
    expect(sanitized.open).toBe(false)
    expect(sanitized.activeTab).toBe('overview')
    expect(sanitized.width).toBe(RAIL_MAX_WIDTH)
    expect(sanitized.previewTarget).toBeNull()

    const termState = { ...createDefaultRailState(), open: true, activeTab: 'terminal' as const }
    expect(saveRailState(termState, storage)).toBe(true)
    expect(loadRailState(storage).activeTab).toBe('terminal')
  })

  it('omits oversized inline preview payloads on save while retaining filePath', () => {
    const storage = createMemoryStorage()
    const bigContent = 'x'.repeat(70 * 1024)

    saveRailState(
      { ...createDefaultRailState(), previewTarget: { kind: 'html', title: 'Big', filePath: '/a/big.html', content: bigContent } },
      storage
    )
    const loadedWithPath = loadRailState(storage)
    expect(loadedWithPath.previewTarget).toEqual({ kind: 'html', title: 'Big', filePath: '/a/big.html' })

    saveRailState(
      { ...createDefaultRailState(), previewTarget: { kind: 'html', title: 'InlineBig', content: bigContent } },
      storage
    )
    expect(loadRailState(storage).previewTarget).toBeNull()
  })
})

describe('preview kind and language detection', () => {
  it('detects preview kinds from file extensions and paths', () => {
    expect(detectPreviewKindFromPath('/repo/index.HTML')).toBe('html')
    expect(detectPreviewKindFromPath('C:\\proj\\chart.svg')).toBe('svg')
    expect(detectPreviewKindFromPath('docs/flow.mmd')).toBe('mermaid')
    expect(detectPreviewKindFromPath('docs/guide.md')).toBe('markdown')
    expect(detectPreviewKindFromPath('data/report.csv')).toBe('csv')
    expect(detectPreviewKindFromPath('src/app.tsx')).toBe('code')
    expect(detectPreviewKindFromPath('Dockerfile')).toBe('code')
    expect(detectPreviewKindFromPath('.gitignore')).toBe('file')
    expect(detectPreviewKindFromPath('archive.bin')).toBe('file')
  })

  it('detects preview kinds from code-block languages and rich previewability', () => {
    expect(detectPreviewKindFromLanguage('HTML')).toBe('html')
    expect(detectPreviewKindFromLanguage('svg')).toBe('svg')
    expect(detectPreviewKindFromLanguage('mermaid')).toBe('mermaid')
    expect(detectPreviewKindFromLanguage('mdx')).toBe('markdown')
    expect(detectPreviewKindFromLanguage('csv')).toBe('csv')
    expect(detectPreviewKindFromLanguage('json')).toBe('code')
    expect(detectPreviewKindFromLanguage('unknownlang')).toBeNull()

    expect(isRichPreviewableKind('html')).toBe(true)
    expect(isRichPreviewableKind('csv')).toBe(true)
    expect(isRichPreviewableKind('code')).toBe(false)
    expect(isRichPreviewableKind('file')).toBe(false)
    expect(detectLanguageFromPath('src/index.ts')).toBe('typescript')
    expect(detectLanguageFromPath('notes.txt')).toBe('text')
  })
})

describe('parseCsv safe RFC 4180 parser', () => {
  it('parses quoted cells, embedded commas, escaped quotes, multiline cells, BOM, and CRLF', () => {
    const csv = '\uFEFFName,Role,"Notes, Bio"\r\n"Smith, Jane",Engineer,"Says ""hello""\nLine 2"\r\nBob,Designer,Simple\r\n\r\n'
    const parsed = parseCsv(csv)
    expect(parsed.headers).toEqual(['Name', 'Role', 'Notes, Bio'])
    expect(parsed.rows).toEqual([
      ['Smith, Jane', 'Engineer', 'Says "hello"\nLine 2'],
      ['Bob', 'Designer', 'Simple'],
    ])
    expect(parsed.truncated).toBe(false)
    expect(parsed.totalRows).toBe(2)
  })

  it('enforces maxRows cap, handles empty input, and survives unterminated quotes', () => {
    expect(parseCsv('')).toEqual({ headers: [], rows: [], truncated: false, totalRows: 0 })

    const many = ['col1,col2', ...Array.from({ length: 10 }, (_, i) => `r${i},${i}`)].join('\n')
    const capped = parseCsv(many, { maxRows: 3 })
    expect(capped.rows).toHaveLength(3)
    expect(capped.truncated).toBe(true)
    expect(capped.totalRows).toBe(10)

    const unterminated = 'a,b\n1,"unfinished'
    const res = parseCsv(unterminated)
    expect(res.headers).toEqual(['a', 'b'])
    expect(res.rows).toEqual([['1', 'unfinished']])
  })
})

describe('extractArtifactsFromMessages', () => {
  it('extracts fenced html, svg, mermaid, csv, markdown blocks newest-first while ignoring user messages and non-artifact code', () => {
    const messages = [
      { id: 1, role: 'user', content: '```html\n<p>ignore user</p>\n```' },
      {
        id: 2,
        role: 'assistant',
        content: [
          'Here is a chart and table:',
          '```ts',
          'export const x = 1',
          '```',
          '```csv',
          'metric,value',
          'latency,42',
          '```',
          '```mermaid',
          'flowchart TD',
          '  A[Start] --> B[End]',
          '```',
        ].join('\n'),
      },
      {
        id: 3,
        role: 'assistant',
        content: [
          '````html',
          '<!doctype html><html><head><title>Sales Dashboard</title></head><body><h1>Sales</h1></body></html>',
          '````',
          '```svg',
          '<svg><title>Logo</title><circle r="10"/></svg>',
          '```',
          '```html',
          '<div>unclosed streaming block',
        ].join('\n'),
      },
    ]

    const artifacts = extractArtifactsFromMessages(messages)
    expect(artifacts.map((a) => [a.messageId, a.kind, a.title])).toEqual([
      [3, 'html', 'Sales Dashboard'],
      [3, 'svg', 'Logo'],
      [2, 'csv', 'CSV: metric, value'],
      [2, 'mermaid', 'Mermaid (flowchart)'],
    ])
  })
})

describe('sandboxed preview document builders and text helpers', () => {
  it('builds HTML passthrough/fragment docs, SVG wrappers, and offline Mermaid SVG', () => {
    const fullDoc = '<!doctype html><html><body>OK</body></html>'
    expect(buildPreviewSrcDoc({ kind: 'html', title: 'Full', content: fullDoc })).toBe(fullDoc)

    const fragDoc = buildPreviewSrcDoc({ kind: 'html', title: 'Frag', content: '<p>Hi</p>' }, { isDark: true })
    expect(fragDoc).toContain('<!doctype html>')
    expect(fragDoc).toContain('<p>Hi</p>')

    const svgDoc = buildPreviewSrcDoc({ kind: 'svg', title: 'Icon', content: '<svg viewBox="0 0 10 10"></svg>' })
    expect(svgDoc).toContain('<svg viewBox="0 0 10 10"></svg>')

    const flow = buildMermaidLocalSvg('flowchart LR\nA[Input] -->|ok| B[Output]')
    expect(flow.svg).toContain('<svg')
    expect(flow.nodeCount).toBe(2)
    expect(flow.edgeCount).toBe(1)

    const seq = buildMermaidLocalSvg('sequenceDiagram\nAlice->>Bob: Ping')
    expect(seq.svg).toContain('Alice')
    expect(seq.svg).toContain('Ping')

    const unsupported = buildMermaidLocalSvg('gantt\n  title Plan')
    expect(unsupported.svg).toBeNull()
  })

  it('avoids trailing-newline off-by-one in splitContentLines and formats/parses line refs', () => {
    expect(splitContentLines('')).toEqual([])
    expect(splitContentLines('a\nb\nc\n')).toEqual(['a', 'b', 'c'])
    expect(splitContentLines('a\r\nb\r\n')).toEqual(['a', 'b'])
    expect(splitContentLines('single')).toEqual(['single'])

    expect(formatLineReference('src/a.ts', 10)).toBe('src/a.ts:L10')
    expect(formatLineReference('src/a.ts', 25, 10)).toBe('src/a.ts:L10-L25')
    expect(formatLineReference('src/a.ts', 10, 10)).toBe('src/a.ts:L10')

    expect(stripLineSuffix('C:\\repo\\src\\a.ts:L10-L25')).toEqual({
      path: 'C:\\repo\\src\\a.ts',
      startLine: 10,
      endLine: 25,
    })
    expect(stripLineSuffix('/repo/a.ts:L7')).toEqual({ path: '/repo/a.ts', startLine: 7, endLine: undefined })
    expect(stripLineSuffix('/repo/a.ts')).toEqual({ path: '/repo/a.ts' })
  })

  it('splits breadcrumbs, formats sizes, and pretty-prints JSON safely', () => {
    expect(splitFileBreadcrumbs('/home/user/app/main.ts')).toEqual([
      { label: 'home', fullPath: '/home' },
      { label: 'user', fullPath: '/home/user' },
      { label: 'app', fullPath: '/home/user/app' },
      { label: 'main.ts', fullPath: '/home/user/app/main.ts' },
    ])
    expect(formatFileSize(512)).toBe('512 B')
    expect(formatFileSize(2048)).toBe('2.0 KB')
    expect(formatFileSize(1024 * 1024 * 1.5)).toBe('1.50 MB')

    expect(prettyPrintJson('{"a":1}')).toEqual({ ok: true, formatted: '{\n  "a": 1\n}' })
    expect(prettyPrintJson('{bad').ok).toBe(false)
  })
})
