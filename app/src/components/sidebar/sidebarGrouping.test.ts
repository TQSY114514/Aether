import { describe, expect, it } from 'vitest'
import type { Session } from '@/types'
import {
  buildSidebarRows,
  clampSidebarWidth,
  clearSessionUnread,
  createDefaultSidebarPrefs,
  estimateSidebarRowHeight,
  extractProjectKey,
  filterVisibleSessions,
  getWorkspaceBasename,
  markSessionUnread,
  NO_WORKSPACE_KEY,
  PROJECT_PREVIEW_LIMIT,
  pruneSelectedSessionIds,
  readSidebarPrefs,
  readUnreadSessionIds,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_PREFS_STORAGE_KEY,
  summarizeSelectionForBulk,
  UNREAD_SESSIONS_STORAGE_KEY,
  writeSidebarPrefs,
  writeUnreadSessionIds,
} from './sidebarGrouping'

function makeSession(overrides: Partial<Session> & { id: number }): Session {
  return {
    id: overrides.id,
    title: overrides.title ?? `Session ${overrides.id}`,
    persona_id: null,
    created_at: overrides.created_at ?? '2026-08-15T10:00:00.000Z',
    updated_at: overrides.updated_at ?? overrides.created_at ?? '2026-08-15T10:00:00.000Z',
    pinned: overrides.pinned ?? 0,
    archived: overrides.archived ?? 0,
    cwd: overrides.cwd === undefined ? null : overrides.cwd,
    project_id: overrides.project_id ?? null,
    last_message: 'last_message' in overrides ? overrides.last_message : 'hello',
  }
}

function createMemoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => { map.set(k, v) },
    raw: map,
  }
}

describe('sidebarGrouping — preferences & width clamping', () => {
  it('clamps sidebar widths to [200, 420] and handles non-finite values', () => {
    expect(clampSidebarWidth(100)).toBe(SIDEBAR_MIN_WIDTH)
    expect(clampSidebarWidth(200)).toBe(200)
    expect(clampSidebarWidth(312.6)).toBe(313)
    expect(clampSidebarWidth(900)).toBe(SIDEBAR_MAX_WIDTH)
    expect(clampSidebarWidth(Number.NaN)).toBe(SIDEBAR_DEFAULT_WIDTH)
    expect(clampSidebarWidth(Number.POSITIVE_INFINITY)).toBe(SIDEBAR_DEFAULT_WIDTH)
  })

  it('persists and sanitizes sidebar preferences round-trip', () => {
    const store = createMemoryStorage()
    expect(readSidebarPrefs(store)).toEqual(createDefaultSidebarPrefs())

    writeSidebarPrefs(
      {
        width: 340,
        groupMode: 'project',
        showArchived: true,
        showUnreadOnly: true,
        collapsedProjects: { '/repo/a': true, '/repo/b': false },
        expandedProjectLimits: { '/repo/a': true },
      },
      store
    )

    expect(readSidebarPrefs(store)).toEqual({
      width: 340,
      groupMode: 'project',
      showArchived: true,
      showUnreadOnly: true,
      collapsedProjects: { '/repo/a': true, '/repo/b': false },
      expandedProjectLimits: { '/repo/a': true },
    })
  })

  it('falls back safely on corrupted, array, or throwing storage', () => {
    const store = createMemoryStorage()
    store.raw.set(SIDEBAR_PREFS_STORAGE_KEY, '{not-json')
    expect(readSidebarPrefs(store)).toEqual(createDefaultSidebarPrefs())

    store.raw.set(SIDEBAR_PREFS_STORAGE_KEY, '["not","an","object"]')
    expect(readSidebarPrefs(store)).toEqual(createDefaultSidebarPrefs())

    store.raw.set(
      SIDEBAR_PREFS_STORAGE_KEY,
      JSON.stringify({
        width: 999,
        groupMode: 'bogus',
        showArchived: 'yes',
        showUnreadOnly: 'nope',
        collapsedProjects: { ok: true, bad: 'nope', '': true },
        expandedProjectLimits: ['bad'],
      })
    )
    expect(readSidebarPrefs(store)).toEqual({
      width: SIDEBAR_MAX_WIDTH,
      groupMode: 'time',
      showArchived: false,
      showUnreadOnly: false,
      collapsedProjects: { ok: true },
      expandedProjectLimits: {},
    })

    const throwingStore = {
      getItem: () => { throw new Error('blocked') },
      setItem: () => { throw new Error('quota') },
    }
    expect(readSidebarPrefs(throwingStore)).toEqual(createDefaultSidebarPrefs())
    expect(() => writeSidebarPrefs(createDefaultSidebarPrefs(), throwingStore)).not.toThrow()
  })
})

