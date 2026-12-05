export type Category = 'personal' | 'work' | 'school'

export type RecurrenceKind = 'daily' | 'weekdays' | 'weekly'

export interface Recurrence {
  kind: RecurrenceKind
  days?: number[]
}

export interface Task {
  id: string
  title: string
  notes: string
  category: Category
  dueDate: string
  dueTime?: string
  estimateMinutes: number
  recurrence: Recurrence | null
  priority: 1 | 2 | 3
  goalId?: string
  /** Minutes before `dueTime` to send a reminder. `null`/missing means no timed reminder. */
  remindBefore?: number | null
  completed: boolean
  completedAt?: string
  completedDates: string[]
  rollover: boolean
  rolledOverFrom?: string
  rolloverCount: number
  createdAt: string
  updatedAt: string
}

export type GoalColor = 'lime' | 'sky' | 'violet' | 'coral' | 'amber' | 'mint'

/**
 * A goal is a simple weekly rhythm: "do this N times a week". Progress comes from
 * manual check-ins plus completions of any task linked to the goal.
 */
export interface Goal {
  id: string
  title: string
  emoji: string
  color: GoalColor
  weeklyTarget: number
  checkins: string[]
  createdAt: string
  updatedAt: string
}

export interface GoalDraft {
  title: string
  emoji: string
  color: GoalColor
  weeklyTarget: number
}

/**
 * A rich-text note. `html` is sanitized markup (see `sanitizeNoteHtml`); pasted images live
 * outside the note as `note-image://` files so the synced payload stays small.
 */
export interface Note {
  id: string
  title: string
  html: string
  pinned: boolean
  createdAt: string
  updatedAt: string
}

/**
 * One row of the end-of-day log. Habits are yes/no, scores are 1–10 (higher is always better),
 * numbers are free counts. Sleep, caffeine and gym are built-in sections with their own shape.
 */
export type LogFieldKind = 'habit' | 'score' | 'number' | 'sleep' | 'caffeine' | 'gym'

export interface LogField {
  id: string
  kind: LogFieldKind
  label: string
  emoji: string
  /** Habit and gym only: doing it also counts as a check-in for this goal. */
  goalId?: string
  /** Number only, e.g. "glasses". */
  unit?: string
}

export interface LogConfig {
  fields: LogField[]
  /** "HH:MM" for a nightly nudge to fill in the log, or null for none. */
  reminderTime: string | null
  updatedAt: string
}

export type GymKind = 'lift' | 'cardio' | 'sport' | 'mobility'

export interface SleepEntry {
  /** Bedtime the night before this day, "HH:MM". */
  bedtime?: string
  /** Wake time on this day, "HH:MM". */
  wake?: string
  /** 1–5 */
  quality?: number
}

export interface CaffeineEntry {
  mg: number
  /** Time of the last caffeine, "HH:MM". */
  lastAt?: string
}

export interface GymEntry {
  rest?: boolean
  kinds: GymKind[]
  time?: string
  minutes?: number
}

/** One day's log; `id` is the day's date key. */
export interface DailyLog {
  id: string
  checks: Record<string, boolean>
  scores: Record<string, number>
  numbers: Record<string, number>
  sleep?: SleepEntry
  caffeine?: CaffeineEntry
  gym?: GymEntry
  note: string
  createdAt: string
  updatedAt: string
}

export type ThemePreference = 'system' | 'light' | 'dark'

export interface DashboardSettings {
  alwaysOnTop: boolean
  opacity: number
  overlayOpacity: number
  overlayMode: boolean
  launchAtLogin: boolean
  notifications: boolean
  theme: ThemePreference
}

export interface ActiveTimer {
  taskId: string
  durationSeconds: number
  endsAt: number
  pausedRemainingSeconds?: number
}

export interface DashboardState {
  version: 3
  tasks: Task[]
  goals: Goal[]
  notes: Note[]
  logs: DailyLog[]
  logConfig: LogConfig
  settings: DashboardSettings
  activeTimer: ActiveTimer | null
  sentTaskReminders: string[]
}

