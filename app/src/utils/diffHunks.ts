// ─────────────────────────────────────────────────────────────────────────────
// app/src/utils/diffHunks.ts
//
// Pure unified-diff hunk parser, standalone per-hunk patch builder, side-by-side
// split-row builder, inline review comment formatter, and AI review finding
// normalization helpers. Zero React/DOM/Electron imports for fast unit testing.
// ─────────────────────────────────────────────────────────────────────────────

export type DiffLineType = 'context' | 'add' | 'del'

export interface DiffLine {
  type: DiffLineType
  oldLine: number | null
  newLine: number | null
  text: string
  noNewline?: boolean
}

export interface DiffHunk {
  index: number
  header: string
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  sectionHeading: string
  lines: DiffLine[]
}

export interface SplitDiffRow {
  left: DiffLine | null
  right: DiffLine | null
}

export interface InlineComment {
  id: string
  file: string
  line: number
  side: 'old' | 'new'
  codeSnippet: string
  body: string
}

export type ReviewSeverity = 'critical' | 'high' | 'medium' | 'low'

export interface ReviewIssue {
  id: string
  severity: ReviewSeverity
  dimension: string
  file: string
  line: number | null
  issue: string
  suggestion: string
}

export interface BackgroundReviewEntry {
  id: string | number
  title: string
  status: string
  createdAt?: string
  sessionId?: number | null
  files: string[]
  summary: string
  issues: ReviewIssue[]
}

export type ReviewScope = 'unstaged' | 'staged' | 'all' | 'branch' | 'session'

export interface ReviewFileItem {
  path: string
  status: 'created' | 'modified' | 'deleted' | 'renamed'
  added: number
  removed: number
  diff: string
  staged?: boolean
  unstaged?: boolean
  untracked?: boolean
  turnsCount?: number
}

export interface GitDiffResponse {
  success: boolean
  isGitRepo?: boolean
  branch?: string
  baseBranch?: string
  files?: ReviewFileItem[]
  error?: string
}

export interface ReviewRunResponse {
  success: boolean
  issues?: ReviewIssue[]
  summary?: string
  modelName?: string
  error?: string
}

export const REVIEW_SCOPES: ReadonlyArray<{ id: ReviewScope; key: string; label: string }> = [
  { id: 'unstaged', key: 'review.scope_unstaged', label: 'Unstaged' },
  { id: 'staged', key: 'review.scope_staged', label: 'Staged' },
  { id: 'all', key: 'review.scope_all', label: 'All' },
  { id: 'branch', key: 'review.scope_branch', label: 'Branch' },
  { id: 'session', key: 'review.scope_session', label: 'Session' },
]

export interface BuildHunkPatchOptions {
  status?: 'created' | 'modified' | 'deleted' | 'renamed'
  oldPath?: string
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/
const NO_NEWLINE_MARKER = '\\ No newline at end of file'

const VALID_SEVERITIES = new Set<ReviewSeverity>(['critical', 'high', 'medium', 'low'])

export const SEVERITY_ORDER: Record<ReviewSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
}

function isGitMetaLine(line: string): boolean {
  return (
    line.startsWith('diff --git ') ||
    line.startsWith('index ') ||
    line.startsWith('new file mode ') ||
    line.startsWith('deleted file mode ') ||
    line.startsWith('old mode ') ||
    line.startsWith('new mode ') ||
    line.startsWith('similarity index ') ||
    line.startsWith('dissimilarity index ') ||
    line.startsWith('rename from ') ||
    line.startsWith('rename to ') ||
    line.startsWith('copy from ') ||
    line.startsWith('copy to ') ||
    line.startsWith('Binary files ') ||
    line.startsWith('GIT binary patch')
  )
}

function isFileHeaderLine(line: string): boolean {
  return line.startsWith('--- ') || line.startsWith('+++ ')
}

/**
 * Normalize a file path for cross-platform diff matching and git patches.
 * Converts backslashes to forward slashes and strips leading `./`, `a/`, or `b/`.
 */
export function normalizeDiffPath(rawPath: string): string {
  let p = String(rawPath || '').trim().replace(/\\/g, '/')
  while (p.startsWith('./')) p = p.slice(2)
  if (p.startsWith('a/') || p.startsWith('b/')) {
    p = p.slice(2)
  }
  return p
}

/**
 * Match a reviewer-reported file path against a diff file path.
 * Handles relative vs absolute paths and optional repo subdir prefixes (e.g. `app/`).
 */
