import type { CompanionSide } from '../../src/types'

export type DockWindowId = 'main' | 'companion' | 'markets'
export type CompanionId = 'companion' | 'markets'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface CompanionLayoutDescriptor {
  open: boolean
  docked: boolean
  width: number
}

export interface DockLayoutInput {
  order: DockWindowId[]
  mainBounds: Rect
  workArea: Rect
  companions: Record<CompanionId, CompanionLayoutDescriptor>
  allowShiftMain: boolean
  gap?: number
  dragging?: {
    id: CompanionId
    previewSlot: number | null
    width: number
  }
}

export interface DockLayoutResult {
  main: Rect
  companions: Partial<Record<CompanionId, Rect>>
  activeOrder: DockWindowId[]
}

export interface MagneticDragInput {
  dragId: CompanionId
  dragBounds: Rect
  mainBounds: Rect
  currentOrder: DockWindowId[]
  companions: Record<CompanionId, CompanionLayoutDescriptor>
  currentPreviewSlot?: number | null
  gap?: number
}

export interface MagneticDragResult {
  inZone: boolean
  slot: number | null
  candidateOrder: DockWindowId[] | null
  snapTarget: Rect | null
}

export const DOCK_GAP = 10
export const MAGNET_HORIZONTAL_MARGIN = 96
export const MAGNET_VERTICAL_TOLERANCE = 150
export const SLOT_HYSTERESIS_PX = 24

const ALL_IDS: DockWindowId[] = ['markets', 'main', 'companion']

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min
  return Math.min(max, Math.max(min, value))
}

export function computeCompanionHeight(mainHeight: number, workAreaHeight: number): number {
  return Math.round(Math.min(Math.max(480, mainHeight), workAreaHeight))
}

/** Validates and normalizes a 3-window horizontal dock permutation. */
export function normalizeDockOrder(
  order?: unknown,
  fallbackSides?: { companionSide: CompanionSide; marketsSide: CompanionSide }
): DockWindowId[] {
  if (Array.isArray(order) && order.length === 3) {
    const seen = new Set<DockWindowId>()
    let valid = true
    for (const item of order) {
      if (item === 'main' || item === 'companion' || item === 'markets') {
        if (seen.has(item)) {
          valid = false
          break
        }
        seen.add(item)
      } else {
        valid = false
        break
      }
    }
    if (valid && seen.size === 3) {
      return [...(order as DockWindowId[])]
    }
  }

  const companionSide = fallbackSides?.companionSide ?? 'right'
  const marketsSide = fallbackSides?.marketsSide ?? 'left'

  if (marketsSide === 'left' && companionSide === 'right') return ['markets', 'main', 'companion']
  if (marketsSide === 'right' && companionSide === 'left') return ['companion', 'main', 'markets']
  if (marketsSide === 'left' && companionSide === 'left') return ['markets', 'companion', 'main']
  return ['main', 'companion', 'markets']
}

export function sideForCompanion(order: DockWindowId[], id: CompanionId): CompanionSide {
  return order.indexOf(id) < order.indexOf('main') ? 'left' : 'right'
}

/**
 * Merges a 2- or 3-item active horizontal order back into a full 3-item order while
 * preserving the relative left/right side of any closed or detached companion.
 */
export function mergeActiveOrderIntoFullOrder(
  fullOrder: DockWindowId[],
  activeOrder: DockWindowId[]
): DockWindowId[] {
  if (activeOrder.length === 3) {
    return normalizeDockOrder(activeOrder)
  }

  const present = new Set(activeOrder)
  const missing = (['markets', 'companion'] as CompanionId[]).filter((id) => !present.has(id))
  if (missing.length === 0) {
    return normalizeDockOrder(activeOrder)
  }
  if (missing.length === 2) {
    return normalizeDockOrder(fullOrder)
  }

  const missingId = missing[0]
  const wasLeft = sideForCompanion(fullOrder, missingId) === 'left'
  const merged = wasLeft ? [missingId, ...activeOrder] : [...activeOrder, missingId]
  return normalizeDockOrder(merged)
}

/**
 * Computes the next dock order when the user clicks the Swap / Flip Side button on a
 * companion tab. When both companions are open and docked on opposite sides of Dashboard,
 * their positions swap; otherwise the requested companion moves across Dashboard.
 */
export function computeSwapOrder(
  order: DockWindowId[],
  requestedBy: CompanionId,
  activeDocked: Record<CompanionId, boolean>
): DockWindowId[] {
  const next = normalizeDockOrder(order)
  const other: CompanionId = requestedBy === 'companion' ? 'markets' : 'companion'

  if (activeDocked.companion && activeDocked.markets) {
    const reqSide = sideForCompanion(next, requestedBy)
    const otherSide = sideForCompanion(next, other)
    if (reqSide !== otherSide) {
      const reqIdx = next.indexOf(requestedBy)
      const otherIdx = next.indexOf(other)
      const swapped = [...next]
      swapped[reqIdx] = other
      swapped[otherIdx] = requestedBy
      return swapped
    }
  }

  const wasLeft = sideForCompanion(next, requestedBy) === 'left'
  const withoutReq = next.filter((id) => id !== requestedBy)
  const mainIdx = withoutReq.indexOf('main')
  const insertIdx = wasLeft ? mainIdx + 1 : mainIdx
  withoutReq.splice(insertIdx, 0, requestedBy)
  return withoutReq
}