export interface TaskDraft {
  title: string
  notes: string
  category: Category
  dueDate: string
  dueTime: string
  estimateMinutes: number
  recurrence: RecurrenceKind | 'none'
  priority: 1 | 2 | 3
  goalId?: string
  remindBefore: number | null
}

export interface NotificationPayload {
  title: string
  body: string
}

export type SyncPhase =
  'unavailable' | 'signed-out' | 'code-sent' | 'syncing' | 'synced' | 'offline' | 'error'

export interface SyncStatus {
  configured: boolean
  signedIn: boolean
  phase: SyncPhase
  email?: string
  message?: string
  lastSyncedAt?: string
}

export type BrainSection = 'auto' | 'idea' | 'design' | 'inspiration' | 'project' | 'inbox'

export type BrainTargetSection = Exclude<BrainSection, 'auto'>

export type BrainAiProvider = 'gemini' | 'openai' | 'anthropic' | 'cli'

export type CompanionSide = 'left' | 'right'

export type BrainIdeaProvenance = 'agent' | 'user'

export type BrainIdeaStatus =
  | 'seed'
  | 'proposed'
  | 'shortlisted'
  | 'active'
  | 'in-progress'
  | 'done'
  | 'archived'

export interface BrainConfig {
  vaultPath: string
  syncWeeklyTasks: boolean
  aiProvider?: BrainAiProvider
  aiModel?: string
  aiApiKey?: string
  aiCliCommand?: string
  companionSide?: CompanionSide
  companionDocked?: boolean
}

export interface BrainCaptureRecord {
  title: string
  section: BrainTargetSection
  relativePath: string
  project?: string
  tags: string[]
  createdAt: string
}

export interface BrainVaultStatus {
  configured: boolean
  exists: boolean
  vaultPath: string
  syncWeeklyTasks: boolean
  projects: string[]
  recentCaptures: BrainCaptureRecord[]
  weeklyLogFile: string
  aiProvider: BrainAiProvider
  aiModel: string
  hasApiKey: boolean
  aiCliCommand: string
}

export interface BrainFocusItem {
  title: string
  project?: string
  reason?: string
  relativePath?: string
  source: 'ai' | 'vault'
}

export interface BrainCompletedItem {
  title: string
  project?: string
  date?: string
  source: 'ai' | 'weekly' | 'handoff'
}

export interface BrainIdeaItem {
  title: string
  relativePath: string
  provenance: BrainIdeaProvenance
  status: string
  projects: string[]
  summary: string
  inspiredBy?: string
  url?: string
  created: string
  updated: string
  aiRecommended?: boolean
  aiReason?: string
}

export interface BrainStaleProject {
  name: string
  updated: string
  daysStale: number
  relativePath: string
}

export interface BrainVaultAttention {
  inboxCount: number
  inspirationCount: number
  staleProjects: BrainStaleProject[]
}

export interface BrainBriefingData {
  vaultExists: boolean
  vaultPath: string
  hasAiBriefing: boolean
  generatedAt?: string
  generatedBy?: string
  summary: string
  focusNext: BrainFocusItem[]
  recentlyCompleted: BrainCompletedItem[]
  weeklyTaskCount: number
  weeklyLogPath: string
  ideas: BrainIdeaItem[]
  projects: string[]
  attention: BrainVaultAttention
}

export interface BrainRefreshResult {
  ok: boolean
  briefing?: BrainBriefingData
  error?: string
  providerLabel?: string
}

export interface BrainIdeaUpdateResult {
  ok: boolean
  briefing?: BrainBriefingData
  error?: string
}

export interface CompanionWindowState {
  open: boolean
  docked: boolean
  side: CompanionSide
  canSwapWithPeer?: boolean
}

export type ChartRange = '1D' | '1W' | '1M' | '3M' | '1Y' | 'ALL'

export type MarketSessionState = 'pre' | 'regular' | 'post' | 'closed'

export type MarketsRefreshInterval = 0 | 30 | 60 | 300

export interface WatchlistItem {
  symbol: string
  name?: string
  targetPrice?: number
  targetDirection?: 'above' | 'below'
  note?: string
  addedAt: string
}