export function matchFindingToFile(findingFile: string, diffFilePath: string): boolean {
  const a = normalizeDiffPath(findingFile)
  const b = normalizeDiffPath(diffFilePath)
  if (!a || !b) return false
  if (a === b) return true
  if (a.endsWith('/' + b) || b.endsWith('/' + a)) return true
  return false
}

/**
 * Parse a unified git diff string into structured hunks with accurate old/new
 * line numbers and `\ No newline at end of file` preservation.
 */
export function parseDiffHunks(rawDiff: string): DiffHunk[] {
  if (!rawDiff || !rawDiff.trim()) return []

  const normalized = rawDiff.replace(/\r\n/g, '\n')
  const rawLines = normalized.split('\n')
  // Strip single trailing empty element produced by a final newline so it is
  // never mistaken for an extra blank context line at the end of the last hunk.
  if (normalized.endsWith('\n') && rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop()
  }

  const hunks: DiffHunk[] = []
  let current: DiffHunk | null = null
  let curOld = 0
  let curNew = 0
  let remOld = 0
  let remNew = 0
  let sawAnyHunkHeader = false

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]
    const hunkMatch = line.match(HUNK_HEADER_RE)

    if (hunkMatch) {
      sawAnyHunkHeader = true
      const oldStart = parseInt(hunkMatch[1], 10)
      const oldLines = hunkMatch[2] !== undefined ? parseInt(hunkMatch[2], 10) : 1
      const newStart = parseInt(hunkMatch[3], 10)
      const newLines = hunkMatch[4] !== undefined ? parseInt(hunkMatch[4], 10) : 1
      const sectionHeading = (hunkMatch[5] || '').trim()

      current = {
        index: hunks.length,
        header: line,
        oldStart,
        oldLines,
        newStart,
        newLines,
        sectionHeading,
        lines: [],
      }
      hunks.push(current)
      curOld = oldStart
      curNew = newStart
      remOld = oldLines
      remNew = newLines
      continue
    }

    if (!current) {
      // Before first @@ header: ignore standard git diff headers
      continue
    }

    const hunkActive = remOld > 0 || remNew > 0

    if (line === NO_NEWLINE_MARKER || line.startsWith('\\ ')) {
      const prev = current.lines[current.lines.length - 1]
      if (prev) prev.noNewline = true
      continue
    }

    // Outside an active hunk body, file metadata headers end the current hunk
    if (!hunkActive && (isGitMetaLine(line) || isFileHeaderLine(line))) {
      current = null
      continue
    }

    if (line.startsWith('+')) {
      current.lines.push({
        type: 'add',
        oldLine: null,
        newLine: curNew++,
        text: line.slice(1),
      })
      remNew = Math.max(0, remNew - 1)
    } else if (line.startsWith('-')) {
      current.lines.push({
        type: 'del',
        oldLine: curOld++,
        newLine: null,
        text: line.slice(1),
      })
      remOld = Math.max(0, remOld - 1)
    } else if (line.startsWith(' ')) {
      current.lines.push({
        type: 'context',
        oldLine: curOld++,
        newLine: curNew++,
        text: line.slice(1),
      })
      remOld = Math.max(0, remOld - 1)
      remNew = Math.max(0, remNew - 1)
    } else if (line === '' && remOld > 0 && remNew > 0) {
      // Some diff generators strip the single leading space on empty context lines
      current.lines.push({
        type: 'context',
        oldLine: curOld++,
        newLine: curNew++,
        text: '',
      })
      remOld = Math.max(0, remOld - 1)
      remNew = Math.max(0, remNew - 1)
    }
  }

  // Fallback for simplified headerless diffs (e.g. turn-level session summaries
  // that contain +/- lines without @@ hunk markers).
  if (!sawAnyHunkHeader) {
    const fallbackLines: DiffLine[] = []
    let oLine = 1
    let nLine = 1
    for (const line of rawLines) {
      if (isGitMetaLine(line) || isFileHeaderLine(line)) continue
      if (line === NO_NEWLINE_MARKER) {
        const prev = fallbackLines[fallbackLines.length - 1]
        if (prev) prev.noNewline = true
        continue
      }
      if (line.startsWith('+')) {
        fallbackLines.push({ type: 'add', oldLine: null, newLine: nLine++, text: line.slice(1) })
      } else if (line.startsWith('-')) {
        fallbackLines.push({ type: 'del', oldLine: oLine++, newLine: null, text: line.slice(1) })
      } else if (line.startsWith(' ')) {
        fallbackLines.push({ type: 'context', oldLine: oLine++, newLine: nLine++, text: line.slice(1) })
      }
    }
    if (fallbackLines.length > 0) {
      const oldLines = fallbackLines.filter((l) => l.type !== 'add').length
      const newLines = fallbackLines.filter((l) => l.type !== 'del').length
      const oldStart = oldLines === 0 ? 0 : 1
      const newStart = newLines === 0 ? 0 : 1
      hunks.push({
        index: 0,
        header: `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`,
        oldStart,
        oldLines,
        newStart,
        newLines,
        sectionHeading: '',
        lines: fallbackLines,
      })
    }
  }

  return hunks
}