/** Places a horizontal strip of windows anchored around `mainX`, guaranteeing zero overlap. */
export function computeStripPositions(
  activeOrder: DockWindowId[],
  widths: Record<DockWindowId, number>,
  mainX: number,
  mainY: number,
  mainHeight: number,
  companionHeight: number,
  gap = DOCK_GAP
): Record<DockWindowId, Rect> {
  const result = {} as Record<DockWindowId, Rect>
  const mainIdx = activeOrder.indexOf('main')
  if (mainIdx === -1) return result

  const roundedMainX = Math.round(mainX)
  const roundedY = Math.round(mainY)
  const mainW = Math.round(widths.main)
  const mainH = Math.round(mainHeight)
  const compH = Math.round(companionHeight)

  result.main = {
    x: roundedMainX,
    y: roundedY,
    width: mainW,
    height: mainH
  }

  let cursorLeft = roundedMainX
  for (let i = mainIdx - 1; i >= 0; i--) {
    const id = activeOrder[i]
    const w = Math.round(widths[id])
    const x = cursorLeft - gap - w
    result[id] = { x, y: roundedY, width: w, height: compH }
    cursorLeft = x
  }

  let cursorRight = roundedMainX + mainW
  for (let i = mainIdx + 1; i < activeOrder.length; i++) {
    const id = activeOrder[i]
    const w = Math.round(widths[id])
    const x = cursorRight + gap
    result[id] = { x, y: roundedY, width: w, height: compH }
    cursorRight = x + w
  }

  return result
}

/**
 * Computes target bounds for Dashboard and any open docked companion windows, including
 * live drag-preview parting when a companion is being dragged in the horizontal magnet zone.
 */
export function computeDockLayout(input: DockLayoutInput): DockLayoutResult {
  const gap = input.gap ?? DOCK_GAP
  const order = normalizeDockOrder(input.order)
  const { mainBounds, workArea, companions, dragging } = input
  const companionHeight = computeCompanionHeight(mainBounds.height, workArea.height)

  const widths: Record<DockWindowId, number> = {
    main: Math.round(mainBounds.width),
    companion: Math.round(companions.companion.width),
    markets: Math.round(companions.markets.width)
  }

  if (dragging) {
    widths[dragging.id] = Math.round(dragging.width)
    const baseOrder = order.filter(
      (id) => id !== dragging.id && (id === 'main' || (companions[id].open && companions[id].docked))
    )

    let previewOrder = baseOrder
    if (dragging.previewSlot !== null) {
      const slot = clamp(dragging.previewSlot, 0, baseOrder.length)
      previewOrder = [...baseOrder]
      previewOrder.splice(slot, 0, dragging.id)
    }

    const strip = computeStripPositions(
      previewOrder,
      widths,
      mainBounds.x,
      mainBounds.y,
      mainBounds.height,
      companionHeight,
      gap
    )

    const companionRects: Partial<Record<CompanionId, Rect>> = {}
    for (const id of ['companion', 'markets'] as CompanionId[]) {
      if (id !== dragging.id && companions[id].open && companions[id].docked && strip[id]) {
        companionRects[id] = strip[id]
      }
    }

    return {
      main: strip.main,
      companions: companionRects,
      activeOrder: previewOrder
    }
  }

  const activeOrder = order.filter(
    (id) => id === 'main' || (companions[id].open && companions[id].docked)
  )

  const maxMainY = Math.max(workArea.y, workArea.y + workArea.height - mainBounds.height)
  const targetY = input.allowShiftMain
    ? Math.round(clamp(mainBounds.y, workArea.y, maxMainY))
    : Math.round(mainBounds.y)

  let mainX = Math.round(mainBounds.x)
  let strip = computeStripPositions(
    activeOrder,
    widths,
    mainX,
    targetY,
    mainBounds.height,
    companionHeight,
    gap
  )

  if (input.allowShiftMain) {
    const rects = activeOrder.map((id) => strip[id]).filter(Boolean)
    const stripMinX = Math.min(...rects.map((r) => r.x))
    const stripMaxX = Math.max(...rects.map((r) => r.x + r.width))
    const stripWidth = stripMaxX - stripMinX

    if (stripWidth <= workArea.width) {
      let shiftX = 0
      if (stripMinX < workArea.x) {
        shiftX = workArea.x - stripMinX
      } else if (stripMaxX > workArea.x + workArea.width) {
        shiftX = workArea.x + workArea.width - stripMaxX
      }
      if (shiftX !== 0) {
        mainX = Math.round(mainX + shiftX)
        strip = computeStripPositions(
          activeOrder,
          widths,
          mainX,
          targetY,
          mainBounds.height,
          companionHeight,
          gap
        )
      }
    } else {
      const clampedMainX = Math.round(
        clamp(mainBounds.x, workArea.x, Math.max(workArea.x, workArea.x + workArea.width - mainBounds.width))
      )
      if (clampedMainX !== mainX) {
        strip = computeStripPositions(
          activeOrder,
          widths,
          clampedMainX,
          targetY,
          mainBounds.height,
          companionHeight,
          gap
        )
      }
    }
  }

  const companionRects: Partial<Record<CompanionId, Rect>> = {}
  for (const id of activeOrder) {
    if (id !== 'main' && strip[id]) {
      companionRects[id] = strip[id]
    }
  }

  return {
    main: strip.main,
    companions: companionRects,
    activeOrder
  }
}

