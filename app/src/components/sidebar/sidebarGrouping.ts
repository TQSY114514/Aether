// ─────────────────────────────────────────────────────────────────────────────
// app/src/components/sidebar/sidebarGrouping.ts
//
// Pure grouping, path normalization, row virtualization builder, bulk-selection
// helpers, and localStorage preference persistence for the Left Sidebar.
// Zero React or Electron dependencies so every helper is fast to unit-test.
// ─────────────────────────────────────────────────────────────────────────────

import type { Session } from '@/types'

export type SidebarGroupMode = 'project' | 'time'
export type SidebarGroupKind = 'needs_input' | 'running' | 'attention'
export type SessionAttentionStatus = 'unread' | 'error'

export interface SidebarPrefs {
  width: number
  groupMode: SidebarGroupMode
  showArchived: boolean
  showUnreadOnly: boolean
  collapsedProjects: Record<string, boolean>
  expandedProjectLimits: Record<string, boolean>
}

export interface ProjectKeyInfo {
  key: string
  name: string
  fullPath: string | null
  isNoWorkspace: boolean
}

export interface SidebarGroupLabels {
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

export interface SidebarHeaderRow {
  type: 'header'
  key: string
  label: string
  count: number
  kind?: SidebarGroupKind
}

export interface SidebarProjectHeaderRow {
  type: 'project_header'
  key: string
  projectKey: string
  name: string
  fullPath: string | null
  count: number
  collapsed: boolean
  isNoWorkspace: boolean
  latestTimestamp: number
}

export interface SidebarSessionRowItem {
  type: 'session'
  key: string
  session: Session
  projectKey?: string
}

export interface SidebarShowMoreRow {
  type: 'show_more'
  key: string
  projectKey: string
  totalCount: number
  hiddenCount: number
  expanded: boolean
}

export type SidebarRow =
  | SidebarHeaderRow
  | SidebarProjectHeaderRow
  | SidebarSessionRowItem
  | SidebarShowMoreRow

export interface BuildSidebarRowsInput {
  sessions: readonly Session[]
  groupMode: SidebarGroupMode
  showArchived: boolean
  showUnreadOnly?: boolean
  query?: string
  needsInputIds?: ReadonlySet<number>
  streamingIds?: ReadonlySet<number>
  unreadIds?: ReadonlySet<number>
  sessionStatusById?: Readonly<Record<number, SessionAttentionStatus | undefined>>
  collapsedProjects?: Readonly<Record<string, boolean>>
  expandedProjectLimits?: Readonly<Record<string, boolean>>
  now?: number
  labels?: Partial<SidebarGroupLabels>
}

export interface BuildSidebarRowsResult {
  rows: SidebarRow[]
  archivedCount: number
  activeCount: number
  unreadCount: number
  matchedCount: number
  visibleSessionIds: number[]
}

export const SIDEBAR_MIN_WIDTH = 200
export const SIDEBAR_MAX_WIDTH = 420
export const SIDEBAR_DEFAULT_WIDTH = 250
export const SIDEBAR_COLLAPSED_WIDTH = 44
export const PROJECT_PREVIEW_LIMIT = 3
export const SIDEBAR_PREFS_STORAGE_KEY = 'aether:sidebar-prefs:v1'
export const UNREAD_SESSIONS_STORAGE_KEY = 'aether:unread-sessions:v1'
export const NO_WORKSPACE_KEY = '__no_workspace__'

export const PLACEHOLDER_SESSION_TITLES = new Set(['新会话', '新对话', 'New Chat'])

const DEFAULT_LABELS: SidebarGroupLabels = {
  needsInput: 'Needs Input',
  running: 'Running',
  attention: 'Attention',
  pinned: 'Pinned',
  today: 'Today',
  yesterday: 'Yesterday',
  week: 'Last 7 days',
  older: 'Older',
  noWorkspace: 'General',
}

export function clampSidebarWidth(width: number): number {
  if (typeof width !== 'number' || !Number.isFinite(width)) return SIDEBAR_DEFAULT_WIDTH
  return Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width)))
}

export function createDefaultSidebarPrefs(): SidebarPrefs {
  return {
    width: SIDEBAR_DEFAULT_WIDTH,
    groupMode: 'time',
    showArchived: false,
    showUnreadOnly: false,
    collapsedProjects: {},
    expandedProjectLimits: {},
  }
}

function sanitizeBooleanMap(raw: unknown): Record<string, boolean> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, boolean> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof k === 'string' && k.length > 0 && typeof v === 'boolean') {
      out[k] = v
    }
  }
  return out
}

