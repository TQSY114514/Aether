import { describe, it, expect, beforeEach } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import fs from 'node:fs'
import path from 'node:path'
import { useStore } from '@/store'
import InlineStepsCard from './InlineStepsCard'
import ToolCallBlock from './ToolCallBlock'
import AgentTimeline from './AgentTimeline'
import { deriveInlineStepsCardPermissions } from './timelineHelpers'
import { renderMarkdown } from '@/utils/markdown'

const defaultState = useStore.getState()

describe('PR #142 timeline component regressions', () => {
  beforeEach(() => {
    useStore.setState(defaultState)
  })

  describe('InlineStepsCard', () => {
    it('keeps historical checklists read-only and disables Execute while another turn is streaming', () => {
      useStore.setState({
        messages: [
          {
            id: 10,
            session_id: 1,
            role: 'assistant',
            content: 'old',
            model_used: null,
            provider_used: null,
            token_count: null,
            latency_ms: null,
            status: 'success',
            error_message: null,
            created_at: '',
          },
          {
            id: 20,
            session_id: 1,
            role: 'assistant',
            content: 'new',
            model_used: null,
            provider_used: null,
            token_count: null,
            latency_ms: null,
            status: 'success',
            error_message: null,
            created_at: '',
          },
        ],
        todosByMessage: {
          10: [{ content: 'Old incomplete task', status: 'pending' }],
          20: [{ content: 'Active task', status: 'in_progress' }],
        },
        streamingBySession: { 1: { content: 'working...', messageId: 20 } },
      })

      const st = useStore.getState()
      const historicalPerms = deriveInlineStepsCardPermissions({
        streaming: false,
        sessionId: 1,
        messageId: 10,
        messages: st.messages,
        streamingBySession: st.streamingBySession,
        todosByMessage: st.todosByMessage,
      })
      expect(historicalPerms).toEqual({
        isSessionStreaming: true,
        isHistorical: true,
        canMutate: false,
      })

      // When session streaming ends, msg 20 becomes mutable while msg 10 remains historical.
      const idleLatestPerms = deriveInlineStepsCardPermissions({
        streaming: false,
        sessionId: 1,
        messageId: 20,
        messages: st.messages,
        streamingBySession: {},
        todosByMessage: st.todosByMessage,
      })
      expect(idleLatestPerms).toEqual({
        isSessionStreaming: false,
        isHistorical: false,
        canMutate: true,
      })

      const idleHistoricalPerms = deriveInlineStepsCardPermissions({
        streaming: false,
        sessionId: 1,
        messageId: 10,
        messages: st.messages,
        streamingBySession: {},
        todosByMessage: st.todosByMessage,
      })
      expect(idleHistoricalPerms).toEqual({
        isSessionStreaming: false,
        isHistorical: true,
        canMutate: false,
      })
    })

    it('keeps checklists read-only when sessionId is null', () => {
      const html = renderToStaticMarkup(
        createElement(InlineStepsCard, {
          todos: [{ id: 1, content: 'Orphan task', status: 'pending' }],
          streaming: false,
          messageId: 10,
          sessionId: null,
        })
      )
      expect(html).toContain('disabled=""')
      expect(html).not.toContain('Skip')
    })
  })

  describe('ToolCallBlock', () => {
    it('surfaces a failure badge for non-exit command errors and avoids fixed Tailwind colors', () => {
      const html = renderToStaticMarkup(
        createElement(ToolCallBlock, {
          compact: true,
          tool: {
            name: 'run_command',
            args: { command: 'npm test' },
            result: null,
            error: 'Permission denied by policy',
            failureKind: 'permission_denied',
            added: 4,
            removed: 2,
          },
        })
      )

      expect(html).toContain('color:var(--error)')
      expect(html).toContain('color:var(--success)')
      expect(html).toContain('+4')
      expect(html).toContain('−2')
      expect(html).toMatch(/·\s*\S+/)
      expect(html).not.toMatch(/\b(?:text|bg|border)-(?:emerald|rose|red|amber)-/)
    })

    it('contains zero fixed Tailwind palette classes in source', () => {
      const src = fs.readFileSync(path.resolve(__dirname, 'ToolCallBlock.tsx'), 'utf8')
      expect(src).not.toMatch(/\b(?:text|bg|border)-(?:emerald|rose|red|amber|indigo|violet|purple)-/)
    })
  })

  describe('AgentTimeline & markdown sanitization', () => {
    it('renders settled activity summary without duplicate overriding effect in source', () => {
      const src = fs.readFileSync(path.resolve(__dirname, 'AgentTimeline.tsx'), 'utf8')
      expect(src).toContain('sanitizeHtml(renderMarkdown(text))')
      expect(src).not.toContain('if (!streaming && !userToggledStepsRef.current)')
      expect(src.match(/setStepsOpen\(/g)?.length ?? 0).toBe(3)

      const html = renderToStaticMarkup(
        createElement(AgentTimeline, {
          messageId: 50,
          sessionId: 1,
          latencyMs: 12_000,
          todos: [{ id: 1, content: 'Pending item', status: 'pending' }],
          planSteps: [{ step: 0, depth: 0, assistantText: 'Checked files' }],
          streaming: false,
        })
      )
      expect(html).toContain('12s')
      expect(html).toContain('Pending item')
    })

    it('escapes raw HTML, event handlers, and attribute-quote breakouts in renderMarkdown', () => {
      const xss = '<img src=x onerror="alert(1)"> [bad](javascript:alert(1)) ![alt" onclick="alert(1)](https://example.com/a"b.png)'
      const rendered = renderMarkdown(xss)
      expect(rendered).not.toContain('<img src=x')
      expect(rendered).toContain('&lt;img src=x')
      expect(rendered).not.toContain('javascript:alert')
      expect(rendered).not.toContain('onclick="alert(1)"')
      expect(rendered).toContain('alt="alt&quot; onclick=&quot;alert(1)"')
    })
  })
})
