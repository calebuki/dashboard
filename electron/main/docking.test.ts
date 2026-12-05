import { describe, expect, it } from 'vitest'
import {
  computeDockLayout,
  computeStripPositions,
  computeSwapOrder,
  DOCK_GAP,
  evaluateMagneticDrag,
  MAGNET_HORIZONTAL_MARGIN,
  MAGNET_VERTICAL_TOLERANCE,
  mergeActiveOrderIntoFullOrder,
  normalizeDockOrder,
  sideForCompanion,
  type DockWindowId,
  type Rect
} from './docking'
import { cubicBezierEaseOut, interpolateRect } from './window-animator'

const WORK_AREA: Rect = { x: 0, y: 0, width: 1920, height: 1040 }
const MAIN_BOUNDS: Rect = { x: 720, y: 100, width: 480, height: 840 }
const DEFAULT_COMPANIONS = {
  companion: { open: true, docked: true, width: 380 },
  markets: { open: true, docked: true, width: 400 }
}

describe('normalizeDockOrder', () => {
  it('accepts valid 3-window permutations', () => {
    const permutations: DockWindowId[][] = [
      ['markets', 'main', 'companion'],
      ['companion', 'main', 'markets'],
      ['markets', 'companion', 'main'],
      ['companion', 'markets', 'main'],
      ['main', 'companion', 'markets'],
      ['main', 'markets', 'companion']
    ]
    for (const order of permutations) {
      expect(normalizeDockOrder(order)).toEqual(order)
    }
  })

  it('falls back cleanly from companionSide and marketsSide for invalid input', () => {
    expect(normalizeDockOrder(null, { companionSide: 'right', marketsSide: 'left' })).toEqual([
      'markets',
      'main',
      'companion'
    ])
    expect(normalizeDockOrder(['main', 'main', 'companion'], { companionSide: 'left', marketsSide: 'right' })).toEqual([
      'companion',
      'main',
      'markets'
    ])
    expect(normalizeDockOrder(undefined, { companionSide: 'left', marketsSide: 'left' })).toEqual([
      'markets',
      'companion',
      'main'
    ])
    expect(normalizeDockOrder(['bad'], { companionSide: 'right', marketsSide: 'right' })).toEqual([
      'main',
      'companion',
      'markets'
    ])
  })
})

describe('computeSwapOrder', () => {
  it('swaps companion and markets when both are open and docked on opposite sides', () => {
    const start: DockWindowId[] = ['markets', 'main', 'companion']
    const active = { companion: true, markets: true }

    const afterMarketsSwap = computeSwapOrder(start, 'markets', active)
    expect(afterMarketsSwap).toEqual(['companion', 'main', 'markets'])

    const afterCompanionSwap = computeSwapOrder(afterMarketsSwap, 'companion', active)
    expect(afterCompanionSwap).toEqual(['markets', 'main', 'companion'])
  })

  it('moves the requested tab across Dashboard when both are docked on the same side', () => {
    const bothRight: DockWindowId[] = ['main', 'companion', 'markets']
    const active = { companion: true, markets: true }

    expect(computeSwapOrder(bothRight, 'markets', active)).toEqual(['markets', 'main', 'companion'])
    expect(computeSwapOrder(bothRight, 'companion', active)).toEqual(['companion', 'main', 'markets'])

    const bothLeft: DockWindowId[] = ['markets', 'companion', 'main']
    expect(computeSwapOrder(bothLeft, 'markets', active)).toEqual(['companion', 'main', 'markets'])
    expect(computeSwapOrder(bothLeft, 'companion', active)).toEqual(['markets', 'main', 'companion'])
  })

  it('flips side across Dashboard when only one companion is open and docked', () => {
    const order: DockWindowId[] = ['markets', 'main', 'companion']
    expect(computeSwapOrder(order, 'companion', { companion: true, markets: false })).toEqual([
      'markets',
      'companion',
      'main'
    ])
    expect(sideForCompanion(['markets', 'companion', 'main'], 'companion')).toBe('left')
  })
})