describe('sidebarGrouping — extractProjectKey & workspace basename', () => {
  it('falls back to General / No Workspace bucket when cwd is null or blank', () => {
    expect(extractProjectKey({ cwd: null })).toEqual({
      key: NO_WORKSPACE_KEY,
      name: 'General',
      fullPath: null,
      isNoWorkspace: true,
    })
    expect(extractProjectKey({ cwd: '   ' }, 'No Workspace')).toEqual({
      key: NO_WORKSPACE_KEY,
      name: 'No Workspace',
      fullPath: null,
      isNoWorkspace: true,
    })
    expect(getWorkspaceBasename(null)).toBeNull()
  })

  it('normalizes Windows backslash, casing, and trailing slashes identically', () => {
    const a = extractProjectKey({ cwd: 'D:\\Work\\Aether\\' })
    const b = extractProjectKey({ cwd: 'd:/work/aether///' })
    const c = extractProjectKey({ cwd: '  D:\\WORK\\Aether  ' })

    expect(a.key).toBe('d:/work/aether')
    expect(b.key).toBe('d:/work/aether')
    expect(c.key).toBe('d:/work/aether')
    expect(a.name).toBe('Aether')
    expect(a.fullPath).toBe('D:\\Work\\Aether')
    expect(a.isNoWorkspace).toBe(false)
    expect(getWorkspaceBasename('D:\\Work\\Aether\\')).toBe('Aether')
  })

  it('handles Windows drive roots, UNC paths, and POSIX paths', () => {
    expect(extractProjectKey({ cwd: 'C:\\' }).key).toBe('c:/')
    expect(extractProjectKey({ cwd: 'c:/' }).key).toBe('c:/')
    expect(extractProjectKey({ cwd: 'C:' }).key).toBe('c:/')
    expect(extractProjectKey({ cwd: 'C:\\' }).name).toBe('C:')
    expect(extractProjectKey({ cwd: 'C:\\' }).fullPath).toBe('C:\\')

    const unc1 = extractProjectKey({ cwd: '\\\\FILESRV\\Repos\\Core\\' })
    const unc2 = extractProjectKey({ cwd: '//filesrv/repos/core' })
    expect(unc1.key).toBe('//filesrv/repos/core')
    expect(unc2.key).toBe('//filesrv/repos/core')
    expect(unc1.name).toBe('Core')

    const posix = extractProjectKey({ cwd: '/home/dev/projects/aether///' })
    expect(posix).toEqual({
      key: '/home/dev/projects/aether',
      name: 'aether',
      fullPath: '/home/dev/projects/aether',
      isNoWorkspace: false,
    })
    expect(extractProjectKey({ cwd: '/' })).toEqual({
      key: '/',
      name: '/',
      fullPath: '/',
      isNoWorkspace: false,
    })
  })
})

describe('sidebarGrouping — filterVisibleSessions', () => {
  it('hides empty placeholder chats unless active or named', () => {
    const list = [
      makeSession({ id: 1, title: 'New Chat', last_message: '' }),
      makeSession({ id: 2, title: '新会话', last_message: undefined }),
      makeSession({ id: 3, title: 'Custom Title', last_message: '' }),
      makeSession({ id: 4, title: 'New Chat', last_message: 'hi' }),
      makeSession({ id: 5, title: 'New Chat', last_message: '' }),
      makeSession({ id: 6, title: 'New Chat', last_message: '' }),
    ]
    const visible = filterVisibleSessions(list, new Set([5]), new Set(), { 6: 'unread' })
    expect(visible.map((s) => s.id)).toEqual([3, 4, 5, 6])
  })
})

