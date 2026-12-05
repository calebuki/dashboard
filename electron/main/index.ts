import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  protocol,
  screen,
  shell,
  systemPreferences,
  Tray
} from 'electron'
import { appendFile, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  BrainCaptureInput,
  BrainConfig,
  ChartRange,
  CompanionSide,
  CompanionWindowState,
  DashboardState,
  MarketsConfigPatch,
  NotificationPayload,
  PromoteTaskInput,
  Task,
  ThemePreference
} from '../../src/types'
import { noteImageFileFromUrl, noteImageScheme } from '../../src/lib/notes'
import { formatCurrency, isAllowedMarketUrl } from '../../src/lib/markets'
import { normalizeDashboardState } from '../../src/lib/state'
import {
  captureToBrain,
  createBrainProject,
  getBrainStatus,
  openBrainNote,
  readBrainConfigFull,
  setBrainConfig,
  syncWeeklyTasksToBrain
} from './brain'
import {
  buildVaultBriefingPrompt,
  createVaultWatcher,
  readBrainBriefing,
  refreshBrainBriefing,
  updateBrainIdeaStatus
} from './briefing'
import {
  connectRobinhoodSnapTrade,
  disconnectRobinhoodSnapTrade,
  getMarketsStatus,
  getStockChart,
  readMarketsConfigFull,
  refreshMarketsData,
  searchStocks,
  setMarketsConfig
} from './markets'
import { noteImageType, readNoteImage, saveNoteImage } from './note-images'
import { DashboardSyncManager } from './sync'
import {
  computeDockLayout,
  computeSwapOrder,
  evaluateMagneticDrag,
  mergeActiveOrderIntoFullOrder,
  normalizeDockOrder,
  sideForCompanion,
  type CompanionId,
  type DockWindowId,
  type Rect
} from './docking'
import { WindowAnimator } from './window-animator'
import trayIcon from '../../build/tray.png?asset'
import trayIcon2x from '../../build/tray@2x.png?asset'
import trayTemplateIcon from '../../build/trayTemplate.png?asset'
import trayTemplateIcon2x from '../../build/trayTemplate@2x.png?asset'

let mainWindow: BrowserWindow | null = null
let companionWindow: BrowserWindow | null = null
let marketsWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuitting = false
let syncManager: DashboardSyncManager | null = null
let dockOrder: DockWindowId[] = ['markets', 'main', 'companion']
let companionOpen = false
let companionDocked = true
let companionSide: CompanionSide = 'right'
let marketsOpen = false
let marketsDocked = true
let marketsSide: CompanionSide = 'left'
let marketsHiddenByFocus = false
let currentOpacity = 0.94
let currentAlwaysOnTop = true
let stopVaultWatcher: (() => void) | null = null
let watchedVaultPath = ''

const lastProgrammaticRect: Record<DockWindowId, Rect | null> = {
  main: null,
  companion: null,
  markets: null
}
const suppressMoveUntil: Record<DockWindowId, number> = {
  main: 0,
  companion: 0,
  markets: 0
}
const isResizingUntil: Record<CompanionId, number> = {
  companion: 0,
  markets: 0
}
let activeDragId: CompanionId | null = null
let dragPreviewSlot: number | null = null
let dragEndTimer: NodeJS.Timeout | null = null
let blurReassertTimer: NodeJS.Timeout | null = null
let isRaisingGroup = false
let suppressRaiseUntil = 0
let lastAppliedBg = ''

function logRuntimeIssue(label: string, details: unknown): void {
  const message =
    details instanceof Error ? `${details.message}\n${details.stack ?? ''}` : String(details ?? '')
  console.error(`[Dashboard] ${label}:`, details)
  try {
    const logPath = join(app.getPath('userData'), 'dashboard-crash.log')
    const line = `[${new Date().toISOString()}] ${label}: ${message}\n`
    void appendFile(logPath, line, 'utf8').catch(() => undefined)
  } catch {
    // Ignore logging errors before app ready.
  }
}

process.on('uncaughtException', (error) => {
  logRuntimeIssue('uncaughtException', error)
})

process.on('unhandledRejection', (reason) => {
  logRuntimeIssue('unhandledRejection', reason)
})

function recordProgrammaticRect(id: DockWindowId, rect: Rect): void {
  lastProgrammaticRect[id] = { ...rect }
  suppressMoveUntil[id] = Date.now() + 260
}

function isReducedMotion(): boolean {
  try {
    return Boolean(systemPreferences.getAnimationSettings?.().prefersReducedMotion)
  } catch {
    return false
  }
}

const windowAnimator = new WindowAnimator({
  onFrameWrite: recordProgrammaticRect,
  isReducedMotion
})

const isDevelopment = Boolean(process.env.ELECTRON_RENDERER_URL)

if (isDevelopment) app.commandLine.appendSwitch('remote-debugging-port', '9222')

// Opening Dashboard again (desktop icon, Start menu) should surface the running window,
// not start a second copy hidden behind the tray.
if (!app.requestSingleInstanceLock()) app.exit(0)
app.on('second-instance', () => showWindow())

protocol.registerSchemesAsPrivileged([
  { scheme: noteImageScheme, privileges: { standard: true, secure: true, supportFetchAPI: true } }
])

/** Serves note images from disk, fetching them from cloud storage when this computer lacks them. */
function registerNoteImageProtocol(): void {
  protocol.handle(noteImageScheme, async (request) => {
    const file = noteImageFileFromUrl(request.url)
    if (!file) return new Response(null, { status: 404 })
    const userData = app.getPath('userData')
    let data = await readNoteImage(userData, file)
    if (!data && (await syncManager?.ensureImage(file))) data = await readNoteImage(userData, file)
    if (!data) return new Response(null, { status: 404 })
    return new Response(new Uint8Array(data), {
      headers: { 'Content-Type': noteImageType(file), 'Cache-Control': 'max-age=31536000, immutable' }
    })
  })
}

