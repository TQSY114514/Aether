import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'

const CARET_GLIDE_CLICK_MS = 120
const CARET_GLIDE_TYPE_MS = 85
const CARET_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
const BREATH_DELAY_MS = 450
const REST_DELAY_MS = 8000
const TRAIL_MIN_DX = 4
const TRAIL_MAX_W = 96
const TRAIL_DURATION_MS = 180
const TRAIL_MIN_GAP_MS = 32
const TRAIL_MAX_NODES = 4

interface CaretMeasure {
  visible: boolean
  x: number
  y: number
  h: number
  typed: boolean
}

class SmoothCaretPlugin {
  private readonly view: EditorView
  private readonly layer: HTMLDivElement
  private readonly bar: HTMLDivElement
  private readonly mql: MediaQueryList | null
  private reduced: boolean
  private placed = false
  private prevX = 0
  private prevY = 0
  private prevH = 18
  private lastWasDocChange = false
  private lastTrailAt = 0
  private breathTimer: number | null = null
  private restTimer: number | null = null
  private trailTimers = new Set<number>()
  private destroyed = false

  constructor(view: EditorView) {
    this.view = view
    this.mql = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null
    this.reduced = Boolean(this.mql?.matches)

    this.layer = document.createElement('div')
    this.layer.className = 'cm-smooth-caret-layer'
    this.layer.setAttribute('aria-hidden', 'true')

    this.bar = document.createElement('div')
    this.bar.className = 'cm-smooth-caret-bar'
    this.bar.dataset.state = 'active'
    this.bar.style.visibility = 'hidden'
    this.layer.appendChild(this.bar)

    this.view.scrollDOM.appendChild(this.layer)

    if (this.mql) {
      this.mql.addEventListener('change', this.handleReducedMotionChange)
    }

    if (!this.reduced) {
      this.scheduleMeasure(false)
    }
  }

  private handleReducedMotionChange = (e: MediaQueryListEvent) => {
    this.reduced = e.matches
    if (this.reduced) {
      this.disableOverlay()
    } else {
      this.placed = false
      this.scheduleMeasure(false)
    }
  }

  private clearBlinkTimers() {
    if (this.breathTimer != null) {
      window.clearTimeout(this.breathTimer)
      this.breathTimer = null
    }
    if (this.restTimer != null) {
      window.clearTimeout(this.restTimer)
      this.restTimer = null
    }
  }

  private clearTrails() {
    for (const tid of this.trailTimers) {
      window.clearTimeout(tid)
    }
    this.trailTimers.clear()
    for (const child of Array.from(this.layer.querySelectorAll('.cm-smooth-caret-trail'))) {
      child.remove()
    }
  }

  private disableOverlay() {
    this.clearBlinkTimers()
    this.clearTrails()
    this.view.dom.classList.remove('cm-smooth-caret-active')
    this.bar.style.visibility = 'hidden'
    this.placed = false
  }

  private resetBlinkCycle() {
    this.clearBlinkTimers()
    this.bar.dataset.state = 'active'
    this.breathTimer = window.setTimeout(() => {
      this.breathTimer = null
      if (!this.destroyed && !this.reduced) {
        this.bar.dataset.state = 'breathing'
      }
    }, BREATH_DELAY_MS)
    this.restTimer = window.setTimeout(() => {
      this.restTimer = null
      if (!this.destroyed && !this.reduced) {
        this.bar.dataset.state = 'rest'
      }
    }, REST_DELAY_MS)
  }