describe('computeDockLayout', () => {
  it('places all 6 horizontal permutations with exact 10px gaps and zero overlap', () => {
    const permutations: DockWindowId[][] = [
      ['markets', 'main', 'companion'],
      ['companion', 'main', 'markets'],
      ['markets', 'companion', 'main'],
      ['companion', 'markets', 'main'],
      ['main', 'companion', 'markets'],
      ['main', 'markets', 'companion']
    ]

    for (const order of permutations) {
      const layout = computeDockLayout({
        order,
        mainBounds: MAIN_BOUNDS,
        workArea: WORK_AREA,
        companions: DEFAULT_COMPANIONS,
        allowShiftMain: false
      })
      expect(layout.activeOrder).toEqual(order)
      const rects = order.map((id) => (id === 'main' ? layout.main : layout.companions[id]!))
      for (let i = 0; i < rects.length - 1; i++) {
        expect(rects[i].x + rects[i].width + DOCK_GAP).toBe(rects[i + 1].x)
        expect(rects[i].y).toBe(MAIN_BOUNDS.y)
      }
      expect(rects[rects.length - 1].y).toBe(MAIN_BOUNDS.y)
    }
  })

  it('shifts the whole strip into workArea when allowShiftMain is true without overlapping main', () => {
    const nearLeftEdge: Rect = { x: 40, y: 100, width: 480, height: 840 }
    const layout = computeDockLayout({
      order: ['markets', 'main', 'companion'],
      mainBounds: nearLeftEdge,
      workArea: WORK_AREA,
      companions: DEFAULT_COMPANIONS,
      allowShiftMain: true
    })

    expect(layout.companions.markets!.x).toBe(0)
    expect(layout.main.x).toBe(400 + DOCK_GAP)
    expect(layout.companions.companion!.x).toBe(400 + DOCK_GAP + 480 + DOCK_GAP)

    const nearRightEdge: Rect = { x: 1400, y: 100, width: 480, height: 840 }
    const rightLayout = computeDockLayout({
      order: ['markets', 'main', 'companion'],
      mainBounds: nearRightEdge,
      workArea: WORK_AREA,
      companions: DEFAULT_COMPANIONS,
      allowShiftMain: true
    })

    expect(rightLayout.companions.companion!.x + rightLayout.companions.companion!.width).toBe(1920)
    expect(rightLayout.main.x + rightLayout.main.width + DOCK_GAP).toBe(rightLayout.companions.companion!.x)
    expect(rightLayout.companions.markets!.x + rightLayout.companions.markets!.width + DOCK_GAP).toBe(
      rightLayout.main.x
    )
  })

  it('keeps main fixed and never crushes a left-docked window onto main when allowShiftMain is false', () => {
    const nearLeftEdge: Rect = { x: 40, y: 100, width: 480, height: 840 }
    const layout = computeDockLayout({
      order: ['markets', 'main', 'companion'],
      mainBounds: nearLeftEdge,
      workArea: WORK_AREA,
      companions: DEFAULT_COMPANIONS,
      allowShiftMain: false
    })

    expect(layout.main.x).toBe(40)
    expect(layout.companions.markets!.x).toBe(40 - DOCK_GAP - 400)
    expect(layout.companions.markets!.x + layout.companions.markets!.width + DOCK_GAP).toBe(layout.main.x)
  })

  it('parts sibling companion during live drag preview and closes gap when outside magnet zone', () => {
    // Dragging markets into slot 2 of [main, companion] -> [main, companion, markets]
    const parted = computeDockLayout({
      order: ['markets', 'main', 'companion'],
      mainBounds: MAIN_BOUNDS,
      workArea: WORK_AREA,
      companions: DEFAULT_COMPANIONS,
      allowShiftMain: false,
      dragging: { id: 'markets', previewSlot: 2, width: 400 }
    })
    expect(parted.activeOrder).toEqual(['main', 'companion', 'markets'])
    expect(parted.companions.markets).toBeUndefined()
    expect(parted.companions.companion!.x).toBe(MAIN_BOUNDS.x + MAIN_BOUNDS.width + DOCK_GAP)

    // Dragging companion into slot 1 of [main, markets] -> [main, companion, markets] pushes markets right
    const marketsPushed = computeDockLayout({
      order: ['main', 'markets', 'companion'],
      mainBounds: MAIN_BOUNDS,
      workArea: WORK_AREA,
      companions: DEFAULT_COMPANIONS,
      allowShiftMain: false,
      dragging: { id: 'companion', previewSlot: 1, width: 380 }
    })
    expect(marketsPushed.activeOrder).toEqual(['main', 'companion', 'markets'])
    expect(marketsPushed.companions.markets!.x).toBe(
      MAIN_BOUNDS.x + MAIN_BOUNDS.width + DOCK_GAP + 380 + DOCK_GAP
    )

    // Dragging outside magnet zone (previewSlot: null) closes sibling gap flush to main
    const closed = computeDockLayout({
      order: ['markets', 'main', 'companion'],
      mainBounds: MAIN_BOUNDS,
      workArea: WORK_AREA,
      companions: DEFAULT_COMPANIONS,
      allowShiftMain: false,
      dragging: { id: 'companion', previewSlot: null, width: 380 }
    })
    expect(closed.activeOrder).toEqual(['markets', 'main'])
    expect(closed.companions.markets!.x).toBe(MAIN_BOUNDS.x - DOCK_GAP - 400)
  })
})

