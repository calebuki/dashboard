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
  Tray
} from 'electron'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  BrainCaptureInput,
  BrainConfig,
  CompanionSide,
  CompanionWindowState,
  DashboardState,
  NotificationPayload,
  PromoteTaskInput,
  Task,
  ThemePreference
} from '../../src/types'
import { noteImageFileFromUrl, noteImageScheme } from '../../src/lib/notes'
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
import { noteImageType, readNoteImage, saveNoteImage } from './note-images'
import { DashboardSyncManager } from './sync'
import trayIcon from '../../build/tray.png?asset'
import trayIcon2x from '../../build/tray@2x.png?asset'
import trayTemplateIcon from '../../build/trayTemplate.png?asset'
import trayTemplateIcon2x from '../../build/trayTemplate@2x.png?asset'

let mainWindow: BrowserWindow | null = null
let companionWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuitting = false
let syncManager: DashboardSyncManager | null = null
let companionOpen = false
let companionDocked = true
let companionSide: CompanionSide = 'right'
let suppressCompanionMoveUntil = 0
let expectedCompanionOrigin: { x: number; y: number } | null = null
let currentOpacity = 0.94
let currentAlwaysOnTop = true
let stopVaultWatcher: (() => void) | null = null
let watchedVaultPath = ''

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

async function writeState(state: DashboardState): Promise<boolean> {
  try {
    const filePath = statePath()
    const temporaryPath = `${filePath}.tmp`
    await mkdir(app.getPath('userData'), { recursive: true })
    await writeFile(temporaryPath, JSON.stringify(state, null, 2), 'utf8')
    await rename(temporaryPath, filePath)
    return true
  } catch (error) {
    console.error('Could not save dashboard state', error)
    return false
  }
}

const windowBackground = () => (nativeTheme.shouldUseDarkColors ? '#121319' : '#f4f4f0')