describe('sidebarGrouping — buildSidebarRows (time mode)', () => {
  // Local reference clock: 2026-08-15 15:00 local time
  const now = new Date(2026, 7, 15, 15, 0, 0).getTime()
  const iso = (ms: number) => new Date(ms).toISOString()
  const DAY = 86400000

  it('preserves priority buckets (Needs Input -> Running -> Attention -> Pinned -> Date buckets)', () => {
    const sessions = [
      makeSession({ id: 1, title: 'Older chat', updated_at: iso(now - 20 * DAY) }),
      makeSession({ id: 2, title: 'Week chat', updated_at: iso(now - 3 * DAY) }),
      makeSession({ id: 3, title: 'Yesterday chat', updated_at: iso(now - DAY) }),
      makeSession({ id: 4, title: 'Today chat', updated_at: iso(now - 3600000) }),
      makeSession({ id: 5, title: 'Pinned old', pinned: 1, updated_at: iso(now - 30 * DAY) }),
      makeSession({ id: 6, title: 'Unread chat', updated_at: iso(now - 1000) }),
      makeSession({ id: 7, title: 'Error chat', updated_at: iso(now - 5000) }),
      makeSession({ id: 8, title: 'Running chat', pinned: 1, updated_at: iso(now - 2000) }),
      makeSession({ id: 9, title: 'Needs input chat', pinned: 1, updated_at: iso(now - 4000) }),
    ]

    const res = buildSidebarRows({
      sessions,
      groupMode: 'time',
      showArchived: false,
      needsInputIds: new Set([9]),
      streamingIds: new Set([8, 9]),
      sessionStatusById: { 6: 'unread', 7: 'error' },
      now,
    })

    const summary = res.rows.map((r) => (r.type === 'header' ? `H:${r.label}(${r.count})` : r.type === 'session' ? `S:${r.session.id}` : r.type))
    expect(summary).toEqual([
      'H:Needs Input(1)', 'S:9',
      'H:Running(1)', 'S:8',
      'H:Attention(2)', 'S:7', 'S:6',
      'H:Pinned(1)', 'S:5',
      'H:Today(1)', 'S:4',
      'H:Yesterday(1)', 'S:3',
      'H:Last 7 days(1)', 'S:2',
      'H:Older(1)', 'S:1',
    ])
    expect(res.visibleSessionIds).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1])
  })

  it('filters archived sessions unless showArchived is true and tracks archivedCount', () => {
    const sessions = [
      makeSession({ id: 1, title: 'Active', archived: 0, updated_at: iso(now - 1000) }),
      makeSession({ id: 2, title: 'Archived A', archived: 1, updated_at: iso(now - 2000) }),
      makeSession({ id: 3, title: 'Archived B', archived: 1, updated_at: iso(now - 3000) }),
    ]

    const hidden = buildSidebarRows({ sessions, groupMode: 'time', showArchived: false, now })
    expect(hidden.archivedCount).toBe(2)
    expect(hidden.activeCount).toBe(1)
    expect(hidden.matchedCount).toBe(1)
    expect(hidden.visibleSessionIds).toEqual([1])

    const shown = buildSidebarRows({ sessions, groupMode: 'time', showArchived: true, now })
    expect(shown.archivedCount).toBe(2)
    expect(shown.matchedCount).toBe(3)
    expect(shown.visibleSessionIds).toEqual([1, 2, 3])
  })

  it('matches search queries across session titles and workspace paths', () => {
    const sessions = [
      makeSession({ id: 1, title: 'Refactor parser', cwd: '/work/compiler' }),
      makeSession({ id: 2, title: 'Fix CSS', cwd: 'D:\\Repos\\Aether' }),
    ]
    const byTitle = buildSidebarRows({ sessions, groupMode: 'time', showArchived: false, query: 'parser', now })
    expect(byTitle.visibleSessionIds).toEqual([1])

    const byWorkspace = buildSidebarRows({ sessions, groupMode: 'time', showArchived: false, query: 'aether', now })
    expect(byWorkspace.visibleSessionIds).toEqual([2])
  })
})

