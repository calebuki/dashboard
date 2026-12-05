import { contextBridge, ipcRenderer } from 'electron'
import type {
  BrainCaptureInput,
  BrainConfig,
  ChartRange,
  CompanionSide,
  CompanionWindowState,
  DashboardBridge,
  DashboardState,
  MarketsConfigPatch,
  NotificationPayload,
  PromoteTaskInput,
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
  getBrainBriefing: () =>
    ipcRenderer.invoke('dashboard:brain-briefing') as ReturnType<DashboardBridge['getBrainBriefing']>,
  refreshBrainBriefing: () =>
    ipcRenderer.invoke('dashboard:brain-refresh-briefing') as ReturnType<
      DashboardBridge['refreshBrainBriefing']
    >,
  copyBrainBriefingPrompt: () =>
    ipcRenderer.invoke('dashboard:brain-copy-prompt') as ReturnType<
      DashboardBridge['copyBrainBriefingPrompt']
    >,
  updateBrainIdeaStatus: (relativePath, status) =>
    ipcRenderer.invoke('dashboard:brain-idea-status', relativePath, status) as ReturnType<
      DashboardBridge['updateBrainIdeaStatus']
    >,
  getCompanionState: () =>
    ipcRenderer.invoke('dashboard:companion-state') as ReturnType<DashboardBridge['getCompanionState']>,
  toggleCompanion: (open) =>
    ipcRenderer.invoke('dashboard:companion-toggle', open) as ReturnType<
      DashboardBridge['toggleCompanion']
    >,
  setCompanionDocked: (docked) =>
    ipcRenderer.invoke('dashboard:companion-dock', docked) as ReturnType<
      DashboardBridge['setCompanionDocked']
    >,
  setCompanionSide: (side: CompanionSide) =>
    ipcRenderer.invoke('dashboard:companion-side', side) as ReturnType<
      DashboardBridge['setCompanionSide']
    >,
  onCompanionState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: CompanionWindowState) => listener(state)
    ipcRenderer.on('dashboard:companion-state', handler)
    return () => ipcRenderer.removeListener('dashboard:companion-state', handler)
  },
  onBriefingUpdated: (listener) => {
    const handler = () => listener()
    ipcRenderer.on('dashboard:briefing-updated', handler)
    return () => ipcRenderer.removeListener('dashboard:briefing-updated', handler)
  },
  onThemeChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, theme: 'light' | 'dark') => listener(theme)
    ipcRenderer.on('dashboard:theme-changed', handler)
    return () => ipcRenderer.removeListener('dashboard:theme-changed', handler)
  },
  promoteBrainItemToTask: (input: PromoteTaskInput) =>
    ipcRenderer.invoke('dashboard:promote-task', input) as Promise<boolean>,
  onPromoteTask: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, input: PromoteTaskInput) => listener(input)
    ipcRenderer.on('dashboard:promote-task', handler)
    return () => ipcRenderer.removeListener('dashboard:promote-task', handler)
  },
  getMarketsWindowState: () =>
    ipcRenderer.invoke('dashboard:markets-window-state') as ReturnType<
      DashboardBridge['getMarketsWindowState']
    >,
  toggleMarkets: (open) =>
    ipcRenderer.invoke('dashboard:markets-window-toggle', open) as ReturnType<
      DashboardBridge['toggleMarkets']
    >,
  setMarketsDocked: (docked) =>
    ipcRenderer.invoke('dashboard:markets-window-dock', docked) as ReturnType<
      DashboardBridge['setMarketsDocked']
    >,
  setMarketsSide: (side) =>
    ipcRenderer.invoke('dashboard:markets-window-side', side) as ReturnType<
      DashboardBridge['setMarketsSide']
    >,
  onMarketsWindowState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: CompanionWindowState) => listener(state)
    ipcRenderer.on('dashboard:markets-window-state', handler)
    return () => ipcRenderer.removeListener('dashboard:markets-window-state', handler)
  },
  onMarketsUpdated: (listener) => {
    const handler = () => listener()
    ipcRenderer.on('dashboard:markets-updated', handler)
    return () => ipcRenderer.removeListener('dashboard:markets-updated', handler)
  },
  setFocusTimerActive: (active) =>
    ipcRenderer.invoke('dashboard:markets-focus-mode', active) as Promise<void>,
  getMarketsStatus: () =>
    ipcRenderer.invoke('dashboard:markets-status') as ReturnType<DashboardBridge['getMarketsStatus']>,
  setMarketsConfig: (patch: MarketsConfigPatch) =>
    ipcRenderer.invoke('dashboard:markets-set-config', patch) as ReturnType<
      DashboardBridge['setMarketsConfig']
    >,
  refreshMarketsData: (forcePortfolio) =>
    ipcRenderer.invoke('dashboard:markets-refresh', forcePortfolio) as ReturnType<
      DashboardBridge['refreshMarketsData']
    >,
  searchStocks: (query: string) =>
    ipcRenderer.invoke('dashboard:markets-search', query) as ReturnType<
      DashboardBridge['searchStocks']
    >,
  getStockChart: (symbol: string, range: ChartRange) =>
    ipcRenderer.invoke('dashboard:markets-chart', symbol, range) as ReturnType<
      DashboardBridge['getStockChart']
    >,
  connectRobinhoodSnapTrade: () =>
    ipcRenderer.invoke('dashboard:markets-snaptrade-connect') as ReturnType<
      DashboardBridge['connectRobinhoodSnapTrade']
    >,
  disconnectRobinhoodSnapTrade: () =>
    ipcRenderer.invoke('dashboard:markets-snaptrade-disconnect') as ReturnType<
      DashboardBridge['disconnectRobinhoodSnapTrade']
    >,
  openMarketExternal: (url: string) =>
    ipcRenderer.invoke('dashboard:markets-open-external', url) as Promise<boolean>,
  minimize: () => ipcRenderer.send('dashboard:minimize'),
  hide: () => ipcRenderer.send('dashboard:hide'),
  quit: () => ipcRenderer.send('dashboard:quit')
}

contextBridge.exposeInMainWorld('dashboard', bridge)
