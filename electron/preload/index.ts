import { contextBridge, ipcRenderer } from 'electron'
import type {
  BrainCaptureInput,
  BrainConfig,
  DashboardBridge,
  DashboardState,
  NotificationPayload,
  Task
} from '../../src/types'

const bridge: DashboardBridge = {
  platform: process.platform as DashboardBridge['platform'],
  loadState: () => ipcRenderer.invoke('dashboard:load-state') as Promise<DashboardState | null>,
  saveState: (state) => ipcRenderer.invoke('dashboard:save-state', state) as Promise<boolean>,
  setAlwaysOnTop: (enabled) =>
    ipcRenderer.invoke('dashboard:set-always-on-top', enabled) as Promise<boolean>,
  setOpacity: (opacity) => ipcRenderer.invoke('dashboard:set-opacity', opacity) as Promise<number>,
  setLaunchAtLogin: (enabled) =>
    ipcRenderer.invoke('dashboard:set-launch-at-login', enabled) as Promise<boolean>,
  setTheme: (theme) =>
    ipcRenderer.invoke('dashboard:set-theme', theme) as ReturnType<DashboardBridge['setTheme']>,
  notify: (payload: NotificationPayload) =>
    ipcRenderer.invoke('dashboard:notify', payload) as Promise<boolean>,
  saveNoteImage: (data, type) =>
    ipcRenderer.invoke('dashboard:save-note-image', data, type) as Promise<string>,
  getSyncStatus: () =>
    ipcRenderer.invoke('dashboard:get-sync-status') as ReturnType<DashboardBridge['getSyncStatus']>,
  requestSyncCode: (email) =>
    ipcRenderer.invoke('dashboard:request-sync-code', email) as ReturnType<
      DashboardBridge['requestSyncCode']
    >,
  verifySyncCode: (email, code) =>
    ipcRenderer.invoke('dashboard:verify-sync-code', email, code) as ReturnType<
      DashboardBridge['verifySyncCode']
    >,
  signOutSync: () =>
    ipcRenderer.invoke('dashboard:sign-out-sync') as ReturnType<DashboardBridge['signOutSync']>,
  syncNow: () => ipcRenderer.invoke('dashboard:sync-now') as ReturnType<DashboardBridge['syncNow']>,
  onSyncStatus: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, status: Parameters<typeof listener>[0]) =>
      listener(status)
    ipcRenderer.on('dashboard:sync-status', handler)
    return () => ipcRenderer.removeListener('dashboard:sync-status', handler)
  },
  onRemoteState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: DashboardState) => listener(state)
    ipcRenderer.on('dashboard:remote-state', handler)
    return () => ipcRenderer.removeListener('dashboard:remote-state', handler)
  },
  getBrainStatus: () =>
    ipcRenderer.invoke('dashboard:brain-status') as ReturnType<DashboardBridge['getBrainStatus']>,
  pickBrainVault: () =>
    ipcRenderer.invoke('dashboard:brain-pick-vault') as ReturnType<DashboardBridge['pickBrainVault']>,
  setBrainConfig: (patch: Partial<BrainConfig>) =>
    ipcRenderer.invoke('dashboard:brain-set-config', patch) as ReturnType<
      DashboardBridge['setBrainConfig']
    >,
  captureToBrain: (input: BrainCaptureInput) =>
    ipcRenderer.invoke('dashboard:brain-capture', input) as ReturnType<
      DashboardBridge['captureToBrain']
    >,
  createBrainProject: (name: string) =>
    ipcRenderer.invoke('dashboard:brain-create-project', name) as ReturnType<
      DashboardBridge['createBrainProject']
    >,
  syncWeeklyTasksToBrain: (tasks: Task[], referenceDate?: string) =>
    ipcRenderer.invoke('dashboard:brain-sync-weekly', tasks, referenceDate) as ReturnType<
      DashboardBridge['syncWeeklyTasksToBrain']
    >,
  openBrainNote: (relativePath: string) =>
    ipcRenderer.invoke('dashboard:brain-open-note', relativePath) as Promise<boolean>,
  minimize: () => ipcRenderer.send('dashboard:minimize'),
  hide: () => ipcRenderer.send('dashboard:hide'),
  quit: () => ipcRenderer.send('dashboard:quit')
}

contextBridge.exposeInMainWorld('dashboard', bridge)
