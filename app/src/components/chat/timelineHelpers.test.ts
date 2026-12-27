import { describe, it, expect } from 'vitest'
import {
  formatElapsed,
  deriveStepVisualState,
  deriveActivityDurationMs,
  deriveLiveFocusLabel,
  deriveCompactFailureBadge,
  resolveActiveTodoMessageId,
  applyTodoStepWithRollback,
  buildTimelineNodes,
  buildChronologicalTimelineNodes,
  parseTimelineSegments,
  detectCommandFailure,
  formatToolLabel,
  type ToolEntry,
  type TodoItem,
  type PlanStep,
} from './timelineHelpers'

const mockT = (key: string) => {
  const dict: Record<string, string> = {
    'tool.read_file': 'Reading',
    'tool.run_command': 'Running',
    'tool.git_status': 'Checking git status',
  }
  return dict[key] || key
}

describe('timelineHelpers', () => {
  describe('formatElapsed', () => {
    it('formats 0, sub-second, seconds, exact minutes, and mixed minutes/seconds', () => {
      expect(formatElapsed(0)).toBe('0s')
      expect(formatElapsed(-500)).toBe('0s')
      expect(formatElapsed(Number.NaN)).toBe('0s')
      expect(formatElapsed(400)).toBe('1s')
      expect(formatElapsed(45_200)).toBe('45s')
      expect(formatElapsed(180_000)).toBe('3m')
      expect(formatElapsed(213_000)).toBe('3m 33s')
    })
  })

  describe('deriveStepVisualState', () => {
    it('maps completed, active, paused, and pending accurately', () => {
      expect(deriveStepVisualState({ status: 'completed' }, true)).toBe('completed')
      expect(deriveStepVisualState({ status: 'completed' }, false)).toBe('completed')
      expect(deriveStepVisualState({ status: 'in_progress' }, true)).toBe('in_progress')
      expect(deriveStepVisualState({ status: 'in_progress' }, false)).toBe('paused')
      expect(deriveStepVisualState({ status: 'pending' }, true)).toBe('pending')
      expect(deriveStepVisualState({ status: 'pending' }, false)).toBe('pending')
    })
  })

  describe('deriveActivityDurationMs', () => {
    it('computes live elapsed time from earliest timestamp during streaming', () => {
      const toolCalls: ToolEntry[] = [
        { name: 'read_file', args: {}, result: 'ok', error: null, startedAt: 10_500 },
        { name: 'run_command', args: {}, result: null, error: null, startedAt: 12_000 },
      ]
      expect(
        deriveActivityDurationMs({
          toolCalls,
          thinkingStartedAt: 10_200,
          turnStartedAt: 10_000,
          now: 25_000,
          streaming: true,
        })
      ).toBe(15_000)
    })

    it('handles large toolCalls arrays without call-stack overflow', () => {
      const largeTools: ToolEntry[] = Array.from({ length: 200_000 }, (_, i) => ({
        name: 'read_file',
        args: {},
        result: 'ok',
        error: null,
        startedAt: 50_000 + (i === 123_456 ? -10_000 : i),
      }))
      expect(
        deriveActivityDurationMs({
          toolCalls: largeTools,
          now: 60_000,
          streaming: true,
        })
      ).toBe(20_000)
    })

    it('uses latencyMs or endedAt - turnStartedAt when settled, and omits misleading partial sums', () => {
      const toolCalls: ToolEntry[] = [
        { name: 'read_file', args: {}, result: 'ok', error: null, latencyMs: 1200 },
        { name: 'run_command', args: {}, result: 'ok', error: null, latencyMs: 3800 },
      ]
      expect(
        deriveActivityDurationMs({
          toolCalls,
          thinkingDuration: 2.5,
          latencyMs: 180_000,
          streaming: false,
        })
      ).toBe(180_000)

      expect(
        deriveActivityDurationMs({
          toolCalls,
          thinkingDuration: 2.5,
          turnStartedAt: 10_000,
          endedAt: 55_000,
          latencyMs: null,
          streaming: false,
        })
      ).toBe(45_000)

      expect(
        deriveActivityDurationMs({
          toolCalls,
          thinkingDuration: 2.5,
          latencyMs: null,
          streaming: false,
        })
      ).toBeNull()

      expect(deriveActivityDurationMs({ streaming: false })).toBeNull()
    })
  })

  describe('resolveActiveTodoMessageId', () => {
    it('identifies only the latest checklist message in a session as active', () => {
      expect(
        resolveActiveTodoMessageId({
          sessionId: 1,
          messages: [
            { id: 10, session_id: 1 },
            { id: 11, session_id: 1 },
            { id: 12, session_id: 2 },
          ],
          streamingBySession: {},
          todosByMessage: {
            10: [{ content: 'Old step', status: 'completed' }],
            11: [{ content: 'Current step', status: 'pending' }],
            12: [{ content: 'Other session', status: 'pending' }],
          },
        })
      ).toBe(11)
    })

    it('prefers active streaming message with todos over older messages', () => {
      expect(
        resolveActiveTodoMessageId({
          sessionId: 1,
          messages: [{ id: 10, session_id: 1 }],
          streamingBySession: { 1: { messageId: 25 } },
          todosByMessage: {
            10: [{ content: 'Old step', status: 'completed' }],
            25: [{ content: 'Live step', status: 'in_progress' }],
          },
        })
      ).toBe(25)
    })

    it('returns null when sessionId is null/undefined', () => {
      expect(
        resolveActiveTodoMessageId({
          sessionId: null,
          messages: [{ id: 10, session_id: 1 }],
          streamingBySession: {},
          todosByMessage: { 10: [{ content: 'Step', status: 'pending' }] },
        })
      ).toBeNull()
    })
  })

  describe('applyTodoStepWithRollback', () => {
    it('rolls back optimistic store update when IPC rejects or returns false', async () => {
      const initial: TodoItem[] = [
        { id: 1, content: 'Step 1', status: 'pending' },
        { id: 2, content: 'Step 2', status: 'pending' },
      ]
      const store: Record<number, TodoItem[]> = { 10: initial }

      const okFalse = await applyTodoStepWithRollback({
        sessionId: 1,
        messageId: 10,
        stepIndex: 0,
        nextStatus: 'completed',
        todos: store[10],
        getTodosForMessage: (mid) => store[mid],
        setTodosForMessage: (mid, list) => { store[mid] = list },
        ipcAction: async () => false,
      })
      expect(okFalse).toBe(false)
      expect(store[10]).toEqual(initial)

      const okThrow = await applyTodoStepWithRollback({
        sessionId: 1,
        messageId: 10,
        stepIndex: 0,
        nextStatus: 'completed',
        todos: store[10],
        getTodosForMessage: (mid) => store[mid],
        setTodosForMessage: (mid, list) => { store[mid] = list },
        ipcAction: async () => { throw new Error('ipc failed') },
      })
      expect(okThrow).toBe(false)
      expect(store[10]).toEqual(initial)
    })

    it('keeps newer edits to other steps when a failed request rolls back', async () => {
      const initial: TodoItem[] = [
        { id: 1, content: 'Step 1', status: 'pending' },
        { id: 2, content: 'Step 2', status: 'pending' },
      ]
      const store: Record<number, TodoItem[]> = { 10: initial }

      await applyTodoStepWithRollback({
        sessionId: 1,
        messageId: 10,
        stepIndex: 0,
        nextStatus: 'completed',
        todos: store[10],
        getTodosForMessage: (mid) => store[mid],
        setTodosForMessage: (mid, list) => { store[mid] = list },
        ipcAction: async () => {
          // A second step lands while the first request is still pending.
          store[10] = store[10].map((item, i) => (i === 1 ? { ...item, status: 'completed' } : item))
          return false
        },
      })

      expect(store[10][0].status).toBe('pending')
      expect(store[10][1].status).toBe('completed')
    })

    it('refuses mutation when sessionId or messageId is null', async () => {
      let called = false
      const todos: TodoItem[] = [{ id: 1, content: 'Step 1', status: 'pending' }]
      const store: Record<number, TodoItem[]> = { 10: todos }

      const res = await applyTodoStepWithRollback({
        sessionId: null,
        messageId: 10,
        stepIndex: 0,
        nextStatus: 'completed',
        todos,
        getTodosForMessage: (mid) => store[mid],
        setTodosForMessage: (mid, list) => { store[mid] = list },
        ipcAction: async () => { called = true; return true },
      })
      expect(res).toBe(false)
      expect(called).toBe(false)
    })
  })

  describe('deriveCompactFailureBadge', () => {
    it('surfaces badges for command exit codes, non-exit command errors, and non-command failures', () => {
      const tFn = (k: string, ...args: (string | number)[]) =>
        k === 'timeline.exited_with_code' ? `Exited with code ${args[0]}` : k

      expect(
        deriveCompactFailureBadge(
          { name: 'run_command', exitCode: 2, error: null, result: null },
          true,
          tFn
        )
      ).toBe('Exited with code 2')

      expect(
        deriveCompactFailureBadge(
          { name: 'run_command', exitCode: null, error: 'Permission denied', failureKind: 'permission_denied', result: null },
          true,
          tFn
        )
      ).toBe('tool.failure.permission_denied')

      expect(
        deriveCompactFailureBadge(
          { name: 'run_command', exitCode: null, error: 'Loop guard triggered', failureKind: null, result: null },
          true,
          tFn
        )
      ).toBe('tool.status.failed')

      expect(
        deriveCompactFailureBadge(
          { name: 'edit_file', exitCode: null, error: 'Invalid args', failureKind: 'model_invalid_args', result: null },
          false,
          tFn
        )
      ).toBe('tool.failure.model_invalid_args')

      expect(
        deriveCompactFailureBadge(
          { name: 'read_file', exitCode: null, error: null, result: 'ok' },
          false,
          tFn
        )
      ).toBeNull()
    })
  })

  describe('deriveLiveFocusLabel', () => {
    it('prioritizes running tool > active todo activeForm/content > statusLines > last tool', () => {
      const todos: TodoItem[] = [
        { content: 'Verify build', status: 'in_progress', activeForm: 'Verifying static checks' },
      ]
      const runningTools: ToolEntry[] = [
        { name: 'read_file', args: { path: 'a/b.ts' }, result: 'ok', error: null },
        { name: 'run_command', args: { command: 'npm run check' }, result: null, error: null },
      ]

      expect(
        deriveLiveFocusLabel({
          toolCalls: runningTools,
          todos,
          statusLines: ['Step 2'],
          tFn: mockT,
        })
      ).toBe('Running npm run check')

      const finishedTools: ToolEntry[] = [
        { name: 'read_file', args: { path: 'a/b.ts' }, result: 'ok', error: null },
      ]
      expect(
        deriveLiveFocusLabel({
          toolCalls: finishedTools,
          todos,
          statusLines: ['Step 2'],
          tFn: mockT,
        })
      ).toBe('Verifying static checks')

      expect(
        deriveLiveFocusLabel({
          toolCalls: finishedTools,
          todos: [{ content: 'Fallback todo', status: 'pending' }],
          statusLines: ['Running checks...'],
          tFn: mockT,
        })
      ).toBe('Running checks...')

      expect(
        deriveLiveFocusLabel({
          toolCalls: finishedTools,
          todos: [],
          statusLines: [],
          tFn: mockT,
        })
      ).toBe('Reading b.ts')

      expect(deriveLiveFocusLabel({ tFn: mockT })).toBeNull()
    })
  })

  describe('detectCommandFailure & formatToolLabel', () => {
    it('extracts exit codes and formats tool labels', () => {
      expect(
        detectCommandFailure({ name: 'run_command', exitCode: 1, error: null, result: 'err' })
      ).toEqual({ failed: true, exitCode: 1, reason: 'exit 1' })
      expect(
        detectCommandFailure({ name: 'run_command', exitCode: null, error: null, result: '[FAILED: exit 2]' })
      ).toEqual({ failed: true, exitCode: 2, reason: 'exit 2' })
      expect(formatToolLabel({ name: 'git_status', args: {} }, mockT)).toBe('Checking git status')
    })
  })

  describe('buildTimelineNodes', () => {
    it('interleaves planSteps and toolCalls by depth when depths exist', () => {
      const steps: PlanStep[] = [
        { step: 0, depth: 0, assistantText: 'Plan A', kind: 'plan' },
        { step: 1, depth: 0, assistantText: 'Obs A', kind: 'observe' },
        { step: 2, depth: 1, assistantText: 'Plan B', kind: 'plan' },
      ]
      const tools: ToolEntry[] = [
        { name: 'read_file', args: {}, result: 'ok', error: null, depth: 0 },
        { name: 'run_command', args: {}, result: 'ok', error: null, depth: 1 },
      ]
      const nodes = buildTimelineNodes(steps, tools)
      expect(nodes.map((n) => n.kind)).toEqual(['step', 'tool', 'step', 'step', 'tool'])
    })

    it('falls back to sequential interleaving when depth metadata is absent', () => {
      const steps = [{ step: 0, assistantText: 'Think' }] as PlanStep[]
      const tools: ToolEntry[] = [{ name: 'git_status', args: {}, result: 'ok', error: null }]
      const nodes = buildTimelineNodes(steps, tools)
      expect(nodes.map((n) => n.kind)).toEqual(['step', 'tool'])
    })
  })

  describe('parseTimelineSegments & buildChronologicalTimelineNodes', () => {
    it('interleaves thinking, intermediate text, and tools strictly by seq', () => {
      const raw = JSON.stringify([
        { kind: 'tool', seq: 3, depth: 0, tool: { name: 'read_file', args: { path: 'a.ts' }, result: 'ok', error: null } },
        { kind: 'thinking', seq: 1, depth: 0, text: 'Plan read', durationMs: 250 },
        { kind: 'text', seq: 2, depth: 0, text: 'Checking a.ts', step: 0, stepKind: 'act' },
        { kind: 'thinking', seq: 4, depth: 1, text: 'Analyze result', durationMs: 180 },
        { kind: 'tool', seq: 5, depth: 1, tool: { name: 'edit_file', args: { path: 'a.ts' }, result: 'ok', error: null } },
      ])
      const parsed = parseTimelineSegments(raw)
      expect(parsed.map((s) => `${s.kind}:${s.seq}`)).toEqual([
        'thinking:1',
        'text:2',
        'tool:3',
        'thinking:4',
        'tool:5',
      ])
      const nodes = buildChronologicalTimelineNodes(parsed)
      expect(nodes.map((n) => n.kind)).toEqual(['thinking', 'step', 'tool', 'thinking', 'tool'])
      if (nodes[0].kind === 'thinking') expect(nodes[0].thinking.text).toBe('Plan read')
      if (nodes[3].kind === 'thinking') expect(nodes[3].thinking.text).toBe('Analyze result')
    })

    it('drops invalid JSON, empty thinking segments, and malformed entries safely', () => {
      expect(parseTimelineSegments('not-json')).toEqual([])
      expect(parseTimelineSegments(null)).toEqual([])
      expect(parseTimelineSegments(JSON.stringify([
        { kind: 'thinking', seq: 1, depth: 0, text: '' },
        { kind: 'text', seq: 2, depth: 0, text: '   ' },
        { kind: 'tool', seq: 3, depth: 0, tool: {} },
      ]))).toEqual([])
    })
  })
})
