import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  protocol,
  Tray
} from 'electron'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  BrainCaptureInput,
  BrainConfig,
  DashboardState,
  NotificationPayload,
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
  setBrainConfig,
  syncWeeklyTasksToBrain
} from './brain'
import { noteImageType, readNoteImage, saveNoteImage } from './note-images'
import { DashboardSyncManager } from './sync'
import trayIcon from '../../build/tray.png?asset'
import trayIcon2x from '../../build/tray@2x.png?asset'
import trayTemplateIcon from '../../build/trayTemplate.png?asset'
import trayTemplateIcon2x from '../../build/trayTemplate@2x.png?asset'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuitting = false
let syncManager: DashboardSyncManager | null = null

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

function showWindow(): void {
  if (!mainWindow) return
  mainWindow.show()
  mainWindow.focus()
}

function toggleWindow(): void {
  if (!mainWindow) return
  if (mainWindow.isVisible() && mainWindow.isFocused()) mainWindow.hide()
  else showWindow()
}

function createTray(): void {
  tray = new Tray(buildTrayImage())
  tray.setToolTip(
    process.platform === 'darwin' ? 'Dashboard — ⌘⇧Space' : 'Dashboard — Ctrl+Shift+Space'
  )
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Dashboard', click: showWindow },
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

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault()
      mainWindow?.hide()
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
    mainWindow?.setAlwaysOnTop(Boolean(enabled), 'floating')
    return mainWindow?.isAlwaysOnTop() ?? false
  })
  ipcMain.handle('dashboard:set-opacity', (_event, opacity: number) => {
    const safeOpacity = Math.min(1, Math.max(0.4, Number(opacity) || 0.94))
    mainWindow?.setOpacity(safeOpacity)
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
    mainWindow?.setBackgroundColor(windowBackground())
    return nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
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
    return setBrainConfig(app.getPath('userData'), { vaultPath: result.filePaths[0] })
  })
  ipcMain.handle('dashboard:brain-set-config', (_event, patch: Partial<BrainConfig>) =>
    setBrainConfig(app.getPath('userData'), patch)
  )
  ipcMain.handle('dashboard:brain-capture', (_event, input: BrainCaptureInput) =>
    captureToBrain(app.getPath('userData'), input)
  )
  ipcMain.handle('dashboard:brain-create-project', (_event, name: string) =>
    createBrainProject(app.getPath('userData'), name)
  )
  ipcMain.handle('dashboard:brain-sync-weekly', (_event, tasks: Task[], referenceDate?: string) =>
    syncWeeklyTasksToBrain(app.getPath('userData'), tasks, referenceDate)
  )
  ipcMain.handle('dashboard:brain-open-note', (_event, relativePath: string) =>
    openBrainNote(app.getPath('userData'), relativePath)
  )
  ipcMain.on('dashboard:minimize', () => mainWindow?.minimize())
  ipcMain.on('dashboard:hide', () => mainWindow?.hide())
  ipcMain.on('dashboard:quit', () => {
    isQuitting = true
    app.quit()
  })
}

app.whenReady().then(async () => {
  if (process.platform === 'win32') app.setAppUserModelId('com.calebuki.dashboard')
  nativeTheme.themeSource = await storedTheme()
  registerNoteImageProtocol()
  registerIpc()
  createWindow()
  createTray()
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
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    // Keep the tray process running; the explicit Quit action exits the app.
  }
})
