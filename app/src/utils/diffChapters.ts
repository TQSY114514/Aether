// ───────────────────────────────────────────────────────────────────────────
// Guided Diff Chapters (Capy PR Guides pattern).
// Groups large diffs into logical module chapters ordered by risk level and
// folds generated/lock files by default so reviewers focus on high-impact code.
// ───────────────────────────────────────────────────────────────────────────

export type DiffRiskLevel = 'high' | 'medium' | 'low'

export interface DiffChapterFile {
  path: string
  added?: number
  removed?: number
  risk: DiffRiskLevel
  generated: boolean
}

export interface DiffChapter {
  id: string
  title: string
  risk: DiffRiskLevel
  generated: boolean
  files: DiffChapterFile[]
  totalAdded: number
  totalRemoved: number
}

const HIGH_RISK_RE = /(?:^|\/)(?:security|sandbox|permissions?|policy|database|migrations?|preload|ipc|env\.d\.ts|\.env(?:\.[^/]+)?|featureFlags|package\.json|secrets?)(?:$|[-_/.a-zA-Z0-9]*)/i
const AUTH_SEGMENT_RE = /(?:^|\/)[Aa]uth(?:$|[-_/.]|[A-Z])/
const GENERATED_RE = /(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|go\.sum|app\/src\/utils\/i18n\.ts|\/locales\/[^/]+\.ts$|\.min\.(?:js|css)$|\.snap$)/i

export function isGeneratedDiffPath(filePath: string): boolean {
  return GENERATED_RE.test(String(filePath || '').replace(/\\/g, '/'))
}

export function classifyDiffRisk(filePath: string): DiffRiskLevel {
  const norm = String(filePath || '').replace(/\\/g, '/')
  if (isGeneratedDiffPath(norm)) return 'low'
  if (/(?:^|\/)(?:test|tests|__tests__|docs?)\//i.test(norm) || /\.md$/i.test(norm)) return 'low'
  if (AUTH_SEGMENT_RE.test(norm) || HIGH_RISK_RE.test(norm)) return 'high'
  return 'medium'
}

function chapterKeyFor(filePath: string): string {
  const norm = String(filePath || '').replace(/\\/g, '/').replace(/^\.\//, '')
  if (isGeneratedDiffPath(norm)) return 'generated'
  const parts = norm.split('/').filter(Boolean)
  if (parts.length <= 1) return 'root'
  if (parts.length === 2) return parts[0]
  if (parts[0] === 'app' && parts.length >= 4) {
    return `${parts[0]}/${parts[1]}/${parts[2]}`
  }
  return `${parts[0]}/${parts[1]}`
}

const RISK_ORDER: Record<DiffRiskLevel, number> = { high: 0, medium: 1, low: 2 }

export function groupDiffIntoChapters(
  files: Array<{ path: string; added?: number; removed?: number }>
): DiffChapter[] {
  const map = new Map<string, DiffChapter>()
  for (const raw of files || []) {
    const filePath = String(raw?.path || '').trim()
    if (!filePath) continue
    const key = chapterKeyFor(filePath)
    const generated = isGeneratedDiffPath(filePath)
    const risk = classifyDiffRisk(filePath)
    const added = Math.max(0, Number(raw?.added) || 0)
    const removed = Math.max(0, Number(raw?.removed) || 0)

    let chapter = map.get(key)
    if (!chapter) {
      chapter = {
        id: key,
        title: key === 'generated' ? 'Generated & Lockfiles' : key,
        risk,
        generated,
        files: [],
        totalAdded: 0,
        totalRemoved: 0,
      }
      map.set(key, chapter)
    }
    chapter.files.push({ path: filePath, added, removed, risk, generated })
    chapter.generated = chapter.generated || generated
    chapter.totalAdded += added
    chapter.totalRemoved += removed
    if (RISK_ORDER[risk] < RISK_ORDER[chapter.risk]) {
      chapter.risk = risk
    }
  }

  return Array.from(map.values())
    .map((ch) => ({
      ...ch,
      files: ch.files.slice().sort((a, b) => RISK_ORDER[a.risk] - RISK_ORDER[b.risk] || a.path.localeCompare(b.path)),
    }))
    .sort((a, b) => {
      if (a.generated !== b.generated) return a.generated ? 1 : -1
      if (RISK_ORDER[a.risk] !== RISK_ORDER[b.risk]) return RISK_ORDER[a.risk] - RISK_ORDER[b.risk]
      return a.title.localeCompare(b.title)
    })
}