  private spawnTrail(fromX: number, toX: number, y: number, h: number) {
    const now = performance.now()
    if (now - this.lastTrailAt < TRAIL_MIN_GAP_MS) return
    const dx = toX - fromX
    const absDx = Math.abs(dx)
    if (absDx < TRAIL_MIN_DX) return
    this.lastTrailAt = now

    const existing = this.layer.querySelectorAll('.cm-smooth-caret-trail')
    if (existing.length >= TRAIL_MAX_NODES) {
      existing[0]?.remove()
    }

    const width = Math.min(TRAIL_MAX_W, absDx)
    const movingRight = dx > 0
    const left = movingRight ? toX - width : toX

    const trail = document.createElement('span')
    trail.className = 'cm-smooth-caret-trail'
    trail.dataset.dir = movingRight ? 'right' : 'left'
    trail.style.width = `${width}px`
    trail.style.height = `${h}px`
    trail.style.left = `${left}px`
    trail.style.top = `${y}px`
    this.layer.insertBefore(trail, this.bar)

    const tid = window.setTimeout(() => {
      this.trailTimers.delete(tid)
      trail.remove()
    }, TRAIL_DURATION_MS + 40)
    this.trailTimers.add(tid)
  }

  private scheduleMeasure(typed: boolean) {
    if (this.destroyed || this.reduced) return
    this.lastWasDocChange = typed
    this.view.requestMeasure<CaretMeasure>({
      key: this,
      read: (view) => {
        const sel = view.state.selection.main
        if (!view.hasFocus || !sel.empty || view.composing) {
          return { visible: false, x: 0, y: 0, h: this.prevH, typed: this.lastWasDocChange }
        }
        let coords: { left: number; top: number; bottom: number } | null = null
        try {
          const assoc = sel.assoc || 1
          coords = view.coordsAtPos(sel.head, assoc) || view.coordsAtPos(sel.head, -1) || view.coordsAtPos(sel.head, 1)
        } catch {
          coords = null
        }
        if (!coords) {
          return { visible: false, x: 0, y: 0, h: this.prevH, typed: this.lastWasDocChange }
        }
        const scrollRect = view.scrollDOM.getBoundingClientRect()
        const rawH = Math.max(12, coords.bottom - coords.top)
        const h = Math.round(rawH * 1.04)
        const x = coords.left - scrollRect.left + view.scrollDOM.scrollLeft
        const y = coords.top - scrollRect.top + view.scrollDOM.scrollTop + (rawH - h) / 2
        return { visible: true, x, y, h, typed: this.lastWasDocChange }
      },
      write: (measure) => {
        if (this.destroyed || this.reduced) return
        if (!measure.visible) {
          this.view.dom.classList.remove('cm-smooth-caret-active')
          this.bar.style.visibility = 'hidden'
          this.clearBlinkTimers()
          this.clearTrails()
          this.placed = false
          return
        }

        const { x, y, h, typed } = measure
        const sameLine = this.placed && Math.abs(y - this.prevY) < 2
        const moved = !this.placed || Math.abs(x - this.prevX) >= 0.5 || Math.abs(y - this.prevY) >= 0.5

        this.view.dom.classList.add('cm-smooth-caret-active')
        this.bar.style.height = `${h}px`
        this.bar.style.visibility = 'visible'

        if (sameLine && moved) {
          const dur = typed ? CARET_GLIDE_TYPE_MS : CARET_GLIDE_CLICK_MS
          this.bar.style.transition = `transform ${dur}ms ${CARET_EASE}`
          this.spawnTrail(this.prevX, x, y, h)
        } else {
          this.bar.style.transition = 'none'
        }

        this.bar.style.transform = `translate3d(${x}px, ${y}px, 0)`

        if (moved) {
          this.resetBlinkCycle()
        }

        this.prevX = x
        this.prevY = y
        this.prevH = h
        this.placed = true
      },
    })
  }

  update(update: ViewUpdate) {
    if (this.reduced) return
    if (
      update.docChanged ||
      update.selectionSet ||
      update.focusChanged ||
      update.geometryChanged ||
      update.viewportChanged
    ) {
      this.scheduleMeasure(update.docChanged)
    }
  }

  destroy() {
    this.destroyed = true
    if (this.mql) {
      this.mql.removeEventListener('change', this.handleReducedMotionChange)
    }
    this.clearBlinkTimers()
    this.clearTrails()
    this.view.dom.classList.remove('cm-smooth-caret-active')
    this.layer.remove()
  }
}

export function smoothCaretExtension() {
  return ViewPlugin.fromClass(SmoothCaretPlugin)
}
