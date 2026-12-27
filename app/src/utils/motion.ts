import { useSyncExternalStore } from 'react'

// Shared motion/react GPU-only spring & exit presets tuned for Aether desktop UI.
// Rule: never attach `layout` to @tanstack/react-virtual rows; reserve layoutId
// for small static segmented controls and AnimatePresence for popovers/disclosures.

export const SPRING_SNAPPY = {
  type: 'spring' as const,
  stiffness: 420,
  damping: 32,
  mass: 0.8,
}

export const SPRING_PILL = {
  type: 'spring' as const,
  stiffness: 480,
  damping: 34,
  mass: 0.7,
}

export const SPRING_SOFT = {
  type: 'spring' as const,
  stiffness: 320,
  damping: 30,
  mass: 0.9,
}

export const FAST_EXIT = {
  duration: 0.13,
  ease: [0.23, 1, 0.32, 1] as const,
}

export const INSTANT_TRANSITION = {
  duration: 0,
} as const

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

function getReducedMotionSnapshot(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia(REDUCED_MOTION_QUERY).matches
}

function subscribeReducedMotion(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {}
  const mql = window.matchMedia(REDUCED_MOTION_QUERY)
  mql.addEventListener('change', onChange)
  return () => {
    mql.removeEventListener('change', onChange)
  }
}

/**
 * Returns reduced-motion-aware transitions that update live when the user toggles
 * OS Reduce Motion while Aether is open (and makes opacity fades instant too).
 */
export function useMotionTransitions() {
  const reduced = useSyncExternalStore(
    subscribeReducedMotion,
    getReducedMotionSnapshot,
    () => false
  )
  return {
    reduced,
    snappy: reduced ? INSTANT_TRANSITION : SPRING_SNAPPY,
    pill: reduced ? INSTANT_TRANSITION : SPRING_PILL,
    soft: reduced ? INSTANT_TRANSITION : SPRING_SOFT,
    exit: reduced ? INSTANT_TRANSITION : FAST_EXIT,
  }
}
