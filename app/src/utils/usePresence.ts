import { useEffect, useRef, useState } from 'react'

export type PresenceState = 'entering' | 'open' | 'exiting' | 'closed'

export interface UsePresenceOptions {
  /** Play the entering -> open frame transition even when `open` is true on first mount. */
  animateOnMount?: boolean
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Keeps a modal, drawer, or popover mounted while its exit transition plays
 * (modeled after Alma's `motion.go` `presence`).
 *
 * - Asymmetric timing: callers typically pass a faster `exitMs` (e.g. 150-160ms)
 *   than the CSS enter duration (200-240ms).
 * - Interruptible: re-opening mid-exit cancels the unmount timer and smoothly
 *   retargets back to `'open'` without resetting from scratch.
 * - Accessible: unmounts immediately when `prefers-reduced-motion: reduce`.
 */
export function usePresence(
  open: boolean,
  exitMs = 160,
  options?: UsePresenceOptions,
): { mounted: boolean; state: PresenceState } {
  const animateOnMount = Boolean(options?.animateOnMount)
  const shouldAnimateInitial = open && animateOnMount && !prefersReducedMotion()
  const [mounted, setMounted] = useState(open)
  const [state, setState] = useState<PresenceState>(() => {
    if (!open) return 'closed'
    return shouldAnimateInitial ? 'entering' : 'open'
  })
  const mountedRef = useRef(open)
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const rafRef = useRef<number | null>(null)
  const didMountRef = useRef(false)

  useEffect(() => {
    const isInitialMount = !didMountRef.current
    didMountRef.current = true

    if (exitTimerRef.current) {
      clearTimeout(exitTimerRef.current)
      exitTimerRef.current = null
    }
    if (rafRef.current != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }

    const scheduleOpenTransition = () => {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = requestAnimationFrame(() => {
          rafRef.current = null
          setState('open')
        })
      })
    }

    if (open) {
      if (prefersReducedMotion()) {
        mountedRef.current = true
        setMounted(true)
        setState('open')
        return
      }
      if (isInitialMount) {
        mountedRef.current = true
        setMounted(true)
        if (animateOnMount) {
          setState('entering')
          scheduleOpenTransition()
        } else {
          setState('open')
        }
        return
      }
      if (!mountedRef.current) {
        mountedRef.current = true
        setMounted(true)
        setState('entering')
        scheduleOpenTransition()
      } else {
        // Re-opened mid-exit: transition directly back to open from current frame
        setState('open')
      }
      return
    }

    if (!mountedRef.current) {
      setState('closed')
      return
    }

    if (prefersReducedMotion() || exitMs <= 0) {
      mountedRef.current = false
      setMounted(false)
      setState('closed')
      return
    }

    setState('exiting')
    exitTimerRef.current = setTimeout(() => {
      exitTimerRef.current = null
      mountedRef.current = false
      setMounted(false)
      setState('closed')
    }, exitMs)
  }, [open, exitMs, animateOnMount])

  useEffect(() => () => {
    if (exitTimerRef.current) clearTimeout(exitTimerRef.current)
    if (rafRef.current != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafRef.current)
    }
  }, [])

  return { mounted, state }
}

/**
 * Pure helper computing whether scroll-edge fade masks should show on a vertical list.
 */
export function computeScrollEdgeMask(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
  threshold = 4,
): { top: boolean; bottom: boolean } {
  if (scrollHeight <= clientHeight + threshold) {
    return { top: false, bottom: false }
  }
  return {
    top: scrollTop > threshold,
    bottom: scrollHeight - scrollTop - clientHeight > threshold,
  }
}
