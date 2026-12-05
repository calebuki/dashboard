import type { BrowserWindow } from 'electron'
import type { DockWindowId, Rect } from './docking'

function sampleBezier(t: number, p1: number, p2: number): number {
  const inv = 1 - t
  return 3 * inv * inv * t * p1 + 3 * inv * t * t * p2 + t * t * t
}

function sampleBezierDerivative(t: number, p1: number, p2: number): number {
  const inv = 1 - t
  return 3 * inv * inv * p1 + 6 * inv * t * (p2 - p1) + 3 * t * t * (1 - p2)
}

/**
 * Evaluates cubic-bezier(0.23, 1, 0.32, 1) — the shared Dashboard/Crumbs `--ease-out` curve —
 * for normalized progress `progress` in `[0, 1]`.
 */
export function cubicBezierEaseOut(progress: number): number {
  if (progress <= 0) return 0
  if (progress >= 1) return 1

  const x1 = 0.23
  const y1 = 1
  const x2 = 0.32
  const y2 = 1

  let u = progress
  for (let i = 0; i < 5; i++) {
    const err = sampleBezier(u, x1, x2) - progress
    const deriv = sampleBezierDerivative(u, x1, x2)
    if (Math.abs(deriv) < 1e-6) break
    u = Math.min(1, Math.max(0, u - err / deriv))
  }

  return Math.min(1, Math.max(0, sampleBezier(u, y1, y2)))
}

export function interpolateRect(from: Rect, to: Rect, easedT: number): Rect {
  return {
    x: Math.round(from.x + (to.x - from.x) * easedT),
    y: Math.round(from.y + (to.y - from.y) * easedT),
    width: Math.round(from.width + (to.width - from.width) * easedT),
    height: Math.round(from.height + (to.height - from.height) * easedT)
  }
}

export function rectsEqual(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

interface ActiveAnimation {
  id: DockWindowId
  win: BrowserWindow
  from: Rect
  to: Rect
  startTime: number
  durationMs: number
  positionOnly: boolean
  onComplete?: () => void
}

export interface WindowAnimatorOptions {
  onFrameWrite: (id: DockWindowId, rect: Rect) => void
  isReducedMotion: () => boolean
}

/**
 * Coordinates smooth 60fps BrowserWindow position/bounds transitions on a single shared timer.
 * Uses `setPosition` whenever window dimensions stay constant to prevent Windows fractional-DPI drift.
 */
export class WindowAnimator {
  private readonly animations = new Map<DockWindowId, ActiveAnimation>()
  private timer: NodeJS.Timeout | null = null
  private readonly onFrameWrite: (id: DockWindowId, rect: Rect) => void
  private readonly isReducedMotion: () => boolean

  constructor(options: WindowAnimatorOptions) {
    this.onFrameWrite = options.onFrameWrite
    this.isReducedMotion = options.isReducedMotion
  }

  isAnimating(id: DockWindowId): boolean {
    return this.animations.has(id)
  }

  cancel(id: DockWindowId): void {
    this.animations.delete(id)
    if (this.animations.size === 0 && this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  cancelAll(): void {
    this.animations.clear()
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  applyImmediate(id: DockWindowId, win: BrowserWindow, target: Rect): void {
    this.cancel(id)
    if (win.isDestroyed()) return
    const current = win.getBounds()
    const rounded: Rect = {
      x: Math.round(target.x),
      y: Math.round(target.y),
      width: Math.round(target.width),
      height: Math.round(target.height)
    }
    if (rectsEqual(current, rounded)) return
    const positionOnly = current.width === rounded.width && current.height === rounded.height
    this.writeRect(id, win, rounded, positionOnly)
  }

  animateTo(
    id: DockWindowId,
    win: BrowserWindow,
    target: Rect,
    durationMs: number,
    options?: { onComplete?: () => void }
  ): void {
    if (win.isDestroyed()) return
    const rounded: Rect = {
      x: Math.round(target.x),
      y: Math.round(target.y),
      width: Math.round(target.width),
      height: Math.round(target.height)
    }
    const from = win.getBounds()
    if (rectsEqual(from, rounded)) {
      this.cancel(id)
      options?.onComplete?.()
      return
    }

    const positionOnly = from.width === rounded.width && from.height === rounded.height

    if (durationMs <= 0 || this.isReducedMotion()) {
      this.cancel(id)
      this.writeRect(id, win, rounded, positionOnly)
      options?.onComplete?.()
      return
    }

    this.animations.set(id, {
      id,
      win,
      from,
      to: rounded,
      startTime: performance.now(),
      durationMs,
      positionOnly,
      onComplete: options?.onComplete
    })

    if (!this.timer) {
      this.timer = setInterval(() => this.tick(), 16)
    }
  }

  private writeRect(id: DockWindowId, win: BrowserWindow, rect: Rect, positionOnly: boolean): void {
    if (win.isDestroyed()) return
    this.onFrameWrite(id, rect)
    if (positionOnly) {
      win.setPosition(rect.x, rect.y)
    } else {
      win.setBounds(rect)
    }
  }

  private tick(): void {
    const now = performance.now()
    const completedCallbacks: Array<() => void> = []

    for (const [id, anim] of this.animations) {
      if (anim.win.isDestroyed()) {
        this.animations.delete(id)
        continue
      }

      const elapsed = now - anim.startTime
      const progress = Math.min(1, Math.max(0, elapsed / anim.durationMs))

      if (progress >= 1) {
        this.animations.delete(id)
        this.writeRect(id, anim.win, anim.to, anim.positionOnly)
        if (anim.onComplete) completedCallbacks.push(anim.onComplete)
      } else {
        const eased = cubicBezierEaseOut(progress)
        const nextRect = interpolateRect(anim.from, anim.to, eased)
        this.writeRect(id, anim.win, nextRect, anim.positionOnly)
      }
    }

    if (this.animations.size === 0 && this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }

    for (const cb of completedCallbacks) {
      cb()
    }
  }
}