/**
 * Build a standalone unified patch string for a single hunk that `git apply`
 * (including `--cached` and `-R`) accepts cleanly.
 */
export function buildHunkPatch(
  filePath: string,
  hunk: DiffHunk,
  opts: BuildHunkPatchOptions = {}
): string {
  const cleanPath = normalizeDiffPath(filePath)
  const cleanOldPath = opts.oldPath ? normalizeDiffPath(opts.oldPath) : cleanPath

  const oldCount = hunk.lines.filter((l) => l.type !== 'add').length
  const newCount = hunk.lines.filter((l) => l.type !== 'del').length
  const oldStart = oldCount === 0 ? 0 : hunk.oldStart
  const newStart = newCount === 0 ? 0 : hunk.newStart

  const isPureCreation = opts.status === 'created' && oldStart === 0 && oldCount === 0
  const isPureDeletion = opts.status === 'deleted' && newStart === 0 && newCount === 0

  const headerLines: string[] = [
    isPureCreation ? '--- /dev/null' : `--- a/${cleanOldPath}`,
    isPureDeletion ? '+++ /dev/null' : `+++ b/${cleanPath}`,
    `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`,
  ]

  const bodyLines: string[] = []
  for (const line of hunk.lines) {
    const prefix = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '
    bodyLines.push(`${prefix}${line.text}`)
    if (line.noNewline) {
      bodyLines.push(NO_NEWLINE_MARKER)
    }
  }

  return [...headerLines, ...bodyLines].join('\n') + '\n'
}

/**
 * Convert linear unified hunk lines into paired side-by-side rows for Split Diff.
 * Contiguous deletion runs followed by addition runs are paired row-by-row;
 * shorter sides are padded with null.
 */
export function buildSplitDiffRows(lines: DiffLine[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    if (line.type === 'context') {
      rows.push({ left: line, right: line })
      i++
      continue
    }

    if (line.type === 'del') {
      const dels: DiffLine[] = []
      while (i < lines.length && lines[i].type === 'del') {
        dels.push(lines[i++])
      }
      const adds: DiffLine[] = []
      while (i < lines.length && lines[i].type === 'add') {
        adds.push(lines[i++])
      }
      const maxLen = Math.max(dels.length, adds.length)
      for (let k = 0; k < maxLen; k++) {
        rows.push({
          left: dels[k] ?? null,
          right: adds[k] ?? null,
        })
      }
      continue
    }

    // Standalone addition run (no immediately preceding deletion)
    rows.push({ left: null, right: line })
    i++
  }

  return rows
}

/**
 * Format batched inline review comments into a structured, actionable prompt
 * grouped by file and ordered by line number.
 */
export function formatReviewCommentsPrompt(
  comments: InlineComment[],
  opts?: { scopeLabel?: string }
): string {
  const valid = comments.filter((c) => c && c.body && c.body.trim().length > 0)
  if (valid.length === 0) return ''

  const grouped = new Map<string, InlineComment[]>()
  for (const c of valid) {
    const key = normalizeDiffPath(c.file) || c.file
    const list = grouped.get(key)
    if (list) list.push(c)
    else grouped.set(key, [c])
  }

  const intro = opts?.scopeLabel
    ? `Please address the following code review comments (${opts.scopeLabel}):`
    : 'Please address the following code review comments:'

  const sections: string[] = [intro]

  for (const [file, list] of grouped.entries()) {
    const sorted = [...list].sort((a, b) => {
      if (a.line !== b.line) return a.line - b.line
      return a.side === b.side ? 0 : a.side === 'old' ? -1 : 1
    })

    const fileLines: string[] = [`### \`${file}\``]
    for (const item of sorted) {
      const sideLabel = item.side === 'old' ? 'old' : 'new'
      const bodyText = item.body.trim().replace(/\r\n/g, '\n')
      fileLines.push(`- **Line ${item.line} (${sideLabel})**: ${bodyText}`)
      const snippet = (item.codeSnippet || '').trimEnd()
      if (snippet) {
        fileLines.push('  ```')
        for (const sLine of snippet.replace(/\r\n/g, '\n').split('\n')) {
          fileLines.push(`  ${sLine}`)
        }
        fileLines.push('  ```')
      }
    }
    sections.push(fileLines.join('\n'))
  }

  return sections.join('\n\n')
}

