import { describe, it, expect } from 'vitest'
import {
  parseDiffHunks,
  buildHunkPatch,
  buildSplitDiffRows,
  formatReviewCommentsPrompt,
  findingToInlineComment,
  formatFindingsPrompt,
  countSeverities,
  normalizeDiffPath,
  matchFindingToFile,
  getFileDiffFingerprint,
  normalizeBackgroundReviews,
  sumFileStats,
  sortActiveFindings,
  toSessionReviewFiles,
  readViewedStore,
  type InlineComment,
  type ReviewIssue,
} from './diffHunks'

const SAMPLE_MULTI_HUNK = [
  'diff --git a/src/math.ts b/src/math.ts',
  'index 1111111..2222222 100644',
  '--- a/src/math.ts',
  '+++ b/src/math.ts',
  '@@ -1,4 +1,5 @@ export function add(a: number, b: number)',
  ' export function add(a: number, b: number) {',
  '-  return a + b',
  '+  const sum = a + b',
  '+  return sum',
  ' }',
  ' ',
  '@@ -20,3 +21,2 @@ export function mul(a: number, b: number)',
  ' export function mul(a: number, b: number) {',
  '-  // legacy comment',
  '   return a * b',
  ' }',
  '',
].join('\n')

describe('parseDiffHunks', () => {
  it('returns an empty array for empty or whitespace input', () => {
    expect(parseDiffHunks('')).toEqual([])
    expect(parseDiffHunks('   \n\n  ')).toEqual([])
  })

  it('parses multiple hunks with accurate old/new line numbers and section headings', () => {
    const hunks = parseDiffHunks(SAMPLE_MULTI_HUNK)
    expect(hunks).toHaveLength(2)

    expect(hunks[0]).toMatchObject({
      index: 0,
      oldStart: 1,
      oldLines: 4,
      newStart: 1,
      newLines: 5,
      sectionHeading: 'export function add(a: number, b: number)',
    })
    expect(hunks[0].lines).toEqual([
      { type: 'context', oldLine: 1, newLine: 1, text: 'export function add(a: number, b: number) {' },
      { type: 'del', oldLine: 2, newLine: null, text: '  return a + b' },
      { type: 'add', oldLine: null, newLine: 2, text: '  const sum = a + b' },
      { type: 'add', oldLine: null, newLine: 3, text: '  return sum' },
      { type: 'context', oldLine: 3, newLine: 4, text: '}' },
      { type: 'context', oldLine: 4, newLine: 5, text: '' },
    ])

    expect(hunks[1]).toMatchObject({
      index: 1,
      oldStart: 20,
      oldLines: 3,
      newStart: 21,
      newLines: 2,
    })
    expect(hunks[1].lines).toEqual([
      { type: 'context', oldLine: 20, newLine: 21, text: 'export function mul(a: number, b: number) {' },
      { type: 'del', oldLine: 21, newLine: null, text: '  // legacy comment' },
      { type: 'context', oldLine: 22, newLine: 22, text: '  return a * b' },
      { type: 'context', oldLine: 23, newLine: 23, text: '}' },
    ])
  })

  it('handles omitted line counts (implicit 1), new files, and deleted files', () => {
    const singleLine = '@@ -5 +5 @@\n-old\n+new\n'
    const [h1] = parseDiffHunks(singleLine)
    expect(h1.oldStart).toBe(5)
    expect(h1.oldLines).toBe(1)
    expect(h1.newStart).toBe(5)
    expect(h1.newLines).toBe(1)
    expect(h1.lines).toEqual([
      { type: 'del', oldLine: 5, newLine: null, text: 'old' },
      { type: 'add', oldLine: null, newLine: 5, text: 'new' },
    ])

    const createdDiff = '--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1,2 @@\n+hello\n+world\n'
    const [hNew] = parseDiffHunks(createdDiff)
    expect(hNew.oldStart).toBe(0)
    expect(hNew.oldLines).toBe(0)
    expect(hNew.lines).toEqual([
      { type: 'add', oldLine: null, newLine: 1, text: 'hello' },
      { type: 'add', oldLine: null, newLine: 2, text: 'world' },
    ])

    const deletedDiff = '--- a/old.txt\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-bye\n-now\n'
    const [hDel] = parseDiffHunks(deletedDiff)
    expect(hDel.newStart).toBe(0)
    expect(hDel.newLines).toBe(0)
    expect(hDel.lines).toEqual([
      { type: 'del', oldLine: 1, newLine: null, text: 'bye' },
      { type: 'del', oldLine: 2, newLine: null, text: 'now' },
    ])
  })

  it('normalizes CRLF and does not invent an extra trailing context line', () => {
    const crlf = '--- a/a.ts\r\n+++ b/a.ts\r\n@@ -1,2 +1,2 @@\r\n line1\r\n-old\r\n+new\r\n'
    const hunks = parseDiffHunks(crlf)
    expect(hunks).toHaveLength(1)
    expect(hunks[0].lines).toHaveLength(3)
    expect(hunks[0].lines[2].text).toBe('new')
  })

  it('preserves no-newline-at-end-of-file markers on the preceding line', () => {
    const diff = [
      '--- a/eof.txt',
      '+++ b/eof.txt',
      '@@ -1 +1 @@',
      '-alpha',
      '\\ No newline at end of file',
      '+beta',
      '\\ No newline at end of file',
    ].join('\n')
    const [hunk] = parseDiffHunks(diff)
    expect(hunk.lines).toEqual([
      { type: 'del', oldLine: 1, newLine: null, text: 'alpha', noNewline: true },
      { type: 'add', oldLine: null, newLine: 1, text: 'beta', noNewline: true },
    ])
  })

  it('does not confuse content lines starting with -- or ++ inside an active hunk for file headers', () => {
    const diff = [
      '--- a/doc.md',
      '+++ b/doc.md',
      '@@ -1,2 +1,2 @@',
      '--- separator',
      '+++ plus line',
      ' footer',
    ].join('\n')
    const [hunk] = parseDiffHunks(diff)
    expect(hunk.lines).toEqual([
      { type: 'del', oldLine: 1, newLine: null, text: '-- separator' },
      { type: 'add', oldLine: null, newLine: 1, text: '++ plus line' },
      { type: 'context', oldLine: 2, newLine: 2, text: 'footer' },
    ])
  })

  it('handles stripped empty context lines inside active hunks', () => {
    const diff = '@@ -1,3 +1,3 @@\n top\n\n-mid\n+MID\n'
    const [hunk] = parseDiffHunks(diff)
    expect(hunk.lines).toHaveLength(4)
    expect(hunk.lines[1]).toEqual({ type: 'context', oldLine: 2, newLine: 2, text: '' })
  })

  it('synthesizes a fallback hunk for headerless session summary diffs', () => {
    const raw = ' const a = 1\n-const b = 2\n+const b = 3\n'
    const hunks = parseDiffHunks(raw)
    expect(hunks).toHaveLength(1)
    expect(hunks[0].header).toBe('@@ -1,2 +1,2 @@')
    expect(hunks[0].lines).toHaveLength(3)
  })
})

