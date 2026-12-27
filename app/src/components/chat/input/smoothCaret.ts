import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'

// Critically-damped spring constants tuned lively & responsive (zero overshoot):
// settles ~95% in ~90ms while inheriting velocity across rapid keystrokes.
const SPRING_K = 1150
const SPRING_C = 2 * Math.sqrt(SPRING_K)
const SETTLE_EPS = 0.06
const SNAP_JUMP_Y = 260
const MAX_DT_SEC = 0.05
const MAX_SUBSTEP_SEC = 1 / 120

const TRAIL_MAX_W = 84
const TRAIL_MIN_DX = 2.5

const BREATH_DELAY_MS = 450
const REST_DELAY_MS = 8000

interface CaretMeasure {
  visible: boolean
  x: number
  y: number
  h: number
}

function stepSpring(
  pos: number,
  vel: number,
  target: number,
  dt: number,
  k: number,
  c: number
): [number, number] {
  const disp = pos - target
  const acc = -k * disp - c * vel
  const nextVel = vel + acc * dt
  const nextPos = pos + nextVel * dt
  if (disp !== 0 && (nextPos - target) * disp < 0) {
    return [target, 0]
  }
  return [nextPos, nextVel]
}

class SmoothCaretPlugin {
  private readonly view: EditorView
  private readonly layer: HTMLDivElement
  private readonly trail: HTMLDivElement
  private readonly bar: HTMLDivElement
  private readonly mql: MediaQueryList | null
  private reduced: boolean

  private placed = false
  private visible = false
  private curX = 0
  private curY = 0
  private curH = 18
  private originX = 0
  private tgtX = 0
  private tgtY = 0
  private tgtH = 18
  private vx = 0
  private vy = 0
  private vh = 0
  private rafId: number | null = null
  private lastFrameAt = 0

  private breathTimer: number | null = null
  private restTimer: number | null = null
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

    // Single persistent GPU-scaled smear element — zero DOM churn while typing fast.
    this.trail = document.createElement('div')
    this.trail.className = 'cm-smooth-caret-trail'
    this.trail.style.opacity = '0'
    this.trail.style.transform = 'translate3d(0, 0, 0) scaleX(0)'

    this.bar = document.createElement('div')
    this.bar.className = 'cm-smooth-caret-bar'
    this.bar.dataset.state = 'active'
    this.bar.style.visibility = 'hidden'

    this.layer.appendChild(this.trail)
    this.layer.appendChild(this.bar)
    this.view.scrollDOM.appendChild(this.layer)

    this.view.scrollDOM.addEventListener('scroll', this.handleScroll, { passive: true })
    if (this.mql) {
      this.mql.addEventListener('change', this.handleReducedMotionChange)
    }