/**
 * Convert a structured AI Code Review finding into an InlineComment entry for
 * dispatching via `aether:send-review-comments`.
 */
export function findingToInlineComment(issue: ReviewIssue): InlineComment {
  const parts = [`[${issue.severity.toUpperCase()}][${issue.dimension}] ${issue.issue.trim()}`]
  if (issue.suggestion && issue.suggestion.trim()) {
    parts.push(`Suggested fix: ${issue.suggestion.trim()}`)
  }
  return {
    id: `finding:${issue.id}`,
    file: issue.file || 'unknown',
    line: typeof issue.line === 'number' && issue.line > 0 ? issue.line : 1,
    side: 'new',
    codeSnippet: '',
    body: parts.join(' — '),
  }
}

/**
 * Format one or more AI Code Review findings into a clean actionable fix prompt.
 */
export function formatFindingsPrompt(issues: ReviewIssue[]): string {
  if (!issues.length) return ''
  const sorted = [...issues].sort((a, b) => {
    const sevDiff = (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9)
    if (sevDiff !== 0) return sevDiff
    return (a.file || '').localeCompare(b.file || '')
  })

  const lines: string[] = [
    sorted.length === 1
      ? 'Please fix the following code review finding:'
      : `Please fix the following ${sorted.length} code review findings:`,
    '',
  ]

  for (const item of sorted) {
    const loc = item.line != null ? `${item.file}:${item.line}` : item.file
    lines.push(`- **[${item.severity.toUpperCase()}] [${item.dimension}]** \`${loc}\`: ${item.issue.trim()}`)
    if (item.suggestion && item.suggestion.trim()) {
      lines.push(`  - Suggested fix: ${item.suggestion.trim()}`)
    }
  }

  return lines.join('\n')
}

/**
 * Count findings per severity tier.
 */
export function countSeverities(issues: ReviewIssue[]): Record<ReviewSeverity, number> {
  const counts: Record<ReviewSeverity, number> = { critical: 0, high: 0, medium: 0, low: 0 }
  for (const issue of issues) {
    if (VALID_SEVERITIES.has(issue.severity)) {
      counts[issue.severity]++
    }
  }
  return counts
}

/**
 * Compute a lightweight fingerprint for a single file diff so `Viewed` status
 * automatically resets when the file's diff content changes.
 */
export function getFileDiffFingerprint(file: {
  path: string
  status: string
  added: number
  removed: number
  diff?: string
}): string {
  const diff = file.diff || ''
  let hash = 2166136261
  for (let i = 0; i < diff.length; i++) {
    hash ^= diff.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return `${file.status}:${file.added}:${file.removed}:${diff.length}:${(hash >>> 0).toString(36)}`
}

function normalizeReviewIssue(raw: unknown, fallbackId: string): ReviewIssue | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const issue = typeof r.issue === 'string' ? r.issue.trim() : ''
  if (!issue) return null
  const rawSev = typeof r.severity === 'string' ? r.severity.toLowerCase() : 'medium'
  const severity: ReviewSeverity = VALID_SEVERITIES.has(rawSev as ReviewSeverity)
    ? (rawSev as ReviewSeverity)
    : 'medium'
  const lineVal = typeof r.line === 'number' && Number.isFinite(r.line) && r.line > 0 ? Math.floor(r.line) : null
  return {
    id: typeof r.id === 'string' && r.id.trim() ? r.id : fallbackId,
    severity,
    dimension: typeof r.dimension === 'string' && r.dimension.trim() ? r.dimension : 'bug',
    file: typeof r.file === 'string' ? r.file : '',
    line: lineVal,
    issue,
    suggestion: typeof r.suggestion === 'string' ? r.suggestion.trim() : '',
  }
}

/**
 * Safely normalize the response from `window.electronAPI.review.listBackground`
 * regardless of whether the backend returns an array or `{ items / reviews }`,
 * and whether `result` is already parsed or JSON-encoded.
 */