describe('sidebarGrouping — buildSidebarRows (project mode)', () => {
  const t = (minOffset: number) => new Date(Date.UTC(2026, 7, 15, 12, minOffset, 0)).toISOString()

  it('pins Needs Input and Running at top, groups remaining by normalized cwd sorted by recency, and caps preview to 3', () => {
    const sessions = [
      // Repo A: 5 sessions (with Windows casing/slash variants)
      makeSession({ id: 1, title: 'A1', cwd: 'D:\\Code\\Alpha\\', updated_at: t(10) }),
      makeSession({ id: 2, title: 'A2', cwd: 'd:/code/alpha', updated_at: t(20) }),
      makeSession({ id: 3, title: 'A3', cwd: 'D:\\Code\\Alpha', updated_at: t(30) }),
      makeSession({ id: 4, title: 'A4', cwd: 'D:\\Code\\Alpha', updated_at: t(40) }),
      makeSession({ id: 5, title: 'A5', cwd: 'D:\\Code\\Alpha', updated_at: t(50) }),
      // Repo B: 1 newer session -> should sort BEFORE Alpha
      makeSession({ id: 6, title: 'B1', cwd: '/home/dev/Beta', updated_at: t(55) }),
      // General / No Workspace: 1 older session -> should sort AFTER Alpha
      makeSession({ id: 7, title: 'General chat', cwd: null, updated_at: t(5) }),
      // Active priority sessions (must stay at top, not duplicated in project buckets)
      makeSession({ id: 8, title: 'Waiting', cwd: 'D:\\Code\\Alpha', updated_at: t(58) }),
      makeSession({ id: 9, title: 'Streaming', cwd: '/home/dev/Beta', updated_at: t(59) }),
    ]

    const res = buildSidebarRows({
      sessions,
      groupMode: 'project',
      showArchived: false,
      needsInputIds: new Set([8]),
      streamingIds: new Set([9]),
    })

    expect(PROJECT_PREVIEW_LIMIT).toBe(3)

    // Verify all virtualizer keys are unique
    const keys = res.rows.map((r) => r.key)
    expect(new Set(keys).size).toBe(keys.length)

    const summary = res.rows.map((r) => {
      if (r.type === 'header') return `H:${r.label}(${r.count})`
      if (r.type === 'project_header') return `P:${r.name}(${r.count},collapsed=${r.collapsed})`
      if (r.type === 'show_more') return `M:${r.projectKey}(total=${r.totalCount},hidden=${r.hiddenCount},expanded=${r.expanded})`
      return `S:${r.session.id}`
    })

    expect(summary).toEqual([
      'H:Needs Input(1)', 'S:8',
      'H:Running(1)', 'S:9',
      'P:Beta(1,collapsed=false)', 'S:6',
      'P:Alpha(5,collapsed=false)', 'S:5', 'S:4', 'S:3',
      'M:d:/code/alpha(total=5,hidden=2,expanded=false)',
      'P:General(1,collapsed=false)', 'S:7',
    ])
  })

  it('expands all sessions when expandedProjectLimits is set and hides rows when collapsed', () => {
    const sessions = [1, 2, 3, 4].map((n) =>
      makeSession({ id: n, title: `Alpha ${n}`, cwd: '/repo/alpha', updated_at: t(n) })
    )

    const expanded = buildSidebarRows({
      sessions,
      groupMode: 'project',
      showArchived: false,
      expandedProjectLimits: { '/repo/alpha': true },
    })
    expect(expanded.visibleSessionIds).toEqual([4, 3, 2, 1])
    expect(expanded.rows[expanded.rows.length - 1]).toMatchObject({
      type: 'show_more',
      projectKey: '/repo/alpha',
      totalCount: 4,
      expanded: true,
    })

    const collapsed = buildSidebarRows({
      sessions,
      groupMode: 'project',
      showArchived: false,
      collapsedProjects: { '/repo/alpha': true },
    })
    expect(collapsed.rows).toHaveLength(1)
    expect(collapsed.rows[0]).toMatchObject({
      type: 'project_header',
      projectKey: '/repo/alpha',
      count: 4,
      collapsed: true,
    })
    expect(collapsed.visibleSessionIds).toEqual([])
  })

  it('auto-expands collapsed projects and disables preview truncation while searching', () => {
    const sessions = [1, 2, 3, 4, 5].map((n) =>
      makeSession({ id: n, title: `Alpha task ${n}`, cwd: '/repo/alpha', updated_at: t(n) })
    )

    const res = buildSidebarRows({
      sessions,
      groupMode: 'project',
      showArchived: false,
      query: 'task',
      collapsedProjects: { '/repo/alpha': true },
    })

    expect(res.rows[0]).toMatchObject({ type: 'project_header', collapsed: false, count: 5 })
    expect(res.visibleSessionIds).toEqual([5, 4, 3, 2, 1])
    expect(res.rows.some((r) => r.type === 'show_more')).toBe(false)
  })
})

