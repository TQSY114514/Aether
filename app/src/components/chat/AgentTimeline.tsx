import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import ToolCallBlock from './ToolCallBlock'
import ThinkingBlock from './ThinkingBlock'
import InlineStepsCard from './InlineStepsCard'
import ImageLightboxModal, { type LightboxImage } from './ImageLightboxModal'
import { t } from '@/utils/i18n'
import { useMotionTransitions } from '@/utils/motion'
import { renderMarkdown, sanitizeHtml } from '@/utils/markdown'
import { handleMarkdownContainerClick, handleMarkdownContainerKeyDown, useLocalImageFallback } from '@/utils/markdownDom'
import {
  buildChronologicalTimelineNodes,
  buildTimelineNodes,
  deriveActivityDurationMs,
  deriveLiveFocusLabel,
  formatElapsed,
  type PlanStep,
  type TimelineSegment,
  type TodoItem,
  type ToolEntry,
} from './timelineHelpers'

type AgentTimelineProps = {
  messageId?: number | null
  sessionId?: number | null
  thinkingText?: string
  thinkingStreaming?: boolean
  thinkingDuration?: number | null
  thinkingStartedAt?: number | null
  toolCalls?: ToolEntry[]
  planSteps?: PlanStep[]
  timelineSegments?: TimelineSegment[]
  todos?: TodoItem[]
  statusLines?: string[]
  latencyMs?: number | null
  turnStartedAt?: number | null
  streaming?: boolean
}

export function StepNoteRow({ step }: { step: PlanStep }) {
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const [lightbox, setLightbox] = useState<{ images: LightboxImage[]; index: number } | null>(null)
  const text = step.assistantText?.trim()
  const renderedHtml = useMemo(
    () => (open && text ? sanitizeHtml(renderMarkdown(text)) : ''),
    [open, text]
  )
  useLocalImageFallback(boxRef, renderedHtml)
  if (!text) return null
  const firstLine = text.split('\n')[0].slice(0, 96)
  const hasMore = text.length > firstLine.length || text.includes('\n')

  return (
    <div className="text-[12px]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="inline-flex items-center gap-1 max-w-full py-0.5 px-1 rounded-[6px] text-left hover:bg-[var(--bg-secondary)]/70 active:opacity-80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors cursor-pointer"
        style={{ color: 'var(--text-secondary)' }}
      >
        <span className="truncate">{firstLine}{!open && hasMore ? '…' : ''}</span>
        {open
          ? <ChevronDown size={11} className="shrink-0 opacity-60" />
          : <ChevronRight size={11} className="shrink-0 opacity-60" />}
      </button>
      {open && (
        <>
          <div
            ref={boxRef}
            className="mc text-[12px] leading-relaxed break-words mt-1 mb-1.5 px-2.5 py-1.5 rounded-[6px] border"
            style={{
              backgroundColor: 'var(--bg-secondary)',
              borderColor: 'var(--border)',
              color: 'var(--text-primary)',
            }}
            onClick={(e) => handleMarkdownContainerClick(e, boxRef.current, (images, index) => setLightbox({ images, index }))}
            onKeyDown={(e) => handleMarkdownContainerKeyDown(e, boxRef.current, (images, index) => setLightbox({ images, index }))}
            dangerouslySetInnerHTML={{ __html: renderedHtml }}
          />
          {lightbox && lightbox.images.length > 0 && (
            <ImageLightboxModal
              images={lightbox.images}
              initialIndex={lightbox.index}
              onClose={() => setLightbox(null)}
            />
          )}
        </>
      )}
    </div>
  )
}

function StepsProgressRing({ completed, total }: { completed: number; total: number }) {
  const size = 13
  const stroke = 1.6
  const r = (size - stroke) / 2
  const circ = 2 * Math.PI * r
  const ratio = total > 0 ? Math.min(1, Math.max(0, completed / total)) : 0
  const dashOffset = circ * (1 - ratio)

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0 -rotate-90" aria-hidden="true">
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke="var(--border)"
        strokeWidth={stroke}
      />
      {ratio > 0 && (
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--text-secondary)"
          strokeWidth={stroke}
          strokeDasharray={circ}
          strokeDashoffset={dashOffset}
          strokeLinecap="round"
        />
      )}
    </svg>
  )
}

/**
 * Dual-state inline steps card + collapsible execution activity timeline.
 * - Streaming: expanded inline steps card on top, live focus + elapsed timer header,
 *   compact tool trace, and subtle `Working` footer.
 * - Settled/paused: single-line `Worked for Xm ▾` + `done/total steps` summary row;
 *   activity auto-collapses, while incomplete steps remain visible with paused state.
 */