describe('evaluateMagneticDrag', () => {
  it('snaps a dragged tab into any horizontal slot around Dashboard and sibling tabs', () => {
    const strip = computeStripPositions(
      ['markets', 'main', 'companion'],
      { markets: 400, main: 480, companion: 380 },
      MAIN_BOUNDS.x,
      MAIN_BOUNDS.y,
      MAIN_BOUNDS.height,
      MAIN_BOUNDS.height
    )

    // Dragging detached companion far left of markets -> slot 0: [companion, markets, main]
    const farLeft = evaluateMagneticDrag({
      dragId: 'companion',
      dragBounds: { x: strip.markets.x - 420, y: 110, width: 380, height: 840 },
      mainBounds: MAIN_BOUNDS,
      currentOrder: ['markets', 'main', 'companion'],
      companions: {
        markets: { open: true, docked: true, width: 400 },
        companion: { open: true, docked: false, width: 380 }
      }
    })
    expect(farLeft.inZone).toBe(true)
    expect(farLeft.slot).toBe(0)
    expect(farLeft.candidateOrder).toEqual(['companion', 'markets', 'main'])

    // Dragging companion between markets and main -> slot 1: [markets, companion, main]
    const innerLeft = evaluateMagneticDrag({
      dragId: 'companion',
      dragBounds: { x: MAIN_BOUNDS.x - 390, y: 105, width: 380, height: 840 },
      mainBounds: MAIN_BOUNDS,
      currentOrder: ['markets', 'main', 'companion'],
      companions: {
        markets: { open: true, docked: true, width: 400 },
        companion: { open: true, docked: false, width: 380 }
      }
    })
    expect(innerLeft.inZone).toBe(true)
    expect(innerLeft.slot).toBe(1)
    expect(innerLeft.candidateOrder).toEqual(['markets', 'companion', 'main'])

    // Dragging companion to the right of main -> slot 2: [markets, main, companion]
    const rightSide = evaluateMagneticDrag({
      dragId: 'companion',
      dragBounds: { x: MAIN_BOUNDS.x + MAIN_BOUNDS.width + 20, y: 100, width: 380, height: 840 },
      mainBounds: MAIN_BOUNDS,
      currentOrder: ['markets', 'main', 'companion'],
      companions: {
        markets: { open: true, docked: true, width: 400 },
        companion: { open: true, docked: false, width: 380 }
      }
    })
    expect(rightSide.inZone).toBe(true)
    expect(rightSide.slot).toBe(2)
    expect(rightSide.candidateOrder).toEqual(['markets', 'main', 'companion'])
  })

  it('is strictly horizontal and rejects windows dragged above, below, or outside magnet reach', () => {
    // Directly below main (verticalOverlap === 0)
    const below = evaluateMagneticDrag({
      dragId: 'markets',
      dragBounds: { x: MAIN_BOUNDS.x, y: MAIN_BOUNDS.y + MAIN_BOUNDS.height + 10, width: 400, height: 500 },
      mainBounds: MAIN_BOUNDS,
      currentOrder: ['markets', 'main', 'companion'],
      companions: DEFAULT_COMPANIONS
    })
    expect(below.inZone).toBe(false)

    // Shifted too far vertically
    const tooHigh = evaluateMagneticDrag({
      dragId: 'markets',
      dragBounds: { x: MAIN_BOUNDS.x - 410, y: MAIN_BOUNDS.y - MAGNET_VERTICAL_TOLERANCE - 300, width: 400, height: 480 },
      mainBounds: MAIN_BOUNDS,
      currentOrder: ['markets', 'main', 'companion'],
      companions: DEFAULT_COMPANIONS
    })
    expect(tooHigh.inZone).toBe(false)

    // Too far horizontally beyond MAGNET_HORIZONTAL_MARGIN
    const tooFarRight = evaluateMagneticDrag({
      dragId: 'markets',
      dragBounds: {
        x: MAIN_BOUNDS.x + MAIN_BOUNDS.width + DOCK_GAP + 380 + DOCK_GAP + MAGNET_HORIZONTAL_MARGIN + 20,
        y: MAIN_BOUNDS.y,
        width: 400,
        height: 840
      },
      mainBounds: MAIN_BOUNDS,
      currentOrder: ['markets', 'main', 'companion'],
      companions: DEFAULT_COMPANIONS
    })
    expect(tooFarRight.inZone).toBe(false)
  })

  it('applies hysteresis near slot boundaries to prevent jitter', () => {
    // Base order is [main], slots for companion(380) are:
    // slot 0: x = 720 - 10 - 380 = 330 (center 520)
    // slot 1: x = 720 + 480 + 10 = 1210 (center 1400)
    // Midpoint centerX is 960. At drag centerX = 970 (10px past midpoint toward slot 1),
    // distance to slot 1 is 430 and to slot 0 is 450 (diff 20px <= 24px hysteresis).
    const res = evaluateMagneticDrag({
      dragId: 'companion',
      dragBounds: { x: 970 - 190, y: MAIN_BOUNDS.y, width: 380, height: 840 },
      mainBounds: MAIN_BOUNDS,
      currentOrder: ['companion', 'main', 'markets'],
      companions: {
        companion: { open: true, docked: true, width: 380 },
        markets: { open: false, docked: true, width: 400 }
      },
      currentPreviewSlot: 0
    })
    expect(res.inZone).toBe(true)
    expect(res.slot).toBe(0)
  })
})