async function storedTheme(): Promise<ThemePreference> {
  try {
    const content = JSON.parse(await readFile(statePath(), 'utf8')) as Partial<DashboardState>
    const theme = content.settings?.theme
    return theme === 'light' || theme === 'dark' ? theme : 'system'
  } catch {
    return 'system'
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

function companionState(): CompanionWindowState {
  return { open: companionOpen, docked: companionDocked, side: companionSide }
}

function broadcastCompanionState(): void {
  const next = companionState()
  mainWindow?.webContents.send('dashboard:companion-state', next)
  companionWindow?.webContents.send('dashboard:companion-state', next)
}

function notifyBriefingUpdated(): void {
  companionWindow?.webContents.send('dashboard:briefing-updated')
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

function syncCompanionBounds(): void {
  if (!mainWindow || !companionWindow || mainWindow.isDestroyed() || companionWindow.isDestroyed()) return
  const mainBounds = mainWindow.getBounds()
  const workArea = screen.getDisplayMatching(mainBounds).workArea
  const compBounds = companionWindow.getBounds()
  const compWidth = Math.max(320, compBounds.width || 380)
  const gap = 10

  const rightX = mainBounds.x + mainBounds.width + gap
  const leftX = mainBounds.x - gap - compWidth
  const fitsRight = rightX + compWidth <= workArea.x + workArea.width
  const fitsLeft = leftX >= workArea.x

  let targetX: number
  if (companionSide === 'right') {
    targetX = fitsRight ? rightX : fitsLeft ? leftX : rightX
  } else {
    targetX = fitsLeft ? leftX : fitsRight ? rightX : leftX
  }

  const maxX = Math.max(workArea.x, workArea.x + workArea.width - compWidth)
  const x = Math.round(Math.min(maxX, Math.max(workArea.x, targetX)))
  const height = Math.round(Math.min(Math.max(480, mainBounds.height), workArea.height))
  const maxY = Math.max(workArea.y, workArea.y + workArea.height - height)
  const y = Math.round(Math.min(maxY, Math.max(workArea.y, mainBounds.y)))

  expectedCompanionOrigin = { x, y }
  suppressCompanionMoveUntil = Date.now() + 260
  companionWindow.setBounds({ x, y, width: Math.round(compWidth), height })
}

function createCompanionWindow(): BrowserWindow {
  if (companionWindow && !companionWindow.isDestroyed()) return companionWindow
  const isMac = process.platform === 'darwin'
  companionWindow = new BrowserWindow({
    width: 380,
    height: mainWindow?.getBounds().height ?? 840,
    minWidth: 320,
    minHeight: 480,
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

  companionWindow.setAlwaysOnTop(currentAlwaysOnTop, 'floating')
  companionWindow.setOpacity(currentOpacity)
  companionWindow.webContents.on('will-navigate', (event) => event.preventDefault())
  companionWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

  companionWindow.on('move', () => {
    if (!companionWindow || companionWindow.isDestroyed()) return
    if (!companionDocked || Date.now() <= suppressCompanionMoveUntil || !expectedCompanionOrigin) return
    const bounds = companionWindow.getBounds()
    const distance = Math.hypot(bounds.x - expectedCompanionOrigin.x, bounds.y - expectedCompanionOrigin.y)
    if (distance > 24) {
      companionDocked = false
      void setBrainConfig(app.getPath('userData'), { companionDocked: false })
      broadcastCompanionState()
    }
  })

  companionWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault()
      companionWindow?.hide()
      companionOpen = false
      broadcastCompanionState()
    }
  })

  if (isDevelopment && process.env.ELECTRON_RENDERER_URL) {
    const base = process.env.ELECTRON_RENDERER_URL
    const sep = base.includes('?') ? '&' : '?'
    void companionWindow.loadURL(`${base}${sep}window=companion`)
  } else {
    void companionWindow.loadFile(join(__dirname, '../renderer/index.html'), {
      query: { window: 'companion' }
    })
  }

  return companionWindow
}

function setCompanionVisible(open: boolean, focusWindow = false): CompanionWindowState {
  companionOpen = open
  if (open) {
    const win = createCompanionWindow()
    if (companionDocked) syncCompanionBounds()
    if (win.webContents.isLoading()) {
      win.once('ready-to-show', () => {
        if (!companionOpen) return
        if (companionDocked) syncCompanionBounds()
        if (focusWindow) win.show()
        else win.showInactive()
      })
    } else {
      if (focusWindow) win.show()
      else win.showInactive()
    }
  } else {
    companionWindow?.hide()
  }
  broadcastCompanionState()
  return companionState()
}

function showWindow(): void {
  if (!mainWindow) return
  mainWindow.show()
  mainWindow.focus()
  if (companionOpen && companionDocked) {
    setCompanionVisible(true, false)
  }
}

function toggleWindow(): void {
  if (!mainWindow) return
  if (mainWindow.isVisible() && mainWindow.isFocused()) {
    mainWindow.hide()
    if (companionDocked) companionWindow?.hide()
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
    width: 480,
    height: 840,
    minWidth: 410,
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
    alwaysOnTop: true,
    autoHideMenuBar: true,
    resizable: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  mainWindow.setAlwaysOnTop(true, 'floating')
  mainWindow.setOpacity(0.94)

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
    if (companionDocked && companionWindow && !companionWindow.isDestroyed() && companionWindow.isVisible()) {
      syncCompanionBounds()
    }
  })

  mainWindow.on('resize', () => {
    if (companionDocked && companionWindow && !companionWindow.isDestroyed() && companionWindow.isVisible()) {
      syncCompanionBounds()
    }
  })

  mainWindow.on('hide', () => {
    if (companionDocked) companionWindow?.hide()
  })

  mainWindow.on('minimize', () => {
    if (companionDocked) companionWindow?.hide()
  })

  mainWindow.on('show', () => {
    if (companionOpen && companionDocked) {
      syncCompanionBounds()
      companionWindow?.showInactive()
    }
  })

  mainWindow.on('restore', () => {
    if (companionOpen && companionDocked) {
      syncCompanionBounds()
      companionWindow?.showInactive()
    }
  })

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault()
      mainWindow?.hide()
      if (companionDocked) companionWindow?.hide()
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
    mainWindow?.setAlwaysOnTop(currentAlwaysOnTop, 'floating')
    if (companionWindow && !companionWindow.isDestroyed()) {
      companionWindow.setAlwaysOnTop(currentAlwaysOnTop, 'floating')
    }
    return mainWindow?.isAlwaysOnTop() ?? currentAlwaysOnTop
  })
  ipcMain.handle('dashboard:set-opacity', (_event, opacity: number) => {
    const safeOpacity = Math.min(1, Math.max(0.4, Number(opacity) || 0.94))
    currentOpacity = safeOpacity
    mainWindow?.setOpacity(safeOpacity)
    if (companionWindow && !companionWindow.isDestroyed()) {
      companionWindow.setOpacity(safeOpacity)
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
    mainWindow?.setBackgroundColor(bg)
    if (companionWindow && !companionWindow.isDestroyed()) {
      companionWindow.setBackgroundColor(bg)
    }
    const resolved = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
    companionWindow?.webContents.send('dashboard:theme-changed', resolved)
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
  ipcMain.handle('dashboard:companion-state', () => companionState())
  ipcMain.handle('dashboard:companion-toggle', (_event, open?: boolean) => {
    const nextOpen = typeof open === 'boolean' ? open : !companionOpen
    return setCompanionVisible(nextOpen, nextOpen)
  })
  ipcMain.handle('dashboard:companion-dock', async (_event, docked: boolean) => {
    companionDocked = Boolean(docked)
    await setBrainConfig(app.getPath('userData'), { companionDocked })
    if (companionDocked && companionOpen) syncCompanionBounds()
    broadcastCompanionState()
    return companionState()
  })
  ipcMain.handle('dashboard:companion-side', async (_event, side: CompanionSide) => {
    companionSide = side === 'left' ? 'left' : 'right'
    await setBrainConfig(app.getPath('userData'), { companionSide })
    if (companionDocked && companionOpen) syncCompanionBounds()
    broadcastCompanionState()
    return companionState()
  })
  ipcMain.handle('dashboard:promote-task', (_event, input: PromoteTaskInput) => {
    if (!mainWindow || mainWindow.isDestroyed()) return false
    if (!mainWindow.isVisible()) showWindow()
    mainWindow.webContents.send('dashboard:promote-task', input)
    return true
  })
  ipcMain.on('dashboard:minimize', () => mainWindow?.minimize())
  ipcMain.on('dashboard:hide', () => {
    mainWindow?.hide()
    if (companionDocked) companionWindow?.hide()
  })
  ipcMain.on('dashboard:quit', () => {
    isQuitting = true
    app.quit()
  })
}

app.whenReady().then(async () => {
  if (process.platform === 'win32') app.setAppUserModelId('com.calebuki.dashboard')
  nativeTheme.themeSource = await storedTheme()
  const brainCfg = await readBrainConfigFull(app.getPath('userData'))
  companionSide = brainCfg.companionSide
  companionDocked = brainCfg.companionDocked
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
  stopVaultWatcher?.()
  stopVaultWatcher = null
})

app.on('will-quit', () => {
  stopVaultWatcher?.()
  stopVaultWatcher = null
  globalShortcut.unregisterAll()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    // Keep the tray process running; the explicit Quit action exits the app.
  }
})
