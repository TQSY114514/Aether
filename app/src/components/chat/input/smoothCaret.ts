import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'

// 4-corner analytical critically-damped spring caret inspired by
// TQSY114514/springy-cursor (based on LengineerC / 30d98f9b2 Neovide-Cursor, MIT).
//
// Renders a single viewport-sized HiDPI <canvas> over CodeMirror's editor box:
// - Closed-form exp(-o*dt) spring: unconditionally stable at 60–240Hz & GC spikes.
// - Leading-edge hard snap + rank-based trailing corner lag ("liquid ink" glide).
// - Zero DOM churn, zero scrollbar expansion, follows --accent live across themes.
// - Default glow off per docs/ui-design.md. Stops rAF when settled (0% idle CPU).

export interface CaretPreset {
  animationLength: number
  shortAnimationLength: number
  rankTrailFactors: readonly [number, number, number, number]
  hardSnap: boolean
  leadingSnapFactor: number
  leadingSnapThreshold: number
}

export const SPRINGY_CARET_PRESETS: Record<'subtle' | 'zed' | 'neovide', CaretPreset> = {
  subtle: {
    animationLength: 0.085,
    shortAnimationLength: 0.032,
    rankTrailFactors: [0.88, 0.76, 0.5, 0.34],
    hardSnap: true,
    leadingSnapFactor: 0.2,
    leadingSnapThreshold: 0.5,
  },
  zed: {
    animationLength: 0.1,
    shortAnimationLength: 0.04,
    rankTrailFactors: [0.7, 0.65, 0.55, 0.45],
    hardSnap: false,
    leadingSnapFactor: 0.35,
    leadingSnapThreshold: 0.5,
  },
  neovide: {
    animationLength: 0.125,
    shortAnimationLength: 0.05,
    rankTrailFactors: [1.0, 0.9, 0.5, 0.3],
    hardSnap: true,
    leadingSnapFactor: 0.16,
    leadingSnapThreshold: 0.5,
  },
}

const DEFAULT_PRESET: CaretPreset = SPRINGY_CARET_PRESETS.subtle
const CARET_WIDTH_PX = 2.25
const SHORT_MOVE_THRESHOLD_W = 8
const ANIM_RESET_THRESHOLD = 0.075
const MAX_TRAIL_DIST_FACTOR = 100
const MAX_DT_SEC = 0.05
const SNAP_JUMP_Y = 280
const BREATH_DELAY_MS = 450
const REST_DELAY_MS = 8000

const RELATIVE_CORNERS = [
  { x: -0.5, y: -0.5 }, // TL
  { x: 0.5, y: -0.5 },  // TR
  { x: 0.5, y: 0.5 },   // BR
  { x: -0.5, y: 0.5 },  // BL
] as const

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)

const normalize = (x: number, y: number) => {
  const len = Math.hypot(x, y)
  return len > 0 ? { x: x / len, y: y / len } : { x: 0, y: 0 }
}

/** Closed-form critically-damped spring step (exact solution, zero overshoot). */
export function stepAnalyticalSpring(
  position: number,
  velocity: number,
  animationLength: number,
  dt: number
): { position: number; velocity: number; moving: boolean } {
  if (animationLength <= dt || (Math.abs(position) < 0.001 && Math.abs(velocity) < 0.5)) {
    return { position: 0, velocity: 0, moving: false }
  }
  const o = 4.0 / animationLength
  const a = position
  const b = position * o + velocity
  const c = Math.exp(-o * dt)
  const nextPos = (a + b * dt) * c
  const nextVel = c * (-a * o - b * dt * o + b)
  if (position !== 0 && nextPos * position < 0) {
    return { position: 0, velocity: 0, moving: false }
  }
  return {
    position: nextPos,
    velocity: nextVel,
    moving: Math.abs(nextPos) >= 0.02 || Math.abs(nextVel) >= 0.5,
  }
}

class Spring {
  position = 0
  velocity = 0
  animationLength: number

  constructor(length: number) {
    this.animationLength = length
  }

  update(dt: number): boolean {
    const res = stepAnalyticalSpring(this.position, this.velocity, this.animationLength, dt)
    this.position = res.position
    this.velocity = res.velocity
    return res.moving
  }

  reset() {
    this.position = 0
    this.velocity = 0
  }
}

class Corner {
  readonly rp: { x: number; y: number }
  cp = { x: 0, y: 0 }
  pd = { x: -1e5, y: -1e5 }
  ax: Spring
  ay: Spring

