import { describe, it, expect } from 'vitest'
import type { Session } from '@/types'
import { getSessionGroups, normalizeWorkspaceKey, workspaceLabelOf } from './sidebarGrouping'

const LABELS = {
  needsInput: 'Needs Input',
  running: 'Running',
  attention: 'Attention',
  pinned: 'Pinned',
  today: 'Today',
  yesterday: 'Yesterday',
  week: 'This Week',
  older: 'Older',
  noWorkspace: 'No Workspace',
}

function makeSession(overrides: Partial<Session> & { id: number }): Session {
  return {
    title: `Session ${overrides.id}`,
    persona_id: null,
    created_at: '2026-12-06T08:00:00Z',
    updated_at: '2026-12-06T08:00:00Z',
    pinned: 0,
    ...overrides,
  }
}

describe('sidebarGrouping', () => {
  it('extracts workspace labels and normalizes keys across slashes, UNC shares, and casing', () => {
    expect(workspaceLabelOf('D:\\Aether\\app\\')).toBe('app')
    expect(workspaceLabelOf('/home/dev/project/')).toBe('project')
    expect(workspaceLabelOf('')).toBe('')
    expect(normalizeWorkspaceKey('D:\\Aether\\')).toBe(normalizeWorkspaceKey('d:/aether'))
    expect(normalizeWorkspaceKey('\\\\Server\\Share\\Repo')).toBe(normalizeWorkspaceKey('//server/share/repo'))
  })

  it('keeps priority status buckets before time buckets', () => {
    const nowMs = new Date('2026-12-06T12:00:00Z').getTime()
    const sessions = [
      makeSession({ id: 1, updated_at: '2026-12-06T10:00:00Z' }),
      makeSession({ id: 2, updated_at: '2026-12-05T10:00:00Z', pinned: 1 }),
      makeSession({ id: 3, updated_at: '2026-12-06T11:00:00Z' }),
      makeSession({ id: 4, updated_at: '2026-12-01T10:00:00Z' }),
      makeSession({ id: 5, updated_at: '2026-11-01T10:00:00Z' }),
    ]
    const groups = getSessionGroups({
      sessions,
      needsInputIds: new Set([4]),
      streamingIds: new Set([3]),
      sessionStatusById: { 1: 'unread' },
      mode: 'time',
      sessionConfigs: {},
      labels: LABELS,
      nowMs,
    })

    expect(groups.map((g) => [g.id, g.sessions.map((s) => s.id)])).toEqual([
      ['status:needs_input', [4]],
      ['status:running', [3]],
      ['status:attention', [1]],
      ['status:pinned', [2]],
      ['time:older', [5]],
    ])
  })

  it('groups remaining sessions by normalized workspace and places no-workspace last', () => {
    const sessions = [
      makeSession({ id: 1, cwd: 'D:\\Aether', updated_at: '2026-12-06T09:00:00Z' }),
      makeSession({ id: 2, cwd: 'd:/aether/', updated_at: '2026-12-06T11:00:00Z' }),
      makeSession({ id: 3, updated_at: '2026-12-06T12:00:00Z' }),
      makeSession({ id: 4, updated_at: '2026-12-06T10:00:00Z' }),
    ]
    const groups = getSessionGroups({
      sessions,
      needsInputIds: new Set(),
      streamingIds: new Set(),
      sessionStatusById: {},
      mode: 'workspace',
      sessionConfigs: {
        4: { workspace: 'D:\\OtherRepo' },
      },
      labels: LABELS,
    })

    expect(groups.map((g) => [g.id, g.label, g.sessions.map((s) => s.id)])).toEqual([
      ['ws:d:/aether', 'Aether', [2, 1]],
      ['ws:d:/otherrepo', 'OtherRepo', [4]],
      ['ws:__none__', 'No Workspace', [3]],
    ])
  })

  it('prefers sessionConfigs workspace over backfilled session.cwd', () => {
    const sessions = [
      makeSession({ id: 1, cwd: 'D:\\DefaultFallback', updated_at: '2026-12-06T10:00:00Z' }),
      makeSession({ id: 2, cwd: 'D:\\DefaultFallback', updated_at: '2026-12-06T11:00:00Z' }),
    ]
    const groups = getSessionGroups({
      sessions,
      needsInputIds: new Set(),
      streamingIds: new Set(),
      sessionStatusById: {},
      mode: 'workspace',
      sessionConfigs: {
        1: { workspace: 'D:\\CustomRepo' },
      },
      labels: LABELS,
    })
    expect(groups.map((g) => [g.id, g.sessions.map((s) => s.id)])).toEqual([
      ['ws:d:/defaultfallback', [2]],
      ['ws:d:/customrepo', [1]],
    ])
  })
})