describe('mergeActiveOrderIntoFullOrder', () => {
  it('preserves inactive companion side relative to Dashboard when active companion moves', () => {
    expect(mergeActiveOrderIntoFullOrder(['markets', 'main', 'companion'], ['companion', 'main'])).toEqual([
      'markets',
      'companion',
      'main'
    ])
    expect(mergeActiveOrderIntoFullOrder(['markets', 'main', 'companion'], ['main', 'markets'])).toEqual([
      'main',
      'markets',
      'companion'
    ])
  })
})

describe('window-animator math', () => {
  it('evaluates cubic-bezier(0.23, 1, 0.32, 1) monotonically with fast ease-out', () => {
    expect(cubicBezierEaseOut(0)).toBe(0)
    expect(cubicBezierEaseOut(1)).toBe(1)
    const mid = cubicBezierEaseOut(0.5)
    expect(mid).toBeGreaterThan(0.75)
    expect(mid).toBeLessThan(1)
    expect(cubicBezierEaseOut(0.25)).toBeLessThan(mid)
    expect(mid).toBeLessThan(cubicBezierEaseOut(0.75))
  })

  it('interpolates and rounds rectangles cleanly', () => {
    const from: Rect = { x: 100, y: 200, width: 400, height: 800 }
    const to: Rect = { x: 300, y: 200, width: 400, height: 800 }
    expect(interpolateRect(from, to, 0)).toEqual(from)
    expect(interpolateRect(from, to, 1)).toEqual(to)
    expect(interpolateRect(from, to, 0.5)).toEqual({ x: 200, y: 200, width: 400, height: 800 })
  })
})