  constructor(rp: { x: number; y: number }, preset: CaretPreset) {
    this.rp = rp
    this.ax = new Spring(preset.animationLength)
    this.ay = new Spring(preset.animationLength)
  }

  private getDest(cx: number, cy: number, w: number, h: number) {
    return { x: cx + this.rp.x * w, y: cy + this.rp.y * h }
  }

  alignment(cx: number, cy: number, w: number, h: number): number {
    const d = this.getDest(cx, cy, w, h)
    const t = normalize(d.x - this.cp.x, d.y - this.cp.y)
    const r = normalize(this.rp.x, this.rp.y)
    return t.x * r.x + t.y * r.y
  }

  jump(cx: number, cy: number, w: number, h: number, rank: number, isShortMove: boolean, preset: CaretPreset) {
    const d = this.getDest(cx, cy, w, h)
    const jv = normalize((d.x - this.pd.x) / Math.max(1, w), (d.y - this.pd.y) / Math.max(1, h))
    const rn = normalize(this.rp.x, this.rp.y)
    const leadingAlign = jv.x * rn.x + jv.y * rn.y
    const baseTime = isShortMove ? preset.shortAnimationLength : preset.animationLength
    const isLeadingSnap = preset.hardSnap && leadingAlign > preset.leadingSnapThreshold
    const factor = isLeadingSnap ? preset.leadingSnapFactor : (preset.rankTrailFactors[rank] ?? 1.0)
    const len = baseTime * clamp(factor, 0, 2)
    this.ax.animationLength = len
    this.ay.animationLength = len
    if (len > ANIM_RESET_THRESHOLD) {
      this.ax.reset()
      this.ay.reset()
    } else {
      this.ax.velocity = 0
      this.ay.velocity = 0
    }
  }

  snap(cx: number, cy: number, w: number, h: number) {
    const d = this.getDest(cx, cy, w, h)
    this.cp.x = d.x
    this.cp.y = d.y
    this.pd.x = d.x
    this.pd.y = d.y
    this.ax.reset()
    this.ay.reset()
  }

  shiftBy(dx: number, dy: number) {
    this.cp.x += dx
    this.cp.y += dy
    this.pd.x += dx
    this.pd.y += dy
  }

  update(cx: number, cy: number, w: number, h: number, dt: number, immediate: boolean): boolean {
    const d = this.getDest(cx, cy, w, h)
    if (d.x !== this.pd.x || d.y !== this.pd.y) {
      this.ax.position = d.x - this.cp.x
      this.ay.position = d.y - this.cp.y
      this.pd.x = d.x
      this.pd.y = d.y
    }
    if (immediate) {
      this.cp.x = d.x
      this.cp.y = d.y
      this.ax.reset()
      this.ay.reset()
      return false
    }
    const mx = this.ax.update(dt)
    const my = this.ay.update(dt)
    const maxD = Math.max(w, h) * MAX_TRAIL_DIST_FACTOR
    this.ax.position = clamp(this.ax.position, -maxD, maxD)
    this.ay.position = clamp(this.ay.position, -maxD, maxD)
    this.cp.x = d.x - this.ax.position
    this.cp.y = d.y - this.ay.position
    return mx || my
  }
}

interface CaretMeasure {
  visible: boolean
  x: number
  y: number
  h: number
  scrollLeft: number
  scrollTop: number
  clipLeft: number
  clipTop: number
  clipWidth: number
  clipHeight: number
}

class SmoothCaretPlugin {
  private readonly view: EditorView
  private readonly canvas: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D | null
  private readonly mql: MediaQueryList | null
  private readonly resizeObserver: ResizeObserver | null
  private readonly themeObserver: MutationObserver | null
  private readonly preset: CaretPreset = DEFAULT_PRESET
  private readonly corners: Corner[]

  private reduced: boolean
  private destroyed = false
  private initialized = false
  private visible = false
  private jumped = false
  private isShortMove = false

  private width = CARET_WIDTH_PX
  private height = 18
  private centerX = 0
  private centerY = 0
  private lastScrollLeft = 0
  private lastScrollTop = 0
  private clip = { left: 0, top: 0, width: 0, height: 0 }
  private cssW = 0
  private cssH = 0
  private canvasW = 0
  private canvasH = 0
  private dpr = 1
  private dprMql: MediaQueryList | null = null
  private color = ''

