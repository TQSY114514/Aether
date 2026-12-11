import type { Session } from '@/types'

export type SidebarGroupMode = 'time' | 'workspace'
export type SidebarGroupKind =
  | 'needs_input'
  | 'running'
  | 'attention'
  | 'pinned'
  | 'workspace'
  | 'time'

export interface SidebarGroup {
  id: string
  label: string
  fullPath?: string
  sessions: Session[]
  count: number
  kind?: SidebarGroupKind
}

export interface SessionGroupingLabels {
  needsInput: string
  running: string
  attention: string
  pinned: string
  today: string
  yesterday: string
  week: string
  older: string
  noWorkspace: string
}

export interface GetSessionGroupsInput {
  sessions: Session[]
  needsInputIds: Set<number>
  streamingIds: Set<number>
  sessionStatusById: Record<number, 'unread' | 'error'>
  mode: SidebarGroupMode
  sessionConfigs: Record<number, { workspace?: string | null; modelId?: number | null }>
  labels: SessionGroupingLabels
  nowMs?: number
}

/** Extract the display folder name from a workspace path. */
export function workspaceLabelOf(cwd: string | null | undefined): string {
  if (!cwd || typeof cwd !== 'string') return ''
  const trimmed = cwd.trim()
  if (!trimmed) return ''
  if (/^[a-zA-Z]:[\\/]?$/.test(trimmed)) {
    return trimmed.slice(0, 2).toUpperCase() + '\\'
  }
  const clean = trimmed.replace(/[\\/]+$/, '')
  if (!clean) return '/'
  const parts = clean.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || clean
}

/** Normalize a workspace path into a stable grouping key across slash/case differences. */
export function normalizeWorkspaceKey(cwd: string | null | undefined): string {
  if (!cwd || typeof cwd !== 'string') return ''
  const trimmed = cwd.trim()
  if (!trimmed) return ''
  if (/^[a-zA-Z]:[\\/]?$/.test(trimmed)) {
    return trimmed.slice(0, 2).toLowerCase() + '/'
  }
  const unified = trimmed.replace(/\\/g, '/').replace(/\/+$/, '')
  if (/^[a-zA-Z]:/.test(unified) || unified.startsWith('//')) {
    return unified.toLowerCase()
  }
  return unified || '/'
}

function parseSessionTimeMs(s: Session): number {
  const raw = s.updated_at || s.created_at || ''
  if (!raw) return 0
  const iso = raw.includes('T') ? raw : raw.replace(' ', 'T') + 'Z'
  const ms = new Date(iso).getTime()
  return Number.isFinite(ms) ? ms : 0
}

function compareSessionsDesc(a: Session, b: Session): number {
  return (b.updated_at || b.created_at || '').localeCompare(a.updated_at || a.created_at || '')
}