describe('buildHunkPatch', () => {
  it('builds a valid standalone unified patch with trailing newline and accurate counts', () => {
    const hunks = parseDiffHunks(SAMPLE_MULTI_HUNK)
    const patch = buildHunkPatch('src\\math.ts', hunks[0])

    expect(patch).toBe(
      [
        '--- a/src/math.ts',
        '+++ b/src/math.ts',
        '@@ -1,4 +1,5 @@',
        ' export function add(a: number, b: number) {',
        '-  return a + b',
        '+  const sum = a + b',
        '+  return sum',
        ' }',
        ' ',
        '',
      ].join('\n')
    )

    // Round-trip parse recovers identical lines
    const reparsed = parseDiffHunks(patch)
    expect(reparsed).toHaveLength(1)
    expect(reparsed[0].lines).toEqual(hunks[0].lines)
  })

  it('uses /dev/null headers for pure file creation and deletion hunks', () => {
    const [createdHunk] = parseDiffHunks('@@ -0,0 +1,2 @@\n+one\n+two\n')
    const createdPatch = buildHunkPatch('./src/new.ts', createdHunk, { status: 'created' })
    expect(createdPatch.startsWith('--- /dev/null\n+++ b/src/new.ts\n@@ -0,0 +1,2 @@\n')).toBe(true)

    const [deletedHunk] = parseDiffHunks('@@ -1,2 +0,0 @@\n-one\n-two\n')
    const deletedPatch = buildHunkPatch('src/old.ts', deletedHunk, { status: 'deleted' })
    expect(deletedPatch.startsWith('--- a/src/old.ts\n+++ /dev/null\n@@ -1,2 +0,0 @@\n')).toBe(true)
  })

  it('preserves no-newline markers and rename oldPath in generated patches', () => {
    const [hunk] = parseDiffHunks('@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n\\ No newline at end of file\n')
    const patch = buildHunkPatch('src/newName.ts', hunk, { status: 'renamed', oldPath: 'src/oldName.ts' })
    expect(patch).toBe(
      [
        '--- a/src/oldName.ts',
        '+++ b/src/newName.ts',
        '@@ -1,1 +1,1 @@',
        '-a',
        '\\ No newline at end of file',
        '+b',
        '\\ No newline at end of file',
        '',
      ].join('\n')
    )
  })
})