export interface StockQuote {
  symbol: string
  name: string
  price: number
  previousClose: number
  change: number
  changePercent: number
  extendedPrice?: number
  extendedChange?: number
  extendedChangePercent?: number
  session: MarketSessionState
  currency: string
  exchange?: string
  dayHigh?: number
  dayLow?: number
  fiftyTwoWeekHigh?: number
  fiftyTwoWeekLow?: number
  volume?: number
  sparkline: number[]
  updatedAt: string
}

export interface ChartPoint {
  time: number
  close: number
  open?: number
  high?: number
  low?: number
  volume?: number
}

export interface StockChartData {
  symbol: string
  range: ChartRange
  previousClose: number
  currency: string
  points: ChartPoint[]
  updatedAt: string
}

export interface StockSearchResult {
  symbol: string
  name: string
  exchange: string
  type: string
}

export interface PortfolioPosition {
  symbol: string
  name: string
  quantity: number
  averageCost: number
  price: number
  marketValue: number
  totalReturn: number
  totalReturnPercent: number
  dayChange?: number
  dayChangePercent?: number
  currency: string
  source: 'robinhood' | 'manual'
}

export interface PortfolioSnapshot {
  source: 'robinhood' | 'manual' | 'none'
  accountName?: string
  totalValue: number
  cashAtHand: number
  moneyInvested: number
  buyingPower: number
  dayChange: number
  dayChangePercent: number
  totalReturn: number
  totalReturnPercent: number
  positions: PortfolioPosition[]
  updatedAt: string
  error?: string
}

export interface ManualPositionInput {
  symbol: string
  name?: string
  quantity: number
  averageCost: number
}

export interface ManualPortfolioData {
  cashAtHand: number
  positions: ManualPositionInput[]
}

export interface MarketsConfigPatch {
  windowSide?: CompanionSide
  windowDocked?: boolean
  stealthMode?: boolean
  refreshSeconds?: MarketsRefreshInterval
  hideDuringFocus?: boolean
  showBenchmarks?: boolean
  watchlist?: WatchlistItem[]
  snapTradeClientId?: string
  snapTradeConsumerKey?: string
  manualPortfolio?: ManualPortfolioData | null
}

export interface MarketsStatus {
  configuredSnapTrade: boolean
  connectedRobinhood: boolean
  hasSnapTradeUser: boolean
  snapTradeClientId: string
  stealthMode: boolean
  refreshSeconds: MarketsRefreshInterval
  hideDuringFocus: boolean
  showBenchmarks: boolean
  benchmarks: string[]
  watchlist: WatchlistItem[]
  manualPortfolio: ManualPortfolioData | null
  cachedPortfolio: PortfolioSnapshot | null
  windowSide: CompanionSide
  windowDocked: boolean
}

export interface MarketsPriceAlert {
  symbol: string
  targetPrice: number
  direction: 'above' | 'below'
  price: number
}

export interface MarketsSnapshotResult {
  quotes: Record<string, StockQuote>
  portfolio: PortfolioSnapshot
  alertsFired: MarketsPriceAlert[]
  updatedAt: string
}

export interface SnapTradeConnectResult {
  ok: boolean
  connectedDirectly?: boolean
  redirectUrl?: string
  error?: string
}

export interface PromoteTaskInput {
  title: string
  notes?: string
  category?: Category
  project?: string
  relativePath?: string
}

export interface BrainCaptureInput {
  text: string
  url?: string
  section?: BrainSection
  project?: string
  why?: string
  tags?: string[]
}

export interface BrainCaptureResult {
  ok: boolean
  record?: BrainCaptureRecord
  error?: string
}

export interface BrainWeeklySyncResult {
  ok: boolean
  relativePath?: string
  count: number
  error?: string
}

export interface BrainCreateProjectResult {
  ok: boolean
  project?: string
  created?: boolean
  status?: BrainVaultStatus
  error?: string
}