export function readSidebarPrefs(storage?: Pick<Storage, 'getItem'> | null): SidebarPrefs {
  const defaults = createDefaultSidebarPrefs()
  const store = storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : storage
  if (!store) return defaults
  try {
    const raw = store.getItem(SIDEBAR_PREFS_STORAGE_KEY)
    if (!raw) return defaults
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults
    const rec = parsed as Record<string, unknown>
    return {
      width: typeof rec.width === 'number' ? clampSidebarWidth(rec.width) : defaults.width,
      groupMode: rec.groupMode === 'project' || rec.groupMode === 'time' ? rec.groupMode : defaults.groupMode,
      showArchived: typeof rec.showArchived === 'boolean' ? rec.showArchived : defaults.showArchived,
      showUnreadOnly: typeof rec.showUnreadOnly === 'boolean' ? rec.showUnreadOnly : defaults.showUnreadOnly,
      collapsedProjects: sanitizeBooleanMap(rec.collapsedProjects),
      expandedProjectLimits: sanitizeBooleanMap(rec.expandedProjectLimits),
    }
  } catch {
    return defaults
  }
}

export function writeSidebarPrefs(prefs: SidebarPrefs, storage?: Pick<Storage, 'setItem'> | null): void {
  const store = storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : storage
  if (!store) return
  try {
    const safe: SidebarPrefs = {
      width: clampSidebarWidth(prefs.width),
      groupMode: prefs.groupMode === 'project' ? 'project' : 'time',
      showArchived: Boolean(prefs.showArchived),
      showUnreadOnly: Boolean(prefs.showUnreadOnly),
      collapsedProjects: sanitizeBooleanMap(prefs.collapsedProjects),
      expandedProjectLimits: sanitizeBooleanMap(prefs.expandedProjectLimits),
    }
    store.setItem(SIDEBAR_PREFS_STORAGE_KEY, JSON.stringify(safe))
  } catch {
    // Ignore storage quota or private-mode access errors.
  }
}

export function readUnreadSessionIds(storage?: Pick<Storage, 'getItem'> | null): Set<number> {
  const store = storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : storage
  if (!store) return new Set()
  try {
    const raw = store.getItem(UNREAD_SESSIONS_STORAGE_KEY)
    if (!raw) return new Set()
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set()
    const out = new Set<number>()
    for (const item of parsed) {
      const n = Number(item)
      if (Number.isInteger(n) && n > 0) out.add(n)
    }
    return out
  } catch {
    return new Set()
  }
}

export function writeUnreadSessionIds(ids: ReadonlySet<number>, storage?: Pick<Storage, 'setItem'> | null): void {
  const store = storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : storage
  if (!store) return
  try {
    const arr = Array.from(ids).filter((n) => Number.isInteger(n) && n > 0)
    store.setItem(UNREAD_SESSIONS_STORAGE_KEY, JSON.stringify(arr))
  } catch {
    // Ignore storage quota or private-mode access errors.
  }
}

export function markSessionUnread(ids: ReadonlySet<number>, sessionId: number): Set<number> {
  if (!Number.isInteger(sessionId) || sessionId <= 0 || ids.has(sessionId)) {
    return ids instanceof Set ? ids : new Set(ids)
  }
  const next = new Set(ids)
  next.add(sessionId)
  return next
}

export function clearSessionUnread(ids: ReadonlySet<number>, sessionId: number): Set<number> {
  if (!ids.has(sessionId)) return ids instanceof Set ? ids : new Set(ids)
  const next = new Set(ids)
  next.delete(sessionId)
  return next
}

function isWindowsLikePath(raw: string): boolean {
  return /^[a-zA-Z]:(?:[\\/]|$)/.test(raw) || raw.startsWith('\\\\') || raw.includes('\\')
}

function cleanDisplayPath(trimmed: string): string {
  // Keep POSIX root "/" or Windows drive root "C:\" / "C:/" intact.
  if (/^[/\\]+$/.test(trimmed)) return trimmed.startsWith('\\') ? '\\' : '/'
  const driveRootMatch = /^([a-zA-Z]:)([/\\]+)$/.exec(trimmed)
  if (driveRootMatch) {
    const sep = driveRootMatch[2].includes('\\') ? '\\' : '/'
    return `${driveRootMatch[1]}${sep}`
  }
  const stripped = trimmed.replace(/[/\\]+$/, '')
  return stripped || trimmed
}

/**
 * Normalize a session's `cwd` into a stable grouping key, short display name,
 * and preserved canonical path (Windows backslash & case-insensitive safe,
 * trailing-slash trimmed). Falls back to the General / No Workspace bucket
 * when `cwd` is null or blank.
 */
