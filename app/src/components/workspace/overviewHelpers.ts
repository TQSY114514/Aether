// ─────────────────────────────────────────────────────────────────────────────
// app/src/components/workspace/overviewHelpers.ts
//
// Pure helpers for the right-hand Overview panel (PR list normalization,
// GitHub URL validation, slice helpers, and artifact kind labels).
// ─────────────────────────────────────────────────────────────────────────────

import type { PreviewKind } from './workspaceState'

export interface OverviewPullRequest {
  number: number
  title: string
  state: 'OPEN' | 'MERGED' | 'CLOSED' | string
  url: string
  headRefName?: string
  updatedAt?: string
  isDraft?: boolean
}

export type PrTone = 'success' | 'accent' | 'error' | 'muted'

export const OVERVIEW_DEFAULT_PR_LIMIT = 4
export const OVERVIEW_DEFAULT_SUBAGENT_LIMIT = 4
export const OVERVIEW_DEFAULT_ARTIFACT_LIMIT = 6

export function isSafeGitHubPrUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  const trimmed = raw.trim()
  if (!/^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+(?:[/?#].*)?$/i.test(trimmed)) {
    return false
  }
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === 'github.com'
  } catch {
    return false
  }
}

export function getPrStateTone(state: string, isDraft?: boolean): PrTone {
  const upper = String(state || '').toUpperCase()
  if (upper === 'MERGED') return 'accent'
  if (upper === 'CLOSED') return 'error'
  if (upper === 'OPEN') return isDraft ? 'muted' : 'success'
  return 'muted'
}

export function getPrStateLabel(state: string, isDraft?: boolean): string {
  const upper = String(state || '').toUpperCase()
  if (upper === 'MERGED') return 'MERGED'
  if (upper === 'CLOSED') return 'CLOSED'
  if (upper === 'OPEN') return isDraft ? 'DRAFT' : 'OPEN'
  return upper || 'PR'
}

export function normalizePullRequests(raw: unknown): OverviewPullRequest[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .filter((item) => typeof item.number === 'number' && Number.isFinite(item.number) && typeof item.title === 'string')
    .map((item) => ({
      number: item.number as number,
      title: String(item.title).trim(),
      state: String(item.state || 'OPEN').toUpperCase(),
      url: isSafeGitHubPrUrl(item.url) ? item.url : '',
      headRefName: typeof item.headRefName === 'string' ? item.headRefName : undefined,
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : undefined,
      isDraft: Boolean(item.isDraft),
    }))
}

export function sliceWithOverflow<T>(items: T[], limit: number, expanded: boolean): { visible: T[]; hiddenCount: number } {
  const safeLimit = Math.max(1, limit)
  if (expanded || items.length <= safeLimit) {
    return { visible: items, hiddenCount: 0 }
  }
  return {
    visible: items.slice(0, safeLimit),
    hiddenCount: items.length - safeLimit,
  }
}

export function getArtifactKindLabel(kind: PreviewKind): string {
  switch (kind) {
    case 'html': return 'HTML'
    case 'svg': return 'SVG'
    case 'mermaid': return 'MMD'
    case 'csv': return 'CSV'
    case 'markdown': return 'MD'
    case 'code': return 'CODE'
    default: return 'FILE'
  }
}

export function extractWorkspaceBasename(cwd?: string | null): string {
  if (!cwd || typeof cwd !== 'string') return ''
  const trimmed = cwd.replace(/[\\/]+$/, '')
  if (!trimmed) return ''
  const parts = trimmed.split(/[\\/]/)
  return parts[parts.length - 1] || trimmed
}
