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

export type NeedsYouKind = 'permission' | 'question' | 'interrupted' | 'ready'

export interface NeedsYouEntry {
  id: string
  kind: NeedsYouKind
  priority: number
  sessionId: number
  sessionTitle: string
  label: string
  subagentId?: string
  reasonTag?: string
}

const NEEDS_YOU_PRIORITY: Record<NeedsYouKind, number> = {
  permission: 0,
  question: 1,
  interrupted: 2,
  ready: 3,
}

export function buildNeedsYouItems(input: {
  sessions: Array<{ id: number; title?: string | null }>
  permissionRequests: Array<{ reqId: string; sessionId: number; name: string }>
  pendingQuestions: Array<{ reqId: string; sessionId?: number | null; questions?: Array<{ question?: string }> }>
  sessionStatusById?: Record<number, 'unread' | 'error'>
  subagents?: Array<{ id: string; parentSessionId?: number | null; name?: string; status?: string | null; error?: string | null }>
  questionFallbackLabel?: string
  interruptedFallbackLabel?: string
  readyFallbackLabel?: string
}): NeedsYouEntry[] {
  const titleById = new Map(input.sessions.map((s) => [s.id, s.title || `#${s.id}`]))
  const out: NeedsYouEntry[] = []
  const seenSessionsWithErr = new Set<number>()

  for (const r of input.permissionRequests) {
    out.push({
      id: `perm:${r.reqId}`,
      kind: 'permission',
      priority: NEEDS_YOU_PRIORITY.permission,
      sessionId: r.sessionId,
      sessionTitle: titleById.get(r.sessionId) || `#${r.sessionId}`,
      label: r.name,
      reasonTag: 'permission',
    })
  }

  for (const q of input.pendingQuestions) {
    if (q.sessionId == null) continue
    out.push({
      id: `q:${q.reqId}`,
      kind: 'question',
      priority: NEEDS_YOU_PRIORITY.question,
      sessionId: q.sessionId,
      sessionTitle: titleById.get(q.sessionId) || `#${q.sessionId}`,
      label: q.questions?.[0]?.question || input.questionFallbackLabel || 'Question',
      reasonTag: 'question',
    })
  }

  if (input.sessionStatusById) {
    for (const [rawId, status] of Object.entries(input.sessionStatusById)) {
      const sid = Number(rawId)
      if (!Number.isFinite(sid)) continue
      if (status === 'error') {
        seenSessionsWithErr.add(sid)
        out.push({
          id: `sess-err:${sid}`,
          kind: 'interrupted',
          priority: NEEDS_YOU_PRIORITY.interrupted,
          sessionId: sid,
          sessionTitle: titleById.get(sid) || `#${sid}`,
          label: input.interruptedFallbackLabel || 'Interrupted / error',
          reasonTag: 'error',
        })
      } else if (status === 'unread') {
        out.push({
          id: `sess-ready:${sid}`,
          kind: 'ready',
          priority: NEEDS_YOU_PRIORITY.ready,
          sessionId: sid,
          sessionTitle: titleById.get(sid) || `#${sid}`,
          label: input.readyFallbackLabel || 'Result ready',
          reasonTag: 'ready',
        })
      }
    }
  }

  if (Array.isArray(input.subagents)) {
    for (const sa of input.subagents) {
      if (!sa || !sa.id) continue
      const sid = sa.parentSessionId != null ? Number(sa.parentSessionId) : NaN
      if (!Number.isFinite(sid)) continue
      const st = String(sa.status || '').toLowerCase()
      if (st === 'error' || st === 'failed' || st === 'timeout' || st === 'stalled') {
        const isQuota = /quota|rate.?limit|429|limit exceeded/i.test(String(sa.error || ''))
        out.push({
          id: `sa-int:${sa.id}`,
          kind: 'interrupted',
          priority: NEEDS_YOU_PRIORITY.interrupted,
          sessionId: sid,
          sessionTitle: titleById.get(sid) || `#${sid}`,
          label: sa.name || sa.id,
          subagentId: sa.id,
          reasonTag: isQuota ? 'quota' : st,
        })
      } else if ((st === 'done' || st === 'completed') && !seenSessionsWithErr.has(sid)) {
        out.push({
          id: `sa-done:${sa.id}`,
          kind: 'ready',
          priority: NEEDS_YOU_PRIORITY.ready,
          sessionId: sid,
          sessionTitle: titleById.get(sid) || `#${sid}`,
          label: sa.name || sa.id,
          subagentId: sa.id,
          reasonTag: 'done',
        })
      }
    }
  }

  return out.sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id))
}