export function extractProjectKey(
  session: Pick<Session, 'cwd'> | null | undefined,
  noWorkspaceName = DEFAULT_LABELS.noWorkspace
): ProjectKeyInfo {
  const raw = typeof session?.cwd === 'string' ? session.cwd.trim() : ''
  if (!raw) {
    return {
      key: NO_WORKSPACE_KEY,
      name: noWorkspaceName,
      fullPath: null,
      isNoWorkspace: true,
    }
  }

  const fullPath = cleanDisplayPath(raw)
  const isUnc = raw.startsWith('\\\\') || raw.startsWith('//')
  const windowsCaseInsensitive = isWindowsLikePath(raw) || isUnc

  let forward = raw.replace(/\\/g, '/')
  if (isUnc) {
    forward = '//' + forward.replace(/^\/+/, '').replace(/\/+/g, '/')
  } else {
    forward = forward.replace(/\/+/g, '/')
  }

  // Normalize Windows drive roots ("C:" / "C:/" / "C:///") to "C:/"
  if (/^[a-zA-Z]:\/?$/.test(forward)) {
    forward = `${forward.slice(0, 2)}/`
  } else if (forward.length > 1) {
    forward = forward.replace(/\/+$/, '')
    if (isUnc && forward === '') forward = '//'
  }

  const key = windowsCaseInsensitive ? forward.toLowerCase() : forward

  let name: string
  if (forward === '/' || forward === '//') {
    name = forward
  } else if (/^[a-zA-Z]:\/$/.test(forward)) {
    name = forward.slice(0, 2)
  } else {
    const segments = forward.split('/').filter(Boolean)
    name = segments[segments.length - 1] || fullPath
  }

  return {
    key,
    name,
    fullPath,
    isNoWorkspace: false,
  }
}

export function getWorkspaceBasename(cwd: string | null | undefined): string | null {
  const info = extractProjectKey({ cwd })
  return info.isNoWorkspace ? null : info.name
}