export function normalizeBackgroundReviews(raw: unknown): BackgroundReviewEntry[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object'
      ? (Array.isArray((raw as Record<string, unknown>).items)
          ? (raw as Record<string, unknown>).items
          : Array.isArray((raw as Record<string, unknown>).reviews)
            ? (raw as Record<string, unknown>).reviews
            : [])
      : []

  if (!Array.isArray(list)) return []

  const entries: BackgroundReviewEntry[] = []
  for (let idx = 0; idx < list.length; idx++) {
    const row = list[idx]
    if (!row || typeof row !== 'object') continue
    const r = row as Record<string, unknown>

    let parsedResult: Record<string, unknown> = {}
    if (r.result && typeof r.result === 'string') {
      try {
        const parsed = JSON.parse(r.result)
        if (parsed && typeof parsed === 'object') parsedResult = parsed as Record<string, unknown>
      } catch {
        parsedResult = { summary: r.result }
      }
    } else if (r.result && typeof r.result === 'object') {
      parsedResult = r.result as Record<string, unknown>
    }

    const rawIssues = Array.isArray(r.issues)
      ? r.issues
      : Array.isArray(parsedResult.issues)
        ? parsedResult.issues
        : []

    const id = (typeof r.id === 'string' || typeof r.id === 'number') ? r.id : `bg-${idx}`
    const issues: ReviewIssue[] = []
    for (let j = 0; j < rawIssues.length; j++) {
      const normalized = normalizeReviewIssue(rawIssues[j], `bg-${id}-${j}`)
      if (normalized) issues.push(normalized)
    }

    const rawFiles = Array.isArray(r.files)
      ? r.files
      : Array.isArray(parsedResult.files)
        ? parsedResult.files
        : []

    const summary =
      typeof r.summary === 'string' && r.summary.trim()
        ? r.summary.trim()
        : typeof parsedResult.summary === 'string'
          ? parsedResult.summary.trim()
          : ''

    entries.push({
      id,
      title: typeof r.title === 'string' && r.title.trim() ? r.title.trim() : 'background-review',
      status: typeof r.status === 'string' ? r.status : 'done',
      createdAt:
        typeof r.createdAt === 'string'
          ? r.createdAt
          : typeof r.created_at === 'string'
            ? r.created_at
            : undefined,
      sessionId:
        typeof r.sessionId === 'number'
          ? r.sessionId
          : typeof r.session_id === 'number'
            ? r.session_id
            : null,
      files: rawFiles.filter((f): f is string => typeof f === 'string' && f.length > 0),
      summary,
      issues,
    })
  }

  return entries
}

/** Sum added/removed counts across review files. */
export function sumFileStats(files: ReadonlyArray<{ added: number; removed: number }>): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const f of files) {
    added += f.added || 0
    removed += f.removed || 0
  }
  return { added, removed }
}

/** Filter out dismissed issues and sort remaining issues by severity descending. */
export function sortActiveFindings(issues: ReadonlyArray<ReviewIssue>, dismissedIds: Record<string, boolean>): ReviewIssue[] {
  return issues
    .filter((i) => !dismissedIds[i.id])
    .sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9))
}

const VIEWED_STORAGE_PREFIX = 'aether:review-viewed:'

export function readViewedStore(sessionId: number | null): Record<string, string> {
  if (typeof window === 'undefined' || !window.localStorage) return {}
  try {
    const raw = window.localStorage.getItem(`${VIEWED_STORAGE_PREFIX}${sessionId ?? 'global'}`)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {}
  } catch {
    return {}
  }
}

export function writeViewedStore(sessionId: number | null, map: Record<string, string>): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    window.localStorage.setItem(`${VIEWED_STORAGE_PREFIX}${sessionId ?? 'global'}`, JSON.stringify(map))
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

/** Convert session turn-aggregated file summaries into ReviewFileItem entries. */
export function toSessionReviewFiles(
  files: ReadonlyArray<{ path: string; absPath?: string; status: 'created' | 'modified' | 'deleted'; added: number; removed: number; diffs: string[]; turnsCount?: number }>
): ReviewFileItem[] {
  const counts = new Map<string, number>()
  for (const f of files) {
    counts.set(f.path, (counts.get(f.path) || 0) + 1)
  }
  return files.map((f) => ({
    path: (counts.get(f.path) || 0) > 1 && f.absPath ? f.absPath : f.path,
    status: f.status,
    added: f.added,
    removed: f.removed,
    diff: f.diffs.join('\n'),
    turnsCount: f.turnsCount,
  }))
}