  private rafId: number | null = null
  private lastFrameAt = 0
  private breathTimer: number | null = null
  private restTimer: number | null = null

  constructor(view: EditorView) {
    this.view = view
    this.corners = RELATIVE_CORNERS.map((rp) => new Corner(rp, this.preset))
    this.mql = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null
    this.reduced = Boolean(this.mql?.matches)

    this.canvas = document.createElement('canvas')
    this.canvas.className = 'cm-smooth-caret-canvas'
    this.canvas.dataset.state = 'active'
    this.canvas.setAttribute('aria-hidden', 'true')
    this.canvas.style.visibility = 'hidden'
    this.ctx = this.canvas.getContext('2d')
    this.view.dom.appendChild(this.canvas)

    this.refreshColor()
    this.syncCanvasSize()
    this.observeDpr()

    this.resizeObserver = typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
          if (this.syncCanvasSize()) this.drawFrame()
          this.scheduleMeasure(false)
        })
      : null
    this.resizeObserver?.observe(this.view.dom)

    this.themeObserver = typeof MutationObserver === 'function'
      ? new MutationObserver(() => {
          this.refreshColor()
          if (!this.rafId) this.drawFrame()
        })
      : null
    this.themeObserver?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class', 'style'],
    })

    this.view.scrollDOM.addEventListener('scroll', this.handleScroll, { passive: true })
    if (this.mql) {
      this.mql.addEventListener('change', this.handleReducedMotionChange)
    }

    if (!this.reduced) {
      this.scheduleMeasure(false)
    }
  }

  private handleDprChange = () => {
    if (this.destroyed) return
    this.observeDpr()
    if (this.syncCanvasSize()) this.drawFrame()
  }

  private observeDpr() {
    if (this.dprMql) {
      this.dprMql.removeEventListener('change', this.handleDprChange)
      this.dprMql = null
    }
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const rawDpr = window.devicePixelRatio || 1
    this.dprMql = window.matchMedia(`(resolution: ${rawDpr}dppx)`)
    this.dprMql.addEventListener('change', this.handleDprChange)
  }

  private refreshColor() {
    if (typeof window === 'undefined') return
    const raw = getComputedStyle(this.view.dom).getPropertyValue('--accent').trim()
      || getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
      || getComputedStyle(this.view.dom).getPropertyValue('--text-primary').trim()
    if (raw) this.color = raw
  }

  private syncCanvasSize(): boolean {
    const rect = this.view.dom.getBoundingClientRect()
    const nextCssW = Math.max(1, rect.width)
    const nextCssH = Math.max(1, rect.height)
    const nextDpr = Math.min(3, window.devicePixelRatio || 1)
    const nextW = Math.max(1, Math.round(nextCssW * nextDpr))
    const nextH = Math.max(1, Math.round(nextCssH * nextDpr))
    const cssChanged = Math.abs(nextCssW - this.cssW) > 0.01 || Math.abs(nextCssH - this.cssH) > 0.01
    this.cssW = nextCssW
    this.cssH = nextCssH
    if (nextW === this.canvasW && nextH === this.canvasH && nextDpr === this.dpr) return cssChanged
    this.canvasW = nextW
    this.canvasH = nextH
    this.dpr = nextDpr
    this.canvas.width = nextW
    this.canvas.height = nextH
    return true
  }

  private handleScroll = () => {
    if (!this.destroyed && !this.reduced && this.visible) {
      this.scheduleMeasure(true)
    }
  }

  private handleReducedMotionChange = (e: MediaQueryListEvent) => {
    this.reduced = e.matches
    if (this.reduced) {
      this.disableOverlay()
    } else {
      this.initialized = false
      this.scheduleMeasure(false)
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

  private clearCanvas() {
    if (!this.ctx) return
    this.ctx.setTransform(1, 0, 0, 1, 0, 0)
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
  }

  private disableOverlay() {
    this.cancelLoop()
    this.clearBlinkTimers()
    this.clearCanvas()
    this.view.dom.classList.remove('cm-smooth-caret-active')
    this.canvas.style.visibility = 'hidden'
    this.visible = false
    this.initialized = false
    this.jumped = false
  }

  private resetBlinkCycle() {
    this.clearBlinkTimers()
    this.canvas.dataset.state = 'active'
    this.breathTimer = window.setTimeout(() => {
      this.breathTimer = null
      if (!this.destroyed && !this.reduced) {
        this.canvas.dataset.state = 'breathing'
      }
    }, BREATH_DELAY_MS)
    this.restTimer = window.setTimeout(() => {
      this.restTimer = null
      if (!this.destroyed && !this.reduced) {
        this.canvas.dataset.state = 'rest'
      }
    }, REST_DELAY_MS)
  }

  private drawFrame() {
    const ctx = this.ctx
    if (!ctx || !this.visible || !this.initialized) return
    const sx = this.cssW > 0 ? this.canvasW / this.cssW : this.dpr
    const sy = this.cssH > 0 ? this.canvasH / this.cssH : this.dpr
    ctx.setTransform(sx, 0, 0, sy, 0, 0)
    ctx.clearRect(0, 0, this.cssW || this.canvasW, this.cssH || this.canvasH)
    if (!this.color) return

    ctx.save()
    if (this.clip.width > 0 && this.clip.height > 0) {
      ctx.beginPath()
      ctx.rect(this.clip.left, this.clip.top, this.clip.width, this.clip.height)
      ctx.clip()
    }
    ctx.beginPath()
    ctx.moveTo(this.corners[0].cp.x, this.corners[0].cp.y)
    for (let i = 1; i < 4; i++) {
      ctx.lineTo(this.corners[i].cp.x, this.corners[i].cp.y)
    }
    ctx.closePath()
    ctx.fillStyle = this.color
    ctx.fill()
    ctx.restore()
  }

  private stepCorners(dt: number, immediate: boolean): boolean {
    if (!this.initialized) return false
    if (immediate) {
      this.jumped = false
      for (const c of this.corners) {
        c.update(this.centerX, this.centerY, this.width, this.height, dt, true)
      }
      return false
    }
    if (this.jumped) {
      const ranks = this.corners
        .map((c, i) => ({ i, v: c.alignment(this.centerX, this.centerY, this.width, this.height) }))
        .sort((a, b) => a.v - b.v)
        .reduce<number[]>((acc, cur, r) => {
          acc[cur.i] = r
          return acc
        }, [])
      this.corners.forEach((c, i) => {
        c.jump(this.centerX, this.centerY, this.width, this.height, ranks[i], this.isShortMove, this.preset)
      })
      this.jumped = false
    }

    let moving = false
    for (const c of this.corners) {
      if (c.update(this.centerX, this.centerY, this.width, this.height, dt, false)) {
        moving = true
      }
    }
    return moving
  }

  private ensureLoop() {
    if (this.rafId != null || this.destroyed || this.reduced) return
    this.lastFrameAt = performance.now()
    const tick = (now: number) => {
      this.rafId = null
      if (this.destroyed || this.reduced || !this.visible) {
        this.clearCanvas()
        return
      }
      const rawDt = Math.max(0, (now - this.lastFrameAt) / 1000)
      this.lastFrameAt = now
      const dt = Math.min(MAX_DT_SEC, rawDt || 1 / 60)

      const moving = this.stepCorners(dt, false)
      this.drawFrame()
      if (moving) {
        this.rafId = window.requestAnimationFrame(tick)
      }
    }
    this.rafId = window.requestAnimationFrame(tick)
  }

  private scheduleMeasure(fromScroll: boolean) {
    if (this.destroyed || this.reduced) return
    this.view.requestMeasure<CaretMeasure>({
      key: this,
      read: (view) => {
        const sel = view.state.selection.main
        if (!view.hasFocus || !sel.empty || view.composing) {
          return {
            visible: false, x: 0, y: 0, h: this.height,
            scrollLeft: view.scrollDOM.scrollLeft, scrollTop: view.scrollDOM.scrollTop,
            clipLeft: 0, clipTop: 0, clipWidth: 0, clipHeight: 0,
          }
        }
        let coords: { left: number; top: number; bottom: number } | null = null
        try {
          coords = view.coordsAtPos(sel.head, sel.assoc === -1 ? -1 : 1)
        } catch {
          coords = null
        }
        if (!coords) {
          return {
            visible: false, x: 0, y: 0, h: this.height,
            scrollLeft: view.scrollDOM.scrollLeft, scrollTop: view.scrollDOM.scrollTop,
            clipLeft: 0, clipTop: 0, clipWidth: 0, clipHeight: 0,
          }
        }
        const hostRect = view.dom.getBoundingClientRect()
        const scrollRect = view.scrollDOM.getBoundingClientRect()
        const rawH = Math.max(12, coords.bottom - coords.top)
        const h = Math.round(rawH * 1.04)
        const x = coords.left - hostRect.left
        const y = coords.top - hostRect.top + (rawH - h) / 2
        return {
          visible: true,
          x,
          y,
          h,
          scrollLeft: view.scrollDOM.scrollLeft,
          scrollTop: view.scrollDOM.scrollTop,
          clipLeft: Math.max(0, scrollRect.left - hostRect.left),
          clipTop: Math.max(0, scrollRect.top - hostRect.top),
          clipWidth: Math.max(0, view.scrollDOM.clientWidth),
          clipHeight: Math.max(0, view.scrollDOM.clientHeight),
        }
      },
      write: (m) => {
        if (this.destroyed || this.reduced) return
        if (!m.visible) {
          this.cancelLoop()
          this.clearBlinkTimers()
          this.clearCanvas()
          this.view.dom.classList.remove('cm-smooth-caret-active')
          this.canvas.style.visibility = 'hidden'
          this.visible = false
          this.initialized = false
          this.jumped = false
          return
        }

        const resized = this.syncCanvasSize()
        const clipChanged =
          m.clipLeft !== this.clip.left ||
          m.clipTop !== this.clip.top ||
          m.clipWidth !== this.clip.width ||
          m.clipHeight !== this.clip.height
        this.clip = { left: m.clipLeft, top: m.clipTop, width: m.clipWidth, height: m.clipHeight }
        this.width = CARET_WIDTH_PX
        this.height = m.h

        const newCx = m.x + this.width / 2
        const newCy = m.y + this.height / 2
        const dsx = m.scrollLeft - this.lastScrollLeft
        const dsy = m.scrollTop - this.lastScrollTop
        this.lastScrollLeft = m.scrollLeft
        this.lastScrollTop = m.scrollTop

        this.visible = true
        this.view.dom.classList.add('cm-smooth-caret-active')
        this.canvas.style.visibility = 'visible'

        const scrolled = dsx !== 0 || dsy !== 0
        if (this.initialized && scrolled) {
          for (const c of this.corners) c.shiftBy(-dsx, -dsy)
          this.centerX -= dsx
          this.centerY -= dsy
        }

        if (!this.initialized || Math.abs(newCy - this.centerY) > SNAP_JUMP_Y) {
          this.cancelLoop()
          this.centerX = newCx
          this.centerY = newCy
          for (const c of this.corners) c.snap(newCx, newCy, this.width, this.height)
          this.initialized = true
          this.jumped = false
          this.drawFrame()
          this.resetBlinkCycle()
          return
        }

        const moved = Math.abs(newCx - this.centerX) >= 0.35 || Math.abs(newCy - this.centerY) >= 0.35
        if (moved) {
          const jvx = Math.abs(newCx - this.centerX) / Math.max(1, this.width)
          const jvy = Math.abs(newCy - this.centerY) / Math.max(1, this.height)
          this.isShortMove = jvx <= SHORT_MOVE_THRESHOLD_W && jvy <= 0.05
          this.centerX = newCx
          this.centerY = newCy
          this.jumped = true
          this.resetBlinkCycle()
          this.ensureLoop()
        } else if (fromScroll || scrolled || resized || clipChanged) {
          this.drawFrame()
        }
      },
    })
  }

  update(update: ViewUpdate) {
    if (this.destroyed || this.reduced) return
    if (
      update.selectionSet ||
      update.docChanged ||
      update.focusChanged ||
      update.geometryChanged ||
      update.viewportChanged
    ) {
      this.scheduleMeasure(false)
    }
  }

  destroy() {
    this.destroyed = true
    this.cancelLoop()
    this.clearBlinkTimers()
    this.resizeObserver?.disconnect()
    this.themeObserver?.disconnect()
    if (this.dprMql) {
      this.dprMql.removeEventListener('change', this.handleDprChange)
      this.dprMql = null
    }
    this.view.scrollDOM.removeEventListener('scroll', this.handleScroll)
    if (this.mql) {
      this.mql.removeEventListener('change', this.handleReducedMotionChange)
    }
    this.view.dom.classList.remove('cm-smooth-caret-active')
    this.canvas.remove()
  }
}

export function smoothCaretExtension() {
  return ViewPlugin.fromClass(SmoothCaretPlugin)
}