    if (!this.reduced) {
      this.scheduleMeasure()
    }
  }

  private handleScroll = () => {
    if (!this.destroyed && !this.reduced && this.visible) {
      this.scheduleMeasure()
    }
  }

  private handleReducedMotionChange = (e: MediaQueryListEvent) => {
    this.reduced = e.matches
    if (this.reduced) {
      this.disableOverlay()
    } else {
      this.placed = false
      this.scheduleMeasure()
    }
  }

  private cancelLoop() {
    if (this.rafId != null) {
      window.cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    this.lastFrameAt = 0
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

  private hideTrail() {
    this.trail.style.opacity = '0'
    this.trail.style.transform = 'translate3d(0, 0, 0) scaleX(0)'
  }

  private disableOverlay() {
    this.cancelLoop()
    this.clearBlinkTimers()
    this.hideTrail()
    this.view.dom.classList.remove('cm-smooth-caret-active')
    this.bar.style.visibility = 'hidden'
    this.visible = false
    this.placed = false
    this.vx = 0
    this.vy = 0
    this.vh = 0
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

  private applyFrame() {
    this.bar.style.height = `${this.curH}px`
    this.bar.style.transform = `translate3d(${this.curX}px, ${this.curY}px, 0)`

    // Render directional smear between origin and target, never extending past the old caret edge.
    const dx = this.tgtX - this.curX
    const absDx = Math.abs(dx)
    if (absDx >= TRAIL_MIN_DX && Math.abs(this.tgtY - this.curY) < this.curH * 1.1) {
      const minBound = Math.min(this.originX, this.tgtX)
      const maxBound = Math.max(this.originX, this.tgtX)
      const span = Math.min(TRAIL_MAX_W, absDx)
      const rawLeft = dx > 0 ? this.curX - span : this.curX
      const rawRight = dx > 0 ? this.curX : this.curX + span
      const left = Math.max(minBound, rawLeft)
      const right = Math.min(maxBound, rawRight)
      const smearW = Math.max(0, right - left)
      if (smearW >= TRAIL_MIN_DX) {
        const opacity = Math.min(0.42, (absDx / 28) * 0.42)
        this.trail.dataset.dir = dx > 0 ? 'right' : 'left'
        this.trail.style.height = `${this.curH}px`
        this.trail.style.width = `${smearW}px`
        this.trail.style.opacity = `${opacity.toFixed(3)}`
        this.trail.style.transform = `translate3d(${left}px, ${this.curY}px, 0) scaleX(1)`
      } else {
        this.hideTrail()
      }
    } else {
      this.hideTrail()
    }
  }

  private ensureLoop() {
    if (this.rafId != null || this.destroyed || this.reduced) return
    this.lastFrameAt = performance.now()
    const tick = (now: number) => {
      this.rafId = null
      if (this.destroyed || this.reduced || !this.visible) {
        this.hideTrail()
        return
      }
      const rawDt = Math.max(0, (now - this.lastFrameAt) / 1000)
      this.lastFrameAt = now
      const clampedDt = Math.min(MAX_DT_SEC, rawDt || 1 / 60)

      // Substep so the spring stays smooth and unconditionally stable across 60–240Hz and GC pauses.
      let remaining = clampedDt
      while (remaining > 0) {
        const dt = Math.min(MAX_SUBSTEP_SEC, remaining)
        ;[this.curX, this.vx] = stepSpring(this.curX, this.vx, this.tgtX, dt, SPRING_K, SPRING_C)
        ;[this.curY, this.vy] = stepSpring(this.curY, this.vy, this.tgtY, dt, SPRING_K, SPRING_C)
        ;[this.curH, this.vh] = stepSpring(this.curH, this.vh, this.tgtH, dt, SPRING_K, SPRING_C)
        remaining -= dt
      }

      const settled =
        Math.abs(this.curX - this.tgtX) < SETTLE_EPS &&
        Math.abs(this.curY - this.tgtY) < SETTLE_EPS &&
        Math.abs(this.curH - this.tgtH) < SETTLE_EPS &&
        Math.abs(this.vx) < 1 &&
        Math.abs(this.vy) < 1 &&
        Math.abs(this.vh) < 1

      if (settled) {
        this.curX = this.tgtX
        this.curY = this.tgtY
        this.curH = this.tgtH
        this.vx = 0
        this.vy = 0
        this.vh = 0
        this.applyFrame()
        this.hideTrail()
        return
      }

      this.applyFrame()
      this.rafId = window.requestAnimationFrame(tick)
    }
    this.rafId = window.requestAnimationFrame(tick)
  }

  private scheduleMeasure() {
    if (this.destroyed || this.reduced) return
    this.view.requestMeasure<CaretMeasure>({
      key: this,
      read: (view) => {
        const sel = view.state.selection.main
        if (!view.hasFocus || !sel.empty || view.composing) {
          return { visible: false, x: 0, y: 0, h: this.tgtH }
        }
        let coords: { left: number; top: number; bottom: number } | null = null
        try {
          const assoc = sel.assoc || 1
          coords = view.coordsAtPos(sel.head, assoc) || view.coordsAtPos(sel.head, -1) || view.coordsAtPos(sel.head, 1)
        } catch {
          coords = null
        }
        if (!coords) {
          return { visible: false, x: 0, y: 0, h: this.tgtH }
        }
        const scrollRect = view.scrollDOM.getBoundingClientRect()
        const rawH = Math.max(12, coords.bottom - coords.top)
        const h = Math.round(rawH * 1.04)
        const x = coords.left - scrollRect.left + view.scrollDOM.scrollLeft
        const y = coords.top - scrollRect.top + view.scrollDOM.scrollTop + (rawH - h) / 2
        return { visible: true, x, y, h }
      },
      write: (measure) => {
        if (this.destroyed || this.reduced) return
        if (!measure.visible) {
          this.cancelLoop()
          this.clearBlinkTimers()
          this.hideTrail()
          this.view.dom.classList.remove('cm-smooth-caret-active')
          this.bar.style.visibility = 'hidden'
          this.visible = false
          this.placed = false
          return
        }

        const { x, y, h } = measure
        const targetChanged = !this.placed || Math.abs(x - this.tgtX) >= 0.4
        const moved = targetChanged || Math.abs(y - this.tgtY) >= 0.4 || Math.abs(h - this.tgtH) >= 0.4
        const bigJump = !this.placed || Math.abs(y - this.curY) > SNAP_JUMP_Y

        if (bigJump) {
          this.originX = x
        } else if (targetChanged) {
          this.originX = this.curX
        }
        this.tgtX = x
        this.tgtY = y
        this.tgtH = h
        this.visible = true
        this.view.dom.classList.add('cm-smooth-caret-active')
        this.bar.style.visibility = 'visible'

        if (bigJump) {
          this.cancelLoop()
          this.curX = x
          this.curY = y
          this.curH = h
          this.vx = 0
          this.vy = 0
          this.vh = 0
          this.applyFrame()
        } else if (moved) {
          this.ensureLoop()
        }

        if (moved) {
          this.resetBlinkCycle()
        }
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
      this.scheduleMeasure()
    }
  }

  destroy() {
    this.destroyed = true
    this.cancelLoop()
    this.clearBlinkTimers()
    this.view.scrollDOM.removeEventListener('scroll', this.handleScroll)
    if (this.mql) {
      this.mql.removeEventListener('change', this.handleReducedMotionChange)
    }
    this.view.dom.classList.remove('cm-smooth-caret-active')
    this.layer.remove()
  }
}

export function smoothCaretExtension() {
  return ViewPlugin.fromClass(SmoothCaretPlugin)
}