function statePath(): string {
  return join(app.getPath('userData'), 'dashboard-state.json')
}

async function loadState(): Promise<DashboardState | null> {
  try {
    const content = await readFile(statePath(), 'utf8')
    const state = normalizeDashboardState(JSON.parse(content) as DashboardState)
    syncManager?.setLocalState(state)
    return state
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') console.error('Could not load dashboard state', error)
    return null
  }
}

async function saveState(state: DashboardState): Promise<boolean> {
  const saved = await writeState(state)
  if (saved) syncManager?.setLocalState(state)
  return saved
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  const suffix = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`
  const temporaryPath = `${filePath}.${suffix}.tmp`
  await mkdir(app.getPath('userData'), { recursive: true })
  try {
    await writeFile(temporaryPath, JSON.stringify(data, null, 2), 'utf8')
    const retryable = new Set(['EPERM', 'EBUSY', 'EACCES'])
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        await rename(temporaryPath, filePath)
        return
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (!code || !retryable.has(code) || attempt === 3) throw error
        await new Promise((resolve) => setTimeout(resolve, 35 * (attempt + 1)))
      }
    }
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined)
    throw error
  }
}

async function writeState(state: DashboardState): Promise<boolean> {
  try {
    await atomicWriteJson(statePath(), state)
    return true
  } catch (error) {
    console.error('Could not save dashboard state', error)
    return false
  }
}

const windowBackground = () => (nativeTheme.shouldUseDarkColors ? '#121319' : '#f4f4f0')

async function storedBootPreferences(): Promise<{
  theme: ThemePreference
  alwaysOnTop: boolean
  opacity: number
}> {
  try {
    const content = JSON.parse(await readFile(statePath(), 'utf8')) as Partial<DashboardState>
    const theme = content.settings?.theme
    const opacity = Number(content.settings?.opacity)
    return {
      theme: theme === 'light' || theme === 'dark' ? theme : 'system',
      alwaysOnTop: content.settings?.alwaysOnTop ?? true,
      opacity: Number.isFinite(opacity) ? Math.min(1, Math.max(0.4, opacity)) : 0.94
    }
  } catch {
    return { theme: 'system', alwaysOnTop: true, opacity: 0.94 }
  }
}

function buildTrayImage(): Electron.NativeImage {
  // macOS tints a black template glyph to match the menu bar; elsewhere use the tile.
  const isMac = process.platform === 'darwin'
  const image = nativeImage.createFromPath(isMac ? trayTemplateIcon : trayIcon)
  image.addRepresentation({
    scaleFactor: 2,
    buffer: nativeImage.createFromPath(isMac ? trayTemplateIcon2x : trayIcon2x).toPNG()
  })
  if (isMac) image.setTemplateImage(true)
  return image
}

function dockLayoutPath(): string {
  return join(app.getPath('userData'), 'dock-layout.json')
}

function syncSidesFromOrder(): void {
  companionSide = sideForCompanion(dockOrder, 'companion')
  marketsSide = sideForCompanion(dockOrder, 'markets')
}

async function loadDockOrder(fallbackSides: {
  companionSide: CompanionSide
  marketsSide: CompanionSide
}): Promise<DockWindowId[]> {
  try {
    const raw = JSON.parse(await readFile(dockLayoutPath(), 'utf8')) as { order?: unknown }
    return normalizeDockOrder(raw?.order, fallbackSides)
  } catch {
    return normalizeDockOrder(undefined, fallbackSides)
  }
}

async function saveDockOrder(): Promise<void> {
  try {
    await atomicWriteJson(dockLayoutPath(), { order: dockOrder })
  } catch (error) {
    console.error('Could not save dock layout', error)
  }
}

async function persistDockLayout(): Promise<void> {
  syncSidesFromOrder()
  try {
    await Promise.all([
      saveDockOrder(),
      setBrainConfig(app.getPath('userData'), { companionSide, companionDocked }),
      setMarketsConfig(app.getPath('userData'), { windowSide: marketsSide, windowDocked: marketsDocked })
    ])
  } catch (error) {
    logRuntimeIssue('persistDockLayout', error)
  }
}

function canSwapWithPeer(): boolean {
  return (
    companionOpen &&
    companionDocked &&
    marketsOpen &&
    marketsDocked &&
    companionSide !== marketsSide
  )
}

function companionState(): CompanionWindowState {
  return {
    open: companionOpen,
    docked: companionDocked,
    side: companionSide,
    canSwapWithPeer: canSwapWithPeer()
  }
}

function marketsWindowState(): CompanionWindowState {
  return {
    open: marketsOpen,
    docked: marketsDocked,
    side: marketsSide,
    canSwapWithPeer: canSwapWithPeer()
  }
}

function broadcastCompanionState(): void {
  const next = companionState()
  mainWindow?.webContents.send('dashboard:companion-state', next)
  companionWindow?.webContents.send('dashboard:companion-state', next)
}

function broadcastMarketsWindowState(): void {
  const next = marketsWindowState()
  mainWindow?.webContents.send('dashboard:markets-window-state', next)
  marketsWindow?.webContents.send('dashboard:markets-window-state', next)
}

function broadcastAllCompanionStates(): void {
  broadcastCompanionState()
  broadcastMarketsWindowState()
}

function notifyBriefingUpdated(): void {
  companionWindow?.webContents.send('dashboard:briefing-updated')
}

function notifyMarketsUpdated(): void {
  mainWindow?.webContents.send('dashboard:markets-updated')
  marketsWindow?.webContents.send('dashboard:markets-updated')
}

async function refreshVaultWatcher(): Promise<void> {
  const config = await readBrainConfigFull(app.getPath('userData'))
  if (config.vaultPath === watchedVaultPath && stopVaultWatcher) return
  stopVaultWatcher?.()
  stopVaultWatcher = null
  watchedVaultPath = config.vaultPath
  if (config.vaultPath) {
    stopVaultWatcher = createVaultWatcher(config.vaultPath, () => {
      notifyBriefingUpdated()
    })
  }
}

function getCompanionWindow(id: CompanionId): BrowserWindow | null {
  return id === 'companion' ? companionWindow : marketsWindow
}

function isCompanionOpen(id: CompanionId): boolean {
  return id === 'companion' ? companionOpen : marketsOpen
}

function isCompanionDocked(id: CompanionId): boolean {
  return id === 'companion' ? companionDocked : marketsDocked
}

function setCompanionDockedFlag(id: CompanionId, docked: boolean): void {
  if (id === 'companion') companionDocked = docked
  else marketsDocked = docked
}

function getCompanionDescriptors(): Record<CompanionId, { open: boolean; docked: boolean; width: number }> {
  const companionWidth =
    companionWindow && !companionWindow.isDestroyed()
      ? Math.max(360, companionWindow.getBounds().width || 390)
      : 390
  const marketsWidth =
    marketsWindow && !marketsWindow.isDestroyed()
      ? Math.max(390, marketsWindow.getBounds().width || 410)
      : 410

  return {
    companion: { open: companionOpen, docked: companionDocked, width: companionWidth },
    markets: { open: marketsOpen, docked: marketsDocked, width: marketsWidth }
  }
}

function applyAlwaysOnTop(win: BrowserWindow | null): void {
  if (!win || win.isDestroyed()) return
  if (win.isAlwaysOnTop() === currentAlwaysOnTop) return
  if (currentAlwaysOnTop) {
    win.setAlwaysOnTop(true, 'floating')
  } else {
    win.setAlwaysOnTop(false)
  }
}

function dockedVisibleWindows(): BrowserWindow[] {
  const result: BrowserWindow[] = []
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
    result.push(mainWindow)
  }
  if (
    companionOpen &&
    companionDocked &&
    companionWindow &&
    !companionWindow.isDestroyed() &&
    companionWindow.isVisible()
  ) {
    result.push(companionWindow)
  }
  if (
    marketsOpen &&
    marketsDocked &&
    marketsWindow &&
    !marketsWindow.isDestroyed() &&
    marketsWindow.isVisible()
  ) {
    result.push(marketsWindow)
  }
  return result
}

function raiseDockedGroup(topWin?: BrowserWindow | null): void {
  if (isRaisingGroup || Date.now() <= suppressRaiseUntil || !mainWindow || mainWindow.isDestroyed()) return
  if (!mainWindow.isVisible() || mainWindow.isMinimized()) return

  isRaisingGroup = true
  suppressRaiseUntil = Date.now() + 220
  try {
    if (
      companionOpen &&
      companionDocked &&
      companionWindow &&
      !companionWindow.isDestroyed() &&
      !companionWindow.isVisible() &&
      !companionWindow.webContents.isLoading()
    ) {
      companionWindow.showInactive()
    }
    if (
      marketsOpen &&
      marketsDocked &&
      marketsWindow &&
      !marketsWindow.isDestroyed() &&
      !marketsWindow.isVisible() &&
      !marketsWindow.webContents.isLoading()
    ) {
      marketsWindow.showInactive()
    }

    const visible = dockedVisibleWindows()
    if (visible.length <= 1) {
      if (currentAlwaysOnTop && visible[0]) applyAlwaysOnTop(visible[0])
      return
    }
    const targetTop =
      topWin && !topWin.isDestroyed() && visible.includes(topWin) ? topWin : mainWindow

    for (const win of visible) {
      if (win !== targetTop) {
        if (currentAlwaysOnTop) applyAlwaysOnTop(win)
        win.moveTop()
      }
    }
    if (currentAlwaysOnTop) applyAlwaysOnTop(targetTop)
    targetTop.moveTop()
  } finally {
    isRaisingGroup = false
  }
}

function scheduleTopmostReassert(): void {
  if (!currentAlwaysOnTop) return
  if (blurReassertTimer) clearTimeout(blurReassertTimer)
  blurReassertTimer = setTimeout(() => {
    blurReassertTimer = null
    if (!currentAlwaysOnTop || !mainWindow || mainWindow.isDestroyed()) return
    if (!mainWindow.isVisible() || mainWindow.isMinimized()) return

    const windows = [mainWindow, companionWindow, marketsWindow]
    const anyFocused = windows.some((w) => w && !w.isDestroyed() && w.isFocused())
    if (!anyFocused) {
      raiseDockedGroup(mainWindow)
    }
  }, 90)
}

interface SyncDockOptions {
  animate?: boolean
  durationMs?: number
  allowShiftMain?: boolean
  instantIds?: Set<DockWindowId>
}

function syncDockedCompanions(options?: SyncDockOptions): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  const animate = options?.animate ?? false
  const durationMs = options?.durationMs ?? 220
  const allowShiftMain = options?.allowShiftMain ?? false
  const instantIds = options?.instantIds

  const mainBounds = mainWindow.getBounds()
  const workArea = screen.getDisplayMatching(mainBounds).workArea
  const layout = computeDockLayout({
    order: dockOrder,
    mainBounds,
    workArea,
    companions: getCompanionDescriptors(),
    allowShiftMain
  })

  if (allowShiftMain) {
    if (animate && !instantIds?.has('main')) {
      windowAnimator.animateTo('main', mainWindow, layout.main, durationMs)
    } else {
      windowAnimator.applyImmediate('main', mainWindow, layout.main)
    }
  }

  for (const id of ['companion', 'markets'] as CompanionId[]) {
    const target = layout.companions[id]
    const win = getCompanionWindow(id)
    if (!target || !win || win.isDestroyed()) continue
    if (animate && !instantIds?.has(id)) {
      windowAnimator.animateTo(id, win, target, durationMs)
    } else {
      windowAnimator.applyImmediate(id, win, target)
    }
  }
}

function isWithinProgrammaticGuard(
  id: DockWindowId,
  bounds: Rect
): 'ignore' | 'user-override' | 'none' {
  const expected = lastProgrammaticRect[id]
  if (!expected || Date.now() > suppressMoveUntil[id]) return 'none'
  const distance = Math.hypot(bounds.x - expected.x, bounds.y - expected.y)
  if (distance <= 16) return 'ignore'
  if (distance > 28 || !windowAnimator.isAnimating(id)) return 'user-override'
  return 'ignore'
}

function finishCompanionDrag(id: CompanionId): void {
  const win = getCompanionWindow(id)
  if (activeDragId === id) {
    activeDragId = null
    dragPreviewSlot = null
  }
  if (!win || win.isDestroyed() || !mainWindow || mainWindow.isDestroyed()) return

  const bounds = win.getBounds()
  const mainBounds = mainWindow.getBounds()
  const result = evaluateMagneticDrag({
    dragId: id,
    dragBounds: bounds,
    mainBounds,
    currentOrder: dockOrder,
    companions: getCompanionDescriptors()
  })

  if (result.inZone && result.candidateOrder) {
    setCompanionDockedFlag(id, true)
    dockOrder = mergeActiveOrderIntoFullOrder(dockOrder, result.candidateOrder)
    syncSidesFromOrder()
    void persistDockLayout()
    broadcastAllCompanionStates()
    syncDockedCompanions({ animate: true, durationMs: 220, allowShiftMain: true })
    raiseDockedGroup(win)
  } else {
    const wasDocked = isCompanionDocked(id)
    setCompanionDockedFlag(id, false)
    if (wasDocked) void persistDockLayout()
    broadcastAllCompanionStates()
    syncDockedCompanions({ animate: true, durationMs: 200, allowShiftMain: false })
  }
}

function attachCompanionWindowEvents(id: CompanionId, win: BrowserWindow): void {
  win.on('resize', () => {
    isResizingUntil[id] = Date.now() + 300
    if (isCompanionDocked(id) && activeDragId !== id) {
      syncDockedCompanions({ animate: false, allowShiftMain: false })
    }
  })

  win.on('move', () => {
    if (win.isDestroyed()) return
    if (Date.now() <= isResizingUntil[id]) return

    const bounds = win.getBounds()
    const guard = isWithinProgrammaticGuard(id, bounds)
    if (guard === 'ignore') return
    if (guard === 'user-override') {
      windowAnimator.cancel(id)
      suppressMoveUntil[id] = 0
    }

    if (activeDragId && activeDragId !== id) {
      if (dragEndTimer) {
        clearTimeout(dragEndTimer)
        dragEndTimer = null
      }
      finishCompanionDrag(activeDragId)
    }

    const startingDrag = activeDragId !== id
    activeDragId = id
    windowAnimator.cancel(id)

    if (startingDrag) {
      if (isCompanionDocked(id)) {
        const activeBase = dockOrder.filter(
          (w) =>
            w !== id &&
            (w === 'main' || (isCompanionOpen(w) && isCompanionDocked(w)))
        )
        const currentIdx = dockOrder
          .filter((w) => w === 'main' || (isCompanionOpen(w) && isCompanionDocked(w)))
          .indexOf(id)
        dragPreviewSlot = currentIdx >= 0 ? Math.min(currentIdx, activeBase.length) : null
      } else {
        dragPreviewSlot = null
      }
    }

    if (mainWindow && !mainWindow.isDestroyed()) {
      const mainBounds = mainWindow.getBounds()
      const result = evaluateMagneticDrag({
        dragId: id,
        dragBounds: bounds,
        mainBounds,
        currentOrder: dockOrder,
        companions: getCompanionDescriptors(),
        currentPreviewSlot: dragPreviewSlot
      })
      const nextSlot = result.inZone ? result.slot : null

      if (nextSlot !== dragPreviewSlot) {
        dragPreviewSlot = nextSlot
        const workArea = screen.getDisplayMatching(mainBounds).workArea
        const previewLayout = computeDockLayout({
          order: dockOrder,
          mainBounds,
          workArea,
          companions: getCompanionDescriptors(),
          allowShiftMain: false,
          dragging: {
            id,
            previewSlot: dragPreviewSlot,
            width: bounds.width
          }
        })
        const otherId: CompanionId = id === 'companion' ? 'markets' : 'companion'
        const otherWin = getCompanionWindow(otherId)
        const otherTarget = previewLayout.companions[otherId]
        if (otherWin && !otherWin.isDestroyed() && otherTarget) {
          windowAnimator.animateTo(otherId, otherWin, otherTarget, 190)
        }
      }
    }

    if (dragEndTimer) clearTimeout(dragEndTimer)
    const delay = process.platform === 'win32' ? 260 : 180
    dragEndTimer = setTimeout(() => {
      dragEndTimer = null
      if (activeDragId === id) {
        finishCompanionDrag(id)
      }
    }, delay)
  })

  if (process.platform === 'win32') {
    win.on('moved', () => {
      if (activeDragId === id) {
        if (dragEndTimer) {
          clearTimeout(dragEndTimer)
          dragEndTimer = null
        }
        finishCompanionDrag(id)
      }
    })
  }

  win.on('focus', () => {
    if (isCompanionDocked(id)) {
      raiseDockedGroup(win)
    }
  })

  win.on('blur', () => {
    if (isCompanionDocked(id)) {
      scheduleTopmostReassert()
    }
  })

  win.on('show', () => {
    applyAlwaysOnTop(win)
  })
}

function createCompanionShell(queryWindow: 'companion' | 'markets', width: number, minWidth: number, minHeight: number): BrowserWindow {
  const isMac = process.platform === 'darwin'
  const win = new BrowserWindow({
    width,
    height: mainWindow?.getBounds().height ?? 840,
    minWidth,
    minHeight,
    show: false,
    frame: isMac,
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 15, y: 17 }
        }
      : {}),
    skipTaskbar: true,
    transparent: false,
    backgroundColor: windowBackground(),
    alwaysOnTop: currentAlwaysOnTop,
    autoHideMenuBar: true,
    resizable: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  win.setAlwaysOnTop(currentAlwaysOnTop, 'floating')
  win.setOpacity(currentOpacity)
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

  if (isDevelopment && process.env.ELECTRON_RENDERER_URL) {
    const base = process.env.ELECTRON_RENDERER_URL
    const sep = base.includes('?') ? '&' : '?'
    void win.loadURL(`${base}${sep}window=${queryWindow}`)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'), {
      query: { window: queryWindow }
    })
  }
  return win
}

function createCompanionWindow(): BrowserWindow {
  if (companionWindow && !companionWindow.isDestroyed()) return companionWindow
  companionWindow = createCompanionShell('companion', 390, 360, 480)
  attachCompanionWindowEvents('companion', companionWindow)

  companionWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault()
      setCompanionVisible(false, false)
    }
  })

  return companionWindow
}

function createMarketsWindow(): BrowserWindow {
  if (marketsWindow && !marketsWindow.isDestroyed()) return marketsWindow
  marketsWindow = createCompanionShell('markets', 410, 390, 500)
  attachCompanionWindowEvents('markets', marketsWindow)

  marketsWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault()
      marketsHiddenByFocus = false
      setMarketsVisible(false, false)
    }
  })

  return marketsWindow
}

function setCompanionVisible(open: boolean, focusWindow = false): CompanionWindowState {
  companionOpen = open
  if (open) {
    const win = createCompanionWindow()
    if (companionDocked) {
      syncDockedCompanions({
        animate: true,
        durationMs: 220,
        allowShiftMain: true,
        instantIds: new Set<DockWindowId>(['companion'])
      })
    }
    const showAndRaise = () => {
      if (!companionOpen || win.isDestroyed()) return
      if (companionDocked) {
        syncDockedCompanions({
          animate: true,
          durationMs: 220,
          allowShiftMain: true,
          instantIds: new Set<DockWindowId>(['companion'])
        })
      }
      if (focusWindow) win.show()
      else win.showInactive()
      applyAlwaysOnTop(win)
      if (companionDocked) raiseDockedGroup(focusWindow ? win : mainWindow)
    }
    if (win.webContents.isLoading()) {
      win.once('ready-to-show', showAndRaise)
    } else {
      showAndRaise()
    }
  } else {
    if (activeDragId === 'companion') {
      activeDragId = null
      dragPreviewSlot = null
      if (dragEndTimer) {
        clearTimeout(dragEndTimer)
        dragEndTimer = null
      }
    }
    windowAnimator.cancel('companion')
    companionWindow?.hide()
    if (marketsOpen && marketsDocked) {
      syncDockedCompanions({ animate: true, durationMs: 200, allowShiftMain: false })
    }
  }
  broadcastAllCompanionStates()
  return companionState()
}

function setMarketsVisible(open: boolean, focusWindow = false): CompanionWindowState {
  marketsOpen = open
  if (open) {
    marketsHiddenByFocus = false
    const win = createMarketsWindow()
    if (marketsDocked) {
      syncDockedCompanions({
        animate: true,
        durationMs: 220,
        allowShiftMain: true,
        instantIds: new Set<DockWindowId>(['markets'])
      })
    }
    const showAndRaise = () => {
      if (!marketsOpen || win.isDestroyed()) return
      if (marketsDocked) {
        syncDockedCompanions({
          animate: true,
          durationMs: 220,
          allowShiftMain: true,
          instantIds: new Set<DockWindowId>(['markets'])
        })
      }
      if (focusWindow) win.show()
      else win.showInactive()
      applyAlwaysOnTop(win)
      if (marketsDocked) raiseDockedGroup(focusWindow ? win : mainWindow)
    }
    if (win.webContents.isLoading()) {
      win.once('ready-to-show', showAndRaise)
    } else {
      showAndRaise()
    }
  } else {
    if (activeDragId === 'markets') {
      activeDragId = null
      dragPreviewSlot = null
      if (dragEndTimer) {
        clearTimeout(dragEndTimer)
        dragEndTimer = null
      }
    }
    windowAnimator.cancel('markets')
    marketsWindow?.hide()
    if (companionOpen && companionDocked) {
      syncDockedCompanions({ animate: true, durationMs: 200, allowShiftMain: false })
    }
  }
  broadcastAllCompanionStates()
  return marketsWindowState()
}

function hideAllDockedWindows(): void {
  if (blurReassertTimer) {
    clearTimeout(blurReassertTimer)
    blurReassertTimer = null
  }
  windowAnimator.cancelAll()
  mainWindow?.hide()
  if (companionDocked) companionWindow?.hide()
  if (marketsDocked) marketsWindow?.hide()
}

function showWindow(): void {
  if (!mainWindow) return
  mainWindow.show()
  mainWindow.focus()
  if (companionOpen && companionDocked) {
    setCompanionVisible(true, false)
  }
  if (marketsOpen && marketsDocked) {
    setMarketsVisible(true, false)
  }
  raiseDockedGroup(mainWindow)
}

function toggleWindow(): void {
  if (!mainWindow) return
  const anyDockedFocused = dockedVisibleWindows().some((win) => win.isFocused())
  if (mainWindow.isVisible() && anyDockedFocused) {
    hideAllDockedWindows()
  } else {
    showWindow()
  }
}

function createTray(): void {
  tray = new Tray(buildTrayImage())
  tray.setToolTip(
    process.platform === 'darwin' ? 'Dashboard — ⌘⇧Space' : 'Dashboard — Ctrl+Shift+Space'
  )
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Dashboard', click: showWindow },
      { label: 'Toggle AI Briefing', click: () => setCompanionVisible(!companionOpen, true) },
      { label: 'Toggle Markets & Portfolio', click: () => setMarketsVisible(!marketsOpen, true) },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          isQuitting = true
          app.quit()
        }
      }
    ])
  )
  tray.on('double-click', showWindow)
}

function createWindow(): void {
  const isMac = process.platform === 'darwin'
  mainWindow = new BrowserWindow({
    width: 540,
    height: 840,
    minWidth: 530,
    minHeight: 620,
    show: false,
    frame: isMac,
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 15, y: 17 }
        }
      : {}),
    transparent: false,
    backgroundColor: windowBackground(),
    alwaysOnTop: currentAlwaysOnTop,
    autoHideMenuBar: true,
    resizable: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  applyAlwaysOnTop(mainWindow)
  mainWindow.setOpacity(currentOpacity)

  if (isDevelopment) {
    mainWindow.webContents.on('preload-error', (_event, preloadPath, error) => {
      console.error(`Preload failed at ${preloadPath}`, error)
    })
  }

  // The window only ever shows the app; never let a dropped file or stray link replace it.
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault())
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

  mainWindow.on('ready-to-show', () => {
    if (!process.argv.includes('--hidden')) showWindow()
  })

  mainWindow.on('move', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    const bounds = mainWindow.getBounds()
    const guard = isWithinProgrammaticGuard('main', bounds)
    if (guard === 'ignore') return
    if (guard === 'user-override') {
      windowAnimator.cancelAll()
      suppressMoveUntil.main = 0
    } else {
      windowAnimator.cancel('companion')
      windowAnimator.cancel('markets')
    }
    syncDockedCompanions({ animate: false, allowShiftMain: false })
  })

  mainWindow.on('resize', () => {
    windowAnimator.cancel('companion')
    windowAnimator.cancel('markets')
    syncDockedCompanions({ animate: false, allowShiftMain: false })
  })

  mainWindow.on('focus', () => {
    raiseDockedGroup(mainWindow)
  })

  mainWindow.on('blur', () => {
    scheduleTopmostReassert()
  })

  mainWindow.on('hide', () => {
    if (blurReassertTimer) {
      clearTimeout(blurReassertTimer)
      blurReassertTimer = null
    }
    windowAnimator.cancelAll()
    if (companionDocked) companionWindow?.hide()
    if (marketsDocked) marketsWindow?.hide()
  })

  mainWindow.on('minimize', () => {
    if (blurReassertTimer) {
      clearTimeout(blurReassertTimer)
      blurReassertTimer = null
    }
    windowAnimator.cancelAll()
    if (companionDocked) companionWindow?.hide()
    if (marketsDocked) marketsWindow?.hide()
  })

  mainWindow.on('show', () => {
    syncDockedCompanions({ animate: false, allowShiftMain: false })
    raiseDockedGroup(mainWindow)
  })

  mainWindow.on('restore', () => {
    syncDockedCompanions({ animate: false, allowShiftMain: false })
    raiseDockedGroup(mainWindow)
  })

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault()
      hideAllDockedWindows()
    }
  })

  if (isDevelopment && process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function registerIpc(): void {
  ipcMain.handle('dashboard:load-state', loadState)
  ipcMain.handle('dashboard:save-state', (_event, state: DashboardState) => saveState(state))
  ipcMain.handle('dashboard:set-always-on-top', (_event, enabled: boolean) => {
    currentAlwaysOnTop = Boolean(enabled)
    applyAlwaysOnTop(mainWindow)
    applyAlwaysOnTop(companionWindow)
    applyAlwaysOnTop(marketsWindow)
    if (currentAlwaysOnTop) raiseDockedGroup(mainWindow)
    return mainWindow?.isAlwaysOnTop() ?? currentAlwaysOnTop
  })
  ipcMain.handle('dashboard:set-opacity', (_event, opacity: number) => {
    const safeOpacity = Math.min(1, Math.max(0.4, Number(opacity) || 0.94))
    currentOpacity = safeOpacity
    mainWindow?.setOpacity(safeOpacity)
    if (companionWindow && !companionWindow.isDestroyed()) {
      companionWindow.setOpacity(safeOpacity)
    }
    if (marketsWindow && !marketsWindow.isDestroyed()) {
      marketsWindow.setOpacity(safeOpacity)
    }
    return safeOpacity
  })
  ipcMain.handle('dashboard:set-launch-at-login', (_event, enabled: boolean) => {
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      args: ['--hidden']
    })
    return app.getLoginItemSettings().openAtLogin
  })
  ipcMain.handle('dashboard:set-theme', (_event, theme: ThemePreference) => {
    nativeTheme.themeSource = theme === 'light' || theme === 'dark' ? theme : 'system'
    const bg = windowBackground()
    if (bg !== lastAppliedBg) {
      lastAppliedBg = bg
      mainWindow?.setBackgroundColor(bg)
      if (companionWindow && !companionWindow.isDestroyed()) {
        companionWindow.setBackgroundColor(bg)
      }
      if (marketsWindow && !marketsWindow.isDestroyed()) {
        marketsWindow.setBackgroundColor(bg)
      }
    }
    const resolved = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
    companionWindow?.webContents.send('dashboard:theme-changed', resolved)
    marketsWindow?.webContents.send('dashboard:theme-changed', resolved)
    return resolved
  })
  ipcMain.handle('dashboard:notify', (_event, payload: NotificationPayload) => {
    if (!Notification.isSupported()) return false
    new Notification({
      title: String(payload.title).slice(0, 80),
      body: String(payload.body).slice(0, 240),
      silent: false
    }).show()
    return true
  })
  ipcMain.handle('dashboard:save-note-image', (_event, data: ArrayBuffer, type: string) =>
    saveNoteImage(app.getPath('userData'), data, String(type))
  )
  ipcMain.handle(
    'dashboard:get-sync-status',
    () =>
      syncManager?.getStatus() ?? {
        configured: false,
        signedIn: false,
        phase: 'unavailable',
        message: 'Cloud sync needs to be configured for this build.'
      }
  )
  ipcMain.handle('dashboard:request-sync-code', (_event, email: string) =>
    syncManager?.requestCode(email)
  )
  ipcMain.handle('dashboard:verify-sync-code', (_event, email: string, code: string) =>
    syncManager?.verifyCode(email, code)
  )
  ipcMain.handle('dashboard:sign-out-sync', () => syncManager?.signOut())
  ipcMain.handle('dashboard:sync-now', () => syncManager?.syncNow())
  ipcMain.handle('dashboard:brain-status', () => getBrainStatus(app.getPath('userData')))
  ipcMain.handle('dashboard:brain-pick-vault', async () => {
    const options: Electron.OpenDialogOptions = {
      title: 'Choose Brain2 Obsidian Vault',
      properties: ['openDirectory']
    }
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) {
      return getBrainStatus(app.getPath('userData'))
    }
    const status = await setBrainConfig(app.getPath('userData'), { vaultPath: result.filePaths[0] })
    await refreshVaultWatcher()
    notifyBriefingUpdated()
    return status
  })
  ipcMain.handle('dashboard:brain-set-config', async (_event, patch: Partial<BrainConfig>) => {
    const status = await setBrainConfig(app.getPath('userData'), patch)
    await refreshVaultWatcher()
    notifyBriefingUpdated()
    return status
  })
  ipcMain.handle('dashboard:brain-capture', async (_event, input: BrainCaptureInput) => {
    const result = await captureToBrain(app.getPath('userData'), input)
    if (result.ok) notifyBriefingUpdated()
    return result
  })
  ipcMain.handle('dashboard:brain-create-project', async (_event, name: string) => {
    const result = await createBrainProject(app.getPath('userData'), name)
    if (result.ok) notifyBriefingUpdated()
    return result
  })
  ipcMain.handle('dashboard:brain-sync-weekly', async (_event, tasks: Task[], referenceDate?: string) => {
    const result = await syncWeeklyTasksToBrain(app.getPath('userData'), tasks, referenceDate)
    if (result.ok) notifyBriefingUpdated()
    return result
  })
  ipcMain.handle('dashboard:brain-open-note', (_event, relativePath: string) =>
    openBrainNote(app.getPath('userData'), relativePath)
  )
  ipcMain.handle('dashboard:brain-briefing', () => readBrainBriefing(app.getPath('userData')))
  ipcMain.handle('dashboard:brain-refresh-briefing', async () => {
    const result = await refreshBrainBriefing(app.getPath('userData'))
    if (result.ok) notifyBriefingUpdated()
    return result
  })
  ipcMain.handle('dashboard:brain-copy-prompt', async () => {
    const res = await buildVaultBriefingPrompt(app.getPath('userData'))
    if (!res.ok || !res.prompt) return { ok: false, error: res.error }
    clipboard.writeText(res.prompt)
    return { ok: true }
  })
  ipcMain.handle(
    'dashboard:brain-idea-status',
    async (_event, relativePath: string, status: 'shortlisted' | 'seed' | 'proposed' | 'archived') => {
      const result = await updateBrainIdeaStatus(app.getPath('userData'), relativePath, status)
      if (result.ok) notifyBriefingUpdated()
      return result
    }
  )
  async function swapOrFlipCompanion(id: CompanionId): Promise<void> {
    dockOrder = computeSwapOrder(dockOrder, id, {
      companion: companionOpen && companionDocked,
      markets: marketsOpen && marketsDocked
    })
    await persistDockLayout()
    broadcastAllCompanionStates()
    if (isCompanionOpen(id) && isCompanionDocked(id)) {
      syncDockedCompanions({ animate: true, durationMs: 280, allowShiftMain: true })
      raiseDockedGroup(getCompanionWindow(id))
    }
  }

  ipcMain.handle('dashboard:companion-state', () => companionState())
  ipcMain.handle('dashboard:companion-toggle', (_event, open?: boolean) => {
    const nextOpen = typeof open === 'boolean' ? open : !companionOpen
    return setCompanionVisible(nextOpen, nextOpen)
  })
  ipcMain.handle('dashboard:companion-dock', async (_event, docked: boolean) => {
    companionDocked = Boolean(docked)
    await persistDockLayout()
    broadcastAllCompanionStates()
    if (companionOpen) {
      if (companionDocked) {
        syncDockedCompanions({ animate: true, durationMs: 240, allowShiftMain: true })
        raiseDockedGroup(companionWindow)
      } else if (marketsOpen && marketsDocked) {
        syncDockedCompanions({ animate: true, durationMs: 200, allowShiftMain: false })
      }
    }
    return companionState()
  })
  ipcMain.handle('dashboard:companion-side', async () => {
    await swapOrFlipCompanion('companion')
    return companionState()
  })
  ipcMain.handle('dashboard:markets-window-state', () => marketsWindowState())
  ipcMain.handle('dashboard:markets-window-toggle', (_event, open?: boolean) => {
    const nextOpen = typeof open === 'boolean' ? open : !marketsOpen
    return setMarketsVisible(nextOpen, nextOpen)
  })
  ipcMain.handle('dashboard:markets-window-dock', async (_event, docked: boolean) => {
    marketsDocked = Boolean(docked)
    await persistDockLayout()
    broadcastAllCompanionStates()
    if (marketsOpen) {
      if (marketsDocked) {
        syncDockedCompanions({ animate: true, durationMs: 240, allowShiftMain: true })
        raiseDockedGroup(marketsWindow)
      } else if (companionOpen && companionDocked) {
        syncDockedCompanions({ animate: true, durationMs: 200, allowShiftMain: false })
      }
    }
    return marketsWindowState()
  })
  ipcMain.handle('dashboard:markets-window-side', async () => {
    await swapOrFlipCompanion('markets')
    return marketsWindowState()
  })
  ipcMain.handle('dashboard:markets-focus-mode', async (_event, active: boolean) => {
    const cfg = await readMarketsConfigFull(app.getPath('userData'))
    if (active && cfg.hideDuringFocus && marketsOpen) {
      marketsHiddenByFocus = true
      setMarketsVisible(false, false)
    } else if (!active && marketsHiddenByFocus) {
      marketsHiddenByFocus = false
      setMarketsVisible(true, false)
    }
  })
  ipcMain.handle('dashboard:markets-status', () => getMarketsStatus(app.getPath('userData')))
  ipcMain.handle('dashboard:markets-set-config', async (_event, patch: MarketsConfigPatch) => {
    const status = await setMarketsConfig(app.getPath('userData'), patch)
    notifyMarketsUpdated()
    return status
  })
  ipcMain.handle('dashboard:markets-refresh', async (_event, forcePortfolio = false) => {
    const result = await refreshMarketsData(app.getPath('userData'), Boolean(forcePortfolio))
    if (result.alertsFired.length > 0 && Notification.isSupported()) {
      for (const alert of result.alertsFired) {
        new Notification({
          title: `${alert.symbol} price alert`,
          body: `${alert.symbol} moved ${alert.direction} ${formatCurrency(alert.targetPrice)} (now ${formatCurrency(alert.price)}).`,
          silent: false
        }).show()
      }
    }
    return result
  })
  ipcMain.handle('dashboard:markets-search', (_event, query: string) => searchStocks(String(query ?? '')))
  ipcMain.handle('dashboard:markets-chart', (_event, symbol: string, range: ChartRange) =>
    getStockChart(String(symbol ?? ''), range)
  )
  ipcMain.handle('dashboard:markets-snaptrade-connect', () =>
    connectRobinhoodSnapTrade(app.getPath('userData'))
  )
  ipcMain.handle('dashboard:markets-snaptrade-disconnect', async () => {
    const status = await disconnectRobinhoodSnapTrade(app.getPath('userData'))
    notifyMarketsUpdated()
    return status
  })
  ipcMain.handle('dashboard:markets-open-external', async (_event, url: string) => {
    if (!isAllowedMarketUrl(url)) return false
    await shell.openExternal(url)
    return true
  })
  ipcMain.handle('dashboard:promote-task', (_event, input: PromoteTaskInput) => {
    if (!mainWindow || mainWindow.isDestroyed()) return false
    if (!mainWindow.isVisible()) showWindow()
    mainWindow.webContents.send('dashboard:promote-task', input)
    return true
  })
  ipcMain.on('dashboard:minimize', () => mainWindow?.minimize())
  ipcMain.on('dashboard:hide', () => hideAllDockedWindows())
  ipcMain.on('dashboard:quit', () => {
    isQuitting = true
    app.quit()
  })
}

app.on('render-process-gone', (_event, webContents, details) => {
  logRuntimeIssue('render-process-gone', `${details.reason} (exit=${details.exitCode})`)
  if (details.reason !== 'clean-exit' && !isQuitting && !webContents.isDestroyed()) {
    webContents.reload()
  }
})

app.on('child-process-gone', (_event, details) => {
  logRuntimeIssue('child-process-gone', `${details.type} ${details.reason} (exit=${details.exitCode})`)
})

app.whenReady().then(async () => {
  if (process.platform === 'win32') app.setAppUserModelId('com.calebuki.dashboard')
  const bootPrefs = await storedBootPreferences()
  nativeTheme.themeSource = bootPrefs.theme
  currentAlwaysOnTop = bootPrefs.alwaysOnTop
  currentOpacity = bootPrefs.opacity
  lastAppliedBg = windowBackground()
  const brainCfg = await readBrainConfigFull(app.getPath('userData'))
  companionDocked = brainCfg.companionDocked
  const marketsCfg = await readMarketsConfigFull(app.getPath('userData'))
  marketsDocked = marketsCfg.windowDocked
  dockOrder = await loadDockOrder({
    companionSide: brainCfg.companionSide,
    marketsSide: marketsCfg.windowSide
  })
  syncSidesFromOrder()
  registerNoteImageProtocol()
  registerIpc()
  createWindow()
  createTray()
  await refreshVaultWatcher()
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          label: 'Dashboard',
          submenu: [
            { role: 'about' },
            { type: 'separator' },
            {
              label: 'Hide Dashboard',
              accelerator: 'Command+H',
              click: () => mainWindow?.hide()
            },
            { type: 'separator' },
            { role: 'quit' }
          ]
        },
        { role: 'editMenu' },
        { role: 'windowMenu' }
      ])
    )
  }
  syncManager = new DashboardSyncManager({
    userDataPath: app.getPath('userData'),
    onStatus: (status) => mainWindow?.webContents.send('dashboard:sync-status', status),
    onRemoteState: async (state) => {
      await writeState(state)
      mainWindow?.webContents.send('dashboard:remote-state', state)
    }
  })
  void syncManager.initialize()
  globalShortcut.register('CommandOrControl+Shift+Space', toggleWindow)

  app.on('activate', () => {
    if (!mainWindow) createWindow()
    else showWindow()
  })
})

app.on('before-quit', () => {
  isQuitting = true
  windowAnimator.cancelAll()
  if (blurReassertTimer) {
    clearTimeout(blurReassertTimer)
    blurReassertTimer = null
  }
  if (dragEndTimer) {
    clearTimeout(dragEndTimer)
    dragEndTimer = null
  }
  stopVaultWatcher?.()
  stopVaultWatcher = null
})

app.on('will-quit', () => {
  windowAnimator.cancelAll()
  if (blurReassertTimer) {
    clearTimeout(blurReassertTimer)
    blurReassertTimer = null
  }
  if (dragEndTimer) {
    clearTimeout(dragEndTimer)
    dragEndTimer = null
  }
  stopVaultWatcher?.()
  stopVaultWatcher = null
  globalShortcut.unregisterAll()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    // Keep the tray process running; the explicit Quit action exits the app.
  }
})