/**
 * Evaluates whether a dragged companion window is inside the horizontal magnetic dock strip
 * around Dashboard and returns the nearest slot (with hysteresis) and snap target bounds.
 */
export function evaluateMagneticDrag(input: MagneticDragInput): MagneticDragResult {
  const gap = input.gap ?? DOCK_GAP
  const { dragId, dragBounds, mainBounds, companions } = input
  const currentOrder = normalizeDockOrder(input.currentOrder)

  const verticalOverlap = Math.max(
    0,
    Math.min(dragBounds.y + dragBounds.height, mainBounds.y + mainBounds.height) -
      Math.max(dragBounds.y, mainBounds.y)
  )
  const minHeight = Math.min(dragBounds.height, mainBounds.height)
  const topDiff = Math.abs(dragBounds.y - mainBounds.y)
  const verticallyAligned =
    verticalOverlap > 0 && (topDiff <= MAGNET_VERTICAL_TOLERANCE || verticalOverlap >= minHeight * 0.55)

  if (!verticallyAligned) {
    return { inZone: false, slot: null, candidateOrder: null, snapTarget: null }
  }

  const baseOrder = currentOrder.filter(
    (id) => id !== dragId && (id === 'main' || (companions[id].open && companions[id].docked))
  )

  const widths: Record<DockWindowId, number> = {
    main: Math.round(mainBounds.width),
    companion: Math.round(dragId === 'companion' ? dragBounds.width : companions.companion.width),
    markets: Math.round(dragId === 'markets' ? dragBounds.width : companions.markets.width)
  }

  const companionHeight = Math.round(Math.max(480, mainBounds.height))
  const slots: Array<{ slot: number; order: DockWindowId[]; rect: Rect; centerX: number }> = []

  for (let s = 0; s <= baseOrder.length; s++) {
    const candidateOrder = [...baseOrder]
    candidateOrder.splice(s, 0, dragId)
    const strip = computeStripPositions(
      candidateOrder,
      widths,
      mainBounds.x,
      mainBounds.y,
      mainBounds.height,
      companionHeight,
      gap
    )
    const rect = strip[dragId]
    slots.push({
      slot: s,
      order: candidateOrder,
      rect,
      centerX: rect.x + rect.width / 2
    })
  }

  const minSlotX = Math.min(...slots.map((s) => s.rect.x))
  const maxSlotX = Math.max(...slots.map((s) => s.rect.x))

  if (
    dragBounds.x < minSlotX - MAGNET_HORIZONTAL_MARGIN ||
    dragBounds.x > maxSlotX + MAGNET_HORIZONTAL_MARGIN
  ) {
    return { inZone: false, slot: null, candidateOrder: null, snapTarget: null }
  }

  const dragCenterX = dragBounds.x + dragBounds.width / 2
  let bestSlot = 0
  let bestDist = Infinity
  for (const candidate of slots) {
    const dist = Math.abs(dragCenterX - candidate.centerX)
    if (dist < bestDist) {
      bestDist = dist
      bestSlot = candidate.slot
    }
  }

  const prevSlot = input.currentPreviewSlot
  if (
    prevSlot !== undefined &&
    prevSlot !== null &&
    prevSlot >= 0 &&
    prevSlot < slots.length &&
    prevSlot !== bestSlot
  ) {
    const prevDist = Math.abs(dragCenterX - slots[prevSlot].centerX)
    if (prevDist <= bestDist + SLOT_HYSTERESIS_PX) {
      bestSlot = prevSlot
    }
  }

  const chosen = slots[bestSlot]
  return {
    inZone: true,
    slot: chosen.slot,
    candidateOrder: chosen.order,
    snapTarget: chosen.rect
  }
}

export function allDockIds(): DockWindowId[] {
  return [...ALL_IDS]
}