export function parseSessionTimestamp(session: Pick<Session, 'updated_at' | 'created_at'>): number {
  const raw = (session.updated_at || session.created_at || '').trim()
  if (!raw) return 0
  const iso = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`
  const ms = new Date(iso).getTime()
  return Number.isFinite(ms) ? ms : 0
}

function compareByRecencyDesc(a: Session, b: Session): number {
  const diff = parseSessionTimestamp(b) - parseSessionTimestamp(a)
  if (diff !== 0) return diff
  const strDiff = (b.updated_at || b.created_at || '').localeCompare(a.updated_at || a.created_at || '')
  if (strDiff !== 0) return strDiff
  return b.id - a.id
}

export function filterVisibleSessions(
  sessions: readonly Session[],
  needsInputIds: ReadonlySet<number>,
  streamingIds: ReadonlySet<number>,
  sessionStatusById: Readonly<Record<number, SessionAttentionStatus | undefined>>
): Session[] {
  return sessions.filter(
    (s) =>
      Boolean(s.last_message) ||
      Boolean(s.title && !PLACEHOLDER_SESSION_TITLES.has(s.title)) ||
      needsInputIds.has(s.id) ||
      streamingIds.has(s.id) ||
      Boolean(sessionStatusById[s.id])
  )
}

function matchesQuery(session: Session, lowerQuery: string, noWorkspaceName: string): boolean {
  if (!lowerQuery) return true
  if ((session.title || '').toLowerCase().includes(lowerQuery)) return true
  const proj = extractProjectKey(session, noWorkspaceName)
  if (!proj.isNoWorkspace) {
    if (proj.name.toLowerCase().includes(lowerQuery)) return true
    if (proj.fullPath && proj.fullPath.toLowerCase().includes(lowerQuery)) return true
  }
  return false
}

/**
 * Build flat virtualizer rows for the Left Sidebar in either `'time'` or `'project'`
 * grouping mode while computing archived/active counts and respecting search & collapse state.
 */
export function buildSidebarRows(input: BuildSidebarRowsInput): BuildSidebarRowsResult {
  const {
    sessions,
    groupMode,
    showArchived,
    showUnreadOnly = false,
    query = '',
    needsInputIds = new Set<number>(),
    streamingIds = new Set<number>(),
    unreadIds = new Set<number>(),
    sessionStatusById = {},
    collapsedProjects = {},
    expandedProjectLimits = {},
    now = Date.now(),
    labels: customLabels,
  } = input

  const labels: SidebarGroupLabels = { ...DEFAULT_LABELS, ...customLabels }
  const trimmedQuery = query.trim().toLowerCase()
  const isSearching = trimmedQuery.length > 0

  let archivedCount = 0
  let activeCount = 0
  let unreadCount = 0
  const eligible: Session[] = []

  const isUnreadSession = (id: number) => unreadIds.has(id) || sessionStatusById[id] === 'unread'

  for (const s of sessions) {
    const isArchived = Boolean(s.archived)
    if (isArchived) archivedCount += 1
    else activeCount += 1
    if (isArchived && !showArchived) continue
    const isUnread = isUnreadSession(s.id)
    if (isUnread) unreadCount += 1
    if (showUnreadOnly && !isUnread) continue
    if (!matchesQuery(s, trimmedQuery, labels.noWorkspace)) continue
    eligible.push(s)
  }

  const rows: SidebarRow[] = []
  const visibleSessionIds: number[] = []

  const pushHeaderAndSessions = (
    key: string,
    label: string,
    list: Session[],
    kind?: SidebarGroupKind
  ) => {
    if (list.length === 0) return
    rows.push({ type: 'header', key, label, count: list.length, kind })
    for (const s of list) {
      rows.push({ type: 'session', key: `sess:${s.id}`, session: s })
      visibleSessionIds.push(s.id)
    }
  }

  if (groupMode === 'time') {
    const nowDate = new Date(now)
    const todayStart = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime()
    const yesterdayStart = todayStart - 86400000
    const weekStart = todayStart - 7 * 86400000

    const needsInput: Session[] = []
    const running: Session[] = []
    const attention: Session[] = []
    const pinned: Session[] = []
    const today: Session[] = []
    const yesterday: Session[] = []
    const week: Session[] = []
    const older: Session[] = []

    for (const s of eligible) {
      if (needsInputIds.has(s.id)) { needsInput.push(s); continue }
      if (streamingIds.has(s.id)) { running.push(s); continue }
      const st = sessionStatusById[s.id]
      if (st === 'error' || isUnreadSession(s.id)) { attention.push(s); continue }
      if (s.pinned) { pinned.push(s); continue }
      const ts = parseSessionTimestamp(s)
      if (ts >= todayStart) today.push(s)
      else if (ts >= yesterdayStart) yesterday.push(s)
      else if (ts >= weekStart) week.push(s)
      else older.push(s)
    }

    needsInput.sort(compareByRecencyDesc)
    running.sort(compareByRecencyDesc)
    attention.sort((a, b) => {
      const aErr = sessionStatusById[a.id] === 'error' ? 1 : 0
      const bErr = sessionStatusById[b.id] === 'error' ? 1 : 0
      if (aErr !== bErr) return bErr - aErr
      return compareByRecencyDesc(a, b)
    })
    pinned.sort(compareByRecencyDesc)
    today.sort(compareByRecencyDesc)
    yesterday.sort(compareByRecencyDesc)
    week.sort(compareByRecencyDesc)
    older.sort(compareByRecencyDesc)

    pushHeaderAndSessions('hdr:needs_input', labels.needsInput, needsInput, 'needs_input')
    pushHeaderAndSessions('hdr:running', labels.running, running, 'running')
    pushHeaderAndSessions('hdr:attention', labels.attention, attention, 'attention')
    pushHeaderAndSessions('hdr:pinned', labels.pinned, pinned)
    pushHeaderAndSessions('hdr:today', labels.today, today)
    pushHeaderAndSessions('hdr:yesterday', labels.yesterday, yesterday)
    pushHeaderAndSessions('hdr:week', labels.week, week)
    pushHeaderAndSessions('hdr:older', labels.older, older)

    return {
      rows,
      archivedCount,
      activeCount,
      unreadCount,
      matchedCount: eligible.length,
      visibleSessionIds,
    }
  }

  // Project grouping mode: Needs Input + Running stay pinned at top;
  // remaining sessions group by normalized cwd, sorted by most recently updated project.
  const needsInput: Session[] = []
  const running: Session[] = []
  const buckets = new Map<string, { info: ProjectKeyInfo; sessions: Session[]; latestTimestamp: number }>()

  for (const s of eligible) {
    if (needsInputIds.has(s.id)) { needsInput.push(s); continue }
    if (streamingIds.has(s.id)) { running.push(s); continue }
    const info = extractProjectKey(s, labels.noWorkspace)
    const ts = parseSessionTimestamp(s)
    const existing = buckets.get(info.key)
    if (!existing) {
      buckets.set(info.key, { info, sessions: [s], latestTimestamp: ts })
    } else {
      existing.sessions.push(s)
      if (ts > existing.latestTimestamp) {
        existing.latestTimestamp = ts
        existing.info = info
      }
    }
  }

  needsInput.sort(compareByRecencyDesc)
  running.sort(compareByRecencyDesc)
  pushHeaderAndSessions('hdr:needs_input', labels.needsInput, needsInput, 'needs_input')
  pushHeaderAndSessions('hdr:running', labels.running, running, 'running')

  const sortedGroups = Array.from(buckets.values()).sort((a, b) => {
    if (b.latestTimestamp !== a.latestTimestamp) return b.latestTimestamp - a.latestTimestamp
    if (a.info.isNoWorkspace !== b.info.isNoWorkspace) return a.info.isNoWorkspace ? 1 : -1
    const nameDiff = a.info.name.localeCompare(b.info.name, undefined, { sensitivity: 'base' })
    if (nameDiff !== 0) return nameDiff
    return a.info.key.localeCompare(b.info.key)
  })

  for (const group of sortedGroups) {
    group.sessions.sort(compareByRecencyDesc)
    const pKey = group.info.key
    const collapsed = !isSearching && Boolean(collapsedProjects[pKey])
    rows.push({
      type: 'project_header',
      key: `proj:${pKey}`,
      projectKey: pKey,
      name: group.info.name,
      fullPath: group.info.fullPath,
      count: group.sessions.length,
      collapsed,
      isNoWorkspace: group.info.isNoWorkspace,
      latestTimestamp: group.latestTimestamp,
    })

    if (collapsed) continue

    const isExpanded = isSearching || Boolean(expandedProjectLimits[pKey])
    const limit = isExpanded ? group.sessions.length : Math.min(PROJECT_PREVIEW_LIMIT, group.sessions.length)
    for (let i = 0; i < limit; i++) {
      const s = group.sessions[i]
      rows.push({ type: 'session', key: `sess:${s.id}`, session: s, projectKey: pKey })
      visibleSessionIds.push(s.id)
    }

    if (!isSearching && group.sessions.length > PROJECT_PREVIEW_LIMIT) {
      rows.push({
        type: 'show_more',
        key: `more:${pKey}`,
        projectKey: pKey,
        totalCount: group.sessions.length,
        hiddenCount: group.sessions.length - PROJECT_PREVIEW_LIMIT,
        expanded: Boolean(expandedProjectLimits[pKey]),
      })
    }
  }

  return {
    rows,
    archivedCount,
    activeCount,
    unreadCount,
    matchedCount: eligible.length,
    visibleSessionIds,
  }
}

export function estimateSidebarRowHeight(row: SidebarRow | undefined): number {
  if (!row) return 54
  switch (row.type) {
    case 'header':
      return 28
    case 'project_header':
      return 32
    case 'show_more':
      return 26
    case 'session':
    default:
      return 54
  }
}

export function pruneSelectedSessionIds(
  selectedIds: ReadonlySet<number>,
  validIds: readonly number[]
): Set<number> {
  if (selectedIds.size === 0) return new Set()
  const validSet = new Set(validIds)
  const next = new Set<number>()
  for (const id of selectedIds) {
    if (validSet.has(id)) next.add(id)
  }
  return next
}

export function summarizeSelectionForBulk(
  sessions: readonly Session[],
  selectedIds: ReadonlySet<number>
): { total: number; archivedIds: number[]; activeIds: number[] } {
  const archivedIds: number[] = []
  const activeIds: number[] = []
  for (const s of sessions) {
    if (!selectedIds.has(s.id)) continue
    if (s.archived) archivedIds.push(s.id)
    else activeIds.push(s.id)
  }
  return {
    total: archivedIds.length + activeIds.length,
    archivedIds,
    activeIds,
  }
}

export function parseStreamingIdSet(csv: string): Set<number> {
  const set = new Set<number>()
  if (!csv) return set
  for (const part of csv.split(',')) {
    const n = Number(part)
    if (Number.isFinite(n) && n > 0) set.add(n)
  }
  return set
}

export function collectNeedsInputIds(
  pendingQuestions: readonly { sessionId?: number }[],
  permissionRequests: readonly { sessionId?: number }[]
): Set<number> {
  const ids = new Set<number>()
  for (const q of pendingQuestions) if (typeof q.sessionId === 'number') ids.add(q.sessionId)
  for (const r of permissionRequests) if (typeof r.sessionId === 'number') ids.add(r.sessionId)
  return ids
}

export function clampMenuCoords(x: number, y: number, viewportW: number, viewportH: number): { left: number; top: number } {
  return {
    left: Math.max(8, Math.min(x, viewportW - 200)),
    top: Math.max(8, Math.min(y, viewportH - 260)),
  }
}

