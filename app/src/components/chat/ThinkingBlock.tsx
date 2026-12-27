import { useState, useEffect, useRef, useCallback, useMemo, Fragment } from 'react'
import { Brain, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import { t } from '@/utils/i18n'
import { useSmoothStream } from '@/utils/useSmoothStream'
import { segmentFadeWords, splitSettledTail } from '@/utils/streamSmoother'

type ThinkingBlockProps = {
  text: string
  collapsed?: boolean
  // When true: the block is actively receiving streaming chunks.
  streaming?: boolean
  // When true: show first 3 lines as preview (for finalized messages).
  preview?: boolean
  // Pre-calculated or persisted duration in seconds from backend/store
  duration?: number | null
  // Start timestamp in ms from backend/store
  startedAt?: number | null
}

const GLUED_HEADING_RUN = /(?<!\*)\*{4}(?!\*)/g
const GLUED_AFTER_PROSE = /(?<=[^\s*])(\*\*(?=[^\s*])[^*\n]*\*\*)(?=\s*$)/gm

function separateGluedReasoningBlocks(raw: string): string {
  if (!raw) return ''
  return raw.replace(GLUED_HEADING_RUN, '**\n\n**').replace(GLUED_AFTER_PROSE, '\n\n$1')
}

function extractPreviewLines(text: string, maxLines = 3): { preview: string; hasMore: boolean } {
  let pos = -1
  for (let i = 0; i < maxLines; i++) {
    pos = text.indexOf('\n', pos + 1)
    if (pos === -1) return { preview: text, hasMore: false }
  }
  return { preview: text.slice(0, pos) + '\n…', hasMore: true }
}

function countLines(text: string): number {
  if (!text) return 0
  let count = 1
  let pos = -1
  while ((pos = text.indexOf('\n', pos + 1)) !== -1) count++
  return count
}

/**
 * Collapsible extended-thinking / reasoning block (Hermes & Claude Code style).
 * Supports real-time elapsed timer, non-intrusive auto-following scroll,
 * clean heading separation, and clear duration reporting upon completion.
 */
export default function ThinkingBlock({
  text,
  collapsed: initialCollapsed = true,
  streaming = false,
  preview = false,
  duration: propDuration = null,
  startedAt = null,
}: ThinkingBlockProps) {
  const [open, setOpen] = useState(streaming || !initialCollapsed)
  const startTimeRef = useRef<number>(startedAt || Date.now())
  useEffect(() => {
    if (startedAt && startTimeRef.current !== startedAt) {
      startTimeRef.current = startedAt
    }
  }, [startedAt])
  const [elapsed, setElapsed] = useState<number>(0)
  const [duration, setDuration] = useState<number | null>(propDuration)

  useEffect(() => {
    if (propDuration !== undefined && propDuration !== null && propDuration > 0) {
      setDuration(propDuration)
    }
  }, [propDuration])

  const contentRef = useRef<HTMLPreElement | null>(null)
  const followingRef = useRef<boolean>(true)
  const prevStreamingRef = useRef<boolean>(streaming)
  const userToggledRef = useRef<boolean>(false)
  const autoCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Auto-expand on streaming start, auto-collapse 1s after streaming finish (Alma w5_reasoning style)
  useEffect(() => {
    if (streaming) {
      if (autoCloseTimerRef.current) {
        clearTimeout(autoCloseTimerRef.current)
        autoCloseTimerRef.current = null
      }
      if (!userToggledRef.current) setOpen(true)
    } else if (prevStreamingRef.current && !streaming) {
      if (initialCollapsed && !userToggledRef.current) {
        autoCloseTimerRef.current = setTimeout(() => {
          autoCloseTimerRef.current = null
          if (!userToggledRef.current) setOpen(false)
        }, 1000)
      }
    }
    prevStreamingRef.current = streaming
    return () => {
      if (autoCloseTimerRef.current) {
        clearTimeout(autoCloseTimerRef.current)
        autoCloseTimerRef.current = null
      }
    }
  }, [streaming, initialCollapsed])

  // Live timer during streaming
  useEffect(() => {
    if (!streaming) return
    const interval = setInterval(() => {
      const sec = Math.max(0, (Date.now() - startTimeRef.current) / 1000)
      setElapsed(sec)
    }, 100)
    return () => clearInterval(interval)
  }, [streaming])

  // Record duration upon stream completion, clearing cached duration if streaming resumes
  useEffect(() => {
    if (streaming) {
      if (duration !== null && propDuration == null) setDuration(null)
    } else if (elapsed > 0 && duration === null && propDuration == null) {
      setDuration(elapsed)
    }
  }, [streaming, elapsed, duration, propDuration])

  // Smart follow scroll: track if user manually scrolled up (ignoring programmatic chase frames)
  const autoScrollUntilRef = useRef<number>(0)
  const lastScrollTopRef = useRef<number>(0)
  const handleScroll = useCallback(() => {
    const el = contentRef.current
    if (!el) return
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight
    const isAutoChasing =
      performance.now() < autoScrollUntilRef.current &&
      el.scrollTop >= lastScrollTopRef.current
    lastScrollTopRef.current = el.scrollTop
    followingRef.current = isAutoChasing || dist < 36
  }, [])

  const needsFormattedBody = open || preview
  const preMountedLenRef = useRef<number | null>(null)
  if (preMountedLenRef.current === null) {
    preMountedLenRef.current = needsFormattedBody ? separateGluedReasoningBlocks(text).length : text.length
  }
  const scrollRafRef = useRef<number>(0)
  const reducedMotionRef = useRef<boolean>(false)
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    reducedMotionRef.current = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  }
  const smoothedText = useSmoothStream(text, streaming && needsFormattedBody)

  const formattedText = useMemo(
    () => (needsFormattedBody ? separateGluedReasoningBlocks(smoothedText) : ''),
    [smoothedText, needsFormattedBody]
  )
  const cleanText = needsFormattedBody ? formattedText : text
  if (cleanText.length < preMountedLenRef.current) {
    preMountedLenRef.current = 0
  }

  // Smooth exponential follow-scroll only if user hasn't scrolled up to read earlier thoughts
  useEffect(() => {
    if (!streaming || !open || !followingRef.current) {
      if (scrollRafRef.current) {
        cancelAnimationFrame(scrollRafRef.current)
        scrollRafRef.current = 0
      }
      return
    }
    const el = contentRef.current
    if (!el) return
    if (reducedMotionRef.current) {
      autoScrollUntilRef.current = performance.now() + 90
      el.scrollTop = el.scrollHeight
      lastScrollTopRef.current = el.scrollTop
      return
    }
    if (scrollRafRef.current) return
    const chase = () => {
      scrollRafRef.current = 0
      const node = contentRef.current
      if (!node || !followingRef.current) return
      const target = Math.max(0, node.scrollHeight - node.clientHeight)
      const prevTop = node.scrollTop
      const diff = target - prevTop
      if (Math.abs(diff) <= 1.5) {
        autoScrollUntilRef.current = performance.now() + 90
        node.scrollTop = target
        lastScrollTopRef.current = node.scrollTop
        return
      }
      const step = diff > 0 ? Math.max(1, Math.ceil(diff * 0.24)) : -Math.max(1, Math.ceil(-diff * 0.24))
      autoScrollUntilRef.current = performance.now() + 90
      node.scrollTop = prevTop + step
      lastScrollTopRef.current = node.scrollTop
      if (node.scrollTop === prevTop) return
      scrollRafRef.current = requestAnimationFrame(chase)
    }
    scrollRafRef.current = requestAnimationFrame(chase)
  }, [cleanText, streaming, open])

  useEffect(() => {
    return () => {
      if (scrollRafRef.current) {
        cancelAnimationFrame(scrollRafRef.current)
        scrollRafRef.current = 0
      }
    }
  }, [])

  const streamingBody = useMemo(() => {
    if (!streaming || !open || reducedMotionRef.current) return null
    const { settled, tail, tailOffset } = splitSettledTail(cleanText, 240, preMountedLenRef.current ?? 0)
    const segments = segmentFadeWords(tail, tailOffset)
    return { settled, segments }
  }, [cleanText, streaming, open])

  if (!cleanText || !cleanText.trim()) return null

  // Format header status label
  const finalDuration = propDuration != null && propDuration > 0 ? propDuration : duration
  let statusLabel: string
  if (streaming) {
    statusLabel = t('thinking.running', elapsed.toFixed(1))
  } else if (finalDuration !== null && finalDuration > 0) {
    statusLabel = finalDuration < 1
      ? t('thinking.thought_briefly', '思考片刻')
      : t('thinking.thought_for', finalDuration.toFixed(1))
  } else {
    statusLabel = open ? t('thinking.full', '思考过程') : t('thinking.collapsed', '思考过程')
  }

  let previewText = cleanText
  let showPreview = false
  if (preview && !open) {
    const res = extractPreviewLines(cleanText, 3)
    previewText = res.preview
    showPreview = res.hasMore
  }

  const expanded = open || showPreview

  return (
    <div
      className="mb-2 text-xs transition-colors duration-[var(--dur-fast)] ease-[var(--ease-out)] motion-reduce:transition-none"
      style={{
        borderLeft: `2px solid ${streaming ? 'var(--accent)' : 'var(--border)'}`,
        paddingLeft: '10px',
        opacity: streaming ? 1 : 0.88,
      }}
    >
      <button
        type="button"
        onClick={() => {
          userToggledRef.current = true
          if (autoCloseTimerRef.current) {
            clearTimeout(autoCloseTimerRef.current)
            autoCloseTimerRef.current = null
          }
          setOpen((v) => !v)
        }}
        className="w-full flex items-center gap-1.5 py-1 text-xs rounded-[5px] hover:opacity-85 active:opacity-75 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-opacity duration-[var(--dur-fast)] motion-reduce:transition-none select-none text-left cursor-pointer"
        aria-expanded={open}
      >
        <ChevronRight
          size={12}
          aria-hidden="true"
          className={cn('shrink-0 transition-transform duration-[var(--dur-base)] ease-[var(--ease-out)] motion-reduce:transition-none', open && 'rotate-90')}
          style={{ color: 'var(--text-muted)' }}
        />
        <Brain
          size={12}
          aria-hidden="true"
          className={cn('shrink-0', streaming && 'text-[var(--accent)]')}
          style={!streaming ? { color: 'var(--text-muted)' } : {}}
        />
        <span
          className={cn('font-medium text-[11px] truncate', streaming && 'thinking-shimmer')}
          style={{ color: streaming ? 'var(--text-primary)' : 'var(--text-secondary)' }}
        >
          {statusLabel}
        </span>
        <span className="ml-auto text-[10px] font-mono tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
          {cleanText.length.toLocaleString()} {t('tool.chars', 'chars')}
        </span>
      </button>

      {/* Smooth height transition */}
      <div
        className="disclosure-grid"
        data-open={expanded ? 'true' : 'false'}
        aria-hidden={!expanded}
        inert={!expanded}
      >
        <div>
          <pre
            ref={contentRef}
            onScroll={handleScroll}
            className="text-[11px] font-mono whitespace-pre-wrap break-all leading-relaxed pt-1 pb-1.5 overscroll-y-contain"
            style={{
              color: 'var(--text-secondary)',
              maxHeight: open ? '18rem' : '4.5rem',
              overflowY: open ? 'auto' : 'hidden',
            }}
          >
            {open ? (
              streamingBody ? (
                <>
                  {streamingBody.settled}
                  {streamingBody.segments.map((seg) =>
                    seg.fade ? (
                      <span key={seg.start} className="aether-stream-word">{seg.value}</span>
                    ) : (
                      <Fragment key={seg.start}>{seg.value}</Fragment>
                    )
                  )}
                </>
              ) : (
                cleanText
              )
            ) : (
              previewText
            )}
            {streaming && <span className="animate-pulse motion-reduce:animate-none font-bold ml-0.5" style={{ color: 'var(--accent)' }}>▋</span>}
          </pre>
          {showPreview && (
            <button
              type="button"
              onClick={() => { userToggledRef.current = true; setOpen(true) }}
              className="text-[10px] font-mono pb-1 hover:opacity-75 active:opacity-75 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] rounded-[4px] transition-opacity duration-[var(--dur-fast)] motion-reduce:transition-none cursor-pointer"
              style={{ color: 'var(--accent)' }}
            >
              {t('thinking.expand', '展开完整思考过程')} ({countLines(cleanText)} {t('thinking.lines', '行')})
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