export interface DashboardBridge {
  platform: 'darwin' | 'win32' | 'linux'
  loadState: () => Promise<DashboardState | null>
  saveState: (state: DashboardState) => Promise<boolean>
  setAlwaysOnTop: (enabled: boolean) => Promise<boolean>
  setOpacity: (opacity: number) => Promise<number>
  setLaunchAtLogin: (enabled: boolean) => Promise<boolean>
  setTheme: (theme: ThemePreference) => Promise<'light' | 'dark'>
  notify: (payload: NotificationPayload) => Promise<boolean>
  /** Stores an image on this computer and returns the `note-image://` URL to embed. */
  saveNoteImage: (data: ArrayBuffer, type: string) => Promise<string>
  getSyncStatus: () => Promise<SyncStatus>
  requestSyncCode: (email: string) => Promise<SyncStatus>
  verifySyncCode: (email: string, code: string) => Promise<SyncStatus>
  signOutSync: () => Promise<SyncStatus>
  syncNow: () => Promise<SyncStatus>
  onSyncStatus: (listener: (status: SyncStatus) => void) => () => void
  onRemoteState: (listener: (state: DashboardState) => void) => () => void
  getBrainStatus: () => Promise<BrainVaultStatus>
  pickBrainVault: () => Promise<BrainVaultStatus>
  setBrainConfig: (patch: Partial<BrainConfig>) => Promise<BrainVaultStatus>
  captureToBrain: (input: BrainCaptureInput) => Promise<BrainCaptureResult>
  createBrainProject: (name: string) => Promise<BrainCreateProjectResult>
  syncWeeklyTasksToBrain: (tasks: Task[], referenceDate?: string) => Promise<BrainWeeklySyncResult>
  openBrainNote: (relativePath: string) => Promise<boolean>
  getBrainBriefing: () => Promise<BrainBriefingData>
  refreshBrainBriefing: () => Promise<BrainRefreshResult>
  copyBrainBriefingPrompt: () => Promise<{ ok: boolean; error?: string }>
  updateBrainIdeaStatus: (
    relativePath: string,
    status: 'shortlisted' | 'seed' | 'proposed' | 'archived'
  ) => Promise<BrainIdeaUpdateResult>
  getCompanionState: () => Promise<CompanionWindowState>
  toggleCompanion: (open?: boolean) => Promise<CompanionWindowState>
  setCompanionDocked: (docked: boolean) => Promise<CompanionWindowState>
  setCompanionSide: (side: CompanionSide) => Promise<CompanionWindowState>
  onCompanionState: (listener: (state: CompanionWindowState) => void) => () => void
  onBriefingUpdated: (listener: () => void) => () => void
  onThemeChanged: (listener: (theme: 'light' | 'dark') => void) => () => void
  promoteBrainItemToTask: (input: PromoteTaskInput) => Promise<boolean>
  onPromoteTask: (listener: (input: PromoteTaskInput) => void) => () => void
  getMarketsWindowState: () => Promise<CompanionWindowState>
  toggleMarkets: (open?: boolean) => Promise<CompanionWindowState>
  setMarketsDocked: (docked: boolean) => Promise<CompanionWindowState>
  setMarketsSide: (side: CompanionSide) => Promise<CompanionWindowState>
  onMarketsWindowState: (listener: (state: CompanionWindowState) => void) => () => void
  onMarketsUpdated: (listener: () => void) => () => void
  setFocusTimerActive: (active: boolean) => Promise<void>
  getMarketsStatus: () => Promise<MarketsStatus>
  setMarketsConfig: (patch: MarketsConfigPatch) => Promise<MarketsStatus>
  refreshMarketsData: (forcePortfolio?: boolean) => Promise<MarketsSnapshotResult>
  searchStocks: (query: string) => Promise<StockSearchResult[]>
  getStockChart: (symbol: string, range: ChartRange) => Promise<StockChartData>
  connectRobinhoodSnapTrade: () => Promise<SnapTradeConnectResult>
  disconnectRobinhoodSnapTrade: () => Promise<MarketsStatus>
  openMarketExternal: (url: string) => Promise<boolean>
  minimize: () => void
  hide: () => void
  quit: () => void
}