describe('buildSplitDiffRows', () => {
  it('pairs contiguous deletions and additions and pads mismatched runs with null', () => {
    const [hunk] = parseDiffHunks(
      [
        '@@ -1,6 +1,7 @@',
        ' ctx1',
        '-del1',
        '-del2',
        '+add1',
        '+add2',
        '+add3',
        ' ctx2',
        '+onlyAdd',
        '-onlyDel1',
        '-onlyDel2',
      ].join('\n')
    )

    const rows = buildSplitDiffRows(hunk.lines)
    expect(rows).toHaveLength(8)

    // Row 0: context
    expect(rows[0].left?.text).toBe('ctx1')
    expect(rows[0].right?.text).toBe('ctx1')

    // Rows 1..3: 2 dels paired with 3 adds
    expect(rows[1].left?.text).toBe('del1')
    expect(rows[1].right?.text).toBe('add1')
    expect(rows[2].left?.text).toBe('del2')
    expect(rows[2].right?.text).toBe('add2')
    expect(rows[3].left).toBeNull()
    expect(rows[3].right?.text).toBe('add3')

    // Row 4: context
    expect(rows[4].left?.text).toBe('ctx2')
    expect(rows[4].right?.text).toBe('ctx2')

    // Row 5: standalone add
    expect(rows[5].left).toBeNull()
    expect(rows[5].right?.text).toBe('onlyAdd')

    // Rows 6..7: standalone dels
    expect(rows[6].left?.text).toBe('onlyDel1')
    expect(rows[6].right).toBeNull()
    expect(rows[7].left?.text).toBe('onlyDel2')
    expect(rows[7].right).toBeNull()
  })

  it('handles standalone deletion runs cleanly', () => {
    const [hunk] = parseDiffHunks('@@ -1,3 +1,1 @@\n keep\n-drop1\n-drop2\n')
    const rows = buildSplitDiffRows(hunk.lines)
    expect(rows).toEqual([
      {
        left: { type: 'context', oldLine: 1, newLine: 1, text: 'keep' },
        right: { type: 'context', oldLine: 1, newLine: 1, text: 'keep' },
      },
      {
        left: { type: 'del', oldLine: 2, newLine: null, text: 'drop1' },
        right: null,
      },
      {
        left: { type: 'del', oldLine: 3, newLine: null, text: 'drop2' },
        right: null,
      },
    ])
  })
})

describe('formatReviewCommentsPrompt', () => {
  it('returns empty string when no non-empty comments exist', () => {
    expect(formatReviewCommentsPrompt([])).toBe('')
    expect(
      formatReviewCommentsPrompt([
        { id: '1', file: 'a.ts', line: 1, side: 'new', codeSnippet: 'x', body: '   ' },
      ])
    ).toBe('')
  })

  it('groups by file, orders by line ascending, includes snippets, and omits arrow glyphs', () => {
    const comments: InlineComment[] = [
      {
        id: 'c1',
        file: 'src/api.ts',
        line: 42,
        side: 'new',
        codeSnippet: 'const res = await fetch(url)',
        body: 'Handle non-2xx responses explicitly.',
      },
      {
        id: 'c2',
        file: 'src/ui.tsx',
        line: 10,
        side: 'old',
        codeSnippet: 'oldHandler()',
        body: 'Verify callers no longer depend on oldHandler.',
      },
      {
        id: 'c3',
        file: './src/api.ts',
        line: 12,
        side: 'new',
        codeSnippet: '',
        body: 'Validate query parameters before interpolating.',
      },
    ]

    const prompt = formatReviewCommentsPrompt(comments, { scopeLabel: 'Unstaged' })
    expect(prompt).toContain('Please address the following code review comments (Unstaged):')
    expect(prompt).toContain('### `src/api.ts`')
    expect(prompt).toContain('### `src/ui.tsx`')
    // Line 12 must appear before Line 42 inside src/api.ts
    expect(prompt.indexOf('Line 12 (new)')).toBeLessThan(prompt.indexOf('Line 42 (new)'))
    expect(prompt).toContain('const res = await fetch(url)')
    expect(prompt).toContain('Line 10 (old)')
    expect(prompt).not.toContain('→')
  })
})