function AgentTimeline({
  messageId = null,
  sessionId = null,
  thinkingText,
  thinkingStreaming,
  thinkingDuration,
  thinkingStartedAt,
  toolCalls,
  planSteps,
  timelineSegments,
  todos,
  statusLines,
  latencyMs,
  turnStartedAt,
  streaming = false,
}: AgentTimelineProps) {
  const mt = useMotionTransitions()
  const hasSegments = Boolean(timelineSegments && timelineSegments.length > 0)
  const hasThinking = Boolean(thinkingText)
  const hasTools = Boolean(toolCalls && toolCalls.length > 0)
  const hasSteps = Boolean(planSteps && planSteps.length > 0)
  const hasActivity = hasSegments || hasThinking || hasTools || hasSteps
  const hasTodos = Boolean(todos && todos.length > 0)

  const totalTodos = todos?.length ?? 0
  const completedTodos = useMemo(
    () => (todos ? todos.filter((item) => item.status === 'completed').length : 0),
    [todos]
  )
  const hasIncompleteTodos = hasTodos && completedTodos < totalTodos

  const [activityOpen, setActivityOpen] = useState<boolean>(() => Boolean(streaming))
  const [stepsOpen, setStepsOpen] = useState<boolean>(() => Boolean(streaming || hasIncompleteTodos))
  const userToggledActivityRef = useRef(false)
  const userToggledStepsRef = useRef(false)
  const prevStreamingRef = useRef(streaming)
  const hasIncompleteTodosRef = useRef(hasIncompleteTodos)
  hasIncompleteTodosRef.current = hasIncompleteTodos

  useEffect(() => {
    const prev = prevStreamingRef.current
    prevStreamingRef.current = streaming
    if (prev && !streaming) {
      if (!userToggledActivityRef.current) setActivityOpen(false)
      if (!userToggledStepsRef.current) setStepsOpen(hasIncompleteTodosRef.current)
    } else if (!prev && streaming) {
      if (!userToggledActivityRef.current) setActivityOpen(true)
      if (!userToggledStepsRef.current) setStepsOpen(true)
    }
  }, [streaming])

  const [now, setNow] = useState<number>(() => Date.now())
  useEffect(() => {
    if (!streaming || (!hasActivity && !hasTodos)) return
    setNow(Date.now())
    const iv = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(iv)
  }, [streaming, hasActivity, hasTodos])

  const chronologicalNodes = useMemo(
    () => (timelineSegments && timelineSegments.length > 0 ? buildChronologicalTimelineNodes(timelineSegments) : null),
    [timelineSegments]
  )
  const timelineNodes = useMemo(
    () => (chronologicalNodes ? [] : buildTimelineNodes(planSteps, toolCalls)),
    [chronologicalNodes, planSteps, toolCalls]
  )

  const durationMs = useMemo(
    () =>
      deriveActivityDurationMs({
        toolCalls,
        thinkingDuration,
        thinkingStartedAt,
        turnStartedAt,
        latencyMs,
        now,
        streaming,
      }),
    [toolCalls, thinkingDuration, thinkingStartedAt, turnStartedAt, latencyMs, now, streaming]
  )

  const liveFocusLabel = useMemo(
    () => deriveLiveFocusLabel({ toolCalls, todos, statusLines, tFn: t }),
    [toolCalls, todos, statusLines]
  )

  if (!hasActivity && !hasTodos) return null

  const toggleActivity = () => {
    userToggledActivityRef.current = true
    setActivityOpen((v) => !v)
  }

  const toggleSteps = () => {
    userToggledStepsRef.current = true
    setStepsOpen((v) => !v)
  }

  const activityBody = chronologicalNodes ? (
    <div className="pl-3 mt-1 space-y-1">
      {chronologicalNodes.map((node) => {
        if (node.kind === 'thinking') {
          const isThinkLive = Boolean(streaming && node.thinking.streaming && thinkingStreaming !== false)
          const thinkDurSec = node.thinking.durationMs != null && node.thinking.durationMs > 0
            ? node.thinking.durationMs / 1000
            : undefined
          return (
            <ThinkingBlock
              key={node.key}
              text={node.thinking.text}
              streaming={isThinkLive}
              collapsed={!isThinkLive}
              duration={thinkDurSec}
              startedAt={node.thinking.startedAt ?? undefined}
            />
          )
        }
        if (node.kind === 'step') {
          return <StepNoteRow key={node.key} step={node.step} />
        }
        if (node.kind === 'tool') {
          return <ToolCallBlock key={node.key} tool={node.tool} compact />
        }
        return null
      })}
    </div>
  ) : (
    <div className="pl-3 mt-1 space-y-1">
      {hasThinking && (
        <ThinkingBlock
          text={thinkingText!}
          streaming={thinkingStreaming}
          collapsed={!thinkingStreaming}
          duration={thinkingDuration}
          startedAt={thinkingStartedAt}
        />
      )}
      {timelineNodes.map((node) =>
        node.kind === 'step' ? (
          <StepNoteRow key={node.key} step={node.step} />
        ) : node.kind === 'tool' ? (
          <ToolCallBlock key={node.key} tool={node.tool} compact />
        ) : null
      )}
    </div>
  )

  if (streaming) {
    return (
      <div className="mb-2.5">
        {hasTodos && (
          <InlineStepsCard
            todos={todos!}
            streaming
            messageId={messageId}
            sessionId={sessionId}
          />
        )}
        {hasActivity && (
          <div className="mt-1.5">
            <button
              type="button"
              onClick={toggleActivity}
              aria-expanded={activityOpen}
              aria-label={t('timeline.toggle_activity')}
              className="inline-flex items-center gap-2 max-w-full py-0.5 px-1 -mx-1 rounded-[6px] text-[12px] hover:bg-[var(--bg-secondary)]/70 active:opacity-80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <span className="truncate font-medium" style={{ color: 'var(--text-primary)' }}>
                {liveFocusLabel || t('timeline.activity')}
              </span>
              {durationMs != null && (
                <span className="tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
                  {formatElapsed(durationMs)}
                </span>
              )}
              {activityOpen
                ? <ChevronDown size={12} className="shrink-0 opacity-70" />
                : <ChevronRight size={12} className="shrink-0 opacity-70" />}
            </button>

            {activityOpen && activityBody}
          </div>
        )}
        <div className="pl-3 mt-1.5 text-[12px] shimmer-text select-none">
          {t('timeline.working')}
        </div>
      </div>
    )
  }

  const toolCount = toolCalls?.length ?? 0
  const toolCountLabel = toolCount === 1
    ? t('timeline.tools_count_prefix_one')
    : toolCount > 1
    ? t('timeline.tools_count_prefix', toolCount)
    : ''
  const settledSummary = `${toolCountLabel}${durationMs != null ? t('timeline.worked_for', formatElapsed(durationMs)) : t('timeline.activity')}`

  return (
    <div className="mb-2">
      {hasActivity && (
        <div className="flex items-center gap-2.5 my-2">
          <div className="flex-1 h-px" style={{ backgroundColor: 'color-mix(in srgb, var(--border) 75%, transparent)' }} aria-hidden="true" />
          <button
            type="button"
            onClick={toggleActivity}
            aria-expanded={activityOpen}
            aria-label={t('timeline.toggle_activity')}
            className="inline-flex items-center gap-1 py-0.5 px-2 rounded-full text-[11.5px] tabular-nums text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]/70 active:opacity-80 disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer shrink-0"
          >
            <span>{settledSummary}</span>
            {activityOpen
              ? <ChevronDown size={12} className="shrink-0 opacity-75" />
              : <ChevronRight size={12} className="shrink-0 opacity-75" />}
          </button>
          <div className="flex-1 h-px" style={{ backgroundColor: 'color-mix(in srgb, var(--border) 75%, transparent)' }} aria-hidden="true" />
        </div>
      )}

      {hasTodos && (
        <div className="flex items-center gap-3 flex-wrap text-[12px] mb-1">
          <button
            type="button"
            onClick={toggleSteps}
            aria-expanded={stepsOpen}
            aria-label={t('timeline.toggle_steps')}
            className="inline-flex items-center gap-1.5 py-0.5 px-1.5 rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]/70 active:opacity-80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors cursor-pointer tabular-nums"
          >
            <StepsProgressRing completed={completedTodos} total={totalTodos} />
            <span>{t('timeline.steps_progress', completedTodos, totalTodos)}</span>
          </button>
        </div>
      )}

      <AnimatePresence initial={false}>
        {hasActivity && activityOpen && (
          <m.div
            key="activity-body"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0, pointerEvents: 'auto', transition: mt.soft }}
            exit={{ opacity: 0, y: -3, pointerEvents: 'none', transition: mt.exit }}
            className="mb-1.5"
          >
            {activityBody}
          </m.div>
        )}
      </AnimatePresence>
      {hasTodos && stepsOpen && (
        <InlineStepsCard
          todos={todos!}
          streaming={false}
          messageId={messageId}
          sessionId={sessionId}
        />
      )}
    </div>
  )
}

export default memo(AgentTimeline)
