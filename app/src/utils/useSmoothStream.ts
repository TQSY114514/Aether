import { useEffect, useRef, useState } from 'react'
import {
  createStreamSmootherState,
  stepStreamSmoother,
  type StreamSmootherOptions,
} from './streamSmoother'

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Smoothly reveals streaming text at display refresh rate using a single
 * self-stopping requestAnimationFrame loop. Zero idle CPU once caught up.
 */
export function useSmoothStream(
  targetText: string,
  streaming: boolean,
  opts?: StreamSmootherOptions
): string {
  const alignMarkdownLinks = Boolean(opts?.alignMarkdownLinks)
  const stateRef = useRef(createStreamSmootherState())
  const targetRef = useRef(targetText)
  const streamingRef = useRef(streaming)
  const rafRef = useRef<number>(0)
  const [displayedLen, setDisplayedLen] = useState<number>(() =>
    streaming && !prefersReducedMotion() ? 0 : targetText.length
  )

  targetRef.current = targetText
  streamingRef.current = streaming

  useEffect(() => {
    const reduced = prefersReducedMotion()
    if (!streaming || reduced) {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = 0
      }
      stepStreamSmoother(stateRef.current, targetText, performance.now(), false, { alignMarkdownLinks })
      setDisplayedLen(targetText.length)
      return
    }

    if (targetText.length < stateRef.current.displayedLen) {
      stepStreamSmoother(stateRef.current, targetText, performance.now(), true, { alignMarkdownLinks })
      setDisplayedLen(stateRef.current.displayedLen)
    }

    if (stateRef.current.displayedLen >= targetText.length) return
    if (rafRef.current) return

    const tick = (now: number) => {
      rafRef.current = 0
      const latestTarget = targetRef.current
      const latestStreaming = streamingRef.current
      const nextLen = stepStreamSmoother(
        stateRef.current,
        latestTarget,
        now,
        latestStreaming,
        { alignMarkdownLinks }
      )
      setDisplayedLen((prev) => (prev === nextLen ? prev : nextLen))
      if (latestStreaming && nextLen < latestTarget.length) {
        rafRef.current = requestAnimationFrame(tick)
      }
    }

    rafRef.current = requestAnimationFrame(tick)
  }, [targetText, streaming, alignMarkdownLinks])

  useEffect(() => {
    return () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = 0
      }
    }
  }, [])

  if (!streaming || prefersReducedMotion()) return targetText
  if (displayedLen >= targetText.length) return targetText
  return targetText.slice(0, Math.max(0, displayedLen))
}