describe('findings & path/background helpers', () => {
  const sampleIssues: ReviewIssue[] = [
    {
      id: 'i1',
      severity: 'low',
      dimension: 'style',
      file: 'src/b.ts',
      line: 8,
      issue: 'Unused local variable',
      suggestion: 'Remove unused declaration',
    },
    {
      id: 'i2',
      severity: 'critical',
      dimension: 'security',
      file: 'src/a.ts',
      line: 14,
      issue: 'Unvalidated path traversal',
      suggestion: 'Resolve symlinks via fs.realpathSync',
    },
    {
      id: 'i3',
      severity: 'high',
      dimension: 'bug',
      file: 'src/c.ts',
      line: null,
      issue: 'Missing error boundary',
      suggestion: '',
    },
  ]

  it('counts severities and sorts formatted findings by severity', () => {
    expect(countSeverities(sampleIssues)).toEqual({ critical: 1, high: 1, medium: 0, low: 1 })
    const prompt = formatFindingsPrompt(sampleIssues)
    expect(prompt.indexOf('[CRITICAL]')).toBeLessThan(prompt.indexOf('[HIGH]'))
    expect(prompt.indexOf('[HIGH]')).toBeLessThan(prompt.indexOf('[LOW]'))
    expect(prompt).toContain('`src/a.ts:14`')
    expect(prompt).toContain('`src/c.ts`')

    const inline = findingToInlineComment(sampleIssues[1])
    expect(inline.file).toBe('src/a.ts')
    expect(inline.line).toBe(14)
    expect(inline.body).toContain('[CRITICAL][security]')
  })

  it('matches paths across separators and repo prefixes', () => {
    expect(normalizeDiffPath('a/src\\foo.ts')).toBe('src/foo.ts')
    expect(normalizeDiffPath('./src/foo.ts')).toBe('src/foo.ts')
    expect(matchFindingToFile('app/src/utils/diffHunks.ts', 'src/utils/diffHunks.ts')).toBe(true)
    expect(matchFindingToFile('src/utils/diffHunks.ts', 'app/src/utils/diffHunks.ts')).toBe(true)
    expect(matchFindingToFile('src/other.ts', 'src/utils/diffHunks.ts')).toBe(false)
  })

  it('generates stable file diff fingerprints that change when diff content changes', () => {
    const fp1 = getFileDiffFingerprint({ path: 'a.ts', status: 'modified', added: 2, removed: 1, diff: '+a\n+b\n-c' })
    const fp2 = getFileDiffFingerprint({ path: 'a.ts', status: 'modified', added: 2, removed: 1, diff: '+a\n+b\n-c' })
    const fp3 = getFileDiffFingerprint({ path: 'a.ts', status: 'modified', added: 2, removed: 1, diff: '+a\n+x\n-c' })
    expect(fp1).toBe(fp2)
    expect(fp1).not.toBe(fp3)
  })

  it('normalizes background review responses across array and wrapped shapes', () => {
    const wrapped = {
      success: true,
      items: [
        {
          id: 7,
          title: 'background-review: commit abc123',
          status: 'done',
          created_at: '2026-12-06 08:00:00',
          result: JSON.stringify({
            summary: '1 issue found',
            issues: [
              {
                severity: 'high',
                dimension: 'bug',
                file: 'src/app.ts',
                line: 22,
                issue: 'Null dereference possible',
                suggestion: 'Guard against null',
              },
            ],
          }),
        },
      ],
    }
    const normalized = normalizeBackgroundReviews(wrapped)
    expect(normalized).toHaveLength(1)
    expect(normalized[0].id).toBe(7)
    expect(normalized[0].summary).toBe('1 issue found')
    expect(normalized[0].issues).toHaveLength(1)
    expect(normalized[0].issues[0]).toMatchObject({
      severity: 'high',
      dimension: 'bug',
      file: 'src/app.ts',
      line: 22,
    })
  })

  it('aggregates file stats, sorts active non-dismissed findings, converts session files, and guards storage in node', () => {
    expect(sumFileStats([{ added: 4, removed: 1 }, { added: 3, removed: 2 }])).toEqual({ added: 7, removed: 3 })
    const active = sortActiveFindings(sampleIssues, { i2: true })
    expect(active.map((i) => i.id)).toEqual(['i3', 'i1'])
    const converted = toSessionReviewFiles([
      { path: 'src/x.ts', status: 'modified', added: 2, removed: 1, diffs: ['@@ -1 +1 @@\n-a\n+b', '@@ -5 +5 @@\n-c\n+d'], turnsCount: 2 },
    ])
    expect(converted[0]).toMatchObject({ path: 'src/x.ts', status: 'modified', added: 2, removed: 1, turnsCount: 2 })
    expect(converted[0].diff).toContain('@@ -1 +1 @@')
    expect(converted[0].diff).toContain('@@ -5 +5 @@')
    expect(readViewedStore(42)).toEqual({})
  })
})
