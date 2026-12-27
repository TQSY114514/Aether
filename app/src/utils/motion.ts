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