/** Group visible sessions into priority status buckets followed by time or workspace buckets. */
export function getSessionGroups({
  sessions,
  needsInputIds,
  streamingIds,
  sessionStatusById,
  mode,
  sessionConfigs,
  labels,
  nowMs = Date.now(),
}: GetSessionGroupsInput): SidebarGroup[] {
  const nowDate = new Date(nowMs)
  const todayStart = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime()
  const yesterdayStart = todayStart - 86400000
  const weekStart = todayStart - 7 * 86400000

  const needsInput: Session[] = []
  const running: Session[] = []
  const attention: Session[] = []
  const pinned: Session[] = []
  const remaining: Session[] = []

  for (const s of sessions) {
    if (needsInputIds.has(s.id)) {
      needsInput.push(s)
      continue
    }
    if (streamingIds.has(s.id)) {
      running.push(s)
      continue
    }
    const st = sessionStatusById[s.id]
    if (st === 'error' || st === 'unread') {
      attention.push(s)
      continue
    }
    if (s.pinned) {
      pinned.push(s)
      continue
    }
    remaining.push(s)
  }

  const result: SidebarGroup[] = []

  if (needsInput.length > 0) {
    needsInput.sort(compareSessionsDesc)
    result.push({
      id: 'status:needs_input',
      label: labels.needsInput,
      sessions: needsInput,
      count: needsInput.length,
      kind: 'needs_input',
    })
  }
  if (running.length > 0) {
    running.sort(compareSessionsDesc)
    result.push({
      id: 'status:running',
      label: labels.running,
      sessions: running,
      count: running.length,
      kind: 'running',
    })
  }
  if (attention.length > 0) {
    attention.sort((a, b) => {
      const aErr = sessionStatusById[a.id] === 'error' ? 1 : 0
      const bErr = sessionStatusById[b.id] === 'error' ? 1 : 0
      if (aErr !== bErr) return bErr - aErr
      return compareSessionsDesc(a, b)
    })
    result.push({
      id: 'status:attention',
      label: labels.attention,
      sessions: attention,
      count: attention.length,
      kind: 'attention',
    })
  }
  if (pinned.length > 0) {
    pinned.sort(compareSessionsDesc)
    result.push({
      id: 'status:pinned',
      label: labels.pinned,
      sessions: pinned,
      count: pinned.length,
      kind: 'pinned',
    })
  }

  if (mode === 'workspace') {
    const byWs = new Map<string, { fullPath: string; label: string; sessions: Session[]; newestKey: string }>()
    const noWs: Session[] = []

    for (const s of remaining) {
      const rawCwd = sessionConfigs[s.id]?.workspace || s.cwd || ''
      const key = normalizeWorkspaceKey(rawCwd)
      if (!key) {
        noWs.push(s)
        continue
      }
      const existing = byWs.get(key)
      const tsKey = s.updated_at || s.created_at || ''
      if (!existing) {
        byWs.set(key, {
          fullPath: rawCwd.trim(),
          label: workspaceLabelOf(rawCwd) || rawCwd.trim(),
          sessions: [s],
          newestKey: tsKey,
        })
      } else {
        existing.sessions.push(s)
        if (tsKey.localeCompare(existing.newestKey) > 0) {
          existing.newestKey = tsKey
        }
      }
    }

    const wsEntries = Array.from(byWs.entries()).sort((a, b) => b[1].newestKey.localeCompare(a[1].newestKey))
    for (const [key, entry] of wsEntries) {
      entry.sessions.sort(compareSessionsDesc)
      result.push({
        id: `ws:${key}`,
        label: entry.label,
        fullPath: entry.fullPath,
        sessions: entry.sessions,
        count: entry.sessions.length,
        kind: 'workspace',
      })
    }

    if (noWs.length > 0) {
      noWs.sort(compareSessionsDesc)
      result.push({
        id: 'ws:__none__',
        label: labels.noWorkspace,
        sessions: noWs,
        count: noWs.length,
        kind: 'workspace',
      })
    }

    return result
  }

  const timeBuckets: SidebarGroup[] = [
    { id: 'time:today', label: labels.today, sessions: [], count: 0, kind: 'time' },
    { id: 'time:yesterday', label: labels.yesterday, sessions: [], count: 0, kind: 'time' },
    { id: 'time:week', label: labels.week, sessions: [], count: 0, kind: 'time' },
    { id: 'time:older', label: labels.older, sessions: [], count: 0, kind: 'time' },
  ]

  for (const s of remaining) {
    const date = parseSessionTimeMs(s)
    if (date >= todayStart) {
      timeBuckets[0].sessions.push(s)
      timeBuckets[0].count++
    } else if (date >= yesterdayStart) {
      timeBuckets[1].sessions.push(s)
      timeBuckets[1].count++
    } else if (date >= weekStart) {
      timeBuckets[2].sessions.push(s)
      timeBuckets[2].count++
    } else {
      timeBuckets[3].sessions.push(s)
      timeBuckets[3].count++
    }
  }

  for (const g of timeBuckets) {
    if (g.sessions.length > 0) {
      g.sessions.sort(compareSessionsDesc)
      result.push(g)
    }
  }

  return result
}