describe('sidebarGrouping — row height & bulk selection helpers', () => {
  it('returns distinct height estimates per row type', () => {
    expect(estimateSidebarRowHeight({ type: 'header', key: 'h', label: 'Today', count: 1 })).toBe(28)
    expect(
      estimateSidebarRowHeight({
        type: 'project_header',
        key: 'p',
        projectKey: '/a',
        name: 'a',
        fullPath: '/a',
        count: 1,
        collapsed: false,
        isNoWorkspace: false,
        latestTimestamp: 0,
      })
    ).toBe(32)
    expect(
      estimateSidebarRowHeight({
        type: 'show_more',
        key: 'm',
        projectKey: '/a',
        totalCount: 5,
        hiddenCount: 2,
        expanded: false,
      })
    ).toBe(26)
    expect(estimateSidebarRowHeight({ type: 'session', key: 's', session: makeSession({ id: 1 }) })).toBe(54)
  })

  it('prunes stale selections and splits active vs archived bulk targets', () => {
    const sessions = [
      makeSession({ id: 1, archived: 0 }),
      makeSession({ id: 2, archived: 1 }),
      makeSession({ id: 3, archived: 0 }),
    ]
    const pruned = pruneSelectedSessionIds(new Set([1, 2, 999]), [1, 2, 3])
    expect(Array.from(pruned)).toEqual([1, 2])

    expect(summarizeSelectionForBulk(sessions, pruned)).toEqual({
      total: 2,
      activeIds: [1],
      archivedIds: [2],
    })
  })
})

describe('sidebarGrouping — unread sessions & filter', () => {
  it('persists unread session IDs and mutates cleanly', () => {
    const store = createMemoryStorage()
    expect(Array.from(readUnreadSessionIds(store))).toEqual([])
    const marked = markSessionUnread(markSessionUnread(new Set(), 42), 7)
    writeUnreadSessionIds(marked, store)
    expect(Array.from(readUnreadSessionIds(store)).sort((a, b) => a - b)).toEqual([7, 42])
    expect(Array.from(clearSessionUnread(marked, 42))).toEqual([7])

    store.raw.set(UNREAD_SESSIONS_STORAGE_KEY, '{bad')
    expect(Array.from(readUnreadSessionIds(store))).toEqual([])
  })

  it('tracks unreadCount and filters when showUnreadOnly is enabled', () => {
    const sessions = [
      makeSession({ id: 1, title: 'Read' }),
      makeSession({ id: 2, title: 'Unread A' }),
      makeSession({ id: 3, title: 'Unread B via status' }),
      makeSession({ id: 4, title: 'Archived unread', archived: 1 }),
    ]
    const all = buildSidebarRows({
      sessions,
      groupMode: 'time',
      showArchived: false,
      unreadIds: new Set([2, 4]),
      sessionStatusById: { 3: 'unread' },
    })
    expect(all.unreadCount).toBe(2)
    expect(all.visibleSessionIds.sort((a, b) => a - b)).toEqual([1, 2, 3])

    const onlyUnread = buildSidebarRows({
      sessions,
      groupMode: 'time',
      showArchived: false,
      showUnreadOnly: true,
      unreadIds: new Set([2, 4]),
      sessionStatusById: { 3: 'unread' },
    })
    expect(onlyUnread.unreadCount).toBe(2)
    expect(onlyUnread.visibleSessionIds.sort((a, b) => a - b)).toEqual([2, 3])
  })
})
